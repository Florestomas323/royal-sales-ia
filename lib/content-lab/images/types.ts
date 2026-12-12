/**
 * Content Lab images — shared types (client + server).
 *
 * Metadata lives in `workspaces/{workspaceId}/contentAssets/{assetId}` and is
 * written ONLY by server routes with the Admin SDK. The subcollection is not
 * matched by any rule in firestore.rules, so the final catch-all denies every
 * browser read and write: the browser sees assets exclusively through the
 * authenticated API routes, which verify workspace and role.
 */

/** The four sizes Tomás approved. */
export const ASPECTS = ["1:1", "4:5", "9:16", "16:9"] as const
export type ImageAspect = (typeof ASPECTS)[number]

/**
 *  generated → an image produced by the provider (Historial / Favoritos)
 *  reference → a temporary upload used as reference; deleted 24 h after use
 *  product   → a reference the person kept in «Mis productos» (no expiry)
 */
export type AssetKind = "generated" | "reference" | "product"
export type AssetStatus = "processing" | "ready" | "failed"
export type ChargeStatus = "reserved" | "charged" | "released"

export type AssetFailure =
  | "provider_failed"
  | "nsfw"
  | "canceled"
  | "timeout"
  | "submit_failed"
  | "download_failed"
  | "storage_failed"

/** Full Firestore document. Never sent to the browser as is. */
export interface ContentAssetDoc {
  workspaceId: string
  kind: AssetKind
  status: AssetStatus
  createdBy: string
  createdAt: string
  updatedAt: string

  /** Private Blob pathname. The URL is private too; neither leaves the server. */
  blobPathname: string | null
  blobUrl: string | null
  contentType: string | null
  sizeBytes: number | null
  /** When the file landed in Blob (the TTL counts from here). */
  uploadedAt: string | null

  favorite: boolean
  /** null = no expiry (favorite or product). */
  expiresAt: string | null
  /** Temporary references: deleted at this moment (24 h after use). */
  deleteAfter: string | null

  /** Product label shown in «Mis productos». */
  label: string | null

  // Generation only
  prompt: string | null
  modelId: string | null
  aspect: ImageAspect | null
  /** Ratio actually requested from the provider (4:5 → 3:4, see catalog). */
  providerAspect: string | null
  /** When set, the UI frames/downloads the image cropped to this ratio. */
  cropTo: ImageAspect | null
  costMicros: number | null
  creditMonth: string | null
  chargeStatus: ChargeStatus | null
  referenceAssetId: string | null
  providerRequestId: string | null
  providerStatusUrl: string | null
  /**
   * The exact submit (endpoint + body) saved BEFORE the first attempt, so a
   * submit that timed out can be resent byte-for-byte with the same
   * Idempotency-Key (the asset id). Server-only; never sent to the browser.
   */
  providerPath?: string | null
  providerInput?: Record<string, unknown> | null
  submitAttempts?: number | null
  lastSubmitError?: string | null
  failureReason: AssetFailure | null
  lastCheckedAt: string | null
  finalizingUntil: string | null
  /** Last expiry notice already sent for this asset (7, 3 or 1 days). */
  noticeLevel: number | null
}

/** What the browser receives. No Blob URL, no provider URL, no request id. */
export interface ContentAssetView {
  id: string
  kind: AssetKind
  status: AssetStatus
  createdAt: string
  favorite: boolean
  expiresAt: string | null
  daysLeft: number | null
  label: string | null
  prompt: string | null
  modelId: string | null
  aspect: ImageAspect | null
  cropTo: ImageAspect | null
  costMicros: number | null
  sizeBytes: number | null
  contentType: string | null
  failureReason: AssetFailure | null
  hasFile: boolean
}

export interface CreditBalanceView {
  month: string
  allowanceMicros: number
  topUpMicros: number
  spentMicros: number
  reservedMicros: number
  availableMicros: number
  /** ISO date of the next monthly renewal (UTC). */
  renewsAt: string
}

export interface StorageStatsView {
  favoritesCount: number
  productsCount: number
  permanentBytes: number
  favoritesMax: number
  productsMax: number
  permanentMaxBytes: number
}
