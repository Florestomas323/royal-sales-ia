"use client"

import { useRef, useState } from "react"
import { toast } from "sonner"
import { Sparkles, Send, Copy, Check, MessageSquareText, StickyNote, Loader2, RotateCcw, AlertCircle } from "lucide-react"
import type { Lead } from "@/types"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Textarea } from "@/components/ui/textarea"
import { auth } from "@/lib/firebase/client"
import { addNote, type ActorContext } from "@/lib/firebase/activities"
import { describeError } from "@/lib/firebase/errors"
import { t } from "@/lib/i18n"
import { cn } from "@/lib/utils"

/**
 * Royal AI — asistente IA real del prospecto.
 *
 * Cada pregunta va a POST /api/royal-ai con el ID token. El servidor lee el
 * prospecto, sus citas, su actividad y su campaña con el Admin SDK, verifica
 * permisos y llama a OpenAI; el navegador solo manda el id del prospecto, la
 * pregunta y el historial de ESTA sesión. Nada se persiste: al cerrar el
 * prospecto la conversación desaparece. Sin respuesta de la IA no hay texto
 * de relleno: se muestra el error real con opción de reintentar.
 */

type Intent = "call_priority" | "summary" | "next_step" | "whatsapp" | "appointment_prep" | "objection" | "campaign"

const SUGGESTIONS: { intent: Intent; label: string }[] = [
  { intent: "call_priority", label: t.ai.suggestions.callPriority },
  { intent: "summary", label: t.ai.suggestions.summary },
  { intent: "next_step", label: t.ai.suggestions.nextStep },
  { intent: "whatsapp", label: t.ai.suggestions.whatsapp },
  { intent: "appointment_prep", label: t.ai.suggestions.appointmentPrep },
  { intent: "objection", label: t.ai.suggestions.objection },
  { intent: "campaign", label: t.ai.suggestions.campaign },
]

interface Message {
  id: string
  role: "user" | "assistant"
  text: string
}

interface PendingRequest {
  message: string
  intent: Intent | null
  display: string
}

const MAX_HISTORY = 6

function errorMessage(code: string, quota?: string): string {
  const e = t.ai.errors as Record<string, string>
  if (code === "quota_exceeded") return e[`quota_${quota ?? ""}`] ?? e.generic
  if (code === "missing_token" || code === "invalid_token" || code === "not_signed_in") return e.session
  return e[code] ?? e.generic
}

