// Leads de Meta Lead Ads reenviados por Make a POST /api/website/leads.
//
// Se ejecuta la ruta COMPILADA de verdad, con el helper de deduplicación real
// (createOrReuseLeadAtomic) sobre un Firestore en memoria. Solo se falsean los
// módulos que tocan red o credenciales: Admin SDK, almacén de integraciones
// (resolución de la clave) y notificaciones. Todos los datos son ficticios.
import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)

/* ------------------------- Firestore en memoria ------------------------- */

const store = new Map() // "coleccion/id" -> datos
let autoId = 0
const getPath = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj)

function docRef(collection, id) {
  return { id, path: `${collection}/${id}`, collection: (sub) => collectionRef(`${collection}/${id}/${sub}`) }
}
function snapOf(ref) {
  const data = store.get(ref.path)
  return { id: ref.id, ref, exists: data !== undefined, data: () => (data ? structuredClone(data) : undefined), get: (f) => getPath(data, f) }
}
function query(collection, filters = [], max = Infinity) {
  return {
    __query: true,
    where: (field, op, value) => query(collection, [...filters, { field, op, value }], max),
    limit: (n) => query(collection, filters, n),
    run() {
      const docs = []
      for (const [path, data] of store) {
        const id = path.slice(collection.length + 1)
        if (!path.startsWith(`${collection}/`) || id.includes("/")) continue
        if (filters.every((f) => f.op === "==" && getPath(data, f.field) === f.value)) docs.push(snapOf(docRef(collection, id)))
      }
      return { docs: docs.slice(0, max), empty: docs.length === 0 }
    },
  }
}
function collectionRef(name) {
  return { ...query(name), doc: (id) => docRef(name, id ?? `auto${++autoId}`) }
}
const db = {
  collection: collectionRef,
  runTransaction: async (fn) =>
    fn({
      get: async (target) => (target.__query ? target.run() : snapOf(target)),
      create: (ref, data) => {
        if (store.has(ref.path)) throw new Error(`already exists: ${ref.path}`)
        store.set(ref.path, structuredClone(data))
      },
      set: (ref, data) => store.set(ref.path, structuredClone(data)),
      update: (ref, patch) => store.set(ref.path, { ...store.get(ref.path), ...structuredClone(patch) }),
    }),
}

/* --------------------------- Claves ficticias --------------------------- */

const KEY_IMPACT = "rsw_" + "a".repeat(40)
const KEY_APC = "rsw_" + "b".repeat(40)
const INTEGRATIONS = {
  [KEY_IMPACT]: { workspaceId: "ws-impact", domain: "impact.example", status: "connected" },
  [KEY_APC]: { workspaceId: "ws-apc", domain: "apc.example", status: "connected" },
}
const notified = []

const fakes = {
  "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) } },
  "firebase-admin/firestore": { FieldValue: { serverTimestamp: () => "__ts__", delete: () => "__del__" } },
  "@/lib/firebase/admin": { getAdminDb: () => db, isAdminNotConfigured: () => false },
  "@/lib/website/integration-store": {
    resolveByKey: async (key) => INTEGRATIONS[key] ?? null,
    touchLastReceived: async () => {},
  },
  "@/lib/notifications/server": { notifyNewLeadServer: async (lead) => { notified.push(lead.id) } },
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

const { POST } = require(join(build, "app/api/website/leads/route.js"))
const { leadsForCampaign } = require(join(build, "lib/media-buyer/analyzer.js"))

/* ------------------------------ Utilidades ------------------------------ */

let ipSeq = 0
const post = (body, { key = KEY_IMPACT, header = "x-integration-key", extra = {} } = {}) =>
  POST(new Request("https://app.example/api/website/leads", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      // Cada llamada con su IP para no tocar el límite por IP de la ruta.
      "x-forwarded-for": `10.0.0.${++ipSeq}`,
      ...(header === "authorization" ? { authorization: `Bearer ${key}` } : { [header]: key }),
      ...extra,
    },
    body: JSON.stringify(body),
  }))

