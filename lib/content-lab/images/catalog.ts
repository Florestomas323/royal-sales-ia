import type { ImageAspect } from "./types"

/**
 * Image model catalog and PRICES — pure, shared by client and server.
 *
 * Prices come from Higgsfield's official API reference, verified on
 * 2026-12-12 (USD per image, one image per request, references free):
 *
 *   https://open.higgsfield.ai/models/bytedance/seedream/v5.0/pro/text-to-image/api-reference
 *   https://open.higgsfield.ai/models/bytedance/seedream/v5.0/pro/edit/api-reference
 *     1k   → $0.054
 *     1.5k → $0.054
 *     2k   → $0.108
 *
 * Both endpoints accept aspect_ratio ∈ {auto, 1:1, 4:3, 16:9, 3:2, 21:9, 3:4,
 * 9:16, 2:3}. 4:5 is NOT offered by any model whose reference we could verify,
 * so 4:5 is requested as 3:4 (the closest portrait ratio, 0.75 vs 0.80) and
 * the UI frames and downloads it cropped to 4:5. Nothing is resized on the
 * server.
 *
 * Only models listed here can be used. A model whose price we could not verify
 * is simply not in the list — prices are never guessed. If Higgsfield changes
 * a price, override it without a deploy of code:
 *
 *   HIGGSFIELD_PRICE_OVERRIDES_USD = {"seedream-5-pro-std": 0.06}
 *
 * (Vercel → Settings → Environment Variables; server only, never NEXT_PUBLIC_.)
 */

export const MICROS_PER_USD = 1_000_000

/**
 * What people see: CREDITS, never dollars (Tomás, 2026-12-12). Each workspace
 * gets 100 credits a month, backed by $5 of provider spend, so
 * 1 credit = $0.05 = 50,000 micro-dollars. An image costs its price in
 * credits: Seedream 1.5K $0.054 = 1.08 credits, 2K $0.108 = 2.16 credits.
 * Internally everything stays in integer micro-dollars (no rounding drift);
 * only the UI converts, with 2 decimals.
 */
export const MONTHLY_CREDITS = 100
export const MICROS_PER_CREDIT = 50_000

/** "98.92" — balances round DOWN so they are never overstated. */
export function formatCredits(micros: number): string {
  const hundredths = Math.floor(Math.max(0, micros) * 100 / MICROS_PER_CREDIT)
  return (hundredths / 100).toFixed(2)
}

/** "1.08" — prices round UP so an image never looks cheaper than it is. */
export function formatCreditPrice(micros: number): string {
  const hundredths = Math.ceil(Math.max(0, micros) * 100 / MICROS_PER_CREDIT)
  return (hundredths / 100).toFixed(2)
}

/** Credits typed by a super_admin → micro-dollars (2 decimals max). */
export function creditsToMicros(credits: number): number {
  return Math.round(Math.round(credits * 100) * MICROS_PER_CREDIT / 100)
}

export interface ImageModel {
  id: string
  label: string
  /** Endpoint used when the request has a reference image. */
  editPath: string
  /** Endpoint used for text-only generation. */
  textPath: string
  resolution: string
  /** Verified list price in USD per image. */
  priceUsd: number
  priceVerifiedAt: string
  priceSource: string
  maxReferences: number
  /** Requested ratio → provider ratio. */
  aspects: Record<ImageAspect, { provider: string; cropTo: ImageAspect | null }>
}

const SEEDREAM_ASPECTS: ImageModel["aspects"] = {
  "1:1": { provider: "1:1", cropTo: null },
  "4:5": { provider: "3:4", cropTo: "4:5" },
  "9:16": { provider: "9:16", cropTo: null },
  "16:9": { provider: "16:9", cropTo: null },
}

const SEEDREAM_SOURCE =
  "https://open.higgsfield.ai/models/bytedance/seedream/v5.0/pro/edit/api-reference"

export const IMAGE_MODELS: readonly ImageModel[] = [
  {
    id: "seedream-5-pro-std",
    label: "Seedream 5.0 Pro · Estándar (1.5K)",
    editPath: "bytedance/seedream/v5.0/pro/edit",
    textPath: "bytedance/seedream/v5.0/pro/text-to-image",
    resolution: "1.5k",
    priceUsd: 0.054,
    priceVerifiedAt: "2026-12-12",
    priceSource: SEEDREAM_SOURCE,
    maxReferences: 10,
    aspects: SEEDREAM_ASPECTS,
  },
  {
    id: "seedream-5-pro-hd",
    label: "Seedream 5.0 Pro · Alta (2K)",
    editPath: "bytedance/seedream/v5.0/pro/edit",
    textPath: "bytedance/seedream/v5.0/pro/text-to-image",
    resolution: "2k",
    priceUsd: 0.108,
    priceVerifiedAt: "2026-12-12",
    priceSource: SEEDREAM_SOURCE,
    maxReferences: 10,
    aspects: SEEDREAM_ASPECTS,
  },
]

export const DEFAULT_MODEL_ID = "seedream-5-pro-std"

export function findModel(id: unknown): ImageModel | null {
  return IMAGE_MODELS.find((m) => m.id === id) ?? null
}

export function isAspect(value: unknown): value is ImageAspect {
  return value === "1:1" || value === "4:5" || value === "9:16" || value === "16:9"
}

/**
 * Parses HIGGSFIELD_PRICE_OVERRIDES_USD. Anything malformed is ignored (the
 * verified price stays) and reported once in the logs by the caller.
 */
export function parsePriceOverrides(raw: string | undefined): Record<string, number> {
  if (!raw || raw.trim().length === 0) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      // Only known models, only sane positive prices (≤ $5 per image).
      if (!findModel(id)) continue
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 5) continue
      out[id] = value
    }
    return out
  } catch {
    return {}
  }
}

/** Integer micro-dollars charged for ONE image of this model and aspect. */
export function costMicros(model: ImageModel, _aspect: ImageAspect, overrides: Record<string, number> = {}): number {
  // Seedream prices do not change with the aspect ratio; the parameter stays
  // so a future model priced per ratio slots in without touching callers.
  const usd = overrides[model.id] ?? model.priceUsd
  return Math.round(usd * MICROS_PER_USD)
}

/** "$4.95" — two decimals, rounded DOWN so a balance is never overstated. */
export function formatUsd(micros: number): string {
  const cents = Math.floor(Math.max(0, micros) / 10_000)
  return `$${(cents / 100).toFixed(2)}`
}

export function formatUsdPrecise(micros: number): string {
  return `$${(micros / MICROS_PER_USD).toFixed(3)}`
}
