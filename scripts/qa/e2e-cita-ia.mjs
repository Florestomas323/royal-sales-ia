// E2E local Royal Cita IA → Royal Sales IA (sin red, sin Firebase, sin datos reales).
// Corre el crm.js REAL del bot contra las rutas COMPILADAS de este repo (harness en memoria).
//
// Uso (desde la raíz de royal-sales-ia):
//   pnpm exec tsc -p tsconfig.test.json
//   CITA_IA_DIR=../agente-ws-tomas- node scripts/qa/e2e-cita-ia.mjs
//
// Cubre: alta + los 6 eventos; rechazo por clave de otra empresa; idempotencia (reintento desde
// fallidos con el mismo eventId); una cita cancelada no revive. Sale con código 1 si algo falla.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { KEY_ALPHA, KEY_BETA, WS_ALPHA, state, reset, call, docs, leadStatus } from "../../tests/helpers/website-routes.mjs"

const dir = resolve(process.env.CITA_IA_DIR || "../agente-ws-tomas-")
const results = []
const check = async (id, name, fn) => {
  try { await fn(); results.push([id, "PASS", name]) } catch (e) { results.push([id, "FAIL", `${name}: ${e.message}`]) }
}

// fetch del bot → rutas de este repo
globalThis.fetch = async (url, init) => {
  const r = await call(new URL(url).pathname, init.headers, init.body, "10.9.9.9")
  return { status: r.status, ok: r.status < 300, json: async () => r.body }
}
Object.assign(process.env, {
  AJUSTES_ARCHIVO: "test/fixtures/ajustes.multi.json",
  DATA_DIR: mkdtempSync(join(tmpdir(), "e2e-cita-")),
  ROYAL_SALES_URL: "https://royal-sales-qa.invalid",
  STRICT_TENANT_ROUTING: "true",
  CRM_CLAVE_QA_ALPHA: KEY_ALPHA,
  CRM_CLAVE_QA_BETA: KEY_BETA,
})
const imp = (f) => import(pathToFileURL(join(dir, f)).href)
const almacen = await imp("almacen.js")
const crm = await imp("crm.js")
const silencio = async () => {}
const { integrationAppointmentId } = leadStatus

const JA = "15550111001@s.whatsapp.net"
const cita = (id, inicio, modalidad) => ({
  id, inicio, fin: new Date(Date.parse(inicio) + 40 * 60000).toISOString(), modalidad, atiende: "Asesor QA", nombre: "E2E QA",
  direccion: modalidad === "meet" ? "" : "100 QA St, Dallas, TX 75201", ciudad: "Dallas", estadoUS: "TX",
})
const C1 = cita("c1765600000000e2e001", "2026-12-22T18:00:00.000Z", "meet")
const C2 = cita("c1765700000000e2e002", "2026-12-23T18:00:00.000Z", "presencial")
const appt = (ref) => state.store.get("appointments/" + integrationAppointmentId(WS_ALPHA, ref))
const leadA = () => docs("leads/").find((d) => d.webForm?.externalId === "wa:" + JA)
async function evento(ev, datos = {}) {
  crm.sincronizarEstado(JA, ev, datos)
  await crm.procesarColaCrm(silencio)
  assert.equal(almacen.colaCrm().length, 0, "cola vacía")
  assert.equal(almacen.listarFallidos().length, 0, "sin fallidos: " + JSON.stringify(almacen.listarFallidos().map((f) => [f.motivo, f.status, f.ultimoError])))
}

reset()
almacen.crearOActualizarChat(JA, { estado: "prospecto", telefono: "15550111001", nombre: "E2E QA", zona: "qa-alpha-tx", ciudad: "Dallas", estadoUS: "TX", origen: "anuncio", anuncioUrl: "https://fb.me/x" })
almacen.fijarWorkspace(JA, { workspaceId: "qa-alpha", fuente: "e2e" })

