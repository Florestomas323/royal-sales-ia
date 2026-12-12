// QA 2026-12-11, caso D11 — cambiar el rol de un miembro daba 403 siempre.
//
// Runs the REAL firestore.rules through tests/helpers/rules-engine.mjs: the
// three writes updateMemberRole() commits in one transaction (workspace seat
// ledger + team profile + membership), checked like Firestore checks a batch
// (get() on the state before, getAfter() on the state after the whole batch),
// with an expression counter.
//
// Root cause: every condition was TRUE, but the workspace ledger check of a
// two-op write (remove from role A + add to role B) evaluated ~1,000
// expressions — Firestore's per-request limit — so the write was refused with
// PERMISSION_DENIED. One-op writes (invite, deactivate) stayed just under it.
//
// These tests pin both halves of the fix: the role change is ALLOWED in both
// directions, for both admin roles, for active and invited members, in both
// op orders, well under the budget; and every seat-ledger attack the old rule
// refused is still refused.
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { loadRules, evaluateBatch, serverTime } from "./helpers/rules-engine.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const RULES = loadRules(readFileSync(join(root, "firestore.rules"), "utf8"))

/**
 * Upper bound for any single write of these flows, in the engine's count.
 * The pre-fix two-op ledger write measured 1,000 here (the real limit), the
 * one-op writes that worked in production ~800. Staying under 800 keeps a
 * margin of the same size the working flows already had.
 */
const BUDGET = 800

const WS = "ws-A"
const auth = (uid) => ({ uid, token: { email: `${uid}@x.com`, email_verified: true } })
const emptySeats = () => ({ client_admin: [], manager: [], sales_rep: [] })

/**
 * A workspace with a ledger, the caller (an admin of WS) and a target member X.
 *   status "invited" → X has no membership yet (authUid null)
 */
function world({ callerRole = "client_admin", targetRole = "manager", targetStatus = "active", extra = {} } = {}) {
  const claimed = targetStatus !== "invited"
  const seats = emptySeats()
  if (callerRole !== "super_admin") seats[callerRole].push("u-caller")
  if (targetStatus !== "inactive" && targetRole in seats) seats[targetRole].push("u-x")
  const s = {
    "memberships/auth-caller": {
      workspaceId: callerRole === "super_admin" ? "ws-home" : WS, role: callerRole, userId: "u-caller",
      email: "auth-caller@x.com", status: "active", createdAt: "x",
    },
    "users/u-caller": { workspaceId: WS, role: callerRole === "super_admin" ? "client_admin" : callerRole, status: "active", authUid: "auth-caller", name: "c", email: "auth-caller@x.com" },
    "users/u-x": { workspaceId: WS, role: targetRole, status: targetStatus, authUid: claimed ? "auth-x" : null, name: "x", email: "x@x.com" },
    "workspaces/ws-A": { name: "APC", seats, seatOps: [{ kind: "add", role: targetRole, userId: "u-x" }] },
    ...extra,
  }
  if (claimed) {
    s["memberships/auth-x"] = { workspaceId: WS, role: targetRole, userId: "u-x", email: "x@x.com", status: targetStatus, createdAt: "x" }
  }
  return s
}

/** Exactly the writes updateMemberRole() commits (lib/firebase/collections.ts). */
function roleChangeWrites(before, from, to, { order = "remove-first", seats, seatOps, profileRole = to, membershipRole = to } = {}) {
  const next = seats ?? (() => {
    const out = structuredClone(before["workspaces/ws-A"].seats)
    for (const r of Object.keys(out)) out[r] = out[r].filter((id) => id !== "u-x")
    out[to].push("u-x")
    return out
  })()
  const rm = { kind: "remove", role: from, userId: "u-x" }
  const add = { kind: "add", role: to, userId: "u-x" }
  const writes = [
    { path: "workspaces/ws-A", op: "update", data: { seats: next, seatOps: seatOps ?? (order === "remove-first" ? [rm, add] : [add, rm]), updatedAt: serverTime } },
    { path: "users/u-x", op: "update", data: { role: profileRole, updatedAt: serverTime } },
  ]
  if (before["memberships/auth-x"]) writes.push({ path: "memberships/auth-x", op: "update", data: { role: membershipRole } })
  return writes
}

