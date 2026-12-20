// Vínculo prospecto ↔ conversación de Sofía. Datos ficticios.
import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
import Module from "node:module"
const build = join(root, ".test-build")
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const c of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, c, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const v = require(join(root, ".test-build/lib/chatbot/vinculo.js"))
const read = (p) => readFileSync(join(root, p), "utf8")

const chats = [
  { id: "12145550111@s.whatsapp.net", telefono: "12145550111", actualizado: 10 },
  { id: "98765@lid", telefono: "", actualizado: 20 },
  { id: "5215512345678@s.whatsapp.net", telefono: "5215512345678", actualizado: 30 },
]

test("el teléfono se compara normalizado: con/sin +, espacios, guiones, 10 dígitos", () => {
  for (const phone of ["+12145550111", "+1 (214) 555-0111", "2145550111", "214-555-0111", " 214 555 0111 "]) {
    const r = v.chatDelProspecto({ phone }, chats)
    assert.equal(r?.chat.id, "12145550111@s.whatsapp.net", phone)
    assert.equal(r?.por, "telefono")
  }
})

test("un número de otro país no se confunde con uno de EE. UU.", () => {
  assert.equal(v.chatDelProspecto({ phone: "+5215512345678" }, chats)?.chat.id, "5215512345678@s.whatsapp.net")
  assert.equal(v.chatDelProspecto({ phone: "+525512345678" }, chats), null)
})

test("el vínculo exacto wa:<chatId> que escribe el bot gana sobre el teléfono", () => {
  const r = v.chatDelProspecto({ phone: "+12145550111", webForm: { externalId: "wa:98765@lid" } }, chats)
  assert.equal(r?.chat.id, "98765@lid")
  assert.equal(r?.por, "conversacion")
})

test("un chat sin número (@lid) solo se vincula por el id exacto; nunca se inventa", () => {
  assert.equal(v.chatDelProspecto({ phone: "" }, chats), null)
  assert.equal(v.claveTelefonoBot(""), "")
  assert.equal(v.telefonoVisible("", true), "")
  assert.equal(v.whatsappDelBot(""), null)
  const leads = [{ id: "L", workspaceId: "ws-a", phone: "+12145550111" }]
  assert.equal(v.prospectoDelChat(chats[1], leads, "ws-a"), null)
})

test("con dos chats del mismo número se elige el más reciente", () => {
  const dos = [...chats, { id: "otro", telefono: "12145550111", actualizado: 99 }]
  assert.equal(v.chatDelProspecto({ phone: "2145550111" }, dos)?.chat.id, "otro")
})

test("prospecto de un chat: solo en SU workspace, exacto primero, activo antes que archivado", () => {
  const leads = [
    { id: "ajeno", workspaceId: "ws-b", phone: "+12145550111" },
    { id: "archivado", workspaceId: "ws-a", phone: "2145550111", archived: true },
    { id: "activo", workspaceId: "ws-a", phone: "+1 214 555 0111" },
  ]
  assert.equal(v.prospectoDelChat(chats[0], leads, "ws-a")?.prospecto.id, "activo")
  assert.equal(v.prospectoDelChat(chats[0], leads, "ws-c"), null)
  const conExacto = [...leads, { id: "creado-por-bot", workspaceId: "ws-a", phone: "", webForm: { externalId: "wa:12145550111@s.whatsapp.net" } }]
  const r = v.prospectoDelChat(chats[0], conExacto, "ws-a")
  assert.equal(r?.prospecto.id, "creado-por-bot")
  assert.equal(r?.por, "conversacion")
})

test("formato visible y enlace wa.me", () => {
  assert.equal(v.telefonoVisible("12145550111", true), "+1 (214) 555-0111")
  assert.equal(v.telefonoVisible("2145550111"), "+1 (214) 555-0111")
  assert.equal(v.telefonoVisible("+5215512345678"), "+5215512345678")
  assert.equal(v.whatsappDelBot("12145550111"), "https://wa.me/12145550111")
})

test("autores del historial del bot", () => {
  assert.deepEqual(v.autorMensaje("cliente"), { etiqueta: "Prospecto", lado: "cliente" })
  assert.equal(v.autorMensaje("bot").etiqueta, "Sofía")
  assert.equal(v.autorMensaje("tomas").etiqueta, "Equipo")
})

test("la ficha muestra el teléfono destacado y la pestaña Conversación", () => {
  const sheet = read("components/leads/lead-detail-sheet.tsx")
  assert.match(sheet, /telefonoVisible\(lead\.phone\) \|\| lead\.phone/)
  assert.match(sheet, /<TabsTrigger value="conversation">/)
  assert.match(sheet, /<LeadConversation key=\{lead\.id\} lead=\{lead\} \/>/)
  const conv = read("components/leads/lead-conversation.tsx")
  // Mismo permiso que el módulo Chatbot, y el workspace del prospecto.
  assert.match(conv, /puedeAccionChat\(role, "retomar"\)/)
  assert.match(conv, /pedirChatbot<\{ chats: ChatResumen\[\] \}>\("chats", workspaceId\)/)
})

test("el Chatbot muestra el teléfono, el prospecto vinculado y abre el chat completo", () => {
  const page = read("app/(app)/chatbot/page.tsx")
  assert.match(page, /onClick=\{\(\) => setAbierto\(c\.id\)\}/)
  assert.match(page, /telefonoVisible\(c\.telefono, true\)/)
  assert.match(page, /Sin prospecto vinculado en el CRM/)
  assert.match(page, /<Conversacion chatId=\{abierto\}/)
  assert.match(page, /q\.get\("chat"\)/)
})
