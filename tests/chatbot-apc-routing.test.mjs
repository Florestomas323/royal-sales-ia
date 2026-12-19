// Bot compartido (número de Tomas) para Impact y APC: el workspace consultado
// en /api/chatbot y la confirmación X-Expected-Workspace de las integraciones.
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { createRequire } from "node:module"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
const build = join(root, ".test-build")
const bot = require(join(build, "lib/chatbot/servicio-bot.js"))
const wa = require(join(build, "lib/website/workspace-assertion.js"))
const read = (p) => readFileSync(join(root, p), "utf8")

const IMPACT = "wsImpact0001"
const APC = "wsApc0002"

test("C01: super_admin consulta el workspace elegido en el selector, no el suyo", () => {
  const sa = { role: "super_admin", workspaceId: IMPACT }
  assert.deepEqual(bot.workspaceConsultado(sa, APC), { ok: true, workspaceId: APC })
  assert.deepEqual(bot.workspaceConsultado(sa, ""), { ok: true, workspaceId: IMPACT })
  assert.deepEqual(bot.workspaceConsultado(sa, null), { ok: true, workspaceId: IMPACT })
  assert.equal(bot.workspaceConsultado({ role: "super_admin", workspaceId: "" }, "").ok, false)
})

test("C02: un cliente nunca consulta otro workspace (403), aunque lo pida", () => {
  for (const role of ["client_admin", "manager"]) {
    const m = { role, workspaceId: APC }
    assert.deepEqual(bot.workspaceConsultado(m, APC), { ok: true, workspaceId: APC })
    assert.deepEqual(bot.workspaceConsultado(m, ""), { ok: true, workspaceId: APC })
    assert.deepEqual(bot.workspaceConsultado(m, IMPACT), { ok: false, status: 403, error: "sin_permiso" })
  }
  assert.equal(bot.workspaceConsultado({ role: "client_admin", workspaceId: "" }, "").ok, false)
})

test("C03: workspaceId malformado se rechaza (400) para cualquier rol", () => {
  for (const role of ["super_admin", "client_admin"]) {
    const r = bot.workspaceConsultado({ role, workspaceId: APC }, "../ws?x=1")
    assert.deepEqual(r, { ok: false, status: 400, error: "workspace_invalido" })
  }
})

test("C04: dos workspaces pueden usar el mismo servicio bot con claves distintas", () => {
  const env = {
    ROYAL_CITA_SERVICIOS: JSON.stringify({
      [IMPACT]: { url: "https://bot-compartido.example/", clave: "clave-impact" },
      [APC]: { url: "https://bot-compartido.example", clave: "clave-apc" },
    }),
  }
  assert.deepEqual(bot.servicioDelWorkspace(IMPACT, env), { url: "https://bot-compartido.example", clave: "clave-impact" })
  assert.deepEqual(bot.servicioDelWorkspace(APC, env), { url: "https://bot-compartido.example", clave: "clave-apc" })
  assert.equal(bot.servicioDelWorkspace("otro", env), null)
})

test("C05: las rutas del chatbot usan workspaceConsultado (ya no membership.workspaceId directo)", () => {
  for (const p of ["app/api/chatbot/route.ts", "app/api/chatbot/vinculacion/route.ts"]) {
    const s = read(p)
    assert.match(s, /workspaceConsultado\(membership, new URL\(request\.url\)\.searchParams\.get\("workspaceId"\)\)/, p)
    assert.doesNotMatch(s, /const workspaceId = membership\.workspaceId/, p)
  }
  assert.match(read("components/chatbot/vincular-whatsapp.tsx"), /\/api\/chatbot\/vinculacion\$\{params\}/)
})

test("X01: X-Expected-Workspace: sin cabecera no cambia nada; distinta → 409; malformada → 400", () => {
  assert.deepEqual(wa.checkExpectedWorkspace(null, APC), { ok: true, asserted: false })
  assert.deepEqual(wa.checkExpectedWorkspace("", APC), { ok: true, asserted: false })
  assert.deepEqual(wa.checkExpectedWorkspace(APC, APC), { ok: true, asserted: true })
  assert.deepEqual(wa.checkExpectedWorkspace(IMPACT, APC), { ok: false, status: 409, error: "workspace_mismatch" })
  assert.deepEqual(wa.checkExpectedWorkspace("a b", APC), { ok: false, status: 400, error: "invalid_expected_workspace" })
})

