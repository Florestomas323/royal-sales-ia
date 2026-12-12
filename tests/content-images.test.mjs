// Content Lab images (Higgsfield + private Vercel Blob). The COMPILED routes
// and the real credits / assets / cleanup logic run against an in-memory
// Firestore double. Only I/O edges are faked: Admin SDK, ID-token auth, the
// Higgsfield HTTP adapter, Vercel Blob and email.
import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)

// ------------------------------------------------------------ Firestore double
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
const store = new Map()
let autoId = 0
function snap(path) {
  return { exists: store.has(path), id: path.split("/").pop(), data: () => clone(store.get(path)), ref: docRef(path) }
}
function docRef(path) {
  return {
    id: path.split("/").pop(),
    path,
    get: async () => snap(path),
    set: async (data, opts) => { store.set(path, opts?.merge ? { ...(store.get(path) ?? {}), ...clone(data) } : clone(data)) },
    update: async (patch) => {
      if (!store.has(path)) throw new Error(`update on missing ${path}`)
      store.set(path, { ...store.get(path), ...clone(patch) })
    },
    delete: async () => { store.delete(path) },
    collection: (c) => colRef(`${path}/${c}`),
  }
}
function colRef(cpath) {
  const q = (filters = [], order = null, lim = Infinity) => ({
    where: (f, op, v) => q([...filters, [f, op, v]], order, lim),
    orderBy: (f, dir = "asc") => q(filters, [f, dir], lim),
    limit: (n) => q(filters, order, n),
    get: async () => {
      let docs = [...store.keys()]
        .filter((k) => k.startsWith(`${cpath}/`) && !k.slice(cpath.length + 1).includes("/"))
        .map(snap)
        .filter((d) => filters.every(([f, op, v]) => (op === "==" ? d.data()[f] === v : true)))
      if (order) {
        const [f, dir] = order
        docs.sort((a, b) => (a.data()[f] < b.data()[f] ? -1 : 1) * (dir === "desc" ? -1 : 1))
      }
      docs = docs.slice(0, lim)
      return { docs, empty: docs.length === 0, size: docs.length }
    },
  })
  return { ...q(), doc: (id) => docRef(`${cpath}/${id ?? `auto${++autoId}`}`) }
}
const db = {
  collection: (c) => colRef(c),
  runTransaction: async (fn) => {
    const tx = {
      get: async (r) => snap(r.path),
      set: (r, d) => { store.set(r.path, clone(d)) },
      update: (r, p) => {
        if (!store.has(r.path)) throw new Error(`tx update on missing ${r.path}`)
        store.set(r.path, { ...store.get(r.path), ...clone(p) })
      },
      create: (r, d) => {
        if (store.has(r.path)) throw new Error("already exists")
        store.set(r.path, clone(d))
      },
      delete: (r) => { store.delete(r.path) },
    }
    return fn(tx)
  },
  batch: () => {
    const ops = []
    return { delete: (r) => ops.push(r), commit: async () => { for (const r of ops) store.delete(r.path) } }
  },
}

// ------------------------------------------------------------ fakes
const state = { user: null }
const hf = {
  configured: true,
  uploads: [],
  submits: [],
  submitResult: null,
  submitQueue: [],
  status: { ok: true, data: { state: "queued", imageUrls: [], error: null } },
  deleted: [],
}
const blob = {
  configured: true,
  files: new Map(), // pathname -> { bytes, contentType }
  ttl: [],
  deleted: [],
  failTtl: false,
}
const mails = []

const higgsfieldFake = {
  isHiggsfieldConfigured: () => hf.configured,
  uploadReference: async (bytes, contentType) => {
    hf.uploads.push({ size: bytes.byteLength, contentType })
    return { ok: true, data: "https://cdn.higgsfield.example/uploads/ref.jpg" }
  },
  FIRST_SUBMIT_TIMEOUT_MS: 55_000,
  RETRY_SUBMIT_TIMEOUT_MS: 45_000,
  isRetryableSubmit: (kind) => kind === "timeout" || kind === "rate_limit" || kind === "server",
  submitGeneration: async (path, input, key, timeoutMs) => {
    hf.submits.push({ path, input: clone(input), key, timeoutMs })
    if (hf.submitQueue.length > 0) return hf.submitQueue.shift()
    return hf.submitResult ?? { ok: true, data: { requestId: `req-${key}`, statusUrl: `https://api.higgsfield.ai/requests/req-${key}/status` } }
  },
  getStatus: async () => hf.status,
  downloadOutput: async () => ({ ok: true, data: { bytes: new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), contentType: "image/jpeg" } }),
  deleteRequestData: async (id) => { hf.deleted.push(id); return true },
}
const storageFake = {
  isBlobConfigured: () => blob.configured,
  readPrivateBytes: async (p) => {
    const f = blob.files.get(p)
    return f ? { bytes: f.bytes, contentType: f.contentType } : null
  },
  readPrivate: async (p) => {
    const f = blob.files.get(p)
    return f ? { stream: new Blob([f.bytes]).stream(), contentType: f.contentType, size: f.bytes.byteLength } : null
  },
  putPrivate: async (pathname, bytes, contentType, ttlDays) => {
    blob.files.set(pathname, { bytes, contentType, ttlDays })
    return { pathname, url: `https://store.private.blob.vercel-storage.com/${pathname}`, contentType, sizeBytes: bytes.byteLength, uploadedAt: new Date().toISOString() }
  },
  headPrivate: async (p) => {
    const f = blob.files.get(p)
    return f ? { pathname: p, url: `https://store.private.blob.vercel-storage.com/${p}`, contentType: f.contentType, sizeBytes: f.bytes.byteLength, uploadedAt: new Date().toISOString() } : null
  },
  setBlobTtl: async (url, days) => {
    if (blob.failTtl) throw new Error("ttl failed")
    blob.ttl.push({ url, days })
  },
  deletePrivate: async (urls) => { blob.deleted.push(...urls) },
  listPrivateUrls: async (prefix) => [...blob.files.keys()].filter((k) => k.startsWith(prefix)).map((k) => `https://store.private.blob.vercel-storage.com/${k}`),
}

