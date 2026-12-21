// Orden de Tomas 2026-12-21: Telemarketing (sales_rep) LEE la vista Chatbot de
// su propio workspace (conversaciones y citas) y nada más: no retoma, no
// elimina, no vincula el número. Aplica a todos los workspaces.
import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
const bot = require(join(root, ".test-build/lib/chatbot/servicio-bot.js"))

test("lectura del Chatbot por rol", () => {
  for (const r of ["super_admin", "client_admin", "manager", "sales_rep"]) assert.equal(bot.puedeVerChatbot(r), true, r)
  for (const r of ["viewer", "", null, undefined, "otro"]) assert.equal(bot.puedeVerChatbot(r), false, String(r))
})

test("Telemarketing no gana acciones de escritura", () => {
  assert.equal(bot.puedeAccionChat("sales_rep", "retomar"), false)
  assert.equal(bot.puedeAccionChat("sales_rep", "eliminar"), false)
  assert.equal(bot.puedeAccionChat("manager", "retomar"), true)
  assert.equal(bot.puedeAccionChat("client_admin", "eliminar"), true)
})

test("Telemarketing solo consulta su propio workspace", () => {
  const m = { role: "sales_rep", workspaceId: "wsPropio0001" }
  assert.deepEqual(bot.workspaceConsultado(m, null), { ok: true, workspaceId: "wsPropio0001" })
  assert.equal(bot.workspaceConsultado(m, "wsAjeno00002").ok, false)
})

test("rutas: GET usa puedeVerChatbot, POST sigue con puedeAccionChat, vinculación solo dueños", () => {
  const ruta = readFileSync(join(root, "app/api/chatbot/route.ts"), "utf8")
  const get = ruta.slice(ruta.indexOf("export async function GET"), ruta.indexOf("export async function POST"))
  const post = ruta.slice(ruta.indexOf("export async function POST"))
  assert.match(get, /puedeVerChatbot\(membership\.role\)/)
  assert.match(post, /puedeAccionChat\(membership\.role, cuerpo\.accion\)/)
  assert.ok(!post.includes("puedeVerChatbot"))
  const vinc = readFileSync(join(root, "app/api/chatbot/vinculacion/route.ts"), "utf8")
  assert.match(vinc, /const ROLES = new Set\(\["super_admin", "client_admin"\]\)/)
  assert.ok(!/sales_rep/.test(vinc))
})
