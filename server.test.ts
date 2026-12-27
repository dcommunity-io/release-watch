import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkExamples, EXAMPLES } from "./examples"
import { append, intact, readChain, RECORD_1, sha256 } from "./evidence"
import { readReleases, toSignals, type Facts } from "./github"
import { createServer } from "./server"
import { compareChecks, watch, type CheckSnapshot } from "./watch"

const A = "a".repeat(40), B = "b".repeat(40)
const run = (n: number, conclusion: string | null, head_sha = A, run_attempt = 1) => ({ run_number: n, run_attempt, head_sha, conclusion })
const decide = (facts: Partial<Facts>) => {
  const { signals, undecided } = toSignals({ runs: [], staging: null, production: B, healthy: true, ...facts })
  return { undecided, rows: Object.fromEntries(watch(signals).map((r) => [r.release, r.status])) }
}

test("closes only when tests, production and health agree on one revision", () => {
  expect(decide({ productionRuns: [run(1, "success", B)] }).rows).toEqual({ "CI #1": "Production verified" })
  expect(decide({ productionRuns: [run(1, "success", B)], healthy: false }).rows).toEqual({ "CI #1": "Waiting" })
  expect(decide({ productionRuns: [run(1, "failure", B)] }).rows).toEqual({ "CI #1": "CI failed" })
  expect(decide({ productionRuns: [run(1, null, B)] }).rows).toEqual({ "CI #1": "Waiting" })
})
test("a healthy production never closes a different revision", () =>
  expect(decide({ runs: [run(2, "success", A)] }).rows).toEqual({ "CI #2": "Waiting", Production: "Waiting" }))
