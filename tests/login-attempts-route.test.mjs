import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

/**
 * End-to-end flow of POST /api/auth/login-attempts against an in-memory
 * Firestore and a controlled clock: 5 wrong passwords → lock; the right
 * password during the lock stays blocked; after 15 minutes it works again;
 * completing a password reset lifts the lock and resets the count at once.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")

const store = new Map()
const fakeDb = {
  collection: (name) => ({
    doc: (id) => {
      const path = `${name}/${id}`
      return { path, get: async () => snap(path) }
    },
  }),
  runTransaction: async (fn) =>
    fn({
      get: async (ref) => snap(ref.path),
      set: (ref, data) => store.set(ref.path, structuredClone(data)),
      delete: (ref) => store.delete(ref.path),
    }),
}
function snap(path) {
  const data = store.get(path)
  return { exists: data !== undefined, data: () => (data === undefined ? undefined : structuredClone(data)) }
}

/** email → when Firebase says its password last changed (epoch ms). */
const passwordChanged = new Map()
let lookupFails = false
let lookups = 0

/** idToken → email it was issued for ("bad" fails verification). */
const tokens = { "tok-ana": "ana@royal.com", "tok-qa1": "qa+1@royal.com" }

const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const c of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, c, ...rest) } catch { /* next */ }
    }
  }
  if (request === "next/server" || request === "firebase-admin/firestore") return request
  return resolveOriginal.call(this, request, ...rest)
}
const loadOriginal = Module._load
Module._load = function (request, ...rest) {
  if (request === "next/server") {
    return { NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) } }
  }
  if (request === "firebase-admin/firestore") {
    return { Timestamp: { fromMillis: (ms) => ({ ms }) } }
  }
  if (request === "@/lib/firebase/admin") {
    return { getAdminDb: () => fakeDb, getAdminProjectId: () => "demo", isAdminNotConfigured: () => false }
  }
  if (request === "@/lib/auth/password-changed-server") {
    return {
      lookupPasswordUpdatedAt: async (email) => {
        lookups += 1
        if (lookupFails) throw new Error("google down")
        return passwordChanged.get(email) ?? null
      },
    }
  }
  if (request === "@/lib/firebase/verify-id-token") {
    return {
      verifyFirebaseIdToken: async (idToken) =>
        tokens[idToken]
          ? { ok: true, token: { uid: "u", email: tokens[idToken], emailVerified: true, secondFactor: null } }
          : { ok: false, reason: "bad_signature" },
    }
  }
  return loadOriginal.call(this, request, ...rest)
}

const require = Module.createRequire(import.meta.url)
const { POST } = require(join(build, "app/api/auth/login-attempts/route.js"))

let clock = 1_800_000_000_000
const realNow = Date.now
Date.now = () => clock
test.after(() => { Date.now = realNow })

let ipSeq = 0
function post(body, idToken) {
  const headers = new Headers({ "content-type": "application/json", "x-forwarded-for": `10.0.0.${++ipSeq % 250}` })
  if (idToken) headers.set("authorization", `Bearer ${idToken}`)
  return POST(new Request("http://localhost/api/auth/login-attempts", { method: "POST", headers, body: JSON.stringify(body) }))
}
const fail = (email) => post({ action: "failure", email })
const check = (email) => post({ action: "check", email })
const success = (idToken) => post({ action: "success" }, idToken)

function resetState() {
  store.clear()
  passwordChanged.clear()
  lookupFails = false
  lookups = 0
}

test("5 wrong passwords → lock; right password during the lock stays blocked; after 15 min it works", async () => {
  resetState()
  assert.deepEqual((await check("ana@royal.com")).body, { locked: false, remaining: 5 })
  for (const left of [4, 3, 2, 1]) {
    const res = await fail("Ana@Royal.com ")
    assert.deepEqual(res.body, { locked: false, remaining: left })
    clock += 1000
  }
  const fifth = await fail("ana@royal.com")
  assert.deepEqual(fifth.body, { locked: true, retryAfterSeconds: 900 })

  // A reload does not help: the count lives on the server.
  clock += 60_000
  assert.deepEqual((await check("ana@royal.com")).body, { locked: true, retryAfterSeconds: 840 })
  // Even a correct sign-in is refused while locked, and the lock is kept.
  assert.deepEqual((await success("tok-ana")).body, { locked: true, retryAfterSeconds: 840 })
  assert.equal(store.size, 1)
  // More failures during the lock do not extend it.
  assert.deepEqual((await fail("ana@royal.com")).body, { locked: true, retryAfterSeconds: 840 })

  clock += 14 * 60_000
  assert.deepEqual((await check("ana@royal.com")).body, { locked: false, remaining: 5 })
  assert.deepEqual((await success("tok-ana")).body, { locked: false, remaining: 5 })
  assert.equal(store.size, 0, "a correct sign-in clears the record")
})

