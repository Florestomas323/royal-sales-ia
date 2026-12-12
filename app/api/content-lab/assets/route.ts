import { NextResponse } from "next/server"
import { authorizeImages } from "@/lib/content-lab/images/route-auth"
import { getStatsView, listAssets } from "@/lib/content-lab/images/assets"
import { getCreditBalance } from "@/lib/content-lab/images/credits"
import { IMAGE_MODELS, costMicros, parsePriceOverrides } from "@/lib/content-lab/images/catalog"
import { isHiggsfieldConfigured } from "@/lib/content-lab/images/higgsfield"
import { isBlobConfigured } from "@/lib/content-lab/images/storage"

/**
 * GET /api/content-lab/assets?workspaceId=… (workspaceId: super_admin only)
 *
 * The library of the caller's workspace (Historial, Favoritos, Mis productos),
 * this month's credit balance, the 50 + 50 / 500 MB usage and the models with
 * their price. Never returns a Blob URL or a provider id.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const url = new URL(request.url)
  const auth = await authorizeImages(request, url.searchParams.get("workspaceId"))
  if (!auth.ok) return auth.response
  const { workspaceId } = auth

  const now = new Date()
  const overrides = parsePriceOverrides(process.env.HIGGSFIELD_PRICE_OVERRIDES_USD)
  const [assets, credits, storage] = await Promise.all([
    listAssets(workspaceId, now),
    getCreditBalance(workspaceId, now),
    getStatsView(workspaceId, now),
  ])
  return NextResponse.json({
    ok: true,
    assets,
    credits,
    storage,
    models: IMAGE_MODELS.map((m) => ({
      id: m.id,
      label: m.label,
      // Seedream is priced per image regardless of ratio.
      priceMicros: costMicros(m, "1:1", overrides),
    })),
    configured: { provider: isHiggsfieldConfigured(), storage: isBlobConfigured() },
  }, { headers: { "Cache-Control": "no-store" } })
}
