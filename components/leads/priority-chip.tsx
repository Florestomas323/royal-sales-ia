"use client"

import { CalendarClock, PhoneOff, Sparkles, Clock, RotateCcw } from "lucide-react"
import type { LeadPriority } from "@/lib/lead-priority"
import { describeReasons, priorityLabel } from "@/lib/lead-priority"
import { TEMPERATURE_LABELS, temperatureColor } from "@/lib/constants"
import { t } from "@/lib/i18n"
import { cn } from "@/lib/utils"

/** Tone per block: urgent ones stand out, the rest stays quiet. */
const BLOCK_TONE: Record<LeadPriority["block"], string> = {
  1: "bg-destructive/10 text-destructive",
  2: "bg-primary/10 text-primary",
  3: "bg-warning/15 text-warning",
  4: "bg-muted text-muted-foreground",
  5: "bg-muted text-foreground",
  6: "bg-muted text-muted-foreground",
  7: "bg-muted text-muted-foreground",
}

function iconFor(priority: LeadPriority) {
  switch (priority.action.kind) {
    case "appointment_soon":
    case "appointment_result":
    case "confirm_appointment":
    case "appointment_later":
      return CalendarClock
    case "new":
    case "reactivated":
      return Sparkles
    case "fix_phone":
      return PhoneOff
    case "reschedule":
      return RotateCcw
    default:
      return Clock
  }
}

/**
 * What to do with this lead now. Blocks 1–4 and 6 show an ACTION, never a
 * temperature: a lead that just arrived is "Nuevo · 5 min", not "Frío".
 * Only block 5 ("En trabajo") shows the derived temperature, with its score
 * and reasons in the tooltip.
 */
export function PriorityChip({
  priority,
  now,
  className,
}: {
  priority: LeadPriority
  now: number
  className?: string
}) {
  const label = priorityLabel(priority, now)
  const showTemperature = priority.block === 5 && priority.temperature !== null && priority.score !== null
  if (!label && !showTemperature) return <span className={cn("text-xs text-muted-foreground", className)}>—</span>
  const Icon = iconFor(priority)

  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1.5", className)}>
      {label && (
        <span
          className={cn(
            "inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
            BLOCK_TONE[priority.block],
          )}
          title={t.leads.priority.blockTitles[priority.block]}
        >
          <Icon className="size-3 shrink-0" />
          <span className="truncate">{label}</span>
        </span>
      )}
      {showTemperature && (
        <span
          className="inline-flex items-center gap-1 text-xs font-medium"
          title={t.leads.priority.temperatureTitle(priority.score!, describeReasons(priority.reasons))}
        >
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: temperatureColor(priority.temperature!) }}
            aria-hidden
          />
          {TEMPERATURE_LABELS[priority.temperature!]}
          <span className="tabular-nums text-muted-foreground">{priority.score}</span>
        </span>
      )}
    </span>
  )
}
