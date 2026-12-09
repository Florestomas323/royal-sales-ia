// QA Fase 2 · C10 — a campaign already linked to another workspace cannot be
// taken over by that workspace's neighbour. Executed against the COMPILED
// route with fakes for the server-only modules (same pattern as
// campaign-links-get.test.mjs); the handler's own logic is the real thing.
import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)

const state = { user: null, links: [], upserts: [] }

const fakes = {
  "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) } },
  "@/lib/firebase/admin": { getAdminDb: () => ({}), isAdminNotConfigured: () => false },
  "@/lib/firebase/server-auth": {
    authenticateRequest: async () => ({ ok: true, user: state.user }),
    canAccessWorkspace: (u, ws) => u.membership.role === "super_admin" || u.membership.workspaceId === ws,
    // Same policy as the real canManageCampaignLinks (pinned in campaign-links-policy.test.mjs).
    canManageCampaignLinks: (u, ws) =>
      u.membership.role === "super_admin"
      || ((u.membership.role === "client_admin" || u.membership.role === "manager")
          && u.membership.workspaceId === ws),
  },
  "@/lib/meta/connection-store": { readMetaConnection: async () => null },
  "@/lib/meta/graph": { getCampaigns: async () => ({ ok: false, kind: "not_configured", detail: "test" }) },
  "@/lib/meta/campaign-links": {
    listCampaignLinks: async (_db, scope) => state.links.filter((l) => scope === null || l.workspaceId === scope),
    getCampaignLink: async (_db, id) => state.links.find((l) => l.metaCampaignId === id) ?? null,
    ensureLocalCampaign: async () => "local-x",
    upsertCampaignLink: async (_db, input) => { state.upserts.push(input); return { ...input, campaignId: "local-x" } },
    deleteCampaignLink: async () => {},
  },
}
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request in fakes) return request
  return resolveOriginal.call(this, request, ...rest)
}
const loadOriginal = Module._load
Module._load = function (request, ...rest) {
  if (request in fakes) return fakes[request]
  return loadOriginal.call(this, request, ...rest)
}
const route = require(join(build, "app/api/meta/campaign-links/route.js"))

const member = (role, ws) => ({ uid: `${role}-${ws}`, membership: { role, workspaceId: ws, userId: `${role}-${ws}`, email: "" } })
const superAdmin = { uid: "s", membership: { role: "super_admin", workspaceId: null, userId: "s", email: "" } }

function setUp(user) {
  state.user = user
  state.upserts = []
  state.links = [{ metaCampaignId: "c-beta", workspaceId: "ws-beta", active: true, campaignId: "lb", objective: "sales" }]
}
const post = (body) => route.POST(new Request("http://x/api/meta/campaign-links", { method: "POST", body: JSON.stringify(body) }))

for (const role of ["client_admin", "manager"]) {
  test(`${role} of Alpha cannot take Beta's campaign (409, nothing written)`, async () => {
    setUp(member(role, "ws-alpha"))
    const res = await post({ metaCampaignId: "c-beta", workspaceId: "ws-alpha", objective: "sales" })
    assert.equal(res.status, 409)
    assert.equal(res.body.error, "owned_by_other_workspace")
    assert.equal(state.upserts.length, 0)
  })
}

test("Beta's own manager may still change its own link (objective, active)", async () => {
  setUp(member("manager", "ws-beta"))
  const res = await post({ metaCampaignId: "c-beta", workspaceId: "ws-beta", objective: "recruiting", active: false })
  assert.equal(res.status, 200)
  assert.equal(state.upserts.length, 1)
})

test("an unassigned campaign can be taken by an Alpha admin or manager", async () => {
  for (const role of ["client_admin", "manager"]) {
    setUp(member(role, "ws-alpha"))
    const res = await post({ metaCampaignId: "c-new", workspaceId: "ws-alpha", objective: "sales" })
    assert.equal(res.status, 200, role)
  }
})

test("the super admin may still move a campaign between workspaces", async () => {
  setUp(superAdmin)
  const res = await post({ metaCampaignId: "c-beta", workspaceId: "ws-alpha", objective: "sales" })
  assert.equal(res.status, 200)
  assert.equal(state.upserts[0].workspaceId, "ws-alpha")
})

test("sales_rep never assigns, even an unassigned campaign", async () => {
  setUp(member("sales_rep", "ws-alpha"))
  const res = await post({ metaCampaignId: "c-new", workspaceId: "ws-alpha", objective: "sales" })
  assert.equal(res.status, 403)
})
