import type { DocumentReference, Firestore } from "firebase-admin/firestore"
import { getAdminDb } from "@/lib/firebase/admin"
import { creditRef, readCreditDoc, txReserve, txSettle } from "./credits"
import {
  FINALIZE_LEASE_MS, GENERATED_MAX_BYTES, GENERATED_TTL_DAYS, JOB_TIMEOUT_MS, STATUS_CHECK_INTERVAL_MS,
  SUBMIT_LEASE_MS, SUBMIT_RETRY_INTERVAL_MS, submitRetryDecision,
  addDays, canKeep, canReserve, daysLeft, generatedPathname, monthKey, ttlDaysUntil,
  FAVORITES_MAX, PERMANENT_MAX_BYTES, PRODUCTS_MAX, REFERENCE_KEEP_AFTER_USE_MS, REFERENCE_UPLOAD_TTL_DAYS,
  type PermanentStats,
} from "./policy"
import {
  FIRST_SUBMIT_TIMEOUT_MS, RETRY_SUBMIT_TIMEOUT_MS, deleteRequestData, downloadOutput, getStatus, isRetryableSubmit, submitGeneration,
  type HiggsfieldFailure,
} from "./higgsfield"
import { deletePrivate, putPrivate, setBlobTtl, type BlobInfo } from "./storage"
import type {
  AssetFailure, ContentAssetDoc, ContentAssetView, ImageAspect, StorageStatsView,
} from "./types"

/**
 * Content assets repository — SERVER ONLY (Admin SDK).
 *
 *   workspaces/{workspaceId}/contentAssets/{assetId}   one doc per file/job
 *   contentAssetStats/{workspaceId}                    counters for limits
 *
 * Every change that affects the 50 + 50 / 500 MB limits updates the asset and
 * the counters in ONE transaction, so the counters cannot drift. Callers have
 * already authenticated the person and resolved the workspace from
 * `memberships/{uid}`: functions here never trust a client-sent workspace and
 * always address the asset under the given workspace's own subcollection, so
 * an id from another tenant simply does not exist here.
 */

export const STATS_COLLECTION = "contentAssetStats"
const LIST_LIMIT = 500

export interface StatsDoc extends PermanentStats {
  workspaceId: string
  favoritesCount: number
  productsCount: number
  permanentBytes: number
  cancelledSince: string | null
  updatedAt: string
}

export function assetsCol(db: Firestore, workspaceId: string) {
  return db.collection("workspaces").doc(workspaceId).collection("contentAssets")
}

export function statsRef(db: Firestore, workspaceId: string): DocumentReference {
  return db.collection(STATS_COLLECTION).doc(workspaceId)
}

export function readStats(data: unknown, workspaceId: string, now: Date): StatsDoc {
  const d = (data && typeof data === "object" ? data : {}) as Partial<StatsDoc>
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0)
  return {
    workspaceId,
    favoritesCount: n(d.favoritesCount),
    productsCount: n(d.productsCount),
    permanentBytes: n(d.permanentBytes),
    cancelledSince: typeof d.cancelledSince === "string" ? d.cancelledSince : null,
    updatedAt: now.toISOString(),
  }
}

export function toStatsView(stats: StatsDoc): StorageStatsView {
  return {
    favoritesCount: stats.favoritesCount,
    productsCount: stats.productsCount,
    permanentBytes: stats.permanentBytes,
    favoritesMax: FAVORITES_MAX,
    productsMax: PRODUCTS_MAX,
    permanentMaxBytes: PERMANENT_MAX_BYTES,
  }
}

