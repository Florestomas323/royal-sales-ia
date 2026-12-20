/**
 * Regression (2026-12-20): an invited member verified their email, signed in
 * and got «Missing or insufficient permissions». The client said
 * emailVerified=true but the cached ID token still carried
 * email_verified=false, which is what the Rules read. The claim must refresh
 * the token first. The Rules side is covered against the real emulator in
 * tests/emulator/claim-invitation.emulator.test.mjs.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
const { ensureVerifiedSession } = require(join(root, ".test-build/lib/firebase/verified-session.js"))

/** A fake Firebase User. `serverVerified` is the truth on the Auth server. */
function fakeUser({ clientVerified, tokenVerified, serverVerified }) {
  const calls = { reload: 0, refresh: 0 }
  const user = {
    emailVerified: clientVerified,
    async reload() { calls.reload++; user.emailVerified = serverVerified },
    async getIdToken(force) { if (force) { calls.refresh++; tokenVerified = serverVerified } return "t" },
    async getIdTokenResult(force) {
      if (force) { calls.refresh++; tokenVerified = serverVerified }
      return { claims: { email_verified: tokenVerified } }
    },
  }
  return { user, calls }
}

test("the incident: client verified, token stale → token is force-refreshed", async () => {
  const { user, calls } = fakeUser({ clientVerified: true, tokenVerified: false, serverVerified: true })
  assert.equal(await ensureVerifiedSession(user), true)
  assert.equal(calls.refresh, 1)
})

test("verified in another tab: client copy is reloaded, then the token refreshed", async () => {
  const { user, calls } = fakeUser({ clientVerified: false, tokenVerified: false, serverVerified: true })
  assert.equal(await ensureVerifiedSession(user), true)
  assert.equal(calls.reload, 1)
  assert.equal(calls.refresh, 1)
})

test("token already fresh: no extra network call", async () => {
  const { user, calls } = fakeUser({ clientVerified: true, tokenVerified: true, serverVerified: true })
  assert.equal(await ensureVerifiedSession(user), true)
  assert.equal(calls.refresh, 0)
  assert.equal(calls.reload, 0)
})

test("really unverified: stays unverified and never claims", async () => {
  const { user } = fakeUser({ clientVerified: false, tokenVerified: false, serverVerified: false })
  assert.equal(await ensureVerifiedSession(user), false)
})

test("reload failing offline does not throw", async () => {
  const { user } = fakeUser({ clientVerified: false, tokenVerified: false, serverVerified: false })
  user.reload = async () => { throw new Error("offline") }
  assert.equal(await ensureVerifiedSession(user), false)
})

test("resolveIdentity checks the token before the invitation lookup", () => {
  const src = readFileSync(join(root, "lib/firebase/membership.ts"), "utf8")
  const check = src.indexOf("ensureVerifiedSession(authUser)")
  const lookup = src.indexOf("await findInvitation(")
  assert.ok(check > 0 && lookup > check, "the token must be refreshed before findInvitation")
})

test("the «ya verifiqué» button refreshes the token, not only the user", () => {
  const src = readFileSync(join(root, "lib/firebase/workspace-context.tsx"), "utf8")
  assert.match(src, /await user\.reload\(\)[\s\S]{0,200}getIdToken\(true\)/)
})
