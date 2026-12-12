/**
 * Retention, limits and credits policy V1.0 — pure functions, no I/O.
 *
 * Approved by Tomás (2026-12-12):
 *  - Generated images live 30 days (Vercel Blob native TTL) and show
 *    «Expira en X días». Notices at 7, 3 and 1 days.
 *  - A temporary reference is deleted 24 h after the generation that used it.
 *  - Favorites and «Mis productos» never expire. Limits per workspace:
 *    50 favorites + 50 products and 500 MB between them. Reference ≤ 10 MB.
 *  - Manual delete is immediate: there is no trash.
 *  - A cancelled workspace is wiped 30 days after it was first seen cancelled.
 *  - 100 image credits ($5) per workspace per month, renewed monthly WITHOUT
 *    rollover. Only images. A super_admin may top up the current month.
 */

export const GENERATED_TTL_DAYS = 30
export const REFERENCE_UPLOAD_TTL_DAYS = 2
export const REFERENCE_KEEP_AFTER_USE_MS = 24 * 60 * 60 * 1000
export const NOTICE_DAYS = [7, 3, 1] as const

export const FAVORITES_MAX = 50
export const PRODUCTS_MAX = 50
export const PERMANENT_MAX_BYTES = 500 * 1024 * 1024
export const REFERENCE_MAX_BYTES = 10 * 1024 * 1024
export const REFERENCE_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp"] as const
/** Generated files larger than this are refused (defence against a bad URL). */
export const GENERATED_MAX_BYTES = 40 * 1024 * 1024

export const CANCELLED_PURGE_DAYS = 30

/** 100 credits = $5 of provider spend (see catalog.ts). */
export const MONTHLY_ALLOWANCE_MICROS = 5_000_000
/** One top-up can add at most 2,000 credits ($100); a typo must not grant 200,000. */
export const TOP_UP_MAX_MICROS = 100_000_000
/** Jobs a workspace may have in flight at once. */
export const MAX_CONCURRENT_JOBS = 3
/** A job still not finished after this long is failed and refunded. */
export const JOB_TIMEOUT_MS = 2 * 60 * 60 * 1000
/** Minimum time between two provider status checks for the same job. */
export const STATUS_CHECK_INTERVAL_MS = 4_000
export const FINALIZE_LEASE_MS = 90_000
/**
 * A submit that timed out is resent (same Idempotency-Key) from the browser's
 * polls for up to this long and this many attempts; after that the job fails
 * and its credits are released. Between two resends at least
 * SUBMIT_RETRY_INTERVAL_MS pass, and a resend holds SUBMIT_LEASE_MS so two
 * polls never resend at once.
 */
export const SUBMIT_RETRY_WINDOW_MS = 15 * 60_000
export const MAX_SUBMIT_ATTEMPTS = 6
export const SUBMIT_RETRY_INTERVAL_MS = 15_000
export const SUBMIT_LEASE_MS = 60_000

/** May a job whose submit never got a request id be resent now? */
export function submitRetryDecision(
  job: { createdAt: string; submitAttempts?: number | null; hasSavedInput: boolean },
  now = new Date(),
): "retry" | "give_up" {
  if (!job.hasSavedInput) return "give_up"
  if ((job.submitAttempts ?? 0) >= MAX_SUBMIT_ATTEMPTS) return "give_up"
  if (now.getTime() - Date.parse(job.createdAt) > SUBMIT_RETRY_WINDOW_MS) return "give_up"
  return "retry"
}

const DAY_MS = 24 * 60 * 60 * 1000

/** UTC month bucket, e.g. "2026-12". Credits renew when it changes. */
export function monthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7)
}

/** First instant of the next UTC month. */
export function nextRenewal(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString()
}

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * DAY_MS).toISOString()
}

/**
 * Whole days left before `expiresAt`, rounded UP: 25 hours left reads
 * «Expira en 2 días», and anything under one day reads «1 día». Past dates
 * return 0. No expiry returns null.
 */
export function daysLeft(expiresAt: string | null, now = new Date()): number | null {
  if (!expiresAt) return null
  const at = Date.parse(expiresAt)
  if (!Number.isFinite(at)) return null
  const ms = at - now.getTime()
  if (ms <= 0) return 0
  return Math.ceil(ms / DAY_MS)
}

/**
 * Which notice is due now, or null. A notice fires once per threshold: an
 * asset with `noticeLevel` 7 still gets the 3-day and 1-day notices, never a
 * second 7-day one. Expired assets get none (they are about to be deleted).
 */
