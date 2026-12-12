/**
 * Higgsfield API adapter — SERVER ONLY. Native `fetch`, no SDK.
 *
 * Verified against the official docs on 2026-12-12:
 *   Auth          https://docs.higgsfield.ai/docs/authentication.md
 *                 Authorization: Key <KEY_ID>:<KEY_SECRET>
 *   Uploads       https://docs.higgsfield.ai/docs/concepts/file-uploads.md
 *                 POST /files/generate-upload-url {content_type}
 *                   → {public_url, upload_url, upload_headers}
 *                 PUT upload_url with EVERY header in upload_headers and no
 *                 Higgsfield credentials; then pass public_url as input.
 *   Requests      https://docs.higgsfield.ai/docs/concepts/requests.md
 *                 submit → {status, request_id, status_url, cancel_url}
 *                 states queued | in_progress | completed | failed | nsfw | canceled
 *                 completed image → images: [{url}]
 *                 DELETE /requests/{id} removes the finished request's data.
 *   Billing       failed and nsfw requests are not charged.
 *
 * Credentials: HIGGSFIELD_API_KEY = "<KEY_ID>:<KEY_SECRET>" (exactly as the
 * header expects). HF_API_KEY_ID + HF_API_KEY_SECRET are accepted too, as the
 * docs name them. Never NEXT_PUBLIC_, never sent to the browser.
 *
 * Reference images reach Higgsfield ONLY through its own upload mechanism:
 * our server reads the private blob and PUTs the bytes to the presigned
 * upload URL. No Vercel token or private Blob URL is ever handed over.
 */

const API_BASE = "https://api.higgsfield.ai"
const SUBMIT_TIMEOUT_MS = 30_000
/**
 * Generation submits can take longer than 30 s to be acknowledged (seen in
 * production on 2026-12-12). The first attempt waits up to 55 s inside a
 * 120 s function; retries from a poll wait up to 45 s inside a 60 s one.
 */
export const FIRST_SUBMIT_TIMEOUT_MS = 55_000
export const RETRY_SUBMIT_TIMEOUT_MS = 45_000
const STATUS_TIMEOUT_MS = 15_000
const UPLOAD_TIMEOUT_MS = 45_000

export type ProviderState = "queued" | "in_progress" | "completed" | "failed" | "nsfw" | "canceled"

export type HiggsfieldFailure = "not_configured" | "auth" | "rate_limit" | "bad_request" | "server" | "timeout"

export type HfResult<T> = { ok: true; data: T } | { ok: false; kind: HiggsfieldFailure; detail: string }

/**
 * Failures where the request may have reached Higgsfield, or may succeed on a
 * second try. Resending them is SAFE only because every submit carries the
 * same Idempotency-Key (our asset id): per the official docs, a retry with
 * the same key returns the original request instead of creating a new one —
 * so there is never a second generation nor a second charge.
 * auth / bad_request / not_configured will not fix themselves: fail + refund.
 */
export function isRetryableSubmit(kind: HiggsfieldFailure): boolean {
  return kind === "timeout" || kind === "rate_limit" || kind === "server"
}

export interface SubmitResult {
  requestId: string
  statusUrl: string
}

export interface StatusResult {
  state: ProviderState
  imageUrls: string[]
  error: string | null
}

export function readCredentials(env: Record<string, string | undefined> = process.env): string | null {
  const combined = env.HIGGSFIELD_API_KEY?.trim()
  if (combined && /^[^:\s]+:[^\s]+$/.test(combined)) return combined
  const id = env.HF_API_KEY_ID?.trim()
  const secret = env.HF_API_KEY_SECRET?.trim()
  if (id && secret) return `${id}:${secret}`
  return null
}

export function isHiggsfieldConfigured(): boolean {
  return readCredentials() !== null
}

function authHeaders(): Record<string, string> | null {
  const creds = readCredentials()
  return creds ? { Authorization: `Key ${creds}` } : null
}

function classify(status: number): HiggsfieldFailure {
  if (status === 408 || status === 504) return "timeout"
  if (status === 401 || status === 403) return "auth"
  if (status === 429) return "rate_limit"
  if (status >= 400 && status < 500) return "bad_request"
  return "server"
}

async function call(url: string, init: RequestInit, timeoutMs: number): Promise<HfResult<Response>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal, cache: "no-store" })
    return { ok: true, data: res }
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") return { ok: false, kind: "timeout", detail: `timeout ${timeoutMs}ms` }
    return { ok: false, kind: "server", detail: err instanceof Error ? err.message : "network" }
  } finally {
    clearTimeout(timer)
  }
}

/** Only URLs on the official API host are followed with our credentials. */
export function isApiUrl(value: unknown): value is string {
  if (typeof value !== "string") return false
  try {
    const u = new URL(value)
    return u.protocol === "https:" && u.host === "api.higgsfield.ai"
  } catch {
    return false
  }
}