const commit = (before, writes, uid = "auth-caller") => evaluateBatch(RULES, { before, writes, auth: auth(uid) })
const describe = (r) => r.perWrite.map((w) => `${w.path}: ${w.allowed ? "ok" : "DENIED"} (${w.expressions})`).join(", ")

/* ------------------------------------------------- D11: the change works */

for (const callerRole of ["client_admin", "manager"]) {
  for (const targetStatus of ["active", "invited"]) {
    for (const [from, to] of [["manager", "sales_rep"], ["sales_rep", "manager"], ["client_admin", "sales_rep"], ["sales_rep", "client_admin"]]) {
      for (const order of ["remove-first", "add-first"]) {
        test(`D11: ${callerRole} changes an ${targetStatus} member ${from} → ${to} (${order})`, () => {
          const before = world({ callerRole, targetRole: from, targetStatus })
          const r = commit(before, roleChangeWrites(before, from, to, { order }))
          assert.equal(r.allowed, true, describe(r))
          for (const w of r.perWrite) {
            assert.ok(w.expressions <= BUDGET, `${w.path} evaluates ${w.expressions} expressions (budget ${BUDGET})`)
          }
        })
      }
    }
  }
}

test("D11: a member that is not seated (viewer, legacy) can be given a seat role with a single add op", () => {
  const before = world({ targetRole: "viewer", targetStatus: "active" })
  const seats = structuredClone(before["workspaces/ws-A"].seats)
  seats.manager.push("u-x")
  const r = commit(before, roleChangeWrites(before, "viewer", "manager", {
    seats, seatOps: [{ kind: "add", role: "manager", userId: "u-x" }],
  }))
  assert.equal(r.allowed, true, describe(r))
})

test("the one-op flows keep working: invite, deactivate, reactivate", () => {
  // invite (createUser)
  {
    const before = world()
    const seats = structuredClone(before["workspaces/ws-A"].seats)
    seats.sales_rep.push("u-new")
    const r = commit(before, [
      { path: "workspaces/ws-A", op: "update", data: { seats, seatOps: [{ kind: "add", role: "sales_rep", userId: "u-new" }], updatedAt: serverTime } },
      { path: "users/u-new", op: "set", data: { workspaceId: WS, authUid: null, name: "n", email: "n@x.com", role: "sales_rep", avatarColor: "#000", status: "invited", assignedLeads: 0, appointments: 0, sales: 0 } },
    ])
    assert.equal(r.allowed, true, describe(r))
  }
  // deactivate (setMemberStatus inactive)
  {
    const before = world()
    const seats = structuredClone(before["workspaces/ws-A"].seats)
    seats.manager = []
    const r = commit(before, [
      { path: "workspaces/ws-A", op: "update", data: { seats, seatOps: [{ kind: "remove", role: "manager", userId: "u-x" }], updatedAt: serverTime } },
      { path: "users/u-x", op: "update", data: { status: "inactive", updatedAt: serverTime } },
      { path: "memberships/auth-x", op: "update", data: { status: "inactive" } },
    ])
    assert.equal(r.allowed, true, describe(r))
  }
  // reactivate (setMemberStatus active)
  {
    const before = world({ targetStatus: "inactive" })
    const seats = structuredClone(before["workspaces/ws-A"].seats)
    seats.manager.push("u-x")
    const r = commit(before, [
      { path: "workspaces/ws-A", op: "update", data: { seats, seatOps: [{ kind: "add", role: "manager", userId: "u-x" }], updatedAt: serverTime } },
      { path: "users/u-x", op: "update", data: { status: "active", updatedAt: serverTime } },
      { path: "memberships/auth-x", op: "update", data: { status: "active" } },
    ])
    assert.equal(r.allowed, true, describe(r))
  }
})

/* ------------------------------------ the ledger stays exactly as strict */

/** Only the workspace write, so each case isolates the ledger rule. */
function ledgerOnly(before, seats, seatOps, uid = "auth-caller") {
  return evaluateBatch(RULES, {
    before,
    auth: auth(uid),
    writes: [{ path: "workspaces/ws-A", op: "update", data: { seats, seatOps, updatedAt: serverTime } }],
  }).perWrite[0].allowed
}

