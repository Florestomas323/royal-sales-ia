import { PIPELINES, STAGE_LABELS } from "@/lib/constants"
import { t } from "@/lib/i18n"
import { displayStage, isActiveLead, isLost, isWon, leadTypeOf, phoneDigitsForDialing } from "@/lib/leads"
import type { Appointment, Lead, LeadTemperature, PipelineStage } from "@/types"

/**
 * WORK-QUEUE ORDER for Prospectos ("Prioridad"), approved by the owner.
 *
 * Pure: no Firestore, no React, no clock of its own (`now` is a parameter).
 * Nothing here is written to the lead: `lead.score` / `lead.temperature`
 * stay the stored placeholders (LEAD_SCORING_ENABLED is still false), and the
 * Telemarketing rep's right to edit those stored fields is irrelevant to this
 * order, because it is DERIVED on every render from real fields.
 *
 * The list is ordered by BLOCK first, then by a per-block key:
 *   1 Cita inminente        — open meeting in ≤3 h, or passed <12 h ago with no result
 *   2 Nuevos y reactivados  — no first contact (or wrote again after it), entry <48 h
 *   3 Compromisos de hoy    — follow-up due today, meeting in 3–24 h, meeting
 *                             with no result >12 h, no-show/cancel <72 h
 *   4 Datos por corregir    — no dialable phone
 *   5 En trabajo            — the rest; ordered by the derived score
 *   6 Sin contactar vencido — never contacted, entry ≥48 h
 *   7 Cerrados              — won, lost or in the trash (bottom, newest first)
 *
 * The score is computed ONLY for block 5. Blocks 1–4 and 6 carry an action
 * label instead, so a lead that just arrived is never shown as "Frío".
 */

export const HOUR_MS = 60 * 60 * 1000
export const DAY_MS = 24 * HOUR_MS

/** A lead stops being "new" this long after its (re)entry. */
export const NEW_WINDOW_MS = 48 * HOUR_MS
/** A meeting this close is "imminent" (block 1). */
export const IMMINENT_AHEAD_MS = 3 * HOUR_MS
/** A meeting that passed this recently, with no result marked, stays in block 1. */
export const IMMINENT_GRACE_MS = 12 * HOUR_MS
/** A meeting within this horizon needs confirming today (block 3). */
export const CONFIRM_AHEAD_MS = 24 * HOUR_MS
/** A no-show / cancellation this recent needs rescheduling (block 3). */
export const RESCHEDULE_WINDOW_MS = 72 * HOUR_MS
/** receivedAt must exceed createdAt by more than this to count as a re-submission. */
export const RESUBMISSION_MIN_GAP_MS = 60 * 1000
/** Score halves every this many days without a meaningful event. Calibrate with real data. */
export const SCORE_HALF_LIFE_DAYS = 21
/** Provisional thresholds (block 5 only). Calibrate with real data. */
export const HOT_THRESHOLD = 45
export const WARM_THRESHOLD = 20

export type PriorityBlock = 1 | 2 | 3 | 4 | 5 | 6 | 7

export type PriorityActionKind =
  | "appointment_soon" // block 1, meeting ahead
  | "appointment_result" // meeting passed, no result marked (blocks 1 / 3)
  | "new" // block 2
  | "reactivated" // block 2
  | "follow_up_due" // block 3
  | "confirm_appointment" // block 3
  | "reschedule" // block 3
  | "fix_phone" // block 4
  | "working" // block 5
  | "scheduled_call" // block 5, a future "Llamar después"
  | "appointment_later" // block 5, meeting beyond 24 h
  | "stale_new" // block 6
  | "closed" // block 7

export interface PriorityAction {
  kind: PriorityActionKind
  /** Reference instant for the label: meeting time, entry time, due time. */
  at: number | null
}

export interface LeadPriority {
  block: PriorityBlock
  /** Ascending within the block. */
  sortKey: number
  action: PriorityAction
  /** Derived 0–100, ONLY in block 5. Never stored. */
  score: number | null
  temperature: LeadTemperature | null
  /** Why the score is what it is (block 5 only), in display order. */
  reasons: PriorityReason[]
  /** Open meeting that already started: target of "Fue cita". */
  resultAppointmentId: string | null
  /** When the lead (re)entered: createdAt, or a later re-submission. */
  entryAt: number
}

