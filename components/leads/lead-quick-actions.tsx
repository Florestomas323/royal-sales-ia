"use client"

import { useRef, useState } from "react"
import { toast } from "sonner"
import { BellOff, CalendarCheck, Clock, PhoneCall } from "lucide-react"
import type { Appointment, Lead } from "@/types"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { recordContact, setNextFollowUp } from "@/lib/firebase/leads"
import { setAppointmentStatus } from "@/lib/firebase/appointments"
import { useWorkspace } from "@/lib/firebase/workspace-context"
import { describeError } from "@/lib/firebase/errors"
import { canManageAppointment } from "@/lib/appointments"
import { formatPriorityWhen, HOUR_MS, type LeadPriority } from "@/lib/lead-priority"
import { t } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const q = t.leads.quick

/** 10:00 local, `days` from today. */
function atTenLocal(days: number, now = Date.now()): string {
  const d = new Date(now)
  d.setDate(d.getDate() + days)
  d.setHours(10, 0, 0, 0)
  return d.toISOString()
}

/**
 * "Ya llamé" · "Llamar después" · "Fue cita" — one tap from the list.
 *
 * Every write goes through a helper that already exists and that the
 * Security Rules already accept; nothing here widens what a role may do:
 *  - Ya llamé       → recordContact(lead, "call"): `lastContactAt` + `call` activity.
 *  - Llamar después → setNextFollowUp(): only `nextFollowUpAt`.
 *  - Fue cita       → setAppointmentStatus(id, "completed"), only for a meeting
 *                     that already started and that this person may manage.
 * A viewer, a closed lead or a lead in the trash shows nothing. A rep only
 * sees the buttons on leads assigned to them, which is what the Rules allow.
 */
export function LeadQuickActions({
  lead,
  priority,
  resultAppointment,
  className,
}: {
  lead: Lead
  priority: LeadPriority
  /** The open meeting that already started (priority.resultAppointmentId), if loaded. */
  resultAppointment?: Appointment
  className?: string
}) {
  const { membership, role, isSuperAdmin, workspaceId } = useWorkspace()
  const busy = useRef(false)
  const [pending, setPending] = useState(false)

  const userId = membership?.userId ?? null
  const canWriteLead =
    !!role &&
    !!userId &&
    priority.block !== 7 &&
    (isSuperAdmin ||
      role === "client_admin" ||
      role === "manager" ||
      (role === "sales_rep" && lead.assignedToId === userId))
  const canMarkMeeting =
    !!resultAppointment &&
    resultAppointment.status === "scheduled" &&
    canManageAppointment({ role, userId, workspaceId, isSuperAdmin }, resultAppointment)

  if (!canWriteLead && !canMarkMeeting) return null

  async function run(action: () => Promise<void>, ok: string, fail: string) {
    if (busy.current) return
    busy.current = true
    setPending(true)
    try {
      await action()
      toast.success(ok)
    } catch (err) {
      toast.error(fail, { description: describeError(err).message })
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  function remindAt(iso: string | null) {
    void run(
      () => setNextFollowUp(lead, iso),
      iso ? q.laterDone(formatPriorityWhen(Date.parse(iso), Date.now())) : q.laterCleared,
      q.laterError,
    )
  }

  const btn = "h-11 flex-1 gap-1.5 text-sm sm:h-8 sm:flex-none sm:text-xs"

  return (
    // The card and the table row open the lead on click/Enter: nothing in
    // here may reach them, including clicks on the menu (it renders in a
    // portal, but React events still bubble through the component tree).
    <div
      className={cn("flex flex-wrap items-center gap-2", className)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {canMarkMeeting && resultAppointment && (
        <Button
          variant="default"
          size="sm"
          className={btn}
          disabled={pending}
          onClick={() =>
            void run(
              () =>
                setAppointmentStatus(
                  resultAppointment.id,
                  "completed",
                  userId && role ? { userId, role } : undefined,
                ),
              q.wasAppointmentDone,
              q.wasAppointmentError,
            )
          }
        >
          <CalendarCheck data-icon="inline-start" />
          {q.wasAppointment}
        </Button>
      )}
      {canWriteLead && (
        <>
          <Button
            variant="outline"
            size="sm"
            className={btn}
            disabled={pending}
            onClick={() =>
              void run(
                () => recordContact(lead, "call", { userId: userId!, role: role! }),
                q.calledDone,
                t.leads.detail.contactError,
              )
            }
          >
            <PhoneCall data-icon="inline-start" />
            {q.called}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="outline" size="sm" className={btn} disabled={pending} />}
            >
              <Clock data-icon="inline-start" />
              {q.later}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuItem onClick={() => remindAt(new Date(Date.now() + 2 * HOUR_MS).toISOString())}>
                {q.laterIn2h}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => remindAt(atTenLocal(1))}>{q.laterTomorrow}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => remindAt(atTenLocal(3))}>{q.laterIn3Days}</DropdownMenuItem>
              {lead.nextFollowUpAt && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => remindAt(null)}>
                    <BellOff />
                    {q.laterClear}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </div>
  )
}
