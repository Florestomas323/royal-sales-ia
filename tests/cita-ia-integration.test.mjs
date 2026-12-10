// Royal Cita IA ↔ Royal Sales IA: aislamiento Alpha/Beta, idempotencia y eventos fuera de orden.
// Ejecuta las rutas COMPILADAS. Solo se falsifican el Admin SDK (Firestore en memoria), la
// resolución de la clave y next/server. Workspaces y claves 100 % ficticios (Royal QA Alpha / Beta).
import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)

const KEY_ALPHA = "rsw_" + "a".repeat(39) + "1"
const KEY_BETA = "rsw_" + "b".repeat(39) + "2"
const INTEGRATIONS = {
  [KEY_ALPHA]: { workspaceId: "wsQaAlpha", status: "connected", domain: "qa-alpha.invalid" },
  [KEY_BETA]: { workspaceId: "wsQaBeta", status: "connected", domain: "qa-beta.invalid" },
}

// ---------- Firestore en memoria (lo justo para estas rutas) ----------
let store = new Map()
let writes = []
let auto = 0
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
const getPath = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj)
function docRef(path) {
  const id = path.split("/").pop()
  return { id, path, collection: (c) => colRef(`${path}/${c}`) }
}
function colRef(path, filters = [], lim = Infinity) {
  return {
    path,
    doc: (id) => docRef(`${path}/${id ?? "auto" + ++auto}`),
    where: (f, _op, v) => colRef(path, [...filters, [f, v]], lim),
    limit: (n) => colRef(path, filters, n),
    _query: true,
    _run() {
      const docs = []
      for (const [p, data] of store) {
        if (p.slice(0, p.lastIndexOf("/")) !== path) continue
        if (filters.every(([f, v]) => getPath(data, f) === v)) docs.push(snap(docRef(p)))
        if (docs.length >= lim) break
      }
      return { docs, empty: docs.length === 0 }
    },
  }
}
function snap(ref) {
  const data = store.get(ref.path)
  return { id: ref.id, ref, exists: data !== undefined, data: () => clone(data) }
}
const db = {
  collection: (c) => colRef(c),
  runTransaction: async (fn) => {
    const pending = []
    const tx = {
      get: async (r) => (r._query ? r._run() : snap(r)),
      set: (r, data) => pending.push(() => { store.set(r.path, clone(data)); writes.push(["set", r.path]) }),
      update: (r, patch) => pending.push(() => {
        const cur = store.get(r.path) ?? {}
        store.set(r.path, { ...cur, ...clone(patch) }); writes.push(["update", r.path])
      }),
    }
    const out = await fn(tx)
    for (const w of pending) w()
    return out
  },
}
const created = []
const fakes = {
  "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) } },
  "firebase-admin/firestore": { FieldValue: { serverTimestamp: () => "SERVER_TS" } },
  "@/lib/firebase/admin": { getAdminDb: () => db, isAdminNotConfigured: () => false },
  "@/lib/website/integration-store": {
    resolveByKey: async (k) => INTEGRATIONS[k] ?? null,
    touchLastReceived: async () => {},
  },
  "@/lib/lead-dedup-server": {
    createOrReuseLeadAtomic: async ({ lead }) => { created.push(lead); return { created: true, duplicate: false, leadId: "LNEW" } },
    leadOutcomeOf: () => "created",
  },
  "@/lib/notifications/server": { notifyNewLeadServer: async () => {} },
}
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request in fakes) return request
  if (request.startsWith("@/")) {
    for (const c of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, c, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const loadOriginal = Module._load
Module._load = function (request, ...rest) {
  if (request in fakes) return fakes[request]
  return loadOriginal.call(this, request, ...rest)
}
const statusRoute = require(join(build, "app/api/website/leads/status/route.js"))
const leadsRoute = require(join(build, "app/api/website/leads/route.js"))
const { _resetRateLimit } = require(join(build, "lib/website/rate-limit.js"))
const { integrationAppointmentId } = require(join(build, "lib/website-lead-status.js"))

function seed() {
  store = new Map()
  writes = []
  created.length = 0
  _resetRateLimit()
  store.set("leads/LA", { workspaceId: "wsQaAlpha", name: "QA Alpha", leadType: "sales", stage: "new_lead", webForm: { form: "whatsapp-bot", externalId: "wa:1@s.whatsapp.net" } })
  store.set("leads/LB", { workspaceId: "wsQaBeta", name: "QA Beta", leadType: "sales", stage: "new_lead", webForm: { form: "whatsapp-bot", externalId: "wa:1@s.whatsapp.net" } })
}
const cita = (over = {}) => ({ ref: "c1", scheduledAt: "2026-12-20T18:00:00.000Z", durationMinutes: 40, mode: "video", ...over })
function status(key, body, headers = {}) {
  return statusRoute.POST(new Request("http://x/api/website/leads/status", {
    method: "POST",
    headers: { "content-type": "application/json", "x-integration-key": key, "x-forwarded-for": "10.1.1.1", ...headers },
    body: JSON.stringify(body),
  }))
}
function lead(key, body, headers = {}) {
  return leadsRoute.POST(new Request("http://x/api/website/leads", {
    method: "POST",
    headers: { "content-type": "application/json", "x-integration-key": key, "x-forwarded-for": "10.1.1.2", ...headers },
    body: JSON.stringify(body),
  }))
}

test("R01 P0: clave de Alpha + X-Expected-Workspace de Beta → 409 y nada escrito", async () => {
  seed()
  const r = await status(KEY_ALPHA, { externalId: "wa:1@s.whatsapp.net", event: "progress" }, { "x-expected-workspace": "wsQaBeta" })
  assert.equal(r.status, 409)
  assert.equal(r.body.error, "workspace_mismatch")
  assert.equal(JSON.stringify(r.body).includes("wsQaAlpha"), false, "no revela el workspace real")
  assert.equal(writes.length, 0)
})

test("R02 P0: el mismo externalId en Alpha y Beta: cada clave toca SOLO su lead", async () => {
  seed()
  const a = await status(KEY_ALPHA, { externalId: "wa:1@s.whatsapp.net", event: "progress", answers: { canal: "A" } }, { "x-expected-workspace": "wsQaAlpha" })
  assert.equal(a.status, 200)
  assert.equal(a.body.prospectId, "LA")
  assert.equal(store.get("leads/LB").webForm.answers, undefined, "Beta intacto")
  // con prospectId de Beta y clave de Alpha: no lo encuentra
  const x = await status(KEY_ALPHA, { prospectId: "LB", event: "progress" })
  assert.equal(x.status, 404)
})

test("R03: mismo eventId dos veces → la segunda es replayed y no escribe nada", async () => {
  seed()
  const body = { externalId: "wa:1@s.whatsapp.net", event: "appointment_scheduled", appointment: cita(), eventId: "evt_aaaaaaaaaaaaaaaa", occurredAt: "2026-12-10T10:00:00.000Z" }
  const r1 = await status(KEY_ALPHA, body, { "idempotency-key": "evt_aaaaaaaaaaaaaaaa" })
  assert.equal(r1.status, 200)
  assert.equal(r1.body.stageMoved, true)
  const n = writes.length
  const r2 = await status(KEY_ALPHA, body, { "idempotency-key": "evt_aaaaaaaaaaaaaaaa" })
  assert.equal(r2.status, 200)
  assert.equal(r2.body.replayed, true)
  assert.equal(r2.body.stageMoved, false)
  assert.equal(r2.body.prospectId, "LA")
  assert.equal(writes.length, n, "ninguna escritura nueva")
})

test("R04: el mismo eventId en otro workspace no choca (ledger por workspace)", async () => {
  seed()
  const body = { externalId: "wa:1@s.whatsapp.net", event: "progress", eventId: "evt_compartido_0001" }
  assert.equal((await status(KEY_ALPHA, body)).body.prospectId, "LA")
  const b = await status(KEY_BETA, body)
  assert.equal(b.body.prospectId, "LB")
  assert.equal(b.body.replayed, undefined)
})

test("R05: Idempotency-Key distinta del eventId del cuerpo → 400; mal formada → 400", async () => {
  seed()
  const body = { externalId: "wa:1@s.whatsapp.net", event: "progress", eventId: "evt_cuerpo_000001" }
  assert.equal((await status(KEY_ALPHA, body, { "idempotency-key": "evt_header_000001" })).body.error, "idempotency_key_mismatch")
  assert.equal((await status(KEY_ALPHA, { ...body, eventId: undefined }, { "idempotency-key": "x y" })).status, 400)
  assert.equal((await status(KEY_ALPHA, { ...body, eventId: "../bad" })).status, 400)
  assert.equal(writes.length, 0)
})

test("R06: un 'scheduled' viejo que llega después del 'cancelled' no revive la cita", async () => {
  seed()
  const base = { externalId: "wa:1@s.whatsapp.net", appointment: cita() }
  await status(KEY_ALPHA, { ...base, event: "appointment_scheduled", eventId: "evt_sched_00000001", occurredAt: "2026-12-10T10:00:00.000Z" })
  const c = await status(KEY_ALPHA, { ...base, event: "appointment_cancelled", eventId: "evt_cancel_0000001", occurredAt: "2026-12-10T12:00:00.000Z" })
  assert.equal(c.status, 200)
  const apptPath = "appointments/" + integrationAppointmentId("wsQaAlpha", "c1")
  assert.equal(store.get(apptPath).status, "cancelled")
  // reenvío manual de un "scheduled" anterior (otro eventId, fecha vieja)
  const old = await status(KEY_ALPHA, { ...base, event: "appointment_scheduled", eventId: "evt_sched_replay_01", occurredAt: "2026-12-10T10:00:00.000Z" })
  assert.equal(old.status, 200)
  assert.equal(old.body.ignored, "stale_event")
  assert.equal(store.get(apptPath).status, "cancelled", "sigue cancelada")
})

test("R07: compatibilidad — sin eventId ni cabeceras nuevas funciona igual que antes", async () => {
  seed()
  const r = await status(KEY_ALPHA, { externalId: "wa:1@s.whatsapp.net", event: "appointment_scheduled", appointment: cita() })
  assert.equal(r.status, 200)
  assert.equal(r.body.success, true)
  assert.equal([...store.keys()].some(k => k.startsWith("integrationEvents/")), false)
})

test("R08 P0: /api/website/leads con X-Expected-Workspace equivocado → 409 y no crea nada", async () => {
  seed()
  const body = { name: "Prospecto QA", phone: "+15550101001", type: "sales", form: "whatsapp-bot", externalId: "wa:9@s.whatsapp.net" }
  const r = await lead(KEY_BETA, body, { "x-expected-workspace": "wsQaAlpha" })
  assert.equal(r.status, 409)
  assert.equal(r.body.error, "workspace_mismatch")
  assert.equal(created.length, 0)
  const ok = await lead(KEY_BETA, body, { "x-expected-workspace": "wsQaBeta" })
  assert.equal(ok.status, 201)
  assert.equal(created[0].workspaceId, "wsQaBeta")
  const bad = await lead(KEY_BETA, body, { "x-expected-workspace": "../x" })
  assert.equal(bad.status, 400)
})

test("R09: el cuerpo nunca elige el workspace (workspaceId en el body se ignora)", async () => {
  seed()
  const r = await lead(KEY_ALPHA, { name: "Prospecto QA", phone: "+15550101002", type: "sales", workspaceId: "wsQaBeta" })
  assert.equal(r.status, 201)
  assert.equal(created[0].workspaceId, "wsQaAlpha")
})
