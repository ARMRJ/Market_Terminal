import { AlertTriangle, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import type { SeriesData } from '@/api/client'
import { readChartTheme } from '@/charts/theme'
import { createTimeSeriesChart, type TimeSeriesChart } from '@/charts/timeSeriesChart'
import { cn } from '@/lib/utils'
import { registerScreen, type ScreenProps } from '../registry'
import { precisionOf, toLines } from './lines'
import { useRefreshSeries, useSeries } from './useSeries'

function formatFetched(iso: string): string {
  return new Date(iso).toLocaleString('en-CA', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

/** One series in the header: what it is, its latest value, and where/when the data is from. */
function SeriesLegend({ data, color }: { data: SeriesData; color: string }) {
  const refresh = useRefreshSeries()
  const { series, points } = data
  const last = points.at(-1)
  const precision = precisionOf(points.map((p) => p.value))
  const failed = series.last_ingest?.status === 'error'

  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="size-2 shrink-0 rounded-full" style={{ background: color }} />
      <span className="text-fg">{series.title}</span>
      <span className="num text-2xs text-fg-subtle">{series.id}</span>
      {last && <span className="num text-fg">{last.value.toFixed(precision)}</span>}
      <span className="num truncate text-2xs text-fg-subtle">
        {series.last_date ? `to ${series.last_date}` : 'no data yet'}
        {series.as_of && ` · fetched ${formatFetched(series.as_of)}`}
        {series.sources.length > 0 && ` · ${series.sources.join(', ')}`}
      </span>
      {failed && (
        <span
          className="flex items-center gap-1 text-2xs text-down"
          title={series.last_ingest?.error ?? undefined}
        >
          <AlertTriangle size={12} /> last fetch failed
        </span>
      )}
      <button
        type="button"
        aria-label={`Refresh ${series.title}`}
        title="Fetch from the provider now"
        onClick={() => refresh.mutate(series.id)}
        disabled={refresh.isPending}
        className="grid size-5 shrink-0 place-items-center rounded-sm text-fg-subtle hover:bg-surface-3 hover:text-fg disabled:opacity-50"
      >
        <RefreshCw size={12} className={cn(refresh.isPending && 'animate-spin')} />
      </button>
    </div>
  )
}

function ChartHost({ data }: { data: SeriesData[] }) {
  const container = useRef<HTMLDivElement>(null)
  const chart = useRef<TimeSeriesChart | null>(null)
  const palette = useMemo(() => readChartTheme().series, [])

  useEffect(() => {
    if (!container.current) return
    chart.current = createTimeSeriesChart(container.current)
    return () => {
      chart.current?.destroy()
      chart.current = null
    }
  }, [])

  useEffect(() => {
    chart.current?.setLines(toLines(data, palette))
  }, [data, palette])

  return <div ref={container} className="absolute inset-0" />
}

function Message({
  children,
  tone = 'muted',
}: {
  children: React.ReactNode
  tone?: 'muted' | 'error'
}) {
  return (
    <div
      className={cn(
        'absolute inset-0 grid place-items-center p-6 text-center',
        tone === 'error' ? 'text-down' : 'text-fg-subtle',
      )}
    >
      <div className="max-w-md">{children}</div>
    </div>
  )
}

function GraphScreen({ args }: ScreenProps) {
  const queries = useSeries(args)
  const palette = useMemo(() => readChartTheme().series, [])
  const loaded = queries.flatMap((q) => (q.data ? [q.data] : []))
  const errors = queries.flatMap((q) => (q.error ? [q.error.message] : []))
  const loading = queries.some((q) => q.isPending)
  const empty = loaded.length > 0 && loaded.every((d) => d.points.length === 0)

  if (args.length === 0) {
    return (
      <Message>
        Type a series, then <span className="num text-fg">G</span>, e.g.{' '}
        <span className="num text-fg">USDCAD G</span>
      </Message>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap gap-x-5 gap-y-1 border-b border-border px-3 py-1.5">
        {loaded.map((data, i) => (
          <SeriesLegend
            key={data.series.id}
            data={data}
            color={palette[i % palette.length] ?? ''}
          />
        ))}
        {errors.map((message) => (
          <span key={message} className="flex items-center gap-1 text-2xs text-down">
            <AlertTriangle size={12} /> {message}
          </span>
        ))}
      </header>
      <div className="relative min-h-0 flex-1">
        <ChartHost data={loaded} />
        {loading && loaded.length === 0 && <Message>Loading…</Message>}
        {!loading && loaded.length === 0 && errors.length > 0 && (
          <Message tone="error">Nothing to plot.</Message>
        )}
        {empty && (
          <Message>
            No data stored yet. It is being fetched in the background; use refresh above to fetch
            now.
          </Message>
        )}
      </div>
    </div>
  )
}

registerScreen({
  mnemonic: 'G',
  title: 'Graph',
  description: 'Plot time series against each other',
  component: GraphScreen,
})
