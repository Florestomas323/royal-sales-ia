import { PENDING_LEAD_SCORE, PENDING_LEAD_TEMPERATURE, PIPELINES } from "@/lib/constants"
import { sameLeadIdentity } from "@/lib/lead-dedup"
import { normalizePhone } from "@/lib/leads"
import type { Attribution, Lead, LeadType, WebFormSubmission, WebsiteLeadPayload } from "@/types"

/**
 * Pure logic for leads that arrive from a workspace's own website. No I/O
 * here: everything is decidable from values, so it runs the same in the API
 * route and in the tests.
 */

export interface ValidationError {
  field: keyof WebsiteLeadPayload | "body"
  reason: "required" | "invalid" | "too_long"
}

const MAX = {
  name: 120, phone: 32, email: 160, city: 80, form: 80, url: 2048, utm: 200, clickId: 200,
  zip: 16, state: 64, gift: 160, schedule: 240, externalId: 200, answerKey: 80, answerValue: 500,
}
const MAX_ANSWERS = 40
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Keeps a value only when it is a well-formed http(s) URL. */
function httpUrl(v: string | null): string | null {
  if (v === null || v === "") return v
  try {
    const u = new URL(v)
    return u.protocol === "https:" || u.protocol === "http:" ? v : ""
  } catch {
    return ""
  }
}

/**
 * A platform identifier (Meta lead, ad, campaign, page, form). Ids travel as
 * strings: Meta's are wider than a JS number can hold exactly, so an id sent
 * as an unquoted JSON number is only accepted when it is still exact — never
 * silently rounded into another ad's id. Returns "" when absent, null when
 * too long, undefined when not a usable id.
 */
function idStr(v: unknown, max: number): string | null | undefined {
  if (v === undefined || v === null || v === "") return ""
  if (typeof v === "number") return Number.isSafeInteger(v) && v >= 0 ? String(v) : undefined
  if (typeof v !== "string") return undefined
  const s = v.trim()
  if (s.length > max) return null
  return s === "" || /^[A-Za-z0-9_.:-]+$/.test(s) ? s : undefined
}

function str(v: unknown, max: number): string | null {
  if (v === undefined || v === null) return ""
  if (typeof v !== "string") return null
  const s = v.trim()
  return s.length > max ? null : s
}

/**
 * Turns an untrusted JSON body into a clean payload, or a list of errors.
 * Unknown fields are dropped; nothing from the body reaches Firestore
 * unvalidated.
 */