/** Uploads a reference image through Higgsfield's presigned flow. */
export async function uploadReference(bytes: Uint8Array, contentType: string): Promise<HfResult<string>> {
  const auth = authHeaders()
  if (!auth) return { ok: false, kind: "not_configured", detail: "HIGGSFIELD_API_KEY missing" }

  const created = await call(
    `${API_BASE}/files/generate-upload-url`,
    { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ content_type: contentType }) },
    SUBMIT_TIMEOUT_MS,
  )
  if (!created.ok) return created
  if (!created.data.ok) return { ok: false, kind: classify(created.data.status), detail: `upload-url HTTP ${created.data.status}` }
  const body = (await created.data.json().catch(() => ({}))) as {
    public_url?: unknown
    upload_url?: unknown
    upload_headers?: unknown
  }
  if (typeof body.public_url !== "string" || typeof body.upload_url !== "string") {
    return { ok: false, kind: "server", detail: "upload-url response incomplete" }
  }
  const headers: Record<string, string> = {}
  if (body.upload_headers && typeof body.upload_headers === "object") {
    for (const [k, v] of Object.entries(body.upload_headers as Record<string, unknown>)) {
      if (typeof v === "string") headers[k] = v
    }
  }
  if (!headers["Content-Type"] && !headers["content-type"]) headers["Content-Type"] = contentType

  // Presigned storage URL: NO Higgsfield credentials here, as the docs require.
  const put = await call(
    body.upload_url,
    { method: "PUT", headers, body: bytes as unknown as BodyInit },
    UPLOAD_TIMEOUT_MS,
  )
  if (!put.ok) return put
  if (!put.data.ok) return { ok: false, kind: "server", detail: `upload PUT HTTP ${put.data.status}` }
  return { ok: true, data: body.public_url }
}

/** Submits one generation. `idempotencyKey` = our asset id, so a retry is safe. */
export async function submitGeneration(
  modelPath: string,
  input: Record<string, unknown>,
  idempotencyKey: string,
  timeoutMs: number = FIRST_SUBMIT_TIMEOUT_MS,
): Promise<HfResult<SubmitResult>> {
  const auth = authHeaders()
  if (!auth) return { ok: false, kind: "not_configured", detail: "HIGGSFIELD_API_KEY missing" }
  const res = await call(
    `${API_BASE}/${modelPath}`,
    {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(input),
    },
    timeoutMs,
  )
  if (!res.ok) return res
  const body = (await res.data.json().catch(() => ({}))) as { request_id?: unknown; status_url?: unknown }
  if (!res.data.ok) return { ok: false, kind: classify(res.data.status), detail: `submit HTTP ${res.data.status}` }
  if (typeof body.request_id !== "string" || !/^[A-Za-z0-9-]{1,100}$/.test(body.request_id)) {
    return { ok: false, kind: "server", detail: "submit response without request_id" }
  }
  const statusUrl = isApiUrl(body.status_url)
    ? body.status_url
    : `${API_BASE}/requests/${body.request_id}/status`
  return { ok: true, data: { requestId: body.request_id, statusUrl } }
}

const STATES: ProviderState[] = ["queued", "in_progress", "completed", "failed", "nsfw", "canceled"]

export function parseStatus(body: unknown): StatusResult | null {
  if (!body || typeof body !== "object") return null
  const b = body as { status?: unknown; images?: unknown; error?: unknown }
  if (!STATES.includes(b.status as ProviderState)) return null
  const imageUrls: string[] = []
  if (Array.isArray(b.images)) {
    for (const img of b.images) {
      const url = (img as { url?: unknown } | null)?.url
      if (typeof url === "string" && url.startsWith("https://")) imageUrls.push(url)
    }
  }
  return { state: b.status as ProviderState, imageUrls, error: typeof b.error === "string" ? b.error.slice(0, 300) : null }
}

export async function getStatus(statusUrl: string): Promise<HfResult<StatusResult>> {
  const auth = authHeaders()
  if (!auth) return { ok: false, kind: "not_configured", detail: "HIGGSFIELD_API_KEY missing" }
  if (!isApiUrl(statusUrl)) return { ok: false, kind: "bad_request", detail: "status url off-host" }
  const res = await call(statusUrl, { method: "GET", headers: auth }, STATUS_TIMEOUT_MS)
  if (!res.ok) return res
  if (!res.data.ok) return { ok: false, kind: classify(res.data.status), detail: `status HTTP ${res.data.status}` }
  const parsed = parseStatus(await res.data.json().catch(() => null))
  if (!parsed) return { ok: false, kind: "server", detail: "unreadable status" }
  return { ok: true, data: parsed }
}

/** Best effort: removes the finished request's files from Higgsfield. */
export async function deleteRequestData(requestId: string): Promise<boolean> {
  const auth = authHeaders()
  if (!auth || !/^[A-Za-z0-9-]{1,100}$/.test(requestId)) return false
  const res = await call(`${API_BASE}/requests/${requestId}`, { method: "DELETE", headers: auth }, STATUS_TIMEOUT_MS)
  return res.ok && res.data.ok
}

/** Downloads the generated image (https only, size-capped). */
export async function downloadOutput(url: string, maxBytes: number): Promise<HfResult<{ bytes: Uint8Array; contentType: string }>> {
  if (!url.startsWith("https://")) return { ok: false, kind: "bad_request", detail: "non-https output" }
  const res = await call(url, { method: "GET" }, UPLOAD_TIMEOUT_MS)
  if (!res.ok) return res
  if (!res.data.ok) return { ok: false, kind: "server", detail: `download HTTP ${res.data.status}` }
  const declared = Number(res.data.headers.get("content-length") ?? "0")
  if (declared > maxBytes) return { ok: false, kind: "server", detail: "output too large" }
  const buf = new Uint8Array(await res.data.arrayBuffer())
  if (buf.byteLength === 0 || buf.byteLength > maxBytes) return { ok: false, kind: "server", detail: "output size invalid" }
  // The bytes decide, not the header: a non-image is never stored as one.
  const contentType = sniffImageType(buf)
  if (!contentType) return { ok: false, kind: "server", detail: "output is not an image" }
  return { ok: true, data: { bytes: buf, contentType } }
}

/** Magic-number check, so a non-image is never stored as one. */
export function sniffImageType(buf: Uint8Array): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg"
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png"
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) return "image/webp"
  return null
}
