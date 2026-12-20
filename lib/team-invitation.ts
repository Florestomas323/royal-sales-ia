import { ROLE_LABELS } from "@/lib/constants"
import type { MemberStatus, UserRole } from "@/types"

/**
 * Pure logic for re-sending a team invitation. No I/O: the route reads the
 * documents, this decides and builds the email, the tests run it as is.
 *
 * There is no invitation token. An invitation IS the unclaimed `users`
 * profile: the person opens the login, signs up with that exact email, and
 * the claim flow links them (lib/firebase/membership.ts). So "re-sending" is
 * telling them again where to go and which email to use — nothing in the
 * email grants access by itself.
 */

export interface InvitationProfile {
  workspaceId: string
  email: string
  name: string
  role: UserRole
  status: MemberStatus
  authUid: string | null
}

export interface InvitationCaller {
  role: UserRole
  /** Null for the super admin, who has no workspace of their own. */
  workspaceId: string | null
}

export type ResendDecision =
  | { ok: true }
  | { ok: false; status: 403 | 409; error: "forbidden" | "not_pending" }

/**
 * Same permission as revoking or inviting: the super admin anywhere, the
 * Distribuidor or Asistente of THAT workspace. Telemarketing never.
 */
export function canManageInvitations(caller: InvitationCaller, workspaceId: string): boolean {
  if (caller.role === "super_admin") return true
  return (caller.role === "client_admin" || caller.role === "manager") && caller.workspaceId === workspaceId
}

export function decideResend(caller: InvitationCaller, profile: InvitationProfile): ResendDecision {
  if (!canManageInvitations(caller, profile.workspaceId)) return { ok: false, status: 403, error: "forbidden" }
  // A revoked (inactive) or already claimed profile is not a pending invitation.
  if (profile.status !== "invited" || profile.authUid !== null) return { ok: false, status: 409, error: "not_pending" }
  return { ok: true }
}

const esc = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c)

export function invitationEmail(input: {
  name: string
  email: string
  role: UserRole
  workspaceName: string
  appUrl: string
}): { subject: string; text: string; html: string } {
  const loginUrl = `${input.appUrl.replace(/\/+$/, "")}/login`
  const role = ROLE_LABELS[input.role] ?? input.role
  const greeting = input.name.trim() ? `Hola ${input.name.trim()},` : "Hola,"
  const subject = `Tu invitación a Royal Sales IA — ${input.workspaceName}`
  const text = [
    greeting,
    "",
    `Te invitaron al equipo de ${input.workspaceName} en Royal Sales IA como ${role}.`,
    "",
    `Para entrar, abre ${loginUrl}, pulsa «Activar invitación» y escribe este mismo correo: ${input.email}`,
    "Después crea tu contraseña (o entra con Google usando ese correo).",
    "",
    "Si no esperabas esta invitación, ignora este mensaje.",
  ].join("\n")
  const html = `<p>${esc(greeting)}</p>
<p>Te invitaron al equipo de <strong>${esc(input.workspaceName)}</strong> en Royal Sales IA como <strong>${esc(role)}</strong>.</p>
<p>Para entrar, abre <a href="${esc(loginUrl)}">${esc(loginUrl)}</a>, pulsa <strong>«Activar invitación»</strong> y escribe este mismo correo: <strong>${esc(input.email)}</strong>. Después crea tu contraseña (o entra con Google usando ese correo).</p>
<p style="color:#666">Si no esperabas esta invitación, ignora este mensaje.</p>`
  return { subject, text, html }
}
