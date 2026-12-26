import type { components } from '@/api/schema'
import {
  barOf,
  candleShapes,
  changeBoxes,
  chartValue,
  type History,
  heatOf,
  lineShape,
  type Point,
  type Prices,
  pricesOf,
  rangeOf,
  resample,
  scaleOf,
  volumeBoxes,
} from './graphics'

type Quote = components['schemas']['Quote']

const QUOTE: Quote = {
  symbol: 'AAA',
  id: 'EQ:AAA',
  title: 'AAA Inc',
  kind: 'bars',
  unit: '',
  currency: 'USD',
  last: 15,
  change: 1,
  change_pct: 5,
  volume: 300,
  open: 12,
  high: 16,
  low: 11,
  date: '2026-06-30',
  prev_date: null,
  as_of: null,
  sources: [],
  error: null,
}
/** Three days of bars, the last one from before the live price moved to 15. */
const HISTORY: History = {
  symbol: 'AAA',
  end: '2026-06-30',
  base: 10,
  closes: [11, 9, 12],
  opens: [10, 11, 12],
  highs: [12, 11, 13],
  lows: [10, 8, 11.5],
  volumes: [100, 200, 50],
}
const VALUES: History = { ...HISTORY, opens: null, highs: null, lows: null, volumes: null }

const point = (c: number, v: number | null = null): Point => ({ o: c, h: c, l: c, c, v })
const prices = (base: number | null, ...closes: number[]): Prices => ({
  base,
  points: closes.map((c) => point(c)),
  bars: false,
})

describe('prices', () => {
  it('end with the live quote', () => {
    const found = pricesOf(HISTORY, QUOTE)
    expect(found?.points).toHaveLength(3)
    expect(found?.points[2]).toEqual({ o: 12, h: 16, l: 11, c: 15, v: 300 })
  })

  it('get a new point for a new day', () => {
    const found = pricesOf(HISTORY, { ...QUOTE, date: '2026-07-01' })
    expect(found?.points.map((p) => p.c)).toEqual([11, 9, 12, 15])
  })

  it('ignore a quote older than the history', () => {
    const found = pricesOf(HISTORY, { ...QUOTE, date: '2026-06-29' })
    expect(found?.points.map((p) => p.c)).toEqual([11, 9, 12])
  })

  it('keep the rest of the week in a weekly point', () => {
    const week = { ...HISTORY, highs: [12, 11, 20], volumes: [100, 200, 900] }
    expect(pricesOf(week, QUOTE)?.points[2]).toEqual({ o: 12, h: 20, l: 11, c: 15, v: 900 })
  })

  it('of a series without bars are its values', () => {
    const found = pricesOf(VALUES, QUOTE)
    expect(found?.bars).toBe(false)
    expect(found?.points[2]).toMatchObject({ o: 15, h: 15, l: 15, c: 15 })
  })

  it('are missing until there is data', () => {
    expect(pricesOf(undefined, QUOTE)).toBeNull()
    expect(pricesOf({ ...HISTORY, closes: [], end: null }, QUOTE)).toBeNull()
  })
})

describe("a chart's number", () => {
  const value = (chart: 'line' | 'volume' | 'range', history = HISTORY, quote = QUOTE) =>
    chartValue({ chart, period: '3M' }, history, quote)

  it('is the change over the period, as a fraction', () => {
    expect(value('line')).toBeCloseTo(0.5)
  })

  it('is blank for rates and for series younger than the period', () => {
    expect(value('line', HISTORY, { ...QUOTE, unit: 'Percent' })).toBeNull()
    expect(value('line', { ...HISTORY, base: null })).toBeNull()
  })

  it('compares volume with the days before', () => {
    expect(value('volume')).toBe(2) // 300 against an average of 150
    expect(value('volume', VALUES, { ...QUOTE, volume: null })).toBeNull()
  })

  it('places the price between the low and the high', () => {
    expect(value('range')).toBeCloseTo((15 - 8) / (16 - 8))
    const day = { chart: 'range', period: '1D' } as const
    expect(chartValue(day, undefined, QUOTE)).toBeCloseTo(0.8)
    expect(chartValue(day, undefined, { ...QUOTE, last: 17 })).toBe(1)
    expect(chartValue(day, undefined, { ...QUOTE, high: 15, low: 15 })).toBeNull()
    expect(rangeOf('1D', undefined, { ...QUOTE, high: null })).toBeNull()
  })
})