export type PriorityReason =
  | { kind: "stage"; stage: PipelineStage }
  | { kind: "appointment"; status: Appointment["status"]; future: boolean }
  | { kind: "resubmitted" }
  | { kind: "schedule_preference" }
  | { kind: "roulette" }
  | { kind: "idle_days"; days: number }

export type PriorityLead = Pick<
  Lead,
  | "id"
  | "workspaceId"
  | "leadType"
  | "stage"
  | "phone"
  | "createdAt"
  | "receivedAt"
  | "lastContactAt"
  | "nextFollowUpAt"
  | "archived"
  | "webForm"
>

export type PriorityAppointment = Pick<
  Appointment,
  "id" | "workspaceId" | "leadId" | "scheduledAt" | "status" | "updatedAt"
>

/* -------------------------------------------------------------------------- */
/*  Small helpers                                                              */
/* -------------------------------------------------------------------------- */

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null
  const v = Date.parse(iso)
  return Number.isFinite(v) ? v : null
}

/**
 * Points for how far the pipeline says the lead is (max with the meeting,
 * never summed). Read through `displayStage`, i.e. the CURRENT pipelines
 * (Nuevo → Demostración agendada → Seguimiento; candidates: Nuevo → Entrevista
 * → Seguimiento). Retired stored values (contacted, interested, rec_qualified…)
 * score as the column they are shown in, so a lead scores what the team sees.
 * Being contacted earns nothing by itself: an attempt is not intent.
 */
const STAGE_POINTS: Partial<Record<PipelineStage, number>> = {
  new_lead: 0,
  follow_up: 25,
  appointment: 30,
  rec_new: 0,
  rec_follow_up: 25,
  rec_interview: 30,
}

/** Stage names in reasons use the pipeline's own labels, lower-cased. */
const STAGE_REASON: Partial<Record<PipelineStage, string>> = Object.fromEntries(
  Object.entries(STAGE_LABELS).map(([k, v]) => [k, v.toLowerCase()]),
)

const SIGNALS_CAP = 50
const RESUBMISSION_POINTS = 35
const SCHEDULE_PREFERENCE_POINTS = 20
const ROULETTE_POINTS = 5

/** When the lead (re)entered: a later `receivedAt` is a re-submission. */
export function entryAt(lead: Pick<Lead, "createdAt" | "receivedAt">): number {
  const created = ms(lead.createdAt) ?? 0
  const received = ms(lead.receivedAt)
  return received !== null && received > created + RESUBMISSION_MIN_GAP_MS ? received : created
}

/** The person submitted the form again after the lead was created. */
export function wasResubmitted(lead: Pick<Lead, "createdAt" | "receivedAt">): boolean {
  return entryAt(lead) > (ms(lead.createdAt) ?? 0)
}

/** Re-submitted AFTER our last contact (or with no contact at all). */
export function isReactivated(lead: Pick<Lead, "createdAt" | "receivedAt" | "lastContactAt">): boolean {
  if (!wasResubmitted(lead)) return false
  const contact = ms(lead.lastContactAt)
  return contact === null || entryAt(lead) > contact
}

/**
 * No contact recorded and still shown in the pipeline's first column (the
 * retired "Contactar" stages are displayed there too).
 */
export function isUncontacted(lead: Pick<Lead, "leadType" | "stage" | "lastContactAt">): boolean {
  if (ms(lead.lastContactAt) !== null) return false
  return displayStage(lead) === PIPELINES[leadTypeOf(lead)].initial
}

export function hasDialablePhone(lead: Pick<Lead, "phone">): boolean {
  return phoneDigitsForDialing(lead.phone) !== null
}

/** End of the local calendar day of `now` (the device's time zone). */
export function endOfLocalDay(now: number): number {
  const d = new Date(now)
  d.setHours(23, 59, 59, 999)
  return d.getTime()
}

/** Appointments grouped by lead, keeping only those of the lead's own workspace. */
export function appointmentsByLead<A extends PriorityAppointment>(appointments: readonly A[]): Map<string, A[]> {
  const map = new Map<string, A[]>()
  for (const a of appointments) {
    if (!a.leadId) continue
    const list = map.get(a.leadId)
    if (list) list.push(a)
    else map.set(a.leadId, [a])
  }
  return map
}

