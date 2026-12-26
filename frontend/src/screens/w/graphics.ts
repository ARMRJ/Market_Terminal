/**
 * What W draws inside cells: small charts of a security's prices, and bars, colours and
 * arrows with numbers. Pure, tested; the components that draw it are in CellGraphics.tsx.
 */
import type { components } from '@/api/schema'
import type { Value } from './formula'

type Quote = components['schemas']['Quote']
export type History = components['schemas']['History']

/** Periods the API gives history for. */
export const HISTORY_PERIODS = ['1M', '3M', '6M', 'YTD', '1Y', '5Y'] as const
export type HistoryPeriod = (typeof HISTORY_PERIODS)[number]
/** `1D` is for the range only: the day's low and high come with the quote. */
export type Period = '1D' | HistoryPeriod
/** By period, then by symbol. */
export type Histories = Partial<Record<HistoryPeriod, Record<string, History>>>

export const CHARTS = {
  line: { label: 'Line', header: '', number: 'Change over the period' },
  area: { label: 'Area', header: '', number: 'Change over the period' },
  updown: { label: 'Up and down days', header: ' days', number: 'Change over the period' },
  candles: { label: 'Candles', header: ' candles', number: 'Change over the period' },
  volume: { label: 'Volume', header: ' volume', number: 'Latest volume against the average' },
  range: { label: 'Range', header: ' range', number: 'Price between low (0%) and high (100%)' },
} as const
export type ChartType = keyof typeof CHARTS
export const CHART_TYPES = Object.keys(CHARTS) as ChartType[]

/** Green or red by the change over the period, or always blue. */
export type ChartColor = 'trend' | 'plain'

export interface ChartSpec {
  chart: ChartType
  period: Period
  color: ChartColor
  /** Show the number beside the chart. */
  label: boolean
}

export const periodsFor = (chart: ChartType): readonly Period[] =>
  chart === 'range' ? ['1D', ...HISTORY_PERIODS] : HISTORY_PERIODS

export const chartHeader = ({ chart, period }: Pick<ChartSpec, 'chart' | 'period'>) =>
  `${period}${CHARTS[chart].header}`

/** Does it take open, high, low or volume? */
export const needsBars = (chart: ChartType) =>
  chart === 'candles' || chart === 'volume' || chart === 'range'

// -- prices -----------------------------------------------------------------------------

export interface Point {
  o: number
  h: number
  l: number
  /** The close, or the value of a series without bars, which is then in `o`, `h`, `l` too. */
  c: number
  v: number | null
}
export interface Prices {
  /** The value the period's change is measured from. Null if the series is younger. */
  base: number | null
  points: Point[]
  /** The points have an open, high and low of their own. */
  bars: boolean
}

/** The stored history with the live quote as its last point, so the two always agree. */
export function pricesOf(history: History | undefined, quote: Quote | undefined): Prices | null {
  if (!history || history.closes.length === 0) return null
  const { closes, opens, highs, lows, volumes } = history
  const bars = Boolean(opens && highs && lows)
  const points = closes.map(
    (c, i): Point => ({
      c,
      o: opens?.[i] ?? c,
      h: highs?.[i] ?? c,
      l: lows?.[i] ?? c,
      v: volumes?.[i] ?? null,
    }),
  )
  if (typeof quote?.last === 'number' && quote.date && history.end) {
    const c = quote.last
    const v = quote.volume
    const live: Point = bars
      ? { c, o: quote.open ?? c, h: quote.high ?? c, l: quote.low ?? c, v }
      : { c, o: c, h: c, l: c, v }
    const last = points.at(-1)
    if (quote.date > history.end) points.push(live)
    else if (quote.date === history.end && last) {
      // Widened, not replaced: the last point of a weekly history is the whole week so far.
      points[points.length - 1] = bars
        ? {
            o: last.o,
            c,
            h: Math.max(last.h, live.h),
            l: Math.min(last.l, live.l),
            v: v === null ? last.v : Math.max(last.v ?? 0, v),
          }
        : live
    }
  }
  return { base: history.base, points, bars }
}

/** The low and high over the period, and where the price is now. */
export interface RangeOf {
  low: number
  high: number
  last: number
}

