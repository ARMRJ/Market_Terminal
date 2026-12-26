/** Pure logic for WX: place arguments, formatting in the place's own time, source marks. */
import type { components } from '@/api/schema'

export type Place = components['schemas']['PlaceInfo']
export type Weather = components['schemas']['WeatherResponse']
export type Current = components['schemas']['CurrentWeather']
export type Hour = components['schemas']['HourWeather']
export type Day = components['schemas']['DayWeather']
export type Alerts = components['schemas']['AlertsInfo']

/** All arguments are one place: `NEW YORK WX`. */
export function placeQuery(args: readonly string[]): string {
  return args.join(' ').trim()
}

export function queryArgs(text: string): string[] {
  return text.trim().toUpperCase().split(/\s+/).filter(Boolean)
}

/** The place saved with the panel, if it was picked for this same query. */
export function savedPlace(saved: Record<string, unknown>, query: string): Place | null {
  const p = saved.place as Partial<Place> | undefined
  if (!query || saved.query !== query || !p) return null
  const valid =
    typeof p.name === 'string' &&
    typeof p.lat === 'number' &&
    typeof p.lon === 'number' &&
    typeof p.timezone === 'string' &&
    typeof p.country_code === 'string'
  return valid ? (p as Place) : null
}

export function placeLabel(p: Place): string {
  return [p.name, p.region !== p.name && p.region, p.country].filter(Boolean).join(', ')
}

/** Whether `field` of a row came from the fallback source while the row's own had none. */
export function isFilled(row: { filled: string[] }, field: string): boolean {
  return row.filled.includes(field)
}

/** Column label for a source: official or fallback. */
export function sourceTag(source: string, w: Pick<Weather, 'official_source'>): string {
  return source === w.official_source ? 'ECCC' : 'O-M'
}

export function formatValue(v: number | null, digits = 0, unit = ''): string {
  if (v === null) return '—'
  const text = v.toFixed(digits)
  return `${Number(text) === 0 ? (0).toFixed(digits) : text}${unit}` // no "-0"
}

const POINTS = 'N NNE NE ENE E ESE SE SSE S SSW SW WSW W WNW NW NNW'.split(' ')

export function compass(degrees: number | null): string {
  if (degrees === null) return ''
  return POINTS[Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16] ?? ''
}

/** `SSE 49 G67`: from, speed, gusts (km/h), as aviation writes it. */
export function formatWind(w: {
  wind_direction: number | null
  wind_speed: number | null
  wind_gust: number | null
}): string {
  if (w.wind_speed === null) return '—'
  if (Math.round(w.wind_speed) === 0) return 'Calm'
  const gust =
    w.wind_gust !== null && w.wind_gust > w.wind_speed ? `G${Math.round(w.wind_gust)}` : ''
  return [compass(w.wind_direction), Math.round(w.wind_speed), gust].filter(Boolean).join(' ')
}

/** Clock time at the place, 24 h. */
export function clockAt(iso: string | null, timezone: string): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString('en-CA', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
}

export function weekdayAt(iso: string, timezone: string): string {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: timezone, weekday: 'short' })
}

/** `Thu 24` for a calendar date, whatever zone this computer is in. */
export function formatDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  const weekday = d.toLocaleDateString('en-CA', { timeZone: 'UTC', weekday: 'short' })
  return `${weekday} ${d.getUTCDate()}`
}

/** What the alerts strip says when it lists nothing, or can't be trusted. Null: just list. */
export function alertsMessage(a: Alerts, timezone: string): string | null {
  if (!a.covered) return 'Alerts are only available for Canada'
  if (a.error) {
    return a.fetched_at
      ? `Alerts unavailable · last read ${weekdayAt(a.fetched_at, timezone)} ${clockAt(a.fetched_at, timezone)}`
      : 'Alerts unavailable'
  }
  return a.alerts.length === 0 ? 'No alerts in force' : null
}

export type ConditionKind =
  | 'clear'
  | 'partly'
  | 'cloudy'
  | 'fog'
  | 'haze'
  | 'wind'
  | 'drizzle'
  | 'rain'
  | 'heavy-rain'
  | 'snow'
  | 'ice'
  | 'thunder'
  | 'tornado'

/** First match wins, so the weather that matters most comes first. */
const KINDS: [RegExp, ConditionKind][] = [
  [/tornado|funnel|waterspout/, 'tornado'],
  [/thunder/, 'thunder'],
  [/hail|ice pellets|freezing (rain|drizzle)/, 'ice'],
  [/(snow|flurr).*(rain|drizzle|shower)|(rain|drizzle|shower).*(snow|flurr)/, 'ice'], // mixed
  [/snow|flurr|blizzard|ice crystals/, 'snow'],
  [/drizzle/, 'drizzle'],
  [/heavy (rain|shower)|downpour/, 'heavy-rain'],
  [/rain|shower/, 'rain'],
  [/fog|mist/, 'fog'],
  [/haze|smoke|dust|sand/, 'haze'],
  [
    /mainly (clear|sunny)|partly|mix of sun|few clouds|cloudy periods|clearing|increasing cloud/,
    'partly',
  ],
  [/cloud|overcast/, 'cloudy'],
  [/clear|sun/, 'clear'],
  [/wind|squall/, 'wind'],
]

/** The icon for a source's wording (ECCC's free text or our WMO labels). Null: not recognised. */
export function conditionKind(condition: string | null): ConditionKind | null {
  // "Snow showers" are snow, not snow mixed with showers.
  const text = (condition ?? '').toLowerCase().replaceAll('snow shower', 'snow')
  return KINDS.find(([pattern]) => pattern.test(text))?.[1] ?? null
}

/** Whether the sun is down at the place; day if its sunrise and sunset aren't known. */
export function isNight(
  iso: string,
  days: readonly Pick<Day, 'date' | 'sunrise' | 'sunset'>[],
  timezone: string,
): boolean {
  const date = new Date(iso).toLocaleDateString('en-CA', { timeZone: timezone })
  const day = days.find((d) => d.date === date)
  if (!day?.sunrise || !day.sunset) return false
  const time = Date.parse(iso)
  return time < Date.parse(day.sunrise) || time >= Date.parse(day.sunset)
}

/** Late in the day only tonight's forecast is left, so the row's condition is the night's. */
export function isNightOnly(d: Pick<Day, 'summary' | 'night_summary' | 'filled'>): boolean {
  return !d.summary && !!d.night_summary && !isFilled(d, 'condition')
}
