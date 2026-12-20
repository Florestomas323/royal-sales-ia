"use client"

import { useEffect, useState } from "react"
import { toast } from "sonner"
import { BadgeDollarSign, Phone, Mail, MessageCircle, CalendarPlus, Target, Clock, ArrowRightLeft, Pencil, Archive, ArchiveRestore, ExternalLink } from "lucide-react"
import type { Lead, LeadType, PipelineStage } from "@/types"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { ScrollArea } from "@/components/ui/scroll-area"
import { PlatformBadge } from "@/components/shared/platform-badge"
import { LeadTypeBadge } from "@/components/shared/lead-type-badge"
import { ScoreRing } from "@/components/shared/score-badge"
import { StageBadge } from "@/components/shared/score-badge"
import { TemperatureDot } from "@/components/shared/score-badge"
import { LeadTimeline } from "@/components/leads/lead-timeline"
import { LeadAiAssistant } from "@/components/leads/lead-ai-assistant"
import { ConfirmDialog } from "@/components/shared/confirm-dialog"
import { EditLeadDialog } from "@/components/leads/edit-lead-dialog"
import { CloseSaleDialog } from "@/components/leads/close-sale-dialog"
import { ScheduleDialog } from "@/components/appointments/schedule-dialog"
import { RegisterSaleDialog } from "@/components/sales/register-sale-dialog"
import { canRegisterSale } from "@/lib/sales"
import { MVP_HIDDEN } from "@/components/shell/nav-config"

/** The K sales flow follows the customers screen: hidden together, shown together. */
const SALES_FLOW_ENABLED = !MVP_HIDDEN.has("/customers")
import { LeadAppointments } from "@/components/appointments/lead-appointments"
import { LeadConversation } from "@/components/leads/lead-conversation"
import { telefonoVisible } from "@/lib/chatbot/vinculo"
import { canSchedule } from "@/lib/appointments"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useUsersMap } from "@/lib/firebase/collections"
import { archiveLead, recordContact, restoreLead, updateLead, updateLeadType } from "@/lib/firebase/leads"
import { useLeadActivities, type ActorContext } from "@/lib/firebase/activities"
import { AddNoteForm } from "@/components/leads/add-note-form"
import { useWorkspace } from "@/lib/firebase/workspace-context"
import { describeError } from "@/lib/firebase/errors"
import { LEAD_SCORING_ENABLED, LEAD_TYPE_SINGULAR, PIPELINES, PLATFORM_LABELS, STAGE_LABELS, TEMPERATURE_LABELS } from "@/lib/constants"
import {
  attributionView,
  canDeleteLead,
  canEditLead,
  isActiveLead,
  displayStage,
  leadAmount,
  leadTypeOf,
  requiresClosedValue,
  telHref,
  whatsappHref,
  whatsappOpener,
} from "@/lib/leads"
import { formatCurrency, formatRelativeTime } from "@/lib/format"
import { t } from "@/lib/i18n"
import { cn } from "@/lib/utils"

