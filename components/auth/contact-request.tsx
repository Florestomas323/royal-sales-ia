"use client"

import { useEffect, useRef, useState, type FormEvent } from "react"
import { CheckCircle2, Loader2, Mail } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { CONTACT_EMAIL, LIMITS, validateInquiryFields, type InquiryError } from "@/lib/contact/inquiry"
import { t } from "@/lib/i18n"

/**
 * «Quiero información» on the public login page.
 *
 * Its own <form>, rendered as a SIBLING of AuthForm (never inside it), so it
 * cannot submit, reset or disturb sign-in, activation or password reset.
 * Collapsed by default to keep the login clean; `/login#informacion` opens it
 * directly (handy for a link in WhatsApp or a bio).
 */
const ANCHOR = "informacion"

type Fields = { name: string; phone: string; email: string; message: string }
const EMPTY: Fields = { name: "", phone: "", email: "", message: "" }

function messageFor(e: InquiryError): string {
  const m = t.contact.errors
  switch (e.field) {
    case "name":
      return e.reason === "too_long" ? m.nameTooLong : m.nameRequired
    case "phone":
      return e.reason === "required" ? m.phoneRequired : m.phoneInvalid
    case "email":
      return e.reason === "required" ? m.emailRequired : m.emailInvalid
    case "message":
      return m.messageTooLong
    default:
      return m.unavailable
  }
}

export function ContactRequest() {
  const [open, setOpen] = useState(false)
  const [fields, setFields] = useState<Fields>(EMPTY)
  const [honeypot, setHoneypot] = useState("")
  const [errors, setErrors] = useState<Partial<Record<keyof Fields, string>>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)
  const startedAt = useRef(0)
  const firstField = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (window.location.hash === `#${ANCHOR}`) setOpen(true)
  }, [])

  useEffect(() => {
    if (open) {
      startedAt.current = Date.now()
      firstField.current?.focus()
    }
  }, [open])

  const set = (k: keyof Fields) => (v: string) => {
    setFields((f) => ({ ...f, [k]: v }))
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }))
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    const checked = validateInquiryFields(fields)
    if (!checked.ok) {
      const next: Partial<Record<keyof Fields, string>> = {}
      for (const err of checked.errors) {
        if (err.field !== "body" && !next[err.field]) next[err.field] = messageFor(err)
      }
      setErrors(next)
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...fields, website: honeypot, startedAt: startedAt.current }),
      })
      if (res.ok) {
        setDone(true)
        setFields(EMPTY)
        return
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string; details?: InquiryError[] }
      if (res.status === 400 && body.details?.length) {
        const next: Partial<Record<keyof Fields, string>> = {}
        for (const err of body.details) {
          if (err.field !== "body" && !next[err.field]) next[err.field] = messageFor(err)
        }
        setErrors(next)
      } else if (res.status === 429) {
        setFormError(t.contact.errors.rateLimited)
      } else {
        setFormError(t.contact.errors.unavailable)
      }
    } catch {
      setFormError(t.contact.errors.network)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section id={ANCHOR} aria-labelledby="contact-title" className="mt-10 border-t pt-6">
      <div className="flex flex-col gap-1 text-center">
        <h2 id="contact-title" className="text-sm font-semibold tracking-tight">
          {t.contact.teaserTitle}
        </h2>
        <p className="text-sm text-muted-foreground text-pretty">{t.contact.teaserBody}</p>
        <a
          href={`mailto:${CONTACT_EMAIL}`}
          aria-label={`${t.contact.emailLabel}: ${CONTACT_EMAIL}`}
          className="mx-auto mt-1 inline-flex items-center gap-1.5 text-sm font-medium text-primary underline underline-offset-4"
        >
          <Mail className="size-4" aria-hidden="true" />
          {CONTACT_EMAIL}
        </a>
      </div>

      {done ? (
        <div role="status" className="mt-4 flex flex-col items-center gap-1 rounded-lg border bg-muted/40 p-4 text-center">
          <CheckCircle2 className="size-5 text-primary" aria-hidden="true" />
          <p className="text-sm font-medium">{t.contact.successTitle}</p>
          <p className="text-sm text-muted-foreground">{t.contact.successBody}</p>
        </div>
      ) : !open ? (
        <Button type="button" variant="outline" className="mt-4 w-full" onClick={() => setOpen(true)}>
          {t.contact.open}
        </Button>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="mt-4">
          <FieldGroup>
            <Field data-invalid={!!errors.name || undefined}>
              <FieldLabel htmlFor="contact-name">{t.contact.name}</FieldLabel>
              <Input
                ref={firstField}
                id="contact-name"
                autoComplete="name"
                maxLength={LIMITS.name}
                placeholder={t.contact.namePlaceholder}
                value={fields.name}
                onChange={(e) => set("name")(e.target.value)}
                aria-invalid={!!errors.name || undefined}
                required
              />
              {errors.name && <FieldError>{errors.name}</FieldError>}
            </Field>

            <Field data-invalid={!!errors.phone || undefined}>
              <FieldLabel htmlFor="contact-phone">{t.contact.phone}</FieldLabel>
              <Input
                id="contact-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                maxLength={LIMITS.phone}
                placeholder={t.contact.phonePlaceholder}
                value={fields.phone}
                onChange={(e) => set("phone")(e.target.value)}
                aria-invalid={!!errors.phone || undefined}
                required
              />
              {errors.phone && <FieldError>{errors.phone}</FieldError>}
            </Field>

            <Field data-invalid={!!errors.email || undefined}>
              <FieldLabel htmlFor="contact-email">{t.contact.email}</FieldLabel>
              <Input
                id="contact-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                maxLength={LIMITS.email}
                placeholder={t.contact.emailPlaceholder}
                value={fields.email}
                onChange={(e) => set("email")(e.target.value)}
                aria-invalid={!!errors.email || undefined}
                required
              />
              {errors.email && <FieldError>{errors.email}</FieldError>}
            </Field>

            <Field data-invalid={!!errors.message || undefined}>
              <FieldLabel htmlFor="contact-message">{t.contact.message}</FieldLabel>
              <Textarea
                id="contact-message"
                rows={3}
                maxLength={LIMITS.message}
                placeholder={t.contact.messagePlaceholder}
                value={fields.message}
                onChange={(e) => set("message")(e.target.value)}
                aria-invalid={!!errors.message || undefined}
              />
              {errors.message && <FieldError>{errors.message}</FieldError>}
            </Field>

            {/* Honeypot: invisible to people and screen readers, filled by naive bots. */}
            <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
              <label htmlFor="contact-website">Website</label>
              <input
                id="contact-website"
                name="website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
            </div>

            {formError && (
              <Field data-invalid>
                <FieldError>{formError}</FieldError>
              </Field>
            )}

            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={submitting}>
                {t.contact.close}
              </Button>
              <Button type="submit" className="flex-1" disabled={submitting}>
                {submitting && <Loader2 className="animate-spin" data-icon="inline-start" />}
                {submitting ? t.contact.sending : t.contact.send}
              </Button>
            </div>
          </FieldGroup>
        </form>
      )}
    </section>
  )
}
