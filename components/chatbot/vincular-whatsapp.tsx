"use client"

/**
 * Vincular WhatsApp desde el workspace: muestra el QR actual del servicio
 * bot de este workspace y refresca cada 3 s hasta que conecte. El QR solo
 * lo pide el proxy servidor /api/chatbot/vinculacion (dueño + MFA); aquí no
 * hay claves. Al conectar, avisa al padre para recargar el estado.
 */
import { useCallback, useEffect, useRef, useState } from "react"
import { Loader2, QrCode } from "lucide-react"
import { auth } from "@/lib/firebase/client"
import { useWorkspace } from "@/lib/firebase/workspace-context"
import { Button } from "@/components/ui/button"

interface Vinculacion {
  conectado: boolean
  numeroUltimos4: string
  qr: string
  codigo: string
}

const MENSAJES: Record<string, string> = {
  sin_permiso: "Solo el dueño del workspace puede vincular el número.",
  mfa_required: "Completa la verificación en dos pasos para ver el código QR.",
  chatbot_no_configurado: "El chatbot aún no está conectado a este workspace.",
  bot_no_responde: "El bot no respondió. Puede estar reiniciando; intenta de nuevo en un minuto.",
}

export function VincularWhatsApp({ onConectado }: { onConectado?: () => void }) {
  const { workspaceId } = useWorkspace()
  const [datos, setDatos] = useState<Vinculacion | null>(null)
  const [error, setError] = useState("")
  const avisado = useRef(false)

  const pedir = useCallback(async () => {
    try {
      const token = await auth.currentUser?.getIdToken()
      if (!token) throw new Error("sin_sesion")
      const params = workspaceId ? `?${new URLSearchParams({ workspaceId }).toString()}` : ""
      const res = await fetch(`/api/chatbot/vinculacion${params}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      })
      const cuerpo = (await res.json().catch(() => null)) as (Vinculacion & { error?: string }) | null
      if (!res.ok || !cuerpo) throw new Error(cuerpo?.error || `error_${res.status}`)
      setDatos(cuerpo)
      setError("")
      if (cuerpo.conectado && !avisado.current) {
        avisado.current = true
        onConectado?.()
      }
    } catch (err) {
      const codigo = err instanceof Error ? err.message : ""
      setError(MENSAJES[codigo] || "No se pudo cargar el código de vinculación.")
    }
  }, [onConectado, workspaceId])

  useEffect(() => {
    void pedir()
    const id = setInterval(() => {
      if (!avisado.current) void pedir()
    }, 3000)
    return () => clearInterval(id)
  }, [pedir])

  if (datos?.conectado) {
    return (
      <section className="rounded-lg border p-4">
        <p className="font-medium">
          WhatsApp conectado{datos.numeroUltimos4 ? ` ···${datos.numeroUltimos4}` : ""} ✅
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          Sofía ya atiende este número. No cierres la sesión en tu teléfono.
        </p>
      </section>
    )
  }

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="flex items-center gap-2 font-semibold">
        <QrCode className="h-5 w-5" /> Vincula tu WhatsApp
      </h2>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        <li>En tu teléfono abre WhatsApp del número que va a atender Sofía.</li>
        <li>Ve a Ajustes → Dispositivos vinculados → Vincular un dispositivo.</li>
        <li>Escanea este código y espera a que diga conectado.</li>
      </ol>
      {error ? (
        <div className="space-y-2">
          <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">{error}</p>
          <Button variant="outline" onClick={() => void pedir()}>Intentar de nuevo</Button>
        </div>
      ) : datos?.qr ? (
        <div className="space-y-2">
          {/* QR efímero del bot (data URL); sin optimización de imagen a propósito */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={datos.qr} alt="Código QR para vincular WhatsApp" width={260} height={260} className="rounded bg-white p-2" />
          <p className="text-xs text-muted-foreground">El código se renueva solo cada pocos segundos.</p>
          {datos.codigo ? (
            <p className="text-sm">¿No puedes escanear? Código alternativo: <strong>{datos.codigo}</strong></p>
          ) : null}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Generando código…
        </p>
      )}
    </section>
  )
}
