import { NextResponse } from "next/server"
import { authenticateRequest } from "@/lib/firebase/server-auth"
import { getAdminDb, isAdminNotConfigured } from "@/lib/firebase/admin"
import { sendEmail } from "@/lib/email/send"
import { decideResend, invitationEmail, type InvitationProfile } from "@/lib/team-invitation"

export const runtime = "nodejs"

/**
 * POST /api/team/invitation  { userId }  →  { ok, sent, reason? }
 *
 * Sends (on invite) or re-sends the invitation email of a PENDING member (`users/{userId}` with
 * status "invited" and no authUid). The browser cannot send email — the
 * provider key is a server secret — so the Team screen calls this.
 *
 * Authorisation is decided from the caller's MEMBERSHIP (server-auth) and the
 * profile re-read here, never from the body: only the super admin or a
 * Distribuidor/Asistente of the profile's own workspace passes. Nothing is
 * written; the email grants no access by itself (see lib/team-invitation.ts).
 */
export async function POST(request: Request) {
  const auth = await authenticateRequest(request)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  let body: { userId?: unknown }
  try { body = await request.json() } catch { return NextResponse.json({ error: "invalid_body" }, { status: 400 }) }
  const userId = typeof body.userId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(body.userId) ? body.userId : ""
  if (!userId) return NextResponse.json({ error: "missing_user" }, { status: 400 })

  try {
    const db = getAdminDb()
    const snap = await db.collection("users").doc(userId).get()
    if (!snap.exists) return NextResponse.json({ error: "not_found" }, { status: 404 })
    const data = snap.data() as Partial<InvitationProfile>
    const profile: InvitationProfile = {
      workspaceId: String(data.workspaceId ?? ""),
      email: String(data.email ?? ""),
      name: String(data.name ?? ""),
      role: data.role as InvitationProfile["role"],
      status: data.status as InvitationProfile["status"],
      authUid: data.authUid ?? null,
    }
    const decision = decideResend(
      { role: auth.user.membership.role, workspaceId: auth.user.membership.workspaceId },
      profile,
    )
    if (!decision.ok) return NextResponse.json({ error: decision.error }, { status: decision.status })
    if (!profile.email) return NextResponse.json({ error: "no_email" }, { status: 409 })

    const ws = await db.collection("workspaces").doc(profile.workspaceId).get()
    const workspaceName = String((ws.data() as { name?: string } | undefined)?.name ?? "Royal Sales IA")
    const mail = invitationEmail({
      name: profile.name,
      email: profile.email,
      role: profile.role,
      workspaceName,
      appUrl: process.env.APP_URL || new URL(request.url).origin,
    })
    const result = await sendEmail({ to: [profile.email], ...mail })
    // Never the address in logs. The provider's message id is what lets a
    // send be traced in Resend (accepted ≠ delivered: delivery, bounces and
    // spam placement are only visible there).
    console.log("[team/invitation] send", JSON.stringify({
      workspaceId: profile.workspaceId,
      userId,
      sent: result.sent,
      reason: result.reason ?? null,
      providerId: result.id ?? null,
    }))
    return NextResponse.json({
      ok: true,
      sent: result.sent,
      ...(result.reason ? { reason: result.reason } : {}),
      ...(result.id ? { providerId: result.id } : {}),
    })
  } catch (err) {
    if (isAdminNotConfigured(err)) return NextResponse.json({ error: "server_not_configured" }, { status: 503 })
    console.error("[team/invitation]", err)
    return NextResponse.json({ error: "internal" }, { status: 500 })
  }
}
