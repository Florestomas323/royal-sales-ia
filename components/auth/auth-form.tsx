"use client"

import { useEffect, useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import { Eye, EyeOff, Loader2 } from "lucide-react"
import { FirebaseError } from "firebase/app"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { useAuth } from "@/lib/firebase/auth-context"
import { checkInvitation } from "@/lib/firebase/invitations"
import { answerMfaChallenge, mfaChallengeFrom, type MfaChallenge } from "@/lib/firebase/mfa-client"
import { cooldownSecondsLeft } from "@/lib/auth/password-reset"
import { mfaErrorKind, normalizeTotpCode } from "@/lib/auth/mfa"
import { countsAsFailedAttempt, lockMinutesLeft, type AttemptStatus } from "@/lib/auth/login-attempts"
import { checkLoginLock, reportLoginFailure, reportLoginSuccess } from "@/lib/firebase/login-attempts"
import { t } from "@/lib/i18n"

/**
 * Access is invitation-only. There is no public sign-up:
 *   "signin"   → existing account
 *   "activate" → the person types the email they were invited with; the server
 *                confirms an unclaimed invitation exists before any account is
 *                created. Without one, no account is created at all.
 *   "reset"    → password recovery: always the same neutral answer, whether or
 *                not the email has an account (no enumeration).
 *   "mfa"      → second step when the account has TOTP enrolled.
 *
 * Email + password sign-in has a fixed limit: 5 wrong attempts with the same
 * email lock it for 15 minutes (counted on the server, see
 * app/api/auth/login-attempts). Google, activation and recovery are not
 * affected, so "¿Olvidaste tu contraseña?" keeps working during a lock, and
 * completing the reset lifts the lock and resets the count at once.
 *
 * The security boundary is NOT this screen: a Firebase Auth account grants no
 * data access by itself. Reading anything requires `memberships/{uid}`, which
 * Security Rules only allow to be created by matching an invitation.
 */
type Mode = "signin" | "activate" | "reset" | "mfa"

function friendlyError(code: string): string {
  const e = t.auth.errors
  switch (code) {
    case "auth/invalid-email":
      return e.invalidEmail
    case "auth/invalid-credential":
    case "auth/invalid-login-credentials":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return e.invalidCredential
    case "auth/email-already-in-use":
      return e.emailInUse
    case "auth/weak-password":
      return e.weakPassword
    case "auth/too-many-requests":
      return e.tooManyRequests
    case "auth/operation-not-allowed":
      return e.operationNotAllowed
    case "auth/configuration-not-found":
      return e.configurationNotFound
    case "auth/network-request-failed":
      return e.networkFailed
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return e.popupClosed
    case "auth/popup-blocked":
      return e.popupBlocked
    case "auth/unauthorized-domain":
      return e.unauthorizedDomain
    default:
      return e.generic
  }
}

/** Message for a locked email. */
function lockedMessage(status: Extract<AttemptStatus, { locked: true }>): string {
  const e = t.auth.errors
  return `${e.accountLocked(lockMinutesLeft(status.retryAfterMs))} ${e.lockedResetHint}`
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className="size-4" data-icon="inline-start">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  )
}

