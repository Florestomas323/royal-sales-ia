// Chatbot · Retomar / Eliminar una conversación. POST /api/chatbot ejecutado
// contra la ruta COMPILADA: auth y bot son falsos; workspace, roles y el
// reenvío al bot son reales. Solo datos ficticios.
import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)
const read = (p) => readFileSync(join(root, p), "utf8")

const state = { user: null }
const fakes = {
  "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) } },
  "@/lib/firebase/server-auth": { authenticateRequest: async () => ({ ok: true, user: state.user }) },
}
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request in fakes) return request
  if (request.startsWith("@/")) {
    for (const candidate of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, candidate, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const loadOriginal = Module._load
Module._load = function (request, ...rest) {
  if (request in fakes) return fakes[request]
  return loadOriginal.call(this, request, ...rest)
}
const { POST } = require(join(build, "app/api/chatbot/route.js"))
const bot = require(join(build, "lib/chatbot/servicio-bot.js"))

const IMPACT = "wsImpact0001"
const APC = "wsApc0002"
process.env.ROYAL_CITA_SERVICIOS = JSON.stringify({
  [IMPACT]: { url: "https://bot-impact.invalid", clave: "clave-impact-ficticia" },
  [APC]: { url: "https://bot-apc.invalid", clave: "clave-apc-ficticia" },
})
delete process.env.ROYAL_CITA_COMPARTIDOS

let llamadas = []
let respuesta = { status: 200, body: { ok: true } }
globalThis.fetch = async (url, init = {}) => {
  llamadas.push({ url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body || "null") })
  return { status: respuesta.status, json: async () => respuesta.body }
}
const member = (role, ws) => ({ uid: `uid-${role}`, membership: { role, workspaceId: ws, userId: role, status: "active" } })
const req = (body) => ({ url: "https://app.invalid/api/chatbot", json: async () => body })
const reset = () => { llamadas = []; respuesta = { status: 200, body: { ok: true } } }

test("CA01: Retomar ejecuta la acción real en el bot del workspace de la sesión, con su clave", async () => {
  reset()
  state.user = member("manager", IMPACT)
  const r = await POST(req({ accion: "retomar", id: "1555@s.whatsapp.net" }))
  assert.equal(r.status, 200)
  assert.equal(llamadas.length, 1)
  assert.equal(llamadas[0].url, "https://bot-impact.invalid/api/servicio/accion")
  assert.equal(llamadas[0].method, "POST")
  assert.equal(llamadas[0].headers["X-Integration-Key"], "clave-impact-ficticia")
  assert.deepEqual(llamadas[0].body, { accion: "retomar", id: "1555@s.whatsapp.net", actor: "uid-manager" })
})

test("CA02 P0: un cliente nunca actúa sobre otro workspace, aunque lo pida", async () => {
  reset()
  state.user = member("client_admin", APC)
  const r = await POST(req({ accion: "eliminar", id: "x", workspaceId: IMPACT }))
  assert.equal(r.status, 403)
  assert.equal(llamadas.length, 0, "ni siquiera se llama al bot")
  // sin pedir otro: va al bot de SU workspace con SU clave
  await POST(req({ accion: "eliminar", id: "x" }))
  assert.equal(llamadas[0].headers["X-Integration-Key"], "clave-apc-ficticia")
})

test("CA03: el super admin actúa sobre el workspace elegido en el selector", async () => {
  reset()
  state.user = member("super_admin", IMPACT)
  await POST(req({ accion: "retomar", id: "x", workspaceId: APC }))
  assert.equal(llamadas[0].url, "https://bot-apc.invalid/api/servicio/accion")
  assert.equal(llamadas[0].headers["X-Integration-Key"], "clave-apc-ficticia")
})

test("CA04: Eliminar solo super_admin y client_admin; Retomar también manager; viewer/sales_rep nada", async () => {
  for (const [role, accion, esperado] of [
    ["manager", "eliminar", 403], ["sales_rep", "retomar", 403], ["viewer", "retomar", 403], ["client_admin", "eliminar", 200],
  ]) {
    reset()
    state.user = member(role, IMPACT)
    assert.equal((await POST(req({ accion, id: "x" }))).status, esperado, `${role} ${accion}`)
  }
})

test("CA05: cuerpo inválido → 400 sin tocar el bot; el 404/409 del bot pasa tal cual", async () => {
  reset()
  state.user = member("client_admin", IMPACT)
  assert.equal((await POST(req({ accion: "borrar_todo", id: "x" }))).status, 400)
  assert.equal((await POST(req({ accion: "retomar", id: "" }))).status, 400)
  assert.equal(llamadas.length, 0)
  respuesta = { status: 404, body: { error: "no_encontrado" } }
  assert.equal((await POST(req({ accion: "retomar", id: "ajeno" }))).status, 404)
  respuesta = { status: 409, body: { error: "tiene_cita_agendada" } }
  const r = await POST(req({ accion: "eliminar", id: "x" }))
  assert.deepEqual([r.status, r.body.error], [409, "tiene_cita_agendada"])
  // un bot anterior (solo lectura) se reporta como función pendiente, no como éxito
  respuesta = { status: 405, body: { error: "solo_lectura" } }
  assert.deepEqual((await POST(req({ accion: "retomar", id: "x" }))).body.error, "bot_sin_acciones")
})

test("CA06: Retomar solo aparece en pausados / esperando persona; la UI pide confirmación para eliminar", () => {
  assert.equal(bot.esRetomable("pausado"), true)
  assert.equal(bot.esRetomable("humano"), true)
  assert.equal(bot.esRetomable("prospecto"), false)
  assert.equal(bot.esRetomable("pide_info"), false)
  const page = read("app/(app)/chatbot/page.tsx")
  assert.match(page, /puedeRetomar && esRetomable\(c\.estado\)/)
  assert.match(page, /onClick=\{\(\) => setAEliminar\(c\)\}/, "Eliminar abre la confirmación, no borra directo")
  assert.match(page, /<ConfirmDialog[\s\S]{0,900}destructive/)
})
