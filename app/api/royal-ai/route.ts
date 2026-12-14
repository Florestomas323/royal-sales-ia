import { NextResponse } from "next/server"
import { getAdminDb } from "@/lib/firebase/admin"
import { authenticateRequest } from "@/lib/firebase/server-auth"
import {
  MAX_QUESTION_CHARS,
  ROYAL_AI_INTENTS,
  ROYAL_AI_LOCALE,
  SYSTEM_PROMPT,
  asksForCallQueue,
  buildLeadContext,
  buildUserPrompt,
  canUseRoyalAiOnLead,
  getRoyalAiProvider,
  leaksLeadPii,
  loadActivities,
  loadAppointments,
  loadCampaignSummary,
  loadWorkspaceQueue,
  reserveRoyalAi,
  sanitizeHistory,
  scrubText,
  settleRoyalAi,
  type RoyalAiIntent,
} from "@/lib/royal-ai"
import type { Lead } from "@/types"

/**
 * POST /api/royal-ai — asistente IA del prospecto.
 *
 * Body: { leadId, message?, intent?, history? }. NADA más se usa del cliente:
 * el workspace, la etapa, las citas y la campaña se leen aquí con el Admin
 * SDK. Un prospecto que el llamante no puede leer (otro workspace, o un
 * sales_rep no asignado) responde 404 `lead_not_found`, igual que uno que no
 * existe, para no filtrar existencia.
 *
 * Orden: auth (401) → prospecto + permiso (404) → IA configurada (503, sin
 * gastar cupo) → cupo (429, sin llamar a OpenAI) → contexto → proveedor.
 * Si el proveedor falla, la reserva diaria se libera (no se cobra).
 * La conversación no se persiste: vive solo en la sesión del navegador.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

function fail(status: number, error: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ ok: false, error, ...extra }, { status })
}

const PROVIDER_STATUS: Record<string, { status: number; error: string }> = {
  not_configured: { status: 503, error: "ai_not_configured" },
  auth: { status: 503, error: "ai_provider_auth" },
  rate_limit: { status: 503, error: "ai_provider_busy" },
  timeout: { status: 504, error: "ai_timeout" },
  refusal: { status: 502, error: "ai_refused" },
  invalid_response: { status: 502, error: "ai_invalid_response" },
  server: { status: 502, error: "ai_provider_error" },
}

export async function POST(request: Request) {
  const auth = await authenticateRequest(request)
  if (!auth.ok) return fail(auth.status, auth.error)
  const { membership } = auth.user

  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return fail(400, "invalid_body")
  }
  const leadId = typeof body.leadId === "string" ? body.leadId.trim() : ""
  if (!leadId || leadId.length > 128 || leadId.includes("/")) return fail(400, "invalid_body")
  const rawMessage = typeof body.message === "string" ? body.message : ""
  if (rawMessage.length > MAX_QUESTION_CHARS) return fail(400, "message_too_long", { max: MAX_QUESTION_CHARS })
  const intent = (ROYAL_AI_INTENTS as readonly string[]).includes(body.intent as string)
    ? (body.intent as RoyalAiIntent)
    : null
  const question = scrubText(rawMessage, MAX_QUESTION_CHARS)
  if (!intent && !question) return fail(400, "empty_message")

  const db = getAdminDb()
  const leadSnap = await db.collection("leads").doc(leadId).get()
  const lead = leadSnap.exists ? ({ ...(leadSnap.data() as Lead), id: leadSnap.id }) : null
  // Mismo 404 para "no existe" y "no es tuyo": nunca se confirma existencia.
  if (!lead || !canUseRoyalAiOnLead(membership, lead)) return fail(404, "lead_not_found")
  if (lead.archived === true) return fail(409, "lead_archived")

  const provider = getRoyalAiProvider()
  // Sin clave no hay IA: error claro y sin consumir cupo. Nunca una plantilla.
  if (!provider.isConfigured()) return fail(503, "ai_not_configured")

  // El cupo se cuenta contra el workspace DEL PROSPECTO (super_admin incluido).
  const startedAt = new Date()
  const quota = await reserveRoyalAi(lead.workspaceId, membership.userId || auth.user.uid, startedAt)
  if (!quota.allowed) {
    console.info(`[royal-ai] quota ${quota.kind} ws=${lead.workspaceId}`)
    return fail(429, "quota_exceeded", { quota: quota.kind })
  }

  let completed = false
  try {
    // La cola del workspace solo se lee cuando se pide priorizar (chip o pregunta).
    const wantsQueue = intent === "call_priority" || (!intent && asksForCallQueue(question))
    const [appointments, activities, campaign, wsSnap, queue] = await Promise.all([
      loadAppointments(db, lead, leadId, membership),
      loadActivities(db, leadId),
      loadCampaignSummary(db, lead, membership.role),
      db.collection("workspaces").doc(lead.workspaceId).get(),
      wantsQueue
        ? loadWorkspaceQueue(db, lead.workspaceId, membership, startedAt).catch((err) => {
            // Sin cola, la regla 6 del prompt obliga a decir que solo ve este prospecto.
            console.warn("[royal-ai] workspace queue failed:", err instanceof Error ? err.message : "unknown")
            return null
          })
        : Promise.resolve(null),
    ])
    const timezone = wsSnap.exists ? (wsSnap.data() as { timezone?: string }).timezone : undefined
    const context = buildLeadContext({ lead, appointments, activities, campaign, queue, timezone, now: startedAt })
    const history = sanitizeHistory(body.history)
    // Una pregunta libre de priorización usa la misma tarea que el chip.
    const userPrompt = buildUserPrompt(context, question, intent ?? (wantsQueue ? "call_priority" : null))

    const outbound = [userPrompt, ...history.map((h) => h.text)].join("\n")
    const queueLeaks = (queue?.items ?? []).some((it) => leaksLeadPii(outbound, it.lead, []))
    if (queueLeaks || leaksLeadPii(outbound, lead, appointments)) {
      console.error("[royal-ai] payload blocked: lead PII detected")
      return fail(422, "pii_blocked")
    }

    const result = await provider.ask({
      system: SYSTEM_PROMPT,
      messages: [...history, { role: "user", text: userPrompt }],
    })
    if (!result.ok) {
      // Nunca se registra el prompt ni la respuesta: no hacen falta para depurar.
      console.warn(`[royal-ai] provider failed: ${result.kind}`)
      const mapped = PROVIDER_STATUS[result.kind] ?? PROVIDER_STATUS.server
      return fail(mapped.status, mapped.error)
    }
    completed = true
    return NextResponse.json({
      ok: true,
      answer: result.text,
      locale: ROYAL_AI_LOCALE,
      grounding: {
        appointments: appointments.length,
        activities: activities.length,
        campaignCrm: campaign.crm !== null,
        campaignMeta: campaign.meta !== null,
        workspaceQueue: queue ? { scope: queue.scope, open: queue.openTotal, partial: queue.truncated } : null,
      },
    })
  } catch (err) {
    console.error("[royal-ai] unexpected error:", err instanceof Error ? err.message : "unknown")
    return fail(500, "internal_error")
  } finally {
    // Éxito → cuenta; cualquier fallo → se libera la reserva diaria.
    await settleRoyalAi(lead.workspaceId, membership.userId || auth.user.uid, quota.reservationId, completed, startedAt)
      .catch((e) => console.error("[royal-ai] settle failed:", e instanceof Error ? e.message : "unknown"))
  }
}
