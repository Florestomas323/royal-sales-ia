"use client"


/**
 * Módulo Chatbot.
 * Muestra el estado real del bot Royal Cita IA del workspace en sesión:
 * conexión de WhatsApp, chats de Sofía y citas agendadas. Todo viene del
 * proxy servidor /api/chatbot; aquí no hay claves.
 * Acciones por conversación (ejecutadas en el bot, vía POST /api/chatbot):
 *  - Retomar: en chats pausados / esperando a una persona, Sofía vuelve a atender.
 *  - Eliminar: borra la conversación del bot, con confirmación.
 */
import { useCallback, useEffect, useState } from "react"
import { Bot, CalendarClock, ChevronRight, Loader2, MessageCircle, Phone, Play, RefreshCw, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/shared/confirm-dialog"
import { esRetomable, puedeAccionChat, type AccionChat } from "@/lib/chatbot/servicio-bot"
import { auth } from "@/lib/firebase/client"; import { useWorkspace } from "@/lib/firebase/workspace-context"
import { pedirChatbot, type ChatResumen } from "@/lib/chatbot/cliente"
import { prospectoDelChat, telefonoVisible, whatsappDelBot } from "@/lib/chatbot/vinculo"
import { useLeads } from "@/lib/firebase/leads"
import { Conversacion } from "@/components/chatbot/conversacion"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { VincularWhatsApp } from "@/components/chatbot/vincular-whatsapp"
import { HoraCita } from "@/components/appointments/hora-cita"

interface Estado {
  workspace: { id: string; nombre: string }
  wa: { conectado: boolean; numeroUltimos4: string; desde: string | null }
  botActivo: boolean
  consultadoEn: string
  resumen: { chats: number; teToca: number; citasAgendadas: number }
}


interface Cita {
  id: string
  chatId: string
  estado: string
  inicio?: string
  fin?: string
  nombre?: string
}

const pedir = pedirChatbot

async function accionChat(accion: AccionChat, id: string, workspaceId: string | null): Promise<void> {
  const token = await auth.currentUser?.getIdToken()
  if (!token) throw new Error("sin_sesion")
  const res = await fetch("/api/chatbot", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ accion, id, ...(workspaceId ? { workspaceId } : {}) }),
    cache: "no-store",
  })
  const datos = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
  if (!res.ok || !datos?.ok) throw new Error(datos?.error || `error_${res.status}`)
}

/** Texto visible del estado del bot (el bot manda claves técnicas). */
const ESTADO_CHAT: Record<string, string> = {
  prospecto: "Sofía atiende",
  pausado: "Pausado",
  humano: "Esperando a una persona",
  pide_info: "Pide información",
  conocido: "Contacto conocido",
}

const MENSAJES_ACCION: Record<string, string> = {
  no_esta_pausado: "Esta conversación ya no está pausada. Actualiza la lista.",
  no_encontrado: "La conversación ya no existe en el bot.",
  sofia_contestando: "Sofía está contestando ese chat justo ahora. Intenta en unos segundos.",
  tiene_cita_agendada: "Tiene una cita agendada por venir: no se elimina para no perder la cita ni sus recordatorios.",
  bot_sin_acciones: "El bot de este workspace todavía no tiene esta función. Hay que actualizarlo.",
}

const MENSAJES: Record<string, string> = {
  sin_permiso: "Tu rol no tiene acceso al módulo Chatbot todavía.",
  sin_workspace: "Tu cuenta no está asignada a un workspace.",
  chatbot_no_configurado: "El chatbot aún no está conectado a este workspace.",
  bot_no_responde: "El bot no respondió. Puede estar reiniciando; intenta de nuevo en un minuto.",
  clave_invalida: "La clave de servicio del bot no coincide. Revisa la configuración.",
  clave_servicio_desactualizada:
    "Royal aún no tiene la clave vigente del chatbot de este workspace. Se actualiza sola, de forma segura, en cuanto el bot envíe a Royal el próximo prospecto de este workspace; vuelve a abrir esta vista después.",
  bot_sin_clave_del_workspace:
    "Royal tiene la clave vigente de este workspace, pero el bot que lo atiende no la reconoce. Revisa la clave de este workspace en la configuración del bot.",
    mfa_required: "Tu sesión no completó la verificación en dos pasos. Cierra sesión y vuelve a entrar.",
  
}

/** Lee `?chat=<id>&workspaceId=<id>` una vez: así la ficha del prospecto abre aquí su conversación. */
function chatPedidoEnUrl(): { chat: string; workspaceId: string } | null {
  if (typeof window === "undefined") return null
  const q = new URLSearchParams(window.location.search)
  const chat = q.get("chat") || ""
  return chat && chat.length <= 128 ? { chat, workspaceId: q.get("workspaceId") || "" } : null
}