export function temperatureFor(score: number): LeadTemperature {
  if (score >= HOT_THRESHOLD) return "hot"
  if (score >= WARM_THRESHOLD) return "warm"
  return "cold"
}

/* -------------------------------------------------------------------------- */
/*  Score (block 5 only)                                                       */
/* -------------------------------------------------------------------------- */

function appointmentPoints(a: PriorityAppointment, now: number): number {
  const at = ms(a.scheduledAt)
  switch (a.status) {
    case "scheduled":
      return at !== null && at > now ? 50 : 30
    case "completed":
      return 40
    case "no_show":
      return 20
    case "cancelled":
      return 10
  }
}

/**
 * 0–100: progress (max of stage and meeting, never both) + signals the
 * PROSPECT gave, times a recency factor. Outbound effort by the rep is not
 * intent and earns nothing; `lastContactAt` only feeds recency (v1 proxy).
 */
export function derivedScore(
  lead: PriorityLead,
  appointments: readonly PriorityAppointment[],
  now: number,
): { score: number; reasons: PriorityReason[] } {
  const reasons: PriorityReason[] = []
  const stage = displayStage(lead)
  const stagePoints = STAGE_POINTS[stage] ?? 0

  let bestAppt: PriorityAppointment | null = null
  let apptPoints = 0
  let hasFuture = false
  let lastPastMeeting: number | null = null
  for (const a of appointments) {
    const at = ms(a.scheduledAt)
    if (a.status === "scheduled" && at !== null && at > now) hasFuture = true
    if (at !== null && at <= now && a.status !== "cancelled") {
      lastPastMeeting = lastPastMeeting === null ? at : Math.max(lastPastMeeting, at)
    }
    const p = appointmentPoints(a, now)
    if (p > apptPoints) {
      apptPoints = p
      bestAppt = a
    }
  }

  const progress = Math.max(stagePoints, apptPoints)
  if (bestAppt && apptPoints >= stagePoints) {
    const at = ms(bestAppt.scheduledAt)
    reasons.push({ kind: "appointment", status: bestAppt.status, future: at !== null && at > now })
  } else if (stagePoints > 0) {
    reasons.push({ kind: "stage", stage })
  }

  let signals = 0
  if (wasResubmitted(lead)) {
    signals += RESUBMISSION_POINTS
    reasons.push({ kind: "resubmitted" })
  }
  if (lead.webForm?.schedulePreference?.trim()) {
    signals += SCHEDULE_PREFERENCE_POINTS
    reasons.push({ kind: "schedule_preference" })
  }
  if (lead.webForm?.rouletteSpun === true) {
    signals += ROULETTE_POINTS
    reasons.push({ kind: "roulette" })
  }
  signals = Math.min(SIGNALS_CAP, signals)

  let factor = 1
  if (!hasFuture) {
    const lastEvent = Math.max(entryAt(lead), ms(lead.lastContactAt) ?? 0, lastPastMeeting ?? 0)
    const idleDays = Math.max(0, (now - lastEvent) / DAY_MS)
    factor = 0.5 ** (idleDays / SCORE_HALF_LIFE_DAYS)
    if (idleDays >= 7) reasons.push({ kind: "idle_days", days: Math.floor(idleDays) })
  }

  const score = Math.max(0, Math.min(100, Math.round((progress + signals) * factor)))
  return { score, reasons }
}

/* -------------------------------------------------------------------------- */
/*  Block assignment                                                           */
/* -------------------------------------------------------------------------- */

function result(
  block: PriorityBlock,
  sortKey: number,
  action: PriorityAction,
  entry: number,
  extra: Partial<Pick<LeadPriority, "score" | "temperature" | "reasons" | "resultAppointmentId">> = {},
): LeadPriority {
  return {
    block,
    sortKey,
    action,
    entryAt: entry,
    score: extra.score ?? null,
    temperature: extra.temperature ?? null,
    reasons: extra.reasons ?? [],
    resultAppointmentId: extra.resultAppointmentId ?? null,
  }
}

/**
 * Where one lead sits in the work queue. `appointments` may contain any
 * meetings; only this lead's, in this lead's workspace, are considered.
 */
