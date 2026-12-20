import { normalizeLeadPhone } from "@/lib/lead-dedup"

/**
 * Vínculo entre un PROSPECTO del CRM y una CONVERSACIÓN del bot (Sofía).
 * Puro, sin I/O: lo usan la ficha del prospecto y la pantalla Chatbot, y las
 * pruebas lo ejecutan tal cual.
 *
 * Dos señales, en este orden:
 *  1. Exacta: el bot crea el prospecto con `webForm.externalId = "wa:<chatId>"`
 *     (crm.js del bot). Ese id ES la conversación.
 *  2. Teléfono: el bot guarda los dígitos del número de WhatsApp (con código
 *     de país, sin "+"); el CRM guarda "+12145550111" o, en registros
 *     viejos, "2145550111". Se comparan normalizados (normalizeLeadPhone:
 *     10 dígitos sin "+" = EE. UU.), nunca adivinando otro país.
 * Un contacto de WhatsApp que solo llega con identificador `@lid` no trae
 * teléfono: si además no hay externalId, no se vincula. Nunca se inventa.
 */

/** Lo mínimo de una conversación del bot que hace falta aquí. */
export interface ChatVinculable {
  id: string
  telefono?: string
  actualizado?: number
}

/** Lo mínimo de un prospecto. */
export interface ProspectoVinculable {
  id: string
  workspaceId: string
  phone: string
  archived?: boolean
  webForm?: { externalId?: string }
}

export type Vinculo = "conversacion" | "telefono"

const PREFIJO = "wa:"

/** Id de la conversación que creó este prospecto, si lo creó el bot. */
export function chatIdDelProspecto(p: Pick<ProspectoVinculable, "webForm">): string | null {
  const ext = p.webForm?.externalId ?? ""
  return ext.startsWith(PREFIJO) && ext.length > PREFIJO.length ? ext.slice(PREFIJO.length) : null
}

/** Clave de teléfono comparable, o "" si no hay un número utilizable. */
export function claveTelefono(raw: string | null | undefined): string {
  const clave = normalizeLeadPhone(String(raw ?? ""))
  return clave.length >= 7 ? clave : ""
}

/**
 * Teléfono del bot (dígitos con código de país, sin "+"). El bot nunca lo
 * guarda con "+", así que se le pone para que 10 dígitos no se lean como un
 * número de EE. UU. sin código cuando en realidad ya lo traen.
 */
export function claveTelefonoBot(raw: string | null | undefined): string {
  const d = String(raw ?? "").replace(/\D/g, "")
  return d.length >= 7 ? claveTelefono(`+${d}`) : ""
}

/** La conversación de este prospecto, con la señal que la vinculó. */
export function chatDelProspecto<C extends ChatVinculable>(
  prospecto: Pick<ProspectoVinculable, "phone" | "webForm">,
  chats: C[],
): { chat: C; por: Vinculo } | null {
  const id = chatIdDelProspecto(prospecto)
  if (id) {
    const exacto = chats.find((c) => c.id === id)
    if (exacto) return { chat: exacto, por: "conversacion" }
  }
  const clave = claveTelefono(prospecto.phone)
  if (!clave) return null
  const mismos = chats.filter((c) => claveTelefonoBot(c.telefono) === clave)
  if (mismos.length === 0) return null
  // Varias conversaciones con el mismo número: la más reciente.
  const chat = [...mismos].sort((a, b) => (b.actualizado ?? 0) - (a.actualizado ?? 0))[0]
  return { chat, por: "telefono" }
}

/**
 * El prospecto de esta conversación, dentro de UN workspace. Prefiere el
 * vínculo exacto; por teléfono, el prospecto activo antes que uno archivado.
 */
export function prospectoDelChat<P extends ProspectoVinculable>(
  chat: ChatVinculable,
  prospectos: P[],
  workspaceId: string,
): { prospecto: P; por: Vinculo } | null {
  const propios = prospectos.filter((p) => p.workspaceId === workspaceId)
  const exacto = propios.find((p) => chatIdDelProspecto(p) === chat.id)
  if (exacto) return { prospecto: exacto, por: "conversacion" }
  const clave = claveTelefonoBot(chat.telefono)
  if (!clave) return null
  const mismos = propios.filter((p) => claveTelefono(p.phone) === clave)
  if (mismos.length === 0) return null
  const prospecto = mismos.find((p) => !p.archived) ?? mismos[0]
  return { prospecto, por: "telefono" }
}

/**
 * Número para mostrar. EE. UU. (+1 y 10 dígitos): "+1 (214) 555-0111";
 * cualquier otro: "+<dígitos>" tal cual, sin adivinar su formato local.
 */
export function telefonoVisible(raw: string | null | undefined, delBot = false): string {
  const clave = delBot ? claveTelefonoBot(raw) : claveTelefono(raw)
  if (!clave) return ""
  if (clave.length === 11 && clave.startsWith("1")) {
    return `+1 (${clave.slice(1, 4)}) ${clave.slice(4, 7)}-${clave.slice(7)}`
  }
  return `+${clave}`
}

/** `https://wa.me/<dígitos>` para un número del bot, o null. */
export function whatsappDelBot(raw: string | null | undefined): string | null {
  const clave = claveTelefonoBot(raw)
  return clave ? `https://wa.me/${clave}` : null
}

/** Quién escribió cada mensaje del historial del bot, en palabras. */
export function autorMensaje(rol: string): { etiqueta: string; lado: "cliente" | "equipo" } {
  if (rol === "cliente") return { etiqueta: "Prospecto", lado: "cliente" }
  if (rol === "bot") return { etiqueta: "Sofía", lado: "equipo" }
  if (rol === "tomas") return { etiqueta: "Equipo", lado: "equipo" }
  return { etiqueta: "Sistema", lado: "equipo" }
}
