export type Signal = {
  release: string
  attempt: number
  revision: string
  kind: "preview" | "failed" | "passed" | "deployed" | "healthy"
}

export type CheckSnapshot = {
  releases: string[]
  production: { revision: string; read_only: boolean; healthy: boolean }
  staging_revision: string | null
}

// Each scheduled check compares only public status fields. The resulting advice is a
// human review prompt, never an action against GitHub, crates.io, or a deployment.
export function compareChecks(previous: CheckSnapshot | null, current: CheckSnapshot | null) {
  if (!current) return {
    changes: ["Live check failed; no current snapshot is available."],
    advice: "Investigate source availability; do not infer release status.",
  }
  if (!previous) return {
    changes: ["Initial comparison baseline recorded."],
    advice: "Review this snapshot; the next check can report changes.",
  }

  const changes: string[] = []
  const releaseKey = (line: string) => line.match(/^([^ ]+(?: #[^ ]+)?)/)?.[1] ?? line
  const oldReleases = new Map(previous.releases.map((line) => [releaseKey(line), line]))
  const newReleases = new Map(current.releases.map((line) => [releaseKey(line), line]))
  for (const [key, line] of newReleases) {
    const old = oldReleases.get(key)
    if (!old) changes.push(`New release signal: ${line}`)
    else if (old !== line) changes.push(`Release signal changed: ${old} -> ${line}`)
  }
  for (const [key, line] of oldReleases) {
    if (!newReleases.has(key)) changes.push(`Release signal no longer reported: ${line}`)
  }
  if (previous.production.revision !== current.production.revision) {
    changes.push(`Production revision changed: ${previous.production.revision} -> ${current.production.revision}`)
  }
  if (previous.production.healthy !== current.production.healthy) {
    changes.push(`Production health changed: ${previous.production.healthy} -> ${current.production.healthy}`)
  }
  if (previous.production.read_only !== current.production.read_only) {
    changes.push(`Production read-only state changed: ${previous.production.read_only} -> ${current.production.read_only}`)
  }
  if (previous.staging_revision !== current.staging_revision) {
    changes.push(`Staging revision changed: ${previous.staging_revision ?? "none"} -> ${current.staging_revision ?? "none"}`)
  }

  // Name every release the advice is about, so one old failure can't hide a newly finished release.
  const named = (status: string, onlyNew = false) => current.releases
    .filter((line) => line.endsWith(`: ${status}`) && !(onlyNew && oldReleases.get(releaseKey(line)) === line))
    .map(releaseKey).join(", ")
  const closable = named("Production verified", true), failed = named("CI failed"), preview = named("Preview ready", true)
  const advice = !current.production.healthy || current.production.read_only
    ? "Investigate production health; do not close a release."
    : [
        closable && `Close ${closable}: tests, deployment and health match.`,
        failed && `Hold ${failed} and review its newest CI attempt.`,
        preview && `Review the preview of ${preview}.`,
      ].filter(Boolean).join(" ") || (changes.length ? "Nothing new to close; review the changes." : "No change detected; wait for the next scheduled check.")
  return { changes, advice }
}

export function watch(events: Signal[]) {
  const queue = new Map<string, { attempt: number, revision: string, signals: Set<Signal["kind"]> }>()
  for (const event of events) {
    const current = queue.get(event.release)
    if (current && current.attempt > event.attempt) continue
    if (!current || current.attempt < event.attempt) {
      queue.set(event.release, {
        attempt: event.attempt, revision: event.revision, signals: new Set([event.kind])
      })
    } else {
      if (current.revision !== event.revision) throw new Error("Conflicting revisions for one attempt")
      current.signals.add(event.kind)
    }
  }
  return Array.from(queue, ([release, {attempt, revision, signals}]) => {
    const missing = (["passed", "deployed", "healthy"] as const).filter(key => !signals.has(key))
    let status = "Waiting"
    let action = "Wait for " + missing.join(", ")
    if (signals.has("failed")) {
      status = "CI failed"
      action = "Hold release and retry CI"
    } else if (!missing.length) {
      status = "Production verified"
      action = "Close release"
    } else if (signals.has("preview")) {
      status = "Preview ready"
      action = "Review preview. " + action
    }
    return { release, attempt, revision, status, action }
  })
}

export const demo: Signal[] = [
  { release: "Atlas", attempt: 1, revision: "a1", kind: "preview" },
  { release: "Beacon", attempt: 1, revision: "b1", kind: "preview" },
  { release: "Beacon", attempt: 1, revision: "b1", kind: "failed" },
  { release: "Cedar", attempt: 1, revision: "c1", kind: "failed" },
  { release: "Cedar", attempt: 2, revision: "c2", kind: "passed" },
  { release: "Cedar", attempt: 2, revision: "c2", kind: "deployed" },
  { release: "Cedar", attempt: 2, revision: "c2", kind: "healthy" }
]

if (import.meta.main) {
  let connector = "Offline replay"
  if (process.argv.includes("--sprite")) {
    const response = await fetch("https://api.sprites.dev/v1/gateway/github/repos/github/gitignore", {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(10000)
    })
    await response.body?.cancel()
    if (!response.ok) throw new Error("GitHub connector HTTP " + response.status)
    connector = "GitHub connector responded (read only)"
  }
  console.log(connector)
  console.table(watch(demo))
  if (process.argv.includes("--serve")) {
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 4178,
      fetch(request) {
        const url = new URL(request.url)
        if (url.pathname !== "/") return new Response(null, {status: 404})
        const step = Number(url.searchParams.get("step") ?? demo.length)
        if (!Number.isInteger(step) || step < 0 || step > demo.length) return new Response(null, {status: 400})
        const rows = watch(demo.slice(0, step)).map(row =>
          `<tr><td>${row.release} · ${row.revision}</td><td>${row.status}</td><td>${row.action}</td></tr>`
        ).join("")
        const next = step === demo.length ? 0 : step + 1
        return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
          <meta name="viewport" content="width=device-width"><title>Release Watch</title>
          <style>body{max-width:820px;margin:8vh auto;padding:20px;background:#101921;color:#eff5fa;font:18px system-ui}
          table{width:100%;text-align:left;border-collapse:collapse}td,th{padding:16px 8px;border-bottom:1px solid #334455}
          a,th{color:#82e4cd}td:nth-child(2){font-weight:bold}</style>
          <h1>Release Watch</h1><p>by dCommunity · Synthetic events · ${connector}</p>
          <table><tr><th>Release</th><th>Status</th><th>Next action</th></tr>${rows}</table>
          <p>Event ${step} of ${demo.length} · <a href="/?step=${next}">${next ? "Next event" : "Replay"}</a></p></html>`,
          {headers: {"Content-Type": "text/html; charset=utf-8"}})
      }
    })
    console.log(server.url.href)
  }
}
