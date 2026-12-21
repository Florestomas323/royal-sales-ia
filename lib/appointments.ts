import { PIPELINES } from "@/lib/constants"
import { aInputEnZona, deInputEnZona, inicioDelDia } from "@/lib/workspace-time"
import type {
  Appointment, AppointmentLocation, AppointmentStatus, AppointmentType, LeadType, UserRole,
} from "@/types"

/**
 * Pure helpers for the operational calendar. No Firestore, no React.
 */

/** Meeting types offered per pipeline: sales and recruiting never mix. */
export const APPOINTMENT_TYPES: Record<LeadType, AppointmentType[]> = {
  sales: ["demo", "follow_up", "closing", "other"],
  recruiting: ["interview", "orientation", "follow_up", "other"],
}

export const DURATIONS = [15, 30, 45, 60, 90] as const

export function typesFor(leadType: LeadType): AppointmentType[] {
  return APPOINTMENT_TYPES[leadType] ?? APPOINTMENT_TYPES.sales
}

export function isValidType(leadType: LeadType, type: AppointmentType): boolean {
  return typesFor(leadType).includes(type)
}

/** An appointment is only open while it is still `scheduled`. */
export function isOpen(appointment: Pick<Appointment, "status">): boolean {
  return appointment.status === "scheduled"
}

export function isPast(appointment: Pick<Appointment, "scheduledAt">, now = new Date()): boolean {
  const at = Date.parse(appointment.scheduledAt)
  return Number.isFinite(at) && at < now.getTime()
}

/**
 * Who may create, reschedule, cancel or complete an appointment.
 * Mirrors the lead permissions: admins and managers act on their whole
 * workspace, a rep only on meetings assigned to them, a viewer never writes.
 */
export interface CalendarActor {
  role: UserRole | null
  userId: string | null
  workspaceId: string | null
  isSuperAdmin: boolean
}

export function canManageAppointment(
  actor: CalendarActor,
  appointment: Pick<Appointment, "workspaceId" | "assignedToId"> & Partial<Pick<Appointment, "createdBy">>,
): boolean {
  if (actor.isSuperAdmin) return true
  if (!actor.workspaceId || actor.workspaceId !== appointment.workspaceId) return false
  if (actor.role === "client_admin" || actor.role === "manager") return true
  // Telemarketing: the meetings assigned to them AND the ones they booked
  // (an admin may have handed one to somebody else afterwards).
  if (actor.role === "sales_rep") {
    return !!actor.userId && (appointment.assignedToId === actor.userId || appointment.createdBy === actor.userId)
  }
  return false // viewer: read-only
}

/**
 * Who may BOOK a meeting on a given lead (Tomas, 2026-12-21): super admin
 * anywhere; client_admin, manager and Telemarketing on ANY active lead of
 * their own workspace — a rep confirms meetings for prospects that are not
 * necessarily assigned to them. The meeting is then assigned to the rep
 * (see bookingAssignee). viewer never books. Same check in
 * app/api/appointments/route.ts and the create branch of firestore.rules.
 */
export function canBookOnLead(
  actor: Pick<CalendarActor, "role" | "workspaceId" | "isSuperAdmin">,
  lead: { workspaceId: string; archived?: boolean },
): boolean {
  if (lead.archived === true) return false
  if (actor.isSuperAdmin) return true
  if (!actor.workspaceId || actor.workspaceId !== lead.workspaceId) return false
  return actor.role === "client_admin" || actor.role === "manager" || actor.role === "sales_rep"
}

/** Admins and managers may book on behalf of another member; a rep books for themself. */
export function canBookForOthers(actor: Pick<CalendarActor, "role" | "isSuperAdmin">): boolean {
  return actor.isSuperAdmin || actor.role === "client_admin" || actor.role === "manager"
}

/**
 * Whether cancelling / missing a meeting may also move ITS LEAD back to
 * follow-up in the same write. A rep can only write leads assigned to them
 * (firestore.rules), so on somebody else's lead only the meeting changes.
 */
