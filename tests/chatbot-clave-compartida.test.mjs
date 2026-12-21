// Chatbot de un workspace atendido por un bot COMPARTIDO (incidente 2026-12-21:
// el Chatbot de un workspace servido por el bot de otro mostraba «La clave de
// servicio del bot no coincide» después de que su clave de integración se
// actualizara en el bot compartido). Bot falso con la MISMA lógica que el real
// (panel.js: la clave resuelve el workspace; sin servicioClaveVariable usa la
// clave CRM = clave de integración de Royal). Solo datos ficticios.
import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const c of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, c, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const { llamarBot } = require(join(build, "lib/chatbot/llamar-bot.js"))
const { clavesDelWorkspace, claveVigenteTrasRechazo } = require(join(build, "lib/chatbot/servicio-bot.js"))

const sha = (k) => createHash("sha256").update(k, "utf8").digest("hex")
const HOST = "wsHost0001" // workspace cuyo bot tiene el número conectado
const GUEST = "wsGuest0002" // workspace atendido por ese mismo bot
const URL_HOST = "https://bot-compartido.invalid"
const URL_GUEST_APAGADO = "https://bot-apagado.invalid"

const K_HOST_SERVICIO = "k-host-servicio-ficticia"
const K_GUEST_VIEJA = "k-guest-vieja-ficticia"
const K_GUEST_VIGENTE = "k-guest-vigente-ficticia" // = su clave de integración actual

/** Bot compartido: claves que reconoce por workspace y chats de cada uno. */
function botCompartido(clavesBot) {
  const llamadas = []
  const fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    llamadas.push({ host: u.hostname, path: u.pathname, clave: init.headers?.["X-Integration-Key"] })
    if (u.hostname !== "bot-compartido.invalid") throw new Error("servicio apagado")
    const ws = Object.entries(clavesBot).filter(([, k]) => k && k === init.headers?.["X-Integration-Key"]).map(([w]) => w)
    if (ws.length !== 1) return { status: 401, json: async () => ({ error: "clave_invalida" }) }
    const chats = { [HOST]: [{ id: "c-host" }], [GUEST]: [{ id: "c-guest-1" }, { id: "c-guest-2" }] }[ws[0]]
    return { status: 200, json: async () => ({ workspace: { id: ws[0] }, chats }) }
  }
  return { fetch, llamadas }
}

function env({ guestClave = K_GUEST_VIEJA, legacy = null } = {}) {
  return {
    ROYAL_CITA_SERVICIOS: JSON.stringify({
      [HOST]: { url: URL_HOST, clave: K_HOST_SERVICIO },
      [GUEST]: { url: URL_GUEST_APAGADO, clave: guestClave },
    }),
    ROYAL_CITA_COMPARTIDOS: `${GUEST}:${HOST}`,
    ...(legacy ? { ROYAL_CITA_CLAVES: JSON.stringify({ [GUEST]: legacy }) } : {}),
  }
}

function capturar() {
  const lineas = []
  const orig = { warn: console.warn, info: console.info }
  console.warn = (...a) => lineas.push(a.join(" "))
  console.info = (...a) => lineas.push(a.join(" "))
  return { lineas, fin: () => Object.assign(console, orig) }
}

const SECRETOS = [K_HOST_SERVICIO, K_GUEST_VIEJA, K_GUEST_VIGENTE]

test("caso real: clave configurada vieja, Royal tiene la vigente → lee del bot compartido los chats del invitado", async () => {
  const bot = botCompartido({ [HOST]: K_HOST_SERVICIO, [GUEST]: K_GUEST_VIGENTE })
  const log = capturar()
  const r = await llamarBot(GUEST, "chats", {}, {
    fetch: bot.fetch, env: env({ legacy: K_GUEST_VIGENTE }), leerKeyHash: async (ws) => (ws === GUEST ? sha(K_GUEST_VIGENTE) : null),
  })
  log.fin()
  assert.equal(r.ok, true)
  assert.equal(r.status, 200)
  assert.equal(r.claveRecuperada, true)
  assert.deepEqual(r.datos.chats.map((c) => c.id), ["c-guest-1", "c-guest-2"], "solo los chats del invitado")
  // Nunca toca el servicio apagado y nunca usa la clave del anfitrión.
  assert.ok(bot.llamadas.every((l) => l.host === "bot-compartido.invalid"))
  assert.ok(bot.llamadas.every((l) => l.clave !== K_HOST_SERVICIO))
  // El registro no lleva ningún valor de clave.
  for (const s of SECRETOS) assert.ok(!log.lineas.join("\n").includes(s))
  assert.match(log.lineas.join("\n"), /recuperada=si/)
})

