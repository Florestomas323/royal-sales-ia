import type { UserRole } from "@/types"

/**
 * Who may READ what inside a workspace — single source of truth for every
 * query and server read (mirrors `allow read` in firestore.rules).
 *
 * Decision (Tomas, 2026-12-20, platform-wide — every workspace):
 *
 *   | Rol                          | Lee prospectos/citas/clientes/ventas | Escribe                     |
 *   | ---------------------------- | ------------------------------------ | --------------------------- |
 *   | super_admin                  | todos los workspaces                 | todo                        |
 *   | client_admin (Distribuidor)  | TODO su workspace (sin cambio)       | todo su workspace           |
 *   | manager (Asistente)          | TODO su workspace (sin cambio)       | todo su workspace           |
 *   | sales_rep (Telemarketing)    | TODO su workspace (ANTES: solo asignados) | solo lo asignado a él/ella |
 *   | viewer                       | TODO su workspace (sin cambio)       | nada                        |
 *
 * The assignee (`assignedToId`) is the person RESPONSIBLE for a lead; it no
 * longer limits who may look. Write permissions are untouched (canEditLead,
 * canManageAppointment, the Rules' update branches). Another workspace's data
 * stays out of reach: every query is still pinned to the member's own
 * workspace and the Rules check `myWorkspace() == resource.workspaceId`.
 */
export const WORKSPACE_READ_ROLES: readonly UserRole[] = ["client_admin", "manager", "sales_rep", "viewer"]

/**
 * The `assignedToId` a read query must be narrowed to, or null for the whole
 * workspace. Always null now; kept as a function so no screen re-introduces
 * its own assignment filter.
 */
export function assignedReadFilter(_role: UserRole | null | undefined, _userId?: string | null): string | null {
  return null
}

/** Whether this role reads the whole workspace (aggregates included). */
export function readsWholeWorkspace(role: UserRole | null | undefined): boolean {
  return role === "super_admin" || (!!role && WORKSPACE_READ_ROLES.includes(role))
}

/* ----------------------------------------------- transition (rules publish) */

/**
 * firestore.rules is NOT deployed by Vercel: it is published to Firebase
 * separately. Until the workspace-wide `allow read` is live, a Telemarketing
 * query without `assignedToId` is refused with permission-denied — which
 * would turn today's "0" into an error screen. So a refused workspace-wide
 * read falls back, once, to the old assigned-only shape for that session.
 * After the rules are published this path is never taken.
 */
export function legacyAssignedFilter(role: UserRole | null | undefined, userId: string | null | undefined): string | null {
  return role === "sales_rep" && userId ? userId : null
}

export function isPermissionDenied(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  return code === "permission-denied" || code === "firestore/permission-denied"
}

/**
 * Pure decision used by the hooks: given the role, whether the old rules were
 * already detected, and the error of the last attempt, which filter to use and
 * whether to retry with it.
 */
export function readFilterAfter(
  role: UserRole | null | undefined,
  userId: string | null | undefined,
  legacyDetected: boolean,
): string | null {
  return assignedReadFilter(role, userId) ?? (legacyDetected ? legacyAssignedFilter(role, userId) : null)
}

export function shouldFallBack(
  role: UserRole | null | undefined,
  userId: string | null | undefined,
  legacyDetected: boolean,
  err: unknown,
): boolean {
  return !legacyDetected && isPermissionDenied(err) && legacyAssignedFilter(role, userId) !== null
}