export function rangeOf(
  period: Period,
  history: History | undefined,
  quote: Quote | undefined,
): RangeOf | null {
  const last = quote?.last ?? null
  if (last === null) return null
  if (period === '1D') {
    const { low, high } = quote ?? {}
    return typeof low === 'number' && typeof high === 'number' ? { low, high, last } : null
  }
  const prices = pricesOf(history, quote)
  if (!prices) return null
  return {
    low: prices.points.reduce((a, p) => Math.min(a, p.l), last),
    high: prices.points.reduce((a, p) => Math.max(a, p.h), last),
    last,
  }
}

/** Where the price is in the range, from 0 to 1. Null if the range has no width. */
export function rangeShare({ low, high, last }: RangeOf): number | null {
  if (high <= low) return null
  // The last price can be outside the day's range for a moment.
  return Math.min(1, Math.max(0, (last - low) / (high - low)))
}

const isPercent = (quote: Quote | undefined) =>
  ['percent', '%'].includes(quote?.unit.trim().toLowerCase() ?? '')

/** The number a chart column stands for: what it sorts by and what formulas see. */
export function chartValue(
  { chart, period }: Pick<ChartSpec, 'chart' | 'period'>,
  history: History | undefined,
  quote: Quote | undefined,
): Value {
  if (chart === 'range') {
    const range = rangeOf(period, history, quote)
    return range && rangeShare(range)
  }
  const prices = pricesOf(history, quote)
  const last = prices?.points.at(-1)
  if (!prices || !last) return null
  if (chart === 'volume') {
    // Against the days before: the last one may still be trading.
    const before = prices.points.slice(0, -1).flatMap((p) => p.v ?? [])
    const average = before.reduce((a, b) => a + b, 0) / before.length
    return last.v !== null && average > 0 ? last.v / average : null
  }
  // As with the live % columns: a percentage of a rate would mislead.
  if (isPercent(quote) || !prices.base) return null
  return last.c / prices.base - 1
}

// -- drawing: everything is in a box of 100 by 100, stretched to the cell ----------------

/** At most `max` points, each covering as many dates; the newest is always a full one. */
export function resample(points: readonly Point[], max: number): Point[] {
  const size = Math.ceil(points.length / Math.max(1, Math.floor(max)))
  if (size <= 1) return [...points]
  const out: Point[] = []
  for (let end = points.length; end > 0; end -= size) {
    const part = points.slice(Math.max(0, end - size), end)
    const [first, last] = [part[0], part.at(-1)]
    if (!first || !last) continue
    const volumes = part.flatMap((p) => p.v ?? [])
    out.push({
      o: first.o,
      c: last.c,
      h: Math.max(...part.map((p) => p.h)),
      l: Math.min(...part.map((p) => p.l)),
      v: volumes.length > 0 ? volumes.reduce((a, b) => a + b, 0) : null,
    })
  }
  return out.reverse()
}

/** Room above and below, so strokes at the extremes aren't cut off. */
const PAD = 8
const round = (n: number) => Math.round(n * 100) / 100

/** Value to height in the box (0 is the top). A flat series is drawn in the middle. */
function yScale(low: number, high: number): (v: number) => number {
  if (high <= low) return () => 50
  return (v) => round(100 - PAD - ((v - low) / (high - low)) * (100 - 2 * PAD))
}

export interface LineShape {
  line: string
  area: string
  /** Height of the value the period started from. */
  baseline: number
  /** Height of the last value. */
  end: number
}

