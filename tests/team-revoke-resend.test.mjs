// Equipo: revocar/desactivar miembros (invitados incluidos) y reenviar la
// invitación. Datos ficticios. Las rutas se ejecutan COMPILADAS; solo se
// falsean Admin SDK, autenticación y el envío de correo.
import test from "node:test"
import assert from "node:assert/strict"
import Module from "node:module"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const build = join(root, ".test-build")
const require = createRequire(import.meta.url)
const read = (p) => readFileSync(join(root, p), "utf8")

const DOCS = {
  "users/u-invited": { workspaceId: "ws-impact", email: "ficticia@example.com", name: "Persona Ficticia", role: "sales_rep", status: "invited", authUid: null },
  "users/u-revoked": { workspaceId: "ws-impact", email: "revocada@example.com", name: "Revocada", role: "sales_rep", status: "inactive", authUid: null },
  "users/u-active": { workspaceId: "ws-impact", email: "activa@example.com", name: "Activa", role: "manager", status: "active", authUid: "auth-1" },
  "users/u-apc": { workspaceId: "ws-apc", email: "apc@example.com", name: "APC", role: "sales_rep", status: "invited", authUid: null },
  "workspaces/ws-impact": { name: "Impact enterprises" },
}
const state = { member: null, sent: [], providerDown: false }
const db = {
  collection: (c) => ({
    doc: (id) => ({ get: async () => ({ exists: `${c}/${id}` in DOCS, data: () => DOCS[`${c}/${id}`] }) }),
    where: (f1, _o1, v1) => ({
      where: (f2, _o2, v2) => ({
        limit: () => ({
          get: async () => {
            const docs = Object.entries(DOCS)
              .filter(([p, d]) => p.startsWith(`${c}/`) && d[f1] === v1 && d[f2] === v2)
              .map(([, d]) => ({ get: (k) => d[k], data: () => d }))
            return { empty: docs.length === 0, docs }
          },
        }),
      }),
    }),
  }),
}
const fakes = {
  "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) } },
  "@/lib/firebase/admin": { getAdminDb: () => db, isAdminNotConfigured: () => false },
  "@/lib/firebase/server-auth": {
    authenticateRequest: async () => (state.member ? { ok: true, user: { uid: "x", email: null, membership: state.member } } : { ok: false, status: 401, error: "missing_token" }),
  },
  "@/lib/email/send": {
    sendEmail: async (mail) => {
      state.sent.push(mail)
      return state.providerDown ? { sent: false, reason: "provider_error" } : { sent: true, id: "re_ficticio_1" }
    },
  },
}
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request in fakes) return request
  if (request.startsWith("@/")) {
    for (const c of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, c, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const loadOriginal = Module._load
Module._load = function (request, ...rest) {
  if (request in fakes) return fakes[request]
  return loadOriginal.call(this, request, ...rest)
}

const team = require(join(build, "lib/team.js"))
const inv = require(join(build, "lib/team-invitation.js"))
const resendRoute = require(join(build, "app/api/team/invitation/route.js"))
const invitationCheck = require(join(build, "app/api/auth/invitation/route.js"))

const as = (role, workspaceId = "ws-impact") => ({ role, workspaceId, userId: "me", email: "", status: "active" })
const resend = (userId, member) => {
  state.member = member
  state.sent = []
  return resendRoute.POST(new Request("https://app.example/api/team/invitation", {
    method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ userId }),
  }))
}

/* ------------------------------ acciones -------------------------------- */

test("un invitado pendiente ofrece Revocar (antes no tenía ninguna acción)", () => {
  assert.equal(team.statusActionFor({ status: "invited" }), "revoke")
  assert.equal(team.canToggleStatus({ status: "invited" }), true)
  // Revocar lleva a inactive, el único estado que libera el cupo.
  assert.equal(team.nextStatus("invited"), "inactive")
})

test("activo → Desactivar; inactivo → Reactivar", () => {
  assert.equal(team.statusActionFor({ status: "active" }), "deactivate")
  assert.equal(team.nextStatus("active"), "inactive")
  assert.equal(team.statusActionFor({ status: "inactive" }), "reactivate")
  assert.equal(team.nextStatus("inactive"), "active")
})

test("Reenviar invitación solo para una invitación viva", () => {
  assert.equal(team.canResendInvitation({ status: "invited", authUid: null }), true)
  assert.equal(team.canResendInvitation({ status: "inactive", authUid: null }), false)
  assert.equal(team.canResendInvitation({ status: "active", authUid: "a" }), false)
})

test("Telemarketing no gestiona miembros; Distribuidor/Asistente sí, solo en su workspace", () => {
  const member = { id: "u", workspaceId: "ws-impact", role: "sales_rep" }
  const ctx = (role, workspaceId = "ws-impact") => ({ role, workspaceId, isSuperAdmin: false, userId: "me" })
  assert.equal(team.canManageMember(ctx("sales_rep"), member), false)
  assert.equal(team.canManageMember(ctx("client_admin"), member), true)
  assert.equal(team.canManageMember(ctx("manager"), member), true)
  assert.equal(team.canManageMember(ctx("client_admin", "ws-apc"), member), false)
  assert.equal(team.canManageMember({ role: null, workspaceId: null, isSuperAdmin: true, userId: "me" }, member), true)
})

