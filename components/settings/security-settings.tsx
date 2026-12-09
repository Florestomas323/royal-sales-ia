"use client"

import * as React from "react"
import { toast } from "sonner"
import { KeyRound, Loader2, ShieldCheck } from "lucide-react"
import type { MultiFactorInfo } from "firebase/auth"

import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { useAuth } from "@/lib/firebase/auth-context"
import {
  enrolledFactors,
  finishTotpEnrollment,
  removeFactor,
  startTotpEnrollment,
  type PendingTotpEnrollment,
} from "@/lib/firebase/mfa-client"
import { mfaErrorKind, normalizeTotpCode, TOTP_FACTOR_ID } from "@/lib/auth/mfa"
import { t } from "@/lib/i18n"

/**
 * Configuración → Seguridad: TOTP second factor for the signed-in user.
 * Everything happens between the browser and Firebase; no secret is stored
 * by Royal Sales IA. Requires the project-level TOTP switch (super admin).
 */
export function SecuritySettings() {
  const { user } = useAuth()
  const s = t.settings.security
  const [factors, setFactors] = React.useState<MultiFactorInfo[]>(() => (user ? enrolledFactors(user) : []))
  const [pending, setPending] = React.useState<PendingTotpEnrollment | null>(null)
  const [code, setCode] = React.useState("")
  const [deviceName, setDeviceName] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [confirmingRemove, setConfirmingRemove] = React.useState<string | null>(null)

  const refresh = React.useCallback(() => {
    if (user) setFactors([...enrolledFactors(user)])
  }, [user])

  React.useEffect(() => {
    refresh()
  }, [refresh])

  if (!user) return null
  const totpFactors = factors.filter((f) => f.factorId === TOTP_FACTOR_ID)
  const active = totpFactors.length > 0

  function fail(err: unknown) {
    setError(t.auth.mfaErrors[mfaErrorKind((err as { code?: string } | null)?.code)])
  }

  async function begin() {
    if (!user) return
    setError(null)
    setBusy(true)
    try {
      setPending(await startTotpEnrollment(user))
      setCode("")
      setDeviceName("")
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  async function confirm(e: React.FormEvent) {
    e.preventDefault()
    if (!user || !pending) return
    const digits = normalizeTotpCode(code)
    if (!digits) {
      setError(t.auth.mfaErrors.invalid_code)
      return
    }
    setError(null)
    setBusy(true)
    try {
      await finishTotpEnrollment(user, pending, digits, deviceName.trim() || s.defaultDeviceName)
      setPending(null)
      refresh()
      toast.success(s.enrolled, { description: s.enrolledDescription })
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  async function remove(factor: MultiFactorInfo) {
    if (!user) return
    if (confirmingRemove !== factor.uid) {
      setConfirmingRemove(factor.uid)
      return
    }
    setError(null)
    setBusy(true)
    try {
      await removeFactor(user, factor)
      setConfirmingRemove(null)
      refresh()
      toast.success(s.removed)
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4" />
          {s.title}
          <Badge variant={active ? "default" : "outline"}>{active ? s.statusOn : s.statusOff}</Badge>
        </CardTitle>
        <CardDescription>{s.description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {totpFactors.length > 0 && (
          <ul className="flex flex-col gap-2">
            {totpFactors.map((f) => (
              <li key={f.uid} className="flex items-center justify-between gap-3 rounded-md border p-3">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium">{f.displayName || s.defaultDeviceName}</span>
                  <span className="text-xs text-muted-foreground">
                    {s.enrolledOn(new Date(f.enrollmentTime).toLocaleDateString("es-US"))}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={confirmingRemove === f.uid ? "destructive" : "outline"}
                  disabled={busy}
                  onClick={() => void remove(f)}
                >
                  {confirmingRemove === f.uid ? s.confirmRemove : s.remove}
                </Button>
              </li>
            ))}
          </ul>
        )}

        {pending ? (
          <form onSubmit={confirm} noValidate>
            <FieldGroup>
              <Field>
                <FieldDescription>{s.step1}</FieldDescription>
                <a
                  href={pending.otpauthUri}
                  className={buttonVariants({ variant: "outline", className: "w-full sm:w-auto" })}
                >
                  <KeyRound data-icon="inline-start" />
                  {s.openInApp}
                </a>
              </Field>
              <Field>
                <FieldLabel htmlFor="totp-secret">{s.secretLabel}</FieldLabel>
                <code id="totp-secret" className="select-all break-all rounded-md bg-muted px-3 py-2 font-mono text-sm">
                  {pending.secretKey}
                </code>
              </Field>
              <Field>
                <FieldLabel htmlFor="totp-device">{s.deviceName}</FieldLabel>
                <Input
                  id="totp-device"
                  value={deviceName}
                  placeholder={s.deviceNamePlaceholder}
                  maxLength={40}
                  onChange={(e) => setDeviceName(e.target.value)}
                />
              </Field>
              <Field data-invalid={!!error || undefined}>
                <FieldLabel htmlFor="totp-code">{s.step2}</FieldLabel>
                <Input
                  id="totp-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={7}
                  placeholder="123456"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  aria-invalid={!!error || undefined}
                  required
                />
              </Field>
              {error && <FieldError>{error}</FieldError>}
              <div className="flex gap-2">
                <Button type="submit" disabled={busy}>
                  {busy && <Loader2 className="animate-spin" data-icon="inline-start" />}
                  {s.confirm}
                </Button>
                <Button type="button" variant="ghost" disabled={busy} onClick={() => setPending(null)}>
                  {s.cancel}
                </Button>
              </div>
            </FieldGroup>
          </form>
        ) : (
          <div className="flex flex-col gap-2">
            {error && <FieldError>{error}</FieldError>}
            <Button type="button" className="w-full sm:w-auto" disabled={busy} onClick={() => void begin()}>
              {busy && <Loader2 className="animate-spin" data-icon="inline-start" />}
              {busy ? s.loading : active ? s.addAnother : s.enroll}
            </Button>
            {active && totpFactors.length < 2 && (
              <p className="text-xs text-muted-foreground">{s.addAnotherHint}</p>
            )}
          </div>
        )}

        <p className="text-xs text-muted-foreground">{s.googleNote}</p>
      </CardContent>
    </Card>
  )
}
