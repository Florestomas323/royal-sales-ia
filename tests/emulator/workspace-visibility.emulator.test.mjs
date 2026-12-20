/**
 * Workspace-wide visibility, against the REAL Firestore emulator
 * (Tomas, 2026-12-20). Reproduces the real case with neutral fixtures: an
 * ACTIVE Telemarketing member with 0 assigned leads, in a workspace with 14
 * leads of which 11 are unassigned. Platform-wide: no real workspace or person.
 *
 * Run with:
 *   pnpm exec firebase emulators:exec --only firestore --project demo-royal-sales-ia \
 *     "node --test tests/emulator/workspace-visibility.emulator.test.mjs"
 * (needs @firebase/rules-unit-testing available to node; not in package.json.)
 */
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing"
import {
  collection, doc, getCountFromServer, getDoc, getDocs, query, setDoc, updateDoc, where,
} from "firebase/firestore"

const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
const WS = "ws-team"
const OTHER = "ws-other"
const REP = { uid: "auth-rep", userId: "u-rep", role: "sales_rep", workspaceId: WS }
const OWNER = { uid: "auth-owner", userId: "u-owner", role: "client_admin", workspaceId: WS }
const OUTSIDER = { uid: "auth-out", userId: "u-out", role: "sales_rep", workspaceId: OTHER }
const OUT_ADMIN = { uid: "auth-out-adm", userId: "u-out-adm", role: "client_admin", workspaceId: OTHER }

let env

test.before(async () => {
  env = await initializeTestEnvironment({
    projectId: "royal-sales-ia-visibility",
    firestore: { rules: readFileSync(join(root, "firestore.rules"), "utf8") },
  })
})
test.after(async () => { await env?.cleanup() })
test.beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    for (const a of [REP, OWNER, OUTSIDER, OUT_ADMIN]) {
      await setDoc(doc(db, "memberships", a.uid), {
        workspaceId: a.workspaceId, role: a.role, userId: a.userId, email: `${a.userId}@x.com`,
        status: "active", createdAt: "2026-01-01T00:00:00Z",
      })
      await setDoc(doc(db, "users", a.userId), {
        workspaceId: a.workspaceId, name: a.userId, email: `${a.userId}@x.com`, role: a.role,
        status: "active", authUid: a.uid, avatarColor: "#000", createdAt: "2026-01-01T00:00:00Z",
      })
    }
    for (const ws of [WS, OTHER]) {
      await setDoc(doc(db, "workspaces", ws), { name: ws, status: "active", createdAt: "2026-01-01T00:00:00Z",
        seats: { client_admin: [], manager: [], sales_rep: [] } })
    }
    // 14 leads: 11 unassigned, 3 assigned to the owner, 0 to the rep.
    for (let i = 0; i < 14; i++) {
      await setDoc(doc(db, "leads", `L${i}`), {
        workspaceId: WS, name: `Prospecto ${i}`, phone: "", leadType: "sales", stage: "new_lead",
        source: "meta", assignedToId: i < 11 ? "" : OWNER.userId, archived: false,
        createdAt: "2026-12-01T00:00:00Z",
      })
      await setDoc(doc(db, "leads", `L${i}`, "activities", "a1"), {
        workspaceId: WS, leadId: `L${i}`, type: "note", createdAt: "2026-12-01T00:00:00Z",
      })
    }
    await setDoc(doc(db, "leads", "X1"), {
      workspaceId: OTHER, name: "Ajeno", phone: "", leadType: "sales", stage: "new_lead",
      source: "meta", assignedToId: OUTSIDER.userId, archived: false, createdAt: "2026-12-01T00:00:00Z",
    })
    await setDoc(doc(db, "appointments", "A1"), {
      workspaceId: WS, leadId: "L0", leadName: "Prospecto 0", leadType: "sales", assignedToId: OWNER.userId,
      status: "scheduled", type: "demo", startsAt: "2026-12-21T15:00:00Z",
    })
    await setDoc(doc(db, "customers", "C1"), {
      workspaceId: WS, name: "Cliente", assignedToId: OWNER.userId, createdAt: "2026-12-01T00:00:00Z",
    })
    await setDoc(doc(db, "sales", "S1"), {
      workspaceId: WS, customerId: "C1", amount: 100, soldById: OWNER.userId, status: "confirmed",
      createdAt: "2026-12-01T00:00:00Z",
    })
  })
})

const as = (a) => env.authenticatedContext(a.uid, { email: `${a.userId}@x.com`, email_verified: true }).firestore()
const inWs = (db, col, ws) => query(collection(db, col), where("workspaceId", "==", ws))

test("Telemarketing with 0 assigned reads ALL 14 leads of its workspace (the incident)", async () => {
  const db = as(REP)
  const snap = await assertSucceeds(getDocs(inWs(db, "leads", WS)))
  assert.equal(snap.size, 14)
  assert.equal(snap.docs.filter((d) => !d.data().assignedToId).length, 11)
  const count = await assertSucceeds(getCountFromServer(inWs(db, "leads", WS)))
  assert.equal(count.data().count, 14)
  await assertSucceeds(getDoc(doc(db, "leads", "L13")))
  await assertSucceeds(getDocs(collection(db, "leads", "L0", "activities")))
})

test("…and the workspace's appointments, customers and sales (Command Center figures)", async () => {
  const db = as(REP)
  assert.equal((await assertSucceeds(getDocs(inWs(db, "appointments", WS)))).size, 1)
  assert.equal((await assertSucceeds(getDocs(inWs(db, "customers", WS)))).size, 1)
  assert.equal((await assertSucceeds(getDocs(inWs(db, "sales", WS)))).size, 1)
})

test("isolation: a member of another workspace sees none of it (rep or admin)", async () => {
  for (const a of [OUTSIDER, OUT_ADMIN]) {
    const db = as(a)
    await assertFails(getDocs(inWs(db, "leads", WS)))
    await assertFails(getDoc(doc(db, "leads", "L0")))
    await assertFails(getDocs(collection(db, "leads", "L0", "activities")))
    await assertFails(getDocs(inWs(db, "appointments", WS)))
    await assertFails(getDocs(inWs(db, "customers", WS)))
    await assertFails(getDocs(inWs(db, "sales", WS)))
    await assertFails(getCountFromServer(inWs(db, "leads", WS)))
  }
  // And the rep cannot reach the other workspace's lead either.
  await assertFails(getDoc(doc(as(REP), "leads", "X1")))
})

test("an unfiltered collection read is still refused (no cross-tenant listing)", async () => {
  await assertFails(getDocs(collection(as(REP), "leads")))
})

test("a deactivated member reads nothing", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "memberships", REP.uid), { status: "inactive" }, { merge: true })
  })
  await assertFails(getDocs(inWs(as(REP), "leads", WS)))
})

test("writes are unchanged: the rep still cannot edit a lead that is not assigned to them", async () => {
  await assertFails(updateDoc(doc(as(REP), "leads", "L0"), { nextAction: "llamar", updatedAt: "2026-12-20T00:00:00Z" }))
  await assertFails(updateDoc(doc(as(REP), "leads", "L0"), { assignedToId: REP.userId }))
})
