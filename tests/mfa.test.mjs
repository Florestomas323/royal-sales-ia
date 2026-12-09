// MFA (TOTP): pure policy, the ID-token claim with a REAL RS256 signature,
// server enforcement by role, and the super admin route that enables TOTP
// (Google faked at the fetch boundary). No key material is committed: the
// test key and certificate are generated with openssl at run time.
import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { createSign } from "node:crypto"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)

/* ------------------------------ module fakes ------------------------------ */

const state = { membership: null, verified: null, user: null, google: [], googleReply: null }
const fakes = {
  "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) } },
  "./admin": {
    getAdminProjectId: () => "demo-project",
    isAdminNotConfigured: () => false,
    getAdminDb: () => ({
      collection: () => ({ doc: () => ({ get: async () => ({ exists: !!state.membership, data: () => state.membership }) }) }),
    }),
  },
  "./verify-id-token": { verifyFirebaseIdToken: async () => state.verified },
  "@/lib/firebase/admin": {
    getAdminProjectId: () => "demo-project",
    isAdminNotConfigured: () => false,
    getAdminApp: () => ({ options: { credential: { getAccessToken: async () => ({ access_token: "ya29.test-token" }) } } }),
  },
  "@/lib/firebase/server-auth": { authenticateRequest: async () => ({ ok: true, user: state.user }) },
}
const resolveOriginal = Module._resolveFilename
const loadOriginal = Module._load
let useFakes = false
Module._resolveFilename = function (request, ...rest) {
  if (useFakes && request in fakes) return request
  if (request.startsWith("@/")) {
    for (const c of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, c, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
Module._load = function (request, ...rest) {
  if (useFakes && request in fakes) return fakes[request]
  return loadOriginal.call(this, request, ...rest)
}

// Real modules first (pure logic + real token verifier), fakes after.
const mfa = require(join(build, "lib/auth/mfa.js"))
const { verifyFirebaseIdToken, resetCertCacheForTests } = require(join(build, "lib/firebase/verify-id-token.js"))
useFakes = true
const { authenticateRequest } = require(join(build, "lib/firebase/server-auth.js"))
const authConfig = require(join(build, "app/api/admin/auth-config/route.js"))

/* ------------------------------- pure logic ------------------------------- */

test("codes: 6 digits, spaces tolerated, anything else refused", () => {
  assert.equal(mfa.normalizeTotpCode("123456"), "123456")
  assert.equal(mfa.normalizeTotpCode("123 456"), "123456")
  for (const bad of ["12345", "1234567", "12a456", ""]) assert.equal(mfa.normalizeTotpCode(bad), null, bad)
})

test("MFA_REQUIRED_ROLES: unset enforces nothing; unknown roles ignored", () => {
  assert.deepEqual(mfa.parseMfaRequiredRoles(undefined), [])
  assert.deepEqual(mfa.parseMfaRequiredRoles(""), [])
  assert.deepEqual(mfa.parseMfaRequiredRoles(" super_admin , client_admin,owner,client_admin"), ["super_admin", "client_admin"])
})

test("policy: only listed roles need a second factor in the session", () => {
  const req = ["super_admin", "client_admin"]
  assert.equal(mfa.mfaSatisfied("client_admin", null, req), false)
  assert.equal(mfa.mfaSatisfied("client_admin", "totp", req), true)
  assert.equal(mfa.mfaSatisfied("sales_rep", null, req), true)
  assert.equal(mfa.mfaSatisfied("client_admin", null, []), true)
})

test("Firebase errors map to the Spanish messages of the screens", () => {
  assert.equal(mfa.mfaErrorKind("auth/invalid-verification-code"), "invalid_code")
  assert.equal(mfa.mfaErrorKind("auth/requires-recent-login"), "recent_login")
  assert.equal(mfa.mfaErrorKind("auth/unverified-email"), "unverified_email")
  assert.equal(mfa.mfaErrorKind("auth/operation-not-allowed"), "not_enabled")
  assert.equal(mfa.mfaErrorKind("auth/whatever"), "error")
})

test("enabling TOTP keeps everything else in the project's MFA config", () => {
  const current = {
    state: "ENABLED",
    enabledProviders: ["PHONE_SMS"],
    providerConfigs: [{ state: "DISABLED", totpProviderConfig: { adjacentIntervals: 1 } }, { state: "ENABLED", other: 1 }],
  }
  const next = mfa.withTotpEnabled(current)
  assert.equal(next.state, "ENABLED")
  assert.deepEqual(next.enabledProviders, ["PHONE_SMS"])
  assert.equal(next.providerConfigs.length, 2)
  assert.deepEqual(next.providerConfigs[0], { state: "ENABLED", other: 1 })
  assert.equal(mfa.totpStateOf(next), "ENABLED")
  assert.equal(mfa.totpStateOf(current), "DISABLED")
  assert.equal(mfa.totpStateOf(undefined), null)
  assert.deepEqual(mfa.withTotpEnabled(undefined).providerConfigs, [
    { state: "ENABLED", totpProviderConfig: { adjacentIntervals: 5 } },
  ])
})

/* ------------------------- token claim, real RS256 ------------------------- */

function haveOpenssl() {
  try { execFileSync("openssl", ["version"], { stdio: "ignore" }); return true } catch { return false }
}

test("verified token exposes firebase.sign_in_second_factor, and only when present", { skip: !haveOpenssl() && "openssl not available" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mfa-test-"))
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"),
      "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=test"], { stdio: "ignore" })
    const key = readFileSync(join(dir, "k.pem"), "utf8")
    const cert = readFileSync(join(dir, "c.pem"), "utf8")
    const now = 1_800_000_000
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
    const sign = (claims) => {
      const head = b64({ alg: "RS256", kid: "k1", typ: "JWT" })
      const body = b64({ aud: "demo-project", iss: "https://securetoken.google.com/demo-project", sub: "u1",
        iat: now - 10, exp: now + 3000, auth_time: now - 10, ...claims })
      const s = createSign("RSA-SHA256"); s.update(`${head}.${body}`)
      return `${head}.${body}.${s.sign(key).toString("base64url")}`
    }
    const fetchImpl = async () => ({ ok: true, json: async () => ({ k1: cert }), headers: { get: () => "max-age=60" } })
    resetCertCacheForTests()
    const withMfa = await verifyFirebaseIdToken(sign({ firebase: { sign_in_provider: "password", sign_in_second_factor: "totp" } }), "demo-project", { fetchImpl, now })
    assert.equal(withMfa.ok, true)
    assert.equal(withMfa.token.secondFactor, "totp")
    const without = await verifyFirebaseIdToken(sign({ firebase: { sign_in_provider: "password" } }), "demo-project", { fetchImpl, now })
    assert.equal(without.ok, true)
    assert.equal(without.token.secondFactor, null)
    // A forged claim on a token signed by another key is still rejected.
    const forged = sign({ firebase: { sign_in_second_factor: "totp" } }).replace(/\.[^.]+$/, ".AAAA")
    assert.equal((await verifyFirebaseIdToken(forged, "demo-project", { fetchImpl, now })).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/* ------------------------- server enforcement by role ---------------------- */

const req = () => new Request("http://x/api/any", { headers: { authorization: "Bearer t" } })
function session(role, secondFactor) {
  state.verified = { ok: true, token: { uid: "u1", email: "a@b.c", emailVerified: true, secondFactor } }
  state.membership = { role, workspaceId: role === "super_admin" ? null : "ws-a", userId: "p1", status: "active" }
}

test("enforcement is OFF by default: no factor still reaches the API", async () => {
  delete process.env.MFA_REQUIRED_ROLES
  session("client_admin", null)
  const r = await authenticateRequest(req())
  assert.equal(r.ok, true)
})

test("enforcement ON: listed roles without a factor get 403 mfa_required", async () => {
  process.env.MFA_REQUIRED_ROLES = "super_admin,client_admin"
  try {
    for (const role of ["super_admin", "client_admin"]) {
      session(role, null)
      const r = await authenticateRequest(req())
      assert.deepEqual([r.ok, r.status, r.error], [false, 403, "mfa_required"], role)
      session(role, "totp")
      const ok = await authenticateRequest(req())
      assert.equal(ok.ok, true, role)
      assert.equal(ok.user.secondFactor, "totp")
    }
    session("sales_rep", null)
    assert.equal((await authenticateRequest(req())).ok, true, "unlisted role unaffected")
  } finally {
    delete process.env.MFA_REQUIRED_ROLES
  }
})

/* --------------------- /api/admin/auth-config (TOTP switch) ---------------- */

const SUPER = { uid: "s", membership: { role: "super_admin", workspaceId: null } }
const ADMIN = { uid: "a", membership: { role: "client_admin", workspaceId: "ws-a" } }

function fakeGoogle(handler) {
  state.google = []
  globalThis.fetch = async (url, init) => {
    state.google.push({ url: String(url), method: init?.method, headers: init?.headers, body: init?.body ? JSON.parse(init.body) : undefined })
    const { status = 200, json } = handler(String(url), init)
    return { ok: status < 400, status, json: async () => json }
  }
}
const post = (body) => new Request("http://x/api/admin/auth-config", { method: "POST", body: JSON.stringify(body) })

test("only the super admin may read or change the project MFA config", async () => {
  state.user = ADMIN
  fakeGoogle(() => ({ json: {} }))
  assert.equal((await authConfig.GET(new Request("http://x"))).status, 403)
  assert.equal((await authConfig.POST(post({ enable: true }))).status, 403)
  assert.equal(state.google.length, 0, "Google is never called for a non super admin")
})

test("POST needs an explicit { enable: true }", async () => {
  state.user = SUPER
  fakeGoogle(() => ({ json: {} }))
  assert.equal((await authConfig.POST(post({}))).status, 400)
  assert.equal(state.google.length, 0)
})

test("POST reads the config, PATCHes mfa only, keeps SMS, and reports Google's answer", async () => {
  state.user = SUPER
  const existing = { mfa: { state: "ENABLED", enabledProviders: ["PHONE_SMS"] } }
  fakeGoogle((url, init) =>
    init?.method === "PATCH" ? { json: { mfa: JSON.parse(init.body).mfa } } : { json: existing })
  const res = await authConfig.POST(post({ enable: true }))
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { totp: "ENABLED" })
  const [get, patch] = state.google
  assert.equal(get.method, "GET")
  assert.equal(get.url, "https://identitytoolkit.googleapis.com/admin/v2/projects/demo-project/config")
  assert.equal(patch.method, "PATCH")
  assert.equal(patch.url, "https://identitytoolkit.googleapis.com/admin/v2/projects/demo-project/config?updateMask=mfa")
  assert.equal(patch.headers.Authorization, "Bearer ya29.test-token")
  assert.equal(patch.headers["X-Goog-User-Project"], "demo-project")
  assert.deepEqual(patch.body.mfa.enabledProviders, ["PHONE_SMS"])
  assert.equal(patch.body.mfa.state, "ENABLED")
  assert.doesNotMatch(JSON.stringify(res.body), /ya29/, "the access token never reaches the browser")
})

test("Google refusals become clear codes, never a fake success", async () => {
  state.user = SUPER
  fakeGoogle(() => ({ status: 403, json: { error: { status: "PERMISSION_DENIED", message: "no" } } }))
  let res = await authConfig.POST(post({ enable: true }))
  assert.equal(res.body.error, "permission_denied")
  fakeGoogle(() => ({ status: 400, json: { error: { status: "INVALID_ARGUMENT", message: "CONFIGURATION_NOT_FOUND" } } }))
  res = await authConfig.GET(new Request("http://x"))
  assert.deepEqual([res.status, res.body.error], [409, "not_upgraded"])
  fakeGoogle(() => ({ status: 500, json: { error: { status: "INTERNAL", message: "boom" } } }))
  res = await authConfig.POST(post({ enable: true }))
  assert.equal(res.body.error, "google_error")
  assert.equal(state.google.length, 1, "no PATCH after a failed read")
})
