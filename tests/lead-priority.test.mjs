process.env.TZ = "America/Chicago"

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import Module from "node:module"
import { createRequire } from "node:module"

/**
 * Work-queue order approved by the owner: blocks first ("nuevos arriba",
 * without burying an imminent meeting), the derived score only inside
 * "En trabajo", and nothing written to the stored placeholder score.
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
const P = require(join(build, "lib/lead-priority.js"))
const read = (p) => readFileSync(join(root, p), "utf8")

// Saturday 12 Dec 2026, 10:00 in Chicago (UTC-6).
const NOW = Date.parse("2026-12-12T16:00:00.000Z")
const H = 3600e3
const D = 24 * H
const iso = (msFromNow) => new Date(NOW + msFromNow).toISOString()

function lead(over = {}) {
  return {
    id: over.id ?? "x",
    workspaceId: "ws1",
    leadType: "sales",
    stage: "new_lead",
    phone: "+1 214 555 0100",
    createdAt: iso(-20 * 60e3),
    lastContactAt: null,
    nextFollowUpAt: null,
    archived: false,
    ...over,
  }
}
function appt(over = {}) {
  return {
    id: over.id ?? "a1",
    workspaceId: "ws1",
    leadId: over.leadId ?? "x",
    scheduledAt: iso(2 * H),
    status: "scheduled",
    updatedAt: iso(-5 * D),
    ...over,
  }
}
const pr = (l, appts = []) => P.leadPriority(l, appts, NOW)

/* --------------------------------------------- the six analysis examples */

const ana = lead({ id: "ana", source: "facebook" })
const beto = lead({ id: "beto", phone: "123", createdAt: iso(-1 * H) })
const carla = lead({ id: "carla", stage: "appointment", createdAt: iso(-9 * D), lastContactAt: iso(-8 * D) })
const carlaAppt = appt({ id: "c1", leadId: "carla", scheduledAt: iso(1.5 * H) })
const gabriela = lead({
  id: "gabriela", stage: "contacted", createdAt: iso(-18 * D), lastContactAt: iso(-17 * D),
  receivedAt: iso(-80 * 60e3),
})
const diego = lead({
  id: "diego", stage: "interested", createdAt: iso(-25 * D), lastContactAt: iso(-2 * D),
  nextFollowUpAt: iso(-1 * H),
})
const fernando = lead({ id: "fernando", stage: "follow_up", createdAt: iso(-40 * D), lastContactAt: iso(-31 * D) })
const fernandoAppt = appt({ id: "f1", leadId: "fernando", scheduledAt: iso(-30 * D), status: "completed" })

test("analysis examples: order is Carla, Ana, Gabriela, Diego, Beto, Fernando", () => {
  const order = P.sortByPriority(
    [fernando, diego, beto, gabriela, ana, carla],
    [carlaAppt, fernandoAppt],
    NOW,
  ).map((r) => `${r.lead.id}:${r.priority.block}`)
  assert.deepEqual(order, ["carla:1", "ana:2", "gabriela:2", "diego:3", "beto:4", "fernando:5"])
})

test("examples: action kinds and the block-5 score", () => {
  assert.equal(pr(carla, [carlaAppt]).action.kind, "appointment_soon")
  assert.equal(pr(ana).action.kind, "new")
  assert.equal(pr(gabriela).action.kind, "reactivated")
  assert.equal(pr(diego).action.kind, "follow_up_due")
  assert.equal(pr(beto).action.kind, "fix_phone")
  const f = pr(fernando, [fernandoAppt])
  assert.equal(f.block, 5)
  // completed demo 40 × 0.5^(30/21) ≈ 14.9 → 15, cold
  assert.equal(f.score, 15)
  assert.equal(f.temperature, "cold")
})

test("a new lead never carries a score or a temperature", () => {
  const p = pr(ana)
  assert.equal(p.score, null)
  assert.equal(p.temperature, null)
})

/* ------------------------------------------------------- "nuevo" window */

test("new until 48 h, then 'sin contactar' at the bottom (block 6)", () => {
  assert.equal(pr(lead({ createdAt: iso(-47 * H) })).block, 2)
  const stale = pr(lead({ createdAt: iso(-49 * H) }))
  assert.equal(stale.block, 6)
  assert.equal(stale.action.kind, "stale_new")
})

