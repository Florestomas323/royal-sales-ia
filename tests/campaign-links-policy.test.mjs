import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import Module from "node:module"
import { createRequire } from "node:module"

/**
 * QA F1-04 / D02–D05. Owner decision: the manager (Asistente) manages Meta
 * campaign links exactly like the client_admin (Distribuidor), only in their
 * own workspace. This pins the LOGIC and the comment that documents it.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const candidate of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, candidate, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const require = createRequire(import.meta.url)
const { canManageCampaignLinks, canAccessWorkspace } = require(join(build, "lib/firebase/server-auth.js"))

const user = (role, workspaceId = "ws-alpha") => ({
  uid: `u-${role}`,
  email: null,
  membership: { authUid: `u-${role}`, role, workspaceId: role === "super_admin" ? null : workspaceId, userId: role, email: "", createdAt: "" },
})

test("matrix: who may assign, reassign or remove a campaign link", () => {
  const expected = {
    super_admin: { own: true, other: true },
    client_admin: { own: true, other: false },
    manager: { own: true, other: false },
    sales_rep: { own: false, other: false },
    viewer: { own: false, other: false },
  }
  for (const [role, e] of Object.entries(expected)) {
    assert.equal(canManageCampaignLinks(user(role), "ws-alpha"), e.own, `${role} own`)
    assert.equal(canManageCampaignLinks(user(role), "ws-beta"), e.other, `${role} cross-tenant`)
  }
})

test("everybody in the workspace may READ links; nobody reads another tenant's", () => {
  for (const role of ["client_admin", "manager", "sales_rep", "viewer"]) {
    assert.equal(canAccessWorkspace(user(role), "ws-alpha", false), true, role)
    assert.equal(canAccessWorkspace(user(role), "ws-beta", false), false, role)
  }
})

test("the comment documents the manager as allowed (F1-04)", () => {
  const src = readFileSync(join(root, "lib/firebase/server-auth.ts"), "utf8")
  assert.doesNotMatch(src, /manager\s+→ read only/)
  assert.match(src, /manager\s+→ only their own workspace \(assign, reassign, remove\)/)
})