const leads = () => [...store].filter(([p]) => /^leads\/[^/]+$/.test(p)).map(([p, d]) => ({ id: p.slice(6), ...d }))
const reset = () => { store.clear(); notified.length = 0 }

/** Lo que Make envía por cada lead de Facebook Lead Ads (todo ficticio). */
const makePayload = (over = {}) => ({
  metaLeadId: "990000000000000001",
  name: "Prueba Ficticia",
  phone: "+12145550111",
  email: "prueba.ficticia@example.com",
  city: "Dallas",
  zip: "75201",
  qualifyingQuestion: "¿Es dueño de su casa?",
  qualifyingAnswer: "Sí",
  adId: "120250191035070578",
  campaignId: "",
  pageId: "100000000000001",
  pageName: "Página Ficticia",
  formId: "800000000000001",
  formName: "Formulario ficticio",
  ...over,
})

/* -------------------------------- Pruebas ------------------------------- */

test("un payload estilo Make crea el prospecto en el workspace de SU clave", async () => {
  reset()
  const res = await post(makePayload())
  assert.equal(res.status, 201)
  assert.equal(res.body.success, true)
  assert.equal(res.body.duplicate, false)
  const all = leads()
  assert.equal(all.length, 1)
  const lead = all[0]
  assert.equal(lead.id, res.body.prospectId)
  assert.equal(lead.workspaceId, "ws-impact")
  assert.equal(lead.leadType, "sales") // sin `type`, un lead de Meta es de ventas
  assert.equal(lead.source, "meta")
  assert.equal(lead.stage, "new_lead")
  assert.equal(lead.name, "Prueba Ficticia")
  assert.equal(lead.email, "prueba.ficticia@example.com")
  assert.equal(lead.attribution.platform, "meta")
  assert.equal(lead.attribution.metaLeadId, "990000000000000001")
  assert.equal(lead.attribution.externalAdId, "120250191035070578")
  assert.equal(lead.attribution.externalPageId, "100000000000001")
  assert.equal(lead.attribution.externalPageName, "Página Ficticia")
  assert.equal(lead.attribution.externalFormId, "800000000000001")
  assert.equal(lead.attribution.externalCampaignId, undefined) // campaignId vacío no se inventa
  assert.equal(lead.webForm.form, "Formulario ficticio")
  assert.equal(lead.webForm.city, "Dallas")
  assert.equal(lead.webForm.zip, "75201")
  assert.equal(lead.webForm.externalId, "meta:990000000000000001")
  assert.deepEqual(lead.webForm.answers, { "¿Es dueño de su casa?": "Sí" })
  assert.deepEqual(notified, [lead.id]) // el aviso de "nuevo prospecto" sale una vez
})

test("la clave de APC lleva el prospecto a APC; el cuerpo no puede elegir workspace", async () => {
  reset()
  const res = await post(makePayload({ metaLeadId: "990000000000000002", workspaceId: "ws-impact" }), {
    key: KEY_APC, header: "authorization",
  })
  assert.equal(res.status, 201)
  assert.equal(leads()[0].workspaceId, "ws-apc")
})

test("X-Expected-Workspace con el workspace equivocado se rechaza sin escribir", async () => {
  reset()
  const res = await post(makePayload(), { key: KEY_APC, extra: { "x-expected-workspace": "ws-impact" } })
  assert.equal(res.status, 409)
  assert.equal(leads().length, 0)
})

test("el reenvío del MISMO lead de Meta no crea un segundo prospecto", async () => {
  reset()
  const first = await post(makePayload())
  // Reenvío de Make: mismo leadgen_id, aunque el teléfono venga en otro
  // formato y el nombre con otras mayúsculas.
  const again = await post(makePayload({ phone: "(214) 555-0111", name: "PRUEBA FICTICIA" }))
  const third = await post(makePayload({ name: "Otro Nombre", phone: "+12145550999" }))
  assert.equal(first.status, 201)
  for (const r of [again, third]) {
    assert.equal(r.status, 200)
    assert.equal(r.body.duplicate, true)
    assert.equal(r.body.reason, "external_id")
    assert.equal(r.body.prospectId, first.body.prospectId)
  }
  assert.equal(leads().length, 1)
  assert.equal(notified.length, 1) // un reenvío nunca se anuncia como nuevo
})

