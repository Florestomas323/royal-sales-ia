/**
 * «Quiero información» — public contact form of the login page.
 *
 * Pure logic only (validation, anti-spam, dedupe decision, email body): no
 * I/O and no Node APIs, so the route, the browser form and the tests run the
 * exact same validation. Hashing lives in `inquiry-server.ts`.
 *
 * These requests are about buying Royal Sales IA itself. They are NOT
 * prospects of any workspace, so they never go to `leads` (that would mix
 * platform buyers into a distributor's cookware pipeline and its metrics).
 * They live in their own server-only collection, `contactInquiries`.
 */

/** Public address shown on the page. */
export const CONTACT_EMAIL = "info@royalsalesia.com"

export const CONTACT_INQUIRIES_COLLECTION = "contactInquiries"

/** A real person needs more than this to fill four fields. Bots post at once. */
export const MIN_FILL_MS = 3_000
/** A form open for longer than this is a stale page or a replayed payload. */
export const MAX_FILL_MS = 24 * 60 * 60 * 1000
/** Same person re-sending within this window: saved, but no second email. */
export const REPEAT_WINDOW_MS = 10 * 60 * 1000
/** Links in the message beyond this count read as spam. */
export const MAX_LINKS = 2

export const LIMITS = { name: 120, phone: 32, email: 160, message: 1000 } as const

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const URL_RE = /(https?:\/\/|www\.)/gi

export interface InquiryPayload {
  name: string
  /** As typed, trimmed. Digits-only copy lives in `phoneDigits`. */
  phone: string
  phoneDigits: string
  email: string
  message: string
}

export type InquiryField = "name" | "phone" | "email" | "message" | "body"
export interface InquiryError {
  field: InquiryField
  reason: "required" | "invalid" | "too_long"
}

export type SpamReason = "honeypot" | "too_fast" | "stale_form" | "no_timestamp" | "too_many_links"

export type ParseResult =
  | { ok: true; payload: InquiryPayload }
  | { ok: false; spam: SpamReason }
  | { ok: false; errors: InquiryError[] }

function text(v: unknown): string | null {
  if (v === undefined || v === null) return ""
  if (typeof v !== "string") return null
  return v.trim()
}

/**
 * Field rules only (no anti-spam). Shared by the server and the browser form,
 * so both show the same errors.
 */
export function validateInquiryFields(
  b: Record<string, unknown>,
): { ok: true; payload: InquiryPayload } | { ok: false; errors: InquiryError[] } {
  const errors: InquiryError[] = []

  const name = text(b.name)
  if (name === null) errors.push({ field: "name", reason: "invalid" })
  else if (name.length < 2) errors.push({ field: "name", reason: "required" })
  else if (name.length > LIMITS.name) errors.push({ field: "name", reason: "too_long" })

  const phone = text(b.phone)
  const phoneDigits = (phone ?? "").replace(/\D/g, "")
  if (phone === null) errors.push({ field: "phone", reason: "invalid" })
  else if (!phone) errors.push({ field: "phone", reason: "required" })
  else if (phone.length > LIMITS.phone) errors.push({ field: "phone", reason: "too_long" })
  else if (!/^[+\d\s().-]+$/.test(phone) || phoneDigits.length < 7 || phoneDigits.length > 15) {
    errors.push({ field: "phone", reason: "invalid" })
  }

  const email = text(b.email)
  if (email === null) errors.push({ field: "email", reason: "invalid" })
  else if (!email) errors.push({ field: "email", reason: "required" })
  else if (email.length > LIMITS.email) errors.push({ field: "email", reason: "too_long" })
  else if (!EMAIL_RE.test(email)) errors.push({ field: "email", reason: "invalid" })

  // Optional: someone may just want a call back.
  const message = text(b.message)
  if (message === null) errors.push({ field: "message", reason: "invalid" })
  else if (message.length > LIMITS.message) errors.push({ field: "message", reason: "too_long" })

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    payload: {
      name: name as string,
      phone: phone as string,
      phoneDigits,
      email: (email as string).toLowerCase(),
      message: message as string,
    },
  }
}

