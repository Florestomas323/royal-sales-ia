// Harness para ejecutar las rutas COMPILADAS de /api/website/* sin red ni Firebase:
// Firestore en memoria (lo justo para estas rutas), clave de integración resuelta desde un mapa
// y next/server mínimo. Solo workspaces y claves ficticios (Royal QA Alpha / Royal QA Beta).
import Module from "node:module"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)

export const KEY_ALPHA = "rsw_" + "a".repeat(39) + "1"
export const KEY_BETA = "rsw_" + "b".repeat(39) + "2"
export const WS_ALPHA = "wsQaAlpha0001"
export const WS_BETA = "wsQaBeta0002"
const INTEGRATIONS = {
  [KEY_ALPHA]: { workspaceId: WS_ALPHA, status: "connected", domain: "qa-alpha.invalid" },
  [KEY_BETA]: { workspaceId: WS_BETA, status: "connected", domain: "qa-beta.invalid" },
}

export const state = { store: new Map(), writes: [], created: [] }
let auto = 0
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
const getPath = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj)
function docRef(path) {
  return { id: path.split("/").pop(), path, collection: (c) => colRef(`${path}/${c}`) }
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
      for (const [p, data] of state.store) {
        if (p.slice(0, p.lastIndexOf("/")) !== path) continue
        if (filters.every(([f, v]) => getPath(data, f) === v)) docs.push(snap(docRef(p)))
        if (docs.length >= lim) break
      }
      return { docs, empty: docs.length === 0 }
    },
  }
}
function snap(ref) {
  const data = state.store.get(ref.path)
  return { id: ref.id, ref, exists: data !== undefined, data: () => clone(data) }
}
const db = {
  collection: (c) => colRef(c),
  runTransaction: async (fn) => {
    const pending = []
    const tx = {
      get: async (r) => (r._query ? r._run() : snap(r)),
      set: (r, data) => pending.push(() => { state.store.set(r.path, clone(data)); state.writes.push(["set", r.path]) }),
      update: (r, patch) => pending.push(() => {
        state.store.set(r.path, { ...(state.store.get(r.path) ?? {}), ...clone(patch) }); state.writes.push(["update", r.path])
      }),
    }
    const out = await fn(tx)
    for (const w of pending) w()
    return out
  },
}

const fakes = {
  "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) } },
  "firebase-admin/firestore": { FieldValue: { serverTimestamp: () => "SERVER_TS" } },
  "@/lib/firebase/admin": { getAdminDb: () => db, isAdminNotConfigured: () => false },
  "@/lib/website/integration-store": {
    resolveByKey: async (k) => INTEGRATIONS[k] ?? null,
    touchLastReceived: async () => {},
  },
  // Dedup real por externalId dentro del workspace (como lib/lead-dedup-server.ts).
  "@/lib/lead-dedup-server": {
    createOrReuseLeadAtomic: async ({ lead }) => {
      for (const [p, d] of state.store) {
        if (p.split("/").length === 2 && p.startsWith("leads/") && d.workspaceId === lead.workspaceId && lead.webForm?.externalId && d.webForm?.externalId === lead.webForm.externalId) {
          return { duplicate: true, created: false, leadId: p.split("/")[1], matchedBy: "external_id" }
        }
      }
      const id = "L" + ++auto
      state.store.set("leads/" + id, clone(lead)); state.writes.push(["set", "leads/" + id]); state.created.push(clone(lead))
      return { created: true, duplicate: false, leadId: id }
    },
    leadOutcomeOf: (r) => (r.duplicate ? "duplicate" : "created"),
  },
  "@/lib/notifications/server": { notifyNewLeadServer: async () => {} },
}
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request in fakes) return request
  if (request.startsWith("@/")) {
    for (const c of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, c, ...rest) } catch { /* siguiente */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const loadOriginal = Module._load
Module._load = function (request, ...rest) {
  if (request in fakes) return fakes[request]
  return loadOriginal.call(this, request, ...rest)
}

export const statusRoute = require(join(build, "app/api/website/leads/status/route.js"))
export const leadsRoute = require(join(build, "app/api/website/leads/route.js"))
export const leadStatus = require(join(build, "lib/website-lead-status.js"))
const { _resetRateLimit } = require(join(build, "lib/website/rate-limit.js"))

export function reset() {
  state.store = new Map()
  state.writes = []
  state.created = []
  _resetRateLimit()
}

/** Llama a la ruta como lo haría fetch (cabeceras tal cual, cuerpo JSON) */
export async function call(path, headers, body, ip = "10.1.1.1") {
  const route = path === "/api/website/leads/status" ? statusRoute : leadsRoute
  return route.POST(new Request("http://qa.invalid" + path, {
    method: "POST",
    headers: { "x-forwarded-for": ip, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }))
}

export const docs = (prefix) => [...state.store].filter(([p]) => p.startsWith(prefix) && p.split("/").length === prefix.split("/").length).map(([p, d]) => ({ path: p, ...d }))