export function parseWebsiteLead(body: unknown): { ok: true; payload: WebsiteLeadPayload } | { ok: false; errors: ValidationError[] } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: [{ field: "body", reason: "invalid" }] }
  }
  const b = body as Record<string, unknown>
  const errors: ValidationError[] = []

  // Two shapes are accepted on purpose. The documented one is flat
  // (`type`, `utmSource`…); a landing page may instead send `leadType` and a
  // nested `utm` object. Both mean the same thing, and rejecting the second
  // would only force every site to rewrite working code.
  const utmObj = (b.utm && typeof b.utm === "object" && !Array.isArray(b.utm))
    ? (b.utm as Record<string, unknown>) : {}
  const metaObj = (b.meta && typeof b.meta === "object" && !Array.isArray(b.meta))
    ? (b.meta as Record<string, unknown>) : {}
  const pick = (...vals: unknown[]) => vals.find((v) => v !== undefined && v !== null && v !== "")

  const name = str(b.name, MAX.name)
  if (name === null) errors.push({ field: "name", reason: "too_long" })
  else if (!name) errors.push({ field: "name", reason: "required" })

  const phoneRaw = str(b.phone, MAX.phone)
  const phone = phoneRaw === null ? null : normalizePhone(phoneRaw)
  if (phone === null) errors.push({ field: "phone", reason: "too_long" })
  else if (!phone) errors.push({ field: "phone", reason: "required" })
  else if (phone.replace(/\D/g, "").length < 7) errors.push({ field: "phone", reason: "invalid" })

  const email = str(b.email, MAX.email)
  if (email === null) errors.push({ field: "email", reason: "too_long" })
  else if (email && !EMAIL.test(email)) errors.push({ field: "email", reason: "invalid" })

  // Meta Lead Ads (forwarded by Make or similar). The lead id is what makes
  // a payload a Meta lead; everything else is optional, as Meta reports it.
  const metaIds: Record<string, string | null | undefined> = {
    metaLeadId: idStr(pick(b.metaLeadId, b.leadgenId, b.leadgen_id), MAX.externalId),
    pageId: idStr(pick(b.pageId, b.page_id), MAX.utm),
    formId: idStr(pick(b.formId, b.form_id), MAX.utm),
  }
  for (const [k, v] of Object.entries(metaIds)) {
    if (v === null) errors.push({ field: k as keyof WebsiteLeadPayload, reason: "too_long" })
    else if (v === undefined) errors.push({ field: k as keyof WebsiteLeadPayload, reason: "invalid" })
  }
  const isMeta = Boolean(metaIds.metaLeadId)
  const pageName = str(b.pageName, MAX.utm)
  const formName = str(b.formName, MAX.form)
  const qualifyingQuestion = str(b.qualifyingQuestion, MAX.answerKey)
  const qualifyingAnswer = str(b.qualifyingAnswer, MAX.answerValue)
  for (const [k, v] of Object.entries({ pageName, formName, qualifyingQuestion, qualifyingAnswer })) {
    if (v === null) errors.push({ field: k as keyof WebsiteLeadPayload, reason: "too_long" })
  }

  // A Meta lead form is a sales form unless it says otherwise; a website
  // must still say which pipeline its lead belongs to.
  const type = pick(b.type, b.leadType) ?? (isMeta ? "sales" : undefined)
  if (type !== "sales" && type !== "recruiting") errors.push({ field: "type", reason: "invalid" })

  const city = str(b.city, MAX.city)
  const form = str(b.form, MAX.form)
  const pageUrl = str(b.pageUrl, MAX.url)
  const referrer = str(b.referrer, MAX.url)
  const utm = {
    utmSource: str(pick(b.utmSource, utmObj.source), MAX.utm),
    utmMedium: str(pick(b.utmMedium, utmObj.medium), MAX.utm),
    utmCampaign: str(pick(b.utmCampaign, utmObj.campaign), MAX.utm),
    utmContent: str(pick(b.utmContent, utmObj.content), MAX.utm),
    utmTerm: str(pick(b.utmTerm, utmObj.term), MAX.utm),
  }
  const clickId = str(pick(b.clickId, b.fbclid, b.gclid, b.ttclid), MAX.clickId)

  // Platform identifiers, when the landing page captured them.
  const adIds = {
    adId: idStr(pick(b.adId, b.ad_id, metaObj.adId), MAX.utm),
    adsetId: idStr(pick(b.adsetId, b.adset_id, metaObj.adsetId), MAX.utm),
    campaignId: idStr(pick(b.campaignId, b.campaign_id, metaObj.campaignId), MAX.utm),
  }
  for (const [k, v] of Object.entries(adIds)) {
    if (v === undefined) errors.push({ field: k as keyof WebsiteLeadPayload, reason: "invalid" })
  }
  const ads = {
    adId: adIds.adId ?? "",
    adsetId: adIds.adsetId ?? "",
    campaignId: adIds.campaignId ?? "",
    adName: str(pick(b.adName, metaObj.adName), MAX.utm),
    adsetName: str(pick(b.adsetName, metaObj.adsetName), MAX.utm),
    campaignName: str(pick(b.campaignName, metaObj.campaignName), MAX.utm),
    // Only an http(s) URL is kept; anything else is dropped, never repaired.
    adUrl: httpUrl(str(pick(b.adUrl, metaObj.adUrl), MAX.url)),
    adPreviewUrl: httpUrl(str(pick(b.adPreviewUrl, metaObj.adPreviewUrl), MAX.url)),
  }

  // Extra answers of the specific form.
  const zip = str(b.zip, MAX.zip)
  const state = str(b.state, MAX.state)
  const gift = str(b.gift, MAX.gift)
  const giftId = str(b.giftId, MAX.gift)
  const schedulePreference = str(b.schedulePreference, MAX.schedule)
  const externalId = str(pick(b.externalId, b.firestoreId), MAX.externalId)
  const receivedAt = str(b.receivedAt, MAX.utm)
  const consent = typeof b.consent === "boolean" ? b.consent : undefined

  // Answers arrive as an object of short strings. Anything else is dropped
  // rather than stored: this is untrusted input that nobody validates later.
  let answers: Record<string, string> | undefined
  if (b.answers && typeof b.answers === "object" && !Array.isArray(b.answers)) {
    const entries = Object.entries(b.answers as Record<string, unknown>)
      .filter(([k, v]) => k.length <= MAX.answerKey && (typeof v === "string" || typeof v === "number" || typeof v === "boolean"))
      .slice(0, MAX_ANSWERS)
      .map(([k, v]) => [k, String(v).slice(0, MAX.answerValue)] as const)
    if (entries.length > 0) answers = Object.fromEntries(entries)
  }
  for (const [k, v] of Object.entries({ zip, state, gift, giftId, schedulePreference, externalId, receivedAt, ...ads })) {
    if (v === null) errors.push({ field: k as keyof WebsiteLeadPayload, reason: "too_long" })
  }
  for (const [k, v] of Object.entries({ city, form, pageUrl, referrer, clickId, ...utm })) {
    if (v === null) errors.push({ field: k as keyof WebsiteLeadPayload, reason: "too_long" })
  }

  if (errors.length > 0) return { ok: false, errors }

  const payload: WebsiteLeadPayload = {
    name: name as string,
    phone: phone as string,
    type: type as LeadType,
    ...(email ? { email: email.toLowerCase() } : {}),
    ...(city ? { city } : {}),
    ...(form ? { form } : {}),
    ...(pageUrl ? { pageUrl } : {}),
    ...(referrer ? { referrer } : {}),
    ...(clickId ? { clickId } : {}),
    ...Object.fromEntries(Object.entries(utm).filter(([, v]) => v)),
    ...Object.fromEntries(Object.entries(ads).filter(([, v]) => v)),
    ...(zip ? { zip } : {}),
    ...(state ? { state } : {}),
    ...(gift ? { gift } : {}),
    ...(giftId ? { giftId } : {}),
    ...(schedulePreference ? { schedulePreference } : {}),
    ...(externalId ? { externalId } : {}),
    ...(receivedAt ? { receivedAt } : {}),
    ...(consent === undefined ? {} : { consent }),
    ...(answers ? { answers } : {}),
    ...(isMeta ? { metaLeadId: metaIds.metaLeadId as string } : {}),
    ...(metaIds.pageId ? { pageId: metaIds.pageId } : {}),
    ...(metaIds.formId ? { formId: metaIds.formId } : {}),
    ...(pageName ? { pageName } : {}),
    ...(formName ? { formName } : {}),
    ...(qualifyingQuestion ? { qualifyingQuestion } : {}),
    ...(qualifyingAnswer ? { qualifyingAnswer } : {}),
  }
  return { ok: true, payload }
}

