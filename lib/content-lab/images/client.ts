"use client"

import { useEffect, useState } from "react"
import { upload } from "@vercel/blob/client"
import { auth } from "@/lib/firebase/client"
import { REFERENCE_CONTENT_TYPES, REFERENCE_MAX_BYTES, referencePrefix } from "./policy"
import type { ContentAssetView, CreditBalanceView, ImageAspect, StorageStatsView } from "./types"

/**
 * Browser helpers for Content Lab images. Every call carries the Firebase ID
 * token; the server decides the workspace. `workspaceId` is only sent so a
 * super_admin can name the workspace they are looking at — the server ignores
 * it for everyone else.
 */

export interface LibraryResponse {
  assets: ContentAssetView[]
  credits: CreditBalanceView
  storage: StorageStatsView
  models: { id: string; label: string; priceMicros: number }[]
  configured: { provider: boolean; storage: boolean }
}

export class ApiError extends Error {
  constructor(public code: string, public status: number) {
    super(code)
  }
}

async function token(): Promise<string> {
  const user = auth.currentUser
  if (!user) throw new ApiError("missing_token", 401)
  return user.getIdToken()
}

function withWs(path: string, workspaceId: string | null): string {
  if (!workspaceId) return path
  const sep = path.includes("?") ? "&" : "?"
  return `${path}${sep}workspaceId=${encodeURIComponent(workspaceId)}`
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${await token()}` }
  if (init.json !== undefined) headers["Content-Type"] = "application/json"
  const res = await fetch(path, {
    ...init,
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    cache: "no-store",
  })
  const body = (await res.json().catch(() => ({}))) as { error?: string } & T
  if (!res.ok) throw new ApiError(body.error ?? `http_${res.status}`, res.status)
  return body
}

export function fetchLibrary(workspaceId: string | null) {
  return api<LibraryResponse>(withWs("/api/content-lab/assets", workspaceId))
}

export function fetchAsset(id: string, workspaceId: string | null) {
  return api<{ asset: ContentAssetView }>(withWs(`/api/content-lab/assets/${encodeURIComponent(id)}`, workspaceId))
}

export function startGeneration(input: {
  workspaceId: string | null
  prompt: string
  aspect: ImageAspect
  modelId: string
  referenceAssetId: string | null
  saveReference: boolean
  referenceLabel: string
}) {
  return api<{ asset: ContentAssetView | null; referenceSaved: boolean | null; referenceError?: string; submitPending?: boolean }>(
    "/api/content-lab/images",
    { method: "POST", json: { ...input, workspaceId: input.workspaceId ?? "" } },
  )
}

export function patchAsset(id: string, workspaceId: string | null, patch: Record<string, unknown>) {
  return api<{ asset: ContentAssetView | null }>(`/api/content-lab/assets/${encodeURIComponent(id)}`, {
    method: "PATCH",
    json: { ...patch, workspaceId: workspaceId ?? "" },
  })
}

export function removeAsset(id: string, workspaceId: string | null) {
  return api<{ ok: true }>(withWs(`/api/content-lab/assets/${encodeURIComponent(id)}`, workspaceId), { method: "DELETE" })
}

export function topUp(workspaceId: string, credits: number) {
  return api<{ credits: CreditBalanceView }>("/api/content-lab/credits", { method: "POST", json: { workspaceId, credits } })
}

/** Client-side checks mirror the server's; the server re-checks everything. */
export function validateReferenceFile(file: File): "too_large" | "bad_type" | null {
  if (!(REFERENCE_CONTENT_TYPES as readonly string[]).includes(file.type)) return "bad_type"
  if (file.size > REFERENCE_MAX_BYTES) return "too_large"
  return null
}

/**
 * Uploads a reference straight to PRIVATE Vercel Blob with a one-file token
 * from /api/content-lab/assets/upload, then registers it.
 */
export async function uploadReferenceFile(
  file: File,
  workspaceId: string,
  opts: { asProduct: boolean; label: string | null },
): Promise<ContentAssetView> {
  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg"
  const blob = await upload(`${referencePrefix(workspaceId)}ref.${ext}`, file, {
    access: "private",
    contentType: file.type,
    handleUploadUrl: "/api/content-lab/assets/upload",
    headers: { Authorization: `Bearer ${await token()}` },
    clientPayload: JSON.stringify({ workspaceId }),
  })
  const res = await api<{ asset: ContentAssetView }>("/api/content-lab/assets/references", {
    method: "POST",
    json: { workspaceId, pathname: blob.pathname, saveAsProduct: opts.asProduct, label: opts.label },
  })
  return res.asset
}

async function fetchFile(id: string, workspaceId: string | null): Promise<Blob> {
  const res = await fetch(withWs(`/api/content-lab/assets/${encodeURIComponent(id)}/file`, workspaceId), {
    headers: { Authorization: `Bearer ${await token()}` },
  })
  if (!res.ok) throw new ApiError(`http_${res.status}`, res.status)
  return res.blob()
}

/**
 * Private image → object URL. The file endpoint needs the ID token, which an
 * <img src> cannot send, so it is fetched and shown from memory.
 */
export function useAssetObjectUrl(id: string | null, workspaceId: string | null, enabled: boolean): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!id || !enabled) return
    let revoked = false
    let objectUrl: string | null = null
    fetchFile(id, workspaceId)
      .then((blob) => {
        if (revoked) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch(() => setUrl(null))
    return () => {
      revoked = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [id, workspaceId, enabled])
  return url
}

function ratio(aspect: ImageAspect): number {
  const [w, h] = aspect.split(":").map(Number)
  return w / h
}

/** Centre crop in the browser (used for 4:5, generated as 3:4). */
async function cropBlob(blob: Blob, aspect: ImageAspect): Promise<Blob> {
  const bitmap = await createImageBitmap(blob)
  const target = ratio(aspect)
  let w = bitmap.width
  let h = bitmap.height
  if (w / h > target) w = Math.round(h * target)
  else h = Math.round(w / target)
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext("2d")
  if (!ctx) return blob
  ctx.drawImage(bitmap, Math.round((bitmap.width - w) / 2), Math.round((bitmap.height - h) / 2), w, h, 0, 0, w, h)
  bitmap.close()
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? blob), "image/jpeg", 0.92))
}

export async function downloadAsset(asset: ContentAssetView, workspaceId: string | null): Promise<void> {
  let blob = await fetchFile(asset.id, workspaceId)
  if (asset.cropTo) blob = await cropBlob(blob, asset.cropTo)
  const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg"
  const href = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = href
  a.download = `royal-sales-ia-${asset.id}.${ext}`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(href), 10_000)
}
