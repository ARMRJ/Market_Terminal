import { AlertTriangle, Pause, Plane, Play, Search, X } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { api, errorMessage } from '@/api/client'
import { altitudeLegend, createFlightMap, type FlightMap } from '@/charts/flightMap'
import { readChartTheme } from '@/charts/theme'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/utils'
import { formatNumber } from '../mon/watchlist'
import { usePanelValue } from '../panelState'
import { registerScreen, type ScreenProps } from '../registry'
import {
  categoryLabel,
  creditCost,
  EMERGENCY_SQUAWKS,
  type Flight,
  filterFlights,
  formatClimb,
  formatFeet,
  formatHeading,
  formatKnots,
  matchesFlight,
  roundView,
  type View,
} from './flights'
import { RadarLegend } from './RadarLegend'
import { RouteSection, useFlightRoute } from './RouteSection'
import { isStale, type RadarMode, radarMode, radarTileUrl } from './radar'
import { useFlights } from './useFlights'
import { useRadar } from './useRadar'

const RADAR_MODES = [
  { value: 'off', label: 'Off', title: 'No radar' },
  { value: 'rain', label: 'Rain', title: 'Radar as rain rate, mm/h (North America)' },
  { value: 'snow', label: 'Snow', title: 'Radar as snowfall rate, cm/h (North America)' },
] as const

const POLLS = [
  { value: '5', label: '5s', title: 'Needs an OpenSky API client (MT_OPENSKY_CLIENT_ID)' },
  { value: '10', label: '10s' },
  { value: '30', label: '30s' },
  { value: '60', label: '60s' },
] as const
type Poll = (typeof POLLS)[number]['value']

/** Wait this long after the map stops moving before asking for its area. */
const VIEW_DEBOUNCE_MS = 400

function clock(unixS: number | null | undefined): string {
  if (!unixS) return '—'
  return new Date(unixS * 1000).toLocaleTimeString('en-CA', { hour12: false })
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex items-baseline gap-1">
      <span className="text-2xs uppercase tracking-wider text-fg-subtle">{label}</span>
      <span className="num text-2xs text-fg">{children}</span>
    </span>
  )
}

function Row({ label, children, tone }: { label: string; children: ReactNode; tone?: 'down' }) {
  return (
    <>
      <dt className="text-fg-subtle">{label}</dt>
      <dd className={cn('num text-right text-fg', tone === 'down' && 'text-down')}>{children}</dd>
    </>
  )
}

function Details({ flight, live, onClose }: { flight: Flight; live: boolean; onClose(): void }) {
  const emergency = flight.squawk !== null && EMERGENCY_SQUAWKS.has(flight.squawk)
  const ago = Math.max(0, Math.round(Date.now() / 1000 - flight.last_contact))
  const model = useFlightRoute(flight.callsign, flight.icao24).data?.aircraft_model
  return (
    <aside className="absolute right-2 top-2 z-10 max-h-[calc(100%-1rem)] w-72 overflow-y-auto rounded-sm border border-border-strong bg-surface-2/95 p-3 shadow-lg shadow-black/30 backdrop-blur-sm">
      <header className="mb-2 flex items-start gap-2">
        <Plane size={14} className="mt-0.5 shrink-0 text-accent" />
        <div className="min-w-0">
          <p className="num truncate text-sm font-semibold text-fg">{flight.callsign || '—'}</p>
          <p className="truncate text-2xs text-fg-muted">
            <span className="num">{flight.icao24}</span> · {flight.origin_country}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close details"
          onClick={onClose}
          className="ml-auto grid size-5 shrink-0 place-items-center rounded-sm text-fg-subtle hover:bg-surface-3 hover:text-fg"
        >
          <X size={12} />
        </button>
      </header>
      {!live && (
        <p className="mb-2 text-2xs text-fg-subtle">Out of view or filtered: last known state</p>
      )}
      <div className="mb-2 border-b border-border pb-2">
        <RouteSection flight={flight} />
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-2xs">
        <Row label="Altitude">
          {flight.on_ground ? 'On ground' : formatFeet(flight.baro_altitude)}
        </Row>
        <Row label="GPS alt.">{formatFeet(flight.geo_altitude)}</Row>
        <Row label="Speed">{formatKnots(flight.velocity)}</Row>
        <Row label="Track">{formatHeading(flight.true_track)}</Row>
        <Row label="Vertical">{formatClimb(flight.vertical_rate)}</Row>
        <Row label="Squawk" tone={emergency ? 'down' : undefined}>
          {flight.squawk ?? '—'}
          {emergency && ' EMERGENCY'}
        </Row>
        <Row label="Type">{model ?? categoryLabel(flight.category)}</Row>
        <Row label="Position">
          {formatNumber(flight.lat, 3)}, {formatNumber(flight.lon, 3)}
        </Row>
        <Row label="Last seen">{ago}s ago</Row>
      </dl>
    </aside>
  )
}