test("an older pass never hides a newer failure or unfinished run on the live revision", () => {
  expect(decide({ productionRuns: [run(9, "failure", B), run(8, "success", B)] }).rows).toEqual({ "CI #9": "CI failed", "CI #8": "Waiting" })
  expect(decide({ productionRuns: [run(9, null, B), run(8, "success", B)] }).rows).toEqual({ "CI #9": "Waiting", "CI #8": "Waiting" })
  // A rerun seen by only one of the two reads, in either order.
  expect(decide({ productionRuns: [run(8, "success", B)], runs: [run(8, "failure", B, 2)] }).rows).toEqual({ "CI #8": "CI failed" })
  expect(decide({ productionRuns: [run(8, "failure", B, 2)], runs: [run(8, "success", B)] }).rows).toEqual({ "CI #8": "CI failed" })
})
test("staging gives a preview, and unfinished runs are never guessed at", () => {
  const { rows, undecided } = decide({ runs: [run(3, "success", A), run(4, "cancelled", "c".repeat(40)), run(5, null, "d".repeat(40))], staging: A })
  expect(rows["CI #3"]).toBe("Preview ready"); expect(rows["CI #4"]).toBeUndefined(); expect(undecided).toBe(2)
})
test("refuses writes, bad steps and unknown paths", async () => {
  const server = createServer(0)
  try {
    const status = async (path: string, method = "GET") => (await fetch(new URL(path, server.url), { method })).status
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) expect(await status("/", m)).toBe(405)
    expect(await status("/?step=99")).toBe(400)
    expect(await status("/watch.ts")).toBe(404)
  } finally { server.stop(true) }
})
test("record 1 keeps its original hash and the chain detects edits", async () => {
  expect(sha256(`GENESIS\n${RECORD_1.json}`)).toBe(RECORD_1.hash)
  const file = join(mkdtempSync(join(tmpdir(), "rw-")), "e.jsonl")
  await append({ event: "a" }, file); await append({ event: "b" }, file)
  expect(intact(await readChain(file))).toBe(true)
  await Bun.write(file, (await Bun.file(file).text()).replace('\\"a\\"', '\\"z\\"'))
  expect(intact(await readChain(file))).toBe(false)
  await expect(append({ event: "c" }, file)).rejects.toThrow("hash check")
})
test("live read: closes a match, refuses extra scopes and catches a mid-check deploy", async () => {
  let scopes = "read:user", readOnly = false, probe = 200, shas: string[] = []
  const mock = Bun.serve({ port: 0, fetch(request) {
    const { pathname, searchParams } = new URL(request.url)
    if (pathname.endsWith("/site_metadata")) return Response.json({ deployed_sha: shas.shift() ?? B, read_only: readOnly })
    if (pathname.endsWith("/categories")) return Response.json({ categories: [] }, { status: probe })
    const body = pathname.endsWith("/runs") ? { workflow_runs: searchParams.has("head_sha") ? [run(1, "success", B)] : [run(2, "success", A)] }
      : pathname.endsWith("/statuses") ? [{ state: "success" }] : [{ id: 9, sha: A }]
    return Response.json(body, { headers: { "x-oauth-scopes": scopes } })
  } })
  const base = mock.url.href.slice(0, -1)
  const status = async () => (await readReleases(base, base, 0)).releases.map((r) => r.status)
  try {
    expect(await status()).toEqual(["Production verified", "Preview ready"])
    shas = [A, B]; expect((await status())[0]).toBe("Waiting")
    readOnly = true; expect((await status())[0]).toBe("Waiting"); readOnly = false
    probe = 503; expect((await status())[0]).toBe("Waiting"); probe = 200
    shas = ["not-a-sha"]; await expect(status()).rejects.toThrow("revision")
    scopes = "repo, read:user"; await expect(status()).rejects.toThrow("scope")
    scopes = ""; await expect(status()).rejects.toThrow("scope")
  } finally { mock.stop(true) }
})
test("a killed writer never blocks the next one, but a live one does", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "rw-")), "e.jsonl")
  const holder = Bun.spawn([process.execPath, "-e", `const {Database}=require("bun:sqlite");globalThis.d=new Database(${JSON.stringify(`${file}.lockdb`)});d.run("BEGIN IMMEDIATE");console.log("held");setInterval(()=>d,1e3)`], { stdout: "pipe" })
  await holder.stdout.getReader().read()
  await expect(append({ event: "a" }, file)).rejects.toThrow("locked")
  holder.kill("SIGKILL"); await holder.exited
  await append({ event: "a" }, file)
  expect(await readChain(file)).toHaveLength(2)
})
test("separate processes writing at once lose nothing", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "rw-")), "e.jsonl")
  const code = `const {append}=await import(${JSON.stringify(join(import.meta.dir, "evidence.ts"))});for(let i=0;i<3;i++)await append({event:"x"},${JSON.stringify(file)})`
  const writers = [1, 2, 3, 4].map(() => Bun.spawn([process.execPath, "-e", code]))
  expect(await Promise.all(writers.map((w) => w.exited))).toEqual([0, 0, 0, 0])
  const chain = await readChain(file)
  expect(intact(chain)).toBe(true); expect(chain).toHaveLength(13)
})
test("each check records status, revision, health and no-change comparisons", () => {
  const previous: CheckSnapshot = {
    releases: ["CI #10 aaaaaaa attempt 1: Waiting"],
    production: { revision: A, read_only: false, healthy: true },
    staging_revision: null,
  }
  const movedAndUnhealthy: CheckSnapshot = {
    releases: ["CI #10 bbbbbbb attempt 1: CI failed"],
    production: { revision: B, read_only: false, healthy: false },
    staging_revision: "c".repeat(40),
  }
  const changed = compareChecks(previous, movedAndUnhealthy)
  expect(changed.changes).toContain(`Production revision changed: ${A} -> ${B}`)
  expect(changed.changes).toContain("Production health changed: true -> false")
  expect(changed.changes.some((line) => line.startsWith("Release signal changed:"))).toBe(true)
  expect(changed.advice).toBe("Investigate production health; do not close a release.")
  expect(compareChecks(previous, previous)).toEqual({ changes: [], advice: "No change detected; wait for the next scheduled check." })
  expect(compareChecks(previous, null).advice).toBe("Investigate source availability; do not infer release status.")
})
test("advice names each release, so an old failure can't hide a finished one", () => {
  const at = (nine: string): CheckSnapshot => ({
    releases: [`CI #9 aaaaaaa attempt 1: ${nine}`, "CI #3 bbbbbbb attempt 1: CI failed"],
    production: { revision: A, read_only: false, healthy: true }, staging_revision: null,
  })
  const { advice } = compareChecks(at("Waiting"), at("Production verified"))
  expect(advice).toContain("Close CI #9"); expect(advice).toContain("Hold CI #3")
  expect(compareChecks(at("Production verified"), at("Production verified")).advice).toBe("Hold CI #3 and review its newest CI attempt.")
})
test("good, bad and unproven examples each get the right verdict, and only good ones close", async () => {
  expect(new Set(EXAMPLES.map((e) => e.kind))).toEqual(new Set(["Good", "Bad", "Unproven"]))
  for (const r of checkExamples()) {
    expect([r.story, r.actual]).toEqual([r.story, r.expected])
    expect([r.story, r.problem]).toEqual([r.story, ""])
    expect(r.action === "Close release").toBe(r.kind === "Good")
  }
})