test("sin la clave vigente en Royal → error exacto clave_servicio_desactualizada, sin valores", async () => {
  const bot = botCompartido({ [HOST]: K_HOST_SERVICIO, [GUEST]: K_GUEST_VIGENTE })
  const log = capturar()
  const r = await llamarBot(GUEST, "estado", {}, {
    fetch: bot.fetch, env: env(), leerKeyHash: async () => sha(K_GUEST_VIGENTE),
  })
  log.fin()
  assert.deepEqual(r, { ok: false, status: 401, error: "clave_servicio_desactualizada" })
  assert.equal(bot.llamadas.length, 1, "no prueba claves al azar")
  for (const s of SECRETOS) assert.ok(!log.lineas.join("\n").includes(s))
  assert.match(log.lineas.join("\n"), /workspace=wsGuest0002 compartido=wsHost0001 host=bot-compartido\.invalid/)
})

test("Royal ya tiene la vigente pero el bot no → bot_sin_clave_del_workspace", async () => {
  const bot = botCompartido({ [HOST]: K_HOST_SERVICIO, [GUEST]: "" })
  const log = capturar()
  const r = await llamarBot(GUEST, "estado", {}, {
    fetch: bot.fetch, env: env({ guestClave: K_GUEST_VIGENTE }), leerKeyHash: async () => sha(K_GUEST_VIGENTE),
  })
  log.fin()
  assert.equal(r.error, "bot_sin_clave_del_workspace")
})

test("una vez actualizada la configuración, funciona al primer intento", async () => {
  const bot = botCompartido({ [HOST]: K_HOST_SERVICIO, [GUEST]: K_GUEST_VIGENTE })
  let leido = false
  const r = await llamarBot(GUEST, "chats", {}, {
    fetch: bot.fetch, env: env({ guestClave: K_GUEST_VIGENTE }), leerKeyHash: async () => { leido = true; return null },
  })
  assert.equal(r.ok && r.claveRecuperada, false)
  assert.equal(r.datos.chats.length, 2)
  assert.equal(leido, false, "sin rechazo no se consulta Firestore")
})

test("el anfitrión no cambia: sigue con su propia clave al primer intento", async () => {
  const bot = botCompartido({ [HOST]: K_HOST_SERVICIO, [GUEST]: K_GUEST_VIGENTE })
  const r = await llamarBot(HOST, "chats", {}, { fetch: bot.fetch, env: env(), leerKeyHash: async () => null })
  assert.equal(r.ok, true)
  assert.deepEqual(r.datos.chats.map((c) => c.id), ["c-host"])
  assert.deepEqual(bot.llamadas.map((l) => l.clave), [K_HOST_SERVICIO])
})

test("una clave que no coincide con la integración del workspace nunca se usa como respaldo", () => {
  const otraDeOtroWs = "k-de-otro-workspace"
  const v = claveVigenteTrasRechazo([K_GUEST_VIEJA, otraDeOtroWs], K_GUEST_VIEJA, sha(K_GUEST_VIGENTE), sha)
  assert.deepEqual(v, { clave: null, configuradaCoincide: false })
  assert.deepEqual(claveVigenteTrasRechazo([K_GUEST_VIEJA], K_GUEST_VIEJA, null, sha), { clave: null, configuradaCoincide: null })
  assert.deepEqual(clavesDelWorkspace(GUEST, env({ legacy: K_GUEST_VIGENTE })), [K_GUEST_VIEJA, K_GUEST_VIGENTE])
})