export function LeadAiAssistant({
  lead,
  actor = null,
  canAddNote = false,
}: {
  lead: Lead
  /** Required to save an answer as a note; absent → no "Usar en nota". */
  actor?: ActorContext | null
  canAddNote?: boolean
}) {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<{ text: string; retry: PendingRequest | null } | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState<{ id: string; text: string } | null>(null)
  const [savingNote, setSavingNote] = useState(false)
  const inFlight = useRef(false)

  async function ask(req: PendingRequest, addUserBubble: boolean) {
    if (inFlight.current) return // double-tap guard
    inFlight.current = true
    setLoading(true)
    setError(null)
    const history = messages.slice(-MAX_HISTORY).map((m) => ({ role: m.role, text: m.text }))
    if (addUserBubble) {
      setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", text: req.display }])
    }
    try {
      const token = await auth.currentUser?.getIdToken()
      if (!token) {
        setError({ text: t.ai.errors.session, retry: null })
        return
      }
      let res: Response
      try {
        res = await fetch("/api/royal-ai", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ leadId: lead.id, message: req.message, intent: req.intent, history }),
        })
      } catch {
        setError({ text: t.ai.errors.network, retry: req })
        return
      }
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; answer?: string; error?: string; quota?: string }
      if (!res.ok || !body.ok || typeof body.answer !== "string") {
        const code = body.error ?? "generic"
        // Configuration, access and archive problems do not improve on retry.
        const retryable = !["ai_not_configured", "lead_not_found", "lead_archived", "message_too_long", "pii_blocked", "ai_provider_auth"].includes(code)
        setError({ text: errorMessage(code, body.quota), retry: retryable ? req : null })
        return
      }
      setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: "assistant", text: body.answer as string }])
    } finally {
      inFlight.current = false
      setLoading(false)
    }
  }

  function sendText(text: string) {
    const trimmed = text.trim()
    if (!trimmed || loading) return
    setInput("")
    void ask({ message: trimmed, intent: null, display: trimmed }, true)
  }

  function copy(id: string, text: string) {
    navigator.clipboard?.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 1500)
  }

  async function saveNote() {
    if (!noteDraft || !actor || savingNote) return
    if (!noteDraft.text.trim()) {
      toast.error(t.leads.detail.noteEmpty)
      return
    }
    setSavingNote(true)
    try {
      await addNote(lead, actor, noteDraft.text)
      toast.success(t.leads.detail.noteSaved)
      setNoteDraft(null)
    } catch (err) {
      toast.error(t.leads.detail.noteError, { description: describeError(err).message })
    } finally {
      setSavingNote(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-primary/20 bg-primary/[0.03] p-3">
      <div className="flex items-center gap-2">
        <div className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <Sparkles className="size-3.5" />
        </div>
        <div className="flex flex-col">
          <span className="text-sm font-semibold leading-none">{t.ai.assistant}</span>
          <span className="text-xs text-muted-foreground">{t.ai.assistantSubtitle}</span>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        {messages.length === 0 && (
          <p className="rounded-lg bg-card px-3 py-2 text-sm leading-relaxed text-muted-foreground shadow-sm text-pretty">
            {t.ai.intro}
          </p>
        )}
        {messages.map((m) => (
          <div
            key={m.id}
            className={cn(
              "group/msg flex flex-col gap-1 rounded-lg px-3 py-2 text-sm",
              m.role === "assistant"
                ? "bg-card text-card-foreground shadow-sm"
                : "self-end bg-primary text-primary-foreground",
            )}
          >
            <p className="whitespace-pre-line leading-relaxed text-pretty">{m.text}</p>
            {m.role === "assistant" && (
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => copy(m.id, m.text)}
                  className="flex w-fit items-center gap-1 text-xs text-muted-foreground transition-opacity hover:text-foreground sm:opacity-0 sm:group-hover/msg:opacity-100"
                >
                  {copiedId === m.id ? (
                    <>
                      <Check className="size-3" /> {t.common.copied}
                    </>
                  ) : (
                    <>
                      <Copy className="size-3" /> {t.common.copy}
                    </>
                  )}
                </button>
                {canAddNote && actor && (
                  <button
                    type="button"
                    onClick={() => setNoteDraft({ id: m.id, text: m.text })}
                    className="flex w-fit items-center gap-1 text-xs text-muted-foreground transition-opacity hover:text-foreground sm:opacity-0 sm:group-hover/msg:opacity-100"
                  >
                    <StickyNote className="size-3" /> {t.ai.useInNote}
                  </button>
                )}
              </div>
            )}
            {noteDraft?.id === m.id && (
              <div className="mt-1 flex flex-col gap-2">
                <Textarea
                  autoFocus
                  rows={4}
                  value={noteDraft.text}
                  disabled={savingNote}
                  onChange={(e) => setNoteDraft({ id: m.id, text: e.target.value })}
                  className="min-h-24 text-base sm:text-sm"
                />
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" className="h-11 flex-1 sm:h-8" disabled={savingNote} onClick={() => setNoteDraft(null)}>
                    {t.common.cancel}
                  </Button>
                  <Button size="sm" className="h-11 flex-1 gap-1.5 sm:h-8" disabled={savingNote} onClick={() => void saveNote()}>
                    {savingNote && <Loader2 className="size-3.5 animate-spin" />}
                    {t.ai.noteSave}
                  </Button>
                </div>
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="flex items-center gap-2 rounded-lg bg-card px-3 py-2 text-sm text-muted-foreground shadow-sm" role="status">
            <Loader2 className="size-3.5 animate-spin" />
            {t.ai.thinking}
          </div>
        )}

        {error && !loading && (
          <div className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm" role="alert">
            <span className="flex items-start gap-1.5 text-destructive">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              <span className="text-pretty">{error.text}</span>
            </span>
            {error.retry && (
              <Button variant="outline" size="sm" className="h-9 w-fit gap-1.5 sm:h-8" onClick={() => void ask(error.retry as PendingRequest, false)}>
                <RotateCcw className="size-3.5" />
                {t.ai.retry}
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((s) => (
          <Badge
            key={s.intent}            variant="outline"
            variant="outline"
            aria-disabled={loading}
            className={cn(
              "cursor-pointer gap-1 border-primary/30 bg-background font-normal hover:bg-primary/5",
              loading && "pointer-events-none opacity-50",
            )}
            onClick={() => {
              if (loading) return
              void ask({ message: "", intent: s.intent, display: s.label }, true)
            }}
          >
            <MessageSquareText className="size-3" />
            {s.label}
          </Badge>
        ))}
      </div>

      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          sendText(input)
        }}
      >
        <input
          value={input}
          maxLength={800}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              sendText(input)
            }
          }}
          placeholder={t.ai.inputPlaceholder}
          className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <Button type="submit" size="icon-sm" disabled={!input.trim() || loading}>
          {loading ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
          <span className="sr-only">{t.common.send}</span>
        </Button>
      </form>

      <p className="text-[11px] leading-snug text-muted-foreground text-pretty">
        {t.ai.disclaimer} {t.ai.sessionOnly}
      </p>
    </div>
  )
}