export function blankAsset(base: Pick<ContentAssetDoc, "workspaceId" | "kind" | "status" | "createdBy">, now: Date): ContentAssetDoc {
  const iso = now.toISOString()
  return {
    ...base,
    createdAt: iso,
    updatedAt: iso,
    blobPathname: null,
    blobUrl: null,
    contentType: null,
    sizeBytes: null,
    uploadedAt: null,
    favorite: false,
    expiresAt: null,
    deleteAfter: null,
    label: null,
    prompt: null,
    modelId: null,
    aspect: null,
    providerAspect: null,
    cropTo: null,
    costMicros: null,
    creditMonth: null,
    chargeStatus: null,
    referenceAssetId: null,
    providerRequestId: null,
    providerStatusUrl: null,
    providerPath: null,
    providerInput: null,
    submitAttempts: 0,
    lastSubmitError: null,
    failureReason: null,
    lastCheckedAt: null,
    finalizingUntil: null,
    noticeLevel: null,
  }
}

export function toView(id: string, doc: ContentAssetDoc, now = new Date()): ContentAssetView {
  return {
    id,
    kind: doc.kind,
    status: doc.status,
    createdAt: doc.createdAt,
    favorite: doc.favorite === true,
    expiresAt: doc.expiresAt ?? null,
    daysLeft: daysLeft(doc.expiresAt ?? null, now),
    label: doc.label ?? null,
    prompt: doc.prompt ?? null,
    modelId: doc.modelId ?? null,
    aspect: doc.aspect ?? null,
    cropTo: doc.cropTo ?? null,
    costMicros: doc.costMicros ?? null,
    sizeBytes: doc.sizeBytes ?? null,
    contentType: doc.contentType ?? null,
    failureReason: doc.failureReason ?? null,
    hasFile: Boolean(doc.blobPathname) && doc.status === "ready",
  }
}

export async function getAsset(workspaceId: string, assetId: string): Promise<{ id: string; doc: ContentAssetDoc } | null> {
  const snap = await assetsCol(getAdminDb(), workspaceId).doc(assetId).get()
  if (!snap.exists) return null
  const doc = snap.data() as ContentAssetDoc
  // Defence in depth: the path already scopes the tenant; the field must agree.
  if (doc.workspaceId !== workspaceId) return null
  return { id: snap.id, doc }
}

export async function listAssets(workspaceId: string, now = new Date()): Promise<ContentAssetView[]> {
  const snap = await assetsCol(getAdminDb(), workspaceId).orderBy("createdAt", "desc").limit(LIST_LIMIT).get()
  const out: ContentAssetView[] = []
  for (const d of snap.docs) {
    const doc = d.data() as ContentAssetDoc
    if (doc.workspaceId !== workspaceId) continue
    // Temporary references are plumbing, not library items.
    if (doc.kind === "reference") continue
    // Already expired but not yet swept by the cron: hide it.
    if (doc.kind === "generated" && !doc.favorite && doc.expiresAt && Date.parse(doc.expiresAt) <= now.getTime()) continue
    out.push(toView(d.id, doc, now))
  }
  return out
}

export async function getStatsView(workspaceId: string, now = new Date()): Promise<StorageStatsView> {
  const snap = await statsRef(getAdminDb(), workspaceId).get()
  return toStatsView(readStats(snap.exists ? snap.data() : undefined, workspaceId, now))
}

// ------------------------------------------------------------------ references

