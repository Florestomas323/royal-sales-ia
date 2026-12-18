import type { DocumentReference, Firestore } from "firebase-admin/firestore"
import { COLLECTIONS } from "./processor"
import type { LeadType, MetaCampaignLink } from "@/types"

/**
 * SERVER-ONLY access to `metaCampaignLinks` — the collection that decides
 * WHICH WORKSPACE OWNS a Meta lead.
 *
 * Document id === Meta campaign id, so a campaign can belong to exactly one
 * workspace by construction. Ownership is never derived from page_id,
 * form_id, ad_id or campaign names (see META.md).
 *
 * The collection stays closed to browsers by Security Rules; everything here
 * runs with Firebase Admin behind an authenticated Route Handler.
 */

export interface CampaignLinkInput {
  metaCampaignId: string
  workspaceId: string
  objective: LeadType
  active: boolean
  metaCampaignName?: string | null
  /** Meta's effective_status, so the local mirror shows the real state. */
  metaCampaignStatus?: string | null
  adAccountId?: string | null
  assignedByUserId: string | null
}

function linksCol(db: Firestore) {
  return db.collection(COLLECTIONS.links)
}

export async function getCampaignLink(db: Firestore, metaCampaignId: string): Promise<MetaCampaignLink | null> {
  const snap = await linksCol(db).doc(metaCampaignId).get()
  if (!snap.exists) return null
  return { ...(snap.data() as MetaCampaignLink), metaCampaignId: snap.id }
}

/**
 * Links visible to the caller.
 *  - super_admin (`workspaceId === null`) → all links
 *  - anyone else → only their workspace's links
 */
export async function listCampaignLinks(db: Firestore, workspaceId: string | null): Promise<MetaCampaignLink[]> {
  const query = workspaceId ? linksCol(db).where("workspaceId", "==", workspaceId) : linksCol(db)
  const snap = await query.get()
  return snap.docs.map((d) => ({ ...(d.data() as MetaCampaignLink), metaCampaignId: d.id }))
}

/**
 * Creates or updates the link for a campaign. Reassigning a campaign to a
 * different workspace overwrites the same document, so a campaign can never
 * end up owned by two workspaces at once.
 *
 * Leads already stored keep the workspace they were created with: this only
 * affects leads received from now on.
 */
/**
 * The LOCAL `campaigns` document that mirrors one Meta campaign inside one
 * workspace. Find-or-create, keyed by (workspaceId, externalId): assigning
 * the same campaign twice — or syncing again — returns the same document,
 * never a second one. Manual campaigns (no externalId) are never touched.
 *
 * Only identity is written here: name, platform, objective, status and the
 * Meta id. Spend and performance are NOT copied — they keep coming live from
 * Meta through the insights route, so nothing is invented or goes stale.
 */
/**
 * Meta's campaign status → the local one.
 *
 *   ACTIVE                                  → "active"
 *   PENDING_REVIEW / PREAPPROVED /
 *   IN_PROCESS / WITH_ISSUES /
 *   PENDING_BILLING_INFO / SCHEDULED        → "active"  (transitional: Meta
 *                                              still intends to deliver it)
 *   PAUSED / CAMPAIGN_PAUSED                → "paused"
 *   ARCHIVED / DELETED / anything unknown   → "ended"
 *   null / undefined / ""                   → null      (Meta said nothing)
 *
 * Transitional states are delivery hiccups of a campaign that is still ON in
 * Meta (in review, being edited, a billing issue, scheduled to start); hiding
 * it from Campañas while it is in review made it look gone. Only a campaign
 * that Meta archived or deleted — or a state we do not know — ends. `null`
 * means "no information", which leaves a stored status untouched.
 */
export const TRANSITIONAL_ACTIVE: ReadonlySet<string> = new Set([
  "PENDING_REVIEW",
  "PREAPPROVED",
  "IN_PROCESS",
  "WITH_ISSUES",
  "PENDING_BILLING_INFO",
  "SCHEDULED",
])

export function localStatusFor(metaStatus: string | null | undefined): "active" | "paused" | "ended" | null {
  const s = (metaStatus ?? "").trim().toUpperCase()
  if (s === "") return null
  if (s === "ACTIVE" || TRANSITIONAL_ACTIVE.has(s)) return "active"
  if (s === "PAUSED" || s === "CAMPAIGN_PAUSED") return "paused"
  return "ended"
}