/**
 * Untrusted JSON → clean payload, a spam verdict, or field errors.
 *
 * Spam is checked FIRST and reported separately: the route answers a bot
 * with a normal success so it learns nothing, and stores nothing.
 *   - `website` is a honeypot: hidden from people, filled by naive bots.
 *   - `startedAt` is when the form opened (client clock, epoch ms). Only the
 *     elapsed time matters, so a wrong client clock just moves both ends.
 */
export function parseInquiry(body: unknown, now = Date.now()): ParseResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: [{ field: "body", reason: "invalid" }] }
  }
  const b = body as Record<string, unknown>

  if (typeof b.website === "string" && b.website.trim() !== "") return { ok: false, spam: "honeypot" }
  if (typeof b.startedAt !== "number" || !Number.isFinite(b.startedAt)) return { ok: false, spam: "no_timestamp" }
  const elapsed = now - b.startedAt
  if (elapsed < MIN_FILL_MS) return { ok: false, spam: "too_fast" }
  if (elapsed > MAX_FILL_MS) return { ok: false, spam: "stale_form" }

  const checked = validateInquiryFields(b)
  if (!checked.ok) return { ok: false, errors: checked.errors }
  const links = checked.payload.message.match(URL_RE)?.length ?? 0
  if (links > MAX_LINKS) return { ok: false, spam: "too_many_links" }

  return { ok: true, payload: checked.payload }
}

export interface ExistingInquiry {
  lastNotifiedAt?: string | null
  submissions?: number
}

/** Should this submission send Tomás an email? Pure. */
export function shouldNotify(existing: ExistingInquiry | null, now: number): boolean {
  if (!existing) return true
  const last = existing.lastNotifiedAt ? Date.parse(existing.lastNotifiedAt) : NaN
  if (!Number.isFinite(last)) return true
  return now - last >= REPEAT_WINDOW_MS
}

/** Comma-separated env value → clean list of addresses. */
export function notifyRecipients(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => EMAIL_RE.test(s))
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/** WhatsApp link from the digits typed. 10 digits are treated as US/CA. */
export function whatsappLink(phoneDigits: string): string {
  const intl = phoneDigits.length === 10 ? `1${phoneDigits}` : phoneDigits
  return `https://wa.me/${intl}`
}

export function inquiryEmail(
  p: InquiryPayload,
  opts: { repeat: boolean; submissions: number; receivedAt: string },
): { subject: string; text: string; html: string } {
  const subject = `${opts.repeat ? "Repite solicitud" : "Nueva solicitud de información"} — ${p.name.slice(0, 60)}`
  const wa = whatsappLink(p.phoneDigits)
  const message = p.message || "(sin mensaje)"
  const lines = [
    "Alguien pidió información de Royal Sales IA desde la página de inicio.",
    "",
    `Nombre: ${p.name}`,
    `Teléfono / WhatsApp: ${p.phone}`,
    `WhatsApp directo: ${wa}`,
    `Correo: ${p.email}`,
    `Mensaje: ${message}`,
    "",
    `Recibido: ${opts.receivedAt}`,
    ...(opts.repeat ? [`Envíos de esta persona: ${opts.submissions}`] : []),
    "",
    "Responde a este correo para contestarle directamente.",
  ]
  const row = (label: string, value: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#666;vertical-align:top">${label}</td><td style="padding:4px 0">${value}</td></tr>`
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;color:#111">
<p>Alguien pidió información de <strong>Royal Sales IA</strong> desde la página de inicio.</p>
<table style="border-collapse:collapse">
${row("Nombre", escapeHtml(p.name))}
${row("Teléfono / WhatsApp", `${escapeHtml(p.phone)} · <a href="${wa}">Abrir WhatsApp</a>`)}
${row("Correo", `<a href="mailto:${escapeHtml(p.email)}">${escapeHtml(p.email)}</a>`)}
${row("Mensaje", escapeHtml(message).replace(/\n/g, "<br>"))}
${row("Recibido", escapeHtml(opts.receivedAt))}
${opts.repeat ? row("Envíos", String(opts.submissions)) : ""}
</table>
<p style="color:#666">Responde a este correo para contestarle directamente.</p>
</div>`
  return { subject, text: lines.join("\n"), html }
}
