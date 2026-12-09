import { NextResponse } from "next/server"
import { getAdminApp, getAdminProjectId, isAdminNotConfigured } from "@/lib/firebase/admin"
import { authenticateRequest } from "@/lib/firebase/server-auth"
import { totpStateOf, withTotpEnabled, type ProjectMfaConfig } from "@/lib/auth/mfa"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Super admin only: reads and enables TOTP multi-factor authentication for
 * the Firebase project.
 *
 * Why a route: TOTP has no switch in the Firebase console. Google documents
 * two ways to enable it, the Admin SDK (`firebase-admin/auth`, which cannot
 * load on Vercel — see verify-id-token.ts) or the project-config REST
 * endpoint used here, called with the server's service account
 * (FIREBASE_SERVICE_ACCOUNT_JSON). Nothing else in the config is changed:
 * the current `mfa` object is read first and only the TOTP provider is
 * added or switched on.
 *
 * Prerequisite (owner, in the console): the project must be upgraded to
 * Firebase Authentication with Identity Platform.
 *
 *   GET  → { totp: "ENABLED" | "DISABLED" | null }
 *   POST { enable: true } → enables TOTP, returns the new state
 */

const CONFIG_URL = (projectId: string) =>
  `https://identitytoolkit.googleapis.com/admin/v2/projects/${encodeURIComponent(projectId)}/config`

type GoogleResult = { ok: true; json: { mfa?: ProjectMfaConfig } } | { ok: false; status: number; detail: string }

async function callGoogle(method: "GET" | "PATCH", url: string, body?: unknown): Promise<GoogleResult> {
  const credential = getAdminApp().options.credential
  if (!credential) return { ok: false, status: 503, detail: "no credential" }
  const { access_token } = await credential.getAccessToken()
  const projectId = getAdminProjectId()
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${access_token}`,
      "Content-Type": "application/json",
      "X-Goog-User-Project": projectId,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = (await res.json().catch(() => ({}))) as { mfa?: ProjectMfaConfig; error?: { message?: string; status?: string } }
  if (!res.ok) {
    // Google's message only (no token, no config dump), capped.
    const detail = `${json.error?.status ?? res.status}: ${json.error?.message ?? "sin detalle"}`.slice(0, 300)
    return { ok: false, status: res.status, detail }
  }
  return { ok: true, json }
}

/** Translates a Google failure into a code the screen explains in Spanish. */
function failure(result: Extract<GoogleResult, { ok: false }>) {
  const text = result.detail.toUpperCase()
  if (result.status === 403 || text.includes("PERMISSION_DENIED")) {
    return NextResponse.json({ error: "permission_denied", detail: result.detail }, { status: 502 })
  }
  if (
    text.includes("CONFIGURATION_NOT_FOUND") ||
    text.includes("IDENTITY PLATFORM") ||
    text.includes("UPGRADE") ||
    text.includes("BILLING")
  ) {
    return NextResponse.json({ error: "not_upgraded", detail: result.detail }, { status: 409 })
  }
  return NextResponse.json({ error: "google_error", detail: result.detail }, { status: 502 })
}

async function guard(request: Request): Promise<NextResponse | null> {
  const auth = await authenticateRequest(request)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })
  if (auth.user.membership.role !== "super_admin") {
    return NextResponse.json({ error: "forbidden" }, { status: 403 })
  }
  return null
}

function notConfigured(err: unknown): NextResponse | null {
  if (!isAdminNotConfigured(err)) return null
  console.error("[admin/auth-config]", (err as Error).message)
  return NextResponse.json({ error: "not_configured" }, { status: 503 })
}

export async function GET(request: Request) {
  const denied = await guard(request)
  if (denied) return denied
  try {
    const current = await callGoogle("GET", CONFIG_URL(getAdminProjectId()))
    if (!current.ok) return failure(current)
    return NextResponse.json({ totp: totpStateOf(current.json.mfa) })
  } catch (err) {
    const nc = notConfigured(err)
    if (nc) return nc
    throw err
  }
}

export async function POST(request: Request) {
  const denied = await guard(request)
  if (denied) return denied
  const body = (await request.json().catch(() => ({}))) as { enable?: unknown }
  if (body.enable !== true) return NextResponse.json({ error: "invalid_body" }, { status: 400 })
  try {
    const url = CONFIG_URL(getAdminProjectId())
    const current = await callGoogle("GET", url)
    if (!current.ok) return failure(current)
    const updated = await callGoogle("PATCH", `${url}?updateMask=mfa`, { mfa: withTotpEnabled(current.json.mfa) })
    if (!updated.ok) return failure(updated)
    const totp = totpStateOf(updated.json.mfa)
    console.info(`[admin/auth-config] TOTP ${totp ?? "unknown"} by super admin`)
    return NextResponse.json({ totp })
  } catch (err) {
    const nc = notConfigured(err)
    if (nc) return nc
    throw err
  }
}