/** Registers a reference the browser uploaded straight to private Blob. */
export async function registerReference(
  workspaceId: string,
  userId: string,
  blob: BlobInfo,
  opts: { asProduct: boolean; label: string | null },
  now = new Date(),
): Promise<{ ok: true; view: ContentAssetView } | { ok: false; reason: string }> {
  const db = getAdminDb()
  const ref = assetsCol(db, workspaceId).doc()
  const sRef = statsRef(db, workspaceId)
  const result = await db.runTransaction(async (tx) => {
    const sSnap = await tx.get(sRef)
    const stats = readStats(sSnap.exists ? sSnap.data() : undefined, workspaceId, now)
    if (opts.asProduct) {
      const keep = canKeep(stats, "product", blob.sizeBytes)
      if (!keep.ok) return { ok: false as const, reason: keep.reason }
    }
    const doc: ContentAssetDoc = {
      ...blankAsset({ workspaceId, kind: opts.asProduct ? "product" : "reference", status: "ready", createdBy: userId }, now),
      blobPathname: blob.pathname,
      blobUrl: blob.url,
      contentType: blob.contentType,
      sizeBytes: blob.sizeBytes,
      uploadedAt: blob.uploadedAt,
      label: opts.label,
      // The upload token set a 2-day TTL; a product clears it below.
      expiresAt: opts.asProduct ? null : addDays(blob.uploadedAt, REFERENCE_UPLOAD_TTL_DAYS),
    }
    tx.create(ref, doc)
    tx.set(sRef, opts.asProduct
      ? { ...stats, productsCount: stats.productsCount + 1, permanentBytes: stats.permanentBytes + blob.sizeBytes }
      : stats)
    return { ok: true as const, doc }
  })
  if (!result.ok) return result
  if (opts.asProduct) {
    try {
      await setBlobTtl(blob.url, null)
    } catch (err) {
      console.error("[content-assets] could not clear product TTL:", err instanceof Error ? err.message : "unknown")
      await revertKeep(workspaceId, ref.id, "product", blob.sizeBytes, now)
      return { ok: false, reason: "storage_failed" }
    }
  }
  return { ok: true, view: toView(ref.id, result.doc, now) }
}

/**
 * Turns a temporary reference into a permanent product («Mis productos»).
 * Limits are checked and counters moved in one transaction; the blob TTL is
 * cleared afterwards and the transaction is reverted if that fails.
 */
export async function keepAsProduct(
  workspaceId: string,
  assetId: string,
  label: string | null,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = getAdminDb()
  const ref = assetsCol(db, workspaceId).doc(assetId)
  const sRef = statsRef(db, workspaceId)
  const res = await db.runTransaction(async (tx) => {
    const [snap, sSnap] = await Promise.all([tx.get(ref), tx.get(sRef)])
    if (!snap.exists) return { ok: false as const, reason: "not_found" }
    const doc = snap.data() as ContentAssetDoc
    if (doc.workspaceId !== workspaceId) return { ok: false as const, reason: "not_found" }
    if (doc.kind === "product") return { ok: true as const, url: null, size: 0 }
    if (doc.kind !== "reference") return { ok: false as const, reason: "not_a_reference" }
    const stats = readStats(sSnap.exists ? sSnap.data() : undefined, workspaceId, now)
    const size = doc.sizeBytes ?? 0
    const keep = canKeep(stats, "product", size)
    if (!keep.ok) return { ok: false as const, reason: keep.reason }
    tx.update(ref, {
      kind: "product", expiresAt: null, deleteAfter: null,
      label: label ?? doc.label ?? null, updatedAt: now.toISOString(),
    })
    tx.set(sRef, { ...stats, productsCount: stats.productsCount + 1, permanentBytes: stats.permanentBytes + size })
    return { ok: true as const, url: doc.blobUrl, size }
  })
  if (!res.ok) return res
  if (res.url) {
    try {
      await setBlobTtl(res.url, null)
    } catch (err) {
      console.error("[content-assets] could not clear product TTL:", err instanceof Error ? err.message : "unknown")
      await revertKeep(workspaceId, assetId, "product", res.size, now)
      return { ok: false, reason: "storage_failed" }
    }
  }
  return { ok: true }
}

