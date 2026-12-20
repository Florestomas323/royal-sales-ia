// Campañas y Media Buyer IA: la MISMA atribución de prospectos CRM a campañas
// de Meta, con los mismos datos ficticios en dos workspaces (Impact y APC,
// que comparten el número del bot).
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import Module from "node:module"
import { createRequire } from "node:module"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const candidate of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, candidate, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const require = createRequire(import.meta.url)
const { attributeCampaigns, attributionRows, prospectsByAdOf } = require(join(build, "lib/campaigns/attribution.js"))
const { analyzeCampaignPerformance } = require(join(build, "lib/media-buyer/analyzer.js"))
const { mergeCampaigns } = require(join(build, "lib/campaigns/merged.js"))
const { resolvePeriod } = require(join(build, "lib/metrics.js"))
const read = (p) => readFileSync(join(root, p), "utf8")

const PERIOD = resolvePeriod("30d")
const now = new Date().toISOString()

/* ------------------------------ datos ficticios ------------------------- */

const IMPACT = "ws-impact"
const APC = "ws-apc"
// Anuncios: la ruleta y DFW-A son de Impact; GA-1 es de APC.
const RUL = "ad-ruleta", DFW_A = "ad-dfw-a", GA1 = "ad-ga-1"

const metaRow = (o) => ({
  dateStart: "2026-11-20", dateStop: "2026-12-20", reach: 800, frequency: 1.2, linkClicks: 30,
  cpc: 0.25, cpm: 7.5, metaLeads: null, metaLeadsSource: null, metaLeadActionTypes: [], previous: null,
  objective: "sales", ...o,
})
// Impact: campaña con inversión en el periodo.
const DFW = metaRow({
  metaCampaignId: "meta-dfw", campaignName: "DFW | Leads WhatsApp", workspaceId: IMPACT, localCampaignId: "local-dfw",
  spend: 7.5, impressions: 1000, clicks: 40, ctr: 4,
  adIds: [RUL, DFW_A], ads: [{ id: RUL, name: "Ruleta" }, { id: DFW_A, name: "DFW-A" }],
})
// APC: campaña activa y asignada, pero Meta no reportó gasto en el periodo
// (el caso de Georgia): llega en linkedWithoutData, no en campaigns.
const GEORGIA = {
  metaCampaignId: "meta-georgia", name: "Georgia | Leads WhatsApp", workspaceId: APC, objective: "sales",
  localCampaignId: "local-georgia", adIds: [GA1], ads: [{ id: GA1, name: "GA | Regalo | Creativo 1" }],
}

const lead = (id, workspaceId, adId, extra = {}) => ({
  id, workspaceId, leadType: "sales", name: id, phone: id, email: "", source: "web",
  campaignId: "", campaignName: "Anuncio", score: 50, temperature: "warm", stage: "new_lead",
  assignedToId: "u1", potentialValue: 0, createdAt: now, lastContactAt: null, nextFollowUpAt: null,
  nextAction: "", clientId: "",
  attribution: { platform: "web", utmMedium: "whatsapp", ...(adId ? { externalAdId: adId } : {}) },
  ...extra,
})
const LEADS = [
  lead("anabel", IMPACT, RUL), lead("eddy", IMPACT, RUL), lead("hilda", IMPACT, DFW_A),
  lead("impact-sin-anuncio", IMPACT, null),
  // Número del bot compartido: un prospecto de APC que llegó por un anuncio
  // de APC, y otro de APC con el id de un anuncio de Impact (no debe cruzar).
  lead("apc-georgia", APC, GA1), lead("apc-con-anuncio-de-impact", APC, RUL),
  lead("apc-sin-anuncio", APC, null),
  // Y uno de Impact con el anuncio de APC: tampoco cruza.
  lead("impact-con-anuncio-de-apc", IMPACT, GA1),
]
const RANGE = { since: "2026-11-20", until: "2026-12-20" }
const ALL_DATA = { ok: true, range: RANGE, campaigns: [DFW], linkedWithoutData: [GEORGIA] }

/** Lo que recibe cada workspace: la ruta solo devuelve sus links; useLeads solo sus prospectos. */
function scope(ws) {
  return {
    data: {
      ...ALL_DATA,
      campaigns: ALL_DATA.campaigns.filter((c) => c.workspaceId === ws),
      linkedWithoutData: ALL_DATA.linkedWithoutData.filter((c) => c.workspaceId === ws),
    },
    leads: LEADS.filter((l) => l.workspaceId === ws),
  }
}
const localDoc = (id, ws, ext, name) => ({ id, workspaceId: ws, name, platform: "meta", status: "active",
  objective: "sales", spend: 0, leads: 99, revenue: 0, clientId: "", externalId: ext })
const DOCS = { [IMPACT]: [localDoc("local-dfw", IMPACT, "meta-dfw", "DFW")], [APC]: [localDoc("local-georgia", APC, "meta-georgia", "Georgia")] }

/** Campañas: lo que hace CampaignsLive. */
function campanas(ws) {
  const { data, leads } = scope(ws)
  const analysis = attributeCampaigns(data, leads, PERIOD)
  const rows = mergeCampaigns(DOCS[ws], analysis.campaigns)
  return { rows, byAd: new Map(DOCS[ws].map((d) => [d.externalId, prospectsByAdOf(analysis, d.externalId)])) }
}
/** Media Buyer IA: lo que hace MediaBuyerView. */
function mediaBuyer(ws) {
  const { data, leads } = scope(ws)
  return attributeCampaigns(data, leads, PERIOD)
}

