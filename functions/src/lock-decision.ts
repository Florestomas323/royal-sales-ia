import { createHash } from "node:crypto"
import {
  clearedByPasswordChange,
  isLocked,
  lockMinutesLeft,
  normalizeLoginEmail,
  type AttemptRecord,
} from "../../lib/auth/login-attempts"

/**
 * Pure decision of the `beforeUserSignedIn` blocking function (Fase 2
 * seguridad, Frente 3). No firebase-functions / firebase-admin import, so it
 * is compiled and tested by the root suite (tsconfig.test.json) and shares the
 * SAME rules as the web counter (`lib/auth/login-attempts.ts`).
 *
 * What it closes: a sign-in that skips the web form (Identity Toolkit REST
 * with the public apiKey) is now rejected while the email is locked, even
 * with the correct password.
 *
 * What it does NOT do: count failures. Identity Platform only calls
 * `beforeUserSignedIn` once the credentials are valid, so a wrong password
 * never reaches this code. Failures keep being counted by the web app
 * (`POST /api/auth/login-attempts`). The function never writes.
 *
 * Password reset lifts the lock: the server uses `passwordUpdatedAt`
 * (Identity Toolkit lookup); the blocking event does not carry it, but a
 * password change revokes sessions and moves `tokensValidAfterTime`, which
 * the event does carry. That value has 1-second resolution, so a reset in the
 * same second as the last failure would not count (the lock still expires
 * after 15 minutes). An admin revoking sessions also lifts it here; that is a
 * privileged action and only makes this function more lenient than the web.
 *
 * Scope: only email + password (`providerId === "password"`). Google, custom
 * tokens and every other provider are never blocked, same as the web.
 *
 * Fail-open: if Firestore cannot be read (error or slower than the budget),
 * the sign-in goes through and the caller logs it. Identity Platform gives a
 * blocking function ~7 s; a Firestore outage must not lock everybody out.
 */

export const LOGIN_ATTEMPTS_COLLECTION = "loginAttempts"

/** Max time spent reading Firestore before failing open (Identity Platform aborts at ~7 s). */
export const READ_BUDGET_MS = 3000

/** Same id as `attemptDocId` in lib/auth/login-attempts-server.ts: sha256 of the normalized email. */
export function attemptDocId(email: string): string {
  return createHash("sha256").update(email).digest("hex")
}

/** Same reading as the server (`readRecord` in login-attempts-server.ts). */
export function parseAttemptRecord(data: unknown): AttemptRecord | null {
  if (!data || typeof data !== "object") return null
  const d = data as Record<string, unknown>
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null)
  return {
    failures: num(d.failures) ?? 0,
    lockedUntil: num(d.lockedUntil),
    lastFailureAt: num(d.lastFailureAt),
  }
}

/** `tokensValidAfterTime` arrives as a UTC string ("Fri, 11 Dec 2026 10:00:00 GMT"). Epoch ms or null. */
export function parseValidAfter(value: unknown): number | null {
  if (typeof value !== "string" || value.length === 0) return null
  const at = Date.parse(value)
  return Number.isFinite(at) && at > 0 ? at : null
}

export interface SignInInput {
  email?: string | null
  /** `event.additionalUserInfo.providerId` ("password", "google.com", …). */
  providerId?: string | null
  /** `event.data.tokensValidAfterTime`. */
  tokensValidAfterTime?: string | null
}

export type SignInDecision =
  | {
      action: "allow"
      reason: "not_password" | "no_email" | "no_record" | "not_locked" | "password_changed" | "read_failed"
    }
  | { action: "block"; minutesLeft: number }

/** Reads `loginAttempts/{docId}`; resolves to the document data or undefined when absent. */
export type AttemptReader = (docId: string) => Promise<unknown>

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`read timeout ${ms}ms`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

export async function decideSignIn(
  input: SignInInput,
  read: AttemptReader,
  now: number = Date.now(),
  budgetMs: number = READ_BUDGET_MS,
): Promise<SignInDecision> {
  if (input.providerId !== "password") return { action: "allow", reason: "not_password" }
  const email = normalizeLoginEmail(input.email)
  if (!email) return { action: "allow", reason: "no_email" }

  let record: AttemptRecord | null
  try {
    record = parseAttemptRecord(await withTimeout(read(attemptDocId(email)), budgetMs))
  } catch {
    return { action: "allow", reason: "read_failed" }
  }

  if (!record) return { action: "allow", reason: "no_record" }
  if (!isLocked(record, now)) return { action: "allow", reason: "not_locked" }
  if (clearedByPasswordChange(record, parseValidAfter(input.tokensValidAfterTime))) {
    return { action: "allow", reason: "password_changed" }
  }
  return { action: "block", minutesLeft: lockMinutesLeft((record.lockedUntil as number) - now) }
}

/** Shown by Firebase Auth to whoever tried to sign in. Same wording as the web form. */
export function blockedMessage(minutes: number): string {
  const unit = minutes === 1 ? "minuto" : "minutos"
  return `Cuenta bloqueada por demasiados intentos. Inténtalo de nuevo en ${minutes} ${unit}. Si restableces tu contraseña, el bloqueo se quita enseguida.`
}
