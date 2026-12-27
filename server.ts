import { checkExamples } from "./examples"
import { cached, limiter, SECURITY_HEADERS } from "./guard"
import { intact, readChain } from "./evidence"
import { readReleases } from "./github"
import { demo, watch } from "./watch"

const live = cached(600_000, () => readReleases())

const safe = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const table = (rows: ReturnType<typeof watch>) => `<table><tr><th>Release</th><th>Status</th><th>Next action</th></tr>${rows.map((r) =>
  `<tr><td>${safe(r.release)}<br><small>${safe(r.revision)} · attempt ${safe(r.attempt)}</small></td><td class="${r.status === "CI failed" ? "bad" : ""}">${safe(r.status)}</td><td>${safe(r.action)}</td></tr>`).join("")}</table>`

// Known-answer cases, judged on every page load by the same code as the live table.
function examples() {
  const rows = checkExamples(), right = rows.filter((r) => r.ok).length
  return `<p class="${right === rows.length ? "" : "bad"}">${right} of ${rows.length} verdicts correct, checked as this page loaded. The releases are made up; the code is the same code that judges the live ones.</p>
  <table><tr><th>Example</th><th>Verdict</th><th>Next action</th></tr>${rows.map((r) =>
    `<tr><td><strong>${safe(r.kind)}</strong><br><small>${safe(r.story)}</small></td><td class="${r.actual === "CI failed" || !r.ok ? "bad" : ""}">${safe(r.actual)}${r.ok ? "" : `<br><small>Wrong: ${safe(r.problem)}</small>`}</td><td>${safe(r.action)}</td></tr>`).join("")}</table>`
}

async function page(step: number) {
  let liveSection: string
  try {
    const data = await live()
    liveSection = `<p>Real releases of <strong>crates.io</strong>, a public service that isn't ours. Tests and staging are read through Fly's GitHub connector; production and health come from the live site. Checked ${safe(data.checkedAt.slice(0, 16).replace("T", " "))} UTC.${data.undecided ? ` ${data.undecided} cancelled or unfinished test runs left out.` : ""}</p>
      ${table(data.releases)}<p class="note">The live site says it runs revision ${safe(data.production.sha.slice(0, 7))}. Healthy means a real data request worked, the site was not read-only and the revision stayed the same during the check. "Close release" is advice only; nothing is changed.</p>`
  } catch (error) {
    console.error(error)
    liveSection = `<p class="bad">GitHub or crates.io didn't answer. No live status is shown.</p>`
  }
  let proof: string
  try {
    const chain = await readChain()
    const last = JSON.parse(chain.at(-1)!.json)
    // Checks run every 6 hours, so anything older than 7 means one was missed.
    const late = Date.now() - Date.parse(last.timestamp_utc) > 7 * 3_600_000
    proof = !intact(chain) ? `<p class="bad">The evidence chain failed its hash check.</p>`
      : `<p>${chain.length} records, hash chain intact. Latest: ${safe(last.event === "connector_read" ? "connector read" : String(last.event).replace("_", " "))}, ${safe(String(last.timestamp_utc).slice(0, 16).replace("T", " "))} UTC.${last.credentials_on_sprite ? ` GitHub permission: ${safe(last.github_scopes.join(", "))}. Credentials found on this Sprite: ${safe(last.credentials_on_sprite.env_names + last.credentials_on_sprite.files_with_token_formats)}${last.credentials_on_sprite.some_files_unreadable ? " (some system files could not be scanned)" : ""}.` : ""}</p>
      ${last.advice ? `<p><strong>Agent's advice at that check:</strong> ${safe(last.advice)} If the table above shows something newer, trust the table.</p>${last.changes?.length ? `<p>Since the check before:</p><ul>${last.changes.map((c: string) => `<li>${safe(c)}</li>`).join("")}</ul>` : ""}` : ""}
      ${late ? `<p class="bad">The last scheduled check was missed, so this may be out of date.</p>` : ""}<p><a href="/api/evidence">See every record</a></p>`
  } catch {
    proof = `<p class="bad">The evidence chain can't be read.</p>`
  }
  const next = step === demo.length ? 0 : step + 1
  return `<!doctype html><html lang="en-US"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Release Watch by dCommunity</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E📦%3C/text%3E%3C/svg%3E"><meta name="author" content="dCommunity">
  <style>body{max-width:820px;margin:6vh auto;padding:20px;background:#101921;color:#eff5fa;font:17px/1.5 system-ui}
  h1{margin-bottom:0}.owner,small,.note,footer{color:#a9bac8}h2{margin-top:2.2em}table{width:100%;text-align:left;border-collapse:collapse}
  td,th{padding:12px 8px;border-bottom:1px solid #334455;vertical-align:top}a,th{color:#82e4cd}td:nth-child(2){font-weight:bold}.bad{color:#ff9d8a}footer{margin-top:3em;font-size:14px}</style></head>
  <body><h1>Release Watch</h1><p class="owner">by dCommunity</p>
  <p>A release is closed only when the newest test run passed and a healthy production is running that same revision.</p>
  <h2>Live releases</h2>${liveSection}
  <h2>Evidence</h2>${proof}
  <h2 id="examples">Good, bad and unproven</h2>${examples()}
  <h2 id="replay">Replay (made-up events)</h2><p>Cedar fails, then a second attempt passes, deploys and stays healthy.</p>${table(watch(demo.slice(0, step)))}
  <p>Event ${step} of ${demo.length} · <a href="/?step=${next}#replay">${next ? "Next event" : "Start again"}</a></p>
  <footer>Built and owned by <strong>dCommunity</strong>. Read-only: this page can't change anything on GitHub.</footer></body></html>`
}

export function createServer(port = Number(process.env.PORT ?? 8080)) {
  const allow = limiter(120, 60_000)
  async function route(request: Request): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Read only", { status: 405, headers: { Allow: "GET, HEAD" } })
    const url = new URL(request.url)
    if (url.pathname === "/healthz") return Response.json({ ok: true })
    if (!allow()) return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } })
    if (url.pathname === "/api/live") {
      try { return Response.json(await live()) } catch { return Response.json({ error: "Live source unavailable" }, { status: 502 }) }
    }
    if (url.pathname === "/api/evidence") {
      try { const chain = await readChain(); return Response.json({ intact: intact(chain), chain }) } catch { return Response.json({ intact: false }, { status: 500 }) }
    }
    if (url.pathname !== "/") return new Response("Not found", { status: 404 })
    const step = Number(url.searchParams.get("step") ?? demo.length)
    if (!Number.isInteger(step) || step < 0 || step > demo.length) return new Response("Bad step", { status: 400 })
    return new Response(await page(step), { headers: { "Content-Type": "text/html; charset=utf-8" } })
  }
  return Bun.serve({ hostname: "127.0.0.1", port, async fetch(request) {
    const response = await route(request)
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value)
    return response
  } })
}

if (import.meta.main) console.log(`Release Watch listening at ${createServer().url}`)
