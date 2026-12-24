import type { SeriesData } from '@/api/client'
import { dayToMs, pricePrecision, toCandles } from './candles'

const info = {
  id: 'X',
  title: 'X',
  unit: '',
  currency: '',
  frequency: 'Daily',
  description: '',
  sources: [],
  first_date: null,
  last_date: null,
  as_of: null,
  last_ingest: null,
  source_name: '',
  asset_class: 'EQ',
  attributes: {},
  updating: false,
  built_in: false,
}

describe('dayToMs', () => {
  it('is UTC midnight', () => {
    expect(new Date(dayToMs('2026-11-18')).toISOString()).toBe('2026-11-18T00:00:00.000Z')
  })
})

describe('toCandles', () => {
  it('uses OHLC and volume from bars', () => {
    const data: SeriesData = {
      series: { ...info, kind: 'bars' },
      dividends: [],
      capital_gains: [],
      splits: [],
      points: [{ time: '2026-11-18', value: 232.7 }],
      bars: [
        {
          time: '2026-11-18',
          open: 230.5,
          high: 233,
          low: 229.8,
          close: 232.7,
          adj_close: 232.2,
          volume: 55_000_000,
        },
      ],
    }
    expect(toCandles(data)).toEqual([
      {
        time: dayToMs('2026-11-18'),
        open: 230.5,
        high: 233,
        low: 229.8,
        close: 232.7,
        volume: 55_000_000,
      },
    ])
  })

  it('makes flat candles without volume from values', () => {
    const data: SeriesData = {
      series: { ...info, kind: 'values' },
      dividends: [],
      capital_gains: [],
      splits: [],
      points: [{ time: '2026-11-18', value: 1.4326 }],
      bars: null,
    }
    const [c] = toCandles(data)
    expect(c).toMatchObject({ open: 1.4326, high: 1.4326, low: 1.4326, close: 1.4326 })
    expect(c?.volume).toBeNull()
  })
})

describe('pricePrecision', () => {
  const candle = (close: number) => ({ time: 0, open: 0, high: 0, low: 0, close, volume: null })

  it('follows the latest closes', () => {
    expect(pricePrecision([candle(1.4291), candle(1.4326)])).toBe(4)
    expect(pricePrecision([candle(232.6999969)])).toBe(2)
  })
})