/* ---------------------------------- tests ------------------------------- */

for (const ws of [IMPACT, APC]) {
  test(`${ws}: Campañas y Media Buyer dan los mismos prospectos, CPL y desglose por anuncio`, () => {
    const c = campanas(ws)
    const mb = mediaBuyer(ws)
    assert.equal(c.rows.length, mb.campaigns.length)
    for (const row of c.rows) {
      const m = mb.campaigns.find((x) => x.metaCampaignId === row.externalId)
      assert.ok(m, "la campaña está en Media Buyer")
      assert.equal(row.fromMeta, true)
      assert.equal(row.leads, m.crmLeads, "prospectos CRM por campaña")
      assert.deepEqual([...row.leadIds].sort(), [...m.crmLeadIds].sort())
      assert.equal(row.cpl, m.cplCrm, "CPL CRM por campaña")
      assert.deepEqual(Object.fromEntries(c.byAd.get(row.externalId)), m.crmLeadsByAd, "desglose por anuncio")
    }
    // El total de atribuidos de Media Buyer es la unión de las filas de Campañas.
    const unique = new Set(c.rows.flatMap((r) => r.leadIds))
    assert.equal(mb.totals.crmLeads, unique.size)
    assert.equal(mb.totals.crmLeads + mb.totals.unattributedLeads, mb.totals.allCrmLeads)
  })
}

test("Impact: la ruleta y DFW-A cuentan para DFW; sin anuncio y el anuncio de APC quedan «Sin campaña»", () => {
  const mb = mediaBuyer(IMPACT)
  const dfw = mb.campaigns.find((c) => c.metaCampaignId === "meta-dfw")
  assert.deepEqual([...dfw.crmLeadIds].sort(), ["anabel", "eddy", "hilda"])
  assert.deepEqual(dfw.crmLeadsByAd, { [RUL]: 2, [DFW_A]: 1 })
  assert.equal(dfw.cplCrm, 2.5)
  assert.equal(mb.totals.allCrmLeads, 5)
  assert.equal(mb.totals.crmLeads, 3)
  assert.equal(mb.totals.unattributedLeads, 2, "impact-sin-anuncio + impact-con-anuncio-de-apc")
  assert.equal(mb.totals.cplCrm, 2.5)
})

test("APC: el prospecto con anuncio de Georgia pasa de «Sin campaña» a atribuido aunque no haya gasto", () => {
  const { data, leads } = scope(APC)
  // Antes: Media Buyer solo analizaba data.campaigns (vacío para APC).
  const before = analyzeCampaignPerformance(data.campaigns, leads, { period: PERIOD, linkedWithoutData: 1 })
  assert.equal(before.totals.crmLeads, 0)
  assert.equal(before.totals.unattributedLeads, 3)

  const mb = mediaBuyer(APC)
  const ga = mb.campaigns.find((c) => c.metaCampaignId === "meta-georgia")
  assert.deepEqual(ga.crmLeadIds, ["apc-georgia"])
  assert.deepEqual(ga.crmLeadsByAd, { [GA1]: 1 })
  assert.equal(ga.spend, null, "sin gasto reportado: «Sin datos», nunca $0")
  assert.equal(ga.cplCrm, null, "sin gasto no hay CPL")
  assert.equal(ga.health, "insufficient")
  assert.equal(mb.totals.allCrmLeads, 3)
  assert.equal(mb.totals.crmLeads, 1)
  assert.equal(mb.totals.unattributedLeads, 2, "apc-sin-anuncio + apc-con-anuncio-de-impact")
  assert.equal(mb.totals.cplCrm, null)
  // Campañas muestra lo mismo para Georgia (antes caía al valor guardado del documento).
  const row = campanas(APC).rows[0]
  assert.equal(row.leads, 1)
  assert.equal(row.fromMeta, true)
})

test("super admin «Todos»: cada prospecto solo cuenta en su workspace, sin duplicar", () => {
  const mb = attributeCampaigns(ALL_DATA, LEADS, PERIOD)
  const byId = new Map(mb.campaigns.map((c) => [c.metaCampaignId, c]))
  assert.deepEqual([...byId.get("meta-dfw").crmLeadIds].sort(), ["anabel", "eddy", "hilda"])
  assert.deepEqual(byId.get("meta-georgia").crmLeadIds, ["apc-georgia"])
  assert.equal(mb.totals.crmLeads, 4)
  assert.equal(mb.totals.allCrmLeads, 8)
  assert.equal(mb.totals.unattributedLeads, 4)
  // Y coincide con la suma de cada workspace por separado.
  assert.equal(mediaBuyer(IMPACT).totals.crmLeads + mediaBuyer(APC).totals.crmLeads, 4)
})

test("una campaña que llega en los dos listados no se duplica", () => {
  const rows = attributionRows({ range: RANGE, campaigns: [DFW], linkedWithoutData: [{ ...GEORGIA, metaCampaignId: "meta-dfw", workspaceId: IMPACT }] })
  assert.equal(rows.length, 1)
})

test("las dos pantallas llaman a la misma función de atribución", () => {
  for (const p of ["components/campaigns/campaigns-live.tsx", "components/media-buyer/media-buyer-view.tsx"]) {
    const src = read(p)
    assert.match(src, /attributeCampaigns\(data, leads, crmPeriod\)/, p)
    assert.doesNotMatch(src, /analyzeCampaignPerformance\(/, `${p} no debe tener su propia atribución`)
  }
  assert.doesNotMatch(read("lib/campaigns/merged.ts"), /prospectsByAd/, "sin segundo cálculo por anuncio")
})
