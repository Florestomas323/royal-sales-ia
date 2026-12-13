import { NextResponse } from "next/server"
import { isAdminNotConfigured } from "@/lib/firebase/admin"
import { allow } from "@/lib/website/rate-limit"
import { sendEmail } from "@/lib/email/send"
import { inquiryEmail, notifyRecipients, parseInquiry } from "@/lib/contact/inquiry"
import { hashIp, markEmailResult, saveInquiry } from "@/lib/contact/inquiry-server"

/**
 * POST /api/contact — «Quiero información» on the public login page.
 *
 * Body: { name, phone, email, message?, startedAt, website }
 *   `startedAt` = when the form opened (epoch ms), `website` = honeypot.
 *
 * Public by design: no session, no workspace. It writes ONLY to
 * `contactInquiries` (server-only collection) and never touches leads,
 * users, memberships or invitations.
 *
 * Anti-spam, in order of cost:
 *   1. Same-origin check (a browser on another site cannot post here).
 *   2. Body size cap.
 *   3. Rate limit per IP: 5 per minute per instance (shared helper).
 *   4. Honeypot + minimum fill time + link count → silent success, nothing saved.
 *   5. One document per person; a re-send within 10 minutes sends no email.
 *
 * Email (Resend, existing integration): to CONTACT_NOTIFY_TO, Reply-To the
 * visitor. Best effort: the request is saved even when the email fails.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 8 * 1024
const PER_IP_PER_MINUTE = 5

const json = (body: unknown, status = 200) => NextResponse.json(body, { status })

function log(stage: string, detail: Record<string, unknown> = {}) {
  // Never the name, email, phone or message.
  console.log(`[contact] ${stage}`, JSON.stringify(detail))
}

/** Rejects posts whose Origin is another site. No Origin (curl, old browsers) passes to the next checks. */
function crossSite(request: Request): boolean {
  const origin = request.headers.get("origin")
  if (!origin) return false
  try {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host
    return new URL(origin).host !== host
  } catch {
    return true
  }
}

export async function POST(request: Request) {
  if (crossSite(request)) {
    log("cross_site", { status: 403 })
    return json({ error: "forbidden" }, 403)
  }

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown"
  if (!allow(`contact:${ip}`, PER_IP_PER_MINUTE)) {
    log("rate_limited", { status: 429 })
    return json({ error: "rate_limited" }, 429)
  }

  let raw: string
  try {
    raw = await request.text()
  } catch {
    return json({ error: "invalid_body" }, 400)
  }
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    log("too_large", { status: 413 })
    return json({ error: "too_large" }, 413)
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return json({ error: "invalid_body" }, 400)
  }

  const parsed = parseInquiry(body)
  if (!parsed.ok && "spam" in parsed) {
    // Same answer as a real success: a bot learns nothing. Nothing is saved.
    log("spam_dropped", { reason: parsed.spam })
    return json({ ok: true })
  }
  if (!parsed.ok) {
    log("validation_failed", { fields: parsed.errors.map((e) => `${e.field}:${e.reason}`), status: 400 })
    return json({ error: "validation", details: parsed.errors }, 400)
  }

  const now = new Date().toISOString()
  try {
    const saved = await saveInquiry(parsed.payload, {
      now,
      ipHash: hashIp(ip),
      userAgent: (request.headers.get("user-agent") ?? "").slice(0, 200),
      source: "login_page",
    })
    log("saved", { id: saved.id, isNew: saved.isNew, notify: saved.notify, submissions: saved.submissions })

    if (saved.notify) {
      try {
        const to = notifyRecipients(process.env.CONTACT_NOTIFY_TO)
        const mail = inquiryEmail(parsed.payload, { repeat: !saved.isNew, submissions: saved.submissions, receivedAt: now })
        const result = await sendEmail({ to, ...mail, replyTo: parsed.payload.email })
        await markEmailResult(saved.id, result.sent ? "sent" : result.reason ?? "provider_error")
        if (!result.sent) log("email_not_sent", { id: saved.id, reason: result.reason })
      } catch (err) {
        console.error("[contact] email step failed", err)
        await markEmailResult(saved.id, "provider_error").catch(() => {})
      }
    }
    return json({ ok: true })
  } catch (err) {
    if (isAdminNotConfigured(err)) {
      log("server_not_configured", { status: 503 })
      return json({ error: "server_not_configured" }, 503)
    }
    log("internal_error", { status: 500, message: err instanceof Error ? err.message : String(err) })
    return json({ error: "internal" }, 500)
  }
}
