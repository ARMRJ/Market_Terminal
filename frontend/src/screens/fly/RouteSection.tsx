import { useQuery } from '@tanstack/react-query'
import { Plane } from 'lucide-react'
import { api, errorMessage } from '@/api/client'
import { cn } from '@/lib/utils'
import type { Flight } from './flights'
import {
  type AirportInfo,
  airportClock,
  arrivalSummary,
  departureSummary,
  type FlightRoute,
  formatDelay,
  formatInZone,
  formatKm,
  type Leg,
  type LegSummary,
  remainingM,
  routeProgress,
  speedEta,
} from './route'

/** Route and times of `callsign`, looked up once per 10 minutes (the backend caches too). */
export function useFlightRoute(callsign: string, icao24: string) {
  return useQuery({
    queryKey: ['flight-route', callsign],
    queryFn: async ({ signal }): Promise<FlightRoute> => {
      const { data, error } = await api.GET('/api/flights/route', {
        params: { query: { callsign, icao24 } },
        signal,
      })
      if (error || !data) throw new Error(errorMessage(error, 'Could not look up the route'))
      return data
    },
    enabled: callsign.length >= 2,
    staleTime: 10 * 60_000,
    refetchInterval: 10 * 60_000,
  })
}

/** Late by more than this shows in the "down" colour. */
const LATE_MIN = 15

function code(a: AirportInfo | null): string {
  return a?.iata ?? a?.icao ?? '—'
}

function place(a: AirportInfo | null): string {
  return a ? (a.city ?? a.name) : 'Unknown'
}

function Time({
  summary,
  leg,
  airport,
  align,
}: {
  summary: LegSummary | null
  leg: Leg | null
  airport: AirportInfo | null
  align: 'left' | 'right'
}) {
  if (!summary)
    return <div className={cn('text-fg-subtle', align === 'right' && 'text-right')}>—</div>
  const delay = formatDelay(summary.delayMin)
  const late = (summary.delayMin ?? 0) > LATE_MIN
  const scheduled =
    leg?.scheduled && summary.kind !== 'scheduled'
      ? airportClock(leg.scheduled, airport?.timezone)
      : null
  const where = [leg?.terminal && `T${leg.terminal}`, leg?.gate && `Gate ${leg.gate}`]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className={cn('flex flex-col', align === 'right' && 'items-end text-right')}>
      <span className="text-fg-subtle">
        {summary.label}
        {summary.kind === 'estimated' && ' (est.)'}
      </span>
      <span className="num text-sm text-fg">{airportClock(summary.time, airport?.timezone)}</span>
      {(delay || scheduled) && (
        <span className={cn('num', late ? 'text-down' : 'text-fg-muted')}>
          {[delay, scheduled && `sched ${scheduled}`].filter(Boolean).join(' · ')}
        </span>
      )}
      {where && <span className="num text-fg-muted">{where}</span>}
    </div>
  )
}

/** Departure and destination with takeoff and landing times, for the details card. */
export function RouteSection({ flight }: { flight: Flight }) {
  const query = useFlightRoute(flight.callsign, flight.icao24)
  const route = query.data

  if (!flight.callsign) {
    return <p className="text-2xs text-fg-subtle">No callsign broadcast: route unknown</p>
  }
  if (query.isPending) return <p className="text-2xs text-fg-subtle">Looking up route…</p>
  if (query.isError) return <p className="text-2xs text-down">{query.error.message}</p>
  if (!route?.source) {
    return (
      <p className="text-2xs text-fg-subtle">
        Route unknown for {flight.callsign}
        {route?.error && <span className="block text-down">{route.error}</span>}
      </p>
    )
  }

  const now = Date.now()
  const dep = departureSummary(route.departure, now)
  let arr = arrivalSummary(route.arrival)
  // No arrival estimate from a source: estimate from distance left and ground speed.
  const eta = arr && arr.kind !== 'scheduled' ? null : speedEta(flight, route, now)
  const progress = routeProgress(flight, route)
  const left = remainingM(flight, route)
  if (eta && arr?.kind === 'scheduled') arr = null // shown below with the estimate

  return (
    <section className="flex flex-col gap-2 text-2xs">
      <div className="flex items-baseline gap-2">
        <span className="num text-fg">{route.flight_number ?? route.callsign}</span>
        <span className="truncate text-fg-muted">{route.airline}</span>
        {route.status && <span className="ml-auto shrink-0 text-fg-subtle">{route.status}</span>}
      </div>

      <div className="flex items-center gap-2">
        <span className="num text-sm font-semibold text-fg" title={route.origin?.name}>
          {code(route.origin)}
        </span>
        <div className="relative h-px flex-1 bg-border-strong">
          {progress !== null && (
            <>
              <div
                className="absolute inset-y-0 left-0 bg-accent"
                style={{ width: `${progress * 100}%` }}
              />
              <Plane
                size={11}
                className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rotate-45 text-accent"
                style={{ left: `${progress * 100}%` }}
              />
            </>
          )}
        </div>
        <span className="num text-sm font-semibold text-fg" title={route.destination?.name}>
          {code(route.destination)}
        </span>
      </div>
      <div className="-mt-1 flex justify-between gap-2 text-fg-muted">
        <span className="truncate" title={route.origin?.name}>
          {place(route.origin)}
        </span>
        <span className="truncate text-right" title={route.destination?.name}>
          {place(route.destination)}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Time summary={dep} leg={route.departure} airport={route.origin} align="left" />
        {eta ? (
          <div className="flex flex-col items-end text-right">
            <span className="text-fg-subtle">Arrives (from speed)</span>
            <span className="num text-sm text-fg">
              ≈ {formatInZone(eta, route.destination?.timezone)}
            </span>
            <span className="text-fg-muted">
              {route.destination?.timezone ? 'local time' : 'your time'}
              {route.arrival?.scheduled &&
                ` · sched ${airportClock(route.arrival.scheduled, route.destination?.timezone)}`}
            </span>
          </div>
        ) : (
          <Time summary={arr} leg={route.arrival} airport={route.destination} align="right" />
        )}
      </div>

      {left !== null && !flight.on_ground && (
        <p className="num text-center text-fg-muted">{formatKm(left)} to go</p>
      )}
      <p className="text-fg-subtle">
        Airport local times · {route.source}
        {!route.times_available &&
          ' · takeoff and landing times need an AeroDataBox key (MT_AERODATABOX_KEY)'}
        {route.error && <span className="block text-down">{route.error}</span>}
      </p>
    </section>
  )
}