export function canMoveLeadStage(
  actor: { role: UserRole; userId: string },
  lead: { assignedToId?: string | null },
): boolean {
  if (actor.role === "super_admin" || actor.role === "client_admin" || actor.role === "manager") return true
  return actor.role === "sales_rep" && !!lead.assignedToId && lead.assignedToId === actor.userId
}

/** Whether this person may schedule at all (viewer cannot). */
export function canSchedule(actor: CalendarActor): boolean {
  return (
    actor.isSuperAdmin ||
    actor.role === "client_admin" ||
    actor.role === "manager" ||
    actor.role === "sales_rep"
  )
}

/**
 * <input type="datetime-local"> value → ISO, and back, read in `zone`: the
 * workspace's configured timezone, so the form shows the same hour as the
 * calendar. `null` (no zone configured) keeps the device's zone, as before.
 */
export function toLocalInput(iso: string, zone: string | null = null): string {
  return aInputEnZona(iso, zone)
}

export function fromLocalInput(value: string, zone: string | null = null): string | null {
  if (!value) return null
  return deInputEnZona(value, zone)
}

/** Default: next full hour, so the form never opens on a past minute. */
export function defaultScheduledAt(now = new Date()): string {
  const d = new Date(now)
  d.setMinutes(0, 0, 0)
  d.setHours(d.getHours() + 1)
  return d.toISOString()
}

/**
 * A sales DEMO happens at the customer's home, so it cannot be scheduled
 * without knowing where. Everything else may be filled in later.
 */
export function requiresLocation(leadType: LeadType, type: AppointmentType): boolean {
  return leadType === "sales" && type === "demo"
}

export const EMPTY_LOCATION: AppointmentLocation = {
  addressLine1: "", city: "", state: "", postalCode: "",
}

export interface LocationErrors {
  addressLine1?: boolean
  city?: boolean
  state?: boolean
  postalCode?: boolean
}

const filled = (v: string | undefined) => typeof v === "string" && v.trim().length > 0

/** Which required address fields are missing. Empty object = complete. */
export function validateLocation(location: AppointmentLocation | null | undefined): LocationErrors {
  const errors: LocationErrors = {}
  if (!filled(location?.addressLine1)) errors.addressLine1 = true
  if (!filled(location?.city)) errors.city = true
  if (!filled(location?.state)) errors.state = true
  if (!filled(location?.postalCode)) errors.postalCode = true
  return errors
}

export function isCompleteLocation(location: AppointmentLocation | null | undefined): boolean {
  return Object.keys(validateLocation(location)).length === 0
}

/** True when the person typed nothing at all: an optional address stays absent. */
export function isBlankLocation(location: AppointmentLocation | null | undefined): boolean {
  if (!location) return true
  return !filled(location.addressLine1) && !filled(location.addressLine2)
    && !filled(location.city) && !filled(location.state) && !filled(location.postalCode)
}

/** Trims and drops an empty addressLine2 so no blank field is stored. */
export function normalizeLocation(location: AppointmentLocation): AppointmentLocation {
  const line2 = location.addressLine2?.trim()
  return {
    addressLine1: location.addressLine1.trim(),
    ...(line2 ? { addressLine2: line2 } : {}),
    city: location.city.trim(),
    state: location.state.trim(),
    postalCode: location.postalCode.trim(),
  }
}

/** "123 Main St Apt 4, Irving, TX 75061" — one readable line. */
export function formatLocation(location: AppointmentLocation | null | undefined): string {
  if (!location) return ""
  const street = [location.addressLine1, location.addressLine2].filter(filled).join(" ")
  const region = [location.state, location.postalCode].filter(filled).join(" ")
  return [street, location.city, region].filter((p) => p.trim().length > 0).join(", ")
}

export interface AppointmentDraftErrors {
  scheduledAt?: string
  type?: string
  duration?: string
  location?: LocationErrors
}

