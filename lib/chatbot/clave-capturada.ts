import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto"
import { getAdminDb } from "@/lib/firebase/admin"
import { anfitrionCompartido } from "./servicio-bot"

/**
 * Clave de servicio de un workspace INVITADO de un bot compartido, aprendida
 * por Royal sin que nadie la copie a mano. SOLO SERVIDOR.
 *
 * Contexto: un bot compartido identifica a cada workspace invitado con la
 * misma clave de integración CRM con la que crea sus prospectos en Royal
 * (POST /api/website/leads). Royal solo guarda el HASH de esa clave, así que no
 * podía usarla para leer el bot cuando la copia de ROYAL_CITA_SERVICIOS quedaba
 * vieja. Ahora, cuando /api/website/leads recibe una petición autenticada con
 * la clave vigente de un workspace invitado, la guarda cifrada aquí:
 *
 *  - colección `chatbotClavesServicio/{workspaceId}`, cerrada a todo cliente
 *    por la regla final de firestore.rules (solo el Admin SDK la toca);
 *  - AES-256-GCM con una llave derivada (HKDF) de la clave privada de la
 *    cuenta de servicio, que solo existe en el servidor; el workspaceId va como
 *    dato autenticado, así que el cifrado no sirve en el documento de otro;
 *  - junto al `keyHash` con el que coincidía: si la integración rota, la copia
 *    deja de coincidir, se ignora y se reemplaza con la siguiente petición.
 *
 * Nunca se registra ni se devuelve al navegador. Solo la usa llamarBot como
 * candidata, y únicamente si su hash coincide con la integración vigente.
 */
export const CLAVES_SERVICIO = "chatbotClavesServicio"

export interface ClaveCifrada {
  iv: string
  tag: string
  datos: string
}

export interface DocClaveServicio extends ClaveCifrada {
  workspaceId: string
  keyHash: string
  version: 1
  capturadaEn: string
}

const INFO = "royal-sales-ia/chatbot-clave-servicio/v1"

function llave(secreto: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secreto, "royal-chatbot", INFO, 32))
}

export function cifrarClave(clave: string, workspaceId: string, secreto: string): ClaveCifrada {
  const iv = randomBytes(12)
  const c = createCipheriv("aes-256-gcm", llave(secreto), iv)
  c.setAAD(Buffer.from(workspaceId, "utf8"))
  const datos = Buffer.concat([c.update(clave, "utf8"), c.final()])
  return { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), datos: datos.toString("base64") }
}

/** null si el cifrado no es de este workspace, se manipuló o cambió la llave. */
export function descifrarClave(cifrada: ClaveCifrada, workspaceId: string, secreto: string): string | null {
  try {
    const d = createDecipheriv("aes-256-gcm", llave(secreto), Buffer.from(cifrada.iv, "base64"))
    d.setAAD(Buffer.from(workspaceId, "utf8"))
    d.setAuthTag(Buffer.from(cifrada.tag, "base64"))
    return Buffer.concat([d.update(Buffer.from(cifrada.datos, "base64")), d.final()]).toString("utf8")
  } catch {
    return null
  }
}

/** Solo los workspaces atendidos por un bot compartido guardan su clave. */
export function debeCapturarClave(
  workspaceId: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return anfitrionCompartido(workspaceId, env) !== null
}

/** Secreto del servidor del que se deriva la llave; null si falta. */
export function secretoDelServidor(env: Record<string, string | undefined> = process.env): string | null {
  try {
    const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON || "") as { private_key?: unknown }
    if (typeof sa.private_key !== "string" || sa.private_key.length < 32) return null
    // Huella estable de la clave privada: no depende de cómo se escaparon los \n.
    return createHash("sha256").update(sa.private_key.replace(/\\n/g, "\n"), "utf8").digest("hex")
  } catch {
    return null
  }
}

/**
 * Guarda la clave vigente de un workspace invitado. Escribe solo si cambió
 * (otro keyHash) para no tocar Firestore en cada prospecto. Devuelve si
 * escribió. `keyHash` es el de la integración que autenticó la petición.
 */
export async function guardarClaveCapturada(workspaceId: string, clave: string, keyHash: string): Promise<boolean> {
  const secreto = secretoDelServidor()
  if (!secreto) return false
  const ref = getAdminDb().collection(CLAVES_SERVICIO).doc(workspaceId)
  const actual = (await ref.get()).data() as DocClaveServicio | undefined
  if (actual?.keyHash === keyHash && descifrarClave(actual, workspaceId, secreto) !== null) return false
  const doc: DocClaveServicio = {
    workspaceId,
    keyHash,
    version: 1,
    capturadaEn: new Date().toISOString(),
    ...cifrarClave(clave, workspaceId, secreto),
  }
  await ref.set(doc, { merge: false })
  return true
}

/** Clave capturada en claro (solo en memoria del servidor), o null. */
export async function leerClaveCapturada(workspaceId: string): Promise<string | null> {
  const secreto = secretoDelServidor()
  if (!secreto) return null
  const snap = await getAdminDb().collection(CLAVES_SERVICIO).doc(workspaceId).get()
  if (!snap.exists) return null
  return descifrarClave(snap.data() as DocClaveServicio, workspaceId, secreto)
}
