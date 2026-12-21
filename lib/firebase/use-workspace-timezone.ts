"use client"

import { useWorkspace } from "@/lib/firebase/workspace-context"
import { zonaValida } from "@/lib/workspace-time"

/**
 * Zona horaria configurada de un workspace (Configuración › Workspace), o
 * null si no tiene. Sin `workspaceId` usa el workspace activo. Lo lee de los
 * workspaces que la persona ya tiene cargados (super admin: todos; miembro: el
 * suyo), así que no abre ninguna consulta nueva.
 */
export function useWorkspaceTimezone(workspaceId?: string | null): string | null {
  const { workspaces, currentWorkspace } = useWorkspace()
  const id = workspaceId ?? currentWorkspace?.id ?? null
  if (!id) return null
  const ws = workspaces.find((w) => w.id === id) ?? (currentWorkspace?.id === id ? currentWorkspace : null)
  return zonaValida(ws?.timezone)
}
