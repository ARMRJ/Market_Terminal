import { describe, expect, it } from 'vitest'
import {
  altitudeBand,
  creditCost,
  extrapolate,
  type Flight,
  filterFlights,
  formatClimb,
  formatFeet,
  formatHeading,
  formatKnots,
  MAX_EXTRAPOLATE_S,
  matchesFlight,
  roundView,
  wrapLon,
} from './flights'

function flight(over: Partial<Flight> = {}): Flight {
  return {
    icao24: 'c07c7b',
    callsign: 'ACA871',
    origin_country: 'Canada',
    lon: -73.5,
    lat: 45.5,
    baro_altitude: 10_000,
    geo_altitude: null,
    on_ground: false,
    velocity: 250,
    true_track: 90,
    vertical_rate: 0,
    squawk: null,
    time_position: 1000,
    last_contact: 1000,
    category: null,
    ...over,
  }
}

describe('roundView / creditCost', () => {
  it('rounds outward to whole degrees and clamps latitude', () => {
    expect(roundView({ lamin: 45.2, lomin: -74.1, lamax: 90.5, lomax: -72.9 })).toEqual({
      lamin: 45,
      lomin: -75,
      lamax: 90,
      lomax: -72,
    })
  })

  it('prices by area like OpenSky', () => {
    expect(creditCost({ lamin: 0, lomin: 0, lamax: 5, lomax: 5 })).toBe(1)
    expect(creditCost({ lamin: 0, lomin: 0, lamax: 10, lomax: 10 })).toBe(2)
    expect(creditCost({ lamin: 0, lomin: 0, lamax: 20, lomax: 20 })).toBe(3)
    expect(creditCost({ lamin: 0, lomin: 0, lamax: 30, lomax: 30 })).toBe(4)
  })

  it('charges the world for views crossing the antimeridian', () => {
    expect(creditCost({ lamin: 0, lomin: 175, lamax: 2, lomax: 182 })).toBe(4)
    expect(creditCost({ lamin: 0, lomin: 535, lamax: 2, lomax: 537 })).toBe(1) // scrolled a full turn
  })
})

describe('extrapolate', () => {
  it('moves east along the track at ground speed', () => {
    const [lon, lat] = extrapolate(flight(), 1010) // 2.5 km east
    expect(lat).toBeCloseTo(45.5, 6)
    expect(lon - -73.5).toBeCloseTo(
      (2500 / (6_371_000 * Math.cos((45.5 * Math.PI) / 180))) * (180 / Math.PI),
      6,
    )
  })

  it('moves north for track 0', () => {
    const [lon, lat] = extrapolate(flight({ true_track: 0 }), 1010)
    expect(lon).toBeCloseTo(-73.5, 9)
    expect(lat).toBeGreaterThan(45.5)
  })

  it('caps how far ahead it goes', () => {
    const capped = extrapolate(flight(), 1000 + MAX_EXTRAPOLATE_S)
    expect(extrapolate(flight(), 1000 + 10 * MAX_EXTRAPOLATE_S)).toEqual(capped)
  })

  it('leaves planes on the ground, without speed, or reported in the future alone', () => {
    expect(extrapolate(flight({ on_ground: true }), 1010)).toEqual([-73.5, 45.5])
    expect(extrapolate(flight({ velocity: null }), 1010)).toEqual([-73.5, 45.5])
    expect(extrapolate(flight(), 990)).toEqual([-73.5, 45.5])
  })

  it('wraps across the antimeridian', () => {
    const [lon] = extrapolate(flight({ lon: 179.99, lat: 0 }), 1060)
    expect(lon).toBeLessThan(-179)
    expect(wrapLon(190)).toBe(-170)
    expect(wrapLon(-190)).toBe(170)
  })
})

describe('altitudeBand', () => {
  it('bands by feet, ground first', () => {
    expect(altitudeBand(flight({ on_ground: true }))).toBe('ground')
    expect(altitudeBand(flight({ baro_altitude: 1000 }))).toBe('low') // 3,281 ft
    expect(altitudeBand(flight({ baro_altitude: 4000 }))).toBe('mid')
    expect(altitudeBand(flight({ baro_altitude: 7000 }))).toBe('high')
    expect(altitudeBand(flight({ baro_altitude: 11_000 }))).toBe('cruise')
    expect(altitudeBand(flight({ baro_altitude: null, geo_altitude: 11_000 }))).toBe('cruise')
  })
})

describe('filterFlights', () => {
  const list = [
    flight(),
    flight({ icao24: 'c05f02', callsign: 'WJA1234' }),
    flight({ icao24: 'abc123', callsign: '' }),
  ]

  it('keeps all without prefixes', () => {
    expect(filterFlights(list, [])).toHaveLength(3)
  })

  it('matches callsign prefixes and ICAO24 addresses, any case', () => {
    expect(filterFlights(list, ['aca']).map((f) => f.callsign)).toEqual(['ACA871'])
    expect(filterFlights(list, ['WJA', 'ABC123']).map((f) => f.icao24)).toEqual([
      'c05f02',
      'abc123',
    ])
  })
})

describe('formatting', () => {
  it('converts to aviation units', () => {
    expect(formatFeet(10_668)).toBe('35,000 ft')
    expect(formatKnots(250)).toBe('486 kt')
    expect(formatClimb(5.08)).toBe('+1,000 ft/min')
    expect(formatClimb(-5.08)).toBe('−1,000 ft/min')
    expect(formatHeading(5)).toBe('005°')
    expect(formatHeading(359.7)).toBe('000°')
    expect(formatFeet(null)).toBe('—')
  })
})

describe('matchesFlight', () => {
  const aca = flight({ callsign: 'ACA871', icao24: 'c07c7b' })

  it('finds a flight by IATA flight number, any spacing or case', () => {
    expect(matchesFlight(aca, 'AC871')).toBe(true)
    expect(matchesFlight(aca, 'ac 871')).toBe(true)
    expect(matchesFlight(aca, 'AC-871')).toBe(true)
    expect(matchesFlight(aca, 'AC87')).toBe(false)
    expect(matchesFlight(aca, 'WS871')).toBe(false)
  })

  it('handles airline codes with digits and zero-padded callsigns', () => {
    expect(matchesFlight(flight({ callsign: 'EZY8401' }), 'U28401')).toBe(true)
    expect(matchesFlight(flight({ callsign: 'JBU123' }), 'B6 123')).toBe(true)
    expect(matchesFlight(flight({ callsign: 'BAW0049' }), 'BA49')).toBe(true)
  })

  it('also finds by ICAO callsign, its prefix, or ICAO24 address', () => {
    expect(matchesFlight(aca, 'ACA871')).toBe(true)
    expect(matchesFlight(aca, 'ACA')).toBe(true)
    expect(matchesFlight(aca, 'C07C7B')).toBe(true)
    expect(matchesFlight(aca, '')).toBe(false)
  })

  it('filters by flight numbers given as arguments', () => {
    const list = [aca, flight({ icao24: 'c05f02', callsign: 'WJA1234' })]
    expect(filterFlights(list, ['WS1234']).map((f) => f.callsign)).toEqual(['WJA1234'])
  })
})
