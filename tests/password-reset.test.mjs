import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { createRequire } from "node:module"

/**
 * Password recovery. The decisions are pure (lib/auth/password-reset.ts);
 * the wiring in the login form and the auth context is pinned by source.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
const { resetOutcomeFor, isContinueUrlError, cooldownSecondsLeft, RESET_COOLDOWN_SECONDS } = require(
  join(root, ".test-build/lib/auth/password-reset.js"),
)
const read = (p) => readFileSync(join(root, p), "utf8")

test("no enumeration: an unknown or disabled account answers exactly like a sent link", () => {
  assert.equal(resetOutcomeFor(null), "sent")
  assert.equal(resetOutcomeFor("auth/user-not-found"), "sent")
  assert.equal(resetOutcomeFor("auth/user-disabled"), "sent")
})

test("real problems are reported, each with its own message", () => {
  assert.equal(resetOutcomeFor("auth/invalid-email"), "invalid_email")
  assert.equal(resetOutcomeFor("auth/missing-email"), "invalid_email")
  assert.equal(resetOutcomeFor("auth/too-many-requests"), "rate_limited")
  assert.equal(resetOutcomeFor("auth/network-request-failed"), "network")
  assert.equal(resetOutcomeFor("auth/internal-error"), "error")
})

test("a rejected continue URL is retried without it, not shown as an error", () => {
  assert.equal(isContinueUrlError("auth/unauthorized-continue-uri"), true)
  assert.equal(isContinueUrlError("auth/invalid-continue-uri"), true)
  assert.equal(isContinueUrlError("auth/too-many-requests"), false)
  const ctx = read("lib/firebase/auth-context.tsx")
  assert.match(ctx, /sendPasswordResetEmail\(auth, email, \{ url: `\$\{window\.location\.origin\}\/login` \}\)/)
  assert.match(ctx, /if \(isContinueUrlError\(code\)\) \{[\s\S]{0,120}await sendPasswordResetEmail\(auth, email\)/)
})

test("cooldown: 60 s between links, counted down to zero", () => {
  assert.equal(RESET_COOLDOWN_SECONDS, 60)
  assert.equal(cooldownSecondsLeft(null, 1_000), 0)
  assert.equal(cooldownSecondsLeft(0, 0), 60)
  assert.equal(cooldownSecondsLeft(0, 59_500), 1)
  assert.equal(cooldownSecondsLeft(0, 60_000), 0)
  assert.equal(cooldownSecondsLeft(0, 3_600_000), 0)
})

test("login form: the link exists, the message is the neutral one, and the button waits", () => {
  const form = read("components/auth/auth-form.tsx")
  assert.match(form, /\{t\.auth\.forgotPassword\}/)
  assert.match(form, /if \(outcome === "sent"\) \{\s*setNotice\(t\.auth\.resetSent\)/)
  assert.match(form, /disabled=\{submitting \|\| resetCooldown > 0 \|\| !email\.trim\(\)\}/)
  const i18n = read("lib/i18n.ts")
  assert.match(i18n, /resetSent:\s*'Si ese correo tiene una cuenta, te enviamos un enlace/)
})
