import { NextResponse } from "next/server"
import { authenticateRequest } from "@/lib/firebase/server-auth"
import { servicioDelWorkspace, workspaceConsultado } from "@/lib/chatbot/servicio-bot"

/**
 * GET /api/chatbot/vinculacion
 *
 * QR de vinculación de WhatsApp del workspace EN SESIÓN, para que el dueño
 * escanee desde Royal sin panel aparte. El QR da acceso total a su número:
 *  - authenticateRequest ya exige sesión válida y MFA según
 *    MFA_REQUIRED_ROLES (403 mfa_required sin segundo factor).
 *  - Solo super_admin y client_admin (dueño del workspace). Manager NO:
 *    vincular un número es decisión del dueño, no del asistente.
 *  - El workspace sale de la sesión (el super_admin puede elegir otro con
 *    ?workspaceId=, ver workspaceConsultado); el servicio bot
 *    y su clave salen de variables de Vercel y jamás llegan al navegador.
 *  - Sin caché en ningún tramo; el QR rota solo en el bot.
 *  - Auditoría en logs del servidor: quién pidió QR y cuándo, sin el QR.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const ROLES = new Set(["super_admin", "client_admin"])
const SIN_CACHE = { "Cache-Control": "no-store, private" }

function fail(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status, headers: SIN_CACHE })
}

export async function GET(request: Request) {
  const auth = await authenticateRequest(request)
  if (!auth.ok) return fail(auth.status, auth.error)
  const { membership } = auth.user
  if (!ROLES.has(membership.role)) return fail(403, "sin_permiso")
  const consulta = workspaceConsultado(membership, new URL(request.url).searchParams.get("workspaceId"))
  if (!consulta.ok) return fail(consulta.status, consulta.error)
  const workspaceId = consulta.workspaceId

  const servicio = servicioDelWorkspace(workspaceId)
  if (!servicio) return fail(503, "chatbot_no_configurado")

  let res: Response
  try {
    res = await fetch(`${servicio.url}/api/servicio/vinculacion`, {
      headers: { "X-Integration-Key": servicio.clave },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    return fail(502, "bot_no_responde")
  }
  const datos = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!datos) return fail(502, "bot_respuesta_invalida")
  if (res.ok) {
    console.info(
      `[chatbot-vinculacion] workspace=${workspaceId} uid=${auth.user.uid} conectado=${Boolean(datos.conectado)} qr=${datos.qr ? "si" : "no"} compartido=${servicio.compartidoCon || "no"}`,
    )
  }
  return NextResponse.json(datos, { status: res.status, headers: SIN_CACHE })
}
