import { test } from "node:test"
import assert from "node:assert/strict"
import nextConfig, { securityHeaders, contentSecurityPolicy } from "../next.config.mjs"

/**
 * P1 — security headers. These assertions pin the values that keep Google
 * sign-in (popup), Firebase and Meta previews working while the CSP is still
 * report-only.
 */
const byKey = Object.fromEntries(securityHeaders.map((h) => [h.key, h.value]))

test("headers apply to every route", async () => {
  const rules = await nextConfig.headers()
  assert.equal(rules.length, 1)
  assert.equal(rules[0].source, "/:path*")
  assert.deepEqual(rules[0].headers, securityHeaders)
})

test("baseline headers are enforced", () => {
  assert.match(byKey["Strict-Transport-Security"], /^max-age=\d{8,}; includeSubDomains$/)
  assert.doesNotMatch(byKey["Strict-Transport-Security"], /preload/, "preload is hard to undo; opt in later")
  assert.equal(byKey["X-Content-Type-Options"], "nosniff")
  assert.equal(byKey["X-Frame-Options"], "DENY")
  assert.equal(byKey["Referrer-Policy"], "strict-origin-when-cross-origin")
  assert.match(byKey["Permissions-Policy"], /camera=\(\)/)
  assert.equal(nextConfig.poweredByHeader, false)
})

test("COOP keeps the Firebase Google popup working", () => {
  // `same-origin` would cut window.opener and break signInWithPopup.
  assert.equal(byKey["Cross-Origin-Opener-Policy"], "same-origin-allow-popups")
})

test("the CSP is report-only until a clean pass, never enforced by accident", () => {
  assert.ok(byKey["Content-Security-Policy-Report-Only"])
  assert.equal(byKey["Content-Security-Policy"], undefined)
})

test("the CSP allows what Google OAuth, Firebase and Meta previews need", () => {
  const csp = contentSecurityPolicy
  assert.match(csp, /script-src [^;]*https:\/\/apis\.google\.com/)
  assert.match(csp, /frame-src [^;]*https:\/\/[a-z0-9.-]+\.firebaseapp\.com|frame-src [^;]*https:\/\/[a-z0-9.-]+/)
  assert.match(csp, /frame-src [^;]*https:\/\/accounts\.google\.com/)
  assert.match(csp, /connect-src [^;]*https:\/\/\*\.googleapis\.com/)
  assert.match(csp, /img-src [^;]*https:/)
  assert.match(csp, /media-src [^;]*https:/)
  assert.match(csp, /frame-ancestors 'none'/)
  assert.match(csp, /object-src 'none'/)
  // No secrets or wildcards that would allow any script host.
  assert.doesNotMatch(csp, /script-src [^;]*\shttps:(\s|;|$)/)
  assert.doesNotMatch(csp, /\*\s*;/)
})
