import { runLimited } from "./guard"
import { watch, type Signal } from "./watch"

// Watches a real public service that isn't ours. Tests and staging come from GitHub through Fly's
// connector (Fly holds the credential). Production and health come from the live site itself.
export const REPO = "rust-lang/crates.io"
export const SITE = "https://crates.io"
const STAGING = "staging-crates-io"

export type WorkflowRun = { run_number: number; run_attempt: number; head_sha: string; conclusion: string | null }
export type Facts = {
  runs: WorkflowRun[]            // recent test runs on the main branch
  productionRuns?: WorkflowRun[] // test runs for the revision now in production
  staging: string | null         // revision successfully deployed to staging, per GitHub
  production: string             // revision the live site says it is running
  healthy: boolean
}

const short = (sha: string) => sha.slice(0, 7)

// Turns facts into signals. Every signal carries the full revision it was seen on, so evidence for
// one revision can never help close another.
export function toSignals({ runs, productionRuns = [], staging, production, healthy }: Facts) {
  const signals: Signal[] = []
  let undecided = 0
  // The two lists can overlap or disagree if a rerun starts mid-read, so keep the latest attempt of each run.
  const latest = new Map<number, WorkflowRun>()
  for (const run of [...productionRuns, ...runs]) {
    const seen = latest.get(run.run_number)
    if (!seen || run.run_attempt > seen.run_attempt) latest.set(run.run_number, run)
  }
  // Only the newest test run of the live revision can close it, so an older pass can't hide a newer failure.
  const newestLive = Math.max(...[...latest.values()].filter((r) => r.head_sha === production).map((r) => r.run_number))
  const all = [...latest.values()].sort((a, b) => Number(b.run_number === newestLive) - Number(a.run_number === newestLive) || b.run_number - a.run_number)
  for (const run of all) {
    const add = (kind: Signal["kind"]) => signals.push({ release: `CI #${run.run_number}`, attempt: run.run_attempt, revision: run.head_sha, kind })
    const live = run.run_number === newestLive
    // Only a clear pass or failure counts. Running or cancelled runs are left out, not guessed at.
    const kind = run.conclusion === "success" ? "passed" : ["failure", "timed_out", "startup_failure"].includes(run.conclusion ?? "") ? "failed" : null
    if (kind) add(kind)
    else if (!live) { undecided++; continue }
    if (run.head_sha === staging) add("preview")
    if (live) { add("deployed"); if (healthy) add("healthy") }
  }
  // Production is always shown, even when no test run can be found for it.
  if (!all.some((r) => r.head_sha === production)) {
    const add = (kind: Signal["kind"]) => signals.push({ release: "Production", attempt: 1, revision: production, kind })
    add("deployed"); if (healthy) add("healthy")
  }
  return { signals, undecided }
}

export async function connector() {
  const text = await runLimited(["sprite-env", "connectors", "find", "github"], 10_000)
  const data = JSON.parse(text) as { match?: string; connector?: { gateway_base_url?: string } }
  if (data.match !== "connected" || !data.connector?.gateway_base_url) throw new Error("GitHub connector is not connected")
  return data.connector.gateway_base_url
}

const get = (url: string) => fetch(url, {
  headers: { Accept: "application/json", "User-Agent": "release-watch-demo" }, redirect: "error", signal: AbortSignal.timeout(10_000),
})

// Asks the live site which revision it runs, makes one real data request, then asks again.
// Healthy means the data request worked, the site isn't read-only and the revision didn't change.
export async function readProduction(site = SITE, pauseMs = 1_000) {
  const metadata = async () => {
    const response = await get(`${site}/api/v1/site_metadata`)
    if (!response.ok) throw new Error(`production HTTP ${response.status}`)
    const body = await response.json() as { deployed_sha?: string; read_only?: boolean }
    if (!/^[0-9a-f]{40}$/.test(body.deployed_sha ?? "")) throw new Error("production did not report a revision")
    return { sha: body.deployed_sha!, readOnly: body.read_only !== false }
  }
  const before = await metadata()
  await Bun.sleep(pauseMs) // crates.io asks automated clients for at most one request a second.
  const probe = await get(`${site}/api/v1/categories?per_page=1`).then(async (r) => ({
    status: r.status, data: r.ok && Array.isArray((await r.json() as { categories?: unknown[] }).categories),
  }), () => ({ status: 0, data: false }))
  await Bun.sleep(pauseMs)
  const after = await metadata()
  return { sha: after.sha, readOnly: after.readOnly, probeStatus: probe.status, healthy: probe.data && !after.readOnly && before.sha === after.sha }
}

export async function readReleases(base?: string, site = SITE, pauseMs = 1_000) {
  const root = `${base ?? await connector()}/repos/${REPO}`
  let requestId: string | null = null
  const github = async <T>(path: string) => {
    const response = await get(root + path)
    if (!response.ok) throw new Error(`GitHub connector HTTP ${response.status}`)
    // Stop if someone reconnects GitHub with more than read access.
    const scopes = (response.headers.get("x-oauth-scopes") ?? "").split(",").map((s) => s.trim()).filter(Boolean)
    if (scopes.join() !== "read:user") throw new Error("GitHub connector scope is not read:user only")
    requestId = response.headers.get("x-github-request-id")
    return await response.json() as T
  }
  type Runs = { workflow_runs: WorkflowRun[] }
  const ci = "/actions/workflows/ci.yml/runs?branch=main&event=push"
  const production = await readProduction(site, pauseMs)
  const [recent, exact, deployments] = await Promise.all([
    github<Runs>(`${ci}&per_page=8`),
    github<Runs>(`${ci}&head_sha=${production.sha}&per_page=5`),
    github<{ id: number; sha: string }[]>(`/deployments?environment=${STAGING}&per_page=1`),
  ])
  const newest = deployments[0]
  const statuses = newest ? await github<{ state: string }[]>(`/deployments/${newest.id}/statuses?per_page=1`) : []
  const staging = statuses[0]?.state === "success" ? newest!.sha : null
  const productionRuns = exact.workflow_runs.filter((r) => r.head_sha === production.sha)
  const { signals, undecided } = toSignals({ runs: recent.workflow_runs, productionRuns, staging, production: production.sha, healthy: production.healthy })
  return {
    source: REPO, checkedAt: new Date().toISOString(), scopes: ["read:user"], httpStatus: 200, requestId,
    production, staging, undecided, releases: watch(signals).map((r) => ({ ...r, fullRevision: r.revision, revision: short(r.revision) })),
  }
}
