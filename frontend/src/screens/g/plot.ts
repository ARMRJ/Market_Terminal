/**
 * Turns loaded series + the user's view settings into what the chart draws. Pure, tested.
 *
 * Rules:
 * - Price mode: series sharing a currency/unit share a pane and axis; different units get
 *   their own pane. A pane with a single bar series can show candles.
 * - Rebase / % modes: one pane, lines only, on dividend-adjusted closes (total return),
 *   measured from the start of the selected range.
 */
import type { SeriesData } from '@/api/client'
import type { Candle, Plot, PlotPane, PlotSeries } from '@/charts/timeSeriesChart'
import { percentChange, precisionOf, rebase, type TimeValue } from './lines'

export const RANGES = ['1M', '3M', '6M', 'YTD', '1Y', '5Y', 'MAX'] as const
export type Range = (typeof RANGES)[number]
export type Mode = 'price' | 'rebase' | 'percent'
export type Style = 'line' | 'candles'

export interface ViewOptions {
  range: Range
  mode: Mode
  log: boolean
  style: Style
}

export const DEFAULT_VIEW: ViewOptions = {
  range: '1Y',
  mode: 'price',
  log: false,
  style: 'candles',
}

const MONTHS: Partial<Record<Range, number>> = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, '5Y': 60 }

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** First date (YYYY-MM-DD, local calendar) included in `range`; null for all history. */
export function rangeStart(range: Range, today: Date): string | null {
  if (range === 'MAX') return null
  if (range === 'YTD') return `${today.getFullYear()}-01-01`
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  start.setMonth(start.getMonth() - (MONTHS[range] ?? 0))
  return iso(start)
}

const from = <T extends { time: string }>(items: T[], start: string | null) =>
  start ? items.filter((i) => i.time >= start) : items

/** Values for comparisons: dividend-adjusted close for bar series, the values otherwise. */
export function comparisonValues(data: SeriesData): TimeValue[] {
  return data.bars
    ? data.bars.map((b) => ({ time: b.time, value: b.adj_close }))
    : data.points.map((p) => ({ time: p.time, value: p.value }))
}

/** Pane grouping key in price mode: things with the same unit share an axis. */
function unitKey(data: SeriesData): string {
  return data.series.currency || data.series.unit || data.series.id
}

export function buildPlot(
  loaded: SeriesData[],
  view: ViewOptions,
  palette: string[],
  today: Date,
): Plot {
  const start = rangeStart(view.range, today)
  const color = (i: number) => palette[i % palette.length] ?? '#4c8dff'

  if (view.mode !== 'price') {
    const transform = view.mode === 'rebase' ? rebase : percentChange
    const series: PlotSeries[] = loaded.map((data, i) => ({
      id: data.series.id,
      label: data.series.title,
      color: color(i),
      kind: 'line',
      precision: 2,
      suffix: view.mode === 'percent' ? '%' : undefined,
      points: transform(from(comparisonValues(data), start)),
    }))
    // Log of a percentage that can be negative is meaningless.
    return { panes: [{ key: view.mode, series }], log: view.log && view.mode === 'rebase' }
  }

  const panes: PlotPane[] = []
  loaded.forEach((data, i) => {
    const key = unitKey(data)
    let pane = panes.find((p) => p.key === key)
    if (!pane) {
      pane = { key, series: [] }
      panes.push(pane)
    }
    const points = from(data.points, start)
    pane.series.push({
      id: data.series.id,
      label: data.series.title,
      color: color(i),
      kind: 'line',
      precision: precisionOf(points.map((p) => p.value)),
      points,
      bars: data.bars ? from(data.bars, start).map(toCandle) : undefined,
    })
  })

  // Candles only where they stay readable: a single bar series in its pane.
  for (const pane of panes) {
    const only = pane.series.length === 1 ? pane.series[0] : undefined
    if (only?.bars && view.style === 'candles') only.kind = 'candles'
  }
  return { panes, log: view.log }
}

function toCandle(b: NonNullable<SeriesData['bars']>[number]): Candle {
  return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }
}