test("a role change whose PROFILE does not move is refused (no seat move without the profile)", () => {
  const before = world()
  const r = commit(before, roleChangeWrites(before, "manager", "sales_rep", { profileRole: "manager", membershipRole: "manager" }))
  assert.equal(r.allowed, false)
})

test("a role change whose MEMBERSHIP does not move is refused (old permissions would survive)", () => {
  const before = world()
  const r = commit(before, roleChangeWrites(before, "manager", "sales_rep", { membershipRole: "manager" }))
  assert.equal(r.allowed, false)
})

test("manager → sales_rep that leaves the member in the manager list too is refused", () => {
  const before = world()
  const seats = { ...emptySeats(), client_admin: ["u-caller"], manager: ["u-x"], sales_rep: ["u-x"] }
  const r = commit(before, roleChangeWrites(before, "manager", "sales_rep", {
    seats, seatOps: [{ kind: "add", role: "sales_rep", userId: "u-x" }],
  }))
  assert.equal(r.allowed, false)
})

test("THE ATTACK: [A,B] → [A] declared as a no-op 'add A' is refused", () => {
  const before = world({ extra: { "users/u-b": { workspaceId: WS, role: "manager", status: "active", authUid: "auth-b" } } })
  before["workspaces/ws-A"].seats.manager = ["u-x", "u-b"]
  const seats = { ...before["workspaces/ws-A"].seats, manager: ["u-x"] }
  assert.equal(ledgerOnly(before, seats, [{ kind: "add", role: "manager", userId: "u-x" }]), false)
})

test("an undeclared holder cannot enter or leave alongside a declared op", () => {
  const before = world({ extra: { "users/u-z": { workspaceId: WS, role: "manager", status: "active", authUid: null } } })
  // Declared: remove X from manager. Actual: X leaves AND Z silently enters.
  const seats = { ...before["workspaces/ws-A"].seats, manager: ["u-z"] }
  before["users/u-x"] = { ...before["users/u-x"], status: "inactive" }
  assert.equal(ledgerOnly(before, seats, [{ kind: "remove", role: "manager", userId: "u-x" }]), false)
  // Declared: add X to sales_rep. Actual: X enters AND the caller silently leaves client_admin.
  const seats2 = { ...emptySeats(), manager: ["u-x"], sales_rep: ["u-x"] }
  assert.equal(ledgerOnly(world(), seats2, [{ kind: "add", role: "sales_rep", userId: "u-x" }]), false)
})

test("two ops about two different people are refused (new, stricter)", () => {
  // Both ops are individually honest (Y invited into sales_rep, X deactivated
  // out of manager) — the former rule accepted this; no app flow writes it.
  const before = world({ extra: { "users/u-y": { workspaceId: WS, role: "sales_rep", status: "invited", authUid: null } } })
  before["users/u-x"] = { ...before["users/u-x"], status: "inactive" }
  const seats = { ...before["workspaces/ws-A"].seats, manager: [], sales_rep: ["u-y"] }
  assert.equal(ledgerOnly(before, seats, [
    { kind: "add", role: "sales_rep", userId: "u-y" },
    { kind: "remove", role: "manager", userId: "u-x" },
  ]), false)
})

test("a removal declared for somebody who was never seated is refused", () => {
  const before = world({ extra: { "users/u-z": { workspaceId: WS, role: "manager", status: "inactive", authUid: null } } })
  assert.equal(ledgerOnly(before, before["workspaces/ws-A"].seats, [{ kind: "remove", role: "manager", userId: "u-z" }]), false)
})

test("an op about a profile of ANOTHER workspace is refused", () => {
  const before = world({ extra: { "users/u-foreign": { workspaceId: "ws-B", role: "manager", status: "active", authUid: null } } })
  const seats = { ...before["workspaces/ws-A"].seats, sales_rep: ["u-foreign"] }
  assert.equal(ledgerOnly(before, seats, [{ kind: "add", role: "sales_rep", userId: "u-foreign" }]), false)
})

