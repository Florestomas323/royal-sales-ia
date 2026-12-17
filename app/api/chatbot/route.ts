import { NextResponse } from "next/server"
import { authenticateRequest, canAccessWorkspace } from "@/lib/firebase/server-auth"

/**
 * GET /api/chatbot?recurso=estado|chats|citas|chat&id=<chatId>
 *
 * Proxy servidor del módulo Chatbot (Fase 1, solo lectura). El workspace sale
 * de la sesión (membership), NUNCA de la petición: el navegador no puede
 * pedir los chats de otra empresa. La clave de servicio del bot vive en
 * variables de entorno de Vercel y jamás llega al navegador.
 *
 * Variables (servidor, Vercel):
 *   ROYAL_CITA_BOT_URL  p. ej. https://royal-cita-ia-qa-production.up.railway.app
 *   ROYAL_CITA_CLAVES   JSON { "<royalWorkspaceId>": "<clave de servicio del bot>" }
 *
 * Roles Fase 1: super_admin, client_admin y manager. Los chats traen datos
 * personales de prospectos; sales_rep/viewer quedan fuera hasta definir
 * asignación por vendedor.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const RECURSOS = new Set(["estado", "chats", "citas", "chat"])
const ROLES = new Set(["super_admin", "client_admin", "manager"])

function fail(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status })
}

function claveDelWorkspace(workspaceId: string): string {
  try {
    const mapa = JSON.parse(process.env.ROYAL_CITA_CLAVES || "{}") as Record<string, unknown>
    const clave = mapa[workspaceId]
    return typeof clave === "string" ? clave.trim() : ""
  } catch {
    return ""
  }
}

export async function GET(request: Request) {
  const auth = await authenticateRequest(request)
  if (!auth.ok) return fail(auth.status, auth.error)
  const { membership } = auth.user
  if (!ROLES.has(membership.role)) return fail(403, "sin_permiso")
  const workspaceId = new URL(request.url).searchParams.get("workspaceId")?.trim() || membership.workspaceId
  if (!workspaceId) return fail(403, "sin_workspace"); if (!canAccessWorkspace(auth.user, workspaceId, false)) return fail(403, "sin_acceso_workspace")

  const url = new URL(request.url)
  const recurso = url.searchParams.get("recurso") || "estado"
  if (!RECURSOS.has(recurso)) return fail(400, "recurso_invalido")
  const id = url.searchParams.get("id") || ""
  if (recurso === "chat" && (!id || id.length > 128)) return fail(400, "id_invalido")

  const base = (process.env.ROYAL_CITA_BOT_URL || "").replace(/\/+$/, "")
  const clave = claveDelWorkspace(workspaceId)
  if (!base || !clave) return fail(503, "chatbot_no_configurado")

  const destino = new URL(`${base}/api/servicio/${recurso}`)
  if (recurso === "chat") destino.searchParams.set("id", id)

  let res: Response
  try {
    res = await fetch(destino, {
      headers: { "X-Integration-Key": clave },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    return fail(502, "bot_no_responde")
  }
  // 404 del bot (chat de otro workspace o inexistente) se pasa tal cual:
  // no se confirma existencia de chats ajenos.
  const datos = await res.json().catch(() => null)
  if (!datos) return fail(502, "bot_respuesta_invalida")
  return NextResponse.json(datos, { status: res.status })
}