export function lineShape({ base, points }: Prices): LineShape | null {
  const values = [...(base === null ? [] : [base]), ...points.map((p) => p.c)]
  const [first, last] = [values[0], values.at(-1)]
  if (first === undefined || last === undefined || values.length < 2) return null
  const y = yScale(Math.min(...values), Math.max(...values))
  const line = values
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${round((i / (values.length - 1)) * 100)} ${y(v)}`)
    .join('')
  return { line, area: `${line}V100H0Z`, baseline: y(first), end: y(last) }
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
  up: boolean
}

/** Places side by side, with a gap between them. */
const slot = (i: number, count: number) => {
  const width = 100 / count
  return { x: round(i * width + width * 0.15), width: round(width * 0.7) }
}
/** So that the smallest change can still be seen. */
const MIN_HEIGHT = 4

/** One bar per point, up or down from the middle by its change. */
export function changeBoxes({ base, points }: Prices): Box[] {
  const changes = points.flatMap((p, i) => {
    const before = i === 0 ? base : (points[i - 1]?.c ?? null)
    return before === null ? [] : [p.c - before]
  })
  const most = Math.max(...changes.map(Math.abs))
  return changes.flatMap((change, i) => {
    if (change === 0) return []
    const height = round(Math.max(MIN_HEIGHT, (Math.abs(change) / most) * (50 - PAD / 2)))
    const up = change > 0
    return [{ ...slot(i, changes.length), y: up ? round(50 - height) : 50, height, up }]
  })
}

/** Volume from the bottom up, coloured by whether the price rose. */
export function volumeBoxes({ base, points }: Prices): Box[] {
  const most = Math.max(...points.map((p) => p.v ?? 0))
  return points.flatMap((p, i) => {
    if (!p.v) return []
    const height = round(Math.max(MIN_HEIGHT, (p.v / most) * (100 - PAD)))
    const before = i === 0 ? (base ?? p.o) : (points[i - 1]?.c ?? p.o)
    return [{ ...slot(i, points.length), y: round(100 - height), height, up: p.c >= before }]
  })
}

/** The box is the body, from open to close. */
export interface Candle extends Box {
  middle: number
  high: number
  low: number
}

export function candleShapes({ points }: Prices): Candle[] {
  const y = yScale(Math.min(...points.map((p) => p.l)), Math.max(...points.map((p) => p.h)))
  return points.map((p, i) => {
    const { x, width } = slot(i, points.length)
    const top = y(Math.max(p.o, p.c))
    return {
      x,
      width,
      y: top,
      height: round(Math.max(MIN_HEIGHT, y(Math.min(p.o, p.c)) - top)),
      up: p.c >= p.o,
      middle: round(x + width / 2),
      high: y(p.h),
      low: y(p.l),
    }
  })
}

// -- numbers ----------------------------------------------------------------------------

export const DISPLAYS = [
  { value: 'plain', label: 'Number only' },
  { value: 'bar', label: 'Number with a bar' },
  { value: 'heat', label: 'Heat map' },
  { value: 'arrow', label: 'Up or down arrow' },
] as const
export type Display = (typeof DISPLAYS)[number]['value']

/** What a column's bars and colours are measured against. */
export interface Scale {
  low: number
  high: number
  /** Green above zero and red below; otherwise blue, more of it for higher values. */
  signed: boolean
}

export function scaleOf(values: readonly Value[], signed: boolean): Scale | null {
  const ns = values.filter((v) => typeof v === 'number')
  const [first] = ns
  if (first === undefined) return null
  const low = ns.reduce((a, b) => Math.min(a, b), first)
  const high = ns.reduce((a, b) => Math.max(a, b), first)
  return { low, high, signed: signed || low < 0 }
}

export type Tone = 'up' | 'down' | 'plain'
const toneOf = (value: number, { signed }: Scale): Tone =>
  !signed ? 'plain' : value < 0 ? 'down' : 'up'

export interface Bar {
  left: number
  width: number
  tone: Tone
}

/** A bar from zero to the value, in % of the cell. Null when there is nothing to draw. */
export function barOf(value: number, scale: Scale): Bar | null {
  if (value === 0) return null
  const [from, to] = [Math.min(0, scale.low), Math.max(0, scale.high)]
  const at = (v: number) => ((v - from) / (to - from)) * 100
  const [left, right] = [at(Math.min(0, value)), at(Math.max(0, value))]
  return { left: round(left), width: round(right - left), tone: toneOf(value, scale) }
}

const MOST_HEAT = 0.55
const LEAST_HEAT = 0.06

/** How strongly the cell is coloured. Text stays readable at the strongest. */
export function heatOf(value: number, scale: Scale): { opacity: number; tone: Tone } | null {
  if (scale.signed) {
    if (value === 0) return null
    const most = Math.max(Math.abs(scale.low), Math.abs(scale.high))
    return { opacity: round((Math.abs(value) / most) * MOST_HEAT), tone: toneOf(value, scale) }
  }
  if (scale.high === scale.low) return null
  const share = (value - scale.low) / (scale.high - scale.low)
  return { opacity: round(LEAST_HEAT + share * (MOST_HEAT - LEAST_HEAT)), tone: 'plain' }
}
