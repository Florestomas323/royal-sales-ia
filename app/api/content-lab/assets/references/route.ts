import { NextResponse } from "next/server"
import { authorizeImages } from "@/lib/content-lab/images/route-auth"
import { registerReference } from "@/lib/content-lab/images/assets"
import { REFERENCE_CONTENT_TYPES, REFERENCE_MAX_BYTES, referencePrefix } from "@/lib/content-lab/images/policy"
import { deletePrivate, headPrivate } from "@/lib/content-lab/images/storage"

/**
 * POST /api/content-lab/assets/references
 * Body: { workspaceId? (super_admin), pathname, saveAsProduct?, label? }
 *
 * Registers a reference the browser just uploaded to private Blob. Nothing
 * the browser says about the file is trusted: the server reads its real size
 * and type with head(), and the pathname must be under the caller's own
 * workspace prefix. A file that breaks a rule is deleted on the spot.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 })
  }
  const auth = await authorizeImages(request, body.workspaceId)
  if (!auth.ok) return auth.response

  const pathname = typeof body.pathname === "string" ? body.pathname : ""
  if (!pathname.startsWith(referencePrefix(auth.workspaceId)) || pathname.includes("..")) {
    return NextResponse.json({ error: "invalid_pathname" }, { status: 400 })
  }
  const info = await headPrivate(pathname)
  if (!info) return NextResponse.json({ error: "not_found" }, { status: 404 })

  const type = info.contentType.split(";")[0].trim().toLowerCase()
  if (!(REFERENCE_CONTENT_TYPES as readonly string[]).includes(type) || info.sizeBytes > REFERENCE_MAX_BYTES || info.sizeBytes <= 0) {
    await deletePrivate([info.url]).catch(() => undefined)
    return NextResponse.json({ error: info.sizeBytes > REFERENCE_MAX_BYTES ? "too_large" : "bad_type" }, { status: 400 })
  }

  const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) || null : null
  const res = await registerReference(
    auth.workspaceId,
    auth.user.membership.userId,
    { ...info, contentType: type },
    { asProduct: body.saveAsProduct === true, label },
  )
  if (!res.ok) {
    // Over the limits: the file must not linger as an unlisted orphan.
    await deletePrivate([info.url]).catch(() => undefined)
    return NextResponse.json({ error: res.reason }, { status: res.reason === "storage_failed" ? 502 : 409 })
  }
  return NextResponse.json({ ok: true, asset: res.view }, { status: 201 })
}
