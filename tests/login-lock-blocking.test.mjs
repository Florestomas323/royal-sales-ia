import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { createRequire } from "node:module"

/**
 * Fase 2 seguridad — Frente 3. Decision of the `beforeUserSignedIn` blocking
 * function (functions/src/lock-decision.ts): while an email is locked by the
 * web counter, ANY email/password sign-in is rejected on the identity
 * server, including a direct Identity Toolkit call with the right password.
 * Google is never blocked; Firestore trouble fails open.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
const read = (p) => readFileSync(join(root, p), "utf8")
const {
  LOGIN_ATTEMPTS_COLLECTION,
  attemptDocId,
  parseAttemptRecord,
  parseValidAfter,
  decideSignIn,
  blockedMessage,
} = require(join(root, ".test-build/functions/src/lock-decision.js"))
const { afterFailure, LOCK_DURATION_MS, MAX_FAILED_ATTEMPTS } = require(join(root, ".test-build/lib/auth/login-attempts.js"))

const NOW = Date.parse("2026-12-12T18:00:00.000Z")
const EMAIL = "qa.lock@example.com"
const sha = (s) => createHash("sha256").update(s).digest("hex")

/** A record locked by 5 failures that ended `agoMs` before NOW. */
function lockedRecord(agoMs = 60_000) {
  let record = null
  const start = NOW - agoMs - (MAX_FAILED_ATTEMPTS - 1) * 1000
  for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) record = afterFailure(record, start + i * 1000).record
  return record
}

/** Reader double: one doc keyed by sha256(email); records which ids were asked. */
function reader(docs) {
  const asked = []
  const fn = async (id) => {
    asked.push(id)
    return docs[id]
  }
  fn.asked = asked
  return fn
}

const pw = (extra = {}) => ({ email: EMAIL, providerId: "password", tokensValidAfterTime: null, ...extra })

test("same collection and document id as the web counter", () => {
  assert.equal(LOGIN_ATTEMPTS_COLLECTION, "loginAttempts")
  assert.equal(attemptDocId(EMAIL), sha(EMAIL))
  assert.match(read("lib/auth/login-attempts-server.ts"), /LOGIN_ATTEMPTS_COLLECTION = "loginAttempts"/)
  assert.match(read("lib/auth/login-attempts-server.ts"), /createHash\("sha256"\)\.update\(email\)\.digest\("hex"\)/)
})

test("locked email + correct password (direct API) is blocked", async () => {
  const record = lockedRecord(60_000)
  const read = reader({ [sha(EMAIL)]: record })
  const d = await decideSignIn(pw(), read, NOW)
  assert.equal(d.action, "block")
  assert.equal(d.minutesLeft, Math.ceil((record.lockedUntil - NOW) / 60_000))
  assert.deepEqual(read.asked, [sha(EMAIL)])
})

test("email is normalized like the web (case and spaces) before hashing", async () => {
  const read = reader({ [sha(EMAIL)]: lockedRecord() })
  const d = await decideSignIn(pw({ email: "  QA.Lock@Example.COM " }), read, NOW)
  assert.equal(d.action, "block")
})

test("lock expired after 15 minutes → allowed", async () => {
  const record = lockedRecord(0)
  const read = reader({ [sha(EMAIL)]: record })
  assert.equal((await decideSignIn(pw(), read, record.lockedUntil - 1)).action, "block")
  assert.deepEqual(await decideSignIn(pw(), read, record.lockedUntil), { action: "allow", reason: "not_locked" })
  assert.equal(record.lockedUntil - record.lastFailureAt, LOCK_DURATION_MS)
})

test("failures below the limit never block (counting stays in the web app)", async () => {
  let record = null
  for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) record = afterFailure(record, NOW - 10_000 + i).record
  const d = await decideSignIn(pw(), reader({ [sha(EMAIL)]: record }), NOW)
  assert.deepEqual(d, { action: "allow", reason: "not_locked" })
})

test("no record → allowed (normal sign-in unaffected)", async () => {
  assert.deepEqual(await decideSignIn(pw(), reader({}), NOW), { action: "allow", reason: "no_record" })
})