test("the first recorded contact ends 'nuevo'", () => {
  const p = pr(lead({ lastContactAt: iso(-5 * 60e3), stage: "contacted" }))
  assert.equal(p.block, 5)
})

test("a lead stored under the retired 'Contactar' counts as uncontacted", () => {
  assert.equal(pr(lead({ stage: "contact" })).block, 2)
  assert.equal(pr(lead({ leadType: "recruiting", stage: "rec_contact" })).block, 2)
})

test("newest first inside block 2", () => {
  const older = lead({ id: "older", createdAt: iso(-10 * H) })
  const newer = lead({ id: "newer", createdAt: iso(-1 * H) })
  assert.deepEqual(P.sortByPriority([older, newer], [], NOW).map((r) => r.lead.id), ["newer", "older"])
})

test("reactivated needs a re-submission AFTER the last contact", () => {
  const before = lead({ stage: "contacted", createdAt: iso(-10 * D), receivedAt: iso(-9 * D), lastContactAt: iso(-8 * D) })
  assert.equal(P.isReactivated(before), false)
  assert.notEqual(pr(before).block, 2)
  // receivedAt within a minute of createdAt is the platform timestamp, not a re-submission
  const same = lead({ receivedAt: iso(-20 * 60e3 + 30e3) })
  assert.equal(P.wasResubmitted(same), false)
  // a Meta receivedAt EARLIER than createdAt never moves the entry
  const meta = lead({ createdAt: iso(-1 * H), receivedAt: iso(-3 * H) })
  assert.equal(P.entryAt(meta), NOW - 1 * H)
})

test("a reactivated lead that left the window falls back to its normal block", () => {
  const l = lead({ stage: "contacted", createdAt: iso(-20 * D), receivedAt: iso(-3 * D), lastContactAt: iso(-10 * D) })
  assert.equal(pr(l).block, 5)
})

/* ------------------------------------------------------ meetings & block 1 */

test("imminent meeting beats any new lead; 3 h ahead is the edge", () => {
  const l = lead({ id: "m", stage: "appointment", lastContactAt: iso(-3 * D), createdAt: iso(-5 * D) })
  assert.equal(pr(l, [appt({ leadId: "m", scheduledAt: iso(3 * H) })]).block, 1)
  const later = pr(l, [appt({ leadId: "m", scheduledAt: iso(3 * H + 60e3) })])
  assert.equal(later.block, 3)
  assert.equal(later.action.kind, "confirm_appointment")
})

test("a meeting that started offers 'Fue cita' (block 1, then block 3 after 12 h)", () => {
  const l = lead({ id: "m", stage: "appointment", lastContactAt: iso(-3 * D), createdAt: iso(-5 * D) })
  const just = pr(l, [appt({ id: "j", leadId: "m", scheduledAt: iso(-1 * H) })])
  assert.equal(just.block, 1)
  assert.equal(just.action.kind, "appointment_result")
  assert.equal(just.resultAppointmentId, "j")
  const old = pr(l, [appt({ id: "o", leadId: "m", scheduledAt: iso(-20 * H) })])
  assert.equal(old.block, 3)
  assert.equal(old.action.kind, "appointment_result")
  assert.equal(old.resultAppointmentId, "o")
  // a future meeting is never offered as "Fue cita"
  assert.equal(pr(l, [appt({ leadId: "m", scheduledAt: iso(1 * H) })]).resultAppointmentId, null)
})

test("meeting beyond 24 h: block 5 with high score and the date as label", () => {
  const l = lead({ id: "m", stage: "appointment", lastContactAt: iso(-3 * D), createdAt: iso(-5 * D) })
  const p = pr(l, [appt({ leadId: "m", scheduledAt: iso(3 * D) })])
  assert.equal(p.block, 5)
  assert.equal(p.action.kind, "appointment_later")
  assert.equal(p.score, 50)
  assert.equal(p.temperature, "hot")
})

test("no-show or cancellation in the last 72 h asks to reschedule", () => {
  const l = lead({ id: "m", stage: "follow_up", lastContactAt: iso(-3 * D), createdAt: iso(-9 * D) })
  const p = pr(l, [appt({ leadId: "m", scheduledAt: iso(-1 * D), status: "no_show", updatedAt: iso(-20 * H) })])
  assert.equal(p.block, 3)
  assert.equal(p.action.kind, "reschedule")
  const old = pr(l, [appt({ leadId: "m", scheduledAt: iso(-5 * D), status: "cancelled", updatedAt: iso(-4 * D) })])
  assert.equal(old.block, 5)
})