test("se mantiene la deduplicación por workspace + teléfono + nombre", async () => {
  reset()
  const first = await post(makePayload())
  // Otro lead de Meta (otro id) de la misma persona en el mismo workspace.
  const same = await post(makePayload({ metaLeadId: "990000000000000003", phone: "214-555-0111" }))
  assert.equal(same.status, 200)
  assert.equal(same.body.duplicate, true)
  assert.equal(same.body.reason, "contact")
  assert.equal(same.body.prospectId, first.body.prospectId)
  // La misma persona en OTRO workspace sí es otro prospecto.
  const other = await post(makePayload({ metaLeadId: "990000000000000004" }), { key: KEY_APC })
  assert.equal(other.status, 201)
  assert.equal(leads().length, 2)
})

test("el prospecto queda atribuido a su campaña por el anuncio de origen", async () => {
  reset()
  await post(makePayload())
  const [lead] = leads()
  const campaign = (over = {}) => ({
    metaCampaignId: "120250170610830578",
    localCampaignId: null,
    workspaceId: "ws-impact",
    adIds: ["120250191035070578", "120250191035070579"],
    ...over,
  })
  assert.deepEqual(leadsForCampaign([lead], campaign()).map((l) => l.id), [lead.id])
  // Otra campaña sin ese anuncio no lo reclama…
  assert.equal(leadsForCampaign([lead], campaign({ metaCampaignId: "x", adIds: ["111"] })).length, 0)
  // …ni la misma campaña vista desde otro workspace.
  assert.equal(leadsForCampaign([lead], campaign({ workspaceId: "ws-apc" })).length, 0)
})

test("si Make manda el ID de campaña, también atribuye por campaña", async () => {
  reset()
  await post(makePayload({ campaignId: "120250170610830578", adId: "" }))
  const [lead] = leads()
  assert.equal(lead.attribution.externalCampaignId, "120250170610830578")
  const c = { metaCampaignId: "120250170610830578", localCampaignId: null, workspaceId: "ws-impact", adIds: [] }
  assert.equal(leadsForCampaign([lead], c).length, 1)
})

test("un ID enviado como número inexacto se rechaza en vez de redondearse a otro anuncio", async () => {
  reset()
  // JSON.parse convierte 120250191035070578 en 120250191035070580: otro anuncio.
  const res = await POST(new Request("https://app.example/api/website/leads", {
    method: "POST",
    headers: { "x-integration-key": KEY_IMPACT, "x-forwarded-for": "10.9.9.9", "content-type": "application/json" },
    body: '{"metaLeadId":"990000000000000005","name":"Prueba","phone":"+12145550112","adId":120250191035070578}',
  }))
  assert.equal(res.status, 400)
  assert.deepEqual(res.body.details, [{ field: "adId", reason: "invalid" }])
  assert.equal(leads().length, 0)
})

test("sin clave válida no se crea nada", async () => {
  reset()
  assert.equal((await post(makePayload(), { key: "rsw_" + "c".repeat(40) })).status, 401)
  assert.equal((await post(makePayload(), { key: "" })).status, 401)
  assert.equal(leads().length, 0)
})

test("un lead de sitio web sin metaLeadId conserva el comportamiento anterior", async () => {
  reset()
  const res = await post({ name: "Web Ficticio", phone: "+12145550113", type: "sales", form: "contacto", externalId: "abc" })
  assert.equal(res.status, 201)
  const [lead] = leads()
  assert.equal(lead.source, "web")
  assert.equal(lead.attribution.platform, "web")
  assert.equal(lead.webForm.externalId, "abc")
  // Y un sitio web sigue teniendo que decir el tipo.
  const noType = await post({ name: "Web Dos", phone: "+12145550114" })
  assert.equal(noType.status, 400)
})
