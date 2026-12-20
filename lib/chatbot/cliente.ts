"use client"

import { auth } from "@/lib/firebase/client"

/**
 * Lectura del proxy /api/chatbot desde el navegador. El servidor decide qué
 * workspace se consulta (solo el super admin puede pedir otro) y la clave del
 * bot nunca sale de Vercel. Compartido por la pantalla Chatbot y la ficha
 * del prospecto.
 */

export interface MensajeChat {
  rol: string
  texto: string
  t: number
}

export interface ChatResumen {
  id: string
  nombre: string
  /** Dígitos del número de WhatsApp (con código de país); "" si el contacto no lo trae. */
  telefono: string
  estado: string
  lugar: string
  actualizado: number
  ultimo: MensajeChat | null
}

export interface ChatDetalle extends ChatResumen {
  historial: MensajeChat[]
}

export async function pedirChatbot<T>(
  recurso: string,
  workspaceId: string | null,
  extra: Record<string, string> = {},
): Promise<T> {
  const token = await auth.currentUser?.getIdToken()
  if (!token) throw new Error("sin_sesion")
  const params = new URLSearchParams({ recurso, ...extra })
  if (workspaceId) params.set("workspaceId", workspaceId)
  const res = await fetch(`/api/chatbot?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  })
  const datos = (await res.json().catch(() => null)) as (T & { error?: string }) | null
  if (!res.ok || !datos) throw new Error(datos?.error || `error_${res.status}`)
  return datos
}

export function pedirChat(id: string, workspaceId: string | null) {
  return pedirChatbot<{ chat: ChatDetalle }>("chat", workspaceId, { id })
}
