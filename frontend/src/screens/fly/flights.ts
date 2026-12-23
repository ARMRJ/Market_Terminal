/**
 * Pure logic for FLY: view boxes, dead reckoning between polls, altitude bands, filtering
 * and units. No map library here; charts/flightMap.ts draws what these compute.
 */
import type { components } from '@/api/schema'
import { formatNumber, formatSigned } from '../mon/watchlist'

export type Flight = components['schemas']['Flight']
export type FlightsResponse = components['schemas']['FlightsResponse']

export interface View {
  lamin: number
  lomin: number
  lamax: number
  lomax: number
}

/** The view rounded outward to whole degrees, as the API does: a stable query key. */
export function roundView(v: View): View {
  return {
    lamin: Math.max(-90, Math.floor(v.lamin)),
    lomin: Math.floor(v.lomin),
    lamax: Math.min(90, Math.ceil(v.lamax)),
    lomax: Math.ceil(v.lomax),
  }
}

/** OpenSky credits one request for `v` costs (whole world, or crossing ±180°, costs 4). */
export function creditCost(v: View): number {
  const width = v.lomax - v.lomin
  const shift = Math.floor((v.lomin + 180) / 360) * 360
  if (width >= 360 || v.lomax - shift > 180) return 4
  const area = (v.lamax - v.lamin) * width
  return area <= 25 ? 1 : area <= 100 ? 2 : area <= 400 ? 3 : 4
}

const EARTH_RADIUS_M = 6_371_000
/** Never move a plane further ahead than this from its last report: covers the slowest
 * poll plus data age, then stale planes stop rather than fly on. */
export const MAX_EXTRAPOLATE_S = 75

/** Where a flight should be at `nowS` (unix seconds), moving on from its last report at
 * its ground speed and track. Planes on the ground, or without speed, stay put. */
export function extrapolate(f: Flight, nowS: number): [lon: number, lat: number] {
  const reported = f.time_position ?? f.last_contact
  const dt = Math.min(Math.max(nowS - reported, 0), MAX_EXTRAPOLATE_S)
  if (f.on_ground || !f.velocity || f.true_track === null || dt === 0) return [f.lon, f.lat]
  const d = (f.velocity * dt) / EARTH_RADIUS_M // radians travelled
  const track = (f.true_track * Math.PI) / 180
  const lat = f.lat + (d * Math.cos(track) * 180) / Math.PI
  const cosLat = Math.max(Math.cos((f.lat * Math.PI) / 180), 0.01)
  const lon = f.lon + ((d * Math.sin(track)) / cosLat) * (180 / Math.PI)
  return [wrapLon(lon), Math.min(90, Math.max(-90, lat))]
}

export function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180
}

/** Altitude bands for colour, lowest first. Upper bounds in feet. */
export const ALTITUDE_BANDS = [
  { id: 'low', label: '<10k', below: 10_000 },
  { id: 'mid', label: '10–20k', below: 20_000 },
  { id: 'high', label: '20–30k', below: 30_000 },
  { id: 'cruise', label: '30k+', below: Number.POSITIVE_INFINITY },
] as const
export type BandId = (typeof ALTITUDE_BANDS)[number]['id'] | 'ground'

export const FEET_PER_M = 3.28084
const KNOTS_PER_MS = 1.943844
const FPM_PER_MS = 196.8504

export function altitudeBand(f: Flight): BandId {
  const m = f.baro_altitude ?? f.geo_altitude
  if (f.on_ground) return 'ground'
  if (m === null) return 'low'
  const ft = m * FEET_PER_M
  return (ALTITUDE_BANDS.find((b) => ft < b.below) ?? ALTITUDE_BANDS[3]).id
}

/**
 * IATA airline code (on tickets and boards: AC 871) -> ICAO code (in the callsigns aircraft
 * broadcast: ACA871). Major carriers only; anything else can be searched by ICAO callsign.
 */