/** Undo of keepAsProduct / setFavorite(true) when the Blob TTL change failed. */
async function revertKeep(workspaceId: string, assetId: string, kind: "product" | "favorite", size: number, now: Date) {
  const db = getAdminDb()
  const ref = assetsCol(db, workspaceId).doc(assetId)
  const sRef = statsRef(db, workspaceId)
  await db.runTransaction(async (tx) => {
    const [snap, sSnap] = await Promise.all([tx.get(ref), tx.get(sRef)])
    if (!snap.exists) return
    const doc = snap.data() as ContentAssetDoc
    const stats = readStats(sSnap.exists ? sSnap.data() : undefined, workspaceId, now)
    if (kind === "product" && doc.kind === "product") {
      tx.update(ref, { kind: "reference", expiresAt: addDays(doc.uploadedAt ?? doc.createdAt, REFERENCE_UPLOAD_TTL_DAYS), updatedAt: now.toISOString() })
      tx.set(sRef, { ...stats, productsCount: Math.max(0, stats.productsCount - 1), permanentBytes: Math.max(0, stats.permanentBytes - size) })
    }
    if (kind === "favorite" && doc.favorite) {
      tx.update(ref, { favorite: false, expiresAt: addDays(doc.uploadedAt ?? doc.createdAt, GENERATED_TTL_DAYS), updatedAt: now.toISOString() })
      tx.set(sRef, { ...stats, favoritesCount: Math.max(0, stats.favoritesCount - 1), permanentBytes: Math.max(0, stats.permanentBytes - size) })
    }
  })
}

/**
 * A temporary reference was just used: it is deleted 24 h from now. The
 * cron deletes it on time; the Blob TTL is extended to cover the same moment
 * so the file is never removed before then, and is a backstop if a cron run
 * is missed.
 */
export async function markReferenceUsed(workspaceId: string, assetId: string, now = new Date()): Promise<void> {
  const db = getAdminDb()
  const ref = assetsCol(db, workspaceId).doc(assetId)
  const deleteAfter = new Date(now.getTime() + REFERENCE_KEEP_AFTER_USE_MS).toISOString()
  const doc = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return null
    const d = snap.data() as ContentAssetDoc
    if (d.kind !== "reference") return null
    tx.update(ref, { deleteAfter, expiresAt: deleteAfter, updatedAt: now.toISOString() })
    return d
  })
  if (doc?.blobUrl) {
    try {
      await setBlobTtl(doc.blobUrl, ttlDaysUntil(doc.uploadedAt ?? doc.createdAt, deleteAfter))
    } catch (err) {
      // The cron still deletes it at `deleteAfter`.
      console.warn("[content-assets] reference TTL not extended:", err instanceof Error ? err.message : "unknown")
    }
  }
}

// ------------------------------------------------------------------ generation jobs

export interface NewJob {
  workspaceId: string
  userId: string
  prompt: string
  modelId: string
  aspect: ImageAspect
  providerAspect: string
  cropTo: ImageAspect | null
  costMicros: number
  referenceAssetId: string | null
}

/**
 * Creates the job document AND reserves its price in ONE transaction. Two
 * concurrent requests can never both spend the last cents of the month, and
 * a workspace never has more than MAX_CONCURRENT_JOBS in flight.
 */
export async function createJob(job: NewJob, now = new Date()): Promise<
  { ok: true; assetId: string; month: string } | { ok: false; reason: "insufficient_credits" | "too_many_jobs" }
> {
  const db = getAdminDb()
  const month = monthKey(now)
  const ref = assetsCol(db, job.workspaceId).doc()
  const cRef = creditRef(db, job.workspaceId, month)
  const sRef = statsRef(db, job.workspaceId)
  return db.runTransaction(async (tx) => {
    const [cSnap, sSnap] = await Promise.all([tx.get(cRef), tx.get(sRef)])
    const credits = readCreditDoc(cSnap.exists ? cSnap.data() : undefined, job.workspaceId, month, now)
    const decision = canReserve(credits, job.costMicros)
    if (!decision.ok) return { ok: false as const, reason: decision.reason }
    txReserve(tx, cRef, credits, ref.id, job.costMicros, now)
    const doc: ContentAssetDoc = {
      ...blankAsset({ workspaceId: job.workspaceId, kind: "generated", status: "processing", createdBy: job.userId }, now),
      prompt: job.prompt,
      modelId: job.modelId,
      aspect: job.aspect,
      providerAspect: job.providerAspect,
      cropTo: job.cropTo,
      costMicros: job.costMicros,
      creditMonth: month,
      chargeStatus: "reserved",
      referenceAssetId: job.referenceAssetId,
    }
    tx.create(ref, doc)
    // Makes sure the workspace is known to the daily cron.
    if (!sSnap.exists) tx.set(sRef, readStats(undefined, job.workspaceId, now))
    return { ok: true as const, assetId: ref.id, month }
  })
}