export function leadPriority(
  lead: PriorityLead,
  appointments: readonly PriorityAppointment[],
  now: number,
): LeadPriority {
  const entry = entryAt(lead)
  const own = appointments.filter((a) => a.leadId === lead.id && a.workspaceId === lead.workspaceId)

  // 7 — closed or in the trash: nothing to do; newest first at the bottom.
  if (!isActiveLead(lead) || isWon(lead) || isLost(lead)) {
    return result(7, -entry, { kind: "closed", at: null }, entry)
  }

  const open = own
    .map((a) => ({ a, at: ms(a.scheduledAt) }))
    .filter((x): x is { a: PriorityAppointment; at: number } => x.a.status === "scheduled" && x.at !== null)
    .sort((x, y) => x.at - y.at)

  // 1 — imminent meeting, or one that just passed without a result.
  const imminent = open.find((x) => x.at >= now - IMMINENT_GRACE_MS && x.at <= now + IMMINENT_AHEAD_MS)
  if (imminent) {
    const started = imminent.at <= now
    return result(
      1,
      imminent.at,
      { kind: started ? "appointment_result" : "appointment_soon", at: imminent.at },
      entry,
      { resultAppointmentId: started ? imminent.a.id : null },
    )
  }

  const followUp = ms(lead.nextFollowUpAt)
  const endOfToday = endOfLocalDay(now)
  // Somebody already decided when to call: a future follow-up takes the lead
  // out of "Nuevos" (it reappears in block 3 when due, or waits in block 5).
  const snoozed = followUp !== null && followUp > now
  const dialable = hasDialablePhone(lead)
  const uncontacted = isUncontacted(lead)

  // 2 — new or reactivated, within the window, nobody scheduled it for later.
  if ((uncontacted || isReactivated(lead)) && now - entry < NEW_WINDOW_MS && !snoozed) {
    if (!dialable) return result(4, -entry, { kind: "fix_phone", at: entry }, entry)
    return result(2, -entry, { kind: isReactivated(lead) ? "reactivated" : "new", at: entry }, entry)
  }

  // 3 — commitments for today: the earliest one decides the position.
  const due: { at: number; kind: PriorityActionKind; apptId?: string }[] = []
  if (followUp !== null && followUp <= endOfToday) due.push({ at: followUp, kind: "follow_up_due" })
  const confirm = open.find((x) => x.at > now + IMMINENT_AHEAD_MS && x.at <= now + CONFIRM_AHEAD_MS)
  if (confirm) due.push({ at: confirm.at, kind: "confirm_appointment" })
  const noResult = open.find((x) => x.at < now - IMMINENT_GRACE_MS)
  if (noResult) due.push({ at: noResult.at, kind: "appointment_result", apptId: noResult.a.id })
  const hasFutureMeeting = open.some((x) => x.at > now)
  if (!hasFutureMeeting) {
    for (const a of own) {
      if (a.status !== "no_show" && a.status !== "cancelled") continue
      const changed = ms(a.updatedAt) ?? ms(a.scheduledAt)
      if (changed !== null && now - changed <= RESCHEDULE_WINDOW_MS && changed <= now) {
        due.push({ at: ms(a.scheduledAt) ?? changed, kind: "reschedule" })
      }
    }
  }
  if (due.length > 0) {
    due.sort((x, y) => x.at - y.at)
    const first = due[0]
    return result(3, first.at, { kind: first.kind, at: first.at }, entry, {
      resultAppointmentId: due.find((d) => d.apptId)?.apptId ?? null,
    })
  }

  // 4 — cannot be called at all.
  if (!dialable) return result(4, -entry, { kind: "fix_phone", at: entry }, entry)

  // 6 — never contacted and past the window (a later "Llamar después" keeps it in 5).
  if (uncontacted && !snoozed) return result(6, -entry, { kind: "stale_new", at: entry }, entry)

  // 5 — in progress: the only block ordered by score.
  const { score, reasons } = derivedScore(lead, own, now)
  const later = open.find((x) => x.at > now + CONFIRM_AHEAD_MS)
  const action: PriorityAction = later
    ? { kind: "appointment_later", at: later.at }
    : snoozed
      ? { kind: "scheduled_call", at: followUp }
      : { kind: "working", at: null }
  return result(5, -score, action, entry, { score, temperature: temperatureFor(score), reasons })
}

