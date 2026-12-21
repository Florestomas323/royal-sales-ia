/**
 * Telemarketing agenda citas (Tomas, 2026-12-21), contra el emulador REAL de
 * Firestore: un sales_rep crea citas en CUALQUIER prospecto de su workspace
 * (asignadas a sí mismo), reprograma las que creó o tiene asignadas, y nada
 * más: ni otro workspace, ni reasignar, ni borrar, ni tocar citas ajenas.
 * Datos ficticios; nada fijo de un workspace real.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing"
import { deleteDoc, doc, setDoc, updateDoc } from "firebase/firestore"

const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
const WS = "ws-team"
const OTHER = "ws-other"
const REP = { uid: "auth-rep", userId: "u-rep", role: "sales_rep", workspaceId: WS }
const REP2 = { uid: "auth-rep2", userId: "u-rep2", role: "sales_rep", workspaceId: WS }
const OWNER = { uid: "auth-owner", userId: "u-owner", role: "client_admin", workspaceId: WS }
const VIEWER = { uid: "auth-view", userId: "u-view", role: "viewer", workspaceId: WS }
const OUTSIDER = { uid: "auth-out", userId: "u-out", role: "sales_rep", workspaceId: OTHER }
const NOW = "2026-12-21T12:00:00.000Z"

let env

function appt(over = {}) {
  return {
    workspaceId: WS, leadId: "L-unassigned", leadName: "Prospecto libre", leadType: "sales",
    assignedToId: REP.userId, scheduledAt: "2026-12-22T23:00:00.000Z", durationMinutes: 60,
    type: "follow_up", status: "scheduled", createdBy: REP.userId, createdAt: NOW, updatedAt: NOW,
    ...over,
  }
}
const as = (a) => env.authenticatedContext(a.uid).firestore()

test.before(async () => {
  env = await initializeTestEnvironment({
    projectId: "royal-sales-ia-booking",
    firestore: { rules: readFileSync(join(root, "firestore.rules"), "utf8") },
  })
})
test.after(async () => { await env?.cleanup() })
test.beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    for (const a of [REP, REP2, OWNER, VIEWER, OUTSIDER]) {
      await setDoc(doc(db, "memberships", a.uid), {
        workspaceId: a.workspaceId, role: a.role, userId: a.userId, email: `${a.userId}@x.com`,
        status: "active", createdAt: "2026-01-01T00:00:00Z",
      })
      await setDoc(doc(db, "users", a.userId), {
        workspaceId: a.workspaceId, name: a.userId, email: `${a.userId}@x.com`, role: a.role,
        status: "active", authUid: a.uid, avatarColor: "#000", createdAt: "2026-01-01T00:00:00Z",
      })
    }
    const lead = (id, ws, name, assignedToId) => setDoc(doc(db, "leads", id), {
      workspaceId: ws, name, phone: "", leadType: "sales", stage: "contacted", source: "meta",
      assignedToId, archived: false, createdAt: "2026-12-01T00:00:00Z",
    })
    await lead("L-unassigned", WS, "Prospecto libre", "")
    await lead("L-colleague", WS, "Prospecto de colega", REP2.userId)
    await lead("L-mine", WS, "Prospecto mío", REP.userId)
    await lead("L-other-ws", OTHER, "Ajeno", OUTSIDER.userId)
    // Cita creada por el rep y luego reasignada a la dueña por un admin.
    await setDoc(doc(db, "appointments", "A-booked-by-rep"), appt({ assignedToId: OWNER.userId }))
    // Cita de una colega: ni creada ni asignada al rep.
    await setDoc(doc(db, "appointments", "A-colleague"), appt({
      leadId: "L-colleague", leadName: "Prospecto de colega", assignedToId: REP2.userId, createdBy: REP2.userId,
    }))
  })
})

test("Telemarketing agenda en un prospecto SIN asignar de su workspace", async () => {
  await assertSucceeds(setDoc(doc(as(REP), "appointments", "N1"), appt()))
})

test("…y en el prospecto de una colega, quedando la cita a su nombre", async () => {
  await assertSucceeds(setDoc(doc(as(REP), "appointments", "N2"),
    appt({ leadId: "L-colleague", leadName: "Prospecto de colega" })))
})

test("…y en uno propio, como antes", async () => {
  await assertSucceeds(setDoc(doc(as(REP), "appointments", "N3"), appt({ leadId: "L-mine", leadName: "Prospecto mío" })))
})

test("no puede agendar a nombre de otra persona", async () => {
  await assertFails(setDoc(doc(as(REP), "appointments", "N4"), appt({ assignedToId: REP2.userId })))
})

test("no puede agendar en un prospecto de otro workspace (aislamiento)", async () => {
  await assertFails(setDoc(doc(as(REP), "appointments", "N5"),
    appt({ leadId: "L-other-ws", leadName: "Ajeno" })))
  await assertFails(setDoc(doc(as(REP), "appointments", "N6"),
    appt({ workspaceId: OTHER, leadId: "L-other-ws", leadName: "Ajeno" })))
  await assertFails(setDoc(doc(as(OUTSIDER), "appointments", "N7"),
    appt({ assignedToId: OUTSIDER.userId, createdBy: OUTSIDER.userId })))
})

test("la cita debe describir al prospecto real (nombre verificado)", async () => {
  await assertFails(setDoc(doc(as(REP), "appointments", "N8"), appt({ leadName: "Otro nombre" })))
})

test("viewer sigue sin agendar", async () => {
  await assertFails(setDoc(doc(as(VIEWER), "appointments", "N9"),
    appt({ assignedToId: VIEWER.userId, createdBy: VIEWER.userId })))
})

test("reprograma la cita que creó aunque ahora esté asignada a otra persona", async () => {
  await assertSucceeds(updateDoc(doc(as(REP), "appointments", "A-booked-by-rep"),
    { scheduledAt: "2026-12-23T23:00:00.000Z", updatedAt: NOW }))
})

test("no la reasigna ni toca citas ajenas ni borra", async () => {
  await assertFails(updateDoc(doc(as(REP), "appointments", "A-booked-by-rep"), { assignedToId: REP.userId, updatedAt: NOW }))
  await assertFails(updateDoc(doc(as(REP), "appointments", "A-colleague"),
    { scheduledAt: "2026-12-23T23:00:00.000Z", updatedAt: NOW }))
  await assertFails(deleteDoc(doc(as(REP), "appointments", "A-booked-by-rep")))
  await assertFails(deleteDoc(doc(as(REP), "appointments", "A-colleague")))
})

test("cancela su propia cita en el prospecto de una colega (solo la cita)", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "appointments", "A-mine-on-colleague"),
      appt({ leadId: "L-colleague", leadName: "Prospecto de colega" }))
  })
  await assertSucceeds(updateDoc(doc(as(REP), "appointments", "A-mine-on-colleague"), { status: "cancelled", updatedAt: NOW }))
})
