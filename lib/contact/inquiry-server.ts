import { createHash } from "node:crypto"
import { FieldValue, type Firestore } from "firebase-admin/firestore"
import { getAdminDb } from "@/lib/firebase/admin"
import {
  CONTACT_INQUIRIES_COLLECTION,
  shouldNotify,
  type ExistingInquiry,
  type InquiryPayload,
} from "./inquiry"

/**
 * SERVER ONLY. Persists «Quiero información» requests in
 * `contactInquiries/{sha256(email|phone)}` with the Admin SDK.
 *
 * Firestore Rules need no change: the final `match /{document=**}` already
 * denies every browser read and write on a collection that is not listed.
 * Only document reads by id are used, so no index is needed either.
 *
 * The create-or-update and the "do we email?" decision happen in ONE
 * transaction, so two quick submissions cannot both announce themselves.
 */

/**
 * One document per person (email + phone). Re-sending updates it instead of
 * piling up copies, and the id never stores the email in clear.
 */
export function inquiryDocId(p: Pick<InquiryPayload, "email" | "phoneDigits">): string {
  return createHash("sha256").update(`${p.email}|${p.phoneDigits}`).digest("hex").slice(0, 40)
}

/** IP kept only as a short hash: enough to spot a flood, useless otherwise. */
export function hashIp(ip: string): string {
  return createHash("sha256").update(`contact:${ip}`).digest("hex").slice(0, 16)
}

export interface SaveContext {
  now: string
  ipHash: string
  userAgent: string
  source: string
}

export interface SaveResult {
  id: string
  isNew: boolean
  notify: boolean
  submissions: number
}

export async function saveInquiry(
  payload: InquiryPayload,
  ctx: SaveContext,
  db: Firestore = getAdminDb(),
): Promise<SaveResult> {
  const id = inquiryDocId(payload)
  const ref = db.collection(CONTACT_INQUIRIES_COLLECTION).doc(id)
  const nowMs = Date.parse(ctx.now)

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const existing = snap.exists ? (snap.data() as ExistingInquiry) : null
    const notify = shouldNotify(existing, nowMs)
    const submissions = (existing?.submissions ?? 0) + 1

    const latest = {
      name: payload.name,
      phone: payload.phone,
      phoneDigits: payload.phoneDigits,
      email: payload.email,
      message: payload.message,
      lastSubmittedAt: ctx.now,
      submissions,
      ipHash: ctx.ipHash,
      userAgent: ctx.userAgent,
      // Claimed inside the transaction; released by markEmailResult on failure.
      ...(notify ? { lastNotifiedAt: ctx.now, emailStatus: "pending" } : {}),
    }

    if (!existing) {
      tx.set(ref, {
        ...latest,
        status: "new",
        source: ctx.source,
        createdAt: ctx.now,
      })
    } else {
      tx.set(ref, latest, { merge: true })
    }
    return { id, isNew: !existing, notify, submissions }
  })
}

export type EmailOutcome = "sent" | "not_configured" | "no_recipients" | "provider_error"

/**
 * Records how the email went. A failed send clears the claim so the next
 * submission of the same person retries instead of waiting out the window.
 */
export async function markEmailResult(
  id: string,
  outcome: EmailOutcome,
  db: Firestore = getAdminDb(),
): Promise<void> {
  const ref = db.collection(CONTACT_INQUIRIES_COLLECTION).doc(id)
  await ref.set(
    outcome === "sent"
      ? { emailStatus: "sent" }
      : { emailStatus: outcome, lastNotifiedAt: FieldValue.delete() },
    { merge: true },
  )
}
