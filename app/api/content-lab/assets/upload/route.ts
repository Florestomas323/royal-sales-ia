import { NextResponse } from "next/server"
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client"
import { authorizeImages } from "@/lib/content-lab/images/route-auth"
import { REFERENCE_CONTENT_TYPES, REFERENCE_MAX_BYTES, REFERENCE_UPLOAD_TTL_DAYS, referencePrefix } from "@/lib/content-lab/images/policy"

/**
 * POST /api/content-lab/assets/upload — issues a ONE-FILE client token so the
 * browser uploads a reference (≤ 10 MB) straight to PRIVATE Vercel Blob.
 * A Vercel Function body is capped at 4.5 MB, so the file cannot pass
 * through our server; the token is what keeps the upload under control:
 *
 *  - only an authenticated super_admin / client_admin / manager gets one;
 *  - the pathname must sit under content-lab/{own workspace}/references/;
 *  - JPEG, PNG or WebP only, 10 MB max, random suffix, no overwrite;
 *  - native TTL of 2 days, so an upload that is never used deletes itself;
 *  - the token is valid for 10 minutes.
 *
 * Only `blob.generate-client-token` is accepted. No completion callback is
 * configured: after the upload the browser calls /assets/references, where
 * the server re-reads the blob's real size and type with head().
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  let body: HandleUploadBody
  try {
    body = (await request.json()) as HandleUploadBody
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 })
  }
  if (!body || body.type !== "blob.generate-client-token") {
    return NextResponse.json({ error: "unsupported_event" }, { status: 400 })
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return NextResponse.json({ error: "storage_not_configured" }, { status: 503 })
  }

  let requestedWs: unknown = undefined
  try {
    const payload = body.payload.clientPayload ? (JSON.parse(body.payload.clientPayload) as { workspaceId?: unknown }) : {}
    requestedWs = payload.workspaceId
  } catch {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 })
  }
  const auth = await authorizeImages(request, requestedWs)
  if (!auth.ok) return auth.response
  const prefix = referencePrefix(auth.workspaceId)

  const pathname = body.payload.pathname
  if (
    typeof pathname !== "string" ||
    !pathname.startsWith(prefix) ||
    pathname.includes("..") ||
    pathname.length > 200 ||
    !/^[A-Za-z0-9/_.-]+$/.test(pathname) ||
    !/\.(jpe?g|png|webp)$/i.test(pathname) ||
    body.payload.multipart
  ) {
    return NextResponse.json({ error: "invalid_pathname" }, { status: 400 })
  }

  try {
    const result = await handleUpload({
      request,
      body,
      onBeforeGenerateToken: async () => ({
        allowedContentTypes: [...REFERENCE_CONTENT_TYPES],
        maximumSizeInBytes: REFERENCE_MAX_BYTES,
        addRandomSuffix: true,
        allowOverwrite: false,
        ttlDays: REFERENCE_UPLOAD_TTL_DAYS,
        validUntil: Date.now() + 10 * 60_000,
      }),
    })
    return NextResponse.json(result)
  } catch (err) {
    console.error("[content-upload] token failed:", err instanceof Error ? err.message : "unknown")
    return NextResponse.json({ error: "upload_token_failed" }, { status: 500 })
  }
}