/**
 * The lead document a website submission becomes. Mirrors what the app's own
 * `createLead` writes, so a web lead is indistinguishable in shape from one
 * typed by hand: same score defaults, same initial stage of its pipeline,
 * `source: "website"` as the single truth about its origin.
 *
 * `workspaceId` is NOT taken from the payload: it comes from the integration
 * key resolved server-side, which is the whole point.
 */
export function buildWebsiteLead(
  workspaceId: string,
  payload: WebsiteLeadPayload,
  now: string,
): Omit<Lead, "id"> {
  // A Meta Lead Ads lead is Meta's, not the website's: same model, its own
  // origin. Attribution to a campaign then works exactly like a WhatsApp
  // prospect's — by `externalAdId` (and `externalCampaignId` when present).
  const isMeta = Boolean(payload.metaLeadId)
  const attribution: Attribution = {
    platform: isMeta ? "meta" : "web",
    ...(payload.utmCampaign ? { campaign: payload.utmCampaign } : {}),
    ...(payload.utmSource ? { utmSource: payload.utmSource } : {}),
    ...(payload.utmMedium ? { utmMedium: payload.utmMedium } : {}),
    ...(payload.utmCampaign ? { utmCampaign: payload.utmCampaign } : {}),
    ...(payload.utmContent ? { utmContent: payload.utmContent } : {}),
    ...(payload.utmTerm ? { utmTerm: payload.utmTerm } : {}),
    ...(payload.clickId ? { clickId: payload.clickId } : {}),
    ...(payload.pageUrl ? { landingPage: payload.pageUrl } : {}),
    ...(payload.referrer ? { referrer: payload.referrer } : {}),
    ...(payload.form ? { externalFormId: payload.form } : {}),
    // Platform identifiers go to the fields the model already has for them.
    ...(payload.campaignId ? { externalCampaignId: payload.campaignId } : {}),
    ...(payload.adsetId ? { externalAdSetId: payload.adsetId } : {}),
    ...(payload.adId ? { externalAdId: payload.adId } : {}),
    // Names and links, when the landing captured them. `campaign` keeps its
    // precedence: an explicit campaign name wins over the utm_campaign slug.
    ...(payload.campaignName ? { campaign: payload.campaignName } : {}),
    ...(payload.adsetName ? { adSet: payload.adsetName } : {}),
    ...(payload.adName ? { ad: payload.adName } : {}),
    ...(payload.adUrl ? { adUrl: payload.adUrl } : {}),
    ...(payload.adPreviewUrl ? { adPreviewUrl: payload.adPreviewUrl } : {}),
    ...(payload.metaLeadId ? { metaLeadId: payload.metaLeadId } : {}),
    ...(payload.pageId ? { externalPageId: payload.pageId } : {}),
    ...(payload.pageName ? { externalPageName: payload.pageName } : {}),
    // Meta's form id is the real external form id; it wins over a site slug.
    ...(payload.formId ? { externalFormId: payload.formId } : {}),
  }

  // The qualifying answer is one more answer of the form, under its question.
  const answers: Record<string, string> | undefined =
    payload.qualifyingAnswer
      ? { ...(payload.answers ?? {}), [payload.qualifyingQuestion || "Pregunta calificadora"]: payload.qualifyingAnswer }
      : payload.answers
  // Idempotency key. Meta's lead id is namespaced so it can never equal a
  // website's own submission id.
  const externalId = payload.metaLeadId ? `meta:${payload.metaLeadId}` : payload.externalId
  const formLabel = payload.form || (isMeta ? payload.formName || payload.formId || "Meta Lead Ads" : undefined)

  // Everything the standard lead fields cannot hold, kept together.
  // A Meta lead always gets one, so its lead id is stored for idempotency.
  const webForm: WebFormSubmission | undefined = formLabel
    ? {
        form: formLabel,
        ...(isMeta && payload.city ? { city: payload.city } : {}),
        ...(payload.zip ? { zip: payload.zip } : {}),
        ...(payload.state ? { state: payload.state } : {}),
        ...(answers ? { answers } : {}),
        ...(payload.gift ? { gift: payload.gift } : {}),
        ...(payload.giftId ? { giftId: payload.giftId } : {}),
        ...(payload.schedulePreference ? { schedulePreference: payload.schedulePreference } : {}),
        ...(payload.consent === undefined ? {} : { consent: payload.consent }),
        ...(externalId ? { externalId } : {}),
        ...(payload.receivedAt ? { receivedAt: payload.receivedAt } : {}),
      }
    : undefined
  return {
    workspaceId,
    leadType: payload.type,
    name: payload.name,
    phone: payload.phone,
    email: payload.email ?? "",
    source: isMeta ? "meta" : "web",
    campaignId: "",
    campaignName: payload.campaignName ?? payload.utmCampaign ?? "",
    ...(webForm ? { webForm } : {}),
    // Placeholders: scoring is pending (see LEAD_SCORING_ENABLED).
    score: PENDING_LEAD_SCORE,
    temperature: PENDING_LEAD_TEMPERATURE,
    stage: PIPELINES[payload.type].initial,
    assignedToId: "",
    potentialValue: 0,
    createdAt: now,
    receivedAt: now,
    lastContactAt: null,
    nextFollowUpAt: null,
    nextAction: "Primer contacto",
    attribution,
    clientId: "",
    ...(payload.type === "recruiting"
      ? { recruiting: { ...(payload.city ? { city: payload.city } : {}) } }
      : {}),
  } as Omit<Lead, "id">
}

/**
 * Same person only when workspace + normalised phone + normalised name match.
 * Email is deliberately not an identity key: shared or mistyped addresses
 * must not collapse two different prospects.
 */
export function isSameContact(
  a: Pick<Lead, "workspaceId" | "name" | "phone">,
  b: Pick<Lead, "workspaceId" | "name" | "phone">,
): boolean {
  return sameLeadIdentity(a, b)
}

/** Integration keys look like `rsw_` + 40 hex chars. The prefix helps eyeballing. */
export const KEY_PREFIX = "rsw_"

export function keyLooksValid(key: string): boolean {
  return /^rsw_[a-f0-9]{40}$/.test(key)
}

export function displayPrefix(key: string): string {
  return key.slice(0, KEY_PREFIX.length + 6)
}

/** Domains are stored bare and lower-case: no scheme, no path, no port. */
export function normalizeDomain(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "")
  if (!s || s.length > 253) return null
  if (!/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/.test(s)) return null
  return s
}
