"use client"

import { Fragment, useEffect, useMemo, useState } from "react"
import { Search, SlidersHorizontal, ArrowUpDown, Inbox, Building2, Archive, Trash2 } from "lucide-react"
import type { Appointment, Lead, LeadType, PipelineStage, Platform, LeadTemperature } from "@/types"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty"
import { Badge } from "@/components/ui/badge"
import { StageBadge } from "@/components/shared/score-badge"
import { PlatformMark } from "@/components/shared/platform-badge"
import { LeadTypeBadge } from "@/components/shared/lead-type-badge"
import { LeadDetailSheet } from "@/components/leads/lead-detail-sheet"
import { Button } from "@/components/ui/button"
import { EmptyTrashDialog } from "@/components/leads/empty-trash-dialog"
import { LeadCard } from "@/components/leads/lead-card"
import { PriorityChip } from "@/components/leads/priority-chip"
import { LeadQuickActions } from "@/components/leads/lead-quick-actions"
import {
  LEAD_SCORING_ENABLED,
  STAGE_LABELS,
  PIPELINES,
  PLATFORM_LABELS,
  TEMPERATURE_LABELS,
} from "@/lib/constants"
import { displayStage, isActiveLead, leadTypeOf } from "@/lib/leads"
import {
  appointmentsByLead,
  comparePriorityResults,
  leadPriority,
  type LeadPriority,
} from "@/lib/lead-priority"
import { t } from "@/lib/i18n"
import {
  countArchivedIn,
  resolveTrashTarget,
  showsLocalWorkspaceFilter,
} from "@/lib/leads/workspace-switch"
import { useUsersMap } from "@/lib/firebase/collections"
import { useWorkspace } from "@/lib/firebase/workspace-context"
import { formatRelativeTime, initials } from "@/lib/format"
import { cn } from "@/lib/utils"

type SortKey = "priority" | "score" | "recent"

/** The trigger must read "Puntaje", never the internal key "score". */
const ALL_SORT_LABELS: Record<SortKey, string> = {
  priority: t.leads.sortByPriority,
  score: t.leads.sortByScore,
  recent: t.leads.sortByRecent,
}

/**
 * Sorting by the STORED score is only offered once scoring is real: today
 * every lead holds the same placeholder, so "Mayor puntaje" would be an
 * arbitrary order. "Prioridad" never reads it (see lib/lead-priority.ts).
 */
const SORT_LABELS: Partial<Record<SortKey, string>> = LEAD_SCORING_ENABLED
  ? ALL_SORT_LABELS
  : { priority: ALL_SORT_LABELS.priority, recent: ALL_SORT_LABELS.recent }
/** Owner decision (dic 2026): the work queue by blocks is the default order. */
const DEFAULT_SORT: SortKey = "priority"

/** Stable default so the appointment index is not rebuilt on every render. */
const NO_APPOINTMENTS: Appointment[] = []

/** Re-evaluates time-based blocks ("Nuevo · 20 min", 48 h window) every minute. */
function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])
  return now
}

/**
 * Filter trigger: full width and 44px tall on phones (readable, tappable),
 * compact and content-sized from lg where there is room for one row.
 */
const FILTER_TRIGGER =
  "h-11 w-full justify-between text-sm lg:h-8 lg:w-auto lg:min-w-40 [&_[data-slot=select-value]]:truncate"


/** Matches Tailwind's `lg` breakpoint, used only to pick the placeholder copy. */
function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1023px)")
    const update = () => setNarrow(mq.matches)
    update()
    mq.addEventListener("change", update)
    return () => mq.removeEventListener("change", update)
  }, [])
  return narrow
}