const fakes = {
  "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) } },
  "@/lib/firebase/admin": { getAdminDb: () => db, isAdminNotConfigured: () => false },
  "@/lib/firebase/server-auth": {
    authenticateRequest: async () => (state.user ? { ok: true, user: state.user } : { ok: false, status: 401, error: "missing_token" }),
    canAccessWorkspace: (user, ws, write) => {
      const { role, workspaceId } = user.membership
      if (role === "super_admin") return true
      if (workspaceId !== ws) return false
      return write ? ["client_admin", "manager"].includes(role) : true
    },
  },
  "@/lib/email/send": { sendEmail: async (m) => { mails.push(m); return { sent: true } } },
  "./higgsfield": higgsfieldFake,
  "@/lib/content-lab/images/higgsfield": higgsfieldFake,
  "./storage": storageFake,
  "@/lib/content-lab/images/storage": storageFake,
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

const catalog = require(join(build, "lib/content-lab/images/catalog.js"))
const policy = require(join(build, "lib/content-lab/images/policy.js"))
const realHf = require(join(build, "lib/content-lab/images/higgsfield.js"))
const { cronAuthorized } = require(join(build, "lib/server/cron-auth.js"))
const assets = require(join(build, "lib/content-lab/images/assets.js"))
const cleanup = require(join(build, "lib/content-lab/images/cleanup.js"))
const imagesRoute = require(join(build, "app/api/content-lab/images/route.js"))
const assetRoute = require(join(build, "app/api/content-lab/assets/[id]/route.js"))
const fileRoute = require(join(build, "app/api/content-lab/assets/[id]/file/route.js"))
const creditsRoute = require(join(build, "app/api/content-lab/credits/route.js"))
const libraryRoute = require(join(build, "app/api/content-lab/assets/route.js"))

const member = (role, ws, userId = `${role}-${ws}`) =>
  ({ uid: `uid-${userId}`, membership: { role, workspaceId: ws, userId, email: "", status: "active" } })
const superAdmin = { uid: "uid-sa", membership: { role: "super_admin", workspaceId: null, userId: "sa", email: "", status: "active" } }

function reset() {
  store.clear()
  hf.uploads = []; hf.submits = []; hf.submitResult = null; hf.submitQueue = []; hf.deleted = []
  hf.status = { ok: true, data: { state: "queued", imageUrls: [], error: null } }
  hf.configured = true
  blob.files.clear(); blob.ttl = []; blob.deleted = []; blob.failTtl = false; blob.configured = true
  mails.length = 0
  store.set("workspaces/ws-alpha", { name: "Alpha", status: "active" })
  store.set("workspaces/ws-beta", { name: "Beta", status: "active" })
}
const month = new Date().toISOString().slice(0, 7)
const creditsOf = (ws) => store.get(`contentImageCredits/w_${ws}__${month}`)
const assetsOf = (ws) => [...store.keys()].filter((k) => k.startsWith(`workspaces/${ws}/contentAssets/`)).map((k) => ({ id: k.split("/").pop(), ...store.get(k) }))
const post = (body) => imagesRoute.POST(new Request("http://x/api/content-lab/images", { method: "POST", body: JSON.stringify(body) }))
const ctx = (id) => ({ params: Promise.resolve({ id }) })

function putReference(ws, id, kind = "reference", size = 1000) {
  const pathname = `content-lab/${ws}/references/${id}.jpg`
  blob.files.set(pathname, { bytes: new Uint8Array(size), contentType: "image/jpeg" })
  const now = new Date().toISOString()
  store.set(`workspaces/${ws}/contentAssets/${id}`, {
    ...assets.blankAsset({ workspaceId: ws, kind, status: "ready", createdBy: "u" }, new Date()),
    blobPathname: pathname, blobUrl: `https://store.private.blob.vercel-storage.com/${pathname}`,
    contentType: "image/jpeg", sizeBytes: size, uploadedAt: now,
  })
}

// ============================================================ pure modules

test("catalog: verified Seedream prices, every approved size mapped, 4:5 via 3:4 + crop", () => {
  const std = catalog.findModel("seedream-5-pro-std")
  const hd = catalog.findModel("seedream-5-pro-hd")
  assert.equal(catalog.costMicros(std, "1:1"), 54_000)
  assert.equal(catalog.costMicros(hd, "9:16"), 108_000)
  for (const m of catalog.IMAGE_MODELS) {
    for (const a of ["1:1", "4:5", "9:16", "16:9"]) assert.ok(m.aspects[a], `${m.id} ${a}`)
    assert.ok(m.priceSource.startsWith("https://open.higgsfield.ai/"))
  }
  assert.deepEqual(std.aspects["4:5"], { provider: "3:4", cropTo: "4:5" })
  assert.equal(catalog.findModel("made-up-model"), null)
})

test("catalog: price overrides accept only known models and sane prices", () => {
  assert.deepEqual(catalog.parsePriceOverrides('{"seedream-5-pro-std":0.06,"ghost":1,"seedream-5-pro-hd":-1}'), { "seedream-5-pro-std": 0.06 })
  assert.deepEqual(catalog.parsePriceOverrides("not json"), {})
  assert.deepEqual(catalog.parsePriceOverrides('{"seedream-5-pro-std": 99}'), {})
  assert.equal(catalog.costMicros(catalog.findModel("seedream-5-pro-std"), "1:1", { "seedream-5-pro-std": 0.06 }), 60_000)
  assert.equal(catalog.formatUsd(4_946_000), "$4.94")
})

test("policy: expiry label days, 7/3/1 notices fire once each", () => {
  const now = new Date("2026-12-12T12:00:00Z")
  assert.equal(policy.daysLeft("2026-12-13T13:00:00Z", now), 2)
  assert.equal(policy.daysLeft("2026-12-12T13:00:00Z", now), 1)
  assert.equal(policy.daysLeft("2026-12-01T00:00:00Z", now), 0)
  assert.equal(policy.daysLeft(null, now), null)
  assert.equal(policy.dueNotice(10, null), null)
  assert.equal(policy.dueNotice(7, null), 7)
  assert.equal(policy.dueNotice(6, 7), null)
  assert.equal(policy.dueNotice(3, 7), 3)
  assert.equal(policy.dueNotice(2, 3), null)
  assert.equal(policy.dueNotice(1, 3), 1)
  assert.equal(policy.dueNotice(1, 1), null)
  assert.equal(policy.dueNotice(0, null), null)
  // A reference uploaded 1.5 days before use survives until 24 h after use.
  assert.equal(policy.ttlDaysUntil("2026-12-10T00:00:00Z", "2026-12-12T12:00:00Z"), 3)
  assert.equal(policy.ttlDaysUntil("2026-12-12T00:00:00Z", "2026-12-12T00:00:00Z"), 1)
})

test("policy: $5/month, no rollover, 3 jobs in flight, 50+50 and 500 MB", () => {
  assert.equal(policy.availableMicros(undefined), 5_000_000)
  assert.deepEqual(policy.canReserve({ spentMicros: 4_950_000 }, 54_000), { ok: false, reason: "insufficient_credits" })
  assert.deepEqual(policy.canReserve({ spentMicros: 4_946_000 }, 54_000), { ok: true })
  const three = { reservations: { a: { micros: 1, at: "" }, b: { micros: 1, at: "" }, c: { micros: 1, at: "" } } }
  assert.deepEqual(policy.canReserve(three, 1), { ok: false, reason: "too_many_jobs" })
  assert.equal(policy.monthKey(new Date("2026-12-31T23:59:00Z")), "2026-12")
  assert.equal(policy.nextRenewal(new Date("2026-12-31T23:59:00Z")), "2027-01-01T00:00:00.000Z")
  assert.deepEqual(policy.canKeep({ favoritesCount: 50 }, "favorite", 1), { ok: false, reason: "favorites_limit" })
  assert.deepEqual(policy.canKeep({ productsCount: 50 }, "product", 1), { ok: false, reason: "products_limit" })
  assert.deepEqual(policy.canKeep({ permanentBytes: 500 * 1024 * 1024 - 10 }, "favorite", 11), { ok: false, reason: "storage_limit" })
  assert.deepEqual(policy.canKeep({}, "product", 10 * 1024 * 1024), { ok: true })
  assert.equal(policy.purgeIsDue("2026-11-12T12:00:00Z", new Date("2026-12-12T12:00:00Z")), true)
  assert.equal(policy.purgeIsDue("2026-11-13T12:00:00Z", new Date("2026-12-12T12:00:00Z")), false)
})

test("higgsfield adapter: credentials, host pinning, status parsing, image sniffing", () => {
  assert.equal(realHf.readCredentials({ HIGGSFIELD_API_KEY: "kid:ksecret" }), "kid:ksecret")
  assert.equal(realHf.readCredentials({ HIGGSFIELD_API_KEY: "no-colon" }), null)
  assert.equal(realHf.readCredentials({ HF_API_KEY_ID: "a", HF_API_KEY_SECRET: "b" }), "a:b")
  assert.equal(realHf.isApiUrl("https://api.higgsfield.ai/requests/x/status"), true)
  assert.equal(realHf.isApiUrl("https://evil.example/requests/x/status"), false)
  assert.equal(realHf.isApiUrl("http://api.higgsfield.ai/requests"), false)
  assert.deepEqual(realHf.parseStatus({ status: "completed", images: [{ url: "https://cdn/x.jpg" }, { url: "javascript:1" }] }), {
    state: "completed", imageUrls: ["https://cdn/x.jpg"], error: null,
  })
  assert.equal(realHf.parseStatus({ status: "weird" }), null)
  assert.equal(realHf.sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0])), "image/jpeg")
  assert.equal(realHf.sniffImageType(new Uint8Array([0x3c, 0x68, 0x74, 0x6d])), null)
  for (const k of ["timeout", "rate_limit", "server"]) assert.equal(realHf.isRetryableSubmit(k), true, k)
  for (const k of ["auth", "bad_request", "not_configured"]) assert.equal(realHf.isRetryableSubmit(k), false, k)
  assert.ok(realHf.FIRST_SUBMIT_TIMEOUT_MS > 30_000 && realHf.FIRST_SUBMIT_TIMEOUT_MS <= 60_000)
})

