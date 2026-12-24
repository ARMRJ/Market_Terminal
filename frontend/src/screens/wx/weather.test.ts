import { describe, expect, it } from 'vitest'
import {
  type Alerts,
  alertsMessage,
  clockAt,
  compass,
  formatDay,
  formatValue,
  formatWind,
  isFilled,
  type Place,
  placeLabel,
  placeQuery,
  queryArgs,
  savedPlace,
  sourceTag,
} from './weather'

const london: Place = {
  id: 6058560,
  name: 'London',
  region: 'Ontario',
  country: 'Canada',
  country_code: 'CA',
  lat: 42.98,
  lon: -81.23,
  timezone: 'America/Toronto',
}

describe('places', () => {
  it('joins the arguments into one name', () => {
    expect(placeQuery(['NEW', 'YORK'])).toBe('NEW YORK')
    expect(queryArgs('  new  york ')).toEqual(['NEW', 'YORK'])
  })

  it('restores a saved place only for the same query', () => {
    expect(savedPlace({ query: 'LONDON', place: london }, 'LONDON')).toEqual(london)
    expect(savedPlace({ query: 'LONDON', place: london }, 'PARIS')).toBeNull()
    expect(savedPlace({ query: 'LONDON', place: { name: 'x' } }, 'LONDON')).toBeNull()
    expect(savedPlace({}, '')).toBeNull()
  })

  it('labels places so they can be told apart', () => {
    expect(placeLabel(london)).toBe('London, Ontario, Canada')
    expect(placeLabel({ ...london, name: 'Singapore', region: null, country: 'Singapore' })).toBe(
      'Singapore, Singapore',
    )
  })
})

describe('sources', () => {
  it('marks values filled from the fallback', () => {
    expect(isFilled({ filled: ['uv'] }, 'uv')).toBe(true)
    expect(isFilled({ filled: [] }, 'uv')).toBe(false)
    expect(sourceTag('EC', { official_source: 'EC' })).toBe('ECCC')
    expect(sourceTag('Open-Meteo', { official_source: 'EC' })).toBe('O-M')
  })
})

describe('formatting', () => {
  it('formats numbers', () => {
    expect(formatValue(null)).toBe('—')
    expect(formatValue(-0.4)).toBe('0')
    expect(formatValue(14.6, 1, '°')).toBe('14.6°')
  })

  it('formats wind', () => {
    expect(compass(158)).toBe('SSE')
    expect(compass(355)).toBe('N')
    const wind = { wind_direction: 158, wind_speed: 49, wind_gust: 67 }
    expect(formatWind(wind)).toBe('SSE 49 G67')
    expect(formatWind({ ...wind, wind_gust: null, wind_direction: null })).toBe('49')
    expect(formatWind({ ...wind, wind_speed: 0 })).toBe('Calm')
  })

  it('uses the place’s clock and calendar', () => {
    expect(clockAt('2026-12-24T17:00:00Z', 'America/Toronto')).toBe('12:00')
    expect(clockAt('2026-12-24T05:00:00Z', 'America/Toronto')).toBe('00:00')
    expect(formatDay('2026-12-24')).toMatch(/^Thu\.? 24$/)
  })
})

describe('alerts', () => {
  const none: Alerts = {
    covered: true,
    alerts: [],
    fetched_at: '2026-12-24T17:00:00Z',
    error: null,
  }
  const zone = 'America/Toronto'

  it('never says "none" when it doesn’t know', () => {
    expect(alertsMessage(none, zone)).toBe('No alerts in force')
    expect(alertsMessage({ ...none, error: 'down', fetched_at: null }, zone)).toBe(
      'Alerts unavailable',
    )
    expect(alertsMessage({ ...none, error: 'down' }, zone)).toMatch(/unavailable.*12:00/)
    expect(alertsMessage({ ...none, covered: false }, zone)).toMatch(/only available for Canada/)
  })
})