export function LeadsView({
  leads,
  appointments = NO_APPOINTMENTS,
  leadType = "all",
  openLeadId = null,
  onOpenedLead,
  workspaceFilter = null,
  onWorkspaceFilterChange,
}: {
  leads: Lead[]
  /**
   * Meetings the person may read (useAppointments). They place a lead in
   * "Cita inminente" / "Compromisos de hoy" and enable "Fue cita".
   */
  appointments?: Appointment[]
  /** Active type filter; drives which stages are offered and whether the Tipo column shows. */
  leadType?: LeadType | "all"
  /** Lead to open on arrival (e.g. `/leads?lead=<id>` from the global search). */
  openLeadId?: string | null
  /** Called once the requested lead has been opened (or is not in the list). */
  onOpenedLead?: () => void
  /** super_admin only: `null` = all authorized workspaces. */
  workspaceFilter?: string | null
  onWorkspaceFilterChange?: (workspaceId: string | null) => void
}) {
  // Same reason as the assignee picker: when the workspace filter shows another
  // workspace, owner names must be read from that workspace, not the ambient one.
  const usersMap = useUsersMap(workspaceFilter)
  const isNarrow = useIsNarrow()
  const { isSuperAdmin, workspaces, workspaceId: activeWorkspaceId, role } = useWorkspace()
  // The list of workspaces comes from Firestore under Security Rules (see
  // useWorkspaces): it is the SAME authorization source the sidebar uses, so
  // this filter can only narrow what the person may already read.
  // Only with "Todos los workspaces" globally selected: with a concrete
  // workspace active, a second selector could only contradict it.
  const showWorkspaceFilter = showsLocalWorkspaceFilter(
    isSuperAdmin,
    workspaces.length,
    activeWorkspaceId,
  )
  const workspaceNames = useMemo(() => {
    const map: Record<string, string> = {}
    for (const w of workspaces) map[w.id] = w.name
    return map
  }, [workspaces])
  const showWorkspaceColumn = showWorkspaceFilter && !workspaceFilter
  const stageOptions: PipelineStage[] =
    leadType === "all"
      ? [...PIPELINES.sales.stages, ...PIPELINES.recruiting.stages]
      : PIPELINES[leadType].stages
  const [query, setQuery] = useState("")
  const [stage, setStage] = useState<PipelineStage | "all">("all")
  const [platform, setPlatform] = useState<Platform | "all">("all")
  const [temp, setTemp] = useState<LeadTemperature | "all">("all")
  const [sort, setSort] = useState<SortKey>(DEFAULT_SORT)
  const [showArchived, setShowArchived] = useState(false)
  const [selected, setSelected] = useState<Lead | null>(null)
  const [open, setOpen] = useState(false)
  const now = useNow()

  // Stage filter must belong to the visible pipeline(s).
  useEffect(() => {
    if (stage !== "all" && !stageOptions.includes(stage)) setStage("all")
  }, [stageOptions, stage])

  // Deep link: open the requested lead as soon as it is in the live list.
  // An archived lead is NOT opened from the normal view — a link from an old
  // email or notification must not resurrect it. Turning on "Mostrar papelera"
  // makes the same link work, which is the one place it should.
  useEffect(() => {
    if (!openLeadId || leads.length === 0) return
    const target = leads.find((l) => l.id === openLeadId)
    if (target && !isActiveLead(target) && !showArchived) {
      onOpenedLead?.()
      return
    }
    if (target) {
      setSelected(target)
      setOpen(true)
    }
    onOpenedLead?.()
  }, [openLeadId, leads, showArchived, onOpenedLead])

  // Keep the open sheet in sync with live updates (stage / type changes).
  useEffect(() => {
    if (!selected) return
    // A prospect belonging to a workspace that is no longer in scope must not
    // stay open. WorkspaceScope remounts this view on a switch, so this is
    // the belt to that braces: it also covers a lead that left the scope
    // because its workspace filter changed, without a remount.
    const stillInScope =
      (isSuperAdmin ? !workspaceFilter || selected.workspaceId === workspaceFilter : true)
      && (!activeWorkspaceId || isSuperAdmin || selected.workspaceId === activeWorkspaceId)
    if (!stillInScope) {
      setOpen(false)
      setSelected(null)
      return
    }
    const fresh = leads.find((l) => l.id === selected.id)
    if (fresh && fresh !== selected) setSelected(fresh)
  }, [leads, selected, isSuperAdmin, workspaceFilter, activeWorkspaceId])

  /**
   * The list this view works on. Papelera is an EXCLUSIVE view of deleted
   * leads, not the active list plus them: mixing both made it impossible to
   * see what is actually in the trash. Every count and filter option below
   * derives from this same list, so the header always describes what is
   * on screen.
   */
  const scope = useMemo(
    () => leads.filter((l) => (showArchived ? !isActiveLead(l) : isActiveLead(l))),
    [leads, showArchived],
  )

  const apptsByLead = useMemo(() => appointmentsByLead(appointments), [appointments])
  const apptsById = useMemo(() => new Map(appointments.map((a) => [a.id, a])), [appointments])

  /** Derived on every render, never stored: see lib/lead-priority.ts. */
  const priorities = useMemo(() => {
    const map = new Map<string, LeadPriority>()
    for (const l of scope) map.set(l.id, leadPriority(l, apptsByLead.get(l.id) ?? [], now))
    return map
  }, [scope, apptsByLead, now])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const rows = scope.filter((l) => {
      // displayStage traduce un estado retirado al que se muestra hoy, así
      // que un prospecto antiguo sigue apareciendo al filtrar.
      if (stage !== "all" && displayStage(l) !== stage) return false
      if (platform !== "all" && l.source !== platform) return false
      if (temp !== "all" && l.temperature !== temp) return false
      if (q && !`${l.name} ${l.email} ${l.phone} ${l.campaignName}`.toLowerCase().includes(q))
        return false
      return true
    })
    return rows.sort((a, b) => {
      if (sort === "priority") {
        return comparePriorityResults(
          { id: a.id, priority: priorities.get(a.id)! },
          { id: b.id, priority: priorities.get(b.id)! },
        )
      }
      if (sort === "score") return b.score - a.score
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    })
  }, [scope, query, stage, platform, temp, sort, priorities])

  /**
   * Block headings ("Nuevos y reactivados · 3") only in the priority order:
   * in any other order the blocks are interleaved and a heading would lie.
   */
  const blockCounts = useMemo(() => {
    const counts = new Map<LeadPriority["block"], number>()
    if (sort !== "priority") return counts
    for (const l of filtered) {
      const b = priorities.get(l.id)!.block
      counts.set(b, (counts.get(b) ?? 0) + 1)
    }
    return counts
  }, [filtered, priorities, sort])
  const startsBlock = (index: number): boolean =>
    sort === "priority" &&
    (index === 0 || priorities.get(filtered[index].id)!.block !== priorities.get(filtered[index - 1].id)!.block)
  const resultAppointmentOf = (p: LeadPriority): Appointment | undefined =>
    p.resultAppointmentId ? apptsById.get(p.resultAppointmentId) : undefined

  const archivedCount = useMemo(() => leads.filter((l) => !isActiveLead(l)).length, [leads])

  /**
   * The ONE workspace whose trash the button would empty: the local selection
   * when there is one, otherwise the globally active workspace. Only "Todos
   * los workspaces" with nothing chosen leaves no target, and then the action
   * stays disabled — a global wipe is never reachable.
   */
  const trashWorkspace = useMemo(
    () => resolveTrashTarget(workspaceFilter, activeWorkspaceId, workspaces),
    [workspaceFilter, activeWorkspaceId, workspaces],
  )

  /**
   * Archived prospects OF THE TARGET WORKSPACE. `scope` can hold several
   * workspaces for a super admin, so using its length would show — and
   * promise to delete — a number that does not match what the route removes.
   */
  const trashTargetCount = useMemo(
    () => countArchivedIn(leads, trashWorkspace?.id ?? null),
    [leads, trashWorkspace],
  )

  // The server re-checks this; hiding the control is convenience only.
  const canEmptyTrash = isSuperAdmin || role === "client_admin" || role === "manager"

  function openLead(lead: Lead) {
    setSelected(lead)
    setOpen(true)
  }

  // Filter options describe the list on screen: the active leads normally,
  // the deleted ones inside Papelera. An archived lead never contributes an
  // option to the active view.
  const platforms = Array.from(new Set(scope.map((l) => l.source)))

  return (
    <div className="flex flex-col gap-4">
      {/*
        Filters. On phones each control takes the full width (nothing gets
        truncated), on small tablets two per row, and from lg up they sit in a
        single row next to the search box like before. No fixed pixel widths.
      */}
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-3 lg:flex-row lg:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isNarrow ? t.leads.searchPlaceholderShort : t.leads.searchPlaceholder}
            aria-label={t.leads.searchPlaceholder}
            className="h-11 w-full rounded-lg border border-input bg-background pr-3 pl-9 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 lg:h-9 lg:text-sm"
          />
        </div>
        <div
          role="group"
          aria-label={t.leads.filtersLabel}
          className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-center"
        >
          <Select value={stage} onValueChange={(v) => setStage(v as PipelineStage | "all")}>
            <SelectTrigger className={FILTER_TRIGGER}>
              <SelectValue>
                {(value: string) =>
                  value === "all" ? t.leads.allStages : STAGE_LABELS[value as PipelineStage]
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="max-h-[60svh]">
              <SelectItem value="all">{t.leads.allStages}</SelectItem>
              {leadType === "all" ? (
                /* Both pipelines share label text ("Contactar", "Seguimiento"),
                   so they are grouped to avoid an ambiguous flat list. */
                <>
                  <SelectSeparator />
                  <SelectGroup>
                    <SelectLabel>{t.leads.stageGroupSales}</SelectLabel>
                    {PIPELINES.sales.stages.map((s) => (
                      <SelectItem key={s} value={s}>
                        {STAGE_LABELS[s]}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                  <SelectSeparator />
                  <SelectGroup>
                    <SelectLabel>{t.leads.stageGroupRecruiting}</SelectLabel>
                    {PIPELINES.recruiting.stages.map((s) => (
                      <SelectItem key={s} value={s}>
                        {STAGE_LABELS[s]}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </>
              ) : (
                stageOptions.map((s) => (
                  <SelectItem key={s} value={s}>
                    {STAGE_LABELS[s]}
                  </SelectItem>
                ))
              )}
            </SelectContent>
          </Select>
          <Select value={platform} onValueChange={(v) => setPlatform(v as Platform | "all")}>
            <SelectTrigger className={FILTER_TRIGGER}>
              <SelectValue>
                {(value: string) =>
                  value === "all" ? t.leads.allSources : PLATFORM_LABELS[value as Platform]
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="max-h-[60svh]">
              <SelectItem value="all">{t.leads.allSources}</SelectItem>
              {platforms.map((p) => (
                <SelectItem key={p} value={p}>
                  {PLATFORM_LABELS[p]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* Temperature is a placeholder until scoring is real: no filter on it. */}
          {LEAD_SCORING_ENABLED && (
          <Select value={temp} onValueChange={(v) => setTemp(v as LeadTemperature | "all")}>
            <SelectTrigger className={FILTER_TRIGGER}>
              <SlidersHorizontal className="size-3.5" data-icon="inline-start" />
              <SelectValue>
                {(value: string) =>
                  value === "all"
                    ? t.leads.allTemperatures
                    : TEMPERATURE_LABELS[value as LeadTemperature]
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="max-h-[60svh]">
              <SelectItem value="all">{t.leads.allTemperatures}</SelectItem>
              <SelectItem value="hot">{TEMPERATURE_LABELS.hot}</SelectItem>
              <SelectItem value="warm">{TEMPERATURE_LABELS.warm}</SelectItem>
              <SelectItem value="cold">{TEMPERATURE_LABELS.cold}</SelectItem>
            </SelectContent>
          </Select>
          )}
          {showWorkspaceFilter && (
            <Select
              value={workspaceFilter ?? "all"}
              onValueChange={(v) => {
                // Only ids from the authorized list are ever propagated.
                const next = !v || v === "all" ? null : workspaces.some((w) => w.id === v) ? v : null
                onWorkspaceFilterChange?.(next)
              }}
            >
              <SelectTrigger className={FILTER_TRIGGER} aria-label={t.leads.workspaceFilterLabel}>
                <Building2 className="size-3.5" data-icon="inline-start" />
                <SelectValue>
                  {(value: string) =>
                    value === "all" ? t.leads.allWorkspaces : (workspaceNames[value] ?? t.leads.allWorkspaces)
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent className="max-h-[60svh]">
                <SelectItem value="all">{t.leads.allWorkspaces}</SelectItem>
                {workspaces.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select value={sort} onValueChange={(v) => setSort(v as SortKey)}>
            <SelectTrigger className={FILTER_TRIGGER}>
              <ArrowUpDown className="size-3.5" data-icon="inline-start" />
              <SelectValue>{(v: string) => SORT_LABELS[v as SortKey] ?? v}</SelectValue>
            </SelectTrigger>
            <SelectContent className="max-h-[60svh]">
              {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => (
                <SelectItem key={k} value={k}>
                  {SORT_LABELS[k]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{filtered.length}</span>{" "}
          {/* Denominator is the list on screen: active leads, or the trash. */}
          {t.leads.count(filtered.length, scope.length)}
        </p>
        {/* ALWAYS visible for the roles that may use it, with its count —
            including zero. The trash used to be a switch that only appeared
            once something was already archived, so it was undiscoverable
            exactly when somebody went looking for it. */}
        {canEmptyTrash && (
          <Button
            variant={showArchived ? "secondary" : "outline"}
            size="sm"
            onClick={() => setShowArchived(!showArchived)}
            aria-pressed={showArchived}
            className="h-11 sm:h-9"
          >
            <Trash2 className="size-3.5" data-icon="inline-start" />
            {t.leads.trashLabel(archivedCount)}
          </Button>
        )}
        {/* Inside the trash, the empty button is always SHOWN. With "Todos
            los workspaces" it is disabled with an explanation, because a
            global wipe must never be possible. */}
        {showArchived && canEmptyTrash && (
          trashWorkspace ? (
            <EmptyTrashDialog
              workspaceId={trashWorkspace.id}
              workspaceName={trashWorkspace.name}
              archivedCount={trashTargetCount}
              canEmpty
            />
          ) : (
            <Button variant="outline" size="sm" disabled className="h-11 sm:h-9">
              <Trash2 className="size-3.5" data-icon="inline-start" />
              {t.leads.emptyTrash.pickWorkspace}
            </Button>
          )
        )}
      </div>

      {filtered.length === 0 ? (
        <Empty className="rounded-xl border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Inbox />
            </EmptyMedia>
            <EmptyTitle>{t.leads.emptyTitle}</EmptyTitle>
            <EmptyDescription>{t.leads.emptyDescription}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
        {/* Móvil: tarjetas con toda la información y acciones reales */}
        <div className="flex flex-col gap-3 md:hidden">
          {filtered.map((lead, index) => {
            const priority = priorities.get(lead.id)!
            return (
              <div key={lead.id} className="flex flex-col gap-3">
                {startsBlock(index) && (
                  <BlockHeading block={priority.block} count={blockCounts.get(priority.block) ?? 0} />
                )}
                <LeadCard
                  lead={lead}
                  owner={usersMap[lead.assignedToId]}
                  showType={leadType === "all"}
                  workspaceName={showWorkspaceColumn ? workspaceNames[lead.workspaceId] : undefined}
                  onOpen={openLead}
                  priority={priority}
                  now={now}
                  resultAppointment={resultAppointmentOf(priority)}
                />
              </div>
            )
          })}
        </div>

        {/* Escritorio / tablet: tabla completa */}
        <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t.leads.table.lead}</TableHead>
                {leadType === "all" && (
                  <TableHead className="hidden sm:table-cell">{t.leads.table.type}</TableHead>
                )}
                {showWorkspaceColumn && (
                  <TableHead className="hidden lg:table-cell">{t.leads.workspaceColumn}</TableHead>
                )}
                <TableHead>{t.leads.table.source}</TableHead>
                <TableHead>{t.leads.table.stage}</TableHead>
                <TableHead>{t.leads.table.priority}</TableHead>
                <TableHead className="hidden lg:table-cell">{t.leads.table.owner}</TableHead>
                <TableHead className="hidden text-right sm:table-cell">
                  {t.leads.table.received}
                </TableHead>
                <TableHead className="text-right">{t.leads.table.actions}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((lead, index) => {
                const rep = usersMap[lead.assignedToId]
                const priority = priorities.get(lead.id)!
                return (
                  <Fragment key={lead.id}>
                  {startsBlock(index) && (
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableCell colSpan={99} className="py-1.5">
                        <BlockHeading block={priority.block} count={blockCounts.get(priority.block) ?? 0} />
                      </TableCell>
                    </TableRow>
                  )}
                  <TableRow
                    onClick={() => openLead(lead)}
                    className="cursor-pointer"
                  >
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="flex items-center gap-2 font-medium">
                          {lead.name}
                          {lead.archived && (
                            <Badge variant="secondary" className="gap-1 text-[10px]">
                              <Archive className="size-3" />
                              {t.leads.detail.archived}
                            </Badge>
                          )}
                        </span>
                        <span className="text-xs text-muted-foreground">{lead.phone}</span>
                      </div>
                    </TableCell>
                    {leadType === "all" && (
                      <TableCell className="hidden sm:table-cell">
                        <LeadTypeBadge type={leadTypeOf(lead)} />
                      </TableCell>
                    )}
                    {showWorkspaceColumn && (
                      <TableCell className="hidden max-w-40 truncate text-xs text-muted-foreground lg:table-cell">
                        {workspaceNames[lead.workspaceId] ?? "—"}
                      </TableCell>
                    )}
                    <TableCell>
                      <span className="flex items-center gap-2">
                        <PlatformMark platform={lead.source} />
                        <span className="hidden text-xs text-muted-foreground xl:inline">
                          {lead.campaignName}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <StageBadge stage={displayStage(lead)} />
                    </TableCell>
                    <TableCell className="max-w-56">
                      <PriorityChip priority={priority} now={now} />
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">
                      {rep && (
                        <span className="flex items-center gap-2">
                          <span
                            className="flex size-6 items-center justify-center rounded-full text-[10px] font-semibold text-white"
                            style={{ backgroundColor: rep.avatarColor }}
                          >
                            {initials(rep.name)}
                          </span>
                          <span className="text-xs text-muted-foreground">{rep.name.split(" ")[0]}</span>
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="hidden text-right text-xs text-muted-foreground sm:table-cell">
                      {formatRelativeTime(lead.createdAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <LeadQuickActions
                        lead={lead}
                        priority={priority}
                        resultAppointment={resultAppointmentOf(priority)}
                        className="justify-end"
                      />
                    </TableCell>
                  </TableRow>
                  </Fragment>
                )
              })}
            </TableBody>
          </Table>
        </div>
        </>
      )}

      <LeadDetailSheet lead={selected} open={open} onOpenChange={setOpen} />
    </div>
  )
}

function BlockHeading({ block, count }: { block: LeadPriority["block"]; count: number }) {
  return (
    <p className="px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      {t.leads.priority.blockTitles[block]}
      <span className="ml-1.5 font-normal tabular-nums">· {count}</span>
    </p>
  )
}
