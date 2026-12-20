"use client"

import { useEffect, useState } from "react"
import { ExternalLink, Loader2, MessageCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Conversacion } from "@/components/chatbot/conversacion"
import { pedirChatbot, type ChatResumen } from "@/lib/chatbot/cliente"
import { puedeAccionChat } from "@/lib/chatbot/servicio-bot"
import { chatDelProspecto, telefonoVisible, type Vinculo } from "@/lib/chatbot/vinculo"
import { useWorkspace } from "@/lib/firebase/workspace-context"
import type { Lead } from "@/types"

type Estado =
  | { tipo: "cargando" }
  | { tipo: "sin_chat" }
  | { tipo: "error"; mensaje: string }
  | { tipo: "ok"; chat: ChatResumen; por: Vinculo }

const ERRORES: Record<string, string> = {
  chatbot_no_configurado: "El chatbot aún no está conectado a este workspace.",
  bot_no_responde: "El bot no respondió. Intenta de nuevo en un minuto.",
}

/** Enlace al Chatbot con esta conversación abierta. */
export function enlaceChatbot(chatId: string, workspaceId: string): string {
  return `/chatbot?${new URLSearchParams({ chat: chatId, workspaceId }).toString()}`
}

/**
 * La conversación de WhatsApp con Sofía de ESTE prospecto, en su ficha.
 * Mismo permiso que el módulo Chatbot (super admin, Distribuidor, Asistente):
 * los chats traen datos personales y el proxy rechaza al resto.
 */
export function LeadConversation({ lead }: { lead: Lead }) {
  const { role } = useWorkspace()
  const permitido = puedeAccionChat(role, "retomar")
  const [estado, setEstado] = useState<Estado>({ tipo: "cargando" })
  const [abierta, setAbierta] = useState(false)

  // Solo lo que decide el vínculo: una edición en tiempo real de otro campo
  // del prospecto no vuelve a consultar el bot.
  const { id: leadId, workspaceId, phone } = lead
  const externalId = lead.webForm?.externalId

  useEffect(() => {
    if (!permitido) return
    let vivo = true
    setEstado({ tipo: "cargando" })
    setAbierta(false)
    // El workspace del PROSPECTO, no el que se está mirando: para el super
    // admin con «Todos los workspaces» son distintos.
    pedirChatbot<{ chats: ChatResumen[] }>("chats", workspaceId)
      .then(({ chats }) => {
        if (!vivo) return
        const v = chatDelProspecto({ phone, webForm: externalId ? { externalId } : undefined }, chats)
        setEstado(v ? { tipo: "ok", chat: v.chat, por: v.por } : { tipo: "sin_chat" })
      })
      .catch((err) => {
        if (!vivo) return
        const codigo = err instanceof Error ? err.message : ""
        setEstado({ tipo: "error", mensaje: ERRORES[codigo] || "No se pudo consultar el Chatbot." })
      })
    return () => { vivo = false }
  }, [permitido, leadId, workspaceId, phone, externalId])

  if (!permitido) {
    return <p className="text-sm text-muted-foreground">Tu rol no tiene acceso a las conversaciones del Chatbot.</p>
  }
  if (estado.tipo === "cargando") {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Buscando su conversación con Sofía…
      </p>
    )
  }
  if (estado.tipo === "error") return <p className="text-sm text-muted-foreground">{estado.mensaje}</p>
  if (estado.tipo === "sin_chat") {
    return (
      <p className="text-sm text-muted-foreground text-pretty">
        No hay una conversación de Sofía vinculada a este prospecto: ningún chat del bot fue creado por él
        ni tiene su mismo teléfono.
      </p>
    )
  }
  const { chat, por } = estado
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm font-medium">
            <MessageCircle className="size-4" /> Conversación con Sofía
          </p>
          <p className="text-xs text-muted-foreground">
            {telefonoVisible(chat.telefono, true) || "WhatsApp sin número visible"}
            {chat.actualizado ? ` · ${new Date(chat.actualizado).toLocaleString("es-US", { dateStyle: "short", timeStyle: "short" })}` : ""}
          </p>
        </div>
        <Badge variant="secondary" title={por === "conversacion" ? "El bot creó este prospecto desde esta conversación." : "Vinculada porque el teléfono coincide."}>
          {por === "conversacion" ? "Creado desde este chat" : "Mismo teléfono"}
        </Badge>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={abierta ? "outline" : "default"} onClick={() => setAbierta((v) => !v)}>
          {abierta ? "Ocultar conversación" : "Ver conversación"}
        </Button>
        <Button size="sm" variant="outline" render={<a href={enlaceChatbot(chat.id, lead.workspaceId)} />} nativeButton={false}>
          <ExternalLink className="size-3.5" data-icon="inline-start" />
          Abrir en Chatbot
        </Button>
      </div>
      {abierta && <Conversacion chatId={chat.id} workspaceId={lead.workspaceId} />}
    </div>
  )
}