test("password reset after the last failure lifts the lock", async () => {
  const record = lockedRecord(120_000)
  const read = reader({ [sha(EMAIL)]: record })
  const resetAt = new Date(record.lastFailureAt + 60_000).toUTCString()
  assert.deepEqual(await decideSignIn(pw({ tokensValidAfterTime: resetAt }), read, NOW), {
    action: "allow",
    reason: "password_changed",
  })
  // Sessions revoked BEFORE the failures do not lift anything.
  const before = new Date(record.lastFailureAt - 60_000).toUTCString()
  assert.equal((await decideSignIn(pw({ tokensValidAfterTime: before }), read, NOW)).action, "block")
})

test("Google and other providers are never blocked nor read", async () => {
  for (const providerId of ["google.com", "custom", "phone", null, undefined]) {
    const read = reader({ [sha(EMAIL)]: lockedRecord() })
    const d = await decideSignIn(pw({ providerId }), read, NOW)
    assert.deepEqual(d, { action: "allow", reason: "not_password" })
    assert.deepEqual(read.asked, [])
  }
})

test("no usable email → allowed without reading", async () => {
  const read = reader({})
  assert.deepEqual(await decideSignIn(pw({ email: null }), read, NOW), { action: "allow", reason: "no_email" })
  assert.deepEqual(read.asked, [])
})

test("fail-open: Firestore error → allowed", async () => {
  const d = await decideSignIn(pw(), async () => { throw new Error("UNAVAILABLE") }, NOW)
  assert.deepEqual(d, { action: "allow", reason: "read_failed" })
})

test("fail-open: Firestore slower than the budget → allowed", async () => {
  const slow = () => new Promise((resolve) => setTimeout(() => resolve(lockedRecord()), 200))
  const d = await decideSignIn(pw(), slow, NOW, 20)
  assert.deepEqual(d, { action: "allow", reason: "read_failed" })
})

test("record parsing matches the server's reader", () => {
  assert.equal(parseAttemptRecord(undefined), null)
  assert.deepEqual(parseAttemptRecord({ failures: 5, lockedUntil: 10, lastFailureAt: 5, expireAt: {} }), {
    failures: 5,
    lockedUntil: 10,
    lastFailureAt: 5,
  })
  assert.deepEqual(parseAttemptRecord({ failures: "x", lockedUntil: NaN }), { failures: 0, lockedUntil: null, lastFailureAt: null })
})

test("tokensValidAfterTime parsing", () => {
  assert.equal(parseValidAfter("Sat, 12 Dec 2026 18:00:00 GMT"), NOW)
  for (const bad of [null, undefined, "", "not a date", 123]) assert.equal(parseValidAfter(bad), null)
})

test("message in Spanish, same wording as the web form", () => {
  assert.equal(
    blockedMessage(1),
    "Cuenta bloqueada por demasiados intentos. Inténtalo de nuevo en 1 minuto. Si restableces tu contraseña, el bloqueo se quita enseguida.",
  )
  assert.match(blockedMessage(14), /en 14 minutos\./)
})

test("wiring: 2nd gen beforeUserSignedIn, HttpsError, never writes, never logs the email", () => {
  const src = read("functions/src/index.ts")
  assert.match(src, /from "firebase-functions\/v2\/identity"/)
  assert.match(src, /beforeUserSignedIn\(/)
  assert.match(src, /throw new HttpsError\("permission-denied", blockedMessage\(/)
  assert.match(src, /additionalUserInfo\?\.providerId/)
  assert.doesNotMatch(src, /\.set\(|\.update\(|\.delete\(|runTransaction/)
  assert.doesNotMatch(src, /logger\.\w+\([^)]*email/)
})

test("functions/ stays out of the Next/Vercel build and the root package", () => {
  assert.deepEqual(JSON.parse(read("tsconfig.json")).exclude, ["node_modules", "functions"])
  const pkg = JSON.parse(read("package.json"))
  assert.equal(pkg.dependencies["firebase-functions"], undefined)
  const fb = JSON.parse(read("firebase.json"))
  assert.equal(fb.functions[0].source, "functions")
  assert.equal(fb.functions[0].codebase, "auth-blocking")
  assert.equal(fb.functions[0].runtime, "nodejs22")
})
