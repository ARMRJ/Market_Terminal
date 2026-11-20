import { AlertTriangle, RefreshCw } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { SeriesData } from '@/api/client'
import { readChartTheme } from '@/charts/theme'
import { createTimeSeriesChart, type Plot, type TimeSeriesChart } from '@/charts/timeSeriesChart'
import { cn } from '@/lib/utils'
import { registerScreen, type ScreenProps } from '../registry'
import { operandIds, parseArg, resolveArgs } from './derive'
import { changeOver, precisionOf } from './lines'
import {
  buildPlot,
  comparisonValues,
  DEFAULT_VIEW,
  type Mode,
  RANGES,
  rangeStart,
  type ViewOptions,
} from './plot'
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

// -- toolbar ---------------------------------------------------------------------------

function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string; title?: string; disabled?: boolean }[]
  value: T
  onChange(v: T): void
  label: string
}) {
  return (
    <fieldset aria-label={label} className="flex rounded-sm border border-border">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          disabled={o.disabled}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'num px-1.5 py-0.5 text-2xs text-fg-muted hover:text-fg disabled:opacity-40',
            o.value === value && 'bg-surface-3 text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </fieldset>
  )
}

const MODES: { value: Mode; label: string; title: string }[] = [
  { value: 'price', label: 'Price', title: 'Prices as quoted, one pane per currency/unit' },
  { value: 'rebase', label: '=100', title: 'Rebased to 100 at the range start (total return)' },
  { value: 'percent', label: '%', title: 'Change since the range start (total return)' },
]

function Toolbar({
  view,
  setView,
  hasBars,
}: {
  view: ViewOptions
  setView(v: ViewOptions): void
  hasBars: boolean
}) {
  const update = (patch: Partial<ViewOptions>) => setView({ ...view, ...patch })
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1">
      <Segmented
        label="Date range"
        options={RANGES.map((r) => ({ value: r, label: r }))}
        value={view.range}
        onChange={(range) => update({ range })}
      />
      <Segmented
        label="Mode"
        options={MODES}
        value={view.mode}
        onChange={(mode) => update({ mode })}
      />
      <Segmented
        label="Scale"
        options={[
          { value: 'lin', label: 'Lin' },
          { value: 'log', label: 'Log', disabled: view.mode === 'percent' },
        ]}
        value={view.log && view.mode !== 'percent' ? 'log' : 'lin'}
        onChange={(v) => update({ log: v === 'log' })}
      />
      {hasBars && (
        <Segmented
          label="Style"
          options={[
            { value: 'candles', label: 'Candles', disabled: view.mode !== 'price' },
            { value: 'line', label: 'Line' },
          ]}
          value={view.mode === 'price' ? view.style : 'line'}
          onChange={(style) => update({ style })}
        />
      )}
    </div>
  )
}

// -- legend ----------------------------------------------------------------------------

/** One series: what it is, latest value, change over the range, and where/when it's from. */
function SeriesLegend({
  data,
  color,
  view,
}: {
  data: SeriesData
  color: string
  view: ViewOptions
}) {
  const refresh = useRefreshSeries()
  const { series, points } = data
  const last = points.at(-1)
  const precision = precisionOf(points.map((p) => p.value))
  const start = rangeStart(view.range, new Date())
  const change = changeOver(comparisonValues(data).filter((p) => !start || p.time >= start))
  const failed = series.last_ingest?.status === 'error'

  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="size-2 shrink-0 rounded-full" style={{ background: color }} />
      <span className="text-fg">{series.title}</span>
      <span className="num text-2xs text-fg-subtle">{series.id}</span>
      {last && (
        <span className="num text-fg">
          {last.value.toFixed(precision)}
          {series.currency && <span className="text-2xs text-fg-subtle"> {series.currency}</span>}
        </span>
      )}
      {change !== null && (
        <span
          className={cn('num text-2xs', change >= 0 ? 'text-up' : 'text-down')}
          title={
            series.kind === 'bars'
              ? 'Total return over the range, including dividends'
              : 'Change over the range'
          }
        >
          {change >= 0 ? '+' : ''}
          {change.toFixed(2)}% {view.range}
        </span>
      )}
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

// -- chart -----------------------------------------------------------------------------

function ChartHost({ plot, fitKey }: { plot: Plot; fitKey: string }) {
  const container = useRef<HTMLDivElement>(null)
  const chart = useRef<TimeSeriesChart | null>(null)

  useEffect(() => {
    if (!container.current) return
    chart.current = createTimeSeriesChart(container.current)
    return () => {
      chart.current?.destroy()
      chart.current = null
    }
  }, [])

  useEffect(() => {
    chart.current?.setPlot(plot, fitKey)
  }, [plot, fitKey])

  return <div ref={container} className="absolute inset-0" />
}

function Message({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'error' }) {
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-0 grid place-items-center p-6 text-center',
        tone === 'error' ? 'text-down' : 'text-fg-subtle',
      )}
    >
      <div className="max-w-md">{children}</div>
    </div>
  )
}

// -- screen ----------------------------------------------------------------------------

function GraphScreen({ args }: ScreenProps) {
  const [view, setView] = useState<ViewOptions>(DEFAULT_VIEW)
  const parsed = useMemo(() => args.map(parseArg), [args])
  const ids = useMemo(() => operandIds(parsed), [parsed])
  const queries = useSeries(ids)
  const palette = useMemo(() => readChartTheme().series, [])

  // Recompute only when some query's data actually changed, not on every render.
  const dataKey = queries.map((q) => q.dataUpdatedAt).join(',')
  // biome-ignore lint/correctness/useExhaustiveDependencies: dataKey tracks the query data
  const resolved = useMemo(() => {
    const byId = new Map(ids.flatMap((id, i) => (queries[i]?.data ? [[id, queries[i].data]] : [])))
    return resolveArgs(parsed, byId as Map<string, SeriesData>)
  }, [dataKey, ids, parsed])
  const loaded = resolved.series
  const plot = useMemo(() => buildPlot(loaded, view, palette, new Date()), [loaded, view, palette])
  const fitKey = `${view.range}|${view.mode}|${loaded.map((d) => d.series.id).join(',')}`

  const errors = [...queries.flatMap((q) => (q.error ? [q.error.message] : [])), ...resolved.errors]
  const loading = queries.some((q) => q.isPending)
  const empty = loaded.length > 0 && loaded.every((d) => d.points.length === 0)
  const hasBars = loaded.some((d) => d.bars !== null)

  if (args.length === 0) {
    return (
      <Message>
        Type one or more tickers or series, then <span className="num text-fg">G</span>, e.g.{' '}
        <span className="num text-fg">AAPL MSFT G</span> or{' '}
        <span className="num text-fg">USDCAD G</span>;{' '}
        <span className="num text-fg">AAPL/MSFT G</span> plots a ratio and{' '}
        <span className="num text-fg">A~B G</span> a spread
      </Message>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <Toolbar view={view} setView={setView} hasBars={hasBars} />
      <header className="flex shrink-0 flex-wrap gap-x-5 gap-y-1 border-b border-border px-3 py-1.5">
        {loaded.map((data, i) => (
          <SeriesLegend
            key={data.series.id}
            data={data}
            view={view}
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
        <ChartHost plot={plot} fitKey={fitKey} />
        {loading && loaded.length === 0 && (
          <Message>Loading… (a new ticker downloads its full history first)</Message>
        )}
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
  description: 'Prices, candles and comparisons over time',
  component: GraphScreen,
})
