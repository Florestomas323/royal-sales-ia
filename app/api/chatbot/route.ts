import { NextResponse } from "next/server"
import { authenticateRequest } from "@/lib/firebase/server-auth"
import { leerCuerpoAccion, puedeAccionChat, puedeVerChatbot, workspaceConsultado } from "@/lib/chatbot/servicio-bot"
import { llamarBot } from "@/lib/chatbot/llamar-bot"

/**
 * GET /api/chatbot?recurso=estado|chats|citas|chat&id=<chatId>
 *
 * Proxy servidor del módulo Chatbot: lectura (GET) y, en POST, Retomar /
 * Eliminar una conversación (ver más abajo). El workspace sale
 * de la sesión (membership); solo el super_admin puede elegir otro con
 * `?workspaceId=` (selector de workspace). Ver workspaceConsultado(): el
 * navegador de un cliente no puede pedir los chats de otra empresa. La clave de servicio del bot vive en
 * variables de entorno de Vercel y jamás llega al navegador.
 *
 * Variables (servidor, Vercel): ROYAL_CITA_SERVICIOS JSON
 *   { "<royalWorkspaceId>": { "url": "https://...railway.app", "clave": "..." } }
 * (cada workspace con número propio tiene su servicio bot; ver
 * lib/chatbot/servicio-bot.ts, incluye compatibilidad Fase 1).
 *
 * Lectura (GET): super_admin, client_admin, manager y Telemarketing
 * (sales_rep), siempre de su propio workspace; ver puedeVerChatbot(). viewer
 * queda fuera. Acciones (POST): puedeAccionChat(), sin cambios: Telemarketing
 * no retoma ni elimina.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const RECURSOS = new Set(["estado", "chats", "citas", "chat"])

function fail(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status })
}

export async function GET(request: Request) {
  const auth = await authenticateRequest(request)
  if (!auth.ok) return fail(auth.status, auth.error)
  const { membership } = auth.user
  if (!puedeVerChatbot(membership.role)) return fail(403, "sin_permiso")
  const consulta = workspaceConsultado(membership, new URL(request.url).searchParams.get("workspaceId"))
  if (!consulta.ok) return fail(consulta.status, consulta.error)
  const workspaceId = consulta.workspaceId

  const url = new URL(request.url)
  const recurso = url.searchParams.get("recurso") || "estado"
  if (!RECURSOS.has(recurso)) return fail(400, "recurso_invalido")
  const id = url.searchParams.get("id") || ""
  if (recurso === "chat" && (!id || id.length > 128)) return fail(400, "id_invalido")

  // 404 del bot (chat de otro workspace o inexistente) se pasa tal cual:
  // no se confirma existencia de chats ajenos.
  const r = await llamarBot(workspaceId, recurso, recurso === "chat" ? { query: { id } } : {})
  if (!r.ok) return fail(r.status, r.error)
  return NextResponse.json(r.datos, { status: r.status })
}

/**
 * POST /api/chatbot  { accion: "retomar" | "eliminar", id, workspaceId? }
 *
 * Ejecuta la acción REAL en el bot (POST /api/servicio/accion), no un estado
 * visual. El workspace sale de la sesión igual que en GET (el super_admin
 * puede elegirlo); la clave de servicio de ESE workspace va al bot, y el bot
 * solo actúa sobre chats de ese workspace (chat ajeno = 404). Retomar:
 * super_admin, client_admin y manager. Eliminar: super_admin y client_admin.
 */
export async function POST(request: Request) {
  const auth = await authenticateRequest(request)
  if (!auth.ok) return fail(auth.status, auth.error)
  const { membership } = auth.user
  const body = await request.json().catch(() => null)
  const cuerpo = leerCuerpoAccion(body)
  if (!cuerpo.ok) return fail(400, cuerpo.error)
  if (!puedeAccionChat(membership.role, cuerpo.accion)) return fail(403, "sin_permiso")
  const pedido = (body as { workspaceId?: unknown } | null)?.workspaceId
  const consulta = workspaceConsultado(membership, typeof pedido === "string" ? pedido : null)
  if (!consulta.ok) return fail(consulta.status, consulta.error)
  const workspaceId = consulta.workspaceId

  const r = await llamarBot(workspaceId, "accion", {
    method: "POST",
    body: { accion: cuerpo.accion, id: cuerpo.id, actor: auth.user.uid },
  })
  if (!r.ok) {
    console.info(`[chatbot-accion] workspace=${workspaceId} uid=${auth.user.uid} accion=${cuerpo.accion} status=${r.status} error=${r.error}`)
    return fail(r.status, r.error)
  }
  const datos = r.datos
  // Un bot sin esta ruta (versión anterior) responde 405 "solo_lectura" o 404 "no_existe".
  console.info(
    `[chatbot-accion] workspace=${workspaceId} uid=${auth.user.uid} accion=${cuerpo.accion} status=${r.status} error=${typeof datos.error === "string" ? datos.error : "-"} compartido=${r.servicio.compartidoCon || "no"}`,
  )
  if (r.status === 405 || datos.error === "no_existe") return fail(501, "bot_sin_acciones")
  return NextResponse.json(datos, { status: r.status })
}
