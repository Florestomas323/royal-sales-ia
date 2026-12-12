import { NextResponse } from "next/server"
import { getAdminProjectId, isAdminNotConfigured } from "@/lib/firebase/admin"
import { verifyFirebaseIdToken } from "@/lib/firebase/verify-id-token"
import { normalizeLoginEmail, type AttemptStatus } from "@/lib/auth/login-attempts"
import { getLoginStatus, recordLoginFailure, recordLoginSuccess } from "@/lib/auth/login-attempts-server"

/**
 * POST /api/auth/login-attempts
 *
 *   { action: "check",   email }  → is this email locked? attempts left?
 *   { action: "failure", email }  → count one wrong email/password attempt
 *   { action: "success" } + Authorization: Bearer <idToken>
 *                                 → reset the count for the token's email,
 *                                   or answer `locked` (the client signs out)
 *
 * Answer: { locked: true, retryAfterSeconds } | { locked: false, remaining }
 *
 * A completed password reset (password changed after the last counted
 * failure, per Firebase) resets the count and lifts the lock on any action.
 *
 * Public by design (runs before the person has a session), and it answers the
 * same for emails with or without an account, so it reveals nothing about who
 * has one. "success" needs a verified ID token for that same email, so nobody
 * can clear another person's counter.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Per-instance throttle so the endpoint cannot be hammered. */
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = 60
const hits = new Map<string, { count: number; resetAt: number }>()

function throttled(key: string): boolean {
  const now = Date.now()
  const entry = hits.get(key)
  if (!entry || entry.resetAt < now) {
    hits.set(key, { count: 1, resetAt: now + WINDOW_MS })
    return false
  }
  entry.count += 1
  return entry.count > MAX_PER_WINDOW
}

function toBody(status: AttemptStatus) {
  return status.locked
    ? { locked: true, retryAfterSeconds: Math.ceil(status.retryAfterMs / 1000) }
    : { locked: false, remaining: status.remaining }
}

async function emailFromBearer(request: Request): Promise<string | null> {
  const [scheme, idToken] = (request.headers.get("authorization") ?? "").split(" ", 2)
  if (scheme !== "Bearer" || !idToken) return null
  const verified = await verifyFirebaseIdToken(idToken, getAdminProjectId())
  if (!verified.ok) {
    console.warn(`[auth/login-attempts] id token rejected: ${verified.reason}`)
    return null
  }
  return normalizeLoginEmail(verified.token.email)
}

export async function POST(request: Request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown"
  if (throttled(ip)) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 })
  }

  let body: { action?: unknown; email?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 })
  }

  try {
    if (body?.action === "success") {
      const email = await emailFromBearer(request)
      if (!email) return NextResponse.json({ error: "invalid_token" }, { status: 401 })
      return NextResponse.json(toBody(await recordLoginSuccess(email)))
    }

    if (body?.action === "check" || body?.action === "failure") {
      const email = normalizeLoginEmail(body.email)
      if (!email) return NextResponse.json({ error: "invalid_email" }, { status: 400 })
      const status = body.action === "check" ? await getLoginStatus(email) : await recordLoginFailure(email)
      return NextResponse.json(toBody(status))
    }

    return NextResponse.json({ error: "invalid_action" }, { status: 400 })
  } catch (err) {
    if (isAdminNotConfigured(err)) {
      console.error("[auth/login-attempts]", err.message)
      return NextResponse.json({ error: "server_not_configured" }, { status: 503 })
    }
    // Never log the email: only that the lookup failed.
    console.error("[auth/login-attempts] request failed")
    return NextResponse.json({ error: "lookup_failed" }, { status: 500 })
  }
}
