import { NextResponse } from "next/server"
import { FieldValue, type DocumentSnapshot } from "firebase-admin/firestore"
import { getAdminDb, isAdminNotConfigured } from "@/lib/firebase/admin"
import { resolveByKey } from "@/lib/website/integration-store"
import { allow } from "@/lib/website/rate-limit"
import { keyLooksValid } from "@/lib/website-leads"
import { STAGE_LABELS } from "@/lib/constants"
import { checkExpectedWorkspace, EXPECTED_WORKSPACE_HEADER } from "@/lib/website/workspace-assertion"
import {
  appointmentNotesFor,
  appointmentStatusFor,
  appointmentTypeFor,
  integrationAppointmentId,
  integrationEventDocId,
  isStaleEvent,
  nextStageFor,
  parseLeadStatus,
  resolveEventId,
} from "@/lib/website-lead-status"
import type { Appointment, Lead, LeadType, WebFormSubmission } from "@/types"

export const runtime = "nodejs"

/**
 * SERVER-TO-SERVER endpoint: an integration (the WhatsApp appointment bot)
 * reports what happened with a prospect it already sent to /api/website/leads.
 *
 * Same trust model as /api/website/leads: the ONLY credential is the
 * integration key; the workspace it resolves to is the only one this request
 * can touch — the lead is looked up INSIDE that workspace and re-checked
 * before any write. No CORS headers and no OPTIONS handler, on purpose.
 *
 * Idempotent: the integration's meeting maps to a deterministic appointment
 * id, answers are merged by key and stage moves only happen from the stages
 * allowed in lib/website-lead-status.ts — a retry of the same report changes
 * nothing the second time.
 *
 * Stronger guarantees when the integration sends them (all optional, so older
 * integrations keep working unchanged):
 *  - `eventId` / `Idempotency-Key`: the result is recorded in
 *    `integrationEvents/{hash(workspace, eventId)}` IN THE SAME TRANSACTION as
 *    the writes; a replay returns that result with `replayed: true` and writes
 *    nothing.
 *  - `occurredAt`: per meeting, the last applied time is kept in
 *    `integrationEventCursors/{appointmentId}`; an older report is ignored
 *    (`ignored: "stale_event"`) so a late replay cannot undo newer state.
 *  - `X-Expected-Workspace`: see lib/website/workspace-assertion.ts.
 * Both collections are written only here with the Admin SDK; Firestore Rules
 * keep them closed to every client through the catch-all deny.
 */
const INTEGRATION_EVENTS = "integrationEvents"
const INTEGRATION_EVENT_CURSORS = "integrationEventCursors"

const json = (body: unknown, status = 200) => NextResponse.json(body, { status })

/** Who the timeline shows for these writes (see actorByRole.integration in lib/i18n.ts). */
const ACTOR_ID = "integration:whatsapp-bot"
const ACTOR_ROLE = "integration"

function log(stage: string, detail: Record<string, unknown> = {}) {
  console.log(`[website/leads/status] ${stage}`, JSON.stringify(detail))
}

