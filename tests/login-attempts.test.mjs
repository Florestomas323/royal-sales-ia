import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { createRequire } from "node:module"

/**
 * Login attempt limit: 5 wrong email/password attempts with the same email
 * → 15-minute lock. Decisions are pure (lib/auth/login-attempts.ts); the
 * route, the form wiring and the texts are pinned by source.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
const {
  MAX_FAILED_ATTEMPTS,
  LOCK_DURATION_MS,
  FAILURE_MEMORY_MS,
  statusOf,
  afterFailure,
  isLocked,
  hasActiveCount,
  clearedByPasswordChange,
  countsAsFailedAttempt,
  lockMinutesLeft,
  normalizeLoginEmail,
} = require(join(root, ".test-build/lib/auth/login-attempts.js"))
const read = (p) => readFileSync(join(root, p), "utf8")

const T0 = 1_800_000_000_000

function failTimes(n, start = T0, step = 1000) {
  let record = null
  let status = statusOf(null, start)
  for (let i = 0; i < n; i++) {
    ;({ record, status } = afterFailure(record, start + i * step))
  }
  return { record, status }
}

test("limits are the agreed ones: 5 attempts, 15 minutes", () => {
  assert.equal(MAX_FAILED_ATTEMPTS, 5)
  assert.equal(LOCK_DURATION_MS, 15 * 60 * 1000)
})

test("each failure counts down the attempts left", () => {
  assert.deepEqual(statusOf(null, T0), { locked: false, remaining: 5 })
  assert.deepEqual(failTimes(1).status, { locked: false, remaining: 4 })
  assert.deepEqual(failTimes(2).status, { locked: false, remaining: 3 })
  assert.deepEqual(failTimes(4).status, { locked: false, remaining: 1 })
})

test("the 5th failure locks the email for 15 minutes", () => {
  const { record, status } = failTimes(5)
  const fifthAt = T0 + 4 * 1000
  assert.equal(status.locked, true)
  assert.equal(status.retryAfterMs, LOCK_DURATION_MS)
  assert.equal(record.lockedUntil, fifthAt + LOCK_DURATION_MS)
  assert.equal(isLocked(record, fifthAt + LOCK_DURATION_MS - 1), true)
})

test("failing during a lock never extends it", () => {
  const { record } = failTimes(5)
  const later = record.lockedUntil - 60_000
  const again = afterFailure(record, later)
  assert.equal(again.record.lockedUntil, record.lockedUntil)
  assert.equal(again.status.locked, true)
  assert.equal(again.status.retryAfterMs, 60_000)
})

test("once the lock expires the email starts again with 5 attempts", () => {
  const { record } = failTimes(5)
  const after = record.lockedUntil
  assert.deepEqual(statusOf(record, after), { locked: false, remaining: 5 })
  assert.deepEqual(afterFailure(record, after).status, { locked: false, remaining: 4 })
})

test("old failures are forgotten after a day without failing", () => {
  const { record } = failTimes(4)
  const muchLater = record.lastFailureAt + FAILURE_MEMORY_MS + 1
  assert.deepEqual(statusOf(record, muchLater), { locked: false, remaining: 5 })
})

test("a password changed after the last failure clears the count and the lock", () => {
  const { record } = failTimes(5)
  assert.equal(clearedByPasswordChange(record, record.lastFailureAt + 1), true)
  // A change from before the failures, or no password at all, does not.
  assert.equal(clearedByPasswordChange(record, record.lastFailureAt - 1), false)
  assert.equal(clearedByPasswordChange(record, record.lastFailureAt), false)
  assert.equal(clearedByPasswordChange(record, null), false)
  assert.equal(clearedByPasswordChange(null, T0), false)
})

test("Firebase is only asked about the password when the record still counts", () => {
  assert.equal(hasActiveCount(null, T0), false)
  const { record } = failTimes(2)
  assert.equal(hasActiveCount(record, T0 + 5000), true)
  assert.equal(hasActiveCount(record, record.lastFailureAt + FAILURE_MEMORY_MS + 1), false)
  const locked = failTimes(5).record
  assert.equal(hasActiveCount(locked, locked.lockedUntil - 1), true)
  assert.equal(hasActiveCount(locked, locked.lockedUntil), false)
})

test("only wrong email/password counts, not network errors or MFA", () => {
  assert.equal(countsAsFailedAttempt("auth/invalid-credential"), true)
  assert.equal(countsAsFailedAttempt("auth/wrong-password"), true)
  assert.equal(countsAsFailedAttempt("auth/user-not-found"), true)
  assert.equal(countsAsFailedAttempt("auth/network-request-failed"), false)
  assert.equal(countsAsFailedAttempt("auth/too-many-requests"), false)
  assert.equal(countsAsFailedAttempt("auth/multi-factor-auth-required"), false)
  assert.equal(countsAsFailedAttempt("auth/invalid-email"), false)
})

test("minutes shown round up and never read 0 while locked", () => {
  assert.equal(lockMinutesLeft(LOCK_DURATION_MS), 15)
  assert.equal(lockMinutesLeft(14 * 60_000 + 1), 15)
  assert.equal(lockMinutesLeft(14 * 60_000), 14)
  assert.equal(lockMinutesLeft(500), 1)
})

test("the lock is per email: case and spaces do not create a second counter", () => {
  assert.equal(normalizeLoginEmail("  Ana@Royal.com "), "ana@royal.com")
  assert.equal(normalizeLoginEmail("no-at-sign"), null)
  assert.equal(normalizeLoginEmail(42), null)
})

test("the route is server-side, keyed by a hash of the email, and success needs a verified token", () => {
  const route = read("app/api/auth/login-attempts/route.ts")
  assert.match(route, /action === "success"[\s\S]{0,200}emailFromBearer\(request\)/)
  assert.match(route, /verifyFirebaseIdToken\(idToken, getAdminProjectId\(\)\)/)
  const server = read("lib/auth/login-attempts-server.ts")
  assert.match(server, /createHash\("sha256"\)\.update\(email\)/)
  assert.match(server, /runTransaction/)
  // A correct password during a lock does not clear it.
  assert.match(server, /if \(current && isLocked\(current, now\)\) return statusOf\(current, now\)/)
  // A completed reset clears the record in every action.
  assert.equal(server.match(/clearedByPasswordChange\(/g).length, 3)
  const lookup = read("lib/auth/password-changed-server.ts")
  assert.match(lookup, /accounts:lookup/)
  assert.doesNotMatch(lookup, /from "firebase-admin\/auth"/)
})

test("the form checks the lock before signing in and only counts email/password", () => {
  const form = read("components/auth/auth-form.tsx")
  const check = form.indexOf("await checkLoginLock(email)")
  const signIn = form.indexOf("await signIn(email.trim(), password)")
  assert.ok(check > 0 && signIn > check, "lock is checked before signIn")
  assert.match(form, /!isActivate && err instanceof FirebaseError && countsAsFailedAttempt\(err\.code\)/)
  // Google and recovery never touch the counter.
  const google = form.slice(form.indexOf("async function handleGoogle"), form.indexOf("async function handleSubmit"))
  assert.doesNotMatch(google, /checkLoginLock|reportLogin/)
  const reset = form.slice(form.indexOf("async function handleReset"), form.indexOf("async function handleMfa"))
  assert.doesNotMatch(reset, /checkLoginLock|reportLogin/)
})

test("texts are in Spanish, in lib/i18n.ts", () => {
  const i18n = read("lib/i18n.ts")
  assert.match(i18n, /Te quedan \$\{remaining\} intentos\./)
  assert.match(i18n, /Cuenta bloqueada por demasiados intentos\. Inténtalo de nuevo en \$\{minutes\}/)
  assert.match(i18n, /lockedResetHint: 'Si restableces tu contraseña, el bloqueo se quita enseguida\.'/)
  assert.match(read("components/auth/auth-form.tsx"), /e\.lockedResetHint/)
})