export function AuthForm() {
  const { signIn, signUp, signInWithGoogle, signOut, sendPasswordReset } = useAuth()
  const router = useRouter()

  const [mode, setMode] = useState<Mode>("signin")
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [googleLoading, setGoogleLoading] = useState(false)
  /** Set once the server confirmed an invitation for this exact email. */
  const [invitedEmail, setInvitedEmail] = useState<string | null>(null)
  /** Pending second step after a correct password / Google sign-in. */
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null)
  const [mfaCode, setMfaCode] = useState("")
  /** The pending second step came from email + password (not Google). */
  const [mfaFromPassword, setMfaFromPassword] = useState(false)
  /** When the last reset link was requested, for the resend cooldown. */
  const [lastResetAt, setLastResetAt] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const resetCooldown = cooldownSecondsLeft(lastResetAt, now)

  useEffect(() => {
    if (resetCooldown <= 0) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [resetCooldown])

  const isActivate = mode === "activate"
  const isReset = mode === "reset"
  const isMfa = mode === "mfa"
  const invitationConfirmed = isActivate && invitedEmail === email.trim().toLowerCase()

  function switchMode(next: Mode) {
    setMode(next)
    setError(null)
    setNotice(null)
    setInvitedEmail(null)
    setPassword("")
    setShowPassword(false)
    setChallenge(null)
    setMfaCode("")
    setMfaFromPassword(false)
  }

  /**
   * After a correct email + password (and second factor, if any): resets the
   * failed-attempt count. If the server says the email is locked (a lock set
   * meanwhile), the session is closed again. Returns true when it was locked.
   */
  async function lockedAfterPasswordSignIn(): Promise<boolean> {
    const gate = await reportLoginSuccess()
    if (!gate?.locked) return false
    await signOut().catch(() => undefined)
    setError(lockedMessage(gate))
    return true
  }

  /** A correct first factor on an account with MFA: ask for the code. */
  function startMfaStep(err: unknown, fromPassword: boolean): boolean {
    const next = mfaChallengeFrom(err)
    if (!next) return false
    if (!next.totpHint) {
      setError(t.auth.mfaNoTotp)
    } else {
      setChallenge(next)
      setMfaCode("")
      setMfaFromPassword(fromPassword)
      setMode("mfa")
      setError(null)
      setNotice(null)
    }
    return true
  }

  async function handleReset() {
    setError(null)
    setNotice(null)
    if (resetCooldown > 0) return
    setSubmitting(true)
    try {
      const outcome = await sendPasswordReset(email.trim().toLowerCase())
      const e = t.auth.errors
      if (outcome === "sent") {
        setNotice(t.auth.resetSent)
        const sentAt = Date.now()
        setLastResetAt(sentAt)
        setNow(sentAt)
      } else if (outcome === "invalid_email") {
        setError(e.invalidEmail)
      } else if (outcome === "rate_limited") {
        setError(e.tooManyRequests)
      } else if (outcome === "network") {
        setError(e.networkFailed)
      } else {
        setError(e.generic)
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleMfa() {
    setError(null)
    const code = normalizeTotpCode(mfaCode)
    if (!code || !challenge) {
      setError(t.auth.mfaErrors.invalid_code)
      return
    }
    setSubmitting(true)
    try {
      await answerMfaChallenge(challenge, code)
      if (mfaFromPassword && (await lockedAfterPasswordSignIn())) {
        setChallenge(null)
        setMfaFromPassword(false)
        setMode("signin")
        setSubmitting(false)
        return
      }
      router.replace("/panel")
    } catch (err) {
      const kind = mfaErrorKind((err as { code?: string } | null)?.code)
      setError(t.auth.mfaErrors[kind])
      if (kind === "session_expired") {
        setChallenge(null)
        setMfaFromPassword(false)
        setMode("signin")
      }
      setSubmitting(false)
    }
  }

  async function handleCheckInvitation() {
    setError(null)
    setNotice(null)
    setSubmitting(true)
    try {
      const target = email.trim().toLowerCase()
      const result = await checkInvitation(target)
      if (result.status === "invited") {
        setInvitedEmail(target)
        setNotice(t.auth.invitationFound(target))
      } else if (result.status === "not_invited") {
        setError(t.auth.invitationNotFound)
      } else {
        setError(t.auth.invitationUnavailable)
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleGoogle() {
    setError(null)
    setGoogleLoading(true)
    try {
      await signInWithGoogle()
      router.replace("/panel")
    } catch (err) {
      if (startMfaStep(err, false)) {
        setGoogleLoading(false)
        return
      }
      if (err instanceof FirebaseError) {
        setError(friendlyError(err.code))
      } else {
        setError(t.auth.errors.googleFailed)
      }
      setGoogleLoading(false)
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      if (isActivate) {
        // Belt and braces: never create an account without a confirmed invitation.
        if (!invitationConfirmed) {
          setError(t.auth.invitationNotFound)
          setSubmitting(false)
          return
        }
        await signUp(name.trim(), email.trim(), password)
      } else {
        // Checked BEFORE trying: while locked, not even the right password is sent.
        const lock = await checkLoginLock(email)
        if (lock?.locked) {
          setError(lockedMessage(lock))
          setSubmitting(false)
          return
        }
        await signIn(email.trim(), password)
        if (await lockedAfterPasswordSignIn()) {
          setSubmitting(false)
          return
        }
      }
      router.replace("/panel")
    } catch (err) {
      if (startMfaStep(err, !isActivate)) {
        setSubmitting(false)
        return
      }
      if (!isActivate && err instanceof FirebaseError && countsAsFailedAttempt(err.code)) {
        const status = await reportLoginFailure(email)
        if (status?.locked) {
          setError(lockedMessage(status))
        } else if (status) {
          setError(`${friendlyError(err.code)} ${t.auth.errors.attemptsLeft(status.remaining)}`)
        } else {
          setError(friendlyError(err.code))
        }
      } else if (err instanceof FirebaseError) {
        setError(friendlyError(err.code))
      } else {
        setError(t.auth.errors.generic)
      }
      setSubmitting(false)
    }
  }

  // In activation mode the first step only verifies the invitation.
  function onSubmit(e: FormEvent) {
    if (isReset || isMfa) {
      e.preventDefault()
      void (isReset ? handleReset() : handleMfa())
      return
    }
    if (isActivate && !invitationConfirmed) {
      e.preventDefault()
      void handleCheckInvitation()
      return
    }
    void handleSubmit(e)
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <div className="mb-6 flex flex-col gap-1.5">
        <h2 className="text-2xl font-semibold tracking-tight text-balance">
          {isMfa
            ? t.auth.mfaTitle
            : isReset
              ? t.auth.resetTitle
              : isActivate
                ? t.auth.activateAccount
                : t.auth.welcomeBack}
        </h2>
        <p className="text-sm text-muted-foreground">
          {isMfa
            ? t.auth.mfaSubtitle
            : isReset
              ? t.auth.resetSubtitle
              : isActivate
                ? t.auth.activateSubtitle
                : t.auth.signInSubtitle}
        </p>
      </div>

      {isMfa ? (
        <FieldGroup>
          <Field data-invalid={!!error || undefined}>
            <FieldLabel htmlFor="mfa-code">{t.auth.mfaCode}</FieldLabel>
            <Input
              id="mfa-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]*"
              maxLength={7}
              placeholder="123456"
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              aria-invalid={!!error || undefined}
              autoFocus
              required
            />
          </Field>
          {error && (
            <Field data-invalid>
              <FieldError>{error}</FieldError>
            </Field>
          )}
          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting && <Loader2 className="animate-spin" data-icon="inline-start" />}
            {submitting ? t.auth.mfaVerifying : t.auth.mfaVerify}
          </Button>
          <FieldDescription className="text-center">
            <button
              type="button"
              className="font-medium text-primary underline underline-offset-4"
              onClick={() => switchMode("signin")}
            >
              {t.auth.backToSignIn}
            </button>
          </FieldDescription>
        </FieldGroup>
      ) : isReset ? (
        <FieldGroup>
          <Field data-invalid={!!error || undefined}>
            <FieldLabel htmlFor="reset-email">{t.auth.workEmail}</FieldLabel>
            <Input
              id="reset-email"
              type="email"
              autoComplete="email"
              placeholder={t.auth.emailPlaceholder}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={!!error || undefined}
              required
            />
            {notice && !error && <FieldDescription>{notice}</FieldDescription>}
          </Field>
          {error && (
            <Field data-invalid>
              <FieldError>{error}</FieldError>
            </Field>
          )}
          <Button type="submit" className="w-full" disabled={submitting || resetCooldown > 0 || !email.trim()}>
            {submitting && <Loader2 className="animate-spin" data-icon="inline-start" />}
            {submitting ? t.auth.sendingResetLink : t.auth.sendResetLink}
          </Button>
          {resetCooldown > 0 && (
            <FieldDescription className="text-center">{t.auth.resendIn(resetCooldown)}</FieldDescription>
          )}
          <FieldDescription className="text-center text-pretty">{t.auth.resetGoogleNote}</FieldDescription>
          <FieldDescription className="text-center">
            <button
              type="button"
              className="font-medium text-primary underline underline-offset-4"
              onClick={() => switchMode("signin")}
            >
              {t.auth.backToSignIn}
            </button>
          </FieldDescription>
        </FieldGroup>
      ) : (
      <FieldGroup>
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={handleGoogle}
          disabled={googleLoading || submitting}
        >
          {googleLoading ? (
            <Loader2 className="animate-spin" data-icon="inline-start" />
          ) : (
            <GoogleMark />
          )}
          {t.auth.continueWithGoogle}
        </Button>

        <div className="flex items-center gap-3">
          <span className="h-px flex-1 bg-border" />
          <span className="text-xs text-muted-foreground">{t.auth.orWithEmail}</span>
          <span className="h-px flex-1 bg-border" />
        </div>

        {invitationConfirmed && (
          <Field>
            <FieldLabel htmlFor="name">{t.auth.fullName}</FieldLabel>
            <Input
              id="name"
              type="text"
              autoComplete="name"
              placeholder={t.auth.fullNamePlaceholder}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </Field>
        )}

        <Field data-invalid={!!error || undefined}>
          <FieldLabel htmlFor="email">{t.auth.workEmail}</FieldLabel>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            placeholder={t.auth.emailPlaceholder}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value)
              // Changing the email invalidates a previous confirmation.
              if (invitedEmail) setInvitedEmail(null)
            }}
            readOnly={invitationConfirmed}
            aria-invalid={!!error || undefined}
            required
          />
          {notice && !error && <FieldDescription>{notice}</FieldDescription>}
        </Field>

        {(!isActivate || invitationConfirmed) && (
          <Field data-invalid={!!error || undefined}>
            <FieldLabel htmlFor="password">{t.auth.password}</FieldLabel>
            <div className="relative">
              <Input
                id="password"
                type={showPassword ? "text" : "password"}
                autoComplete={isActivate ? "new-password" : "current-password"}
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={!!error || undefined}
                className="pr-12"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? t.auth.hidePassword : t.auth.showPassword}
                aria-pressed={showPassword}
                title={showPassword ? t.auth.hidePassword : t.auth.showPassword}
                className="absolute top-1/2 right-1 flex size-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {showPassword ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
              </button>
            </div>
            {isActivate && !error && <FieldDescription>{t.auth.passwordHint}</FieldDescription>}
            {!isActivate && (
              <FieldDescription>
                <button
                  type="button"
                  className="font-medium text-primary underline underline-offset-4"
                  onClick={() => {
                    // Keep the typed email: it is the one to recover.
                    setMode("reset")
                    setError(null)
                    setNotice(null)
                    setPassword("")
                  }}
                >
                  {t.auth.forgotPassword}
                </button>
              </FieldDescription>
            )}
          </Field>
        )}

        {error && (
          <Field data-invalid>
            <FieldError>{error}</FieldError>
          </Field>
        )}

        <Button type="submit" className="w-full" disabled={submitting || googleLoading}>
          {submitting && <Loader2 className="animate-spin" data-icon="inline-start" />}
          {isActivate
            ? invitationConfirmed
              ? t.auth.activate
              : submitting
                ? t.auth.checking
                : t.auth.checkInvitation
            : t.auth.signIn}
        </Button>

        <FieldDescription className="text-center text-pretty">
          {isActivate ? (
            <>
              {t.auth.haveAccount}{" "}
              <button
                type="button"
                className="font-medium text-primary underline underline-offset-4"
                onClick={() => switchMode("signin")}
              >
                {t.auth.goToSignIn}
              </button>
            </>
          ) : (
            <>
              {t.auth.noAccountInvite}{" "}
              <button
                type="button"
                className="font-medium text-primary underline underline-offset-4"
                onClick={() => switchMode("activate")}
              >
                {t.auth.goToActivate}
              </button>
            </>
          )}
        </FieldDescription>

        <FieldDescription className="text-center text-pretty">
          {t.auth.inviteOnlyNotice}
        </FieldDescription>
      </FieldGroup>
      )}
    </form>
  )
}