export async function POST(request: Request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown"
  if (!allow(`ls-ip:${ip}`, 60)) return json({ error: "rate_limited" }, 429)

  const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? ""
  const key = (request.headers.get("x-integration-key")?.trim() || bearer) ?? ""
  if (!keyLooksValid(key)) {
    log("auth_failed", { reason: key ? "malformed_key" : "missing_key", status: 401 })
    return json({ error: "unauthorized" }, 401)
  }
  if (!allow(`ls-key:${key.slice(0, 12)}`, 240)) return json({ error: "rate_limited" }, 429)

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({ error: "invalid_body" }, 400)
  }
  const parsed = parseLeadStatus(body)
  if (!parsed.ok) {
    log("validation_failed", { fields: parsed.errors.map((e) => `${e.field}:${e.reason}`), status: 400 })
    return json({ error: "validation", details: parsed.errors }, 400)
  }
  const p = parsed.payload
  const idem = resolveEventId(p.eventId, request.headers.get("idempotency-key"))
  if (!idem.ok) {
    log("validation_failed", { fields: [`eventId:${idem.error}`], status: 400 })
    return json({ error: idem.error }, 400)
  }
  const eventId = idem.eventId

  try {
    const integration = await resolveByKey(key)
    if (!integration || integration.status !== "connected") {
      log("auth_failed", { reason: integration ? "integration_disabled" : "key_not_found", status: 401 })
      return json({ error: "unauthorized" }, 401)
    }
    const workspaceId = integration.workspaceId
    const assertion = checkExpectedWorkspace(request.headers.get(EXPECTED_WORKSPACE_HEADER), workspaceId)
    if (!assertion.ok) {
      // Never echo the key's real workspace: the caller learns only that it is not the one expected.
      log(assertion.error, { workspaceId, event: p.event, status: assertion.status })
      return json({ error: assertion.error }, assertion.status)
    }
    const db = getAdminDb()
    const leads = db.collection("leads")
    const appointments = db.collection("appointments")
    const ledgerRef = eventId ? db.collection(INTEGRATION_EVENTS).doc(integrationEventDocId(workspaceId, eventId)) : null

    const result = await db.runTransaction(async (tx) => {
      // --- Idempotency ledger first: a replay of an applied event writes nothing.
      if (ledgerRef) {
        const prior = await tx.get(ledgerRef)
        if (prior.exists) {
          const stored = prior.data() as { workspaceId?: string; result?: Record<string, unknown> }
          if (stored.workspaceId === workspaceId) return { replayed: true as const, ...(stored.result ?? {}) }
        }
      }

      // --- Find the prospect, always inside THIS workspace.
      let snap: DocumentSnapshot | null = null
      if (p.prospectId) {
        const byId = await tx.get(leads.doc(p.prospectId))
        if (byId.exists && (byId.data() as Lead).workspaceId === workspaceId) snap = byId
      }
      if (!snap && p.externalId) {
        const q = await tx.get(
          leads.where("workspaceId", "==", workspaceId).where("webForm.externalId", "==", p.externalId).limit(1),
        )
        snap = q.docs[0] ?? null
      }
      if (!snap || !snap.exists) return { error: "lead_not_found" as const }
      const lead = snap.data() as Lead
      if (lead.workspaceId !== workspaceId) return { error: "lead_not_found" as const }
      if (lead.archived === true) return { error: "lead_archived" as const }
      const leadRef = snap.ref
      const leadType: LeadType = lead.leadType ?? "sales"
      const now = new Date().toISOString()

      // --- Reads first (Firestore transactions: all reads before writes).
      const apptRef = p.appointment ? appointments.doc(integrationAppointmentId(workspaceId, p.appointment.ref)) : null
      const prevRef = p.previousRef ? appointments.doc(integrationAppointmentId(workspaceId, p.previousRef)) : null
      const apptSnap = apptRef ? await tx.get(apptRef) : null
      const prevSnap = prevRef ? await tx.get(prevRef) : null
      const cursorRef = apptRef ? db.collection(INTEGRATION_EVENT_CURSORS).doc(apptRef.id) : null
      const cursorSnap = cursorRef ? await tx.get(cursorRef) : null
      const lastApplied = cursorSnap?.exists ? (cursorSnap.data() as { occurredAt?: string }).occurredAt : undefined
      const scheduled = await tx.get(
        appointments.where("workspaceId", "==", workspaceId).where("leadId", "==", leadRef.id).where("status", "==", "scheduled"),
      )

      // --- Reports that must change nothing. They are still recorded in the ledger, so a retry of
      // the same eventId answers the same way.
      const ignore = (reason: "stale_event" | "appointment_cancelled") => {
        const ignored = { leadId: leadRef.id, stage: lead.stage, stageMoved: false, appointmentId: null, ignored: reason }
        if (ledgerRef && eventId) {
          tx.set(ledgerRef, { workspaceId, eventId, event: p.event, leadId: leadRef.id, result: ignored, createdAt: now, createdAtServer: FieldValue.serverTimestamp() })
        }
        return ignored
      }
      // An older report than the last one applied to this meeting.
      if (isStaleEvent(p.occurredAt, lastApplied)) return ignore("stale_event")

      // --- The integration's own meeting.
      const status = appointmentStatusFor(p.event)
      // A cancelled meeting is final for the integration: a late "scheduled/confirmed" (a replay,
      // an old bot without occurredAt, or a client confirming one that a person cancelled here)
      // never brings it back. A new meeting always arrives with a new ref.
      const current = apptSnap?.exists ? (apptSnap.data() as Appointment) : null
      if (current && current.createdBy === ACTOR_ID && current.status === "cancelled" && status === "scheduled") {
        return ignore("appointment_cancelled")
      }
      let appointmentId: string | null = null
      if (apptRef && p.appointment && status) {
        const a = p.appointment
        const existing = apptSnap?.exists ? (apptSnap.data() as Appointment) : null
        // Only its own documents: a same-id document created by somebody else is never overwritten.
        if (existing && existing.createdBy !== ACTOR_ID) return { error: "appointment_conflict" as const }
        const confirmed = p.event === "appointment_confirmed" || (existing?.notes ?? "").includes("✅ Confirmada")
        const type = appointmentTypeFor(a)
        const doc: Omit<Appointment, "id"> = {
          workspaceId,
          leadId: leadRef.id,
          leadName: existing?.leadName ?? lead.name,
          leadType,
          assignedToId: existing?.assignedToId ?? lead.assignedToId ?? "",
          scheduledAt: a.scheduledAt,
          durationMinutes: a.durationMinutes,
          type,
          status,
          notes: appointmentNotesFor(a, confirmed && status === "scheduled"),
          ...(type === "demo" && a.location ? { location: a.location } : {}),
          createdBy: existing?.createdBy ?? ACTOR_ID,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        }
        // set (not merge) keeps the document within the exact shape the Rules allow.
        tx.set(apptRef, doc)
        appointmentId = apptRef.id
      }
      if (prevRef && prevSnap?.exists && p.event === "appointment_rescheduled") {
        const prev = prevSnap.data() as Appointment
        if (prev.createdBy === ACTOR_ID && prev.workspaceId === workspaceId && prev.status === "scheduled") {
          tx.update(prevRef, { status: "cancelled", updatedAt: now })
        }
      }

      // --- Stage.
      // A cancellation only sends the lead back to follow-up when it was its LAST open meeting.
      const otherScheduled = scheduled.docs.some((d) => d.id !== appointmentId && d.id !== prevRef?.id)
      const to = nextStageFor(leadType, lead.stage, p.event, otherScheduled)

      // --- Lead fields the integration owns: its answers, the gift, the schedule text.
      const webForm: WebFormSubmission = {
        ...(lead.webForm ?? { form: "whatsapp-bot" }),
        ...(p.externalId && !lead.webForm?.externalId ? { externalId: p.externalId } : {}),
        answers: { ...(lead.webForm?.answers ?? {}), ...(p.answers ?? {}) },
        ...(p.gift ? { gift: p.gift } : {}),
        ...(p.schedulePreference ? { schedulePreference: p.schedulePreference } : {}),
      }
      const leadPatch: Record<string, string | WebFormSubmission> = { webForm, updatedAt: now }
      // The bot did talk to this person on WhatsApp: that is a real first contact.
      if (!lead.lastContactAt) leadPatch.lastContactAt = now
      if (to && to !== lead.stage) leadPatch.stage = to
      tx.update(leadRef, leadPatch)

      if (to && to !== lead.stage) {
        tx.set(leadRef.collection("activities").doc(), {
          workspaceId,
          leadId: leadRef.id,
          type: "stage_change",
          actorId: ACTOR_ID,
          actorRole: ACTOR_ROLE,
          createdAt: now,
          createdAtServer: FieldValue.serverTimestamp(),
          payload: { from: lead.stage, to, fromLabel: STAGE_LABELS[lead.stage], toLabel: STAGE_LABELS[to] },
        })
      }
      const applied = { leadId: leadRef.id, stage: to ?? lead.stage, stageMoved: Boolean(to && to !== lead.stage), appointmentId }
      if (cursorRef && appointmentId && p.occurredAt) {
        tx.set(cursorRef, { workspaceId, appointmentId, occurredAt: p.occurredAt, eventId: eventId ?? null, updatedAt: now })
      }
      if (ledgerRef && eventId) {
        tx.set(ledgerRef, { workspaceId, eventId, event: p.event, leadId: leadRef.id, result: applied, createdAt: now, createdAtServer: FieldValue.serverTimestamp() })
      }
      return applied
    })

    if ("error" in result && result.error) {
      const code: string = result.error
      const http = code === "lead_not_found" ? 404 : 409
      log(code, { workspaceId, event: p.event, status: http })
      return json({ error: code }, http)
    }
    const r = result as { leadId: string; stage: string; stageMoved: boolean; appointmentId: string | null; replayed?: true; ignored?: string }
    log(r.replayed ? "replayed" : r.ignored ? "ignored" : "ok", { workspaceId, event: p.event, prospectId: r.leadId, stageMoved: Boolean(r.stageMoved) && !r.replayed, ignored: r.ignored ?? null, status: 200 })
    return json({
      success: true,
      ok: true,
      prospectId: r.leadId,
      stage: r.stage,
      stageMoved: Boolean(r.stageMoved) && !r.replayed,
      appointmentId: r.appointmentId ?? null,
      ...(r.replayed ? { replayed: true } : {}),
      ...(r.ignored ? { ignored: r.ignored } : {}),
    })
  } catch (err) {
    if (isAdminNotConfigured(err)) {
      log("server_not_configured", { status: 503 })
      return json({ error: "server_not_configured" }, 503)
    }
    log("internal_error", { status: 500, message: err instanceof Error ? err.message : String(err) })
    console.error("[website/leads/status] stack", err)
    return json({ error: "internal" }, 500)
  }
}
