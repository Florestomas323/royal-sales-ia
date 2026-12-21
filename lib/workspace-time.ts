/**
 * Horas en la ZONA HORARIA DEL WORKSPACE (`workspaces/{id}.timezone`), no en
 * la del dispositivo de quien mira. Orden de Tomas 2026-12-21: una cita a las
 * 6:00 p. m. en la zona del workspace se ve a las 6:00 p. m. desde cualquier
 * lugar, con la zona al lado y, si quien mira está en otra zona, su
 * equivalencia («5:00 p. m. en tu zona»).
 *
 * Solo presentación y entrada de formularios: los datos se guardan como
 * instantes ISO en UTC y no cambian. Funciones puras, sin dependencias.
 * Si el workspace no tiene zona (o es inválida), `zona` es null y todo se
 * comporta como antes: zona del dispositivo y sin etiqueta.
 */

const LOCALE = "es-MX"

/** Zona IANA utilizable, o null. */
export function zonaValida(tz: unknown): string | null {
  if (typeof tz !== "string" || !tz.trim()) return null
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz.trim() })
    return tz.trim()
  } catch {
    return null
  }
}

/** Zona del dispositivo, o null si el navegador no la expone. */
export function zonaDelDispositivo(): string | null {
  try {
    return zonaValida(Intl.DateTimeFormat().resolvedOptions().timeZone)
  } catch {
    return null
  }
}

/** "America/New_York" → "New York" (mismo criterio que Configuración). */
export function ciudadDeZona(zona: string): string {
  const partes = zona.split("/")
  return (partes[partes.length - 1] || zona).replace(/_/g, " ")
}

interface Pared { y: number; m: number; d: number; h: number; min: number }

/** Fecha y hora "de pared" de un instante en una zona (null = dispositivo). */
export function paredEnZona(ms: number, zona: string | null): Pared {
  if (!zona) {
    const d = new Date(ms)
    return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), min: d.getMinutes() }
  }
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zona, hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]),
  ) as Record<string, string>
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, min: +p.minute }
}

function desfaseMin(ms: number, zona: string): number {
  const w = paredEnZona(ms, zona)
  return (Date.UTC(w.y, w.m - 1, w.d, w.h, w.min) - Math.floor(ms / 60000) * 60000) / 60000
}

/** Instante (ms) de una fecha/hora de pared en una zona (null = dispositivo). */
export function instanteDePared(p: Pared, zona: string | null): number {
  if (!zona) return new Date(p.y, p.m - 1, p.d, p.h, p.min).getTime()
  const base = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min)
  let ms = base - desfaseMin(base, zona) * 60000
  ms = base - desfaseMin(ms, zona) * 60000 // segunda pasada: cruce de horario de verano
  return ms
}

/** Formatea un ISO en la zona dada (null = dispositivo). "—" si no es válido. */
export function formatearEnZona(
  iso: string | null | undefined,
  zona: string | null,
  opciones: Intl.DateTimeFormatOptions,
): string {
  const ms = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(ms)) return "—"
  return new Intl.DateTimeFormat(LOCALE, { ...opciones, ...(zona ? { timeZone: zona } : {}) }).format(new Date(ms))
}

export const FORMATO_CITA: Intl.DateTimeFormatOptions = {
  weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
}
export const FORMATO_CITA_CORTO: Intl.DateTimeFormatOptions = {
  day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
}
const SOLO_HORA: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" }

export interface HoraDeWorkspace {
  /** Fecha y hora en la zona del workspace (o del dispositivo si no hay). */
  texto: string
  /** «hora de New York», o null si el workspace no tiene zona. */
  zona: string | null
  /** «5:00 p. m. en tu zona», solo si quien mira está en otra zona a esa hora. */
  equivalencia: string | null
}

/**
 * Hora de una cita para mostrar: la del workspace como principal, su zona al
 * lado y la equivalencia en la zona del dispositivo cuando difiere.
 */
export function horaDeWorkspace(
  iso: string | null | undefined,
  zonaWorkspace: string | null,
  zonaDispositivo: string | null = zonaDelDispositivo(),
  opciones: Intl.DateTimeFormatOptions = FORMATO_CITA,
): HoraDeWorkspace {
  const texto = formatearEnZona(iso, zonaWorkspace, opciones)
  const ms = iso ? Date.parse(iso) : NaN
  if (!zonaWorkspace || !Number.isFinite(ms)) return { texto, zona: null, equivalencia: null }
  const zona = `hora de ${ciudadDeZona(zonaWorkspace)}`
  if (!zonaDispositivo || desfaseMin(ms, zonaWorkspace) === desfaseMin(ms, zonaDispositivo)) {
    return { texto, zona, equivalencia: null }
  }
  const mismoDia = formatearEnZona(iso, zonaWorkspace, { day: "numeric", month: "numeric" })
    === formatearEnZona(iso, zonaDispositivo, { day: "numeric", month: "numeric" })
  const suya = formatearEnZona(iso, zonaDispositivo, mismoDia ? SOLO_HORA : FORMATO_CITA_CORTO)
  return { texto, zona, equivalencia: `${suya} en tu zona` }
}

/** Texto en una línea: «dom 21 dic, 6:00 p. m. (hora de New York; 5:00 p. m. en tu zona)». */
export function textoHoraDeWorkspace(h: HoraDeWorkspace): string {
  const extra = [h.zona, h.equivalencia].filter(Boolean).join("; ")
  return extra ? `${h.texto} (${extra})` : h.texto
}

const pad = (n: number) => String(n).padStart(2, "0")

/** ISO → valor de <input type="datetime-local"> en la zona (null = dispositivo). */
export function aInputEnZona(iso: string, zona: string | null): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ""
  const w = paredEnZona(ms, zona)
  return `${w.y}-${pad(w.m)}-${pad(w.d)}T${pad(w.h)}:${pad(w.min)}`
}

/** Valor de <input type="datetime-local"> leído en la zona → ISO, o null. */
export function deInputEnZona(valor: string, zona: string | null): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(valor || "")
  if (!m) return null
  const ms = instanteDePared({ y: +m[1], m: +m[2], d: +m[3], h: +m[4], min: +m[5] }, zona)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

/** Medianoche (en la zona) del día de `ahora` más `dias`, como instante. */
export function inicioDelDia(ahora: Date, zona: string | null, dias = 0): number {
  const w = paredEnZona(ahora.getTime(), zona)
  const fecha = new Date(Date.UTC(w.y, w.m - 1, w.d + dias))
  return instanteDePared({ y: fecha.getUTCFullYear(), m: fecha.getUTCMonth() + 1, d: fecha.getUTCDate(), h: 0, min: 0 }, zona)
}
