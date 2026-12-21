import { hashKey, readIntegration } from "@/lib/website/integration-store"
import { leerClaveCapturada } from "./clave-capturada"
import { claveVigenteTrasRechazo, clavesDelWorkspace, servicioDelWorkspace, type ServicioBot } from "./servicio-bot"

/**
 * Única forma de llamar al bot de un workspace desde Royal (GET de lectura,
 * vinculación y acciones). Resuelve el servicio, manda la clave del workspace
 * y, si el bot la rechaza (401 clave_invalida), aplica claveVigenteTrasRechazo:
 * reintenta UNA vez con la clave que coincide con la integración vigente del
 * workspace o devuelve un diagnóstico exacto. Nunca registra ni devuelve
 * valores de clave: solo el workspace, el anfitrión y si coinciden.
 */
export type ResultadoBot =
  | { ok: true; status: number; datos: Record<string, unknown>; servicio: ServicioBot; claveRecuperada: boolean }
  | { ok: false; status: number; error: string }

export interface DepsBot {
  fetch: typeof fetch
  leerKeyHash: (workspaceId: string) => Promise<string | null>
  /** Clave vigente aprendida de /api/website/leads (clave-capturada.ts). */
  leerClaveCapturada?: (workspaceId: string) => Promise<string | null>
  env: Record<string, string | undefined>
}

const depsReales: DepsBot = {
  fetch: (...a) => fetch(...a),
  leerKeyHash: async (ws) => {
    const i = await readIntegration(ws)
    return i && i.status === "connected" ? i.keyHash : null
  },
  leerClaveCapturada,
  env: process.env,
}

function host(url: string): string {
  try { return new URL(url).hostname } catch { return "?" }
}

export async function llamarBot(
  workspaceId: string,
  ruta: string,
  init: { method?: "GET" | "POST"; body?: unknown; query?: Record<string, string> } = {},
  deps: DepsBot = depsReales,
): Promise<ResultadoBot> {
  const servicio = servicioDelWorkspace(workspaceId, deps.env)
  if (!servicio) return { ok: false, status: 503, error: "chatbot_no_configurado" }

  const destino = new URL(`${servicio.url}/api/servicio/${ruta}`)
  for (const [k, v] of Object.entries(init.query ?? {})) destino.searchParams.set(k, v)

  const pedir = async (clave: string) => {
    const res = await deps.fetch(destino, {
      method: init.method ?? "GET",
      headers: {
        "X-Integration-Key": clave,
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    })
    const datos = (await res.json().catch(() => null)) as Record<string, unknown> | null
    return { res, datos }
  }

  let r
  try {
    r = await pedir(servicio.clave)
  } catch {
    return { ok: false, status: 502, error: "bot_no_responde" }
  }
  if (!r.datos) return { ok: false, status: 502, error: "bot_respuesta_invalida" }
  if (!(r.res.status === 401 && r.datos.error === "clave_invalida")) {
    return { ok: true, status: r.res.status, datos: r.datos, servicio, claveRecuperada: false }
  }

  // El bot no reconoce la clave configurada. ¿Cuál es la vigente?
  let keyHash: string | null = null
  try {
    keyHash = await deps.leerKeyHash(workspaceId)
  } catch {
    keyHash = null
  }
  const candidatas = clavesDelWorkspace(workspaceId, deps.env)
  let capturada: string | null = null
  if (keyHash && deps.leerClaveCapturada) {
    try {
      capturada = await deps.leerClaveCapturada(workspaceId)
    } catch {
      capturada = null
    }
    if (capturada && !candidatas.includes(capturada)) candidatas.push(capturada)
  }
  const vigente = claveVigenteTrasRechazo(candidatas, servicio.clave, keyHash, hashKey)
  const origen = vigente.clave !== null && vigente.clave === capturada ? "capturada" : "configuracion"
  const base = `workspace=${workspaceId} compartido=${servicio.compartidoCon || "no"} host=${host(servicio.url)}`

  if (vigente.clave) {
    try {
      const r2 = await pedir(vigente.clave)
      if (r2.datos && r2.res.status !== 401) {
        console.warn(`[chatbot-clave] ${base} configurada=rechazada recuperada=si origen=${origen} (coincide con la integración vigente)`)
        return { ok: true, status: r2.res.status, datos: r2.datos, servicio, claveRecuperada: true }
      }
    } catch { /* cae al diagnóstico */ }
  }

  // Sin clave vigente en Royal: decir exactamente qué lado está desfasado.
  const error =
    vigente.configuradaCoincide === false
      ? "clave_servicio_desactualizada" // Royal tiene una clave vieja para este workspace
      : vigente.configuradaCoincide === true
        ? "bot_sin_clave_del_workspace" // la de Royal es la vigente: falta o difiere en el bot
        : "clave_invalida" // sin integración con la que comparar
  console.warn(
    `[chatbot-clave] ${base} configurada=rechazada coincideIntegracion=${vigente.configuradaCoincide ?? "sin_integracion"} capturada=${capturada ? "no_vigente" : "ninguna"} error=${error}`,
  )
  return { ok: false, status: 401, error }
}
