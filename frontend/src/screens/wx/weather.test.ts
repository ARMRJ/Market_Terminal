import { describe, expect, it } from 'vitest'
import {
  type Alerts,
  alertsMessage,
  clockAt,
  compass,
  conditionKind,
  formatDay,
  formatValue,
  formatWind,
  isFilled,
  isNight,
  isNightOnly,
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

describe('condition icons', () => {
  it.each([
    ['Clear', 'clear'],
    ['Sunny', 'clear'],
    ['Sunny. Wind up to 15 km/h.', 'clear'],
    ['Mainly clear', 'partly'],
    ['A mix of sun and cloud', 'partly'],
    ['Mainly cloudy', 'cloudy'],
    ['Overcast', 'cloudy'],
    ['Freezing fog', 'fog'],
    ['Light drizzle', 'drizzle'],
    ['Chance of showers', 'rain'],
    ['Heavy rain', 'heavy-rain'],
    ['Light freezing rain', 'ice'],
    ['Rain or snow', 'ice'],
    ['Chance of flurries or rain showers', 'ice'],
    ['Light snow showers', 'snow'],
    ['Chance of flurries', 'snow'],
    ['Thunderstorm with hail', 'thunder'],
    ['Something new', null],
    [null, null],
  ])('%s is %s', (text, kind) => {
    expect(conditionKind(text)).toBe(kind)
  })

  it('knows night from the sunrise and sunset of the place’s own date', () => {
    const days = [
      { date: '2026-12-24', sunrise: '2026-12-24T12:50:00Z', sunset: '2026-12-24T21:55:00Z' },
      { date: '2026-12-25', sunrise: null, sunset: null },
    ]
    const night = (iso: string) => isNight(iso, days, 'America/Toronto')
    expect(night('2026-12-24T12:00:00Z')).toBe(true)
    expect(night('2026-12-24T17:00:00Z')).toBe(false)
    expect(night('2026-12-25T02:00:00Z')).toBe(true) // still the 24th there
    expect(night('2026-12-25T17:00:00Z')).toBe(false)
  })

  it('treats a day with only its night left as night', () => {
    const tonight = { summary: null, night_summary: 'Clear. Low -12.', filled: [] }
    expect(isNightOnly(tonight)).toBe(true)
    expect(isNightOnly({ ...tonight, filled: ['condition'] })).toBe(false)
    expect(isNightOnly({ ...tonight, summary: 'Sunny.' })).toBe(false)
  })
})
