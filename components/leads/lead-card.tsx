"use client"

import { useRef } from "react"
import { toast } from "sonner"
import { Archive, Building2, MessageCircle, Phone } from "lucide-react"
import type { Appointment, Lead, User } from "@/types"
import { StageBadge } from "@/components/shared/score-badge"
import { PriorityChip } from "@/components/leads/priority-chip"
import { LeadQuickActions } from "@/components/leads/lead-quick-actions"
import type { LeadPriority } from "@/lib/lead-priority"
import { PlatformMark } from "@/components/shared/platform-badge"
import { LeadTypeBadge } from "@/components/shared/lead-type-badge"
import { Badge } from "@/components/ui/badge"
import { PLATFORM_LABELS } from "@/lib/constants"
import { displayStage, isActiveLead, leadAmount, leadTypeOf, telHref, whatsappHref, whatsappOpener } from "@/lib/leads"
import { formatCurrency, formatRelativeTime, initials } from "@/lib/format"
import { recordContact } from "@/lib/firebase/leads"
import { useWorkspace } from "@/lib/firebase/workspace-context"
import { describeError } from "@/lib/firebase/errors"
import { t } from "@/lib/i18n"
import { cn } from "@/lib/utils"

/**
 * Mobile / narrow-screen representation of a lead. Shows everything the table
 * shows on desktop — nothing is hidden — in the priority order that matters
 * on a phone: name, phone, source, stage, score, owner. Quick actions open the
 * dialer / WhatsApp directly; tapping the card opens the detail sheet.
 */
export function LeadCard({
  lead,
  owner,
  showType,
  workspaceName,
  onOpen,
  priority,
  now,
  resultAppointment,
}: {
  lead: Lead
  owner: User | undefined
  showType: boolean
  /** Shown only when a super admin is viewing several workspaces at once. */
  workspaceName?: string
  onOpen: (lead: Lead) => void
  /** Position in the work queue (lib/lead-priority.ts), derived by the list. */
  priority: LeadPriority
  now: number
  /** Meeting that already started, target of "Fue cita". */
  resultAppointment?: Appointment
}) {
  const { membership, role } = useWorkspace()
  const contacting = useRef(false)
  const type = leadTypeOf(lead)
  const tel = telHref(lead.phone)
  /** Tapping the card still opens the read-only sheet; only actions are off. */
  const archived = !isActiveLead(lead)

  /** Same contract as the detail sheet: record without blocking navigation. */
  function handleContact(kind: "whatsapp" | "call") {
    // A lead in the trash records nothing: the buttons below are already
    // inert, and this guards a stale click or a lead archived elsewhere.
    if (!isActiveLead(lead)) return
    if (!membership?.userId || !role || contacting.current) return
    contacting.current = true
    void recordContact(lead, kind, { userId: membership.userId, role })
      .catch((err) => toast.error(t.leads.detail.contactError, { description: describeError(err).message }))
      .finally(() => {
        contacting.current = false
      })
  }
  // Opener differs for a customer and a candidate, and uses the real owner name when there is one.
  const wa = whatsappHref(lead.phone, whatsappOpener(lead, owner?.name))

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpen(lead)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onOpen(lead)
        }
      }}
      aria-label={`${t.leads.detail.openLead}: ${lead.name}`}
      className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4 text-left transition-colors active:bg-muted/60", lead.archived && "opacity-70")}
    >
      {/* Nombre + qué hacer ahora (acción, o temperatura derivada en "En trabajo") */}
      <div className="flex flex-col gap-1.5">
        <div className="min-w-0">
          <p className="truncate text-base font-medium">{lead.name}</p>
          <p className="text-sm text-muted-foreground">
            {lead.phone || t.leads.detail.noPhone}
          </p>
        </div>
        <PriorityChip priority={priority} now={now} />
      </div>

      {/* Fuente + tipo + etapa */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <PlatformMark platform={lead.source} />
          {PLATFORM_LABELS[lead.source]}
        </span>
        {showType && <LeadTypeBadge type={type} />}
        <StageBadge stage={displayStage(lead)} />
        {lead.archived && (
          <Badge variant="secondary" className="gap-1 text-[10px]">
            <Archive className="size-3" />
            {t.leads.detail.archived}
          </Badge>
        )}
      </div>

      {workspaceName && (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Building2 className="size-3" />
          <span className="truncate">{workspaceName}</span>
        </span>
      )}

      {/* Responsable, valor, fecha */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {owner ? (
          <span className="flex items-center gap-1.5">
            <span
              className="flex size-5 items-center justify-center rounded-full text-[10px] font-semibold text-white"
              style={{ backgroundColor: owner.avatarColor }}
            >
              {initials(owner.name)}
            </span>
            {owner.name.split(" ")[0]}
          </span>
        ) : (
          <span>{t.common.unassigned}</span>
        )}
        {type === "sales" && (() => {
          // Money appears ONLY once there is a real, closed sale. An open
          // lead shows no estimate: a potential value is a guess, and showing
          // it next to real revenue made the two look equally solid.
          const value = leadAmount(lead)
          if (!value.closed) return null
          return value.legacyWonWithoutAmount ? (
            <span title={t.leads.detail.noAmount}>{t.leads.detail.noAmountShort}</span>
          ) : (
            <span className="font-medium tabular-nums text-foreground" title={t.leads.detail.closedAmount}>
              {formatCurrency(value.amount ?? 0)}
            </span>
          )
        })()}
        <span className="ml-auto">{formatRelativeTime(lead.createdAt)}</span>
      </div>

      {/* Acciones rápidas — enlaces reales, no botones decorativos */}
      <div className="grid grid-cols-2 gap-2">
        <QuickAction
          href={archived ? null : wa}
          disabledReason={archived ? t.leads.detail.archivedReadOnly : undefined}
          icon={MessageCircle}
          label={t.leads.detail.whatsapp}
          primary
          onActivate={() => handleContact("whatsapp")}
        />
        <QuickAction
          href={archived ? null : tel}
          disabledReason={archived ? t.leads.detail.archivedReadOnly : undefined}
          icon={Phone}
          label={t.leads.detail.call}
          onActivate={() => handleContact("call")}
        />
      </div>
      <LeadQuickActions lead={lead} priority={priority} resultAppointment={resultAppointment} />
    </div>
  )
}

function QuickAction({
  href,
  icon: Icon,
  label,
  primary = false,
  onActivate,
  disabledReason,
}: {
  href: string | null
  icon: typeof Phone
  label: string
  primary?: boolean
  onActivate?: () => void
  /** Shown instead of "no phone" when the action is off for another reason. */
  disabledReason?: string
}) {
  const base =
    "flex h-11 items-center justify-center gap-1.5 rounded-lg text-sm font-medium transition-colors"
  if (!href) {
    return (
      <span
        aria-disabled="true"
        title={disabledReason ?? t.leads.detail.noPhone}
        className={cn(base, "cursor-not-allowed border border-dashed text-muted-foreground/60")}
      >
        <Icon className="size-4" />
        {label}
      </span>
    )
  }
  return (
    <a
      href={href}
      target={href.startsWith("http") ? "_blank" : undefined}
      rel={href.startsWith("http") ? "noopener noreferrer" : undefined}
      onClick={(e) => {
        e.stopPropagation()
        onActivate?.()
      }}
      className={cn(
        base,
        primary
          ? "bg-primary text-primary-foreground active:bg-primary/90"
          : "border bg-background active:bg-muted",
      )}
    >
      <Icon className="size-4" />
      {label}
    </a>
  )
}