describe('drawing', () => {
  it('fits many points in the space there is, keeping extremes and the newest', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ ...point(i, 1), h: i === 5 ? 99 : i }))
    const few = resample(many, 4)
    expect(few.map((p) => p.c)).toEqual([0, 3, 6, 9])
    expect(few.map((p) => p.v)).toEqual([1, 3, 3, 3])
    expect(few[2]).toMatchObject({ o: 4, h: 99, l: 4 })
    expect(resample(many, 10)).toEqual(many)
    expect(resample(many, 0)).toHaveLength(1)
  })

  it('starts a line at the base and ends at the last price', () => {
    expect(lineShape(prices(10, 20, 15))).toEqual({
      line: 'M0 92L50 8L100 50',
      area: 'M0 92L50 8L100 50V100H0Z',
      baseline: 92,
      end: 50,
    })
    expect(lineShape(prices(null, 10))).toBeNull()
    expect(lineShape(prices(5, 5, 5))?.line).toBe('M0 50L50 50L100 50')
  })

  it('shows changes up and down from the middle', () => {
    const boxes = changeBoxes(prices(10, 12, 11, 11))
    expect(boxes.map((b) => [b.up, b.y, b.height])).toEqual([
      [true, 4, 46],
      [false, 50, 23],
    ])
    expect(changeBoxes(prices(null, 1))).toEqual([])
  })

  it('shows volume from the bottom, and nothing without any', () => {
    const points = [point(10, 50), point(9, 100), point(9, null)]
    const boxes = volumeBoxes({ base: null, points, bars: true })
    expect(boxes.map((b) => [b.up, b.y, b.height])).toEqual([
      [true, 54, 46],
      [false, 8, 92],
    ])
    expect(volumeBoxes(prices(1, 2, 3))).toEqual([])
  })

  it('draws candles from low to high', () => {
    const [candle] = candleShapes({
      base: null,
      bars: true,
      points: [{ ...point(3), o: 1, l: 0, h: 4 }],
    })
    expect(candle).toMatchObject({ up: true, y: 29, height: 42, high: 8, low: 92, middle: 50 })
  })
})

describe('numbers', () => {
  it('are measured against the column', () => {
    expect(scaleOf([null, 'n/a', 4, 2], false)).toEqual({ low: 2, high: 4, signed: false })
    expect(scaleOf([4, -2], false)?.signed).toBe(true)
    expect(scaleOf([null, 'x'], false)).toBeNull()
  })

  it('get bars from zero, to either side', () => {
    const mixed = { low: -10, high: 30, signed: true }
    expect(barOf(30, mixed)).toEqual({ left: 25, width: 75, tone: 'up' })
    expect(barOf(-10, mixed)).toEqual({ left: 0, width: 25, tone: 'down' })
    expect(barOf(0, mixed)).toBeNull()
    expect(barOf(5, { low: 5, high: 10, signed: false })).toMatchObject({ left: 0, width: 50 })
  })

  it('get more colour the further they are from zero, or the higher', () => {
    const signed = { low: -10, high: 5, signed: true }
    expect(heatOf(-10, signed)).toEqual({ opacity: 0.55, tone: 'down' })
    expect(heatOf(5, signed)).toEqual({ opacity: 0.28, tone: 'up' })
    expect(heatOf(0, signed)).toBeNull()
    const plain = { low: 100, high: 200, signed: false }
    expect(heatOf(100, plain)).toEqual({ opacity: 0.06, tone: 'plain' })
    expect(heatOf(200, plain)).toEqual({ opacity: 0.55, tone: 'plain' })
    expect(heatOf(5, { low: 5, high: 5, signed: false })).toBeNull()
  })
})
