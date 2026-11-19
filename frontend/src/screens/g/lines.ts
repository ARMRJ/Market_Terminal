import type { SeriesData } from '@/api/client'
import type { LineInput } from '@/charts/timeSeriesChart'

const MAX_PRECISION = 6

/** Decimal places needed to show every value as published (e.g. 1.4326 -> 4). */
export function precisionOf(values: number[]): number {
  let precision = 0
  for (const v of values) {
    const decimals = (String(v).split('.')[1] ?? '').length
    precision = Math.max(precision, Math.min(decimals, MAX_PRECISION))
  }
  return precision
}

/**
 * Chart lines for the loaded series. The first series uses the right axis, the second the
 * left (different units side by side); further series share the right axis until phase 3
 * adds panes and rebasing.
 */
export function toLines(series: SeriesData[], palette: string[]): LineInput[] {
  return series.map((data, i) => ({
    id: data.series.id,
    label: data.series.title,
    color: palette[i % palette.length] ?? '#4c8dff',
    axis: i === 1 ? 'left' : 'right',
    precision: precisionOf(data.points.map((p) => p.value)),
    points: data.points.map((p) => ({ time: p.time, value: p.value })),
  }))
}
