import { describe, expect, it } from 'vitest'
import type { Flight } from './flights'
import {
  airportClock,
  arrivalSummary,
  departureSummary,
  distanceM,
  type FlightRoute,
  formatDelay,
  routeProgress,
  speedEta,
} from './route'

const t = (utc: string, local: string | null = null) => ({ utc, local })
const leg = (over: object = {}) => ({
  scheduled: null,
  revised: null,
  runway: null,
  predicted: null,
  terminal: null,
  gate: null,
  ...over,
})
const NOW = Date.parse('2026-12-23T01:00:00Z')

const route: FlightRoute = {
  callsign: 'ACA871',
  source: 'adsbdb',
  origin: {
    icao: 'CYUL',
    iata: 'YUL',
    name: 'Montreal',
    city: 'Montreal',
    country: 'CA',
    lat: 45.47,
    lon: -73.74,
    timezone: null,
  },
  destination: {
    icao: 'LFPG',
    iata: 'CDG',
    name: 'Paris',
    city: 'Paris',
    country: 'FR',
    lat: 49.01,
    lon: 2.55,
    timezone: 'Europe/Paris',
  },
  flight_number: 'AC 871',
  airline: 'Air Canada',
  aircraft_model: null,
  registration: null,
  status: null,
  departure: null,
  arrival: null,
  times_available: false,
  error: null,
}

function flight(over: Partial<Flight> = {}): Flight {
  return {
    icao24: 'c07c7b',
    callsign: 'ACA871',
    origin_country: 'Canada',
    lon: -73.74,
    lat: 45.47,
    baro_altitude: 11_000,
    geo_altitude: null,
    on_ground: false,
    velocity: 250,
    true_track: 60,
    vertical_rate: 0,
    squawk: null,
    time_position: 0,
    last_contact: 0,
    category: null,
    ...over,
  }
}

describe('departureSummary', () => {
  it('prefers the actual takeoff, with its delay', () => {
    const s = departureSummary(
      leg({
        scheduled: t('2026-12-22T23:00Z'),
        revised: t('2026-12-22T23:12Z'),
        runway: t('2026-12-22T23:31Z'),
      }),
      NOW,
    )
    expect(s).toMatchObject({ label: 'Took off', kind: 'actual', delayMin: 31 })
  })

  it('uses the revised time, past or future', () => {
    expect(departureSummary(leg({ revised: t('2026-12-23T00:30Z') }), NOW)?.label).toBe('Departed')
    expect(departureSummary(leg({ revised: t('2026-12-23T02:00Z') }), NOW)).toMatchObject({
      label: 'Departs',
      kind: 'estimated',
      delayMin: null,
    })
  })

  it('falls back to the schedule, or nothing', () => {
    expect(departureSummary(leg({ scheduled: t('2026-12-22T23:00Z') }), NOW)?.kind).toBe(
      'scheduled',
    )
    expect(departureSummary(leg(), NOW)).toBeNull()
    expect(departureSummary(null, NOW)).toBeNull()
  })
})

describe('arrivalSummary', () => {
  it('landed beats predicted beats revised beats scheduled', () => {
    const sched = t('2026-12-23T06:10Z')
    expect(arrivalSummary(leg({ scheduled: sched, runway: t('2026-12-23T06:02Z') }))).toMatchObject(
      {
        label: 'Landed',
        delayMin: -8,
      },
    )
    expect(
      arrivalSummary(
        leg({
          scheduled: sched,
          predicted: t('2026-12-23T06:24Z'),
          revised: t('2026-12-23T06:00Z'),
        }),
      ),
    ).toMatchObject({ label: 'Arrives', kind: 'estimated', delayMin: 14 })
    expect(arrivalSummary(leg({ scheduled: sched }))?.kind).toBe('scheduled')
  })
})

describe('airportClock / formatDelay', () => {
  it('shows the airport local time from the source', () => {
    expect(airportClock(t('2026-12-23T06:10Z', '2026-12-23T07:10+01:00'))).toBe('07:10')
  })

  it('converts to the airport time zone when there is no local string', () => {
    expect(airportClock(t('2026-12-23T06:10Z'), 'Europe/Paris')).toBe('07:10')
    expect(airportClock(t('2026-12-23T06:10Z'), 'Not/AZone')).toMatch(/^\d{2}:\d{2}$/)
  })

  it('formats delays', () => {
    expect(formatDelay(12)).toBe('+12 min')
    expect(formatDelay(-5)).toBe('−5 min')
    expect(formatDelay(1)).toBe('on time')
    expect(formatDelay(95)).toBe('+1 h 35 min')
    expect(formatDelay(null)).toBeNull()
  })
})

describe('progress and speed-based ETA', () => {
  it('measures great-circle distance', () => {
    expect(distanceM(45.47, -73.74, 49.01, 2.55) / 1000).toBeCloseTo(5530, -2)
  })

  it('is 0 at the origin and near 1 at the destination', () => {
    expect(routeProgress(flight(), route)).toBeCloseTo(0, 3)
    expect(routeProgress(flight({ lat: 49, lon: 2.5 }), route)).toBeGreaterThan(0.99)
  })

  it('estimates arrival from distance left and ground speed', () => {
    const eta = speedEta(flight({ lat: 49, lon: 2.5 - 2.25 }), route, NOW) // ~165 km left
    expect(eta).not.toBeNull()
    const minutes = ((eta?.getTime() ?? 0) - NOW) / 60_000
    expect(minutes).toBeGreaterThan(10)
    expect(minutes).toBeLessThan(12)
  })

  it('gives no estimate on the ground, too slow, or without a destination', () => {
    expect(speedEta(flight({ on_ground: true }), route, NOW)).toBeNull()
    expect(speedEta(flight({ velocity: 20 }), route, NOW)).toBeNull()
    expect(speedEta(flight(), { ...route, destination: null }, NOW)).toBeNull()
  })
})
