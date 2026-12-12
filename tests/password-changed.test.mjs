import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

/**
 * lookupPasswordUpdatedAt: asks Identity Toolkit `accounts:lookup` with the
 * service account and reads `passwordUpdatedAt`. Google is faked with fetch.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")

const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request === "@/lib/firebase/admin") return request
  return resolveOriginal.call(this, request, ...rest)
}
const loadOriginal = Module._load
Module._load = function (request, ...rest) {
  if (request === "@/lib/firebase/admin") {
    return {
      getAdminProjectId: () => "demo-proj",
      getAdminApp: () => ({ options: { credential: { getAccessToken: async () => ({ access_token: "sa-token" }) } } }),
    }
  }
  return loadOriginal.call(this, request, ...rest)
}
const require = Module.createRequire(import.meta.url)
const { lookupPasswordUpdatedAt } = require(join(build, "lib/auth/password-changed-server.js"))

const realFetch = globalThis.fetch
test.after(() => { globalThis.fetch = realFetch })

function fakeGoogle(status, body) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return { ok: status >= 200 && status < 300, status, json: async () => body }
  }
  return calls
}

test("asks accounts:lookup by email with the service account", async () => {
  const calls = fakeGoogle(200, { users: [{ email: "ana@royal.com", passwordUpdatedAt: 1_800_000_123_456 }] })
  assert.equal(await lookupPasswordUpdatedAt("ana@royal.com"), 1_800_000_123_456)
  assert.equal(calls[0].url, "https://identitytoolkit.googleapis.com/v1/projects/demo-proj/accounts:lookup")
  assert.equal(calls[0].init.method, "POST")
  assert.equal(calls[0].init.headers.Authorization, "Bearer sa-token")
  assert.deepEqual(JSON.parse(calls[0].init.body), { email: ["ana@royal.com"] })
})

test("no account, or an account without password (Google only) → null", async () => {
  fakeGoogle(200, {})
  assert.equal(await lookupPasswordUpdatedAt("nadie@royal.com"), null)
  fakeGoogle(200, { users: [{ email: "g@royal.com" }] })
  assert.equal(await lookupPasswordUpdatedAt("g@royal.com"), null)
})

test("Google failing throws, so the caller keeps the lock", async () => {
  fakeGoogle(403, { error: { status: "PERMISSION_DENIED" } })
  await assert.rejects(lookupPasswordUpdatedAt("ana@royal.com"))
})