test("cron auth fails closed and compares the full header", () => {
  assert.equal(cronAuthorized("Bearer 0123456789abcdef", undefined), false)
  assert.equal(cronAuthorized("Bearer short", "short"), false)
  assert.equal(cronAuthorized("Bearer 0123456789abcdef", "0123456789abcdef"), true)
  assert.equal(cronAuthorized("Bearer 0123456789abcdeX", "0123456789abcdef"), false)
  assert.equal(cronAuthorized(null, "0123456789abcdef"), false)
})

// ============================================================ generation route

test("sales_rep and viewer cannot generate images", async () => {
  reset()
  for (const role of ["sales_rep", "viewer"]) {
    state.user = member(role, "ws-alpha")
    const res = await post({ prompt: "olla en cocina", aspect: "1:1" })
    assert.equal(res.status, 403, role)
  }
  assert.equal(hf.submits.length, 0)
  assert.equal(creditsOf("ws-alpha"), undefined)
})

test("a body naming another workspace still bills and stores in the caller's own", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  const res = await post({ workspaceId: "ws-beta", prompt: "olla en cocina", aspect: "1:1" })
  assert.equal(res.status, 202)
  assert.equal(assetsOf("ws-beta").length, 0)
  assert.equal(assetsOf("ws-alpha").length, 1)
  assert.equal(creditsOf("ws-beta"), undefined)
  assert.equal(Object.keys(creditsOf("ws-alpha").reservations).length, 1)
  assert.equal(hf.submits[0].path, "bytedance/seedream/v5.0/pro/text-to-image")
  assert.equal(hf.submits[0].key, assetsOf("ws-alpha")[0].id, "Idempotency-Key is the asset id")
})

