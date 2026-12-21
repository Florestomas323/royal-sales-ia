// The three quick actions of the Prospectos list, evaluated against the WHOLE
// firestore.rules with the local engine (tests/helpers/rules-engine.mjs),
// expression budget included. firestore.rules is NOT modified by this
// feature: these tests prove the existing rules already accept exactly these
// writes, from exactly the roles that see the buttons. The official emulator
// cases live in tests/emulator/rules.emulator.test.mjs.
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { loadRules, evaluateBatch } from "./helpers/rules-engine.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const RULES = loadRules(readFileSync(join(root, "firestore.rules"), "utf8"))

const lead = {
  workspaceId: "ws-A", name: "María", phone: "+15555550100", email: "", source: "meta",
  campaignId: "", campaignName: "", score: 50, temperature: "warm", stage: "new_lead",
  assignedToId: "u-tm", potentialValue: 0, createdAt: "2026-12-12T15:40:00Z",
  lastContactAt: null, nextFollowUpAt: null, nextAction: "", attribution: { platform: "meta" },
  clientId: "", leadType: "sales",
}
const otherRepsLead = { ...lead, assignedToId: "u-other" }

const memberships = {
  "memberships/auth-ca": { workspaceId: "ws-A", role: "client_admin", userId: "u-ca", email: "ca@x.com", status: "active" },
  "memberships/auth-mg": { workspaceId: "ws-A", role: "manager", userId: "u-mg", email: "mg@x.com", status: "active" },
  "memberships/auth-tm": { workspaceId: "ws-A", role: "sales_rep", userId: "u-tm", email: "tm@x.com", status: "active" },
  "memberships/auth-vw": { workspaceId: "ws-A", role: "viewer", userId: "u-vw", email: "vw@x.com", status: "active" },
  "memberships/auth-out": { workspaceId: "ws-B", role: "client_admin", userId: "u-out", email: "o@x.com", status: "active" },
}

const WHEN = "2026-12-12T18:00:00.000Z"

function followUp(uid, current, value) {
  // The exact payload of setNextFollowUp().
  return evaluateBatch(RULES, {
    before: { ...memberships, "leads/L": current },
    auth: { uid, token: {} },
    writes: [{ path: "leads/L", op: "update", data: { nextFollowUpAt: value } }],
  })
}

test("'Llamar después': admin, assistant and the assigned rep may set and clear it", () => {
  for (const uid of ["auth-ca", "auth-mg", "auth-tm"]) {
    assert.equal(followUp(uid, lead, WHEN).allowed, true, `${uid} set`)
    assert.equal(followUp(uid, { ...lead, nextFollowUpAt: WHEN }, null).allowed, true, `${uid} clear`)
  }
})

test("'Llamar después' is refused to a viewer, another workspace, and a rep on someone else's lead", () => {
  assert.equal(followUp("auth-vw", lead, WHEN).allowed, false)
  assert.equal(followUp("auth-out", lead, WHEN).allowed, false)
  assert.equal(followUp("auth-tm", otherRepsLead, WHEN).allowed, false)
})

test("'Llamar después' keeps the shape check: a number is refused", () => {
  assert.equal(followUp("auth-ca", lead, 123).allowed, false)
})

test("'Llamar después' stays well inside the expression budget", () => {
  for (const uid of ["auth-ca", "auth-tm"]) {
    const r = followUp(uid, lead, WHEN)
    assert.ok(r.expressions <= 800, `${uid}: ${r.expressions} expressions`)
  }
})

/* ------------------------------------------------ "Fue cita" (appointment) */

const appointment = {
  workspaceId: "ws-A", leadId: "L", leadName: "María", leadType: "sales", assignedToId: "u-tm",
  scheduledAt: "2026-12-12T15:00:00.000Z", durationMinutes: 60, type: "demo", status: "scheduled",
  createdBy: "u-tm", createdAt: "2026-12-10T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z",
  location: { addressLine1: "1 Main St", city: "Dallas", state: "TX", postalCode: "75244" },
}

function complete(uid, appt = appointment) {
  // The exact payload of setAppointmentStatus(id, "completed").
  return evaluateBatch(RULES, {
    before: { ...memberships, "leads/L": lead, "appointments/A": appt },
    auth: { uid, token: {} },
    writes: [{ path: "appointments/A", op: "update", data: { status: "completed", updatedAt: "2026-12-12T16:30:00.000Z" } }],
  })
}

test("'Fue cita': admin, assistant and the rep the meeting belongs to may complete it", () => {
  for (const uid of ["auth-ca", "auth-mg", "auth-tm"]) {
    assert.equal(complete(uid).allowed, true, uid)
  }
})

test("'Fue cita' is refused to a viewer, another workspace, and a rep on someone else's meeting", () => {
  assert.equal(complete("auth-vw").allowed, false)
  assert.equal(complete("auth-out").allowed, false)
  // Someone else's = neither assigned to nor booked by the rep (2026-12-21:
  // a rep also manages the meetings they booked).
  assert.equal(complete("auth-tm", { ...appointment, assignedToId: "u-other", createdBy: "u-other" }).allowed, false)
  assert.equal(complete("auth-tm", { ...appointment, assignedToId: "u-other" }).allowed, true)
})