interface LeadDetailSheetProps {
  lead: Lead | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Wrapper: decides whether there is a lead to show and nothing else.
 *
 * Every hook lives in the inner component, which only ever mounts with a
 * real lead. Doing the `if (!lead)` check here — and NOT between hooks —
 * keeps the hook count identical across renders. The previous shape ran an
 * effect after an early return, which React reports as "Rendered more hooks
 * than during the previous render" the moment a lead is selected.
 */
export function LeadDetailSheet({ lead, open, onOpenChange }: LeadDetailSheetProps) {
  if (!lead) return null
  return <LeadDetailSheetInner lead={lead} open={open} onOpenChange={onOpenChange} />
}

function LeadDetailSheetInner({ lead, open, onOpenChange }: LeadDetailSheetProps & { lead: Lead }) {
  // Owner name must come from the lead's workspace (see useUsersForWorkspace).
  const usersMap = useUsersMap(lead.workspaceId)
  const { isSuperAdmin, workspaces, role, membership, currentUser } = useWorkspace()
  const [changingType, setChangingType] = useState(false)
  const [confirmTypeOpen, setConfirmTypeOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [changingStage, setChangingStage] = useState(false)
  const [closingStage, setClosingStage] = useState<PipelineStage | null>(null)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [saleOpen, setSaleOpen] = useState(false)
  const [contacting, setContacting] = useState(false)
  const { activities, loading: activityLoading, error: activityError } = useLeadActivities(lead.id)
  const rep = usersMap[lead.assignedToId]
  const type = leadTypeOf(lead)
  const isRecruiting = type === "recruiting"
  const canChangeType =
    (isSuperAdmin || role === "client_admin" || role === "manager") && isActiveLead(lead)
  // Mirror of firestore.rules; Firestore remains the authority on every write.
  const editor = {
    role,
    userId: membership?.userId ?? null,
    workspaceId: membership?.workspaceId ?? null,
    isSuperAdmin,
  }
  const canEdit = canEditLead(editor, lead)
  /**
   * A lead in the trash is read-only: view, history, attribution, past
   * appointments and Restaurar. Every operational action below is gated on
   * this, and the handlers guard again so a stale click cannot slip through.
   */
  const archived = !isActiveLead(lead)

  /**
   * The lead can be archived from ANOTHER session while a dialog is open
   * here. Firestore pushes the change, `archived` flips, and every
   * operational dialog closes itself — so nothing that writes stays
   * reachable. Restaurar is not a dialog and keeps working.
   */
  useEffect(() => {
    if (!archived) return
    setEditOpen(false)
    setScheduleOpen(false)
    setSaleOpen(false)
    setClosingStage(null)
  }, [archived])
  // Trash is an admin decision: Telemarketing edits its leads, never removes them.
  const canDelete = canDeleteLead(editor, lead)
  const stageOptions = PIPELINES[type].stages
  const actor: ActorContext | null =
    membership?.userId && role ? { userId: membership.userId, role } : null
  /** Actor names come from the lead's workspace; unresolved ones show a neutral label. */
  const resolveActor = (actorId: string) => usersMap[actorId]?.name
  const workspaceName = workspaces.find((w) => w.id === lead.workspaceId)?.name ?? lead.workspaceId
  const rec = lead.recruiting
  const hasExtraAttribution = Boolean(
    lead.attribution?.utmSource ||
      lead.attribution?.utmMedium ||
      lead.attribution?.utmCampaign ||
      lead.attribution?.landingPage ||
      lead.attribution?.referrer ||
      lead.attribution?.externalCampaignId ||
      lead.attribution?.externalAdId,
  )
  /**
   * What to show under Atribución. Derived from the lead's REAL source and
   * from real external ids — never from the stored `attribution.platform`,
   * which is a redundant copy that old documents may contradict.
   */
  const attribution = attributionView(lead)
  /** Viewer cannot schedule; everybody else with a workspace seat can. */
  const canBook = canSchedule({
    role,
    userId: membership?.userId ?? null,
    workspaceId: membership?.workspaceId ?? null,
    isSuperAdmin,
  })

  const nextType: LeadType = isRecruiting ? "sales" : "recruiting"
  const tel = telHref(lead.phone)
  const wa = whatsappHref(lead.phone, whatsappOpener(lead, rep?.name))

  async function handleStageChange(next: string | null, confirmedValue?: number) {
    if (!lead || !next || next === lead.stage) return
    if (!isActiveLead(lead)) return
    // Closing a sale needs the real amount confirmed first.
    if (requiresClosedValue(lead, next as PipelineStage) && confirmedValue === undefined) {
      setClosingStage(next as PipelineStage)
      return
    }
    setChangingStage(true)
    try {
      // updateLead rejects a stage that does not belong to this lead's pipeline.
      await updateLead(
        lead.id,
        lead,
        { stage: next as PipelineStage, ...(confirmedValue !== undefined ? { closedValue: confirmedValue } : {}) },
        actor ? { actor } : undefined,
      )
      toast.success(t.leads.detail.stageUpdated, { description: STAGE_LABELS[next as PipelineStage] })
      setClosingStage(null)
    } catch (err) {
      toast.error(t.leads.detail.stageError, { description: describeError(err).message })
    } finally {
      setChangingStage(false)
    }
  }

  async function handleArchiveToggle() {
    if (!lead) return
    setArchiving(true)
    try {
      if (!actor) return
      if (lead.archived) {
        await restoreLead(lead, actor)
        toast.success(t.leads.detail.restoredToast)
      } else {
        await archiveLead(lead, actor, currentUser.name)
        toast.success(t.leads.detail.archivedToast)
        onOpenChange(false)
      }
      setArchiveOpen(false)
    } catch (err) {
      toast.error(t.leads.detail.archiveError, { description: describeError(err).message })
    } finally {
      setArchiving(false)
    }
  }

  /**
   * Records the contact attempt without blocking navigation: the button is a
   * real <a>, so iOS opens WhatsApp / the dialer natively on tap while the
   * batch (activity + lastContactAt) commits in the background. Opening the
   * app is not proof of delivery, hence "iniciado".
   */
  function handleContact(kind: "whatsapp" | "call") {
    if (!lead || !isActiveLead(lead)) return
    if (!lead || !actor || contacting) return // double-tap guard
    setContacting(true)
    void recordContact(lead, kind, actor)
      .catch((err) => toast.error(t.leads.detail.contactError, { description: describeError(err).message }))
      .finally(() => setContacting(false))
  }

  async function handleChangeType() {
    if (!lead) return
    if (!isActiveLead(lead)) return
    setChangingType(true)
    try {
      await updateLeadType(lead, nextType)
      toast.success(t.leads.detail.typeChanged)
      setConfirmTypeOpen(false)
    } catch (err) {
      toast.error(t.leads.detail.typeChangeError, { description: describeError(err).message })
    } finally {
      setChangingType(false)
    }
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-x-hidden p-0 sm:max-w-xl">
        <SheetHeader className="min-w-0 shrink-0 gap-3 overflow-x-hidden border-b p-4 pr-12 sm:p-5 sm:pr-14">
          <div className="flex items-start gap-3 sm:gap-4">
            <ScoreRing score={lead.score} size={52} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <SheetTitle className="text-lg break-words">{lead.name}</SheetTitle>
                <LeadTypeBadge type={type} />
                {lead.archived && (
                  <Badge
                    variant="secondary"
                    title={
                      lead.archivedAt
                        ? lead.archivedByName
                          ? t.leads.detail.archivedBy(lead.archivedByName, formatRelativeTime(lead.archivedAt))
                          : t.leads.detail.archivedAt(formatRelativeTime(lead.archivedAt))
                        : undefined
                    }
                  >
                    {t.leads.detail.archived}
                  </Badge>
                )}
                <TemperatureDot temperature={lead.temperature} withLabel />
              </div>
              <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <PlatformBadge platform={lead.source} />
                <span className="text-muted-foreground">·</span>
                <span className="truncate">{lead.campaignName || t.leads.noCampaign}</span>
              </SheetDescription>
              {/* The number itself, always in sight: it is how a prospect is
                  matched with a WhatsApp chat, so nobody should have to open
                  «Editar» or scroll the details to read it. */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {tel ? (
                  <a
                    href={tel}
                    className="flex items-center gap-1.5 text-base font-semibold tabular-nums text-foreground hover:underline"
                    aria-label={`${t.leads.detail.phone}: ${telefonoVisible(lead.phone) || lead.phone}`}
                  >
                    <Phone className="size-4" />
                    {telefonoVisible(lead.phone) || lead.phone}
                  </a>
                ) : (
                  <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Phone className="size-4" />
                    {lead.phone ? lead.phone : t.leads.detail.noPhone}
                  </span>
                )}
                {wa && (
                  <a
                    href={wa}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    <MessageCircle className="size-3.5" />
                    wa.me
                  </a>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {!isRecruiting && leadAmount(lead).closed && (
                  <span className="flex items-center gap-1">
                    <Target className="size-3.5" />
                    {(() => {
                      // Only a REAL, closed sale shows money here. An open lead
                      // has no confirmed amount, and an estimate shown next to
                      // real revenue reads as if it were already earned.
                      const value = leadAmount(lead)
                      if (value.legacyWonWithoutAmount) return t.leads.detail.noAmount
                      return `${formatCurrency(value.amount ?? 0)} ${t.leads.detail.closedAmount}`
                    })()}
                  </span>
                )}
                <span className="flex items-center gap-1">
                  <Clock className="size-3.5" />
                  {formatRelativeTime(lead.createdAt)}
                </span>
              </div>
            </div>
          </div>
          {/*
            Real actions: WhatsApp and Llamar are plain links to wa.me / tel:
            built from the stored phone. Without a phone they are disabled with
            an explanation. Agendar has no calendar behind it yet, so it is
            disabled and says so — it never reports a success it did not do.
          */}
          <div className="grid w-full min-w-0 grid-cols-2 gap-2 sm:grid-cols-3">
            {wa ? (
              <Button
                size="sm"
                className="h-11 min-w-0 gap-1.5 sm:h-8"
                nativeButton={!archived}
                disabled={archived}
                title={archived ? t.leads.detail.archivedReadOnly : undefined}
                render={archived ? undefined : <a href={wa} target="_blank" rel="noopener noreferrer" />}
                onClick={() => handleContact("whatsapp")}
              >
                <MessageCircle className="size-3.5" data-icon="inline-start" />
                {t.leads.detail.whatsapp}
              </Button>
            ) : (
              <Button size="sm" className="h-11 min-w-0 gap-1.5 sm:h-8" disabled title={t.leads.detail.noPhone}>
                <MessageCircle className="size-3.5" data-icon="inline-start" />
                {t.leads.detail.whatsapp}
              </Button>
            )}
            {tel ? (
              <Button
                size="sm"
                variant="outline"
                className="h-11 min-w-0 gap-1.5 sm:h-8"
                nativeButton={!archived}
                disabled={archived}
                title={archived ? t.leads.detail.archivedReadOnly : undefined}
                render={archived ? undefined : <a href={tel} />}
                onClick={() => handleContact("call")}
              >
                <Phone className="size-3.5" data-icon="inline-start" />
                {t.leads.detail.call}
              </Button>
            ) : (
              <Button size="sm" variant="outline" className="h-11 min-w-0 gap-1.5 sm:h-8" disabled title={t.leads.detail.noPhone}>
                <Phone className="size-3.5" data-icon="inline-start" />
                {t.leads.detail.call}
              </Button>
            )}
            {/* Agendar is live now: it opens the real scheduling dialog. */}
            <Button
              size="sm"
              variant="outline"
              className="col-span-2 h-11 gap-1.5 sm:col-span-1 sm:h-8"
              disabled={!canBook || archived}
              title={archived ? t.leads.detail.archivedReadOnly : canBook ? undefined : t.modules.calendar.readOnly}
              onClick={() => setScheduleOpen(true)}
            >
              <CalendarPlus className="size-3.5" data-icon="inline-start" />
              {t.leads.detail.book}
            </Button>

            {/* Only a SALES lead becomes a purchase; a candidate is a hire.
                The Rules enforce the same thing server-side. Out of the MVP
                menu for now — the flag in nav-config decides, so re-enabling
                the whole K flow is one edit. */}
            {SALES_FLOW_ENABLED && canRegisterSale(lead) && (
              <Button
                size="sm"
                className="col-span-2 h-11 gap-1.5 sm:h-8"
                disabled={!canEdit || Boolean(lead.customerId)}
                title={archived ? t.leads.detail.archivedReadOnly : lead.customerId ? t.sales.alreadyRegistered : undefined}
                onClick={() => setSaleOpen(true)}
              >
                <BadgeDollarSign className="size-3.5" data-icon="inline-start" />
                {t.sales.register}
              </Button>
            )}
          </div>
          {!lead.phone && (
            <p className="text-xs text-muted-foreground">{t.leads.detail.noPhone}</p>
          )}
          {/* Says plainly why everything is disabled, instead of leaving a
              screen full of dead buttons with no explanation. */}
          {archived && (
            <p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground text-pretty">
              {t.leads.detail.archivedReadOnly}
            </p>
          )}
          {/* Restaurar is the ONE action an archived lead still accepts, so it
              lives outside the canEdit gate — which is false while archived.
              Editing stays behind that gate. */}
          {canEdit || archived ? (
            <div className="grid w-full min-w-0 grid-cols-2 gap-2">
              {canEdit && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-11 min-w-0 gap-1.5 sm:h-8"
                  onClick={() => setEditOpen(true)}
                >
                  <Pencil className="size-3.5" data-icon="inline-start" />
                  {t.leads.detail.edit}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className={cn("h-11 min-w-0 gap-1.5 text-muted-foreground sm:h-8", !canEdit && "col-span-2")}
                onClick={() => setArchiveOpen(true)}
                disabled={archiving || !canDelete}
                title={canDelete ? undefined : t.leads.detail.onlyAdminsDelete}
              >
                {lead.archived ? (
                  <ArchiveRestore className="size-3.5" data-icon="inline-start" />
                ) : (
                  <Archive className="size-3.5" data-icon="inline-start" />
                )}
                {lead.archived ? t.leads.detail.restore : t.leads.detail.archive}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{t.leads.detail.readOnlyHint}</p>
          )}
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <div className="flex min-w-0 flex-col gap-5 p-4 sm:p-5">
            {/* Read-only while archived: its actions write to the lead. */}
            {!archived && (<LeadAiAssistant key={lead.id} lead={lead} actor={actor} canAddNote={Boolean(actor && canEdit)} />)}

            <Tabs defaultValue="details">
              <TabsList className="w-full">
                <TabsTrigger value="details">{t.leads.detail.tabs.details}</TabsTrigger>
                <TabsTrigger value="timeline">{t.leads.detail.tabs.timeline}</TabsTrigger>
                <TabsTrigger value="attribution">
                  {t.leads.detail.tabs.attribution}
                </TabsTrigger>
                <TabsTrigger value="conversation">{t.leads.detail.tabs.conversation}</TabsTrigger>
              </TabsList>

              <TabsContent value="details" className="pt-4">
                <div className="flex flex-col gap-4">
                  <InfoRow
                    label={t.leads.detail.type}
                    value={
                      <span className="flex items-center justify-end gap-2">
                        <LeadTypeBadge type={type} />
                        {canChangeType && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 gap-1 px-2 text-xs"
                            onClick={() => setConfirmTypeOpen(true)}
                            disabled={changingType}
                          >
                            <ArrowRightLeft className="size-3" />
                            {t.leads.detail.changeType}
                          </Button>
                        )}
                      </span>
                    }
                  />
                  <InfoRow
                    label={t.leads.detail.source}
                    value={<PlatformBadge platform={lead.source} />}
                  />
                  <InfoRow
                    label={t.leads.detail.campaign}
                    value={lead.campaignName || t.leads.detail.notAvailable}
                  />
                  <InfoRow
                    label={t.leads.detail.stage}
                    value={
                      canEdit ? (
                        <Select
                          value={displayStage(lead)}
                          onValueChange={(next) => void handleStageChange(next)}
                          disabled={changingStage || Boolean(lead.archived)}
                        >
                          <SelectTrigger className="h-9 w-full sm:h-8 sm:w-56" aria-label={t.leads.detail.changeStage}>
                            <SelectValue>{(v: string) => STAGE_LABELS[v as PipelineStage]}</SelectValue>
                          </SelectTrigger>
                          <SelectContent className="max-h-[60svh]">
                            {stageOptions.map((s) => (
                              <SelectItem key={s} value={s}>
                                {STAGE_LABELS[s]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <StageBadge stage={displayStage(lead)} />
                      )
                    }
                  />
                  <InfoRow
                    label={t.leads.detail.temperature}
                    value={LEAD_SCORING_ENABLED ? TEMPERATURE_LABELS[lead.temperature] : t.leads.temperaturePending}
                  />
                  <InfoRow
                    label={t.leads.detail.createdAt}
                    value={new Date(lead.createdAt).toLocaleString("es", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  />
                  {isSuperAdmin && (
                    <InfoRow label={t.leads.detail.workspace} value={workspaceName} />
                  )}
                  <InfoRow label={t.leads.detail.phone} value={lead.phone || t.leads.detail.notAvailable} />
                  <InfoRow label={t.leads.detail.email} value={lead.email} />
                  {/* Answers a landing-page form captured. Shown here because
                      the distributor reads them before the visit; they are
                      absent on every lead that did not come from a web form. */}
                  {lead.webForm && (
                    <>
                      <InfoRow label={t.leads.detail.webForm.form} value={lead.webForm.form} />
                      {lead.webForm.city && (
                        <InfoRow label={t.leads.detail.webForm.city} value={lead.webForm.city} />
                      )}
                      {lead.webForm.zip && (
                        <InfoRow label={t.leads.detail.webForm.zip} value={lead.webForm.zip} />
                      )}
                      {lead.webForm.state && (
                        <InfoRow label={t.leads.detail.webForm.state} value={lead.webForm.state} />
                      )}
                      {lead.webForm.gift && (
                        <InfoRow label={t.leads.detail.webForm.gift} value={lead.webForm.gift} />
                      )}
                      {lead.webForm.schedulePreference && (
                        <InfoRow
                          label={t.leads.detail.webForm.schedule}
                          value={lead.webForm.schedulePreference}
                        />
                      )}
                      {lead.webForm.consent !== undefined && (
                        <InfoRow
                          label={t.leads.detail.webForm.title}
                          value={
                            lead.webForm.consent
                              ? t.leads.detail.webForm.consentYes
                              : t.leads.detail.webForm.consentNo
                          }
                        />
                      )}
                      {Object.entries(lead.webForm.answers ?? {}).map(([q, a]) => (
                        <InfoRow key={q} label={q} value={a} />
                      ))}
                    </>
                  )}
                  <InfoRow
                    label={t.leads.detail.assignedTo}
                    value={rep?.name ?? t.common.unassigned}
                  />
                  <InfoRow
                    label={t.leads.detail.nextAction}
                    value={<span className="font-medium text-foreground">{lead.nextAction}</span>}
                  />
                  <InfoRow
                    label={t.leads.detail.lastContact}
                    value={
                      lead.lastContactAt
                        ? formatRelativeTime(lead.lastContactAt)
                        : t.leads.detail.notContacted
                    }
                  />

                  {isRecruiting && (
                    <>
                      <Separator />
                      <p className="text-xs font-medium text-muted-foreground">
                        {t.leads.detail.candidate.title}
                      </p>
                      <InfoRow
                        label={t.leads.detail.candidate.jobTitle}
                        value={rec?.jobTitle || t.leads.detail.notAvailable}
                      />
                      <InfoRow
                        label={t.leads.detail.candidate.location}
                        value={[rec?.city, rec?.state].filter(Boolean).join(", ") || t.leads.detail.notAvailable}
                      />
                      <InfoRow
                        label={t.leads.detail.candidate.employmentPreference}
                        value={rec?.employmentPreference || t.leads.detail.notAvailable}
                      />
                      <InfoRow
                        label={t.leads.detail.candidate.hasVehicle}
                        value={
                          rec?.hasVehicle === undefined
                            ? t.leads.detail.notAvailable
                            : rec.hasVehicle
                              ? t.leads.detail.candidate.yes
                              : t.leads.detail.candidate.no
                        }
                      />
                      <InfoRow
                        label={t.leads.detail.candidate.interviewDate}
                        value={rec?.interviewDate ? formatRelativeTime(rec.interviewDate) : t.leads.detail.notAvailable}
                      />
                      <InfoRow
                        label={t.leads.detail.candidate.orientationDate}
                        value={rec?.orientationDate ? formatRelativeTime(rec.orientationDate) : t.leads.detail.notAvailable}
                      />
                      <InfoRow
                        label={t.leads.detail.candidate.hiredAt}
                        value={rec?.hiredAt ? formatRelativeTime(rec.hiredAt) : t.leads.detail.notAvailable}
                      />
                      {(lead.source === "indeed" || rec?.indeedCandidateId) && (
                        <InfoRow
                          label={t.leads.detail.candidate.indeedCandidate}
                          value={rec?.indeedCandidateId ?? PLATFORM_LABELS.indeed}
                        />
                      )}
                    </>
                  )}
                </div>
              </TabsContent>

              <TabsContent value="timeline" className="pt-4">
                <div className="flex flex-col gap-4">
                  <LeadAppointments leadId={lead.id} workspaceId={lead.workspaceId} />
                  {actor && canEdit && <AddNoteForm lead={lead} actor={actor} />}
                  {activityError ? (
                    <p className="text-sm text-destructive">{t.leads.detail.activityError}</p>
                  ) : activityLoading ? (
                    <p className="text-sm text-muted-foreground">{t.leads.detail.activityLoading}</p>
                  ) : (
                    <LeadTimeline activities={activities} resolveActor={resolveActor} />
                  )}
                </div>
              </TabsContent>

              <TabsContent value="conversation" className="pt-4">
                {/* Mounted only when the tab is opened: nothing asks the bot
                    for chats until someone wants to read them. */}
                <LeadConversation key={lead.id} lead={lead} />
              </TabsContent>

              <TabsContent value="attribution" className="pt-4">
                <div className="flex flex-col gap-4">
                  {attribution.empty ? (
                    <div className="flex flex-col gap-1 rounded-lg border border-dashed px-4 py-6 text-center">
                      <p className="text-sm font-medium">{t.leads.detail.noAttributionTitle}</p>
                      <p className="text-xs text-pretty text-muted-foreground">
                        {t.leads.detail.noAttribution}
                      </p>
                    </div>
                  ) : (
                    <>
                      {attribution.platform ? (
                        <InfoRow
                          label={t.leads.detail.platform}
                          value={<PlatformBadge platform={attribution.platform} />}
                        />
                      ) : (
                        <InfoRow
                          label={t.leads.detail.platform}
                          value={
                            <span className="text-muted-foreground">
                              {t.leads.detail.noAttributionTitle}
                            </span>
                          }
                        />
                      )}
                      {attribution.campaign && (
                        <InfoRow label={t.leads.detail.campaign} value={attribution.campaign} />
                      )}
                      {attribution.adSet && (
                        <InfoRow label={t.leads.detail.adSet} value={attribution.adSet} />
                      )}
                      {attribution.ad && <InfoRow label={t.leads.detail.ad} value={attribution.ad} />}
                      {attribution.creative && (
                        <InfoRow
                          label={t.leads.detail.creative}
                          value={
                            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                              {attribution.creative}
                            </code>
                          }
                        />
                      )}
                    </>
                  )}
                  {hasExtraAttribution ? (
                    <>
                      <Separator />
                      {(lead.attribution.utmSource || lead.attribution.utmMedium || lead.attribution.utmCampaign) && (
                        <InfoRow
                          label={t.leads.detail.utm}
                          value={[lead.attribution?.utmSource, lead.attribution?.utmMedium, lead.attribution?.utmCampaign]
                            .filter(Boolean)
                            .join(" / ")}
                        />
                      )}
                      {lead.attribution?.landingPage && (
                        <InfoRow label={t.leads.detail.landingPage} value={lead.attribution?.landingPage ?? ""} />
                      )}
                      {lead.attribution?.referrer && (
                        <InfoRow label={t.leads.detail.referrer} value={lead.attribution?.referrer ?? ""} />
                      )}
                      {lead.attribution?.externalAdSetId && (
                        <InfoRow
                          label={t.leads.detail.adSetId}
                          value={<code className="rounded bg-muted px-1.5 py-0.5 text-xs">{lead.attribution.externalAdSetId}</code>}
                        />
                      )}
                      {lead.attribution?.externalAdId && (
                        <InfoRow
                          label={t.leads.detail.adId}
                          value={<code className="rounded bg-muted px-1.5 py-0.5 text-xs">{lead.attribution.externalAdId}</code>}
                        />
                      )}
                      {/* Only when a real link exists: an id alone never becomes a URL. */}
                      {attribution.adUrl && (
                        <InfoRow
                          label={t.leads.detail.ad}
                          value={
                            <a
                              href={attribution.adUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                            >
                              {t.leads.detail.viewAd}
                              <ExternalLink className="size-3.5" />
                            </a>
                          }
                        />
                      )}
                      {(lead.attribution?.externalCampaignId || lead.attribution?.externalAdId) && (
                        <InfoRow
                          label={t.leads.detail.externalIds}
                          value={
                            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                              {[lead.attribution?.externalCampaignId, lead.attribution?.externalAdSetId, lead.attribution?.externalAdId]
                                .filter(Boolean)
                                .join(" · ")}
                            </code>
                          }
                        />
                      )}
                    </>
                  ) : null}
                </div>
              </TabsContent>
            </Tabs>
          </div>
        </ScrollArea>
      </SheetContent>

      {canEdit && <EditLeadDialog lead={lead} open={editOpen} onOpenChange={setEditOpen} />}

      {SALES_FLOW_ENABLED && canRegisterSale(lead) && !archived && (
        <RegisterSaleDialog lead={lead} open={saleOpen} onOpenChange={setSaleOpen} />
      )}

      {canBook && !archived && (
        <ScheduleDialog
          target={{
            leadId: lead.id,
            leadName: lead.name,
            workspaceId: lead.workspaceId,
            leadType: type,
            assignedToId: lead.assignedToId ?? "",
          }}
          open={scheduleOpen}
          onOpenChange={setScheduleOpen}
        />
      )}

      <CloseSaleDialog
        lead={lead}
        open={closingStage !== null && !archived}
        onOpenChange={(open) => !open && setClosingStage(null)}
        busy={changingStage}
        onConfirm={(amount) => {
          if (closingStage) void handleStageChange(closingStage, amount)
        }}
      />

      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={lead.archived ? t.leads.detail.restore : t.leads.detail.archiveTitle}
        description={
          lead.archived
            ? `${lead.name}`
            : t.leads.detail.archiveConfirm(lead.name)
        }
        actionLabel={lead.archived ? t.leads.detail.restore : t.leads.detail.archiveAction}
        busy={archiving}
        onConfirm={handleArchiveToggle}
      />

      <ConfirmDialog
        open={confirmTypeOpen}
        onOpenChange={setConfirmTypeOpen}
        title={t.leads.detail.changeTypeTitle}
        description={t.leads.detail.changeTypeConfirm(LEAD_TYPE_SINGULAR[nextType])}
        actionLabel={t.leads.detail.changeTypeAction(LEAD_TYPE_SINGULAR[nextType])}
        busy={changingType}
        onConfirm={handleChangeType}
      />
    </Sheet>
  )
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-sm text-muted-foreground">{label}</span>
      <div className="text-right text-sm">{value}</div>
      <Separator className="sr-only" />
    </div>
  )
}
