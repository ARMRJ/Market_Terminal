/**
 * Departure and arrival for the FLY details card: which time to show (actual, estimated or
 * scheduled), its delay, progress along the route, and a speed-based arrival estimate when
 * no source gives one. Pure; tested in route.test.ts.
 */
import type { components } from '@/api/schema'
import type { Flight } from './flights'

export type FlightRoute = components['schemas']['FlightRouteResponse']
export type Leg = components['schemas']['LegInfo']
export type TimePoint = components['schemas']['TimePoint']
export type AirportInfo = components['schemas']['AirportInfo']

export type TimeKind = 'actual' | 'estimated' | 'scheduled'

export interface LegSummary {
  /** "Took off", "Departs", "Landed", "Arrives"... */
  label: string
  kind: TimeKind
  time: TimePoint
  /** Minutes late (negative: early) against the schedule, when both are known. */
  delayMin: number | null
}

function minutesBetween(a: TimePoint, b: TimePoint): number {
  return Math.round((Date.parse(a.utc) - Date.parse(b.utc)) / 60_000)
}

function summary(label: string, kind: TimeKind, time: TimePoint, leg: Leg): LegSummary {
  const delayMin =
    leg.scheduled && kind !== 'scheduled' ? minutesBetween(time, leg.scheduled) : null
  return { label, kind, time, delayMin }
}

/** Takeoff: actual wheels-off, else the gate departure (actual or estimated), else the plan. */
export function departureSummary(leg: Leg | null | undefined, nowMs: number): LegSummary | null {
  if (!leg) return null
  if (leg.runway) return summary('Took off', 'actual', leg.runway, leg)
  if (leg.revised) {
    const past = Date.parse(leg.revised.utc) <= nowMs
    return summary(past ? 'Departed' : 'Departs', past ? 'actual' : 'estimated', leg.revised, leg)
  }
  if (leg.scheduled) return summary('Scheduled', 'scheduled', leg.scheduled, leg)
  return null
}

/** Landing: actual touchdown, else the best estimate, else the plan. */
export function arrivalSummary(leg: Leg | null | undefined): LegSummary | null {
  if (!leg) return null
  if (leg.runway) return summary('Landed', 'actual', leg.runway, leg)
  const estimate = leg.predicted ?? leg.revised
  if (estimate) return summary('Arrives', 'estimated', estimate, leg)
  if (leg.scheduled) return summary('Scheduled', 'scheduled', leg.scheduled, leg)
  return null
}

/**
 * "18:31" in the airport's own time, from the source's local ISO string; falls back to the
 * airport's time zone, then the user's.
 */
export function airportClock(t: TimePoint, timezone?: string | null): string {
  const local = t.local?.match(/T(\d{2}:\d{2})/)?.[1]
  if (local) return local
  return formatInZone(new Date(t.utc), timezone)
}

export function formatInZone(d: Date, timezone?: string | null): string {
  const opts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: false }
  try {
    return d.toLocaleTimeString('en-CA', timezone ? { ...opts, timeZone: timezone } : opts)
  } catch {
    return d.toLocaleTimeString('en-CA', opts) // unknown time zone name
  }
}

/** "+12 min", "−5 min", "on time" (within a minute). */
export function formatDelay(min: number | null): string | null {
  if (min === null) return null
  if (Math.abs(min) <= 1) return 'on time'
  const abs = Math.abs(min)
  const text = abs >= 60 ? `${Math.floor(abs / 60)} h ${abs % 60} min` : `${abs} min`
  return `${min > 0 ? '+' : '−'}${text}`
}

const EARTH_RADIUS_M = 6_371_000

/** Great-circle distance in metres. */
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad
  const dLon = (lon2 - lon1) * rad
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)))
}

function located(
  a: AirportInfo | null | undefined,
): a is AirportInfo & { lat: number; lon: number } {
  return !!a && a.lat !== null && a.lon !== null
}

/** Share of the route flown, 0..1, from the distances to each airport. */
export function routeProgress(f: Flight, route: FlightRoute): number | null {
  const { origin, destination } = route
  if (!located(origin) || !located(destination)) return null
  const flown = distanceM(origin.lat, origin.lon, f.lat, f.lon)
  const left = distanceM(f.lat, f.lon, destination.lat, destination.lon)
  return flown + left > 0 ? flown / (flown + left) : null
}

/** Distance left to the destination, metres. */
export function remainingM(f: Flight, route: FlightRoute): number | null {
  const d = route.destination
  return located(d) ? distanceM(f.lat, f.lon, d.lat, d.lon) : null
}

/** Minimum ground speed for a speed-based estimate (m/s, about 100 kt): below it the plane is
 * taxiing, holding or climbing out slowly and the estimate would be nonsense. */
const MIN_ETA_SPEED = 50

/**
 * Arrival estimated from the distance left and the current ground speed. Rough: ignores
 * descent, approach and winds ahead; shown only when no source has an estimate.
 */
export function speedEta(f: Flight, route: FlightRoute, nowMs: number): Date | null {
  const left = remainingM(f, route)
  if (left === null || f.on_ground || !f.velocity || f.velocity < MIN_ETA_SPEED) return null
  return new Date(nowMs + (left / f.velocity) * 1000)
}

/** "1,234 km" for a distance in metres. */
export function formatKm(m: number | null): string {
  return m === null ? '—' : `${Math.round(m / 1000).toLocaleString('en-CA')} km`
}