test("la interfaz confirma antes de revocar/desactivar y lo explica", () => {
  const ui = read("components/team/team-live.tsx")
  assert.match(ui, /<ConfirmDialog/)
  assert.match(ui, /setConfirming\(true\)/)
  assert.match(ui, /onConfirm=\{toggleStatus\}/)
  assert.match(ui, /canResendInvitation\(member\)/)
  // Las acciones de estado van con el mismo permiso que los roles.
  assert.match(ui, /\{canChangeRole && \(/)
  const i18n = read("lib/i18n.ts")
  assert.match(i18n, /revoke: 'Revocar invitación'/)
  assert.match(i18n, /resend: 'Reenviar invitación'/)
  assert.match(i18n, /quita de las listas de asignación y libera su cupo/)
})

test("revocar reutiliza setMemberStatus, que libera el cupo en la misma transacción", () => {
  const src = read("lib/firebase/collections.ts")
  assert.match(src, /if \(target === "inactive"\) \{\s*\/\/ Deactivating frees the seat\.\s*tx\.update\(workspaceRef, \{\s*seats: withoutSeat\(seats, userId\)/)
  // Y la regla de aceptación exige `invited`: una invitación revocada no se reclama.
  assert.match(read("firestore.rules"), /resource\.data\.get\('status', 'invited'\) == 'invited'/)
})

/* ------------------------- POST /api/team/invitation --------------------- */

test("Distribuidor, Asistente y super admin pueden reenviar", async () => {
  for (const m of [as("client_admin"), as("manager"), as("super_admin", null)]) {
    const res = await resend("u-invited", m)
    assert.equal(res.status, 200, m.role)
    assert.equal(res.body.sent, true)
    assert.deepEqual(state.sent[0].to, ["ficticia@example.com"])
    assert.match(state.sent[0].subject, /Impact enterprises/)
    assert.match(state.sent[0].text, /\/login/)
  }
})

test("el backend rechaza a Telemarketing y a otro workspace (403), sin enviar nada", async () => {
  assert.equal((await resend("u-invited", as("sales_rep"))).status, 403)
  assert.equal(state.sent.length, 0)
  assert.equal((await resend("u-apc", as("client_admin"))).status, 403)
  assert.equal(state.sent.length, 0)
  assert.equal((await resend("u-invited", null)).status, 401)
})

test("una invitación revocada o ya aceptada no se reenvía (409)", async () => {
  assert.equal((await resend("u-revoked", as("client_admin"))).body.error, "not_pending")
  assert.equal((await resend("u-active", as("client_admin"))).status, 409)
  assert.equal(state.sent.length, 0)
  assert.equal((await resend("nadie", as("client_admin"))).status, 404)
})

test("el correo escapa el nombre", () => {
  const m = inv.invitationEmail({ name: "<b>x</b>", email: "a@b.co", role: "sales_rep", workspaceName: "W&W", appUrl: "https://a.example/" })
  assert.doesNotMatch(m.html, /<b>x<\/b>/)
  assert.match(m.html, /W&amp;W/)
  assert.match(m.text, /https:\/\/a\.example\/login/)
})

/* ------------------------- POST /api/auth/invitation --------------------- */

test("el login ya no ofrece crear cuenta con una invitación revocada", async () => {
  const check = (email) => invitationCheck.POST(new Request("https://app.example/api/auth/invitation", {
    method: "POST", headers: { "x-forwarded-for": "10.1.1.1" }, body: JSON.stringify({ email }),
  }))
  assert.equal((await check("ficticia@example.com")).body.invited, true)
  assert.equal((await check("revocada@example.com")).body.invited, false)
})

/* ------------------- el correo de invitación sale de verdad ---------------- */

test("invitar ENVÍA el correo y el aviso ya no afirma «Invitación enviada» a ciegas", () => {
  const dialog = read("components/team/invite-member-dialog.tsx")
  assert.match(dialog, /const userId = await createUser\(/)
  assert.match(dialog, /await resendInvitation\(userId\)/)
  assert.match(dialog, /sent \? t\.team\.invitedEmailSent\(email\) : t\.team\.invitedEmailNotSent\(email\)/)
  const i18n = read("lib/i18n.ts")
  assert.doesNotMatch(i18n, /'Invitación enviada'/)
  assert.match(i18n, /invitedTitle: 'Invitación creada'/)
})

test("la respuesta trae el id del proveedor para rastrear la entrega", async () => {
  state.providerDown = false
  const res = await resend("u-invited", as("client_admin"))
  assert.equal(res.body.sent, true)
  assert.equal(res.body.providerId, "re_ficticio_1")
})

test("si el proveedor rechaza el correo, se informa sent:false (no se finge éxito)", async () => {
  state.providerDown = true
  const res = await resend("u-invited", as("client_admin"))
  state.providerDown = false
  assert.equal(res.status, 200)
  assert.equal(res.body.sent, false)
  assert.equal(res.body.reason, "provider_error")
  assert.equal(res.body.providerId, undefined)
})

test("el correo indica el paso real del login: «Activar invitación» con ese correo", () => {
  const m = inv.invitationEmail({ name: "Ficticia", email: "f@example.com", role: "sales_rep", workspaceName: "Impact enterprises", appUrl: "https://app.royalsalesia.com" })
  assert.match(m.text, /https:\/\/app\.royalsalesia\.com\/login, pulsa «Activar invitación» y escribe este mismo correo: f@example\.com/)
  assert.match(m.html, /href="https:\/\/app\.royalsalesia\.com\/login"/)
  assert.match(read("lib/i18n.ts"), /activate: 'Activar invitación'/)
})
