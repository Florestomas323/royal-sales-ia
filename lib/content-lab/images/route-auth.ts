import { NextResponse } from "next/server"
import { authenticateRequest, canAccessWorkspace, type ServerUser } from "@/lib/firebase/server-auth"
import { isSafeId } from "./policy"
import type { UserRole } from "@/types"

/**
 * Shared authorisation for every Content Lab image route — SERVER ONLY.
 *
 *  - The caller is identified by a Firebase ID token (Authorization: Bearer).
 *  - Only super_admin, client_admin (Distribuidor) and manager (Asistente)
 *    reach images, exactly like text generation. sales_rep and viewer: 403.
 *  - The workspace comes from `memberships/{uid}`. A client_admin or manager
 *    is ALWAYS bound to their own workspace, whatever the request says. Only
 *    super_admin names one explicitly, and it must be a well-formed id.
 */
export const IMAGE_ROLES: UserRole[] = ["super_admin", "client_admin", "manager"]

export type ImageAuth =
  | { ok: true; user: ServerUser; workspaceId: string }
  | { ok: false; response: NextResponse }

export async function authorizeImages(request: Request, requestedWorkspaceId: unknown): Promise<ImageAuth> {
  const auth = await authenticateRequest(request)
  if (!auth.ok) return { ok: false, response: NextResponse.json({ error: auth.error }, { status: auth.status }) }
  const role = auth.user.membership.role
  if (!IMAGE_ROLES.includes(role)) {
    return { ok: false, response: NextResponse.json({ error: "forbidden" }, { status: 403 }) }
  }
  const isSuperAdmin = role === "super_admin"
  const requested = typeof requestedWorkspaceId === "string" ? requestedWorkspaceId.trim().slice(0, 128) : ""
  const workspaceId = isSuperAdmin ? requested : auth.user.membership.workspaceId ?? ""
  if (!workspaceId) {
    return {
      ok: false,
      response: NextResponse.json({ error: isSuperAdmin ? "workspace_required" : "no_workspace" }, { status: 400 }),
    }
  }
  if (!isSafeId(workspaceId)) {
    return { ok: false, response: NextResponse.json({ error: "invalid_workspace" }, { status: 400 }) }
  }
  if (!canAccessWorkspace(auth.user, workspaceId, true)) {
    return { ok: false, response: NextResponse.json({ error: "forbidden" }, { status: 403 }) }
  }
  return { ok: true, user: auth.user, workspaceId }
}
