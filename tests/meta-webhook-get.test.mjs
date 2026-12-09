import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import Module from "node:module"
import { createRequire } from "node:module"

/**
 * P2 — the temporary diagnostic log of the webhook GET is gone. Verification
 * still works, and a rejected attempt logs nothing about the token (no
 * received/expected length, no value, no query keys).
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
const { GET } = require(join(build, "app/api/meta/webhook/route.js"))

const TOKEN = "qa-verify-token-not-a-real-secret"

async function captureLogs(fn) {
  const lines = []
  const orig = { info: console.info, warn: console.warn, error: console.error, log: console.log }
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.join(" "))
  try { return { result: await fn(), lines } } finally { Object.assign(console, orig) }
}

const url = (q) => `https://app.example.test/api/meta/webhook?${new URLSearchParams(q)}`

test("a valid subscription still returns the challenge", async () => {
  process.env.META_WEBHOOK_VERIFY_TOKEN = TOKEN
  const { result, lines } = await captureLogs(() =>
    GET(new Request(url({ "hub.mode": "subscribe", "hub.verify_token": TOKEN, "hub.challenge": "12345" }))))
  assert.equal(result.status, 200)
  assert.equal(await result.text(), "12345")
  assert.equal(lines.length, 0, "success is silent")
})

test("a wrong token is refused and logs nothing about the token", async () => {
  process.env.META_WEBHOOK_VERIFY_TOKEN = TOKEN
  const { result, lines } = await captureLogs(() =>
    GET(new Request(url({ "hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "1" }))))
  assert.equal(result.status, 403)
  assert.deepEqual(lines, ["[meta/webhook][GET] verification rejected"])
  for (const l of lines) {
    assert.doesNotMatch(l, /Len=|expected|received|wrong|qa-verify|params=/)
  }
})

test("the TEMPORARY diagnostic block is gone from the source", () => {
  const src = readFileSync(join(root, "app/api/meta/webhook/route.ts"), "utf8")
  assert.doesNotMatch(src, /TEMPORARY diagnostic logging/)
  assert.doesNotMatch(src, /expectedLen|receivedLen/)
})
