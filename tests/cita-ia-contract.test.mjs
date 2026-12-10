// Contrato EXACTO con Royal Cita IA: reproduce, contra las rutas compiladas, las solicitudes que
// genera crm.js (tests/fixtures/cita-ia-contract.json, copia del fixture del bot) para el alta y
// los 6 eventos. Si el bot cambia su payload sin actualizar este archivo, o la ruta deja de
// aceptarlo, esta prueba falla. Solo Royal QA Alpha / Beta, claves ficticias.
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { KEY_ALPHA, KEY_BETA, WS_ALPHA, WS_BETA, state, reset, call, docs, leadStatus } from "./helpers/website-routes.mjs"

const fixture = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", "cita-ia-contract.json"), "utf8"))
const { integrationAppointmentId } = leadStatus
const T0 = Date.parse("2026-12-10T12:00:00.000Z")
const EVENTS = ["lead", "progress", "appointment_scheduled", "appointment_confirmed", "appointment_rescheduled", "appointment_cancelled", "not_interested"]

/** Convierte el contrato en solicitudes reales: eventId válido y occurredAt creciente, como el bot */
function requests({ prospectId } = {}) {
  return fixture.solicitudes.map((s, i) => {
    const eventId = "evt_" + i.toString(16).padStart(32, "0")
    const headers = { ...s.headers, "Idempotency-Key": eventId }
    const body = { ...s.body }
    if (body.eventId) body.eventId = eventId
    if (body.occurredAt) body.occurredAt = new Date(T0 + i * 60_000).toISOString()
    if (body.prospectId && prospectId) body.prospectId = prospectId
    return { ruta: s.ruta, headers, body }
  })
}
const appt = (ref) => state.store.get("appointments/" + integrationAppointmentId(WS_ALPHA, ref))
const lead = () => docs("leads/").find((d) => d.workspaceId === WS_ALPHA)

test("X00: el contrato trae el alta y los 6 eventos de crm.js, con las 3 cabeceras", () => {
  assert.deepEqual(fixture.solicitudes.map((s) => s.body.event ?? "lead"), EVENTS)
  for (const s of fixture.solicitudes) {
    assert.equal(s.headers["X-Integration-Key"], KEY_ALPHA)
    assert.equal(s.headers["X-Expected-Workspace"], WS_ALPHA)
    assert.equal(s.headers["Idempotency-Key"], "<eventId>")
  }
})

test("X01: los 6 eventos se aplican en orden con el efecto esperado en lead y citas", async () => {
  reset()
  let prospectId
  const results = []
  for (const r of requests()) {
    if (r.body.prospectId && prospectId) r.body.prospectId = prospectId
    const res = await call(r.ruta, r.headers, r.body)
    results.push(res)
    assert.ok(res.status === 200 || res.status === 201, `${r.body.event ?? "lead"} → ${res.status} ${JSON.stringify(res.body)}`)
    if (r.ruta === "/api/website/leads") prospectId = res.body.prospectId
  }
  const [alta, progress, scheduled, confirmed, rescheduled, cancelled, notInterested] = results
  assert.equal(alta.status, 201)
  assert.equal(lead().workspaceId, WS_ALPHA)
  assert.equal(lead().webForm.externalId, "wa:15550101001@s.whatsapp.net")
  assert.equal(progress.body.stageMoved, false)
  assert.equal(scheduled.body.stage, "appointment")
  assert.equal(confirmed.body.stageMoved, false)
  assert.equal(rescheduled.body.stage, "appointment")
  assert.equal(cancelled.body.stage, "follow_up", "sin otra cita, vuelve a seguimiento")
  assert.equal(notInterested.body.stageMoved, false, "después de la cita, no_interesado no cierra el lead solo")
  const c1 = appt("c1765400000000aa11bb22")
  const c2 = appt("c1765500000000cc33dd44")
  assert.equal(c1.status, "cancelled", "la reprogramación cancela la cita anterior")
  assert.match(c1.notes, /Confirmada/)
  assert.equal(c2.status, "cancelled")
  assert.equal(c2.type, "demo")
  assert.equal(c2.location.postalCode, "75201")
  assert.equal(docs("appointments/").every((a) => a.workspaceId === WS_ALPHA), true)
  assert.equal(docs("integrationEvents/").length, 6, "un registro por evento de estado")
})

