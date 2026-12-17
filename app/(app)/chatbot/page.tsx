"use client"


/**
 * Módulo Chatbot — Fase 1 (solo lectura).
 * Muestra el estado real del bot Royal Cita IA del workspace en sesión:
 * conexión de WhatsApp, chats de Sofía y citas agendadas. Todo viene del
 * proxy servidor /api/chatbot; aquí no hay claves ni workspace elegible.
 * Sin controles todavía: encender/apagar y QR son fases posteriores.
 */
import { useCallback, useEffect, useState } from "react"
import { Bot, CalendarClock, Loader2, MessageCircle, RefreshCw } from "lucide-react"
import { auth } from "@/lib/firebase/client"; import { useWorkspace } from "@/lib/firebase/workspace-context"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { VincularWhatsApp } from "@/components/chatbot/vincular-whatsapp"

interface Estado {
  workspace: { id: string; nombre: string }
  wa: { conectado: boolean; numeroUltimos4: string; desde: string | null }
  botActivo: boolean
  consultadoEn: string
  resumen: { chats: number; teToca: number; citasAgendadas: number }
}

interface ChatResumen {
  id: string
  nombre: string
  telefono: string
  estado: string
  lugar: string
  actualizado: number
  ultimo: { rol: string; texto: string; t: number } | null
}

interface Cita {
  id: string
  chatId: string
  estado: string
  inicio?: string
  fin?: string
  nombre?: string
}

async function pedir<T>(recurso: string, workspaceId: string | null): Promise<T> {
  const token = await auth.currentUser?.getIdToken()
  if (!token) throw new Error("sin_sesion")
  const params = new URLSearchParams({ recurso }); if (workspaceId) params.set("workspaceId", workspaceId); const res = await fetch(`/api/chatbot?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  })
  const datos = (await res.json().catch(() => null)) as (T & { error?: string }) | null
  if (!res.ok || !datos) throw new Error(datos?.error || `error_${res.status}`)
  return datos
}

const MENSAJES: Record<string, string> = {
  sin_permiso: "Tu rol no tiene acceso al módulo Chatbot todavía.",
  sin_workspace: "Tu cuenta no está asignada a un workspace.",
  chatbot_no_configurado: "El chatbot aún no está conectado a este workspace.",
  bot_no_responde: "El bot no respondió. Puede estar reiniciando; intenta de nuevo en un minuto.",
  clave_invalida: "La clave de servicio del bot no coincide. Revisa la configuración.",
    mfa_required: "Tu sesión no completó la verificación en dos pasos. Cierra sesión y vuelve a entrar.",
  
}

export default function ChatbotPage() { const { workspaceId } = useWorkspace()
  const [estado, setEstado] = useState<Estado | null>(null)
  const [chats, setChats] = useState<ChatResumen[]>([])
  const [citas, setCitas] = useState<Cita[]>([])
  const [error, setError] = useState("")
  const [cargando, setCargando] = useState(true)

  const cargar = useCallback(async () => {
    setCargando(true)
    setError("")
    try {
      const [e, c, ci] = await Promise.all([
        pedir<Estado>("estado", workspaceId),
        pedir<{ chats: ChatResumen[] }>("chats", workspaceId),
        pedir<{ citas: Cita[] }>("citas", workspaceId),
      ])
      setEstado(e)
      setChats(c.chats)
      setCitas(ci.citas.filter((x) => x.estado === "agendada"))
    } catch (err) {
      const codigo = err instanceof Error ? err.message : ""
      setError(MENSAJES[codigo] || "No se pudo cargar el chatbot.")
    } finally {
      setCargando(false)
    }
  }, [workspaceId])

  useEffect(() => {
    void cargar()
  }, [cargar])

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <Bot className="h-6 w-6" /> Chatbot
          </h1>
          <p className="text-sm text-muted-foreground">
            Sofía atiende tu WhatsApp y agenda citas. Vista de solo lectura.
          </p>
        </div>
        <Button variant="outline" onClick={() => void cargar()} disabled={cargando}>
          {cargando ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Actualizar
        </Button>
      </header>

      {error ? (
        <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm">{error}</p>
      ) : null}

      {estado ? (
        <section className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg border p-4">
            <p className="text-sm text-muted-foreground">WhatsApp</p>
            <p className="mt-1 flex items-center gap-2 font-medium">
              <Badge variant={estado.wa.conectado ? "default" : "destructive"}>
                {estado.wa.conectado ? "Conectado" : "Desconectado"}
              </Badge>
              {estado.wa.numeroUltimos4 ? <span>···{estado.wa.numeroUltimos4}</span> : null}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Consultado {new Date(estado.consultadoEn).toLocaleTimeString("es-US")}
            </p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="text-sm text-muted-foreground">Sofía</p>
            <p className="mt-1 font-medium">{estado.botActivo ? "Encendida" : "Apagada"}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {estado.resumen.teToca} conversación(es) esperando humano
            </p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="text-sm text-muted-foreground">Resumen</p>
            <p className="mt-1 font-medium">
              {estado.resumen.chats} chats · {estado.resumen.citasAgendadas} citas agendadas
            </p>
          </div>
        </section>
      ) : null}

      {estado && !estado.wa.conectado ? (
        <VincularWhatsApp onConectado={() => void cargar()} />
      ) : null}

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <MessageCircle className="h-5 w-5" /> Conversaciones
        </h2>
        {chats.length === 0 && !cargando ? (
          <p className="text-sm text-muted-foreground">Todavía no hay conversaciones de prospectos.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {chats.map((c) => (
              <li key={c.id} className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">{c.nombre || c.telefono || "Prospecto"}</p>
                  <Badge variant="secondary">{c.estado}</Badge>
                </div>
                {c.lugar ? <p className="text-xs text-muted-foreground">{c.lugar}</p> : null}
                {c.ultimo ? (
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{c.ultimo.texto}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <CalendarClock className="h-5 w-5" /> Citas de Sofía
        </h2>
        {citas.length === 0 && !cargando ? (
          <p className="text-sm text-muted-foreground">No hay citas agendadas por el bot.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {citas.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-4">
                <p className="font-medium">{c.nombre || "Cita"}</p>
                <p className="text-sm text-muted-foreground">
                  {c.inicio ? new Date(c.inicio).toLocaleString("es-US") : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
