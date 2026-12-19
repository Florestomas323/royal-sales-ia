import type { CampaignMetrics } from "@/lib/media-buyer/analyzer"
import type { Campaign, Lead } from "@/types"
import { isActiveLead } from "@/lib/leads"
import type { Period } from "@/lib/metrics"

/**
 * What the Campañas screen shows for one campaign.
 *
 * Two sources, never mixed up: Meta owns the money it charged (`spend`), the
 * CRM owns what happened afterwards (leads attributed, sales closed,
 * revenue). Derived figures are `null` — not zero — whenever the inputs do
 * not support them, because "$0 CPL" reads as a measurement while "sin datos"
 * is the truth when nobody has converted yet.
 */
export interface MergedCampaign {
  id: string
  name: string
  platform: Campaign["platform"]
  status: Campaign["status"]
  /** Kept so the table can label Ventas / Reclutamiento as it already did. */
  objective: Campaign["objective"]
  campaignType?: Campaign["campaignType"]
  /** Real Meta spend for the selected period. `null` when Meta reported none. */
  spend: number | null
  /** CRM leads attributed to this campaign inside the period. */
  leads: number
  /** Ids of those CRM leads (Meta-linked rows only), for a de-duplicated total. */
  leadIds: string[]
  /** Leads Meta itself reports for the campaign (lead forms). `null` = none reported. */
  metaLeads: number | null
  /** spend / CRM leads — only when both exist. */
  cpl: number | null
  /** Confirmed closed revenue attributed to this campaign. */
  revenue: number | null
  /** revenue / spend — only when there is spend AND attributed revenue. */
  roas: number | null
  /** True when this campaign has a live Meta link backing its numbers. */
  fromMeta: boolean
  /** Meta campaign id of the local mirror (`Campaign.externalId`), if any. */
  externalId: string | null
}

export interface MergedTotals {
  spend: number | null
  leads: number
  revenue: number | null
  roas: number | null
  active: number
}

/**
 * Joins the local `campaigns` documents with the per-campaign metrics Media
 * Buyer already computes from Meta Insights + CRM. The join key is
 * `Campaign.externalId === CampaignMetrics.metaCampaignId`, the same key the
 * link bridge writes, and the workspace isolation is inherited from both
 * inputs: `useCampaigns()` only returns the active workspace's documents, and
 * the insights route only returns links of workspaces the caller may see.
 *
 * A manual campaign (no `externalId`, or no Meta row this period) keeps its
 * stored values, so nothing that already worked starts showing "sin datos".
 */
export function mergeCampaigns(
  campaigns: Campaign[],
  metrics: CampaignMetrics[],
): MergedCampaign[] {
  const byMetaId = new Map(metrics.map((m) => [m.metaCampaignId, m]))
  return campaigns.map((c) => {
    const m = c.externalId ? byMetaId.get(c.externalId) : undefined
    if (!m) {
      // No Meta counterpart: show exactly what the document holds.
      return {
        id: c.id,
        name: c.name,
        platform: c.platform,
        status: c.status,
        objective: c.objective,
        campaignType: c.campaignType,
        spend: c.spend || null,
        leads: c.leads,
        leadIds: [],
        metaLeads: null,
        cpl: c.spend > 0 && c.leads > 0 ? c.spend / c.leads : null,
        revenue: c.revenue || null,
        roas: c.spend > 0 && c.revenue > 0 ? c.revenue / c.spend : null,
        fromMeta: false,
        externalId: c.externalId ?? null,
      }
    }
    return {
      id: c.id,
      name: m.name || c.name,
      platform: c.platform,
      status: c.status,
      objective: c.objective,
      campaignType: c.campaignType,
      spend: m.spend,
      leads: m.crmLeads,
      leadIds: m.crmLeadIds,
      metaLeads: m.metaLeads,
      // The analyzer already refuses to divide without both sides; reusing its
      // value keeps Campañas and Media Buyer from ever disagreeing.
      cpl: m.cplCrm,
      revenue: m.revenue,
      roas: m.roas,
      fromMeta: true,
      externalId: c.externalId ?? null,
    }
  })
}

/**
 * «Prospectos generados»: every prospect the campaigns produced, each ONCE.
 *
 *  - CRM prospects attributed to a Meta campaign (by campaign id, by the ad
 *    they came from, or by hand) are counted by id, so one person two
 *    campaigns could claim is one prospect.
 *  - Meta lead-form leads that never reached the CRM are added per campaign
 *    as `max(0, metaLeads − crmLeads)`: a form lead that did reach the CRM is
 *    already one of that campaign's CRM prospects and is not counted twice.
 *  - A manual campaign (no Meta row) contributes its stored count.
 * Prospects with no campaign of origin are not here: they stay unattributed.
 */
export function generatedLeads(rows: MergedCampaign[]): number {
  const ids = new Set<string>()
  let extra = 0
  for (const r of rows) {
    if (!r.fromMeta) {
      extra += r.leads
      continue
    }
    for (const id of r.leadIds) ids.add(id)
    if (r.metaLeads !== null && r.metaLeads > r.leads) extra += r.metaLeads - r.leads
  }
  return ids.size + extra
}

/** Totals derived from the SAME rows the table shows — never recomputed elsewhere. */
export function mergedTotals(rows: MergedCampaign[]): MergedTotals {
  const spends = rows.map((r) => r.spend).filter((v): v is number => v !== null)
  const revenues = rows.map((r) => r.revenue).filter((v): v is number => v !== null)
  const spend = spends.length > 0 ? spends.reduce((a, b) => a + b, 0) : null
  const revenue = revenues.length > 0 ? revenues.reduce((a, b) => a + b, 0) : null
  return {
    spend,
    leads: generatedLeads(rows),
    revenue,
    // A blended ROAS needs both sides; without attributed revenue it is not
    // "0.0x", it is unknown.
    roas: spend !== null && spend > 0 && revenue !== null ? revenue / spend : null,
    active: rows.filter((r) => r.status === "active").length,
  }
}

/**
 * CRM prospects per Meta ad id, inside the period (`createdAt`, the same rule
 * as the campaign counts). Only the ad id the prospect itself carries is
 * used; a prospect re-attributed by hand no longer counts for its old ad.
 * Scoped to ONE workspace, the one that owns the campaign.
 */
export function prospectsByAd(leads: Lead[], period: Period, workspaceId: string): Map<string, number> {
  const from = period.from ? period.from.getTime() : null
  const counts = new Map<string, number>()
  for (const l of leads) {
    // Only the campaign's OWN workspace: a super admin viewing every
    // workspace, or a bot number shared by two workspaces, must never let one
    // distributor's prospect count on another's ad.
    if (l.workspaceId !== workspaceId) continue
    const adId = l.attribution?.externalAdId
    if (!adId || !isActiveLead(l) || l.attributionSource === "manual") continue
    if (from !== null) {
      const time = Date.parse(l.createdAt ?? "")
      if (!Number.isFinite(time) || time < from) continue
    }
    counts.set(adId, (counts.get(adId) ?? 0) + 1)
  }
  return counts
}
