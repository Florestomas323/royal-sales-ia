import { del, get, head, list, put, setTtl } from "@vercel/blob"

/**
 * Vercel Blob wrapper — SERVER ONLY. Every blob is PRIVATE.
 *
 * Requires @vercel/blob >= 2.9.0 (native TTL: `ttlDays` on write and
 * `setTtl()` on existing blobs). Credentials come from the private Blob store
 * connected to the Vercel project: BLOB_READ_WRITE_TOKEN (or OIDC with
 * BLOB_STORE_ID). Firebase Storage is NOT used (the project is on Spark).
 *
 * Files never leave through a public URL: the browser receives them only
 * from /api/content-lab/assets/[id]/file, which checks workspace and role.
 */

export function isBlobConfigured(env: Record<string, string | undefined> = process.env): boolean {
  if (env.BLOB_READ_WRITE_TOKEN && env.BLOB_READ_WRITE_TOKEN.trim().length > 0) return true
  return Boolean(env.VERCEL_OIDC_TOKEN && env.BLOB_STORE_ID)
}

export interface StoredBlob {
  pathname: string
  url: string
  contentType: string
  sizeBytes: number
  uploadedAt: string
}

/** Writes a private blob with a native TTL. Overwrite is allowed: the path is deterministic per asset, so a retried finalize is idempotent. */
export async function putPrivate(
  pathname: string,
  bytes: Uint8Array,
  contentType: string,
  ttlDays: number | null,
): Promise<StoredBlob> {
  const result = await put(pathname, Buffer.from(bytes), {
    access: "private",
    contentType,
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 60,
    ...(ttlDays ? { ttlDays } : {}),
  })
  return {
    pathname: result.pathname,
    url: result.url,
    contentType,
    sizeBytes: bytes.byteLength,
    uploadedAt: new Date().toISOString(),
  }
}

export interface BlobInfo {
  pathname: string
  url: string
  contentType: string
  sizeBytes: number
  uploadedAt: string
}

export async function headPrivate(pathname: string): Promise<BlobInfo | null> {
  try {
    const h = await head(pathname)
    return {
      pathname: h.pathname,
      url: h.url,
      contentType: h.contentType,
      sizeBytes: h.size,
      uploadedAt: h.uploadedAt.toISOString(),
    }
  } catch {
    return null
  }
}

export async function readPrivate(pathname: string): Promise<{ stream: ReadableStream<Uint8Array>; contentType: string; size: number } | null> {
  const res = await get(pathname, { access: "private", useCache: false })
  if (!res || res.statusCode !== 200) return null
  return { stream: res.stream, contentType: res.blob.contentType, size: res.blob.size }
}

export async function readPrivateBytes(pathname: string, maxBytes: number): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const res = await readPrivate(pathname)
  if (!res || res.size > maxBytes) return null
  const bytes = new Uint8Array(await new Response(res.stream).arrayBuffer())
  if (bytes.byteLength > maxBytes) return null
  return { bytes, contentType: res.contentType }
}

/** Sets (days) or clears (null) the TTL in place, without re-uploading. */
export async function setBlobTtl(urlOrPathname: string, ttlDays: number | null): Promise<void> {
  await setTtl(urlOrPathname, { ttlDays })
}

/** Every blob URL under a prefix (used to wipe a cancelled workspace). */
export async function listPrivateUrls(prefix: string, maxPages = 50): Promise<string[]> {
  const urls: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < maxPages; page += 1) {
    const res = await list({ prefix, cursor, limit: 1000 })
    for (const b of res.blobs) urls.push(b.url)
    if (!res.hasMore || !res.cursor) break
    cursor = res.cursor
  }
  return urls
}

/** Deletes blobs; a missing blob is not an error (deletion is idempotent). */
export async function deletePrivate(urlsOrPathnames: string[]): Promise<void> {
  const list = urlsOrPathnames.filter((u) => typeof u === "string" && u.length > 0)
  if (list.length === 0) return
  for (let i = 0; i < list.length; i += 500) {
    await del(list.slice(i, i + 500))
  }
}
