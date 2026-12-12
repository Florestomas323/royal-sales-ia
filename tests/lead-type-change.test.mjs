// QA 2026-12-11, caso E05 — updateLeadType denegado por nulos de cierre.
//
// updateLeadType() always wrote `closedValue: null, closedAt: null`. On a lead
// that never had those fields, that ADDS two keys: the Rules see a change of
// closing data outside a real won transition (closingInvariants, rule 2) and
// refuse the whole write. The fix writes a closing field only when it holds a
// value; the rule — which protects the closing invariant — is unchanged.
//
// Executed against the real code (.test-build) and the real firestore.rules
// (tests/helpers/rules-engine.mjs).
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import Module, { createRequire } from "node:module"
import { loadRules, evaluateBatch } from "./helpers/rules-engine.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")

// The compiled output keeps the `@/…` path alias, which Node does not know.
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const candidate of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, candidate, ...rest) } catch { /* try the next one */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const require = createRequire(import.meta.url)
const { leadTypeChangeFields } = require(join(build, "lib/leads.js"))

const RULES = loadRules(readFileSync(join(root, "firestore.rules"), "utf8"))

const baseLead = {
  workspaceId: "ws-A", name: "María", phone: "+15555550100", email: "", source: "meta",
  campaignId: "", campaignName: "", score: 50, temperature: "warm", stage: "follow_up",
  assignedToId: "u-tm", potentialValue: 0, createdAt: "2025-03-01T00:00:00Z",
  lastContactAt: null, nextFollowUpAt: null, nextAction: "", attribution: { platform: "meta" },
  clientId: "", leadType: "sales",
}
const recruitingLead = { ...baseLead, leadType: "recruiting", stage: "rec_contacted" }
const wonSale = { ...baseLead, stage: "sale", closedValue: 5000, closedAt: "2026-11-01T00:00:00Z" }
const hired = { ...baseLead, leadType: "recruiting", stage: "rec_hired", closedAt: "2026-11-01T00:00:00Z" }

const memberships = {
  "memberships/auth-ca": { workspaceId: "ws-A", role: "client_admin", userId: "u-ca", email: "ca@x.com", status: "active" },
  "memberships/auth-mg": { workspaceId: "ws-A", role: "manager", userId: "u-mg", email: "mg@x.com", status: "active" },
  "memberships/auth-tm": { workspaceId: "ws-A", role: "sales_rep", userId: "u-tm", email: "tm@x.com", status: "active" },
  "memberships/auth-out": { workspaceId: "ws-B", role: "client_admin", userId: "u-out", email: "o@x.com", status: "active" },
  "memberships/auth-off": { workspaceId: "ws-A", role: "client_admin", userId: "u-off", email: "f@x.com", status: "inactive" },
}

function write(uid, lead, data) {
  return evaluateBatch(RULES, {
    before: { ...memberships, "leads/L": lead },
    auth: { uid, token: {} },
    writes: [{ path: "leads/L", op: "update", data }],
  })
}

/* ------------------------------------------------------- the helper */

test("a lead without closing data changes type WITHOUT writing closing fields", () => {
  assert.deepEqual(leadTypeChangeFields(baseLead, "recruiting"), { leadType: "recruiting", stage: "rec_new" })
  assert.deepEqual(leadTypeChangeFields(recruitingLead, "sales"), { leadType: "sales", stage: "new_lead" })
  // Fields already stored as null are not "data": nothing to clear.
  assert.deepEqual(
    leadTypeChangeFields({ ...baseLead, closedValue: null, closedAt: null }, "recruiting"),
    { leadType: "recruiting", stage: "rec_new" },
  )
})

test("a won lead clears exactly the closing fields it holds", () => {
  assert.deepEqual(leadTypeChangeFields(wonSale, "recruiting"), {
    leadType: "recruiting", stage: "rec_new", closedValue: null, closedAt: null,
  })
  assert.deepEqual(leadTypeChangeFields(hired, "sales"), { leadType: "sales", stage: "new_lead", closedAt: null })
})

/* --------------------------------------- E05 against the real rules */

test("ROOT CAUSE: the former payload (nulls on absent fields) is refused by the rules", () => {
  const r = write("auth-ca", baseLead, { leadType: "recruiting", stage: "rec_new", closedValue: null, closedAt: null })
  assert.equal(r.allowed, false)
})

for (const uid of ["auth-ca", "auth-mg"]) {
  test(`E05: ${uid === "auth-ca" ? "Distribuidor" : "Asistente"} changes ventas → reclutamiento → ventas`, () => {
    const toRec = write(uid, baseLead, leadTypeChangeFields(baseLead, "recruiting"))
    assert.equal(toRec.allowed, true)
    const back = write(uid, recruitingLead, leadTypeChangeFields(recruitingLead, "sales"))
    assert.equal(back.allowed, true)
  })
}

test("E05: a won sale / a hire changes type and loses its closing data in the same write", () => {
  assert.equal(write("auth-ca", wonSale, leadTypeChangeFields(wonSale, "recruiting")).allowed, true)
  assert.equal(write("auth-ca", hired, leadTypeChangeFields(hired, "sales")).allowed, true)
})

/* ------------------------------------- the invariant is still guarded */

test("a stale snapshot that would leave closing data behind is still refused", () => {
  // The UI thought there was nothing to clear, but the lead is a won sale.
  assert.equal(write("auth-ca", wonSale, leadTypeChangeFields(baseLead, "recruiting")).allowed, false)
})

test("a type change cannot smuggle closing data or skip the initial stage", () => {
  assert.equal(write("auth-ca", baseLead, { leadType: "recruiting", stage: "rec_new", closedValue: 99 }).allowed, false)
  assert.equal(write("auth-ca", baseLead, { leadType: "recruiting", stage: "rec_new", closedAt: "2026-12-11" }).allowed, false)
  assert.equal(write("auth-ca", baseLead, { leadType: "recruiting", stage: "rec_hired", closedAt: "2026-12-11" }).allowed, false)
})

test("Telemarketing, a deactivated admin and an admin of another workspace cannot change the type", () => {
  for (const uid of ["auth-tm", "auth-off", "auth-out"]) {
    assert.equal(write(uid, baseLead, leadTypeChangeFields(baseLead, "recruiting")).allowed, false, uid)
  }
})

test("the type-change write stays well inside the expression budget", () => {
  const r = write("auth-ca", wonSale, leadTypeChangeFields(wonSale, "recruiting"))
  assert.ok(r.expressions <= 800, `${r.expressions} expressions`)
})

/* ------------------------------------------------------ the call site */

test("updateLeadType writes leadTypeChangeFields, never literal closing nulls", () => {
  const src = readFileSync(join(root, "lib/firebase/leads.ts"), "utf8")
  const fn = src.slice(src.indexOf("export async function updateLeadType("), src.indexOf("export async function recordContact("))
  assert.match(fn, /leadTypeChangeFields\(lead, leadType\)/)
  assert.doesNotMatch(fn, /closedValue:\s*null|closedAt:\s*null/)
  const sheet = readFileSync(join(root, "components/leads/lead-detail-sheet.tsx"), "utf8")
  assert.match(sheet, /updateLeadType\(lead, nextType\)/, "the sheet passes the lead it shows, closing fields included")
})