export const IATA_TO_ICAO: Readonly<Record<string, string>> = {
  // Canada
  AC: 'ACA',
  QK: 'JZA',
  RV: 'ROU',
  WS: 'WJA',
  WG: 'SWG',
  TS: 'TSC',
  PD: 'POE',
  F8: 'FLE',
  PB: 'PVL',
  '4N': 'ANX',
  MO: 'CAV',
  // United States
  AA: 'AAL',
  DL: 'DAL',
  UA: 'UAL',
  WN: 'SWA',
  B6: 'JBU',
  AS: 'ASA',
  NK: 'NKS',
  F9: 'FFT',
  G4: 'AAY',
  HA: 'HAL',
  SY: 'SCX',
  OO: 'SKW',
  YX: 'RPA',
  MQ: 'ENY',
  '9E': 'EDV',
  OH: 'JIA',
  QX: 'QXE',
  MX: 'MXY',
  XP: 'CXP',
  FX: 'FDX',
  '5X': 'UPS',
  '5Y': 'GTI',
  K4: 'CKS',
  // Latin America
  AM: 'AMX',
  Y4: 'VOI',
  VB: 'VIV',
  CM: 'CMP',
  AV: 'AVA',
  LA: 'LAN',
  JJ: 'TAM',
  G3: 'GLO',
  AD: 'AZU',
  AR: 'ARG',
  H2: 'SKU',
  // Europe
  BA: 'BAW',
  VS: 'VIR',
  U2: 'EZY',
  FR: 'RYR',
  AF: 'AFR',
  KL: 'KLM',
  LH: 'DLH',
  LX: 'SWR',
  OS: 'AUA',
  SN: 'BEL',
  EW: 'EWG',
  IB: 'IBE',
  VY: 'VLG',
  UX: 'AEA',
  TP: 'TAP',
  AZ: 'ITY',
  SK: 'SAS',
  AY: 'FIN',
  DY: 'NOZ',
  D8: 'NSZ',
  EI: 'EIN',
  LO: 'LOT',
  OK: 'CSA',
  W6: 'WZZ',
  TK: 'THY',
  PC: 'PGT',
  A3: 'AEE',
  LS: 'EXS',
  BT: 'BTI',
  HV: 'TRA',
  TO: 'TVF',
  DE: 'CFG',
  // Middle East and Africa
  EK: 'UAE',
  QR: 'QTR',
  EY: 'ETD',
  SV: 'SVA',
  GF: 'GFA',
  WY: 'OMA',
  RJ: 'RJA',
  LY: 'ELY',
  MS: 'MSR',
  ET: 'ETH',
  KQ: 'KQA',
  SA: 'SAA',
  AT: 'RAM',
  FZ: 'FDB',
  G9: 'ABY',
  XY: 'KNE',
  // Asia-Pacific
  CX: 'CPA',
  SQ: 'SIA',
  QF: 'QFA',
  VA: 'VOZ',
  JQ: 'JST',
  NZ: 'ANZ',
  NH: 'ANA',
  JL: 'JAL',
  KE: 'KAL',
  OZ: 'AAR',
  CA: 'CCA',
  MU: 'CES',
  CZ: 'CSN',
  HU: 'CHH',
  CI: 'CAL',
  BR: 'EVA',
  TG: 'THA',
  MH: 'MAS',
  GA: 'GIA',
  PR: 'PAL',
  VN: 'HVN',
  AI: 'AIC',
  '6E': 'IGO',
  UK: 'VTI',
  AK: 'AXM',
  TR: 'TGW',
  '5J': 'CEB',
  MM: 'APJ',
  '7C': 'JJA',
  ZH: 'CSZ',
  HX: 'CRK',
}

/** A flight number with a 2-character IATA airline code: AC871, U2 8401, B6-123. */
const IATA_FLIGHT = /^([A-Z][A-Z0-9]|[0-9][A-Z])(\d{1,4}[A-Z]?)$/

/** Callsign number part without leading zeros, so ACA0871 and ACA871 compare equal. */
function trimNumber(callsign: string): string {
  return callsign.replace(/^([A-Z]{3})0+(?=\d)/, '$1')
}

/** What the user typed, made comparable with callsigns: upper case, no spaces or dashes. */
export function normalizeQuery(q: string): string {
  return q.toUpperCase().replace(/[\s-]/g, '')
}

/** Whether `f` matches a search: an IATA flight number (AC871), an ICAO callsign or its
 * start (ACA871, ACA), or an ICAO24 address (C07C7B). */
export function matchesFlight(f: Flight, query: string): boolean {
  const q = normalizeQuery(query)
  if (!q) return false
  const callsign = f.callsign.toUpperCase()
  if (callsign.startsWith(q) || f.icao24.toUpperCase() === q) return true
  const iata = IATA_FLIGHT.exec(q)
  const icao = iata ? IATA_TO_ICAO[iata[1] ?? ''] : undefined
  return icao !== undefined && trimNumber(callsign) === trimNumber(`${icao}${iata?.[2]}`)
}

/** Flights matching any of `queries` (see matchesFlight); all flights when there are none. */
export function filterFlights(flights: readonly Flight[], queries: readonly string[]): Flight[] {
  if (queries.length === 0) return [...flights]
  return flights.filter((f) => queries.some((q) => matchesFlight(f, q)))
}

export function formatFeet(m: number | null): string {
  return m === null ? '—' : `${formatNumber(Math.round((m * FEET_PER_M) / 25) * 25, 0)} ft`
}

export function formatKnots(ms: number | null): string {
  return ms === null ? '—' : `${formatNumber(ms * KNOTS_PER_MS, 0)} kt`
}

export function formatClimb(ms: number | null): string {
  return ms === null ? '—' : `${formatSigned(Math.round((ms * FPM_PER_MS) / 10) * 10, 0)} ft/min`
}

export function formatHeading(deg: number | null): string {
  return deg === null ? '—' : `${formatNumber(Math.round(deg) % 360, 0).padStart(3, '0')}°`
}

/** Squawk codes that mean an emergency: hijack, radio failure, general emergency. */
export const EMERGENCY_SQUAWKS = new Set(['7500', '7600', '7700'])

const CATEGORIES: Record<number, string> = {
  2: 'Light',
  3: 'Small',
  4: 'Large',
  5: 'High-vortex large',
  6: 'Heavy',
  7: 'High performance',
  8: 'Rotorcraft',
  9: 'Glider',
  10: 'Lighter than air',
  11: 'Parachutist',
  12: 'Ultralight',
  14: 'Drone',
  15: 'Space vehicle',
  16: 'Emergency vehicle',
  17: 'Service vehicle',
}

export function categoryLabel(c: number | null): string {
  return (c !== null && CATEGORIES[c]) || '—'
}