export async function attachProviderRequest(workspaceId: string, assetId: string, requestId: string, statusUrl: string, now = new Date()) {
  await assetsCol(getAdminDb(), workspaceId).doc(assetId).update({
    providerRequestId: requestId,
    providerStatusUrl: statusUrl,
    finalizingUntil: null,
    lastSubmitError: null,
    updatedAt: now.toISOString(),
  })
}

/**
 * Saves the exact submit BEFORE it is sent the first time. If the call times
 * out, polls resend this same body with the same Idempotency-Key.
 */
export async function saveSubmission(
  workspaceId: string,
  assetId: string,
  providerPath: string,
  providerInput: Record<string, unknown>,
  now = new Date(),
) {
  await assetsCol(getAdminDb(), workspaceId).doc(assetId).update({
    providerPath,
    providerInput,
    submitAttempts: 0,
    // The first call is in flight: no poll resends until it has had its time.
    finalizingUntil: new Date(now.getTime() + FIRST_SUBMIT_TIMEOUT_MS + 10_000).toISOString(),
    updatedAt: now.toISOString(),
  })
}

/** Records one submit attempt that may have to be retried. */
export async function recordSubmitAttempt(workspaceId: string, assetId: string, kind: HiggsfieldFailure, now = new Date()) {
  const db = getAdminDb()
  const ref = assetsCol(db, workspaceId).doc(assetId)
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return
    const doc = snap.data() as ContentAssetDoc
    tx.update(ref, {
      submitAttempts: (doc.submitAttempts ?? 0) + 1,
      lastSubmitError: kind,
      lastCheckedAt: now.toISOString(),
      finalizingUntil: null,
      updatedAt: now.toISOString(),
    })
  })
}

/** Fails a job and gives its credits back. Idempotent: only a still-processing, still-reserved job is touched. */
export async function failJob(workspaceId: string, assetId: string, reason: AssetFailure, now = new Date()): Promise<void> {
  const db = getAdminDb()
  const ref = assetsCol(db, workspaceId).doc(assetId)
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return
    const doc = snap.data() as ContentAssetDoc
    if (doc.status !== "processing") return
    const month = doc.creditMonth ?? monthKey(now)
    const cRef = creditRef(db, workspaceId, month)
    const cSnap = await tx.get(cRef)
    if (doc.chargeStatus === "reserved") {
      const credits = readCreditDoc(cSnap.exists ? cSnap.data() : undefined, workspaceId, month, now)
      txSettle(tx, cRef, credits, assetId, doc.costMicros ?? 0, false, now)
    }
    tx.update(ref, {
      status: "failed",
      failureReason: reason,
      chargeStatus: doc.chargeStatus === "reserved" ? "released" : doc.chargeStatus,
      finalizingUntil: null,
      updatedAt: now.toISOString(),
    })
  })
}

/**
 * Advances a processing job: asks Higgsfield for its status (throttled), and
 * when the image is ready copies it into PRIVATE Blob with a 30-day TTL,
 * charges the reservation and deletes the request data on Higgsfield.
 * Safe to call from many polls and from the cron at once: a status check is
 * claimed in a transaction and finalisation holds a short lease.
 */
