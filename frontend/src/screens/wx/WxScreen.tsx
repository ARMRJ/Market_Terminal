import { AlertTriangle, MapPin, Search } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { inRadarArea, modeForTemperature, radarMode } from '@/radar/radar'
import { usePanelValue } from '../panelState'
import { registerScreen, type ScreenProps } from '../registry'
import { ConditionIcon } from './ConditionIcon'
import { RadarPanel } from './RadarPanel'
import { usePlaces, useWeather } from './useWeather'
import {
  type Alerts,
  alertsMessage,
  type Current,
  clockAt,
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
  type Weather,
  weekdayAt,
} from './weather'

const NOTHING_SAVED: Record<string, unknown> = {}

function PlaceSearch({ value, onSearch }: { value: string; onSearch(text: string): void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (text.trim().length >= 2) onSearch(text)
      }}
    >
      <label className="field flex h-6 items-center gap-1 px-1.5">
        <Search size={11} className="shrink-0 text-fg-muted" />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()} // typing here must not open the command bar
          placeholder="Montreal"
          aria-label="Find a place"
          title="A town, or a town and its region: London, Ontario"
          className="h-full w-44 bg-transparent text-2xs uppercase text-fg outline-none placeholder:normal-case"
        />
      </label>
    </form>
  )
}

/** A value; underlined with dots when it fills a gap in the row's own source. */
function Value({
  row,
  fields,
  weather,
  children,
}: {
  row: { filled: string[] }
  fields: string[]
  weather: Weather
  children: ReactNode
}) {
  if (!fields.some((f) => isFilled(row, f))) return children
  return (
    <span
      title={`From ${weather.fallback_source}`}
      className="underline decoration-fg-subtle decoration-dotted underline-offset-2"
    >
      {children}
    </span>
  )
}

const WIND = ['wind_speed', 'wind_gust', 'wind_direction']