export async function ensureLocalCampaign(
  db: Firestore,
  input: {
    workspaceId: string
    metaCampaignId: string
    name: string | null
    objective: LeadType
    /** Meta's effective_status; when unknown the stored status is kept. */
    metaStatus?: string | null
  },
): Promise<string> {
  const campaigns = db.collection("campaigns")
  const found = await campaigns
    .where("workspaceId", "==", input.workspaceId)
    .where("externalId", "==", input.metaCampaignId)
    .limit(1)
    .get()
  if (!found.empty) {
    const doc = found.docs[0]
    const current = doc.data() as { name?: string; objective?: LeadType; status?: string }
    // Keep the name in step with Meta if the operator renamed it there, the
    // objective in step with the assignment, and the STATUS in step with
    // Meta (active / paused). Nothing else is rewritten.
    const patch: Record<string, unknown> = {}
    if (input.name && current.name !== input.name) patch.name = input.name
    if (input.metaStatus != null) {
      const status = localStatusFor(input.metaStatus)
      // An unrecognised Meta state changes nothing: better a stale but
      // truthful status than a wrong one.
      if (status !== null && current.status !== status) patch.status = status
    }
    if (current.objective !== input.objective) { patch.objective = input.objective; patch.campaignType = input.objective }
    if (Object.keys(patch).length > 0) await doc.ref.set({ ...patch, updatedAt: new Date().toISOString() }, { merge: true })
    return doc.id
  }
  const ref = campaigns.doc()
  const now = new Date().toISOString()
  await ref.set({
    workspaceId: input.workspaceId,
    objective: input.objective,
    campaignType: input.objective,
    name: input.name ?? input.metaCampaignId,
    platform: "meta",
    // A brand new mirror whose state Meta has not confirmed is NOT assumed to
    // be running: it starts as `ended`, so it neither shows in the normal list
    // nor inflates "Campañas activas". The reconcile promotes it to active or
    // paused as soon as Meta reports one of those.
    status: localStatusFor(input.metaStatus) ?? "ended",
    spend: 0, leads: 0, cpl: 0, appointments: 0, sales: 0, revenue: 0, roas: 0,
    clientId: "",
    externalId: input.metaCampaignId,
    createdAt: now,
    updatedAt: now,
  })
  return ref.id
}

export async function upsertCampaignLink(db: Firestore, input: CampaignLinkInput): Promise<MetaCampaignLink> {
  const ref = linksCol(db).doc(input.metaCampaignId)
  const now = new Date().toISOString()
  const existing = await ref.get()
  const previous = existing.exists ? (existing.data() as Partial<MetaCampaignLink>) : null

  // The local mirror lives in the workspace the campaign is assigned to. A
  // reassignment therefore resolves (or creates) the mirror in the NEW
  // workspace; the old workspace's document is left as it was, since it may
  // carry history nobody asked to erase.
  const campaignId = await ensureLocalCampaign(db, {
    workspaceId: input.workspaceId,
    metaCampaignId: input.metaCampaignId,
    name: input.metaCampaignName ?? previous?.metaCampaignName ?? null,
    objective: input.objective,
    metaStatus: input.metaCampaignStatus ?? previous?.metaCampaignStatus ?? null,
  })

  const link: MetaCampaignLink = {
    metaCampaignId: input.metaCampaignId,
    workspaceId: input.workspaceId,
    objective: input.objective,
    active: input.active,
    campaignId,
    pageId: previous?.pageId ?? null,
    formIds: previous?.formIds ?? [],
    metaCampaignName: input.metaCampaignName ?? previous?.metaCampaignName ?? null,
    metaCampaignStatus: input.metaCampaignStatus ?? previous?.metaCampaignStatus ?? null,
    adAccountId: input.adAccountId ?? previous?.adAccountId ?? null,
    assignedByUserId: input.assignedByUserId,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  }
  const { metaCampaignId, ...data } = link
  await ref.set(data, { merge: false })
  return link
}

/** Removes a link. Leads already created keep their workspace. */
export async function deleteCampaignLink(db: Firestore, metaCampaignId: string): Promise<void> {
  await linksCol(db).doc(metaCampaignId).delete()
}

/**
 * Takes a Meta campaign OUT of one workspace: deletes its ownership link —
 * only if that link belongs to `workspaceId` — and the workspace's local
 * `campaigns` mirror, found by its local id and/or by (workspaceId,
 * externalId). The mirror is deleted even when no link exists any more, so
 * an orphan (a mirror whose link is gone, or that Meta no longer lists) can
 * be cleaned up from Campañas.
 *
 * Nothing is touched in Meta, and leads already created keep their
 * workspace and attribution.
 */
export async function removeCampaignFromWorkspace(
  db: Firestore,
  input: { metaCampaignId: string; workspaceId: string; localCampaignId?: string | null },
): Promise<{ linkRemoved: boolean; mirrorsRemoved: number }> {
  const { metaCampaignId, workspaceId } = input
  const campaigns = db.collection("campaigns")
  const toDelete = new Map<string, DocumentReference>()

  if (input.localCampaignId) {
    const ref = campaigns.doc(input.localCampaignId)
    const snap = await ref.get()
    const data = snap.exists ? (snap.data() as { workspaceId?: string; externalId?: string }) : null
    // Only a mirror of THIS workspace and THIS Meta campaign.
    if (data && data.workspaceId === workspaceId && data.externalId === metaCampaignId) toDelete.set(ref.id, ref)
  }
  const byExternal = await campaigns
    .where("workspaceId", "==", workspaceId)
    .where("externalId", "==", metaCampaignId)
    .get()
  for (const d of byExternal.docs) toDelete.set(d.id, d.ref)

  const linkRef = linksCol(db).doc(metaCampaignId)
  const link = await linkRef.get()
  const linkRemoved = link.exists && (link.data() as { workspaceId?: string }).workspaceId === workspaceId

  const batch = db.batch()
  if (linkRemoved) batch.delete(linkRef)
  for (const ref of toDelete.values()) batch.delete(ref)
  if (linkRemoved || toDelete.size > 0) await batch.commit()
  return { linkRemoved, mirrorsRemoved: toDelete.size }
}