test("X02: reenviar TODA la secuencia (mismos eventId) no escribe nada", async () => {
  reset()
  const seq = requests()
  let prospectId
  for (const r of seq) {
    const res = await call(r.ruta, r.headers, r.body)
    if (r.ruta === "/api/website/leads") prospectId = res.body.prospectId
  }
  const before = JSON.stringify([...state.store])
  for (const r of requests({ prospectId })) {
    const res = await call(r.ruta, r.headers, r.body)
    assert.ok(res.status === 200, `${r.body.event ?? "lead"} → ${res.status}`)
    if (r.ruta === "/api/website/leads") assert.equal(res.body.duplicate, true)
    else assert.equal(res.body.replayed, true)
  }
  // el alta duplicada solo vuelve a escribir su propio lead (merge de respuestas); las citas no cambian
  const after = new Map([...state.store])
  for (const [p, d] of new Map(JSON.parse(before))) {
    if (!p.startsWith("leads/")) assert.deepEqual(after.get(p), d, p)
  }
})

test("X03 P0: la clave de Beta con X-Expected-Workspace de Alpha se rechaza en las 7 solicitudes", async () => {
  reset()
  for (const r of requests()) {
    const res = await call(r.ruta, { ...r.headers, "X-Integration-Key": KEY_BETA }, r.body)
    assert.equal(res.status, 409, r.body.event ?? "lead")
    assert.equal(res.body.error, "workspace_mismatch")
  }
  assert.equal(state.store.size, 0, "nada escrito en ningún workspace")
})

test("X04 P0: la clave de Beta SIN cabecera de confirmación no encuentra los leads de Alpha", async () => {
  reset()
  const seq = requests()
  await call(seq[0].ruta, seq[0].headers, seq[0].body) // alta en Alpha
  const { "X-Expected-Workspace": _omit, ...sinConfirmar } = seq[2].headers
  const res = await call(seq[2].ruta, { ...sinConfirmar, "X-Integration-Key": KEY_BETA }, { ...seq[2].body, prospectId: undefined })
  assert.equal(res.status, 404)
  assert.equal(docs("appointments/").length, 0)
  assert.equal(docs("leads/").every((d) => d.workspaceId === WS_ALPHA), true)
  void WS_BETA
})

test("X05: una cita cancelada no revive — ni por reprogramación, ni por evento viejo, ni sin occurredAt", async () => {
  reset()
  const seq = requests()
  for (const r of seq) await call(r.ruta, r.headers, r.body)
  const scheduledC1 = seq[2]
  // a) reenvío viejo de "agendada" de la cita c1 (cancelada por la reprogramación), con eventId nuevo
  const a = await call(scheduledC1.ruta, { ...scheduledC1.headers, "Idempotency-Key": "evt_replay_c1_000000001" }, { ...scheduledC1.body, eventId: "evt_replay_c1_000000001" })
  assert.equal(a.status, 200)
  assert.equal(appt("c1765400000000aa11bb22").status, "cancelled", "c1 sigue cancelada")
  // b) "confirmada" de c2 (cancelada) llegando DESPUÉS y sin occurredAt (bot antiguo)
  const confirmC2 = { ...seq[3].body, appointment: seq[4].body.appointment, eventId: "evt_late_c2_00000000001" }
  delete confirmC2.occurredAt
  const b = await call(seq[3].ruta, { ...seq[3].headers, "Idempotency-Key": "evt_late_c2_00000000001" }, confirmC2)
  assert.equal(b.status, 200)
  assert.equal(b.body.ignored, "appointment_cancelled")
  assert.equal(appt("c1765500000000cc33dd44").status, "cancelled", "c2 sigue cancelada")
  assert.equal(lead().stage, "follow_up", "la etapa no vuelve a 'cita'")
})

test("X06: una cita cancelada a mano en Royal Sales IA no la revive el bot", async () => {
  reset()
  const seq = requests()
  for (const r of seq.slice(0, 3)) await call(r.ruta, r.headers, r.body) // alta, progress, agendada c1
  const path = "appointments/" + integrationAppointmentId(WS_ALPHA, "c1765400000000aa11bb22")
  state.store.set(path, { ...state.store.get(path), status: "cancelled" }) // la cancela una persona
  const res = await call(seq[3].ruta, seq[3].headers, seq[3].body) // el cliente confirma por WhatsApp
  assert.equal(res.status, 200)
  assert.equal(res.body.ignored, "appointment_cancelled")
  assert.equal(state.store.get(path).status, "cancelled")
})
