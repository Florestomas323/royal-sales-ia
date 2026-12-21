"use client"

import { useWorkspaceTimezone } from "@/lib/firebase/use-workspace-timezone"
import { FORMATO_CITA, horaDeWorkspace } from "@/lib/workspace-time"

/**
 * Hora de una cita en la zona configurada de SU workspace (no la del
 * dispositivo), con la zona al lado y la equivalencia en la zona de quien mira
 * cuando difiere. Sin zona configurada se ve como antes (dispositivo).
 */
export function HoraCita({
  iso,
  workspaceId,
  formato = FORMATO_CITA,
}: {
  iso: string | null | undefined
  workspaceId: string | null | undefined
  formato?: Intl.DateTimeFormatOptions
}) {
  const zona = useWorkspaceTimezone(workspaceId)
  const h = horaDeWorkspace(iso, zona, undefined, formato)
  const extra = [h.zona, h.equivalencia].filter(Boolean).join(" · ")
  return (
    <span>
      {h.texto}
      {extra ? <span className="text-muted-foreground/80"> · {extra}</span> : null}
    </span>
  )
}
