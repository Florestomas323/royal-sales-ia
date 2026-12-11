/**
 * Login attempt limit — pure decisions, no Firebase import, so they can be
 * tested without a browser or a database.
 *
 * Rule: 5 failed email/password sign-ins with the SAME email lock that email
 * for 15 minutes. A correct sign-in resets the count to 0. The lock is per
 * email (not per device or IP), so QA aliases never lock each other out.
 *
 * Only email + password counts. "Continuar con Google", invitation
 * activation and password recovery are never counted nor blocked.
 *
 * Completing a password reset (the link needs access to the inbox) wipes the
 * count and lifts the lock at once: a password changed after the last counted
 * failure clears the record (see `clearedByPasswordChange`).
 */

export const MAX_FAILED_ATTEMPTS = 5
export const LOCK_DURATION_MS = 15 * 60 * 1000
/**
 * Failures older than this (with no lock in between) are forgotten, so four
 * typos in January do not lock somebody on a single typo in March.
 */
export const FAILURE_MEMORY_MS = 24 * 60 * 60 * 1000

/** What is stored per email (Firestore `loginAttempts/{sha256(email)}`). */
export interface AttemptRecord {
  failures: number
  /** Epoch ms until which the email is locked, or null. */
  lockedUntil: number | null
  /** Epoch ms of the last counted failure, or null. */
  lastFailureAt: number | null
}

export type AttemptStatus =
  | { locked: true; retryAfterMs: number }
  | { locked: false; remaining: number }

/** Failures that still count at `now` (an expired lock or stale failures count as 0). */
function activeFailures(record: AttemptRecord | null, now: number): number {
  if (!record) return 0
  if (record.lockedUntil !== null && record.lockedUntil <= now) return 0
  if (record.lastFailureAt === null || now - record.lastFailureAt > FAILURE_MEMORY_MS) return 0
  return Math.max(0, Math.min(MAX_FAILED_ATTEMPTS, Math.floor(record.failures)))
}

export function isLocked(record: AttemptRecord | null, now: number): boolean {
  return !!record && record.lockedUntil !== null && record.lockedUntil > now
}

export function statusOf(record: AttemptRecord | null, now: number): AttemptStatus {
  if (record && isLocked(record, now)) {
    return { locked: true, retryAfterMs: (record.lockedUntil as number) - now }
  }
  return { locked: false, remaining: MAX_FAILED_ATTEMPTS - activeFailures(record, now) }
}

/**
 * Whether the record still matters (failures in memory or an active lock),
 * i.e. whether it is worth asking Firebase if the password changed since.
 */
export function hasActiveCount(record: AttemptRecord | null, now: number): boolean {
  return isLocked(record, now) || activeFailures(record, now) > 0
}

/**
 * A password changed AFTER the last counted failure — by completing the reset
 * link (which proves access to the inbox) or by changing it while signed in —
 * resets the count to 0 and lifts any lock immediately.
 */
export function clearedByPasswordChange(record: AttemptRecord | null, passwordUpdatedAt: number | null): boolean {
  return (
    !!record &&
    record.lastFailureAt !== null &&
    passwordUpdatedAt !== null &&
    passwordUpdatedAt > record.lastFailureAt
  )
}

/**
 * Counts one failed email/password attempt. While locked nothing changes:
 * more failures never extend the lock.
 */
export function afterFailure(
  record: AttemptRecord | null,
  now: number,
): { record: AttemptRecord; status: AttemptStatus } {
  if (record && isLocked(record, now)) {
    return { record, status: statusOf(record, now) }
  }
  const failures = activeFailures(record, now) + 1
  const lockedUntil = failures >= MAX_FAILED_ATTEMPTS ? now + LOCK_DURATION_MS : null
  const next: AttemptRecord = { failures, lockedUntil, lastFailureAt: now }
  return { record: next, status: statusOf(next, now) }
}

/**
 * Firebase errors that mean "wrong email or password". Network problems,
 * malformed emails, Firebase's own throttle and a correct password that still
 * needs the second factor are NOT failed attempts.
 */
export function countsAsFailedAttempt(code: string | null | undefined): boolean {
  return (
    code === "auth/invalid-credential" ||
    code === "auth/wrong-password" ||
    code === "auth/user-not-found" ||
    code === "auth/invalid-login-credentials"
  )
}

/** Whole minutes to show for a lock (never 0 while still locked). */
export function lockMinutesLeft(retryAfterMs: number): number {
  return Math.max(1, Math.ceil(retryAfterMs / 60_000))
}

export function normalizeLoginEmail(value: unknown): string | null {
  if (typeof value !== "string") return null
  const email = value.trim().toLowerCase()
  if (email.length < 5 || email.length > 254 || !email.includes("@")) return null
  return email
}
