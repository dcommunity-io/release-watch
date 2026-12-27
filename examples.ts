import { toSignals, type Facts } from "./github"
import { watch } from "./watch"

// Made-up releases with a known right answer. Each goes through the same code that judges
// real releases (toSignals, then watch), so a wrong verdict here means the real ones can't be trusted.
const THIS = "a".repeat(40), OTHER = "b".repeat(40)
const run = (run_number: number, conclusion: string | null) => ({ run_number, run_attempt: 1, head_sha: THIS, conclusion })

type Example = { kind: "Good" | "Bad" | "Unproven"; story: string; release: string; expected: string; facts: Facts }

export const EXAMPLES: Example[] = [
  { kind: "Good", story: "Tests passed, and that revision is live and healthy.", release: "CI #1", expected: "Production verified",
    facts: { productionRuns: [run(1, "success")], runs: [], staging: null, production: THIS, healthy: true } },
  { kind: "Bad", story: "It is live and healthy, and an older test run passed, but the newest one failed.", release: "CI #2", expected: "CI failed",
    facts: { productionRuns: [run(2, "failure"), run(1, "success")], runs: [], staging: null, production: THIS, healthy: true } },
  { kind: "Unproven", story: "Tests passed, but the live site is running a different revision.", release: "CI #1", expected: "Waiting",
    facts: { productionRuns: [], runs: [run(1, "success")], staging: null, production: OTHER, healthy: true } },
  { kind: "Unproven", story: "Tests passed and it is live, but the health check did not pass.", release: "CI #1", expected: "Waiting",
    facts: { productionRuns: [run(1, "success")], runs: [], staging: null, production: THIS, healthy: false } },
  { kind: "Unproven", story: "It is live and healthy, but its tests have not finished.", release: "CI #1", expected: "Waiting",
    facts: { productionRuns: [run(1, null)], runs: [], staging: null, production: THIS, healthy: true } },
]

// Computed every time, never stored, so the page can't show a pass the code no longer earns.
export const checkExamples = () => EXAMPLES.map(({ kind, story, release, expected, facts }) => {
  const rows = watch(toSignals(facts).signals)
  const row = rows.find((r) => r.release === release)
  const actual = row?.status ?? "No verdict"
  // Look at every row, not just the named one: closing an older run by mistake is also a wrong verdict.
  const closed = rows.filter((r) => r.action === "Close release").map((r) => r.release).join(", ")
  const mayClose = kind === "Good" ? release : ""
  const problem = actual !== expected ? `expected ${expected}` : closed !== mayClose ? `it would close ${closed || "nothing"}` : ""
  return { kind, story, expected, actual, action: row?.action ?? "None", problem, ok: !problem }
})

if (import.meta.main) {
  const results = checkExamples()
  console.table(results.map(({ kind, story, actual, action, ok }) => ({ kind, story, verdict: actual, action, correct: ok })))
  if (results.some((r) => !r.ok)) process.exit(1)
}