test("las tres rutas del Chatbot pasan por llamarBot (no llaman al bot por su cuenta)", () => {
  for (const f of ["app/api/chatbot/route.ts", "app/api/chatbot/vinculacion/route.ts"]) {
    const src = readFileSync(join(root, f), "utf8")
    assert.match(src, /llamarBot\(/, f)
    assert.ok(!/fetch\(/.test(src), `${f} no debe hacer fetch directo`)
    assert.ok(!/mWKH62sWQHEwjLMvPZ8q|IS206ZW8IcWZhKAy7vNS/.test(src), `${f} sin ids de workspace fijos`)
  }
})

// ---- Clave capturada (2026-12-21): Royal no tiene la vigente en su configuración,
// pero la aprendió, cifrada, de una petición autenticada a /api/website/leads.
const cap = require(join(build, "lib/chatbot/clave-capturada.js"))
const SECRETO = "secreto-servidor-ficticio-0123456789abcdef"

test("clave capturada: con ROYAL_CITA_SERVICIOS vieja, lee los chats del invitado con la clave aprendida", async () => {
  const bot = botCompartido({ [HOST]: K_HOST_SERVICIO, [GUEST]: K_GUEST_VIGENTE })
  const cifrada = cap.cifrarClave(K_GUEST_VIGENTE, GUEST, SECRETO)
  const log = capturar()
  const r = await llamarBot(GUEST, "chats", {}, {
    fetch: bot.fetch, env: env(), leerKeyHash: async () => sha(K_GUEST_VIGENTE),
    leerClaveCapturada: async (ws) => cap.descifrarClave(cifrada, ws, SECRETO),
  })
  log.fin()
  assert.equal(r.ok, true)
  assert.equal(r.claveRecuperada, true)
  assert.deepEqual(r.datos.chats.map((c) => c.id), ["c-guest-1", "c-guest-2"])
  assert.ok(bot.llamadas.every((l) => l.host === "bot-compartido.invalid"), "nunca llama al servicio apagado")
  assert.ok(bot.llamadas.every((l) => l.clave !== K_HOST_SERVICIO), "nunca usa la clave del anfitrión")
  assert.ok(log.lineas.some((l) => l.includes("origen=capturada")))
  for (const l of log.lineas) for (const s of SECRETOS) assert.ok(!l.includes(s), "los logs no llevan claves")
})

test("clave capturada vieja (la integración rotó) no se usa: diagnóstico exacto", async () => {
  const bot = botCompartido({ [HOST]: K_HOST_SERVICIO, [GUEST]: K_GUEST_VIGENTE })
  const log = capturar()
  const r = await llamarBot(GUEST, "chats", {}, {
    fetch: bot.fetch, env: env(), leerKeyHash: async () => sha(K_GUEST_VIGENTE),
    leerClaveCapturada: async () => "k-capturada-de-antes-ficticia",
  })
  log.fin()
  assert.equal(r.ok, false)
  assert.equal(r.error, "clave_servicio_desactualizada")
  assert.equal(bot.llamadas.length, 1)
})

test("anfitrión: no lee la clave capturada ni cambia nada", async () => {
  const bot = botCompartido({ [HOST]: K_HOST_SERVICIO, [GUEST]: K_GUEST_VIGENTE })
  let leida = false
  const r = await llamarBot(HOST, "chats", {}, {
    fetch: bot.fetch, env: env(), leerKeyHash: async () => null,
    leerClaveCapturada: async () => { leida = true; return null },
  })
  assert.equal(r.ok, true)
  assert.equal(leida, false)
  assert.deepEqual(bot.llamadas.map((l) => l.clave), [K_HOST_SERVICIO])
})

test("cifrado: ida y vuelta, ligado al workspace y a la llave del servidor", () => {
  const c = cap.cifrarClave(K_GUEST_VIGENTE, GUEST, SECRETO)
  assert.ok(!JSON.stringify(c).includes(K_GUEST_VIGENTE))
  assert.equal(cap.descifrarClave(c, GUEST, SECRETO), K_GUEST_VIGENTE)
  assert.equal(cap.descifrarClave(c, HOST, SECRETO), null, "no sirve en el documento de otro workspace")
  assert.equal(cap.descifrarClave(c, GUEST, SECRETO + "x"), null, "otra llave del servidor no la abre")
  assert.equal(cap.descifrarClave({ ...c, datos: Buffer.from("x").toString("base64") }, GUEST, SECRETO), null)
})

test("solo capturan los workspaces atendidos por un bot compartido", () => {
  assert.equal(cap.debeCapturarClave(GUEST, env()), true)
  assert.equal(cap.debeCapturarClave(HOST, env()), false)
  assert.equal(cap.debeCapturarClave(GUEST, { ...env(), ROYAL_CITA_COMPARTIDOS: "" }), false)
  assert.equal(cap.secretoDelServidor({}), null)
  assert.equal(cap.secretoDelServidor({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ private_key: "x".repeat(40) }) })?.length, 64)
})

test("la ruta de prospectos captura la clave sin registrarla y sin bloquear", () => {
  const src = readFileSync(join(root, "app/api/website/leads/route.ts"), "utf8")
  assert.match(src, /debeCapturarClave\(integration\.workspaceId\)/)
  assert.match(src, /guardarClaveCapturada\(integration\.workspaceId, key, integration\.keyHash\)/)
  for (const l of src.split("\n").filter((x) => x.includes("[chatbot-clave]"))) assert.ok(!/\$\{key\}/.test(l))
  assert.ok(!/mWKH62sWQHEwjLMvPZ8q|IS206ZW8IcWZhKAy7vNS/.test(src))
})