test("a reference from another workspace is not found and reserves nothing", async () => {
  reset()
  putReference("ws-beta", "refbeta")
  state.user = member("manager", "ws-alpha")
  const res = await post({ prompt: "olla en cocina", aspect: "1:1", referenceAssetId: "refbeta" })
  assert.equal(res.status, 404)
  assert.equal(res.body.error, "reference_not_found")
  assert.equal(creditsOf("ws-alpha"), undefined)
  assert.equal(hf.uploads.length, 0)
})

test("the reference goes to Higgsfield through ITS upload, never as a Blob URL or token", async () => {
  reset()
  putReference("ws-alpha", "ref1", "reference", 4096)
  state.user = member("client_admin", "ws-alpha")
  const res = await post({ prompt: "olla sobre mesa", aspect: "4:5", referenceAssetId: "ref1" })
  assert.equal(res.status, 202)
  assert.deepEqual(hf.uploads, [{ size: 4096, contentType: "image/jpeg" }])
  const sub = hf.submits[0]
  assert.equal(sub.path, "bytedance/seedream/v5.0/pro/edit")
  assert.deepEqual(sub.input.image_urls, ["https://cdn.higgsfield.example/uploads/ref.jpg"])
  assert.equal(sub.input.aspect_ratio, "3:4", "4:5 is requested as 3:4")
  assert.doesNotMatch(JSON.stringify(sub.input), /vercel-storage|BLOB_READ_WRITE|vercel_blob_rw/)
  assert.equal(res.body.asset.cropTo, "4:5")
  // Temporary reference: deleted 24 h after this generation.
  const ref = store.get("workspaces/ws-alpha/contentAssets/ref1")
  const left = Date.parse(ref.deleteAfter) - Date.now()
  assert.ok(left > 23.9 * 3600_000 && left <= 24 * 3600_000)
  assert.ok(blob.ttl.some((t) => t.url.includes("ref1") && t.days >= 1))
})

