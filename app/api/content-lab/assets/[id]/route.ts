import { NextResponse } from "next/server"
import { authorizeImages } from "@/lib/content-lab/images/route-auth"
import { deleteAsset, getAsset, keepAsProduct, refreshJob, setFavorite, toView } from "@/lib/content-lab/images/assets"
import { isSafeId } from "@/lib/content-lab/images/policy"

/**
 * /api/content-lab/assets/[id]?workspaceId=… (workspaceId: super_admin only)
 *
 *  GET    → the asset; a job still processing is advanced (status check,
 *           and when ready: copy to private Blob + charge credits).
 *  PATCH  → { favorite: boolean } or { keepAsProduct: true, label? }
 *  DELETE → immediate, permanent delete (blob + metadata). No trash.
 *
 * The asset is always looked up under the CALLER's workspace subcollection,
 * so an id belonging to another distributor answers 404, never its data.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

type Ctx = { params: Promise<{ id: string }> }

async function resolve(request: Request, ctx: Ctx, requestedWs: unknown) {
  const auth = await authorizeImages(request, requestedWs)
  if (!auth.ok) return { ok: false as const, response: auth.response }
  const { id } = await ctx.params
  if (!isSafeId(id)) return { ok: false as const, response: NextResponse.json({ error: "invalid_id" }, { status: 400 }) }
  return { ok: true as const, workspaceId: auth.workspaceId, id }
}

export async function GET(request: Request, ctx: Ctx) {
  const r = await resolve(request, ctx, new URL(request.url).searchParams.get("workspaceId"))
  if (!r.ok) return r.response
  const found = await getAsset(r.workspaceId, r.id)
  if (!found || found.doc.kind === "reference") return NextResponse.json({ error: "not_found" }, { status: 404 })
  const view = found.doc.status === "processing"
    ? await refreshJob(r.workspaceId, r.id)
    : toView(found.id, found.doc)
  if (!view) return NextResponse.json({ error: "not_found" }, { status: 404 })
  return NextResponse.json({ ok: true, asset: view }, { headers: { "Cache-Control": "no-store" } })
}

export async function PATCH(request: Request, ctx: Ctx) {
  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 })
  }
  const r = await resolve(request, ctx, body.workspaceId)
  if (!r.ok) return r.response

  if (typeof body.favorite === "boolean") {
    const res = await setFavorite(r.workspaceId, r.id, body.favorite)
    if (!res.ok) return NextResponse.json({ error: res.reason }, { status: statusFor(res.reason) })
    return NextResponse.json({ ok: true, asset: res.view })
  }
  if (body.keepAsProduct === true) {
    const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) || null : null
    const res = await keepAsProduct(r.workspaceId, r.id, label)
    if (!res.ok) return NextResponse.json({ error: res.reason }, { status: statusFor(res.reason) })
    const found = await getAsset(r.workspaceId, r.id)
    return NextResponse.json({ ok: true, asset: found ? toView(found.id, found.doc) : null })
  }
  return NextResponse.json({ error: "invalid_body" }, { status: 400 })
}

export async function DELETE(request: Request, ctx: Ctx) {
  const r = await resolve(request, ctx, new URL(request.url).searchParams.get("workspaceId"))
  if (!r.ok) return r.response
  const res = await deleteAsset(r.workspaceId, r.id)
  if (!res.ok) return NextResponse.json({ error: res.reason }, { status: statusFor(res.reason) })
  return NextResponse.json({ ok: true })
}

function statusFor(reason: string): number {
  if (reason === "not_found") return 404
  if (reason === "favorites_limit" || reason === "products_limit" || reason === "storage_limit") return 409
  if (reason === "processing" || reason === "not_favoritable" || reason === "not_a_reference") return 409
  if (reason === "storage_failed") return 502
  return 400
}
