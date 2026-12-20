/**
 * Regla de Tomas (2026-12-20): cuando entra un prospecto nuevo, la campanita y
 * el correo le llegan a TODO el equipo de SU workspace (cualquier rol), no solo
 * a Distribuidores y Asistentes. Nunca a otro workspace, ni a invitados que no
 * han entrado, ni a miembros desactivados. Datos ficticios.
 */
import test from "node:test"
import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const candidate of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, candidate, ...rest) } catch { /* next candidate */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const require = createRequire(import.meta.url)
const { recipientsFor, emailRecipients, newLeadEmail } = require(join(build, "lib/notifications.js"))

const member = (id, role, o = {}) => ({ id, workspaceId: "ws-apc", role, status: "active", email: `${id}@example.test`, ...o })
const TEAM = [
  member("dist", "client_admin"),
  member("asis", "manager"),
  member("vend", "sales_rep"),
  member("lect", "viewer"),
  member("legado", "sales_rep", { status: undefined }), // perfil viejo sin status = activo
  member("inv", "sales_rep", { status: "invited" }),
  member("baja", "manager", { status: "inactive" }),
  member("otro", "client_admin", { workspaceId: "ws-impact" }),
]

test("N01: campanita para TODOS los miembros activos del workspace del prospecto, cualquier rol", () => {
  const got = recipientsFor({ workspaceId: "ws-apc", assignedToId: "" }, TEAM).sort()
  assert.deepEqual(got, ["asis", "dist", "lect", "legado", "vend"])
})

test("N02: correo para los mismos, sin otro workspace, invitados ni bajas; respeta quien lo apagó", () => {
  const team = TEAM.map((m) => (m.id === "lect" ? { ...m, emailNewLeadNotifications: false } : m))
  const got = emailRecipients({ workspaceId: "ws-apc" }, team).sort()
  assert.deepEqual(got, ["asis@example.test", "dist@example.test", "legado@example.test", "vend@example.test"])
})

test("N03: el otro workspace solo avisa a los suyos", () => {
  assert.deepEqual(recipientsFor({ workspaceId: "ws-impact" }, TEAM), ["otro"])
  assert.deepEqual(emailRecipients({ workspaceId: "ws-impact" }, TEAM), ["otro@example.test"])
})

test("N04: el asignado recibe aunque ya era miembro (sin duplicarse)", () => {
  assert.deepEqual(recipientsFor({ workspaceId: "ws-apc", assignedToId: "vend" }, TEAM).filter((id) => id === "vend"), ["vend"])
})

test("N05: el correo ya no dice que es solo para Distribuidores o Asistentes", () => {
  const mail = newLeadEmail({ id: "L1", name: "Prospecto QA", phone: "+15550000000", leadType: "sales", source: "whatsapp", createdAt: "2026-12-20T16:00:00Z" }, "whatsapp-bot", "APC Millenium", "https://app.example.test")
  assert.match(mail.html, /eres parte del equipo de APC Millenium/)
  assert.doesNotMatch(mail.html, /Distribuidor o Asistente/)
})