export async function refreshJob(
  workspaceId: string,
  assetId: string,
  now = new Date(),
  opts: { resubmit?: boolean } = {},
): Promise<ContentAssetView | null> {
  const db = getAdminDb()
  const ref = assetsCol(db, workspaceId).doc(assetId)
  const resubmit = opts.resubmit !== false

  const claim = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return { state: "missing" as const }
    const doc = snap.data() as ContentAssetDoc
    if (doc.workspaceId !== workspaceId) return { state: "missing" as const }
    if (doc.status !== "processing") return { state: "done" as const, doc }
    const last = doc.lastCheckedAt ? Date.parse(doc.lastCheckedAt) : 0
    const lease = doc.finalizingUntil ? Date.parse(doc.finalizingUntil) : 0
    // A job still waiting for its request id is resent at most every 15 s.
    const interval = doc.providerStatusUrl ? STATUS_CHECK_INTERVAL_MS : SUBMIT_RETRY_INTERVAL_MS
    if (now.getTime() - last < interval || lease > now.getTime()) return { state: "done" as const, doc }
    tx.update(ref, {
      lastCheckedAt: now.toISOString(),
      // Resending holds a lease so two polls never resend in parallel.
      ...(!doc.providerStatusUrl && resubmit ? { finalizingUntil: new Date(now.getTime() + SUBMIT_LEASE_MS).toISOString() } : {}),
    })
    return { state: "claimed" as const, doc }
  })
  if (claim.state === "missing") return null
  if (claim.state === "done") return toView(assetId, claim.doc, now)

  const doc = claim.doc
  const age = now.getTime() - Date.parse(doc.createdAt)

  if (!doc.providerStatusUrl) {
    const decision = submitRetryDecision(
      { createdAt: doc.createdAt, submitAttempts: doc.submitAttempts, hasSavedInput: Boolean(doc.providerPath && doc.providerInput) },
      now,
    )
    if (decision === "give_up") {
      // Out of attempts/time (or crashed before the submit was saved): refund.
      // A job younger than 5 min without a saved submit may still be in its
      // first call, so it is left alone.
      if (doc.providerInput || age > 5 * 60_000) await failJob(workspaceId, assetId, "submit_failed", now)
      else await ref.update({ finalizingUntil: null })
      return reload(workspaceId, assetId, now)
    }
    if (!resubmit) return toView(assetId, doc, now)
    // Same body, same Idempotency-Key: Higgsfield returns the original
    // request if the first call did arrive. Never a second generation.
    const again = await submitGeneration(doc.providerPath as string, doc.providerInput as Record<string, unknown>, assetId, RETRY_SUBMIT_TIMEOUT_MS)
    if (again.ok) {
      await attachProviderRequest(workspaceId, assetId, again.data.requestId, again.data.statusUrl, now)
    } else if (isRetryableSubmit(again.kind)) {
      console.warn(`[content-assets] resubmit pending: ${again.kind}`)
      await recordSubmitAttempt(workspaceId, assetId, again.kind, now)
    } else {
      console.warn(`[content-assets] resubmit refused: ${again.kind}`)
      await failJob(workspaceId, assetId, "submit_failed", now)
    }
    return reload(workspaceId, assetId, now)
  }
  if (age > JOB_TIMEOUT_MS) {
    await failJob(workspaceId, assetId, "timeout", now)
    return reload(workspaceId, assetId, now)
  }

  const status = await getStatus(doc.providerStatusUrl)
  if (!status.ok) {
    console.warn(`[content-assets] status check failed: ${status.kind}`)
    return toView(assetId, doc, now)
  }
  const s = status.data
  if (s.state === "queued" || s.state === "in_progress") return toView(assetId, doc, now)
  if (s.state === "failed" || s.state === "nsfw" || s.state === "canceled") {
    await failJob(workspaceId, assetId, s.state === "nsfw" ? "nsfw" : s.state === "canceled" ? "canceled" : "provider_failed", now)
    return reload(workspaceId, assetId, now)
  }

  // completed
  const url = s.imageUrls[0]
  if (!url) {
    await failJob(workspaceId, assetId, "provider_failed", now)
    return reload(workspaceId, assetId, now)
  }
  const leased = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const d = snap.data() as ContentAssetDoc | undefined
    if (!d || d.status !== "processing") return false
    if (d.finalizingUntil && Date.parse(d.finalizingUntil) > now.getTime()) return false
    tx.update(ref, { finalizingUntil: new Date(now.getTime() + FINALIZE_LEASE_MS).toISOString() })
    return true
  })
  if (!leased) return reload(workspaceId, assetId, now)

  const file = await downloadOutput(url, GENERATED_MAX_BYTES)
  if (!file.ok) {
    console.warn(`[content-assets] download failed: ${file.detail}`)
    await ref.update({ finalizingUntil: null })
    return reload(workspaceId, assetId, now)
  }

  let stored
  try {
    stored = await putPrivate(
      generatedPathname(workspaceId, assetId, file.data.contentType),
      file.data.bytes,
      file.data.contentType,
      GENERATED_TTL_DAYS,
    )
  } catch (err) {
    console.error("[content-assets] blob put failed:", err instanceof Error ? err.message : "unknown")
    await ref.update({ finalizingUntil: null })
    return reload(workspaceId, assetId, now)
  }

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const d = snap.data() as ContentAssetDoc | undefined
    if (!d || d.status !== "processing") return
    const month = d.creditMonth ?? monthKey(now)
    const cRef = creditRef(db, workspaceId, month)
    const cSnap = await tx.get(cRef)
    if (d.chargeStatus === "reserved") {
      const credits = readCreditDoc(cSnap.exists ? cSnap.data() : undefined, workspaceId, month, now)
      txSettle(tx, cRef, credits, assetId, d.costMicros ?? 0, true, now)
    }
    tx.update(ref, {
      status: "ready",
      chargeStatus: "charged",
      blobPathname: stored.pathname,
      blobUrl: stored.url,
      contentType: stored.contentType,
      sizeBytes: stored.sizeBytes,
      uploadedAt: stored.uploadedAt,
      expiresAt: addDays(stored.uploadedAt, GENERATED_TTL_DAYS),
      finalizingUntil: null,
      updatedAt: now.toISOString(),
    })
  })

  // Our copy is safe: remove theirs instead of waiting 7 days.
  if (doc.providerRequestId) {
    deleteRequestData(doc.providerRequestId).catch(() => undefined)
  }
  return reload(workspaceId, assetId, now)
}