/** Finds a flight by number (AC871), callsign (ACA871) or ICAO24 address. */
function FlightSearch({ onSearch }: { onSearch(query: string): Promise<string | null> }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!text.trim() || busy) return
        setBusy(true)
        setMessage(await onSearch(text.trim()))
        setBusy(false)
      }}
    >
      {message && (
        <span className="max-w-72 truncate text-2xs text-fg-muted" title={message}>
          {message}
        </span>
      )}
      <label className="flex h-6 items-center gap-1 rounded-sm border border-border px-1.5 focus-within:border-accent">
        <Search
          size={11}
          className={cn('shrink-0 text-fg-subtle', busy && 'animate-pulse text-accent')}
        />
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setMessage(null)
          }}
          onKeyDown={(e) => {
            e.stopPropagation() // typing here must not open the command bar
            if (e.key === 'Escape') {
              setText('')
              setMessage(null)
            }
          }}
          placeholder="Flight AC871"
          aria-label="Find a flight by number, callsign or ICAO24 address"
          title="Flight number (AC871), callsign (ACA871) or ICAO24 address. Not in view: one worldwide lookup, 4 credits."
          className="num h-full w-28 bg-transparent text-2xs uppercase text-fg outline-none placeholder:normal-case placeholder:text-fg-subtle"
        />
      </label>
    </form>
  )
}