/** Validation shared by create and reschedule. */
export function validateDraft(input: {
  scheduledAt: string | null
  leadType: LeadType
  type: AppointmentType
  durationMinutes: number
  location?: AppointmentLocation | null
}): AppointmentDraftErrors {
  const errors: AppointmentDraftErrors = {}
  if (!input.scheduledAt || Number.isNaN(Date.parse(input.scheduledAt))) {
    errors.scheduledAt = "invalid_date"
  }
  if (!isValidType(input.leadType, input.type)) errors.type = "invalid_type"
  if (!Number.isFinite(input.durationMinutes) || input.durationMinutes <= 0) {
    errors.duration = "invalid_duration"
  }
  // A demo needs a complete address; an optional one is either blank or
  // complete — half an address helps nobody find the house.
  const mandatory = requiresLocation(input.leadType, input.type)
  if (mandatory || !isBlankLocation(input.location)) {
    const problems = validateLocation(input.location)
    if (Object.keys(problems).length > 0) errors.location = problems
  }
  return errors
}

export function hasErrors(errors: AppointmentDraftErrors): boolean {
  return Object.keys(errors).length > 0
}

/** Upcoming first, then past ones newest-first — the useful order on a phone. */
export function sortForAgenda(appointments: Appointment[], now = new Date()): Appointment[] {
  const time = (a: Appointment) => Date.parse(a.scheduledAt) || 0
  const upcoming = appointments.filter((a) => time(a) >= now.getTime()).sort((a, b) => time(a) - time(b))
  const past = appointments.filter((a) => time(a) < now.getTime()).sort((a, b) => time(b) - time(a))
  return [...upcoming, ...past]
}

export type DateFilter = "upcoming" | "today" | "week" | "past" | "all"

/** "Today" and "this week" are the days of `zone` (the workspace's), or the device's when null. */
export function matchesDateFilter(
  appointment: Pick<Appointment, "scheduledAt">,
  filter: DateFilter,
  now = new Date(),
  zone: string | null = null,
): boolean {
  const at = Date.parse(appointment.scheduledAt)
  if (!Number.isFinite(at)) return filter === "all"
  const start = inicioDelDia(now, zone)
  switch (filter) {
    case "today":
      return at >= start && at < inicioDelDia(now, zone, 1)
    case "week":
      return at >= start && at < inicioDelDia(now, zone, 7)
    case "upcoming":
      return at >= now.getTime()
    case "past":
      return at < now.getTime()
    default:
      return true
  }
}

/**
 * The stage a lead would sit in for this pipeline's meeting stage. EXPOSED
 * BUT NOT APPLIED: Phase I never moves a lead automatically, because the
 * model has no explicit, audited "appointment scheduled" transition.
 */
export function meetingStageFor(leadType: LeadType): string {
  return leadType === "sales" ? "appointment" : "rec_interview"
}

export { PIPELINES }
export type { AppointmentStatus, AppointmentType }

/**
 * Leads offered by the Calendar's "Agendar cita" picker: active, bookable by
 * this person (canBookOnLead) and matching the search on name or phone.
 * Newest first, capped so a phone never renders thousands of rows.
 */
export function leadsToBook<L extends { id: string; name: string; phone?: string | null; workspaceId: string; archived?: boolean; createdAt?: string }>(
  leads: L[],
  actor: Pick<CalendarActor, "role" | "workspaceId" | "isSuperAdmin">,
  search: string,
  limit = 30,
): L[] {
  const q = search.trim().toLowerCase()
  const digits = q.replace(/\D/g, "")
  return leads
    .filter((l) => canBookOnLead(actor, l))
    .filter((l) =>
      !q
      || l.name.toLowerCase().includes(q)
      || (digits.length >= 3 && (l.phone ?? "").replace(/\D/g, "").includes(digits)),
    )
    .sort((a, b) => (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0))
    .slice(0, limit)
}
