"use client"

import { CalendarClock } from "lucide-react"
import { AddToCalendar } from "@/components/appointments/add-to-calendar"
import { HoraCita } from "@/components/appointments/hora-cita"
import { FORMATO_CITA_CORTO } from "@/lib/workspace-time"
import { useLeadAppointments } from "@/lib/firebase/appointments"
import { t } from "@/lib/i18n"
import type { Appointment } from "@/types"

const c = t.modules.calendar

/**
 * Compact list of this lead's meetings, inside the detail sheet.
 * `workspaceId` comes from the LEAD itself so the query is scoped exactly as
 * the Security Rules require, whatever workspace the sidebar is showing.
 */
export function LeadAppointments({ leadId, workspaceId }: { leadId: string; workspaceId: string }) {
  const { appointments, loading } = useLeadAppointments(leadId, workspaceId)
  if (loading) return null

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">{c.leadSection.title}</p>
      {appointments.length === 0 ? (
        <p className="text-xs text-muted-foreground">{c.leadSection.empty}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {appointments.map((a: Appointment) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 rounded-lg bg-muted/60 px-3 py-2 text-xs">
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <CalendarClock className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 break-words"><HoraCita iso={a.scheduledAt} workspaceId={workspaceId} formato={FORMATO_CITA_CORTO} /> · {c.types[a.type]}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="text-muted-foreground">{c.status[a.status]}</span>
                {/* Same export as the calendar card: the meeting's real start,
                    duration, address and notes. Reading, never a write. */}
                <AddToCalendar appointment={a} className="h-10 gap-1.5 px-2.5 text-xs sm:h-7" />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
