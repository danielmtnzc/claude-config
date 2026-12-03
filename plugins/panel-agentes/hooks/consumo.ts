// Cálculos del registro de consumo: sin llamadas a $, para poder probarlos solos.
import type { PeriodoConsumo } from '../types'

/** Precio por millón de tokens, en dólares. */
export type Precio = {
  entrada: number
  salida: number
  cache_escritura: number
  cache_lectura: number
}

/** Lo que trae precios.json: una entrada por familia de modelo. */
export type Precios = Record<string, Precio>

/** Tokens de una respuesta o de un turno, como los cuenta la API. */
export type Tokens = {
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
}

export const CABECERA =
  'fecha;hora;equipo;proyecto;agente;modelo;entrada;salida;cache_escritura;cache_lectura;coste_usd;limite_semanal_pct;modo'

const DIAS = ['do', 'lu', 'ma', 'mi', 'ju', 'vi', 'sá']
const DIA_MS = 86_400_000

/** "claude-haiku-5-5" -> "haiku"; si no reconoce la familia, el id tal cual. */
export function modeloCorto(model: string | undefined): string {
  if (!model) return '?'
  const m = /(haiku|sonnet|opus|fable|mythos)/i.exec(model)

  return m?.[1] ? m[1].toLowerCase() : model
}

/** Coste estimado de unos tokens con el precio de su modelo; undefined si no hay precio. */
export function costeDe(model: string, t: Tokens, precios: Precios): number | undefined {
  const p = precios[modeloCorto(model)]
  if (!p) return undefined

  return (
    (t.input_tokens * p.entrada +
      t.output_tokens * p.salida +
      t.cache_creation_input_tokens * p.cache_escritura +
      t.cache_read_input_tokens * p.cache_lectura) /
    1_000_000
  )
}

function dos(n: number): string {
  return String(n).padStart(2, '0')
}

/** Fecha y hora locales a partir de milisegundos y el desfase en minutos. */
export function fechaLocal(ms: number, offsetMin: number): { fecha: string; hora: string; mes: string } {
  const d = new Date(ms + offsetMin * 60_000)
  const fecha = `${d.getUTCFullYear()}-${dos(d.getUTCMonth() + 1)}-${dos(d.getUTCDate())}`

  return { fecha, hora: `${dos(d.getUTCHours())}:${dos(d.getUTCMinutes())}`, mes: fecha.slice(0, 7) }
}

/** Los meses (AAAA-MM) cuyo archivo hace falta leer para las últimas 8 semanas. */
export function mesesRecientes(ms: number, offsetMin: number): string[] {
  const meses = new Set<string>()
  for (let i = 0; i <= 63; i += 7) meses.add(fechaLocal(ms - i * DIA_MS, offsetMin).mes)

  return [...meses]
}

/** Número con coma decimal, como lo lee Excel en español. */
export function decimal(n: number, digits = 4): string {
  return n.toFixed(digits).replace('.', ',')
}

function limpio(s: string): string {
  return s.replace(/[;\r\n]/g, ' ').trim()
}

/** Una línea del CSV. */
export function lineaCsv(f: {
  fecha: string
  hora: string
  equipo: string
  proyecto: string
  agente: string
  modelo: string
  tokens: Tokens
  coste: number | undefined
  limite: number | undefined
  modo?: string
}): string {
  return [
    f.fecha,
    f.hora,
    limpio(f.equipo),
    limpio(f.proyecto),
    limpio(f.agente),
    limpio(f.modelo),
    f.tokens.input_tokens,
    f.tokens.output_tokens,
    f.tokens.cache_creation_input_tokens,
    f.tokens.cache_read_input_tokens,
    f.coste === undefined ? '' : decimal(f.coste),
    f.limite === undefined ? '' : decimal(f.limite, 1),
    limpio(f.modo ?? ''),
  ].join(';')
}

function numero(s: string | undefined): number | undefined {
  if (s === undefined || s.trim() === '') return undefined
  const n = Number(s.replace(',', '.'))

  return Number.isFinite(n) ? n : undefined
}

function grupo(agente: string): string {
  return agente === 'principal' || agente === 'rapido' || agente === 'experto' ? agente : 'otros'
}

function etiquetaDia(fecha: string): string {
  const d = new Date(`${fecha}T00:00:00Z`)

  return `${DIAS[d.getUTCDay()]} ${fecha.slice(8, 10)}/${fecha.slice(5, 7)}`
}

/** Lunes de la semana de una fecha AAAA-MM-DD. */
function lunes(fecha: string): string {
  const d = new Date(`${fecha}T00:00:00Z`)
  const back = (d.getUTCDay() + 6) % 7

  return new Date(d.getTime() - back * DIA_MS).toISOString().slice(0, 10)
}

function sumar(map: Map<string, PeriodoConsumo>, clave: string, etiqueta: string, agente: string, modelo: string, coste: number, limite: number | undefined, delta: number) {
  let p = map.get(clave)
  if (!p) {
    p = { etiqueta, total: 0, pct: 0, porAgente: {}, opus: 0 }
    map.set(clave, p)
  }
  p.total += coste
  p.pct += delta
  const g = grupo(agente)
  p.porAgente[g] = (p.porAgente[g] ?? 0) + coste
  if (modeloCorto(modelo) === 'opus') p.opus += coste
  if (limite !== undefined) p.limiteMax = Math.max(p.limiteMax ?? 0, limite)
}

type Fila = { fecha: string; hora: string; agente: string; modelo: string; coste: number; limite: number | undefined }

