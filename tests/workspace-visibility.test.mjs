/**
 * Regression (Tomas, 2026-12-20): an ACTIVE Telemarketing member with 0 leads
 * assigned saw a Command Center full of zeros in a workspace with 14 leads
 * (11 unassigned), because every read was narrowed to `assignedToId == me`.
 * Visibility is now workspace-wide for every member; writes still follow
 * assignment. Platform-wide: nothing here names a real workspace or person.
 * The Rules side runs against the real emulator in
 * tests/emulator/workspace-visibility.emulator.test.mjs.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import Module from "node:module"
import { createRequire } from "node:module"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const c of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, c, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const require = createRequire(import.meta.url)
const vis = require(join(build, "lib/workspace-visibility.js"))
const { computeMetrics } = require(join(build, "lib/metrics.js"))
const { canEditLead } = require(join(build, "lib/leads.js"))

const RULES = readFileSync(join(root, "firestore.rules"), "utf8")
const ROLES = ["super_admin", "client_admin", "manager", "sales_rep", "viewer"]

/** The real case: 14 leads, 11 unassigned, 3 assigned to somebody else, 0 to the rep. */
function workspaceLeads(ws) {
  return Array.from({ length: 14 }, (_, i) => ({
    id: `L${i}`, workspaceId: ws, name: `Prospecto ${i}`, phone: "", email: "",
    leadType: "sales", stage: i < 2 ? "contacted" : "new_lead", source: "meta",
    assignedToId: i < 11 ? "" : "otro-vendedor", createdAt: new Date().toISOString(),
    lastContactAt: i < 2 ? new Date().toISOString() : null, archived: false,
  }))
}

test("no role narrows reads to its assignments any more", () => {
  for (const r of ROLES) assert.equal(vis.assignedReadFilter(r, "rep-1"), null, r)
  for (const r of ROLES) assert.equal(vis.readsWholeWorkspace(r), true, r)
  assert.equal(vis.readsWholeWorkspace(null), false)
})

test("the real case: Telemarketing with 0 assigned sees the 14 leads and the real metrics", () => {
  const leads = workspaceLeads("ws-x")
  // What the query returns now (workspaceId only) vs. before (assignedToId == rep).
  const filter = vis.assignedReadFilter("sales_rep", "rep-1")
  const received = leads.filter((l) => filter === null || l.assignedToId === filter)
  assert.equal(received.length, 14)
  assert.equal(received.filter((l) => !l.assignedToId).length, 11)
  const m = computeMetrics(received, { period: { key: "all", from: null } })
  assert.equal(m.leads, 14)
  assert.equal(m.contacted, 2)
  // Before the change the same rep received nothing:
  assert.equal(leads.filter((l) => l.assignedToId === "rep-1").length, 0)
})

test("writes still follow assignment: the rep cannot edit an unassigned lead", () => {
  const ctx = { role: "sales_rep", userId: "rep-1", workspaceId: "ws-x", isSuperAdmin: false }
  const [unassigned] = workspaceLeads("ws-x")
  assert.equal(canEditLead(ctx, unassigned), false)
  assert.equal(canEditLead(ctx, { ...unassigned, assignedToId: "rep-1" }), true)
  assert.equal(canEditLead({ ...ctx, workspaceId: "ws-y" }, { ...unassigned, assignedToId: "rep-1" }), false)
})

test("until the new rules are published, a refused read falls back to assigned-only (reps only)", () => {
  const denied = { code: "permission-denied" }
  assert.equal(vis.shouldFallBack("sales_rep", "rep-1", false, denied), true)
  assert.equal(vis.readFilterAfter("sales_rep", "rep-1", true), "rep-1")
  assert.equal(vis.readFilterAfter("sales_rep", "rep-1", false), null)
  // Only once, only for permission-denied, never for admins.
  assert.equal(vis.shouldFallBack("sales_rep", "rep-1", true, denied), false)
  assert.equal(vis.shouldFallBack("sales_rep", "rep-1", false, { code: "unavailable" }), false)
  assert.equal(vis.shouldFallBack("client_admin", "a-1", false, denied), false)
  assert.equal(vis.readFilterAfter("client_admin", "a-1", true), null)
})

test("rules: every workspace read is membership-wide; no read keys on assignedToId", () => {
  const block = (start) => {
    const from = RULES.indexOf(start)
    const read = RULES.indexOf("allow read:", from)
    return RULES.slice(read, RULES.indexOf(";", read))
  }
  for (const m of ["match /leads/{leadId}", "match /appointments/", "match /customers/", "match /sales/"]) {
    const read = block(m)
    assert.match(read, /isSuperAdmin\(\) \|\| isWsMember\(resource\.data\.workspaceId\)/, m)
    assert.ok(!read.includes("assignedToId"), `${m} read must not depend on assignment`)
  }
  const canSee = RULES.slice(RULES.indexOf("function canSeeLead()"))
  assert.match(canSee.slice(0, canSee.indexOf("}")), /isSuperAdmin\(\) \|\| isWsMember\(leadBefore\(\)\.workspaceId\)/)
  // isWsMember still pins the caller's own, active workspace.
  assert.match(RULES, /function inWorkspace\(ws\) \{\s*return hasMembership\(\) && ws is string && myWorkspace\(\) == ws && membershipIsActive\(\);/)
  // Rep writes keep their assignment checks.
  assert.match(RULES, /isWsRep\(resource\.data\.workspaceId\)\s*&& resource\.data\.assignedToId == myUserId\(\)/)
})

test("client hooks carry no hard-coded rep filter and no workspace/person literals", () => {
  for (const f of ["lib/firebase/leads.ts", "lib/firebase/appointments.ts", "components/customers/customers-live.tsx", "lib/royal-ai.ts"]) {
    const src = readFileSync(join(root, f), "utf8")
    assert.ok(!/role === "sales_rep" \? membership\?\.userId/.test(src), f)
    assert.ok(!/const ownOnly = role === "sales_rep"/.test(src), f)
    assert.ok(!/IS206ZW8IcWZhKAy7vNS|fuenmayor|impact/i.test(src), `${f} must not hardcode a workspace or person`)
  }
})