async function reload(workspaceId: string, assetId: string, now: Date): Promise<ContentAssetView | null> {
  const found = await getAsset(workspaceId, assetId)
  return found ? toView(found.id, found.doc, now) : null
}

// ------------------------------------------------------------------ favorites & delete

export async function setFavorite(
  workspaceId: string,
  assetId: string,
  favorite: boolean,
  now = new Date(),
): Promise<{ ok: true; view: ContentAssetView } | { ok: false; reason: string }> {
  const db = getAdminDb()
  const ref = assetsCol(db, workspaceId).doc(assetId)
  const sRef = statsRef(db, workspaceId)
  const res = await db.runTransaction(async (tx) => {
    const [snap, sSnap] = await Promise.all([tx.get(ref), tx.get(sRef)])
    if (!snap.exists) return { ok: false as const, reason: "not_found" }
    const doc = snap.data() as ContentAssetDoc
    if (doc.workspaceId !== workspaceId) return { ok: false as const, reason: "not_found" }
    if (doc.kind !== "generated" || doc.status !== "ready") return { ok: false as const, reason: "not_favoritable" }
    if (doc.favorite === favorite) return { ok: true as const, doc, changed: false }
    const stats = readStats(sSnap.exists ? sSnap.data() : undefined, workspaceId, now)
    const size = doc.sizeBytes ?? 0
    if (favorite) {
      const keep = canKeep(stats, "favorite", size)
      if (!keep.ok) return { ok: false as const, reason: keep.reason }
      const next = { ...doc, favorite: true, expiresAt: null, noticeLevel: null, updatedAt: now.toISOString() }
      tx.set(ref, next)
      tx.set(sRef, { ...stats, favoritesCount: stats.favoritesCount + 1, permanentBytes: stats.permanentBytes + size })
      return { ok: true as const, doc: next, changed: true }
    }
    // Leaving Favorites gives the image 30 more days from now, not from its
    // creation: an old favorite must not vanish the same night.
    const expiresAt = addDays(now.toISOString(), GENERATED_TTL_DAYS)
    const next = { ...doc, favorite: false, expiresAt, noticeLevel: null, updatedAt: now.toISOString() }
    tx.set(ref, next)
    tx.set(sRef, {
      ...stats,
      favoritesCount: Math.max(0, stats.favoritesCount - 1),
      permanentBytes: Math.max(0, stats.permanentBytes - size),
    })
    return { ok: true as const, doc: next, changed: true }
  })
  if (!res.ok) return res
  if (res.changed && res.doc.blobUrl) {
    try {
      await setBlobTtl(
        res.doc.blobUrl,
        favorite ? null : ttlDaysUntil(res.doc.uploadedAt ?? res.doc.createdAt, res.doc.expiresAt as string),
      )
    } catch (err) {
      console.error("[content-assets] TTL change failed:", err instanceof Error ? err.message : "unknown")
      if (favorite) {
        await revertKeep(workspaceId, assetId, "favorite", res.doc.sizeBytes ?? 0, now)
        return { ok: false, reason: "storage_failed" }
      }
      // Unfavorite: the blob simply keeps no TTL; the cron deletes it at expiresAt.
    }
  }
  return { ok: true, view: toView(assetId, res.doc, now) }
}