export function dueNotice(left: number | null, noticeLevel: number | null): number | null {
  if (left === null || left <= 0) return null
  for (const threshold of [...NOTICE_DAYS].sort((a, b) => a - b)) {
    if (left <= threshold) {
      if (noticeLevel !== null && noticeLevel <= threshold) return null
      return threshold
    }
  }
  return null
}

/**
 * TTL in days to pass to Vercel Blob so the file survives until `keepUntil`.
 * Blob counts the TTL from the UPLOAD date and evaluates it at UTC midnight,
 * so the blob always lives at least this many days. Clamped to 1..730.
 */
export function ttlDaysUntil(uploadedAt: string, keepUntil: string): number {
  const span = Date.parse(keepUntil) - Date.parse(uploadedAt)
  const days = Math.ceil(span / DAY_MS)
  return Math.min(730, Math.max(1, Number.isFinite(days) ? days : 1))
}

export interface CreditLedger {
  allowanceMicros?: number
  topUpMicros?: number
  spentMicros?: number
  reservations?: Record<string, { micros: number; at: string }>
}

export function reservedMicros(ledger: CreditLedger | undefined): number {
  let total = 0
  for (const r of Object.values(ledger?.reservations ?? {})) {
    if (r && Number.isFinite(r.micros)) total += r.micros
  }
  return total
}

/** Spendable micro-dollars. A month with no document yet has the full $5. */
export function availableMicros(ledger: CreditLedger | undefined): number {
  const allowance = ledger?.allowanceMicros ?? MONTHLY_ALLOWANCE_MICROS
  const topUp = ledger?.topUpMicros ?? 0
  const spent = ledger?.spentMicros ?? 0
  return allowance + topUp - spent - reservedMicros(ledger)
}

export type ReserveDecision =
  | { ok: true }
  | { ok: false; reason: "insufficient_credits" | "too_many_jobs" }

export function canReserve(ledger: CreditLedger | undefined, micros: number): ReserveDecision {
  if (Object.keys(ledger?.reservations ?? {}).length >= MAX_CONCURRENT_JOBS) {
    return { ok: false, reason: "too_many_jobs" }
  }
  if (availableMicros(ledger) < micros) return { ok: false, reason: "insufficient_credits" }
  return { ok: true }
}

export interface PermanentStats {
  favoritesCount?: number
  productsCount?: number
  permanentBytes?: number
}

export type KeepDecision =
  | { ok: true }
  | { ok: false; reason: "favorites_limit" | "products_limit" | "storage_limit" }

/** May one more file of `bytes` become permanent as a favorite or a product? */
export function canKeep(stats: PermanentStats | undefined, kind: "favorite" | "product", bytes: number): KeepDecision {
  const favorites = stats?.favoritesCount ?? 0
  const products = stats?.productsCount ?? 0
  const used = stats?.permanentBytes ?? 0
  if (kind === "favorite" && favorites >= FAVORITES_MAX) return { ok: false, reason: "favorites_limit" }
  if (kind === "product" && products >= PRODUCTS_MAX) return { ok: false, reason: "products_limit" }
  if (used + Math.max(0, bytes) > PERMANENT_MAX_BYTES) return { ok: false, reason: "storage_limit" }
  return { ok: true }
}

/** Is a workspace in a state that counts as cancelled for the 30-day purge? */
export function isCancelledWorkspace(ws: { exists: boolean; status?: unknown }): boolean {
  return !ws.exists || ws.status === "suspended"
}

export function purgeIsDue(cancelledSince: string | null | undefined, now = new Date()): boolean {
  if (!cancelledSince) return false
  const at = Date.parse(cancelledSince)
  return Number.isFinite(at) && now.getTime() - at >= CANCELLED_PURGE_DAYS * DAY_MS
}

/** Prefix every Blob pathname of a workspace starts with. */
export function workspacePrefix(workspaceId: string): string {
  return `content-lab/${workspaceId}/`
}

export function referencePrefix(workspaceId: string): string {
  return `${workspacePrefix(workspaceId)}references/`
}

export function generatedPathname(workspaceId: string, assetId: string, contentType: string): string {
  const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg"
  return `${workspacePrefix(workspaceId)}generated/${assetId}.${ext}`
}

/** Ids we create are Firestore auto-ids; anything else in a path is refused. */
export function isSafeId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value)
}