test("a third seat of a role is refused", () => {
  const before = world({ targetRole: "sales_rep", extra: { "users/u-tm2": { workspaceId: WS, role: "sales_rep", status: "active", authUid: "a" } } })
  before["workspaces/ws-A"].seats.sales_rep = ["u-x", "u-tm2"]
  before["users/u-y"] = { workspaceId: WS, role: "manager", status: "active", authUid: "auth-y" }
  before["workspaces/ws-A"].seats.manager = ["u-y"]
  // u-y: manager → sales_rep while sales_rep already holds two.
  const r = commit({ ...before, "memberships/auth-y": { workspaceId: WS, role: "manager", userId: "u-y", email: "y@x.com", status: "active" } }, [
    { path: "workspaces/ws-A", op: "update", data: { seats: { ...before["workspaces/ws-A"].seats, manager: [], sales_rep: ["u-x", "u-tm2", "u-y"] }, seatOps: [{ kind: "remove", role: "manager", userId: "u-y" }, { kind: "add", role: "sales_rep", userId: "u-y" }], updatedAt: serverTime } },
    { path: "users/u-y", op: "update", data: { role: "sales_rep", updatedAt: serverTime } },
    { path: "memberships/auth-y", op: "update", data: { role: "sales_rep" } },
  ])
  assert.equal(r.allowed, false)
})

test("escalating a member to super_admin is refused", () => {
  const before = world()
  const r = commit(before, [
    { path: "users/u-x", op: "update", data: { role: "super_admin", updatedAt: serverTime } },
    { path: "memberships/auth-x", op: "update", data: { role: "super_admin" } },
  ])
  assert.equal(r.allowed, false)
})

test("smuggling another workspace field (plan) with the ledger is refused", () => {
  const before = world()
  const r = commit(before, roleChangeWrites(before, "manager", "sales_rep").map((w) =>
    w.path === "workspaces/ws-A" ? { ...w, data: { ...w.data, plan: "enterprise" } } : w))
  assert.equal(r.allowed, false)
})

test("multi-tenant: an admin of ANOTHER workspace cannot change a role here", () => {
  const before = world({
    extra: { "memberships/auth-out": { workspaceId: "ws-B", role: "client_admin", userId: "u-out", email: "o@x.com", status: "active" } },
  })
  const r = commit(before, roleChangeWrites(before, "manager", "sales_rep"), "auth-out")
  assert.equal(r.allowed, false)
  for (const w of r.perWrite) assert.equal(w.allowed, false, `${w.path} must be refused for a foreign admin`)
})

test("Telemarketing, viewers and deactivated admins cannot change a role", () => {
  for (const [role, status] of [["sales_rep", "active"], ["viewer", "active"], ["client_admin", "inactive"], ["manager", "inactive"]]) {
    const before = world({
      extra: { "memberships/auth-low": { workspaceId: WS, role, userId: "u-low", email: "l@x.com", status } },
    })
    const r = commit(before, roleChangeWrites(before, "manager", "sales_rep"), "auth-low")
    assert.equal(r.allowed, false, `${role}/${status} must be refused`)
  }
})

test("building a ledger from scratch stays super admin only", () => {
  const before = world()
  delete before["workspaces/ws-A"].seats
  delete before["workspaces/ws-A"].seatOps
  const seats = { ...emptySeats(), client_admin: ["u-caller"], manager: ["u-x"] }
  const ops = [{ kind: "add", role: "manager", userId: "u-x" }]
  assert.equal(ledgerOnly(before, seats, ops), false, "a workspace admin must not initialise a ledger")
  before["memberships/auth-sa"] = { workspaceId: "ws-home", role: "super_admin", userId: "u-sa", email: "s@x.com", status: "active" }
  assert.equal(ledgerOnly(before, seats, ops, "auth-sa"), true, "the super admin repair tool may")
})

test("the rules no longer re-read seatOps through request.resource.data in the per-role checks", () => {
  // Guard against reintroducing the expensive pattern: the per-role check must
  // work on values passed down, not on request/resource paths.
  const text = readFileSync(join(root, "firestore.rules"), "utf8")
  const fn = text.slice(text.indexOf("function roleListOnlyChangedByOps("), text.indexOf("function seatChangeOfPerson("))
  assert.doesNotMatch(fn, /request\.resource|resource\.data|seatsBefore\(|seatsAfter\(/)
})
