// QA Fase 2 · C07–C09 / D. POST /api/leads executed against the COMPILED
// route. Only server-only modules are faked (Admin SDK, auth, dedup store,
// notifications); validation, workspace derivation and role checks are real.
import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)

const DOCS = {
  "users/rep-alpha": { workspaceId: "ws-alpha", role: "sales_rep", status: "active" },
  "users/rep-beta": { workspaceId: "ws-beta", role: "sales_rep", status: "active" },
  "campaigns/camp-alpha": { workspaceId: "ws-alpha", objective: "sales", name: "Alpha" },
  "campaigns/camp-beta": { workspaceId: "ws-beta", objective: "sales", name: "Beta" },
}
const state = { user: null, created: [] }

const db = {
  collection: (c) => ({
    doc: (id) => ({
      get: async () => ({ exists: `${c}/${id}` in DOCS, data: () => DOCS[`${c}/${id}`] }),
    }),
  }),
}

const fakes = {
  "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) } },
  "@/lib/firebase/admin": { getAdminDb: () => db, isAdminNotConfigured: () => false },
  "@/lib/firebase/server-auth": { authenticateRequest: async () => ({ ok: true, user: state.user }) },
  "@/lib/lead-dedup-server": {
    createOrReuseLeadAtomic: async ({ lead }) => { state.created.push(lead); return { created: true, leadId: "L1" } },
    leadOutcomeOf: () => "created",
  },
  "@/lib/notifications/server": { notifyNewLeadServer: async () => {} },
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
const { POST } = require(join(build, "app/api/leads/route.js"))

const member = (role, ws, userId = `${role}-${ws.slice(3)}`) =>
  ({ uid: userId, membership: { role, workspaceId: ws, userId, email: "", status: "active" } })
const base = { name: "QA Ficticio", phone: "+12145550100", leadType: "sales", source: "manual" }
const post = (body) => POST(new Request("http://x/api/leads", { method: "POST", body: JSON.stringify(body) }))
const reset = (user) => { state.user = user; state.created = [] }

test("C07: a body naming Beta's workspace still creates the lead in Alpha", async () => {
  for (const role of ["client_admin", "manager", "sales_rep"]) {
    reset(member(role, "ws-alpha", role === "sales_rep" ? "rep-alpha" : undefined))
    const res = await post({ ...base, workspaceId: "ws-beta", assignedToId: role === "sales_rep" ? "rep-alpha" : "" })
    assert.equal(res.status, 201, role)
    assert.equal(state.created[0].workspaceId, "ws-alpha", role)
  }
})

test("C08: assigning to a member of Beta is refused (invalid_assignee)", async () => {
  reset(member("manager", "ws-alpha"))
  const res = await post({ ...base, assignedToId: "rep-beta" })
  assert.equal(res.status, 400)
  assert.equal(res.body.error, "invalid_assignee")
  assert.equal(state.created.length, 0)
})

test("C09: using Beta's campaign is refused (invalid_campaign)", async () => {
  reset(member("client_admin", "ws-alpha"))
  const res = await post({ ...base, campaignId: "camp-beta" })
  assert.equal(res.status, 400)
  assert.equal(res.body.error, "invalid_campaign")
  assert.equal(state.created.length, 0)
})

test("D: a sales_rep can only create leads assigned to themself", async () => {
  reset(member("sales_rep", "ws-alpha", "rep-alpha"))
  const res = await post({ ...base, assignedToId: "" })
  assert.equal(res.status, 403)
  assert.equal(res.body.error, "invalid_assignee")
})

test("D: a viewer cannot create leads", async () => {
  reset(member("viewer", "ws-alpha"))
  const res = await post(base)
  assert.equal(res.status, 403)
})

test("F: a new lead carries the pending placeholders, never a computed score", async () => {
  reset(member("client_admin", "ws-alpha"))
  await post(base)
  assert.equal(state.created[0].score, 50)
  assert.equal(state.created[0].temperature, "warm")
})
