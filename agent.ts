import { homedir } from "node:os"
import { append, intact, readChain, sha256 } from "./evidence"
import { readReleases } from "./github"
import { compareChecks, type CheckSnapshot } from "./watch"

// One scheduled check: read CI through the connector, look for stray credentials, record both.
// The patterns are written so that this file does not match itself.
async function strayCredentials() {
  const names = Object.keys(process.env).filter((n) => /token|secret|passw|api_?key|^gh_|github/i.test(n))
  const child = Bun.spawn(["grep", "-rlsE", "gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|fm2_[A-Za-z0-9+/=]{40,}|FlyV1 fm[0-9]_", homedir(), "/etc"],
    { stdout: "pipe", stderr: "ignore", timeout: 20_000, killSignal: "SIGKILL" })
  const files = (await new Response(child.stdout).text()).split("\n").filter(Boolean).length
  const code = await child.exited
  // grep: 0 = found, 1 = none, 2 = some files unreadable. Anything else means the scan didn't finish.
  if (code === null || code > 2) throw new Error("credential scan did not finish")
  return { env_names: names.length, files_with_token_formats: files, some_files_unreadable: code === 2 }
}

const chain = await readChain()
if (!intact(chain)) throw new Error("Evidence chain failed its hash check")
const previous = chain.toReversed().map((entry) => JSON.parse(entry.json) as Record<string, unknown>)
  .find((entry): entry is Record<string, unknown> & CheckSnapshot =>
    entry.event === "connector_read" && Array.isArray(entry.releases) &&
    typeof entry.production === "object" && entry.production !== null &&
    typeof (entry.production as CheckSnapshot["production"]).revision === "string" &&
    typeof (entry.production as CheckSnapshot["production"]).read_only === "boolean" &&
    typeof (entry.production as CheckSnapshot["production"]).healthy === "boolean" &&
    (typeof entry.staging_revision === "string" || entry.staging_revision === null)) ?? null

let body: Record<string, unknown>
try {
  const [live, credentials] = await Promise.all([readReleases(), strayCredentials()])
  const code = await Promise.all(["agent.ts", "watch.ts", "github.ts"].map(async (f) => [f, sha256(await Bun.file(new URL(f, import.meta.url)).text())]))
  const snapshot: CheckSnapshot = {
    releases: live.releases.map((r) => `${r.release} ${r.revision} attempt ${r.attempt}: ${r.status}`),
    production: { revision: live.production.sha, read_only: live.production.readOnly, healthy: live.production.healthy },
    staging_revision: live.staging,
  }
  body = {
    event: "connector_read", via: "Fly GitHub connector for tests and staging; the live site for production and health", source: live.source, http_status: live.httpStatus,
    github_request_id: live.requestId, github_scopes: live.scopes, credentials_on_sprite: credentials,
    ...snapshot,
    production: { ...snapshot.production, data_request_status: live.production.probeStatus },
    closed: live.releases.filter((r) => r.status === "Production verified").map((r) => `${r.release} ${r.fullRevision}`),
    undecided: live.undecided, source_sha256: Object.fromEntries(code), ...compareChecks(previous, snapshot),
  }
} catch (error) {
  body = {
    event: "check_failed", reason: error instanceof Error ? error.message : "check failed",
    ...compareChecks(previous, null),
  }
  process.exitCode = 1
}
console.log(JSON.stringify(await append(body)))