test("appointments of another lead or another workspace are ignored", () => {
  const l = lead({ id: "m", stage: "contacted", lastContactAt: iso(-1 * D), createdAt: iso(-5 * D) })
  assert.equal(pr(l, [appt({ leadId: "other", scheduledAt: iso(1 * H) })]).block, 5)
  assert.equal(pr(l, [appt({ leadId: "m", workspaceId: "ws2", scheduledAt: iso(1 * H) })]).block, 5)
})

/* -------------------------------------------------- "Llamar después" (3/5) */

test("'Llamar después' takes a new lead out of block 2", () => {
  const today = pr(lead({ nextFollowUpAt: iso(2 * H) }))
  assert.equal(today.block, 3)
  assert.equal(today.action.kind, "follow_up_due")
  const tomorrow = pr(lead({ nextFollowUpAt: iso(1 * D) }))
  assert.equal(tomorrow.block, 5)
  assert.equal(tomorrow.action.kind, "scheduled_call")
})

test("an overdue follow-up stays in block 3 ordered by due time", () => {
  const a = lead({ id: "a", stage: "contacted", lastContactAt: iso(-2 * D), createdAt: iso(-5 * D), nextFollowUpAt: iso(-3 * H) })
  const b = lead({ id: "b", stage: "contacted", lastContactAt: iso(-2 * D), createdAt: iso(-5 * D), nextFollowUpAt: iso(1 * H) })
  assert.deepEqual(P.sortByPriority([b, a], [], NOW).map((r) => r.lead.id), ["a", "b"])
})

/* ------------------------------------------------------------- the score */

test("progress is the MAX of stage and meeting, never their sum", () => {
  const l = lead({ id: "m", stage: "interested", lastContactAt: iso(-1 * 60e3), createdAt: iso(-5 * D) })
  const withDemo = pr(l, [appt({ leadId: "m", scheduledAt: iso(-2 * D), status: "completed" })])
  assert.equal(withDemo.score, 40)
})

test("rep effort alone does not raise the score; a re-submission does", () => {
  // Contacted (lastContactAt) but still in "Nuevo": an attempt is not intent.
  const base = lead({ id: "s", stage: "new_lead", lastContactAt: iso(-1 * 60e3), createdAt: iso(-5 * D) })
  assert.equal(pr(base).block, 5)
  assert.equal(pr(base).score, 0)
  const resub = { ...base, receivedAt: iso(-3 * D) }
  assert.equal(pr(resub).score, 35)
  assert.equal(pr(resub).temperature, "warm")
  const working = { ...resub, stage: "follow_up" }
  assert.equal(pr(working).score, 60)
  assert.equal(pr(working).temperature, "hot")
})

test("retired stored stages score as the column they are shown in", () => {
  const legacy = lead({ id: "s", stage: "interested", lastContactAt: iso(-1 * 60e3), createdAt: iso(-5 * D) })
  const current = { ...legacy, stage: "follow_up" }
  assert.equal(pr(legacy).score, pr(current).score)
  assert.equal(pr(legacy).score, 25)
})

test("schedule preference and roulette are prospect signals, capped at 50", () => {
  const l = lead({
    id: "s", stage: "new_lead", lastContactAt: iso(-1 * 60e3), createdAt: iso(-5 * D), receivedAt: iso(-3 * D),
    webForm: { form: "f", schedulePreference: "sábado tarde", rouletteSpun: true },
  })
  // 0 + min(50, 35 + 20 + 5)
  assert.equal(pr(l).score, 50)
})

test("score decays with a 21-day half-life", () => {
  const l = lead({ id: "s", stage: "follow_up", lastContactAt: iso(-21 * D), createdAt: iso(-30 * D) })
  const p = pr(l)
  assert.equal(p.score, 13) // 25 × 0.5 = 12.5 → 13
  assert.equal(p.temperature, "cold")
  assert.equal(P.describeReasons(p.reasons), "seguimiento · 21 d sin movimiento")
})

test("thresholds: hot ≥ 45, warm 20–44, cold < 20", () => {
  assert.equal(P.temperatureFor(45), "hot")
  assert.equal(P.temperatureFor(44), "warm")
  assert.equal(P.temperatureFor(20), "warm")
  assert.equal(P.temperatureFor(19), "cold")
})