test("«Guardar referencia en Mis productos» turns it into a product without expiry", async () => {
  reset()
  putReference("ws-alpha", "ref2", "reference", 2048)
  state.user = member("manager", "ws-alpha")
  const res = await post({ prompt: "olla sobre mesa", aspect: "1:1", referenceAssetId: "ref2", saveReference: true, referenceLabel: "Olla 5 qt" })
  assert.equal(res.status, 202)
  assert.equal(res.body.referenceSaved, true)
  const ref = store.get("workspaces/ws-alpha/contentAssets/ref2")
  assert.equal(ref.kind, "product")
  assert.equal(ref.expiresAt, null)
  assert.equal(ref.label, "Olla 5 qt")
  assert.equal(store.get("contentAssetStats/ws-alpha").productsCount, 1)
  assert.equal(store.get("contentAssetStats/ws-alpha").permanentBytes, 2048)
  assert.ok(blob.ttl.some((t) => t.url.includes("ref2") && t.days === null), "TTL cleared")
})

test("credits: 402 when the month is spent, 429 beyond 3 jobs in flight", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  store.set(`contentImageCredits/w_ws-alpha__${month}`, {
    workspaceId: "ws-alpha", month, allowanceMicros: 5_000_000, topUpMicros: 0, spentMicros: 4_960_000, reservations: {},
  })
  let res = await post({ prompt: "olla en cocina", aspect: "1:1" })
  assert.equal(res.status, 402)
  assert.equal(res.body.error, "insufficient_credits")
  assert.equal(assetsOf("ws-alpha").length, 0)

  reset()
  state.user = member("client_admin", "ws-alpha")
  for (let i = 0; i < 3; i++) assert.equal((await post({ prompt: "olla en cocina", aspect: "9:16" })).status, 202)
  res = await post({ prompt: "olla en cocina", aspect: "9:16" })
  assert.equal(res.status, 429)
  assert.equal(res.body.error, "too_many_jobs")
  assert.equal(Object.values(creditsOf("ws-alpha").reservations).reduce((s, r) => s + r.micros, 0), 3 * 54_000)
})

test("a permanent provider refusal on submit refunds the reservation", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  hf.submitResult = { ok: false, kind: "auth", detail: "HTTP 401" }
  const res = await post({ prompt: "olla en cocina", aspect: "16:9" })
  assert.equal(res.status, 502)
  const [asset] = assetsOf("ws-alpha")
  assert.equal(asset.status, "failed")
  assert.equal(asset.chargeStatus, "released")
  assert.deepEqual(creditsOf("ws-alpha").reservations, {})
  assert.equal(creditsOf("ws-alpha").spentMicros, 0)
})

test("bad input is refused before any credit is touched", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  assert.equal((await post({ prompt: "olla", aspect: "3:2" })).status, 400)
  assert.equal((await post({ prompt: "ok", aspect: "1:1" })).status, 400)
  assert.equal((await post({ prompt: "olla", aspect: "1:1", modelId: "free-model" })).status, 400)
  hf.configured = false
  assert.equal((await post({ prompt: "olla", aspect: "1:1" })).status, 503)
  assert.equal(creditsOf("ws-alpha"), undefined)
})

// ============================================================ job lifecycle

test("a completed job is copied to private Blob with a 30-day TTL and charged once", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  await post({ prompt: "olla en cocina", aspect: "1:1" })
  const [job] = assetsOf("ws-alpha")
  hf.status = { ok: true, data: { state: "completed", imageUrls: ["https://cdn.higgsfield.example/out.jpg"], error: null } }
  const view = await assets.refreshJob("ws-alpha", job.id, new Date(Date.now() + 10_000))
  assert.equal(view.status, "ready")
  assert.equal(view.daysLeft, 30)
  const stored = blob.files.get(`content-lab/ws-alpha/generated/${job.id}.jpg`)
  assert.equal(stored.ttlDays, 30)
  assert.equal(creditsOf("ws-alpha").spentMicros, 54_000)
  assert.deepEqual(creditsOf("ws-alpha").reservations, {})
  assert.deepEqual(hf.deleted, [`req-${job.id}`], "provider copy removed")
  // A second refresh (another poll, or the cron) charges nothing more.
  await assets.refreshJob("ws-alpha", job.id, new Date(Date.now() + 20_000))
  assert.equal(creditsOf("ws-alpha").spentMicros, 54_000)
})

test("nsfw / failed jobs are released: Higgsfield does not charge them either", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  await post({ prompt: "olla en cocina", aspect: "1:1" })
  const [job] = assetsOf("ws-alpha")
  hf.status = { ok: true, data: { state: "nsfw", imageUrls: [], error: null } }
  const view = await assets.refreshJob("ws-alpha", job.id, new Date(Date.now() + 10_000))
  assert.equal(view.status, "failed")
  assert.equal(view.failureReason, "nsfw")
  assert.equal(creditsOf("ws-alpha").spentMicros, 0)
  assert.deepEqual(creditsOf("ws-alpha").reservations, {})
})

// ============================================================ serving & isolation

test("the file of another workspace's asset answers 404; super_admin may name it", async () => {
  reset()
  putReference("ws-beta", "prodbeta", "product")
  state.user = member("manager", "ws-alpha")
  let res = await fileRoute.GET(new Request("http://x/api/content-lab/assets/prodbeta/file?workspaceId=ws-beta"), ctx("prodbeta"))
  assert.equal(res.status, 404)
  state.user = superAdmin
  res = await fileRoute.GET(new Request("http://x/api/content-lab/assets/prodbeta/file?workspaceId=ws-beta"), ctx("prodbeta"))
  assert.equal(res.status, 200)
  assert.equal(res.headers.get("Cache-Control"), "private, max-age=300")
  assert.equal((await res.arrayBuffer()).byteLength, 1000)
})

