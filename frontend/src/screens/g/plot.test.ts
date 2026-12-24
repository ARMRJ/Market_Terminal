import type { SeriesData } from '@/api/client'
import { buildPlot, comparisonValues, DEFAULT_VIEW, rangeStart, type ViewOptions } from './plot'

const TODAY = new Date(2026, 10, 19) // 19 Nov 2026, local
const PALETTE = ['#1', '#2', '#3']

function info(id: string, currency: string, kind: 'values' | 'bars', unit = '') {
  return {
    id,
    title: id,
    kind,
    unit,
    currency,
    frequency: '',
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
}

function stock(id: string, currency = 'USD'): SeriesData {
  const rows: [string, number, number][] = [
    ['2025-06-02', 100, 90],
    ['2026-11-02', 110, 105],
    ['2026-11-18', 120, 117],
  ]
  return {
    series: info(id, currency, 'bars'),
    dividends: [],
    capital_gains: [],
    splits: [],
    points: rows.map(([time, close]) => ({ time, value: close })),
    bars: rows.map(([time, close, adj]) => ({
      time,
      open: close - 1,
      high: close + 2,
      low: close - 2,
      close,
      adj_close: adj,
      volume: 1000,
    })),
  }
}

function rate(id: string): SeriesData {
  return {
    series: info(id, '', 'values', 'Percent'),
    dividends: [],
    capital_gains: [],
    splits: [],
    points: [
      { time: '2026-11-02', value: 2.25 },
      { time: '2026-11-18', value: 2.5 },
    ],
    bars: null,
  }
}

const view = (o: Partial<ViewOptions>): ViewOptions => ({ ...DEFAULT_VIEW, ...o })

describe('rangeStart', () => {
  it.each([
    ['1M', '2026-10-19'],
    ['3M', '2026-08-19'],
    ['6M', '2026-05-19'],
    ['YTD', '2026-01-01'],
    ['1Y', '2025-11-19'],
    ['5Y', '2021-11-19'],
  ] as const)('%s starts %s', (range, expected) => {
    expect(rangeStart(range, TODAY)).toBe(expected)
  })

  it('MAX has no start', () => {
    expect(rangeStart('MAX', TODAY)).toBeNull()
  })
})

describe('price mode', () => {
  it('shows a single stock as candles, cut to the range', () => {
    const plot = buildPlot([stock('EQ:AAPL')], view({ range: '1M' }), PALETTE, TODAY)
    const [series] = plot.panes[0]?.series ?? []
    expect(series?.kind).toBe('candles')
    expect(series?.bars?.map((b) => b.time)).toEqual(['2026-11-02', '2026-11-18'])
  })

  it('shows lines when the style is line', () => {
    const plot = buildPlot([stock('EQ:AAPL')], view({ style: 'line' }), PALETTE, TODAY)
    expect(plot.panes[0]?.series[0]?.kind).toBe('line')
  })

  it('puts same-currency series on one pane as lines, other units on their own pane', () => {
    const plot = buildPlot(
      [stock('EQ:AAPL'), rate('RATE:CA'), stock('EQ:MSFT')],
      view({}),
      PALETTE,
      TODAY,
    )
    expect(plot.panes.map((p) => p.key)).toEqual(['USD', 'Percent'])
    expect(plot.panes[0]?.series.map((s) => [s.id, s.kind])).toEqual([
      ['EQ:AAPL', 'line'],
      ['EQ:MSFT', 'line'],
    ])
    expect(plot.panes[0]?.series.map((s) => s.color)).toEqual(['#1', '#3'])
  })

  it('a CAD stock gets its own pane next to a USD one', () => {
    const plot = buildPlot([stock('EQ:AAPL'), stock('EQ:RY.TO', 'CAD')], view({}), PALETTE, TODAY)
    expect(plot.panes.map((p) => p.series[0]?.kind)).toEqual(['candles', 'candles'])
  })
})

describe('comparison modes', () => {
  it('compares dividend-adjusted closes, rebased at the range start, on one pane', () => {
    const plot = buildPlot(
      [stock('EQ:AAPL'), rate('RATE:CA')],
      view({ mode: 'rebase', range: '1M' }),
      PALETTE,
      TODAY,
    )
    expect(plot.panes).toHaveLength(1)
    const [aapl, rateSeries] = plot.panes[0]?.series ?? []
    expect(aapl?.kind).toBe('line')
    expect(aapl?.points?.map((p) => p.value)).toEqual([100, (117 / 105) * 100])
    expect(rateSeries?.points?.map((p) => p.value)).toEqual([100, (2.5 / 2.25) * 100])
  })

  it('percent mode starts at 0% and never uses log', () => {
    const plot = buildPlot(
      [stock('EQ:AAPL')],
      view({ mode: 'percent', range: 'MAX', log: true }),
      PALETTE,
      TODAY,
    )
    const series = plot.panes[0]?.series[0]
    expect(series?.points?.[0]?.value).toBe(0)
    expect(series?.suffix).toBe('%')
    expect(plot.log).toBe(false)
  })

  it('uses plain values for non-bar series', () => {
    expect(comparisonValues(rate('RATE:CA')).map((p) => p.value)).toEqual([2.25, 2.5])
  })
})
