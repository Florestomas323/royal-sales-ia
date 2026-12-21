"use client"

import { useMemo, useState } from "react"
import { CalendarPlus, Search } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { ScheduleDialog, type ScheduleTarget } from "@/components/appointments/schedule-dialog"
import { leadsToBook, type CalendarActor } from "@/lib/appointments"
import { isActiveLead } from "@/lib/leads"
import { LEAD_TYPE_SINGULAR } from "@/lib/constants"
import type { Lead } from "@/types"

/**
 * "Agendar cita" from the Calendar: pick one of the workspace's prospects,
 * then the SAME form the lead sheet uses (ScheduleDialog → POST
 * /api/appointments). The meeting is always linked to the chosen lead, and
 * the server re-checks the role and the workspace.
 */
export function NewAppointment({ leads, actor }: { leads: Lead[]; actor: CalendarActor }) {
  const [picking, setPicking] = useState(false)
  const [search, setSearch] = useState("")
  const [target, setTarget] = useState<ScheduleTarget | null>(null)

  const options = useMemo(
    () => leadsToBook(leads.filter(isActiveLead), actor, search),
    [leads, actor, search],
  )

  function choose(lead: Lead) {
    setPicking(false)
    setSearch("")
    setTarget({
      leadId: lead.id,
      leadName: lead.name,
      workspaceId: lead.workspaceId,
      leadType: lead.leadType ?? "sales",
      assignedToId: lead.assignedToId ?? "",
    })
  }

  return (
    <>
      <Button className="h-11 w-full sm:h-9 sm:w-auto" onClick={() => setPicking(true)}>
        <CalendarPlus className="size-4" data-icon="inline-start" />
        Agendar cita
      </Button>

      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Agendar cita</DialogTitle>
            <DialogDescription>Elige el prospecto. La cita queda vinculada a su ficha.</DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por nombre o teléfono"
              className="h-11 pl-9 text-base sm:h-9 sm:text-sm"
              aria-label="Buscar prospecto"
            />
          </div>
          {options.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {search.trim() ? "Ningún prospecto coincide con la búsqueda." : "No hay prospectos activos para agendar."}
            </p>
          ) : (
            <ul className="flex flex-col divide-y rounded-lg border">
              {options.map((lead) => (
                <li key={lead.id}>
                  <button
                    type="button"
                    onClick={() => choose(lead)}
                    className="flex w-full items-center justify-between gap-3 px-3 py-3 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{lead.name}</span>
                      {lead.phone ? <span className="block text-xs text-muted-foreground">{lead.phone}</span> : null}
                    </span>
                    <Badge variant="secondary" className="shrink-0">{LEAD_TYPE_SINGULAR[lead.leadType ?? "sales"]}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      {target && (
        <ScheduleDialog target={target} open onOpenChange={(open) => !open && setTarget(null)} />
      )}
    </>
  )
}
