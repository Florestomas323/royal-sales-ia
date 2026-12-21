// Telemarketing (sales_rep) agenda citas (Tomas, 2026-12-21): en cualquier
// prospecto activo de SU workspace, a su nombre; reprograma las que creó o
// tiene asignadas; sin administración. Aplica a todos los workspaces.
import test from "node:test"
import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const c of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, c, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const ap = require(join(build, "lib/appointments.js"))

const WS = "wsEquipo0001"
const rep = { role: "sales_rep", userId: "u-rep", workspaceId: WS, isSuperAdmin: false }

test("canSchedule: Telemarketing ve el botón de agendar; viewer no", () => {
  assert.equal(ap.canSchedule(rep), true)
  assert.equal(ap.canSchedule({ ...rep, role: "viewer" }), false)
})

test("canBookOnLead: cualquier prospecto activo de su workspace, nunca de otro", () => {
  assert.equal(ap.canBookOnLead(rep, { workspaceId: WS }), true)
  assert.equal(ap.canBookOnLead(rep, { workspaceId: "wsOtro000002" }), false)
  assert.equal(ap.canBookOnLead(rep, { workspaceId: WS, archived: true }), false)
  assert.equal(ap.canBookOnLead({ ...rep, role: "viewer" }, { workspaceId: WS }), false)
  assert.equal(ap.canBookOnLead({ ...rep, workspaceId: null }, { workspaceId: WS }), false)
  for (const role of ["client_admin", "manager"]) assert.equal(ap.canBookOnLead({ ...rep, role }, { workspaceId: WS }), true)
  assert.equal(ap.canBookOnLead({ role: "super_admin", workspaceId: null, isSuperAdmin: true }, { workspaceId: WS }), true)
})

test("Telemarketing agenda a su nombre: no agenda por otros", () => {
  assert.equal(ap.canBookForOthers(rep), false)
  assert.equal(ap.canBookForOthers({ role: "manager", isSuperAdmin: false }), true)
})

test("canManageAppointment: las que creó o tiene asignadas, de su workspace", () => {
  assert.equal(ap.canManageAppointment(rep, { workspaceId: WS, assignedToId: "u-rep", createdBy: "u-x" }), true)
  assert.equal(ap.canManageAppointment(rep, { workspaceId: WS, assignedToId: "u-x", createdBy: "u-rep" }), true)
  assert.equal(ap.canManageAppointment(rep, { workspaceId: WS, assignedToId: "u-x", createdBy: "u-y" }), false)
  assert.equal(ap.canManageAppointment(rep, { workspaceId: "wsOtro000002", assignedToId: "u-rep", createdBy: "u-rep" }), false)
})

test("cancelar en el prospecto de una colega no intenta mover su etapa", () => {
  assert.equal(ap.canMoveLeadStage({ role: "sales_rep", userId: "u-rep" }, { assignedToId: "u-colega" }), false)
  assert.equal(ap.canMoveLeadStage({ role: "sales_rep", userId: "u-rep" }, { assignedToId: "" }), false)
  assert.equal(ap.canMoveLeadStage({ role: "sales_rep", userId: "u-rep" }, { assignedToId: "u-rep" }), true)
  assert.equal(ap.canMoveLeadStage({ role: "manager", userId: "u-m" }, { assignedToId: "u-colega" }), true)
})

test("selector del Calendario: solo activos de su workspace, busca por nombre o teléfono", () => {
  const leads = [
    { id: "a", name: "Ana Pérez", phone: "+1 (404) 555-0101", workspaceId: WS, createdAt: "2026-12-20T00:00:00Z" },
    { id: "b", name: "Beto Ruiz", phone: "", workspaceId: WS, createdAt: "2026-12-21T00:00:00Z" },
    { id: "c", name: "Ana Ajena", phone: "", workspaceId: "wsOtro000002", createdAt: "2026-12-21T00:00:00Z" },
    { id: "d", name: "Ana Archivada", phone: "", workspaceId: WS, archived: true, createdAt: "2026-12-21T00:00:00Z" },
  ]
  assert.deepEqual(ap.leadsToBook(leads, rep, "").map((l) => l.id), ["b", "a"])
  assert.deepEqual(ap.leadsToBook(leads, rep, "ana").map((l) => l.id), ["a"])
  assert.deepEqual(ap.leadsToBook(leads, rep, "555 0101").map((l) => l.id), ["a"])
  assert.deepEqual(ap.leadsToBook(leads, rep, "40").map((l) => l.id), [])
})

test("la ruta del servidor usa la misma política y el formulario asigna al rep", () => {
  const route = readFileSync(join(root, "app/api/appointments/route.ts"), "utf8")
  assert.match(route, /canBookOnLead\(actor, \{ workspaceId \}\)/)
  assert.match(route, /canBookForOthers\(actor\)/)
  assert.ok(!/role === "sales_rep" && lead\.assignedToId === membership\.userId/.test(route))
  const dialog = readFileSync(join(root, "components/appointments/schedule-dialog.tsx"), "utf8")
  assert.match(dialog, /canReassign \? target\.assignedToId : ownUserId/)
  const cal = readFileSync(join(root, "components/calendar/calendar-view.tsx"), "utf8")
  assert.match(cal, /canSchedule\(actor\) && \(\s*<div[^>]*>\s*<NewAppointment /)
  const rules = readFileSync(join(root, "firestore.rules"), "utf8")
  assert.ok(!rules.includes("repOwnsReferencedLead"))
  assert.match(rules, /resource\.data\.assignedToId == myUserId\(\) \|\| resource\.data\.createdBy == myUserId\(\)/)
  assert.match(rules, /allow delete: if isSuperAdmin\(\) \|\| isWsClientAdmin\(resource\.data\.workspaceId\);/)
})
