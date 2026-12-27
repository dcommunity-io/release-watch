import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import { rename } from "node:fs/promises"

// Continues the chain in EVIDENCE.md: each hash covers the previous hash, a newline and the
// record's exact JSON. Changing or removing an earlier record breaks every later hash.
// Dropping the newest records can't be detected from this file alone.
export type Entry = { json: string; hash: string }
const FILE = process.env.EVIDENCE_FILE ?? new URL("./evidence.jsonl", import.meta.url).pathname

// Record 1 is the "blocked" record from before the Sprite existed, word for word.
export const RECORD_1: Entry = {
  json: `{"sequence":1,"timestamp_utc":"2026-12-27T04:49:25.858Z","event":"blocked","reason":"Fly Sprite access requires authentication; no authenticated session is available","fly_cli":"absent from PATH","sprite_env_cli":"absent from PATH","dashboard":"sign-in form; login required","sprite_run":"not attempted","connector_request":"not attempted","source_sha256":"8e579e71333190058bc4757d78f1b826f5376a28d0e784949e1b17767e121896","source_secret_pattern_scan":"no match"}`,
  hash: "0a6bc47ac9226d5a4a264e0756885638fdcac99a703bd51becc5b62a7e6d66e3",
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

export async function readChain(file = FILE): Promise<Entry[]> {
  const f = Bun.file(file)
  if (!(await f.exists())) return [RECORD_1]
  return (await f.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line) as Entry)
}

export function intact(chain: Entry[]) {
  let previous = "GENESIS"
  return chain[0]?.hash === RECORD_1.hash && chain.every((entry, i) => {
    const ok = JSON.parse(entry.json).sequence === i + 1 && entry.hash === sha256(`${previous}\n${entry.json}`)
    previous = entry.hash
    return ok
  })
}

// One writer at a time. SQLite is used only for its write lock: the operating system frees it when
// the process ends, even if it was killed, so there is never a leftover lock to clean up.
async function writeLock(path: string) {
  const db = new Database(path)
  for (let attempt = 1; ; attempt++) {
    try { db.run("BEGIN IMMEDIATE"); return db } catch (error) {
      if ((error as { code?: string }).code !== "SQLITE_BUSY" || attempt === 50) {
        db.close()
        throw new Error("Evidence chain is locked by another check", { cause: error })
      }
      await Bun.sleep(40)
    }
  }
}

export async function append(body: Record<string, unknown>, file = FILE): Promise<Entry> {
  const lock = await writeLock(`${file}.lockdb`)
  try {
    const chain = await readChain(file)
    if (!intact(chain)) throw new Error("Evidence chain failed its hash check")
    const json = JSON.stringify({ sequence: chain.length + 1, timestamp_utc: new Date().toISOString(), ...body })
    const entry = { json, hash: sha256(`${chain.at(-1)!.hash}\n${json}`) }
    await Bun.write(`${file}.tmp`, [...chain, entry].map((e) => JSON.stringify(e) + "\n").join(""))
    await rename(`${file}.tmp`, file)
    return entry
  } finally {
    lock.close()
  }
}