function FlyScreen(props: ScreenProps) {
  const { args } = props
  const theme = useMemo(() => readChartTheme(), [])
  const legend = useMemo(() => altitudeLegend(theme), [theme])
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<FlightMap | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [poll, setPoll] = useState<Poll>('10')
  const [selected, setSelected] = useState<string | null>(null)
  const [basemapError, setBasemapError] = useState<string | null>(null)
  const [savedRadar, setSavedRadar] = usePanelValue<string>(props, 'radar', 'off')
  const mode = radarMode(savedRadar)
  const [playing, setPlaying] = useState(false)
  const [tileError, setTileError] = useState(false)
  const radar = useRadar(mode, playing)
  const lastSeen = useRef<Flight | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    let debounce: ReturnType<typeof setTimeout> | undefined
    const map = createFlightMap(el, theme, {
      onSelect: setSelected,
      onView: (v) => {
        clearTimeout(debounce)
        debounce = setTimeout(() => {
          const next = roundView(v)
          setView((prev) =>
            prev &&
            prev.lamin === next.lamin &&
            prev.lomin === next.lomin &&
            prev.lamax === next.lamax &&
            prev.lomax === next.lomax
              ? prev
              : next,
          )
        }, VIEW_DEBOUNCE_MS)
      },
      onBasemapError: setBasemapError,
      onRadarError: () => setTileError(true),
    })
    mapRef.current = map
    return () => {
      clearTimeout(debounce)
      map.destroy()
      mapRef.current = null
    }
  }, [theme])

  // The API says how often it's worth asking (10 s anonymous, 5 s with an OpenSky client).
  const [floor, setFloor] = useState(10)
  const query = useFlights(view, Math.max(Number(poll), floor) * 1000)
  const data = query.data
  useEffect(() => {
    if (data?.min_interval) setFloor(data.min_interval)
  }, [data?.min_interval])

  const all = data?.flights ?? []
  // The selected flight always shows, even when the filter would hide it (found by search).
  const shown = useMemo(() => {
    const kept = filterFlights(all, args)
    const pick = selected ? all.find((f) => f.icao24 === selected) : undefined
    return pick && !kept.includes(pick) ? [...kept, pick] : kept
  }, [all, args, selected])

  useEffect(() => {
    mapRef.current?.setFlights(shown)
  }, [shown])
  useEffect(() => {
    mapRef.current?.select(selected)
  }, [selected])

  const radarFrames = radar.frames.join()
  const radarZoom = radar.data?.max_zoom ?? 0
  useEffect(() => {
    if (mode === 'off' || !radarFrames || radar.current === undefined) {
      mapRef.current?.setRadar(null)
      return
    }
    const address = (frame: number) => radarTileUrl(window.location.origin, mode, frame)
    mapRef.current?.setRadar({
      tiles: radarFrames.split(',').map((f) => address(Number(f))),
      current: address(radar.current),
      maxZoom: radarZoom,
    })
  }, [mode, radarFrames, radar.current, radarZoom])
  // A missed tile is worth a warning until the next image or mode change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are the triggers
  useEffect(() => setTileError(false), [mode, radar.data?.frames.at(-1)])

  /** Select and fly to the flight matching `query`: from the loaded area first, else from
   * one worldwide request. Returns a message for the user, or null when found. */
  async function locate(query: string): Promise<string | null> {
    const show = (f: Flight) => {
      lastSeen.current = f
      setSelected(f.icao24)
      mapRef.current?.focus(f.lon, f.lat)
      return null
    }
    const near = all.find((f) => matchesFlight(f, query))
    if (near) return show(near)
    const { data: world, error } = await api.GET('/api/flights', { params: { query: {} } })
    if (error || !world) return errorMessage(error, 'Search failed')
    const found = world.flights.find((f) => matchesFlight(f, query))
    if (found) return show(found)
    if (world.error) return world.error
    return `${query.toUpperCase()} not found: not airborne, or not reporting a callsign`
  }

  const current = selected ? shown.find((f) => f.icao24 === selected) : undefined
  if (current) lastSeen.current = current
  const detail =
    current ?? (selected && lastSeen.current?.icao24 === selected ? lastSeen.current : null)

  const error = data?.error ?? (query.error ? query.error.message : null)
  const waiting = data?.retry_after
    ? `retry in ${formatNumber(Math.ceil(data.retry_after / 60), 0)} min`
    : null

  const radarError =
    mode === 'off' ? null : (radar.error ?? (tileError ? 'some radar tiles could not load' : null))
  const newest = radar.data?.frames.at(-1)
  const radarStale = newest !== undefined && isStale(newest, Date.now() / 1000)

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      <div className="flex h-8 min-w-0 shrink-0 items-center gap-4 overflow-hidden whitespace-nowrap border-b border-border px-2">
        <Stat label="Shown">
          {formatNumber(shown.length, 0)}
          {args.length > 0 && (
            <span className="text-fg-subtle"> / {formatNumber(all.length, 0)}</span>
          )}
        </Stat>
        <Stat label="As of">{clock(data?.time)}</Stat>
        <Stat label="Credits">
          {data?.credits_remaining == null ? '—' : formatNumber(data.credits_remaining, 0)}
          {view && <span className="text-fg-subtle"> · {creditCost(view)}/req</span>}
        </Stat>
        <div className="flex items-center gap-2" title="Altitude, feet">
          {legend.map((b) => (
            <span key={b.label} className="flex items-center gap-1 text-2xs text-fg-muted">
              <span className="size-2 rounded-full" style={{ background: b.color }} />
              <span className="num">{b.label}</span>
            </span>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-2xs uppercase tracking-wider text-fg-subtle">Radar</span>
          <Segmented<RadarMode>
            label="Radar"
            options={RADAR_MODES}
            value={mode}
            onChange={setSavedRadar}
          />
          {mode !== 'off' && (
            <>
              <button
                type="button"
                aria-label={playing ? 'Stop radar loop' : 'Play the last hour of radar'}
                title={playing ? 'Stop' : 'Play the last hour'}
                onClick={() => setPlaying(!playing)}
                className="grid size-5 place-items-center rounded-sm text-fg-muted hover:bg-surface-3 hover:text-fg"
              >
                {playing ? <Pause size={11} /> : <Play size={11} />}
              </button>
              <span
                className={cn('num text-2xs', radarStale ? 'text-warn' : 'text-fg')}
                title={radarStale ? 'The newest radar image is over 30 minutes old' : 'Image time'}
              >
                {clock(radar.current).slice(0, 5)}
                {radarStale && ' old'}
              </span>
            </>
          )}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <FlightSearch onSearch={locate} />
          {query.isFetching && <span className="size-1.5 animate-pulse rounded-full bg-accent" />}
          <Segmented<Poll>
            label="Refresh interval"
            options={POLLS.map((p) => ({ ...p, disabled: Number(p.value) < floor }))}
            value={poll}
            onChange={setPoll}
          />
        </div>
      </div>
      {(error || basemapError || radarError) && (
        <p className="flex shrink-0 items-center gap-1.5 border-b border-border bg-surface-2 px-2 py-1 text-2xs text-fg-muted">
          <AlertTriangle size={12} className="shrink-0 text-down" />
          <span className="truncate">
            {[
              error,
              waiting,
              basemapError && `Map: ${basemapError}`,
              radarError && `Radar: ${radarError}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </p>
      )}
      <div className="relative min-h-0 flex-1">
        {/* MapLibre's own CSS makes its container position: relative (beating Tailwind's
            layered utilities), so the container fills a positioned wrapper instead. */}
        <div className="absolute inset-0">
          <div ref={containerRef} className="h-full w-full" />
        </div>
        {detail && (
          <Details flight={detail} live={detail === current} onClose={() => setSelected(null)} />
        )}
        {mode !== 'off' && <RadarLegend kind={mode} />}
        <span className="pointer-events-none absolute bottom-1 left-2 text-2xs text-fg-subtle">
          {data?.source ?? 'OpenSky Network'}
          {mode !== 'off' && radar.data && ` · Radar: ${radar.data.source}`}
        </span>
      </div>
    </div>
  )
}

registerScreen({
  mnemonic: 'FLY',
  title: 'Flight map',
  description: 'Live aircraft positions on a map; arguments filter by callsign prefix (ACA FLY)',
  component: FlyScreen,
})
