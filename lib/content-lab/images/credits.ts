import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore"
import { getAdminDb } from "@/lib/firebase/admin"
import {
  MONTHLY_ALLOWANCE_MICROS, TOP_UP_MAX_MICROS, availableMicros, monthKey, nextRenewal, reservedMicros,
  type CreditLedger,
} from "./policy"
import type { CreditBalanceView } from "./types"

/**
 * Image credits — SERVER ONLY, one document per workspace per UTC month:
 *
 *   contentImageCredits/w_{workspaceId}__{YYYY-MM}
 *
 * A new month starts a new document with the full $5 allowance, so unused
 * credit never rolls over and nothing has to "reset" anything. Top-ups by a
 * super_admin are added to the CURRENT month only.
 *
 * Spending follows RESERVE → CHARGE / RELEASE inside Firestore transactions:
 * a job reserves its price when it is submitted (in the same transaction that
 * checks the balance, so two concurrent jobs can never both spend the last
 * cents), the reservation becomes spend when the image is stored, and is
 * released when the provider fails — Higgsfield does not charge failed or
 * nsfw requests either. Settling is idempotent per asset id.
 *
 * Written exclusively with the Admin SDK; firestore.rules' final catch-all
 * denies every browser access. No rule was added.
 */

export const CREDITS_COLLECTION = "contentImageCredits"

export interface CreditDoc extends CreditLedger {
  workspaceId: string
  month: string
  allowanceMicros: number
  topUpMicros: number
  spentMicros: number
  reservations: Record<string, { micros: number; at: string }>
  topUps?: { at: string; by: string; micros: number }[]
  updatedAt: string
}

export function creditDocId(workspaceId: string, month: string): string {
  return `w_${workspaceId}__${month}`
}

export function creditRef(db: Firestore, workspaceId: string, month: string): DocumentReference {
  return db.collection(CREDITS_COLLECTION).doc(creditDocId(workspaceId, month))
}

export function freshCreditDoc(workspaceId: string, month: string, now: Date): CreditDoc {
  return {
    workspaceId,
    month,
    allowanceMicros: MONTHLY_ALLOWANCE_MICROS,
    topUpMicros: 0,
    spentMicros: 0,
    reservations: {},
    topUps: [],
    updatedAt: now.toISOString(),
  }
}

export function readCreditDoc(data: unknown, workspaceId: string, month: string, now: Date): CreditDoc {
  const base = freshCreditDoc(workspaceId, month, now)
  if (!data || typeof data !== "object") return base
  const d = data as Partial<CreditDoc>
  return {
    ...base,
    ...d,
    workspaceId,
    month,
    allowanceMicros: Number.isFinite(d.allowanceMicros) ? (d.allowanceMicros as number) : base.allowanceMicros,
    topUpMicros: Number.isFinite(d.topUpMicros) ? (d.topUpMicros as number) : 0,
    spentMicros: Number.isFinite(d.spentMicros) ? (d.spentMicros as number) : 0,
    reservations: { ...(d.reservations ?? {}) },
    topUps: Array.isArray(d.topUps) ? d.topUps.slice(-20) : [],
  }
}

export function toBalanceView(doc: CreditDoc, now: Date): CreditBalanceView {
  return {
    month: doc.month,
    allowanceMicros: doc.allowanceMicros,
    topUpMicros: doc.topUpMicros,
    spentMicros: doc.spentMicros,
    reservedMicros: reservedMicros(doc),
    availableMicros: Math.max(0, availableMicros(doc)),
    renewsAt: nextRenewal(now),
  }
}

/** Writes a reservation. Caller already read `doc` in the same transaction and checked `canReserve`. */
export function txReserve(tx: Transaction, ref: DocumentReference, doc: CreditDoc, assetId: string, micros: number, now: Date): void {
  tx.set(ref, {
    ...doc,
    reservations: { ...doc.reservations, [assetId]: { micros, at: now.toISOString() } },
    updatedAt: now.toISOString(),
  })
}

/**
 * Settles a reservation. `charge` true moves the price to spent; false gives
 * it back. Idempotency is the CALLER's job (it only settles an asset whose
 * chargeStatus is still "reserved", read in the same transaction).
 */
export function txSettle(
  tx: Transaction,
  ref: DocumentReference,
  doc: CreditDoc,
  assetId: string,
  micros: number,
  charge: boolean,
  now: Date,
): void {
  const reservations = { ...doc.reservations }
  delete reservations[assetId]
  tx.set(ref, {
    ...doc,
    reservations,
    // Charged even if the reservation vanished: the provider did bill us.
    spentMicros: doc.spentMicros + (charge ? micros : 0),
    updatedAt: now.toISOString(),
  })
}

export async function getCreditBalance(workspaceId: string, now = new Date()): Promise<CreditBalanceView> {
  const month = monthKey(now)
  const snap = await creditRef(getAdminDb(), workspaceId, month).get()
  return toBalanceView(readCreditDoc(snap.exists ? snap.data() : undefined, workspaceId, month, now), now)
}

/** super_admin only (checked by the route). Adds to the CURRENT month; it does not roll over either. */
export async function topUpCredits(
  workspaceId: string,
  micros: number,
  byUserId: string,
  now = new Date(),
): Promise<CreditBalanceView> {
  if (!Number.isInteger(micros) || micros <= 0 || micros > TOP_UP_MAX_MICROS) {
    throw new Error("invalid_amount")
  }
  const db = getAdminDb()
  const month = monthKey(now)
  const ref = creditRef(db, workspaceId, month)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const doc = readCreditDoc(snap.exists ? snap.data() : undefined, workspaceId, month, now)
    const next: CreditDoc = {
      ...doc,
      topUpMicros: doc.topUpMicros + micros,
      topUps: [...(doc.topUps ?? []), { at: now.toISOString(), by: byUserId, micros }].slice(-20),
      updatedAt: now.toISOString(),
    }
    tx.set(ref, next)
    return toBalanceView(next, now)
  })
}
