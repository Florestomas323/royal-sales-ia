import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { readFileSync } from "node:fs"

/**
 * «Quiero información» (login page): validation, anti-spam, dedupe of the
 * email, the Resend call (recipients + Reply-To) and the full route against
 * an in-memory Firestore. Also asserts the login page keeps the contact form
 * OUTSIDE AuthForm, so sign-in and invitations are untouched.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const OWNER = "owner@example.com"

const DELETE = Symbol("delete")
const store = new Map()
function snap(path) {
  const data = store.get(path)
  return { exists: data !== undefined, data: () => (data === undefined ? undefined : structuredClone(data)) }
}
function write(path, data, opts) {
  const base = opts?.merge ? (store.get(path) ?? {}) : {}
  const next = { ...base }
  for (const [k, v] of Object.entries(data)) {
    if (v === DELETE) delete next[k]
    else next[k] = structuredClone(v)
  }
  store.set(path, next)
}
const writes = []
const fakeDb = {
  collection: (name) => ({
    doc: (id) => {
      const path = `${name}/${id}`
      return { path, get: async () => snap(path), set: async (d, o) => { writes.push(name); write(path, d, o) } }
    },
  }),
  runTransaction: async (fn) =>
    fn({
      get: async (ref) => snap(ref.path),
      set: (ref, d, o) => { writes.push(ref.path.split("/")[0]); write(ref.path, d, o) },
    }),
}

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
  if (request === "firebase-admin/firestore") return { FieldValue: { delete: () => DELETE } }
  if (request === "@/lib/firebase/admin") {
    return { getAdminDb: () => fakeDb, isAdminNotConfigured: () => false }
  }
  return loadOriginal.call(this, request, ...rest)
}

const require = Module.createRequire(import.meta.url)
const lib = require(join(build, "lib/contact/inquiry.js"))
const server = require(join(build, "lib/contact/inquiry-server.js"))
const { _resetRateLimit } = require(join(build, "lib/website/rate-limit.js"))
const { POST } = require(join(build, "app/api/contact/route.js"))

// Resend double: records every call.
const sent = []
let resendFails = false
globalThis.fetch = async (url, init) => {
  sent.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization })
  return resendFails
    ? { ok: false, status: 500, text: async () => "boom", json: async () => ({}) }
    : { ok: true, status: 200, json: async () => ({ id: "re_1" }) }
}

const GOOD = { name: "Ana Torres", phone: "+1 (214) 555-0123", email: "Ana@Ejemplo.com", message: "Somos 12 distribuidores." }
const opened = () => Date.now() - 10_000
let ipSeq = 0
function req(body, { origin = "https://app.royalsalesia.com", host = "app.royalsalesia.com", ip, raw } = {}) {
  const headers = new Map([["host", host], ["x-forwarded-for", ip ?? `10.0.0.${++ipSeq}`], ["user-agent", "test"]])
  if (origin) headers.set("origin", origin)
  return {
    url: `https://${host}/api/contact`,
    headers: { get: (k) => headers.get(k.toLowerCase()) ?? null },
    text: async () => raw ?? JSON.stringify(body),
  }
}
function reset() {
  store.clear(); sent.length = 0; writes.length = 0; resendFails = false; _resetRateLimit()
  process.env.RESEND_API_KEY = "re_test"
  process.env.EMAIL_FROM = "Royal Sales IA <avisos@royalsalesia.com>"
  process.env.CONTACT_NOTIFY_TO = OWNER
}

// ---------------------------------------------------------------- pure logic

test("valid payload is normalised (email lower-case, phone digits)", () => {
  const r = lib.parseInquiry({ ...GOOD, website: "", startedAt: opened() })
  assert.equal(r.ok, true)
  assert.equal(r.payload.email, "ana@ejemplo.com")
  assert.equal(r.payload.phoneDigits, "12145550123")
})

test("message is optional; name, phone and email are required", () => {
  assert.equal(lib.parseInquiry({ ...GOOD, message: "", startedAt: opened() }).ok, true)
  const r = lib.parseInquiry({ startedAt: opened() })
  assert.deepEqual(r.errors.map((e) => `${e.field}:${e.reason}`), ["name:required", "phone:required", "email:required"])
})

test("rejects malformed phone, email and oversize fields", () => {
  const f = (o) => lib.parseInquiry({ ...GOOD, ...o, startedAt: opened() }).errors?.map((e) => `${e.field}:${e.reason}`)
  assert.deepEqual(f({ phone: "12345" }), ["phone:invalid"])
  assert.deepEqual(f({ phone: "abc1234567" }), ["phone:invalid"])
  assert.deepEqual(f({ email: "ana@" }), ["email:invalid"])
  assert.deepEqual(f({ name: "x".repeat(121) }), ["name:too_long"])
  assert.deepEqual(f({ message: "x".repeat(1001) }), ["message:too_long"])
  assert.deepEqual(f({ name: 42 }), ["name:invalid"])
})

test("anti-spam verdicts: honeypot, too fast, stale, missing timestamp, links", () => {
  const now = Date.now()
  assert.equal(lib.parseInquiry({ ...GOOD, website: "x", startedAt: now - 10_000 }, now).spam, "honeypot")
  assert.equal(lib.parseInquiry({ ...GOOD, startedAt: now - 500 }, now).spam, "too_fast")
  assert.equal(lib.parseInquiry({ ...GOOD, startedAt: now - 25 * 3600_000 }, now).spam, "stale_form")
  assert.equal(lib.parseInquiry({ ...GOOD }, now).spam, "no_timestamp")
  const links = "https://a.com http://b.com www.c.com"
  assert.equal(lib.parseInquiry({ ...GOOD, message: links, startedAt: now - 10_000 }, now).spam, "too_many_links")
  assert.equal(lib.parseInquiry({ ...GOOD, message: "mira https://a.com", startedAt: now - 10_000 }, now).ok, true)
})

test("shouldNotify: first time yes, within 10 min no, after 10 min yes", () => {
  const now = Date.parse("2026-12-12T12:00:00Z")
  assert.equal(lib.shouldNotify(null, now), true)
  assert.equal(lib.shouldNotify({ lastNotifiedAt: "2026-12-12T11:55:00Z" }, now), false)
  assert.equal(lib.shouldNotify({ lastNotifiedAt: "2026-12-12T11:49:00Z" }, now), true)
  assert.equal(lib.shouldNotify({ lastNotifiedAt: null }, now), true)
})

test("email body escapes HTML and includes a WhatsApp link", () => {
  const p = { ...GOOD, name: "<script>x</script>", email: "a@b.co", phoneDigits: "2145550123", message: "hola <b>" }
  const m = lib.inquiryEmail(p, { repeat: false, submissions: 1, receivedAt: "2026-12-12T12:00:00Z" })
  assert.ok(!m.html.includes("<script>"))
  assert.ok(m.html.includes("&lt;script&gt;"))
  assert.ok(m.text.includes("https://wa.me/12145550123"))
  assert.match(m.subject, /^Nueva solicitud de información/)
})

test("notifyRecipients ignores blanks and invalid entries", () => {
  assert.deepEqual(lib.notifyRecipients(" a@b.co , nope, c@d.com "), ["a@b.co", "c@d.com"])
  assert.deepEqual(lib.notifyRecipients(undefined), [])
})

test("doc id is stable per person and does not contain the email", () => {
  const id = server.inquiryDocId({ email: "ana@ejemplo.com", phoneDigits: "12145550123" })
  assert.equal(id, server.inquiryDocId({ email: "ana@ejemplo.com", phoneDigits: "12145550123" }))
  assert.ok(!id.includes("ana"))
  assert.equal(id.length, 40)
})

// --------------------------------------------------------------------- route

test("POST saves the request and emails the owner with Reply-To the visitor", async () => {
  reset()
  const res = await POST(req({ ...GOOD, website: "", startedAt: opened() }))
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { ok: true })
  const [[path, doc]] = [...store.entries()]
  assert.match(path, /^contactInquiries\//)
  assert.equal(doc.status, "new")
  assert.equal(doc.source, "login_page")
  assert.equal(doc.email, "ana@ejemplo.com")
  assert.equal(doc.submissions, 1)
  assert.equal(doc.emailStatus, "sent")
  assert.ok(!("ip" in doc) && typeof doc.ipHash === "string")
  assert.equal(sent.length, 1)
  assert.equal(sent[0].url, "https://api.resend.com/emails")
  assert.deepEqual(sent[0].body.to, [OWNER])
  assert.equal(sent[0].body.reply_to, "ana@ejemplo.com")
  assert.equal(sent[0].auth, "Bearer re_test")
})

test("only contactInquiries is written — never leads, users, memberships or invitations", async () => {
  reset()
  await POST(req({ ...GOOD, startedAt: opened() }))
  assert.ok(writes.length > 0)
  assert.deepEqual([...new Set(writes)], ["contactInquiries"])
})

test("a re-send within 10 minutes updates the same doc but sends no second email", async () => {
  reset()
  await POST(req({ ...GOOD, startedAt: opened() }))
  await POST(req({ ...GOOD, message: "Otra vez", startedAt: opened() }))
  assert.equal(store.size, 1)
  const doc = [...store.values()][0]
  assert.equal(doc.submissions, 2)
  assert.equal(doc.message, "Otra vez")
  assert.equal(sent.length, 1)
})

test("spam gets a silent 200 and nothing is stored or sent", async () => {
  reset()
  const res = await POST(req({ ...GOOD, website: "http://spam", startedAt: opened() }))
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { ok: true })
  assert.equal(store.size, 0)
  assert.equal(sent.length, 0)
})

test("validation errors come back as 400 with field reasons", async () => {
  reset()
  const res = await POST(req({ ...GOOD, email: "bad", startedAt: opened() }))
  assert.equal(res.status, 400)
  assert.deepEqual(res.body.details, [{ field: "email", reason: "invalid" }])
  assert.equal(store.size, 0)
})

test("cross-site Origin is refused; same host is accepted", async () => {
  reset()
  const bad = await POST(req({ ...GOOD, startedAt: opened() }, { origin: "https://evil.example" }))
  assert.equal(bad.status, 403)
  const noOrigin = await POST(req({ ...GOOD, startedAt: opened() }, { origin: null }))
  assert.equal(noOrigin.status, 200)
})

test("rate limit: 6th post from the same IP within a minute gets 429", async () => {
  reset()
  const statuses = []
  for (let i = 0; i < 6; i++) {
    statuses.push((await POST(req({ ...GOOD, email: `p${i}@x.com`, startedAt: opened() }, { ip: "9.9.9.9" }))).status)
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429])
})

test("oversize body → 413; invalid JSON → 400", async () => {
  reset()
  assert.equal((await POST(req(null, { raw: "x".repeat(9000) }))).status, 413)
  assert.equal((await POST(req(null, { raw: "{nope" }))).status, 400)
})

test("email failure keeps the request and releases the claim so the next send retries", async () => {
  reset()
  resendFails = true
  const res = await POST(req({ ...GOOD, startedAt: opened() }))
  assert.equal(res.status, 200)
  const doc = [...store.values()][0]
  assert.equal(doc.emailStatus, "provider_error")
  assert.equal(doc.lastNotifiedAt, undefined)
  resendFails = false
  await POST(req({ ...GOOD, startedAt: opened() }))
  assert.equal(sent.length, 2)
  assert.equal([...store.values()][0].emailStatus, "sent")
  assert.match(sent[1].body.subject, /^Repite solicitud/)
})

test("without Resend configured the request is still saved", async () => {
  reset()
  delete process.env.RESEND_API_KEY
  const res = await POST(req({ ...GOOD, startedAt: opened() }))
  assert.equal(res.status, 200)
  assert.equal([...store.values()][0].emailStatus, "not_configured")
  assert.equal(sent.length, 0)
})

// -------------------------------------------------------------- login page

test("login page renders ContactRequest after AuthForm, not inside it", () => {
  const page = readFileSync(join(root, "app/login/page.tsx"), "utf8")
  const form = page.indexOf("<AuthForm />")
  const contact = page.indexOf("<ContactRequest />")
  assert.ok(form > 0 && contact > form)
  const authForm = readFileSync(join(root, "components/auth/auth-form.tsx"), "utf8")
  assert.ok(!authForm.includes("ContactRequest"))
})

test("contact form shows info@royalsalesia.com and posts to /api/contact", () => {
  const ui = readFileSync(join(root, "components/auth/contact-request.tsx"), "utf8")
  assert.equal(lib.CONTACT_EMAIL, "info@royalsalesia.com")
  assert.ok(ui.includes("mailto:${CONTACT_EMAIL}"))
  assert.ok(ui.includes('fetch("/api/contact"'))
  assert.ok(!ui.includes("node:crypto"))
})