test("the library never exposes Blob URLs or provider ids", async () => {
  reset()
  putReference("ws-alpha", "prodA", "product")
  state.user = member("client_admin", "ws-alpha")
  await post({ prompt: "olla en cocina", aspect: "1:1" })
  const res = await libraryRoute.GET(new Request("http://x/api/content-lab/assets"))
  assert.equal(res.status, 200)
  const text = JSON.stringify(res.body)
  assert.doesNotMatch(text, /blob\.vercel-storage|api\.higgsfield|req-/)
  assert.equal(res.body.assets.length, 2)
  assert.equal(res.body.credits.availableMicros, 5_000_000 - 54_000)
})

test("favorites: limit of 50 enforced; unfavorite gives 30 more days", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  await post({ prompt: "olla en cocina", aspect: "1:1" })
  const [job] = assetsOf("ws-alpha")
  hf.status = { ok: true, data: { state: "completed", imageUrls: ["https://cdn/out.jpg"], error: null } }
  await assets.refreshJob("ws-alpha", job.id, new Date(Date.now() + 10_000))

  store.set("contentAssetStats/ws-alpha", { workspaceId: "ws-alpha", favoritesCount: 50, productsCount: 0, permanentBytes: 0 })
  const patch = (body) => assetRoute.PATCH(new Request(`http://x/api/content-lab/assets/${job.id}`, { method: "PATCH", body: JSON.stringify(body) }), ctx(job.id))
  let res = await patch({ favorite: true })
  assert.equal(res.status, 409)
  assert.equal(res.body.error, "favorites_limit")

  store.set("contentAssetStats/ws-alpha", { workspaceId: "ws-alpha", favoritesCount: 0, productsCount: 0, permanentBytes: 0 })
  res = await patch({ favorite: true })
  assert.equal(res.status, 200)
  assert.equal(res.body.asset.expiresAt, null)
  assert.equal(store.get("contentAssetStats/ws-alpha").favoritesCount, 1)

  res = await patch({ favorite: false })
  assert.equal(res.status, 200)
  assert.equal(res.body.asset.daysLeft, 30)
  assert.equal(store.get("contentAssetStats/ws-alpha").favoritesCount, 0)
})

test("favorite is rolled back when the Blob TTL cannot be cleared", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  await post({ prompt: "olla en cocina", aspect: "1:1" })
  const [job] = assetsOf("ws-alpha")
  hf.status = { ok: true, data: { state: "completed", imageUrls: ["https://cdn/out.jpg"], error: null } }
  await assets.refreshJob("ws-alpha", job.id, new Date(Date.now() + 10_000))
  blob.failTtl = true
  const res = await assetRoute.PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ favorite: true }) }), ctx(job.id))
  assert.equal(res.status, 502)
  assert.equal(store.get(`workspaces/ws-alpha/contentAssets/${job.id}`).favorite, false)
  assert.equal(store.get("contentAssetStats/ws-alpha").favoritesCount, 0)
})

test("delete is immediate and permanent, and frees the product slot", async () => {
  reset()
  putReference("ws-alpha", "prodX", "product", 3000)
  store.set("contentAssetStats/ws-alpha", { workspaceId: "ws-alpha", favoritesCount: 0, productsCount: 1, permanentBytes: 3000 })
  state.user = member("manager", "ws-alpha")
  const res = await assetRoute.DELETE(new Request("http://x/api/content-lab/assets/prodX"), ctx("prodX"))
  assert.equal(res.status, 200)
  assert.equal(store.has("workspaces/ws-alpha/contentAssets/prodX"), false)
  assert.ok(blob.deleted.some((u) => u.includes("prodX")))
  assert.equal(store.get("contentAssetStats/ws-alpha").productsCount, 0)
  assert.equal(store.get("contentAssetStats/ws-alpha").permanentBytes, 0)
})

// ============================================================ credits top-up

test("top-up in CREDITS: super_admin only, capped at 2,000, current month only", async () => {
  reset()
  const call = (body) => creditsRoute.POST(new Request("http://x/api/content-lab/credits", { method: "POST", body: JSON.stringify(body) }))
  state.user = member("client_admin", "ws-alpha")
  assert.equal((await call({ workspaceId: "ws-alpha", credits: 100 })).status, 403)
  state.user = superAdmin
  assert.equal((await call({ workspaceId: "ws-alpha", credits: 2001 })).status, 400)
  assert.equal((await call({ workspaceId: "ws-alpha", usd: 5 })).status, 400, "dollars are no longer accepted")
  assert.equal((await call({ workspaceId: "ws-nope", credits: 100 })).status, 404)
  const res = await call({ workspaceId: "ws-alpha", credits: 100 })
  assert.equal(res.status, 200)
  assert.equal(res.body.credits.availableMicros, 10_000_000, "100 + 100 credits")
  assert.equal(creditsOf("ws-alpha").topUps.length, 1)
})

