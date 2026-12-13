import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import Module from "node:module"
import { createRequire } from "node:module"

/**
 * P1 — "scoring fijo en 50". No code computes `score`/`temperature`: they are
 * placeholders written at creation. Until a real scoring flow exists the UI
 * must never present them as a quality reading.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const candidate of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, candidate, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const require = createRequire(import.meta.url)
const {
  LEAD_SCORING_ENABLED, PENDING_LEAD_SCORE, PENDING_LEAD_TEMPERATURE, scoreDisplay, comparePriority,
} = require(join(build, "lib/constants.js"))
const read = (p) => readFileSync(join(root, p), "utf8")

test("scoring is marked pending until a real flow exists", () => {
  assert.equal(LEAD_SCORING_ENABLED, false)
  assert.equal(PENDING_LEAD_SCORE, 50, "stored placeholder unchanged: no data migration needed")
  assert.equal(PENDING_LEAD_TEMPERATURE, "warm")
})

test("the placeholder score is never displayed as a number", () => {
  for (const s of [0, 50, 100]) assert.equal(scoreDisplay(s), "—")
})

test("priorities no longer depend on the placeholder: newest first, stable", () => {
  const rows = [
    { id: "b", score: 50, createdAt: "2026-12-01T10:00:00.000Z" },
    { id: "a", score: 99, createdAt: "2026-12-01T10:00:00.000Z" },
    { id: "c", score: 10, createdAt: "2026-12-08T10:00:00.000Z" },
  ]
  assert.deepEqual([...rows].sort(comparePriority).map((r) => r.id), ["c", "a", "b"])
})

test("both creation paths write the shared placeholders, not literals", () => {
  for (const p of ["app/api/leads/route.ts", "lib/website-leads.ts"]) {
    const src = read(p)
    assert.match(src, /score: PENDING_LEAD_SCORE,/, p)
    assert.match(src, /temperature: PENDING_LEAD_TEMPERATURE,/, p)
    assert.doesNotMatch(src, /score: 50\b/, p)
  }
})

test("the UI hides score, temperature, sort and average while pending", () => {
  const badge = read("components/shared/score-badge.tsx")
  assert.match(badge, /\{scoreDisplay\(score\)\}/)
  assert.match(badge, /if \(!LEAD_SCORING_ENABLED\) return null/, "TemperatureDot")
  assert.match(badge, /LEAD_SCORING_ENABLED && temperature &&/)
  const view = read("components/leads/leads-view.tsx")
  // Default is the block work queue (owner decision, dic 2026), which never
  // reads the stored placeholder; "Mayor puntaje" is offered only once real.
  assert.match(view, /DEFAULT_SORT: SortKey = "priority"/)
  assert.match(view, /LEAD_SCORING_ENABLED\s*\?\s*ALL_SORT_LABELS\s*:\s*\{ priority: ALL_SORT_LABELS\.priority, recent: ALL_SORT_LABELS\.recent \}/)
  assert.match(view, /\{LEAD_SCORING_ENABLED && \(\s*<Select value=\{temp\}/)
  const summary = read("components/pipeline/pipeline-summary.tsx")
  assert.match(summary, /LEAD_SCORING_ENABLED \? `\$\{avgScore\(leads\)\}` : "—"/)
  const priorities = read("components/overview/priority-leads.tsx")
  assert.match(priorities, /\.sort\(comparePriority\)/)
})

test("Royal AI never quotes the placeholder score or temperature", () => {
  const ai = read("components/leads/lead-ai-assistant.tsx")
  assert.doesNotMatch(ai, /^\s*lead\.score,\s*$/m)
  assert.match(ai, /LEAD_SCORING_ENABLED \? lead\.score : null/)
  const i18n = read("lib/i18n.ts")
  assert.match(i18n, /score === null\s*\?\s*`Mejor siguiente paso/)
})