function filas(textos: string[]): Fila[] {
  const out: Fila[] = []
  for (const texto of textos) {
    for (const raw of texto.replace(/^﻿/, '').split(/\r?\n/)) {
      const c = raw.split(';')
      if (c.length < 11 || !/^\d{4}-\d{2}-\d{2}$/.test(c[0] ?? '')) continue
      out.push({
        fecha: c[0] as string,
        hora: c[1] ?? '',
        agente: c[4] ?? '',
        modelo: c[5] ?? '',
        coste: numero(c[10]) ?? 0,
        limite: numero(c[11]),
      })
    }
  }

  return out.sort((a, b) => (`${a.fecha} ${a.hora}` < `${b.fecha} ${b.hora}` ? -1 : 1))
}

/** Coste estimado registrado desde una fecha y hora locales ("AAAA-MM-DD HH:MM"). */
export function costeDesde(textos: string[], desde: string): number {
  return filas(textos)
    .filter(f => `${f.fecha} ${f.hora}` >= desde)
    .reduce((s, f) => s + f.coste, 0)
}

/**
 * Resume los CSV: los últimos 14 días y las últimas 8 semanas con datos, lo más reciente primero.
 * El gasto de cada periodo es lo que subió el límite semanal (porcentaje); el coste en
 * dólares solo sirve para repartirlo entre agentes.
 */
export function resumir(textos: string[], ms: number, offsetMin: number): { dias: PeriodoConsumo[]; semanas: PeriodoConsumo[] } {
  const hoy = fechaLocal(ms, offsetMin).fecha
  const desdeDia = fechaLocal(ms - 13 * DIA_MS, offsetMin).fecha
  const desdeSemana = lunes(fechaLocal(ms - 7 * 7 * DIA_MS, offsetMin).fecha)
  const dias = new Map<string, PeriodoConsumo>()
  const semanas = new Map<string, PeriodoConsumo>()

  let previo: number | undefined
  for (const f of filas(textos)) {
    // Cuánto subió el límite semanal con esta línea; si bajó, es que se reinició.
    let delta = 0
    if (f.limite !== undefined) {
      if (previo !== undefined) delta = f.limite >= previo ? f.limite - previo : f.limite
      previo = f.limite
    }
    if (f.fecha > hoy) continue
    if (f.fecha >= desdeDia) sumar(dias, f.fecha, etiquetaDia(f.fecha), f.agente, f.modelo, f.coste, f.limite, delta)
    const sem = lunes(f.fecha)
    if (sem >= desdeSemana) {
      sumar(semanas, sem, `sem. ${sem.slice(8, 10)}/${sem.slice(5, 7)}`, f.agente, f.modelo, f.coste, f.limite, delta)
    }
  }

  // Una semana vale lo que marcó el límite semanal al final de ella.
  for (const p of semanas.values()) if (p.limiteMax !== undefined) p.pct = p.limiteMax

  const ordenar = (m: Map<string, PeriodoConsumo>) =>
    [...m.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([, v]) => v)

  return { dias: ordenar(dias), semanas: ordenar(semanas) }
}

/** "42%", "3,5%"; lo que no llega al 0,05%, "<0,1%". */
export function pctTexto(n: number): string {
  if (n > 0 && n < 0.05) return '<0,1%'
  if (n < 10) return `${n.toFixed(1).replace('.', ',')}%`.replace(',0%', '%')

  return `${Math.round(n)}%`
}

/** La parte de un periodo (en puntos del límite semanal) que se lleva cada agente. */
export function repartoPct(p: PeriodoConsumo, agente: string): number {
  return p.total > 0 ? (p.pct * (p.porAgente[agente] ?? 0)) / p.total : 0
}

/** Medias por respuesta de un modo. */
export type Medias = { respuestas: number; salida: number; entrada: number; lectura: number; coste: number }

export type Comparacion = { agente: string; modelo: string; normal: Medias; ahorro: Medias }

/** Con menos respuestas que estas por modo no se muestra diferencia. */
export const MIN_RESPUESTAS = 20

function vacias(): Medias {
  return { respuestas: 0, salida: 0, entrada: 0, lectura: 0, coste: 0 }
}

/** Medias normal frente a ahorro por agente y modelo. Las líneas sin modo no cuentan. */
export function comparar(textos: string[]): Comparacion[] {
  const grupos = new Map<string, Comparacion>()
  for (const texto of textos) {
    for (const raw of texto.split(/\r?\n/)) {
      const c = raw.split(';')
      const modo = c[12]
      if (modo !== 'normal' && modo !== 'ahorro') continue
      const agente = grupo(c[4] ?? '')
      const modelo = modeloCorto(c[5])
      const clave = `${agente} ${modelo}`
      const g = grupos.get(clave) ?? { agente, modelo, normal: vacias(), ahorro: vacias() }
      grupos.set(clave, g)
      const m = g[modo]
      m.respuestas += 1
      m.entrada += (numero(c[6]) ?? 0) + (numero(c[8]) ?? 0)
      m.salida += numero(c[7]) ?? 0
      m.lectura += numero(c[9]) ?? 0
      m.coste += numero(c[10]) ?? 0
    }
  }
  const media = (m: Medias) => {
    const n = m.respuestas || 1
    m.salida /= n
    m.entrada /= n
    m.lectura /= n
    m.coste /= n
  }
  const lista = [...grupos.values()]
  for (const g of lista) {
    media(g.normal)
    media(g.ahorro)
  }

  return lista.sort((a, b) => `${a.agente} ${a.modelo}`.localeCompare(`${b.agente} ${b.modelo}`))
}

/** "−21%" o "+5%"; "—" si no hay con qué comparar. */
export function diferencia(normal: number, ahorro: number): string {
  if (normal <= 0) return '—'
  const d = Math.round(((ahorro - normal) / normal) * 100)

  return d > 0 ? `+${d}%` : d < 0 ? `−${-d}%` : '0%'
}
