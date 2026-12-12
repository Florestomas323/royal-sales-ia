import { NextResponse } from "next/server"
import { authorizeImages } from "@/lib/content-lab/images/route-auth"
import { getAsset } from "@/lib/content-lab/images/assets"
import { isSafeId, workspacePrefix } from "@/lib/content-lab/images/policy"
import { readPrivate } from "@/lib/content-lab/images/storage"

/**
 * GET /api/content-lab/assets/[id]/file?workspaceId=…
 *
 * Streams a PRIVATE blob to an authenticated member of the asset's own
 * workspace. The Blob URL never reaches the browser, so there is nothing to
 * share or leak: every view is re-authorised here.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const url = new URL(request.url)
  const auth = await authorizeImages(request, url.searchParams.get("workspaceId"))
  if (!auth.ok) return auth.response
  const { id } = await ctx.params
  if (!isSafeId(id)) return NextResponse.json({ error: "invalid_id" }, { status: 400 })

  const found = await getAsset(auth.workspaceId, id)
  if (!found || found.doc.status !== "ready" || !found.doc.blobPathname) {
    return NextResponse.json({ error: "not_found" }, { status: 404 })
  }
  // Defence in depth: the stored path must live under this workspace's prefix.
  if (!found.doc.blobPathname.startsWith(workspacePrefix(auth.workspaceId))) {
    console.error(`[content-file] pathname outside workspace prefix ws=${auth.workspaceId} id=${id}`)
    return NextResponse.json({ error: "not_found" }, { status: 404 })
  }

  const file = await readPrivate(found.doc.blobPathname)
  if (!file) return NextResponse.json({ error: "not_found" }, { status: 404 })
  const contentType = file.contentType || found.doc.contentType || "application/octet-stream"
  const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg"
  return new Response(file.stream, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(file.size),
      "Cache-Control": "private, max-age=300",
      "Content-Disposition": `inline; filename="royal-sales-ia-${id}.${ext}"`,
      "X-Content-Type-Options": "nosniff",
    },
  })
}
