import type { InsightsCampaign, InsightsResponse } from "@/app/api/meta/insights/route"
import { analyzeCampaignPerformance, type Analysis } from "@/lib/media-buyer/analyzer"
import type { Period } from "@/lib/metrics"
import type { Lead } from "@/types"

/**
 * THE attribution of CRM prospects to Meta campaigns, shared by Campañas and
 * Media Buyer IA. Both screens call `attributeCampaigns` with the same
 * insights response and the same leads, so for one workspace they show the
 * same prospects per campaign, the same per-ad split and the same CPL.
 *
 * Inputs are already isolated: the insights route only returns links of
 * workspaces the caller may see, `useLeads` only the caller's leads, and
 * `leadsForCampaign` still requires `lead.workspaceId === campaign.workspaceId`,
 * so a bot number shared by two workspaces never moves a prospect across.
 */

/**
 * Every linked campaign, the ones Meta reported nothing for in the period
 * included. Those keep their ads and local id but carry no Meta numbers
 * (null, never 0): a prospect who wrote from one of their ads is that
 * campaign's prospect, not "sin campaña", even on a day with no spend.
 */
export function attributionRows(
  data: Pick<InsightsResponse, "campaigns" | "linkedWithoutData" | "range">,
): InsightsCampaign[] {
  const reported = new Set(data.campaigns.map((c) => c.metaCampaignId))
  const silent: InsightsCampaign[] = data.linkedWithoutData
    .filter((l) => !reported.has(l.metaCampaignId))
    .map((l) => ({
      metaCampaignId: l.metaCampaignId,
      campaignName: l.name,
      dateStart: data.range.since,
      dateStop: data.range.until,
      spend: null,
      impressions: null,
      reach: null,
      frequency: null,
      clicks: null,
      linkClicks: null,
      ctr: null,
      cpc: null,
      cpm: null,
      metaLeads: null,
      metaLeadsSource: null,
      metaLeadActionTypes: [],
      workspaceId: l.workspaceId,
      objective: l.objective,
      localCampaignId: l.localCampaignId ?? null,
      previous: null,
      adIds: l.adIds ?? [],
      ads: l.ads ?? [],
    }))
  return [...data.campaigns, ...silent]
}

/** Per-campaign and total attribution, identical for every screen. */
export function attributeCampaigns(
  data: Pick<InsightsResponse, "campaigns" | "linkedWithoutData" | "range">,
  leads: Lead[],
  period: Period,
): Analysis {
  return analyzeCampaignPerformance(attributionRows(data), leads, {
    period,
    linkedWithoutData: data.linkedWithoutData.length,
  })
}

/** Prospects per ad id of one campaign, as a Map for the ads list. */
export function prospectsByAdOf(analysis: Analysis, metaCampaignId: string | null): Map<string, number> {
  const m = metaCampaignId ? analysis.campaigns.find((c) => c.metaCampaignId === metaCampaignId) : undefined
  return new Map(Object.entries(m?.crmLeadsByAd ?? {}))
}