await check("E2E-01", "alta del prospecto en Alpha", async () => {
  crm.sincronizarProspecto(JA)
  await crm.procesarColaCrm(silencio)
  assert.equal(leadA().workspaceId, WS_ALPHA)
  assert.equal(almacen.obtenerChat(JA).crm.workspaceId, "qa-alpha")
})
await check("E2E-02", "progress", async () => {
  await evento("progress")
  assert.equal(leadA().webForm.answers.canal, "WhatsApp (Sofía)")
})
await check("E2E-03", "appointment_scheduled", async () => {
  await evento("appointment_scheduled", { appointment: crm.citaParaCrm(C1, "lun 22 dic"), schedulePreference: "Cita (Google Meet): lun 22 dic" })
  assert.equal(appt(C1.id).status, "scheduled")
  assert.equal(leadA().stage, "appointment")
})
await check("E2E-04", "appointment_confirmed", async () => {
  await evento("appointment_confirmed", { appointment: crm.citaParaCrm(C1, "lun 22 dic") })
  assert.match(appt(C1.id).notes, /Confirmada/)
})
await check("E2E-05", "appointment_rescheduled (cancela la anterior)", async () => {
  await evento("appointment_rescheduled", { appointment: crm.citaParaCrm(C2, "mar 23 dic"), previousRef: C1.id, schedulePreference: "Cita (presencial): mar 23 dic" })
  assert.equal(appt(C2.id).status, "scheduled")
  assert.equal(appt(C1.id).status, "cancelled")
})
await check("E2E-06", "appointment_cancelled", async () => {
  await evento("appointment_cancelled", { appointment: crm.citaParaCrm(C2, "mar 23 dic") })
  assert.equal(appt(C2.id).status, "cancelled")
  assert.equal(leadA().stage, "follow_up")
})
await check("E2E-07", "not_interested", async () => {
  await evento("not_interested")
  assert.equal(leadA().stage, "follow_up", "después de una cita no se cierra solo")
})
await check("E2E-08", "idempotencia: el mismo eventId otra vez no escribe nada", async () => {
  const ledger = docs("integrationEvents/")
  const last = ledger.find((d) => d.event === "appointment_cancelled")
  const n = state.writes.length
  const item = almacen.encolarCrm({ tipo: "estado", chatId: JA, evento: "appointment_cancelled", datos: { appointment: crm.citaParaCrm(C2, "mar 23 dic") }, workspaceId: "qa-alpha" })
  almacen.actualizarEnColaCrm(item.id, { eventId: last.eventId })
  await crm.procesarColaCrm(silencio)
  assert.equal(state.writes.length, n)
})
await check("E2E-09", "una cita cancelada no revive (confirmación tardía)", async () => {
  const avisos = []
  crm.sincronizarEstado(JA, "appointment_confirmed", { appointment: crm.citaParaCrm(C2, "mar 23 dic") })
  await crm.procesarColaCrm(async (t) => { avisos.push(t) })
  assert.equal(appt(C2.id).status, "cancelled")
  assert.equal(avisos.length, 1, "Tomás recibe el aviso")
})
await check("E2E-10", "P0: clave de Alpha pegada en la variable de Beta → 409, nada escrito, a fallidos", async () => {
  process.env.CRM_CLAVE_QA_BETA = KEY_ALPHA
  const JB = "15550222002@s.whatsapp.net"
  almacen.crearOActualizarChat(JB, { estado: "prospecto", telefono: "15550222002", zona: "qa-beta-ga", ciudad: "Atlanta" })
  almacen.fijarWorkspace(JB, { workspaceId: "qa-beta", fuente: "e2e" })
  const n = state.writes.length
  crm.sincronizarProspecto(JB)
  await crm.procesarColaCrm(silencio)
  assert.equal(state.writes.length, n)
  const f = almacen.listarFallidos().find((x) => x.chatId === JB)
  assert.equal(f.status, 409)
  process.env.CRM_CLAVE_QA_BETA = KEY_BETA
})
await check("E2E-11", "P0: todo lo escrito es de Alpha; nada en Beta", () => {
  assert.ok(docs("leads/").every((d) => d.workspaceId === WS_ALPHA))
  assert.ok(docs("appointments/").every((d) => d.workspaceId === WS_ALPHA))
  assert.ok(docs("integrationEvents/").every((d) => d.workspaceId === WS_ALPHA))
})

for (const [id, r, name] of results) console.log(`${r}  ${id}  ${name}`)
const fails = results.filter((r) => r[1] !== "PASS").length
console.log(`\n${results.length - fails}/${results.length} PASS`)
process.exit(fails ? 1 : 0)