/**
 * Immediate, permanent delete (no trash): the blob first, then the document
 * and the counters in one transaction. A job still processing cannot be
 * deleted (its credits are still reserved).
 */
export async function deleteAsset(workspaceId: string, assetId: string, now = new Date()): Promise<{ ok: true } | { ok: false; reason: string }> {
  const found = await getAsset(workspaceId, assetId)
  if (!found) return { ok: false, reason: "not_found" }
  if (found.doc.status === "processing") return { ok: false, reason: "processing" }
  if (found.doc.blobUrl) {
    try {
      await deletePrivate([found.doc.blobUrl])
    } catch (err) {
      console.error("[content-assets] blob delete failed:", err instanceof Error ? err.message : "unknown")
      return { ok: false, reason: "storage_failed" }
    }
  }
  await removeAssetDoc(workspaceId, assetId, now)
  return { ok: true }
}

/** Deletes the document and gives back its share of the limits. Idempotent. */
export async function removeAssetDoc(workspaceId: string, assetId: string, now = new Date()): Promise<void> {
  const db = getAdminDb()
  const ref = assetsCol(db, workspaceId).doc(assetId)
  const sRef = statsRef(db, workspaceId)
  await db.runTransaction(async (tx) => {
    const [snap, sSnap] = await Promise.all([tx.get(ref), tx.get(sRef)])
    if (!snap.exists) return
    const doc = snap.data() as ContentAssetDoc
    const size = doc.sizeBytes ?? 0
    const stats = readStats(sSnap.exists ? sSnap.data() : undefined, workspaceId, now)
    if (doc.kind === "product") {
      tx.set(sRef, { ...stats, productsCount: Math.max(0, stats.productsCount - 1), permanentBytes: Math.max(0, stats.permanentBytes - size) })
    } else if (doc.kind === "generated" && doc.favorite) {
      tx.set(sRef, { ...stats, favoritesCount: Math.max(0, stats.favoritesCount - 1), permanentBytes: Math.max(0, stats.permanentBytes - size) })
    }
    tx.delete(ref)
  })
}
