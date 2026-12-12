import { createHash } from "node:crypto"
import { Timestamp, type DocumentData, type Firestore } from "firebase-admin/firestore"
import { getAdminDb } from "@/lib/firebase/admin"
import { lookupPasswordUpdatedAt } from "@/lib/auth/password-changed-server"
import {
  FAILURE_MEMORY_MS,
  afterFailure,
  clearedByPasswordChange,
  hasActiveCount,
  isLocked,
  statusOf,
  type AttemptRecord,
  type AttemptStatus,
} from "./login-attempts"

/**
 * SERVER ONLY. Failed-login counter per email, in Firestore
 * `loginAttempts/{sha256(email)}`, written only with the Admin SDK.
 *
 * The document id is a hash so the collection never stores emails in clear.
 * Security Rules keep the collection closed to browsers (the final
 * `match /{document=**}` denies everything not listed).
 *
 * Password reset: whenever a record still counts, Firebase is asked when the
 * password last changed. If it changed after the last counted failure (the
 * person completed the reset link), the record is deleted: count back to 0
 * and no lock. If Google cannot answer, the lock stays as it was.
 *
 * `expireAt` lets the owner add a Firestore TTL policy on this collection
 * (field `expireAt`) so old records clean themselves up. Optional.
 */

export const LOGIN_ATTEMPTS_COLLECTION = "loginAttempts"

/** When the email's password last changed (epoch ms) or null. Injected in tests. */
export type PasswordChangeLookup = (email: string) => Promise<number | null>

export function attemptDocId(email: string): string {
  return createHash("sha256").update(email).digest("hex")
}

function readRecord(data: DocumentData | undefined): AttemptRecord | null {
  if (!data) return null
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null)
  return {
    failures: num(data.failures) ?? 0,
    lockedUntil: num(data.lockedUntil),
    lastFailureAt: num(data.lastFailureAt),
  }
}

function ref(db: Firestore, email: string) {
  return db.collection(LOGIN_ATTEMPTS_COLLECTION).doc(attemptDocId(email))
}

/**
 * Asked OUTSIDE the transaction (a network call must not run inside a
 * transaction that Firestore may retry), and only when the record matters.
 */
async function passwordChangedAt(
  db: Firestore,
  email: string,
  lookup: PasswordChangeLookup,
): Promise<number | null> {
  const snap = await ref(db, email).get()
  if (!hasActiveCount(readRecord(snap.data()), Date.now())) return null
  try {
    return await lookup(email)
  } catch {
    // Never log the email. The lock simply stays until it expires.
    console.warn("[auth/login-attempts] password change lookup failed")
    return null
  }
}

export async function getLoginStatus(
  email: string,
  db: Firestore = getAdminDb(),
  lookup: PasswordChangeLookup = lookupPasswordUpdatedAt,
): Promise<AttemptStatus> {
  const changedAt = await passwordChangedAt(db, email, lookup)
  const docRef = ref(db, email)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef)
    const now = Date.now()
    const current = readRecord(snap.data())
    if (clearedByPasswordChange(current, changedAt)) {
      tx.delete(docRef)
      return statusOf(null, now)
    }
    return statusOf(current, now)
  })
}

/** Counts one failure atomically (two tabs failing at once both count). */
export async function recordLoginFailure(
  email: string,
  db: Firestore = getAdminDb(),
  lookup: PasswordChangeLookup = lookupPasswordUpdatedAt,
): Promise<AttemptStatus> {
  const changedAt = await passwordChangedAt(db, email, lookup)
  const docRef = ref(db, email)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef)
    const now = Date.now()
    const stored = readRecord(snap.data())
    // After a completed reset, counting starts again from 0.
    const current = clearedByPasswordChange(stored, changedAt) ? null : stored
    const { record, status } = afterFailure(current, now)
    if (record !== current) {
      const keepUntil = Math.max(record.lockedUntil ?? 0, now + FAILURE_MEMORY_MS)
      tx.set(docRef, {
        failures: record.failures,
        lockedUntil: record.lockedUntil,
        lastFailureAt: record.lastFailureAt,
        updatedAt: Timestamp.fromMillis(now),
        expireAt: Timestamp.fromMillis(keepUntil),
      })
    }
    return status
  })
}

/**
 * A correct sign-in. Resets the count to 0, EXCEPT while the email is locked
 * (and its password was not reset since): then the lock stands and the caller
 * must sign the session out.
 */
export async function recordLoginSuccess(
  email: string,
  db: Firestore = getAdminDb(),
  lookup: PasswordChangeLookup = lookupPasswordUpdatedAt,
): Promise<AttemptStatus> {
  const changedAt = await passwordChangedAt(db, email, lookup)
  const docRef = ref(db, email)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef)
    const now = Date.now()
    const stored = readRecord(snap.data())
    const current = clearedByPasswordChange(stored, changedAt) ? null : stored
    if (current && isLocked(current, now)) return statusOf(current, now)
    if (snap.exists) tx.delete(docRef)
    return statusOf(null, now)
  })
}