/* ------------------------------------------------------------ edge cases */

test("won, lost and archived go to the bottom (block 7)", () => {
  assert.equal(pr(lead({ stage: "sale" })).block, 7)
  assert.equal(pr(lead({ stage: "not_interested" })).block, 7)
  assert.equal(pr(lead({ leadType: "recruiting", stage: "rec_hired" })).block, 7)
  assert.equal(pr(lead({ archived: true })).block, 7)
})

test("no dialable phone goes to block 4 even when brand new", () => {
  assert.equal(pr(lead({ phone: "" })).block, 4)
  assert.equal(pr(lead({ phone: "", stage: "contacted", lastContactAt: iso(-D), createdAt: iso(-9 * D) })).block, 4)
})

test("legacy lead without leadType and with an invalid createdAt does not crash", () => {
  const l = lead({ leadType: undefined, createdAt: "not a date" })
  const p = pr(l)
  assert.equal(p.block, 6)
  assert.equal(p.entryAt, 0)
})

test("the comparator is total and stable on ties", () => {
  const a = lead({ id: "a", createdAt: iso(-1 * H) })
  const b = lead({ id: "b", createdAt: iso(-1 * H) })
  assert.deepEqual(P.sortByPriority([b, a], [], NOW).map((r) => r.lead.id), ["a", "b"])
})

/* ---------------------------------------------------------------- labels */

test("labels are actions, with times in the device zone", () => {
  assert.equal(P.priorityLabel(pr(ana), NOW), "Nuevo · 20 min")
  assert.equal(P.priorityLabel(pr(carla, [carlaAppt]), NOW), "Cita hoy 11:30 a.m.")
  assert.equal(P.priorityLabel(pr(gabriela), NOW), "Volvió a escribir · 1 h")
  assert.equal(P.priorityLabel(pr(diego), NOW), "Seguimiento vencido · hoy 9:00 a.m.")
  assert.equal(P.priorityLabel(pr(beto), NOW), "Revisar teléfono")
  assert.equal(P.priorityLabel(pr(fernando, [fernandoAppt]), NOW), "")
  assert.equal(P.formatPriorityWhen(NOW + D, NOW).startsWith("mañana"), true)
})

test("score reasons read in plain language", () => {
  const f = pr(fernando, [fernandoAppt])
  assert.equal(P.describeReasons(f.reasons), "cita realizada · 30 d sin movimiento")
  assert.equal(P.describeReasons([]), "sin señales")
})

/* -------------------------------------------- wiring & stored placeholder */

test("nothing writes the derived score into the lead", () => {
  const lib = read("lib/lead-priority.ts")
  assert.doesNotMatch(lib, /from "firebase|updateDoc|setDoc|writeBatch/)
  for (const p of ["components/leads/leads-view.tsx", "components/leads/lead-card.tsx", "components/leads/lead-quick-actions.tsx"]) {
    assert.doesNotMatch(read(p), /\bscore:\s*priority|temperature:\s*priority/, p)
  }
})

test("the list defaults to the priority order", () => {
  const view = read("components/leads/leads-view.tsx")
  assert.match(view, /const DEFAULT_SORT: SortKey = "priority"/)
  assert.match(view, /comparePriorityResults\(/)
  assert.match(view, /leadPriority\(l, apptsByLead\.get\(l\.id\) \?\? \[\], now\)/)
})

test("'Llamar después' writes only nextFollowUpAt; Firestore rules are untouched", () => {
  const leads = read("lib/firebase/leads.ts")
  assert.match(leads, /updateDoc\(doc\(leadsCol, lead\.id\), \{ nextFollowUpAt \}\)/)
  const rules = read("firestore.rules")
  assert.match(rules, /'lastContactAt', 'nextFollowUpAt', 'nextAction', 'notes', 'updatedAt'\]/)
})

test("quick actions reuse the existing writes", () => {
  const qa = read("components/leads/lead-quick-actions.tsx")
  assert.match(qa, /recordContact\(lead, "call"/)
  assert.match(qa, /setNextFollowUp\(/)
  assert.match(qa, /setAppointmentStatus\([^)]*"completed"/)
  assert.match(qa, /canManageAppointment\(/)
})