export default function ChatbotPage() { const { workspaceId: workspaceActivo, role, isSuperAdmin } = useWorkspace()
  // El super admin que llega desde la ficha de un prospecto de otro workspace
  // consulta ESE workspace; el servidor rechaza esa elección a cualquier otro rol.
  const [pedidoUrl] = useState(chatPedidoEnUrl)
  const workspaceId = isSuperAdmin && pedidoUrl?.workspaceId ? pedidoUrl.workspaceId : workspaceActivo
  const [abierto, setAbierto] = useState<string | null>(pedidoUrl?.chat ?? null)
  const { leads } = useLeads("all", workspaceId)
  const puedeRetomar = puedeAccionChat(role, "retomar")
  const puedeEliminar = puedeAccionChat(role, "eliminar")
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [aEliminar, setAEliminar] = useState<ChatResumen | null>(null)
  const [estado, setEstado] = useState<Estado | null>(null)
  const [chats, setChats] = useState<ChatResumen[]>([])
  const [citas, setCitas] = useState<Cita[]>([])
  const [error, setError] = useState("")
  const [cargando, setCargando] = useState(true)
  const chatAbierto = chats.find((c) => c.id === abierto) ?? null
  /** Prospecto del CRM de cada conversación, en el workspace que respondió el bot. */
  const prospectoDe = (c: ChatResumen) =>
    estado ? prospectoDelChat(c, leads, estado.workspace.id)?.prospecto ?? null : null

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

  async function ejecutar(accion: AccionChat, chat: ChatResumen) {
    setOcupado(chat.id)
    try {
      await accionChat(accion, chat.id, workspaceId)
      const nombre = chat.nombre || chat.telefono || "el prospecto"
      toast.success(accion === "retomar" ? `Sofía retomó la conversación con ${nombre}` : `Conversación con ${nombre} eliminada`)
      if (accion === "eliminar") {
        setAEliminar(null)
        setChats((prev) => prev.filter((x) => x.id !== chat.id))
      }
      await cargar()
    } catch (err) {
      const codigo = err instanceof Error ? err.message : ""
      toast.error(MENSAJES_ACCION[codigo] || MENSAJES[codigo] || "No se pudo completar la acción.")
    } finally {
      setOcupado(null)
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <Bot className="h-6 w-6" /> Chatbot
          </h1>
          <p className="text-sm text-muted-foreground">
            Sofía atiende tu WhatsApp y agenda citas.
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
                {/* The whole card opens the full chat; the action buttons
                    below stay separate so a tap on «Eliminar» never opens it. */}
                <button
                  type="button"
                  onClick={() => setAbierto(c.id)}
                  className="-m-2 block w-[calc(100%+1rem)] rounded-md p-2 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={`Abrir la conversación con ${c.nombre || telefonoVisible(c.telefono, true) || "este prospecto"}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{c.nombre || "Sin nombre"}</p>
                    <span className="flex items-center gap-2">
                      <Badge variant="secondary">{ESTADO_CHAT[c.estado] || c.estado}</Badge>
                      <ChevronRight className="size-4 text-muted-foreground" />
                    </span>
                  </div>
                  <p className="mt-0.5 flex items-center gap-1.5 text-sm tabular-nums">
                    <Phone className="size-3.5 text-muted-foreground" />
                    {telefonoVisible(c.telefono, true) || (
                      <span className="text-muted-foreground">Sin número: WhatsApp no lo compartió</span>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {(() => {
                      const p = prospectoDe(c)
                      return p ? `Prospecto: ${p.name}` : "Sin prospecto vinculado en el CRM"
                    })()}
                  </p>
                  {c.lugar ? <p className="text-xs text-muted-foreground">{c.lugar}</p> : null}
                  {c.ultimo ? (
                    <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{c.ultimo.texto}</p>
                  ) : null}
                </button>
                {(puedeRetomar && esRetomable(c.estado)) || puedeEliminar ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {puedeRetomar && esRetomable(c.estado) ? (
                      <Button size="sm" disabled={ocupado !== null} onClick={() => void ejecutar("retomar", c)}>
                        {ocupado === c.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                        Retomar
                      </Button>
                    ) : null}
                    {puedeEliminar ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={ocupado !== null}
                        onClick={() => setAEliminar(c)}
                        aria-label={`Eliminar conversación con ${c.nombre || c.telefono || "prospecto"}`}
                      >
                        <Trash2 className="h-4 w-4" />
                        Eliminar
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <Sheet open={abierto !== null} onOpenChange={(v) => { if (!v) setAbierto(null) }}>
        <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
          <SheetHeader className="border-b p-4">
            <SheetTitle>{chatAbierto?.nombre || "Conversación"}</SheetTitle>
            <SheetDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {chatAbierto ? (
                <>
                  <span className="tabular-nums">
                    {telefonoVisible(chatAbierto.telefono, true) || "Sin número: WhatsApp no lo compartió"}
                  </span>
                  {whatsappDelBot(chatAbierto.telefono) ? (
                    <a href={whatsappDelBot(chatAbierto.telefono) as string} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                      wa.me
                    </a>
                  ) : null}
                  <span>{prospectoDe(chatAbierto) ? `Prospecto: ${prospectoDe(chatAbierto)?.name}` : "Sin prospecto vinculado"}</span>
                </>
              ) : cargando ? "Cargando…" : "Conversación de Sofía"}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {abierto ? <Conversacion chatId={abierto} workspaceId={workspaceId} /> : null}
          </div>
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={aEliminar !== null}
        onOpenChange={(abierto) => { if (!abierto) setAEliminar(null) }}
        title="¿Eliminar esta conversación?"
        description={
          aEliminar
            ? `Se borra del bot la conversación con ${aEliminar.nombre || aEliminar.telefono || "este prospecto"}. El prospecto del CRM no se borra. Si vuelve a escribir, entra como un chat nuevo. No se puede deshacer.`
            : ""
        }
        actionLabel="Eliminar"
        destructive
        busy={aEliminar !== null && ocupado === aEliminar.id}
        onConfirm={() => { if (aEliminar) void ejecutar("eliminar", aEliminar) }}
      />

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
                  {c.inicio ? <HoraCita iso={c.inicio} workspaceId={workspaceId} /> : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