function Now({ now, weather, place }: { now: Current; weather: Weather; place: Place }) {
  const observed = now.source === weather.official_source
  const items: [string, string[], string][] = [
    ['Feels like', ['feels_like'], formatValue(now.feels_like, 0, '°')],
    ['Wind km/h', WIND, formatWind(now)],
    ['Humidity', ['humidity'], formatValue(now.humidity, 0, '%')],
    ['Dew point', ['dew_point'], formatValue(now.dew_point, 0, '°')],
    ['Pressure', ['pressure'], formatValue(now.pressure, 0, ' hPa')],
    ['Visibility', ['visibility'], formatValue(now.visibility, 1, ' km')],
    ['UV', ['uv'], formatValue(now.uv, 0)],
  ]
  return (
    <section className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-border px-3 py-2">
      <div className="flex items-baseline gap-3">
        <span className="num text-2xl text-fg">
          <Value row={now} fields={['temperature']} weather={weather}>
            {formatValue(now.temperature, 1, '°')}
          </Value>
        </span>
        <div>
          <p className="text-fg">
            <Value row={now} fields={['condition']} weather={weather}>
              {now.condition ?? '—'}
            </Value>
          </p>
          <p className="text-2xs text-fg-subtle">
            {observed ? 'Observed' : 'Model estimate, not observed'}{' '}
            <span className="num">{clockAt(now.time, place.timezone)}</span>
            {observed &&
              weather.site &&
              ` · ${weather.site}, ${formatValue(weather.site_distance_km, 0, ' km')} away`}
          </p>
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-1">
        {items.map(([label, fields, text]) => (
          <div key={label}>
            <dt className="text-2xs text-fg-subtle">{label}</dt>
            <dd className="num text-fg">
              <Value row={now} fields={fields} weather={weather}>
                {text}
              </Value>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function AlertStrip({ alerts, timezone }: { alerts: Alerts; timezone: string }) {
  const message = alertsMessage(alerts, timezone)
  return (
    <section className="border-b border-border">
      {alerts.alerts.map((a) => (
        <details
          key={`${a.title}${a.text}`}
          className="border-l-2 border-warn bg-surface-2 px-3 py-1.5"
        >
          <summary className="flex cursor-default items-center gap-2">
            <AlertTriangle size={12} className="shrink-0 text-warn" />
            <span className="font-medium text-fg first-letter:uppercase">{a.title}</span>
            <span className="truncate text-2xs text-fg-muted">
              {[
                a.area,
                a.expires &&
                  `until ${weekdayAt(a.expires, timezone)} ${clockAt(a.expires, timezone)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </summary>
          <p className="mt-1 max-w-3xl select-text whitespace-pre-line text-2xs text-fg-muted">
            {a.text}
          </p>
        </details>
      ))}
      {message && (
        <p className={cn('px-3 py-1 text-2xs', alerts.error ? 'text-warn' : 'text-fg-subtle')}>
          {message}
        </p>
      )}
    </section>
  )
}

function Head({ columns }: { columns: string[] }) {
  return (
    <thead className="sticky top-0 bg-surface text-2xs text-fg-subtle">
      <tr>
        {columns.map((c, i) => (
          <th
            key={c}
            className={cn(
              'px-2 py-1 font-normal',
              i === 0 || c === 'Conditions' ? 'text-left' : 'text-right',
            )}
          >
            {c}
          </th>
        ))}
      </tr>
    </thead>
  )
}

const cell = 'num whitespace-nowrap px-2 py-0.5 text-right'
const rowClass = 'border-t border-border hover:bg-surface-2'

function Hours({ weather, place }: { weather: Weather; place: Place }) {
  return (
    <table className="w-full border-collapse text-2xs text-fg" aria-label="Next 48 hours">
      <Head columns={['Hour', 'Conditions', '°C', 'Feels', 'Precip', 'mm', 'Wind', 'UV', 'Src']} />
      <tbody>
        {weather.hours.map((h) => {
          const value = (fields: string[], text: string) => (
            <Value row={h} fields={fields} weather={weather}>
              {text}
            </Value>
          )
          return (
            <tr key={h.time} className={rowClass}>
              <td className="num whitespace-nowrap px-2 py-0.5 text-fg-muted">
                {weekdayAt(h.time, place.timezone)} {clockAt(h.time, place.timezone)}
              </td>
              <td className="max-w-48 truncate px-2" title={h.condition ?? undefined}>
                <ConditionIcon
                  condition={h.condition}
                  night={isNight(h.time, weather.days, place.timezone)}
                />
                {value(['condition'], h.condition ?? '—')}
              </td>
              <td className={cell}>{value(['temperature'], formatValue(h.temperature))}</td>
              <td className={cell}>{value(['feels_like'], formatValue(h.feels_like))}</td>
              <td className={cell}>
                {value(['precip_chance'], formatValue(h.precip_chance, 0, '%'))}
              </td>
              <td className={cell}>{value(['precip_mm'], formatValue(h.precip_mm, 1))}</td>
              <td className={cell}>{value(WIND, formatWind(h))}</td>
              <td className={cell}>{value(['uv'], formatValue(h.uv))}</td>
              <td className={cn(cell, 'text-fg-subtle')}>{sourceTag(h.source, weather)}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function Days({ weather, place }: { weather: Weather; place: Place }) {
  return (
    <table className="w-full border-collapse text-2xs text-fg" aria-label="Next 14 days">
      <Head
        columns={['Day', 'Conditions', 'High', 'Low', 'Precip', 'mm', 'Gust', 'UV', 'Sun', 'Src']}
      />
      <tbody>
        {weather.days.map((d) => {
          const value = (fields: string[], text: string) => (
            <Value row={d} fields={fields} weather={weather}>
              {text}
            </Value>
          )
          const words = [d.summary, d.night_summary && `Night: ${d.night_summary}`]
            .filter(Boolean)
            .join('\n')
          return (
            <tr key={d.date} className={rowClass}>
              <td className="num whitespace-nowrap px-2 py-0.5 text-fg-muted">
                {formatDay(d.date)}
              </td>
              <td className="max-w-56 truncate px-2" title={words || undefined}>
                <ConditionIcon condition={d.condition} night={isNightOnly(d)} />
                {value(['condition'], d.condition ?? '—')}
              </td>
              <td className={cell}>{value(['high'], formatValue(d.high))}</td>
              <td className={cell}>{value(['low'], formatValue(d.low))}</td>
              <td className={cell}>
                {value(['precip_chance'], formatValue(d.precip_chance, 0, '%'))}
              </td>
              <td className={cell}>{value(['precip_mm'], formatValue(d.precip_mm, 1))}</td>
              <td className={cell}>{value(['wind_gust'], formatValue(d.wind_gust))}</td>
              <td className={cell}>{value(['uv'], formatValue(d.uv))}</td>
              <td className={cn(cell, 'text-fg-muted')}>
                {value(
                  ['sunrise', 'sunset'],
                  d.sunrise && d.sunset
                    ? `${clockAt(d.sunrise, place.timezone)}–${clockAt(d.sunset, place.timezone)}`
                    : '—',
                )}
              </td>
              <td className={cn(cell, 'text-fg-subtle')}>{sourceTag(d.source, weather)}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function Picker({ places, onPick }: { places: Place[]; onPick(p: Place): void }) {
  return (
    <div className="m-auto w-96 max-w-full p-3">
      <p className="mb-2 text-2xs text-fg-subtle">Which one?</p>
      <ul>
        {places.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => onPick(p)}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-fg hover:bg-surface-2"
            >
              <MapPin size={12} className="shrink-0 text-fg-subtle" />
              <span className="truncate">{placeLabel(p)}</span>
              <span className="num ml-auto shrink-0 text-2xs text-fg-subtle">
                {p.lat.toFixed(2)}, {p.lon.toFixed(2)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function WxScreen(props: ScreenProps) {
  const query = placeQuery(props.args)
  // Until the user picks one, the radar follows the temperature: rain or snow.
  const [savedRadar, setSavedRadar] = usePanelValue<string>(props, 'radar', 'auto')
  const [saved, setSaved] = usePanelValue(props, 'place', NOTHING_SAVED)
  const picked = savedPlace(saved, query)
  const search = usePlaces(query, picked === null)
  const found = search.data ?? []
  const place = picked ?? (found.length === 1 ? (found[0] ?? null) : null)
  const { data: weather, error } = useWeather(place)
  const problems = weather
    ? [...weather.errors, ...weather.notes, ...(error ? [error.message] : [])]
    : []

  let body: ReactNode
  if (!query) {
    body = <p className="m-auto text-fg-subtle">Type a place above, or MONTREAL WX</p>
  } else if (!place) {
    body = search.isError ? (
      <p className="m-auto text-down">{search.error.message}</p>
    ) : search.isPending && query.length >= 2 ? (
      <p className="m-auto text-fg-subtle">Searching…</p>
    ) : found.length === 0 ? (
      <p className="m-auto text-fg-subtle">No place found for “{query}”</p>
    ) : (
      <Picker places={found} onPick={(p) => setSaved({ query, place: p })} />
    )
  } else if (!weather) {
    body = (
      <p className={cn('m-auto', error ? 'text-down' : 'text-fg-subtle')}>
        {error?.message ?? 'Loading…'}
      </p>
    )
  } else {
    body = (
      <div className="min-h-0 flex-1 overflow-auto">
        <AlertStrip alerts={weather.alerts} timezone={place.timezone} />
        {weather.current ? (
          <Now now={weather.current} weather={weather} place={place} />
        ) : (
          <p className="border-b border-border px-3 py-2 text-fg-subtle">No current conditions</p>
        )}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,520px),1fr))] items-start gap-x-4">
          <Hours weather={weather} place={place} />
          <div>
            {inRadarArea(place) ? (
              <RadarPanel
                place={place}
                mode={
                  savedRadar === 'auto'
                    ? modeForTemperature(weather.current?.temperature)
                    : radarMode(savedRadar)
                }
                onMode={setSavedRadar}
              />
            ) : (
              <p className="border-b border-border px-2 py-1 text-2xs text-fg-subtle">
                Radar is only available for Canada and the continental US
              </p>
            )}
            <Days weather={weather} place={place} />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center gap-3 border-b border-border px-2">
        <PlaceSearch value={query} onSearch={(text) => props.setArgs(queryArgs(text))} />
        {place && <span className="truncate text-fg">{placeLabel(place)}</span>}
        {picked && (
          <button
            type="button"
            onClick={() => setSaved({})}
            className="text-2xs text-fg-subtle hover:text-fg"
          >
            Change
          </button>
        )}
        {place && <span className="ml-auto text-2xs text-fg-subtle">Local time there</span>}
      </div>
      {problems.length > 0 && (
        <p className="flex shrink-0 items-center gap-1.5 border-b border-border bg-surface-2 px-2 py-1 text-2xs text-fg-muted">
          <AlertTriangle size={12} className="shrink-0 text-warn" />
          <span className="truncate" title={problems.join('\n')}>
            {problems.join(' · ')}
          </span>
        </p>
      )}
      {body}
      {weather && place && (
        <footer className="shrink-0 border-t border-border px-2 py-1 text-2xs text-fg-subtle">
          {weather.alerts.covered && `ECCC: ${weather.official_source}`}
          {weather.alerts.covered && weather.issued && (
            <span className="num">
              {' '}
              (forecast issued {weekdayAt(weather.issued, place.timezone)}{' '}
              {clockAt(weather.issued, place.timezone)})
            </span>
          )}
          {weather.alerts.covered && ' · '}O-M: Open-Meteo.com, CC BY 4.0
          {weather.alerts.covered && (
            <>
              {' '}
              (<span className="underline decoration-dotted">dotted</span>: fills a gap)
            </>
          )}{' '}
          · Places: GeoNames
          {weather.fetched_at && (
            <span className="num"> · fetched {clockAt(weather.fetched_at, place.timezone)}</span>
          )}
        </footer>
      )}
    </div>
  )
}

registerScreen({
  mnemonic: 'WX',
  title: 'Weather',
  description: 'Conditions, radar, 48 hours, 14 days and alerts for a place, e.g. MONTREAL WX',
  component: WxScreen,
})
