// Orden de Tomas 2026-12-21: las citas se muestran en la zona horaria
// CONFIGURADA del workspace, no en la del dispositivo. Solo presentación y
// entrada del formulario: el instante guardado (UTC) no cambia. Datos ficticios.
import test from "node:test"
import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)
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
const wt = require(join(root, ".test-build/lib/workspace-time.js"))
const ap = require(join(root, ".test-build/lib/appointments.js"))

const CITA = "2026-12-21T23:00:00.000Z" // 6:00 p. m. en Nueva York, 5:00 p. m. en Chicago
const NY = "America/New_York"
const CHI = "America/Chicago"

test("hora principal = zona del workspace, con zona y equivalencia del dispositivo", () => {
  const h = wt.horaDeWorkspace(CITA, NY, CHI)
  assert.match(h.texto, /6:00/)
  assert.doesNotMatch(h.texto, /5:00/)
  assert.equal(h.zona, "hora de New York")
  assert.match(h.equivalencia, /^5:00.*en tu zona$/)
})

test("misma zona que el dispositivo: sin equivalencia", () => {
  const h = wt.horaDeWorkspace(CITA, NY, NY)
  assert.match(h.texto, /6:00/)
  assert.equal(h.equivalencia, null)
})

test("cualquier zona configurada, no solo una fija", () => {
  assert.match(wt.horaDeWorkspace(CITA, "America/Mexico_City", NY).texto, /5:00/)
  assert.match(wt.horaDeWorkspace(CITA, "America/Los_Angeles", NY).texto, /3:00/)
  assert.equal(wt.horaDeWorkspace(CITA, "America/Los_Angeles", NY).zona, "hora de Los Angeles")
})

test("la equivalencia incluye la fecha si cae en otro día", () => {
  const h = wt.horaDeWorkspace("2026-12-22T03:30:00.000Z", "Europe/Madrid", "America/Los_Angeles")
  assert.match(h.texto, /22/)
  assert.match(h.equivalencia, /21/)
})

test("sin zona configurada (o inválida): como antes, sin etiqueta", () => {
  for (const z of [null, "", "No/Existe"]) {
    const h = wt.horaDeWorkspace(CITA, wt.zonaValida(z), CHI)
    assert.equal(h.zona, null)
    assert.equal(h.equivalencia, null)
    assert.equal(h.texto, wt.formatearEnZona(CITA, null, wt.FORMATO_CITA))
  }
  assert.equal(wt.formatearEnZona("no-es-fecha", NY, wt.FORMATO_CITA), "—")
})

test("formulario: se escribe y se lee en la zona del workspace; ida y vuelta exacta", () => {
  assert.equal(ap.toLocalInput(CITA, NY), "2026-12-21T18:00")
  assert.equal(ap.fromLocalInput("2026-12-21T18:00", NY), CITA)
  assert.equal(ap.toLocalInput(CITA, CHI), "2026-12-21T17:00")
  // Horario de verano.
  assert.equal(ap.fromLocalInput("2026-07-01T18:00", NY), "2026-07-01T22:00:00.000Z")
  assert.equal(ap.toLocalInput("2026-07-01T22:00:00.000Z", NY), "2026-07-01T18:00")
  assert.equal(ap.fromLocalInput("", NY), null)
  assert.equal(ap.fromLocalInput("basura", NY), null)
})

test("filtro Hoy / Semana usa los días del workspace", () => {
  const cita = { scheduledAt: "2026-12-22T04:30:00.000Z" } // 21 dic 11:30 p. m. en NY; 22 dic en UTC
  const ahora = new Date("2026-12-21T15:00:00.000Z")
  assert.equal(ap.matchesDateFilter(cita, "today", ahora, NY), true)
  assert.equal(ap.matchesDateFilter(cita, "today", ahora, "UTC"), false)
  assert.equal(ap.matchesDateFilter(cita, "week", ahora, NY), true)
  assert.equal(ap.matchesDateFilter({ scheduledAt: "2026-12-28T06:00:00.000Z" }, "week", ahora, NY), false)
})

test("las vistas de citas usan la zona del workspace, sin zonas ni workspaces fijos", () => {
  const vistas = [
    "components/calendar/appointment-card.tsx",
    "components/appointments/lead-appointments.tsx",
    "app/(app)/chatbot/page.tsx",
  ]
  for (const v of vistas) {
    const src = readFileSync(join(root, v), "utf8")
    assert.match(src, /<HoraCita /, v)
  }
  const dialog = readFileSync(join(root, "components/appointments/schedule-dialog.tsx"), "utf8")
  assert.match(dialog, /defaultScheduledAt\(\), zona\)\)/)
  assert.match(dialog, /fromLocalInput\(when, zona\)/)
  assert.match(readFileSync(join(root, "components/calendar/calendar-view.tsx"), "utf8"), /matchesDateFilter\(a, dateFilter, undefined, zona\)/)
  for (const f of [...vistas, "lib/workspace-time.ts", "lib/firebase/use-workspace-timezone.ts", "components/appointments/hora-cita.tsx"]) {
    const src = readFileSync(join(root, f), "utf8")
    assert.ok(!/America\/(New_York|Chicago)|mWKH62sWQHEwjLMvPZ8q/.test(src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")), f)
  }
})