test("credits shown to people: 100 a month, 1.08 standard, 2.16 at 2K, 2 decimals", () => {
  assert.equal(catalog.MONTHLY_CREDITS * catalog.MICROS_PER_CREDIT, policy.MONTHLY_ALLOWANCE_MICROS)
  assert.equal(catalog.formatCredits(policy.MONTHLY_ALLOWANCE_MICROS), "100.00")
  assert.equal(catalog.formatCreditPrice(catalog.costMicros(catalog.findModel("seedream-5-pro-std"), "1:1")), "1.08")
  assert.equal(catalog.formatCreditPrice(catalog.costMicros(catalog.findModel("seedream-5-pro-hd"), "1:1")), "2.16")
  assert.equal(catalog.formatCredits(5_000_000 - 54_000), "98.92")
  assert.equal(catalog.formatCredits(5_000_000 - 3 * 108_000), "93.52")
  // Odd override prices: balance rounds down, price rounds up.
  assert.equal(catalog.formatCreditPrice(61_200), "1.23")
  assert.equal(catalog.formatCredits(61_200), "1.22")
  assert.equal(catalog.creditsToMicros(1.08), 54_000)
  assert.equal(catalog.creditsToMicros(100), 5_000_000)
})

// ============================================================ submit timeout & idempotent retry

test("submit timeout keeps the job, then a poll resends with the SAME key and it is charged once", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  hf.submitQueue = [{ ok: false, kind: "timeout", detail: "timeout 55000ms" }]
  const res = await post({ prompt: "olla en cocina", aspect: "1:1" })
  assert.equal(res.status, 202)
  assert.equal(res.body.submitPending, true)
  const [job] = assetsOf("ws-alpha")
  assert.equal(job.status, "processing")
  assert.equal(job.submitAttempts, 1)
  assert.equal(job.lastSubmitError, "timeout")
  assert.equal(job.providerPath, "bytedance/seedream/v5.0/pro/text-to-image")
  assert.equal(creditsOf("ws-alpha").reservations[job.id].micros, 54_000, "still reserved, not charged")
  assert.equal(creditsOf("ws-alpha").spentMicros, 0)

  // A poll 5 s later does not resend yet (15 s spacing).
  await assets.refreshJob("ws-alpha", job.id, new Date(Date.now() + 5_000))
  assert.equal(hf.submits.length, 1)

  // 20 s later: resent, identical body and Idempotency-Key, shorter timeout.
  const view = await assets.refreshJob("ws-alpha", job.id, new Date(Date.now() + 20_000))
  assert.equal(view.status, "processing")
  assert.equal(hf.submits.length, 2)
  assert.equal(hf.submits[1].key, job.id)
  assert.equal(hf.submits[0].key, job.id)
  assert.deepEqual(hf.submits[1].input, hf.submits[0].input)
  assert.equal(hf.submits[0].timeoutMs, undefined, "first call uses the adapter default (55 s)")
  assert.equal(hf.submits[1].timeoutMs, 45_000)
  assert.ok(store.get(`workspaces/ws-alpha/contentAssets/${job.id}`).providerStatusUrl)

  hf.status = { ok: true, data: { state: "completed", imageUrls: ["https://cdn/out.jpg"], error: null } }
  const done = await assets.refreshJob("ws-alpha", job.id, new Date(Date.now() + 40_000))
  assert.equal(done.status, "ready")
  assert.equal(creditsOf("ws-alpha").spentMicros, 54_000, "one image, one charge")
  assert.deepEqual(creditsOf("ws-alpha").reservations, {})
})

test("5xx and 429 on submit are retried too; a permanent error on resend refunds", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  hf.submitQueue = [{ ok: false, kind: "server", detail: "HTTP 503" }, { ok: false, kind: "bad_request", detail: "HTTP 422" }]
  const res = await post({ prompt: "olla en cocina", aspect: "1:1" })
  assert.equal(res.status, 202)
  const [job] = assetsOf("ws-alpha")
  const view = await assets.refreshJob("ws-alpha", job.id, new Date(Date.now() + 20_000))
  assert.equal(view.status, "failed")
  assert.equal(view.failureReason, "submit_failed")
  assert.deepEqual(creditsOf("ws-alpha").reservations, {})
  assert.equal(creditsOf("ws-alpha").spentMicros, 0)
})

test("after the 15-minute retry window the pending job is failed and refunded, without resending", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  hf.submitQueue = [{ ok: false, kind: "timeout", detail: "t" }]
  await post({ prompt: "olla en cocina", aspect: "1:1" })
  const [job] = assetsOf("ws-alpha")
  const view = await assets.refreshJob("ws-alpha", job.id, new Date(Date.now() + 16 * 60_000))
  assert.equal(view.status, "failed")
  assert.equal(hf.submits.length, 1)
  assert.deepEqual(creditsOf("ws-alpha").reservations, {})
})

