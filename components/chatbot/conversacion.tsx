"use client"

import { useEffect, useState } from "react"
import { Loader2 } from "lucide-react"
import { pedirChat, type ChatDetalle } from "@/lib/chatbot/cliente"
import { autorMensaje } from "@/lib/chatbot/vinculo"
import { cn } from "@/lib/utils"

const MENSAJES: Record<string, string> = {
  no_encontrado: "Esta conversación ya no existe en el bot.",
  chatbot_no_configurado: "El chatbot aún no está conectado a este workspace.",
  bot_no_responde: "El bot no respondió. Intenta de nuevo en un minuto.",
  sin_permiso: "Tu rol no tiene acceso a las conversaciones del Chatbot.",
}

/**
 * Historial completo de UNA conversación de Sofía, tal como lo guarda el bot
 * (GET /api/chatbot?recurso=chat). Solo lectura.
 */
export function Conversacion({ chatId, workspaceId }: { chatId: string; workspaceId: string | null }) {
  const [chat, setChat] = useState<ChatDetalle | null>(null)
  const [error, setError] = useState("")

  useEffect(() => {
    let vivo = true
    setChat(null)
    setError("")
    pedirChat(chatId, workspaceId)
      .then((r) => { if (vivo) setChat(r.chat) })
      .catch((err) => {
        if (!vivo) return
        const codigo = err instanceof Error ? err.message : ""
        setError(MENSAJES[codigo] || "No se pudo cargar la conversación.")
      })
    return () => { vivo = false }
  }, [chatId, workspaceId])

  if (error) return <p className="text-sm text-muted-foreground">{error}</p>
  if (!chat) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Cargando conversación…
      </p>
    )
  }
  if (chat.historial.length === 0) {
    return <p className="text-sm text-muted-foreground">La conversación no tiene mensajes guardados.</p>
  }
  return (
    <ol className="flex flex-col gap-2" aria-label="Mensajes de la conversación">
      {chat.historial.map((m, i) => {
        const autor = autorMensaje(m.rol)
        const cliente = autor.lado === "cliente"
        return (
          <li key={`${m.t}-${i}`} className={cn("flex", cliente ? "justify-start" : "justify-end")}>
            <div
              className={cn(
                "max-w-[85%] rounded-lg px-3 py-2 text-sm",
                cliente ? "bg-muted" : "bg-primary/10",
              )}
            >
              <p className="mb-0.5 text-[11px] font-medium text-muted-foreground">
                {autor.etiqueta}
                {m.t ? ` · ${new Date(m.t).toLocaleString("es-US", { dateStyle: "short", timeStyle: "short" })}` : ""}
              </p>
              <p className="whitespace-pre-wrap break-words">{m.texto}</p>
            </div>
          </li>
        )
      })}
    </ol>
  )
}