test("X02: leads y leads/status comprueban X-Expected-Workspace antes de escribir", () => {
  const leads = read("app/api/website/leads/route.ts")
  const iCheck = leads.indexOf("checkExpectedWorkspace(request.headers.get(EXPECTED_WORKSPACE_HEADER), integration.workspaceId)")
  assert.ok(iCheck > 0)
  assert.ok(iCheck < leads.indexOf("buildWebsiteLead(integration.workspaceId"), "antes de construir el prospecto")
  const status = read("app/api/website/leads/status/route.ts")
  const sCheck = status.indexOf("checkExpectedWorkspace(request.headers.get(EXPECTED_WORKSPACE_HEADER), workspaceId)")
  assert.ok(sCheck > 0)
  assert.ok(sCheck < status.indexOf("db.runTransaction"), "antes de la transacción")
})

// ROYAL_CITA_COMPARTIDOS (no secreta): APC usa la URL del servicio de Impact
// (número compartido) con SU clave; la clave de Impact nunca sale para APC.
const MAPA = {
  [IMPACT]: { url: "https://royal-cita-ia-qa.example/", clave: "clave-servicio-impact" },
  [APC]: { url: "https://royal-cita-ia-apc.example", clave: "clave-servicio-apc" },
}

test("C06: compartido → URL del anfitrión con la clave PROPIA del workspace", () => {
  const env = { ROYAL_CITA_SERVICIOS: JSON.stringify(MAPA), ROYAL_CITA_COMPARTIDOS: `${APC}:${IMPACT}` }
  assert.deepEqual(bot.servicioDelWorkspace(APC, env), {
    url: "https://royal-cita-ia-qa.example",
    clave: "clave-servicio-apc",
    compartidoCon: IMPACT,
  })
  assert.deepEqual(bot.servicioDelWorkspace(IMPACT, env), { url: "https://royal-cita-ia-qa.example", clave: "clave-servicio-impact" }, "Impact no cambia")
  assert.equal(bot.servicioDelWorkspace("otro", env), null)
})

test("C07: sin la variable, o mal formada, todo queda como antes (servicio propio)", () => {
  const base = { ROYAL_CITA_SERVICIOS: JSON.stringify(MAPA) }
  const propioApc = { url: "https://royal-cita-ia-apc.example", clave: "clave-servicio-apc" }
  for (const valor of [undefined, "", APC, `${APC}:`, `:${IMPACT}`, `${APC}:${APC}`, `${APC}:${IMPACT}:x`, `../x:${IMPACT}`, `${APC}:otro?x=1`]) {
    assert.deepEqual(bot.servicioDelWorkspace(APC, { ...base, ROYAL_CITA_COMPARTIDOS: valor }), propioApc, String(valor))
  }
})

test("C08: anfitrión sin servicio → servicio propio; workspace sin clave propia → null (nunca la del anfitrión)", () => {
  const soloApc = { ROYAL_CITA_SERVICIOS: JSON.stringify({ [APC]: MAPA[APC] }), ROYAL_CITA_COMPARTIDOS: `${APC}:${IMPACT}` }
  assert.deepEqual(bot.servicioDelWorkspace(APC, soloApc), { url: "https://royal-cita-ia-apc.example", clave: "clave-servicio-apc" })
  const soloImpact = { ROYAL_CITA_SERVICIOS: JSON.stringify({ [IMPACT]: MAPA[IMPACT] }), ROYAL_CITA_COMPARTIDOS: `${APC}:${IMPACT}` }
  assert.equal(bot.servicioDelWorkspace(APC, soloImpact), null)
})

test("C09: varias entradas; gana la primera de cada workspace; no encadena anfitriones", () => {
  const C = "wsTercero03"
  const env = {
    ROYAL_CITA_SERVICIOS: JSON.stringify({ ...MAPA, [C]: { url: "https://otro.example", clave: "clave-c" } }),
    ROYAL_CITA_COMPARTIDOS: ` ${APC}:${IMPACT} , ${APC}:${C}; ${IMPACT}:${C} `,
  }
  assert.equal(bot.servicioDelWorkspace(APC, env).url, "https://royal-cita-ia-qa.example", "usa la URL propia del anfitrión, no la de su propio anfitrión")
  assert.equal(bot.servicioDelWorkspace(APC, env).clave, "clave-servicio-apc")
  assert.equal(bot.anfitrionCompartido(APC, env), IMPACT)
})

test("C10: compatibilidad Fase 1 (ROYAL_CITA_BOT_URL + ROYAL_CITA_CLAVES) también puede compartirse", () => {
  const env = {
    ROYAL_CITA_SERVICIOS: JSON.stringify({ [IMPACT]: MAPA[IMPACT] }),
    ROYAL_CITA_BOT_URL: "https://royal-cita-ia-apc.example",
    ROYAL_CITA_CLAVES: JSON.stringify({ [APC]: "clave-servicio-apc" }),
    ROYAL_CITA_COMPARTIDOS: `${APC}:${IMPACT}`,
  }
  assert.deepEqual(bot.servicioDelWorkspace(APC, env), { url: "https://royal-cita-ia-qa.example", clave: "clave-servicio-apc", compartidoCon: IMPACT })
})