test("a correct sign-in resets the count to 0", async () => {
  resetState()
  await fail("ana@royal.com")
  await fail("ana@royal.com")
  assert.deepEqual((await success("tok-ana")).body, { locked: false, remaining: 5 })
  assert.deepEqual((await fail("ana@royal.com")).body, { locked: false, remaining: 4 })
})

test("per email: QA aliases and other people are not affected", async () => {
  resetState()
  for (let i = 0; i < 5; i++) await fail("ana@royal.com")
  assert.equal((await check("ana@royal.com")).body.locked, true)
  assert.deepEqual((await check("qa+1@royal.com")).body, { locked: false, remaining: 5 })
  assert.deepEqual((await success("tok-qa1")).body, { locked: false, remaining: 5 })
})

test("nobody can clear someone else's counter: success needs a valid token", async () => {
  resetState()
  await fail("ana@royal.com")
  assert.equal((await success("bad")).status, 401)
  assert.equal((await success(undefined)).status, 401)
  assert.deepEqual((await check("ana@royal.com")).body, { locked: false, remaining: 4 })
})

test("the email is never stored in clear", async () => {
  resetState()
  await fail("ana@royal.com")
  const [path] = [...store.keys()]
  assert.match(path, /^loginAttempts\/[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify([...store.values()]), /ana@royal\.com/)
})

test("bad requests are rejected", async () => {
  assert.equal((await post({ action: "check", email: "nope" })).status, 400)
  assert.equal((await post({ action: "reset", email: "ana@royal.com" })).status, 400)
})

test("completing the password reset lifts the lock at once and the new password gets in", async () => {
  resetState()
  for (let i = 0; i < 5; i++) await fail("ana@royal.com")
  clock += 2 * 60_000
  assert.equal((await check("ana@royal.com")).body.locked, true)

  // The person opens the emailed link and sets a new password.
  clock += 30_000
  passwordChanged.set("ana@royal.com", clock)
  clock += 10_000

  assert.deepEqual((await check("ana@royal.com")).body, { locked: false, remaining: 5 })
  assert.equal(store.size, 0, "the record is gone, not just ignored")
  assert.deepEqual((await success("tok-ana")).body, { locked: false, remaining: 5 })
})

test("a reset also resets a count that never reached the lock", async () => {
  resetState()
  for (let i = 0; i < 3; i++) await fail("ana@royal.com")
  clock += 1000
  passwordChanged.set("ana@royal.com", clock)
  clock += 1000
  // The next typo starts from 0 again: 4 left, not 1.
  assert.deepEqual((await fail("ana@royal.com")).body, { locked: false, remaining: 4 })
})

test("a password changed BEFORE the failures does not lift the lock", async () => {
  resetState()
  passwordChanged.set("ana@royal.com", clock - 60_000)
  for (let i = 0; i < 5; i++) await fail("ana@royal.com")
  assert.equal((await check("ana@royal.com")).body.locked, true)
  assert.equal((await success("tok-ana")).body.locked, true)
})

test("if Firebase cannot be asked, the lock stays as it was", async () => {
  resetState()
  for (let i = 0; i < 5; i++) await fail("ana@royal.com")
  passwordChanged.set("ana@royal.com", clock + 1)
  clock += 5000
  lookupFails = true
  assert.equal((await check("ana@royal.com")).body.locked, true)
  lookupFails = false
  assert.equal((await check("ana@royal.com")).body.locked, false)
})

test("Firebase is not asked for emails with nothing counted", async () => {
  resetState()
  await check("nadie@royal.com")
  await fail("nadie@royal.com")
  assert.equal(lookups, 0)
})