/** Stable comparator: block, per-block key, newest entry, id. */
export function comparePriorityResults(
  a: { id: string; priority: LeadPriority },
  b: { id: string; priority: LeadPriority },
): number {
  if (a.priority.block !== b.priority.block) return a.priority.block - b.priority.block
  if (a.priority.sortKey !== b.priority.sortKey) return a.priority.sortKey - b.priority.sortKey
  if (a.priority.entryAt !== b.priority.entryAt) return b.priority.entryAt - a.priority.entryAt
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Orders leads for the work queue. Appointments are indexed once. */
export function sortByPriority<L extends PriorityLead>(
  leads: readonly L[],
  appointments: readonly PriorityAppointment[],
  now: number,
): { lead: L; priority: LeadPriority }[] {
  const byLead = appointmentsByLead(appointments)
  return leads
    .map((lead) => ({ id: lead.id, lead, priority: leadPriority(lead, byLead.get(lead.id) ?? [], now) }))
    .sort(comparePriorityResults)
    .map(({ lead, priority }) => ({ lead, priority }))
}

/* -------------------------------------------------------------------------- */
/*  Labels                                                                     */
/* -------------------------------------------------------------------------- */

/** "20 min", "5 h", "3 d" — compact, for chips. */
export function shortDuration(deltaMs: number): string {
  const m = Math.max(0, Math.round(deltaMs / 60000))
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h} h`
  return `${Math.floor(h / 24)} d`
}

function sameLocalDay(a: number, b: number): boolean {
  const x = new Date(a)
  const y = new Date(b)
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate()
}

/** "hoy 11:30", "mañana 10:00", "ayer 18:00", or "vie 18 dic 10:00" (device time zone). */
export function formatPriorityWhen(at: number, now: number): string {
  const time = new Date(at).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" })
  if (sameLocalDay(at, now)) return `hoy ${time}`
  if (sameLocalDay(at, now + DAY_MS)) return `mañana ${time}`
  if (sameLocalDay(at, now - DAY_MS)) return `ayer ${time}`
  const day = new Date(at).toLocaleDateString("es-MX", { weekday: "short", day: "numeric", month: "short" })
  return `${day} ${time}`
}

/** The action chip text for a lead's position in the queue. */
export function priorityLabel(priority: LeadPriority, now: number): string {
  const p = t.leads.priority
  const { kind, at } = priority.action
  const when = at !== null ? formatPriorityWhen(at, now) : ""
  const age = at !== null ? shortDuration(now - at) : ""
  switch (kind) {
    case "appointment_soon":
      return p.appointmentSoon(when)
    case "appointment_result":
      return p.appointmentResult(when)
    case "new":
      return p.newLead(age)
    case "reactivated":
      return p.reactivated(age)
    case "follow_up_due":
      return at !== null && at < now ? p.followUpOverdue(when) : p.followUpDue(when)
    case "confirm_appointment":
      return p.confirmAppointment(when)
    case "reschedule":
      return p.reschedule
    case "fix_phone":
      return p.fixPhone
    case "scheduled_call":
      return p.scheduledCall(when)
    case "appointment_later":
      return p.appointmentLater(when)
    case "stale_new":
      return p.staleNew(age)
    case "working":
    case "closed":
      return ""
  }
}

/** Plain-language reasons behind a block-5 score. */
export function describeReasons(reasons: readonly PriorityReason[]): string {
  const r = t.leads.priority.reasons
  if (reasons.length === 0) return r.noSignals
  return reasons
    .map((reason) => {
      switch (reason.kind) {
        case "stage":
          return STAGE_REASON[reason.stage] ?? ""
        case "appointment":
          if (reason.status === "scheduled") return reason.future ? r.appointmentFuture : r.appointmentPast
          if (reason.status === "completed") return r.appointmentCompleted
          if (reason.status === "no_show") return r.appointmentNoShow
          return r.appointmentCancelled
        case "resubmitted":
          return r.resubmitted
        case "schedule_preference":
          return r.schedulePreference
        case "roulette":
          return r.roulette
        case "idle_days":
          return r.idleDays(reason.days)
      }
    })
    .filter(Boolean)
    .join(" · ")
}
