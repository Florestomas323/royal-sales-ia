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
 *
 * Número compartido (variable NO secreta):
 *   ROYAL_CITA_COMPARTIDOS = "<workspace>:<anfitrión>[,<workspace>:<anfitrión>]"
 * El workspace usa la URL del servicio de su anfitrión (el bot que tiene el
 * número conectado) con SU PROPIA clave. El bot resuelve el workspace por la
 * clave, así que solo ve los chats de ese workspace. Ver servicioDelWorkspace().
 */
export interface ServicioBot {
  url: string
  clave: string
  /** Workspace anfitrión cuya URL se usa (solo si es compartido) */
  compartidoCon?: string
}

function texto(v: unknown): string {
  return typeof v === "string" ? v.trim() : ""
}

/**
 * Anfitrión de un workspace en ROYAL_CITA_COMPARTIDOS, o null. Entradas mal
 * formadas, repetidas (gana la primera) o que apuntan a sí mismas se ignoran.
 */
export function anfitrionCompartido(
  workspaceId: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  for (const parte of texto(env.ROYAL_CITA_COMPARTIDOS).split(/[\s,;]+/)) {
    const [destino, anfitrion, ...resto] = parte.split(":").map((x) => x.trim())
    if (resto.length || !ID_WORKSPACE.test(destino || "") || !ID_WORKSPACE.test(anfitrion || "")) continue
    if (destino !== workspaceId) continue
    return anfitrion === destino ? null : anfitrion
  }
  return null
}

/**
 * Servicio bot de un workspace. Si es compartido y su anfitrión tiene servicio,
 * usa la URL del anfitrión con la clave PROPIA del workspace (nunca la del
 * anfitrión). Sin clave propia no hay servicio; sin servicio del anfitrión, el
 * propio (como si no fuera compartido).
 */
export function servicioDelWorkspace(
  workspaceId: string,
  env: Record<string, string | undefined> = process.env,
): ServicioBot | null {
  const propio = servicioPropio(workspaceId, env)
  const anfitrion = propio ? anfitrionCompartido(workspaceId, env) : null
  if (!propio || !anfitrion) return propio
  const host = servicioPropio(anfitrion, env)
  if (!host) return propio
  return { url: host.url, clave: propio.clave, compartidoCon: anfitrion }
}

function servicioPropio(
  workspaceId: string,
  env: Record<string, string | undefined>,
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

export type WorkspaceConsultado =
  | { ok: true; workspaceId: string }
  | { ok: false; status: 400 | 403; error: "sin_workspace" | "workspace_invalido" | "sin_permiso" }

const ID_WORKSPACE = /^[A-Za-z0-9_-]{1,128}$/

/**
 * Workspace cuyo bot se consulta en /api/chatbot y /api/chatbot/vinculacion.
 *  - super_admin: el workspace elegido en el selector (`?workspaceId=`), o el
 *    suyo si no manda ninguno. Antes se ignoraba el parámetro y el super admin
 *    veía el bot de SU workspace con el nombre del elegido (p. ej. chats de
 *    Impact bajo "APC Millenium").
 *  - Resto de roles: siempre el de su membership. Si piden otro, 403: nunca se
 *    muestran datos de otro workspace ni los propios con la etiqueta ajena.
 */
export function workspaceConsultado(
  membership: { role: string; workspaceId?: string | null },
  solicitado: string | null | undefined,
): WorkspaceConsultado {
  const pedido = texto(solicitado)
  if (pedido && !ID_WORKSPACE.test(pedido)) return { ok: false, status: 400, error: "workspace_invalido" }
  const propio = texto(membership.workspaceId)
  if (membership.role === "super_admin") {
    const id = pedido || propio
    return id ? { ok: true, workspaceId: id } : { ok: false, status: 400, error: "sin_workspace" }
  }
  if (!propio) return { ok: false, status: 403, error: "sin_workspace" }
  if (pedido && pedido !== propio) return { ok: false, status: 403, error: "sin_permiso" }
  return { ok: true, workspaceId: propio }
}
