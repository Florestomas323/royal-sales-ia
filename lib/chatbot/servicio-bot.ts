/**
 * Mapeo workspace Royal -> servicio bot (servidor, nunca navegador).
 *
 * Cada distribuidor con número propio corre su propio servicio bot
 * (p. ej. APC = royal-cita-ia-apc, Tomas = royal-cita-ia-qa), así que la
 * URL y la clave dependen del workspace en sesión, no de la petición.
 *
 * Variable Vercel (servidor):
 *   ROYAL_CITA_SERVICIOS = JSON
 *     { "<royalWorkspaceId>": { "url": "https://...railway.app", "clave": "<clave de servicio>" } }
 * Compatibilidad Fase 1: si no está, se usa ROYAL_CITA_BOT_URL +
 * ROYAL_CITA_CLAVES { "<royalWorkspaceId>": "<clave>" }.
 */
export interface ServicioBot {
  url: string
  clave: string
}

function texto(v: unknown): string {
  return typeof v === "string" ? v.trim() : ""
}

export function servicioDelWorkspace(
  workspaceId: string,
  env: Record<string, string | undefined> = process.env,
): ServicioBot | null {
  if (!workspaceId) return null
  try {
    const mapa = JSON.parse(env.ROYAL_CITA_SERVICIOS || "{}") as Record<string, unknown>
    const entrada = mapa[workspaceId] as Record<string, unknown> | undefined
    const url = texto(entrada?.url).replace(/\/+$/, "")
    const clave = texto(entrada?.clave)
    if (url && clave) return { url, clave }
  } catch {
    // JSON inválido = no configurado; nunca adivinar otro servicio.
    return null
  }
  const url = texto(env.ROYAL_CITA_BOT_URL).replace(/\/+$/, "")
  try {
    const claves = JSON.parse(env.ROYAL_CITA_CLAVES || "{}") as Record<string, unknown>
    const clave = texto(claves[workspaceId])
    if (url && clave) return { url, clave }
  } catch {
    return null
  }
  return null
}