test("the daily cron never resends (it would not fit), it only expires pending submits", async () => {
  reset()
  state.user = member("client_admin", "ws-alpha")
  hf.submitQueue = [{ ok: false, kind: "timeout", detail: "t" }]
  await post({ prompt: "olla en cocina", aspect: "1:1" })
  const [job] = assetsOf("ws-alpha")
  await cleanup.runDailyCleanup({ appUrl: "https://x" }, new Date(Date.now() + 30_000))
  assert.equal(hf.submits.length, 1)
  assert.equal(store.get(`workspaces/ws-alpha/contentAssets/${job.id}`).status, "processing")
  await cleanup.runDailyCleanup({ appUrl: "https://x" }, new Date(Date.now() + 20 * 60_000))
  assert.equal(store.get(`workspaces/ws-alpha/contentAssets/${job.id}`).status, "failed")
  assert.equal(hf.submits.length, 1)
})

// ============================================================ daily cleanup

test("cron: deletes expired images and used references, sends 7-day notice once", async () => {
  reset()
  const now = new Date()
  const iso = (ms) => new Date(now.getTime() + ms).toISOString()
  const day = 86_400_000
  store.set("contentAssetStats/ws-alpha", { workspaceId: "ws-alpha", favoritesCount: 0, productsCount: 0, permanentBytes: 0 })
  store.set("users/u1", { workspaceId: "ws-alpha", role: "client_admin", status: "active", email: "dist@example.com" })
  store.set("users/u2", { workspaceId: "ws-alpha", role: "sales_rep", status: "active", email: "rep@example.com" })
  const base = (kind) => assets.blankAsset({ workspaceId: "ws-alpha", kind, status: "ready", createdBy: "u" }, new Date(now.getTime() - 40 * day))
  store.set("workspaces/ws-alpha/contentAssets/old", { ...base("generated"), blobUrl: "https://b/old", expiresAt: iso(-1000) })
  store.set("workspaces/ws-alpha/contentAssets/soon", { ...base("generated"), blobUrl: "https://b/soon", expiresAt: iso(6 * day) })
  store.set("workspaces/ws-alpha/contentAssets/fav", { ...base("generated"), favorite: true, blobUrl: "https://b/fav", expiresAt: null })
  store.set("workspaces/ws-alpha/contentAssets/usedref", { ...base("reference"), blobUrl: "https://b/usedref", deleteAfter: iso(-1000) })
  store.set("workspaces/ws-alpha/contentAssets/freshref", { ...base("reference"), blobUrl: "https://b/freshref", deleteAfter: iso(day), expiresAt: iso(day) })

  const report = await cleanup.runDailyCleanup({ appUrl: "https://royalsalesia.com" }, now)
  assert.equal(report.expiredDeleted, 1)
  assert.equal(report.referencesDeleted, 1)
  assert.deepEqual(blob.deleted.sort(), ["https://b/old", "https://b/usedref"])
  assert.ok(store.has("workspaces/ws-alpha/contentAssets/fav"))
  assert.ok(store.has("workspaces/ws-alpha/contentAssets/freshref"))
  assert.equal(store.get("workspaces/ws-alpha/contentAssets/soon").noticeLevel, 7)
  assert.equal(mails.length, 1)
  assert.deepEqual(mails[0].to, ["dist@example.com"], "only Distribuidores/Asistentes")
  assert.match(mails[0].text, /1 imagen vence en 7 días/)

  await cleanup.runDailyCleanup({ appUrl: "https://royalsalesia.com" }, now)
  assert.equal(mails.length, 1, "the 7-day notice is not repeated")
})

test("cron: a suspended workspace is marked, then wiped 30 days later", async () => {
  reset()
  store.set("workspaces/ws-beta", { name: "Beta", status: "suspended" })
  store.set("contentAssetStats/ws-beta", { workspaceId: "ws-beta", favoritesCount: 1, productsCount: 1, permanentBytes: 10 })
  putReference("ws-beta", "p1", "product")
  const t0 = new Date("2026-12-12T09:17:00Z")
  let report = await cleanup.runDailyCleanup({ appUrl: "https://x" }, t0)
  assert.equal(report.markedCancelled, 1)
  assert.ok(store.has("workspaces/ws-beta/contentAssets/p1"))

  report = await cleanup.runDailyCleanup({ appUrl: "https://x" }, new Date(t0.getTime() + 29 * 86_400_000))
  assert.equal(report.purgedWorkspaces, 0)
  report = await cleanup.runDailyCleanup({ appUrl: "https://x" }, new Date(t0.getTime() + 30 * 86_400_000))
  assert.equal(report.purgedWorkspaces, 1)
  assert.equal(store.has("workspaces/ws-beta/contentAssets/p1"), false)
  assert.equal(store.has("contentAssetStats/ws-beta"), false)
  assert.ok(blob.deleted.some((u) => u.includes("content-lab/ws-beta/references/p1.jpg")))
})

test("cron: a reactivated workspace loses its cancellation mark", async () => {
  reset()
  store.set("contentAssetStats/ws-alpha", { workspaceId: "ws-alpha", cancelledSince: "2026-12-01T00:00:00Z" })
  await cleanup.runDailyCleanup({ appUrl: "https://x" }, new Date())
  assert.equal(store.get("contentAssetStats/ws-alpha").cancelledSince, null)
})
