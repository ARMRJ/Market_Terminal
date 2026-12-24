import type { SeriesData } from '@/api/client'
import { align, combine, deriveSeries, operandIds, parseArg, resolveArgs } from './derive'

const tv = (rows: [string, number][]) => rows.map(([time, value]) => ({ time, value }))

function data(id: string, rows: [string, number][], unit = 'USD'): SeriesData {
  return {
    series: {
      id,
      title: id,
      kind: 'values',
      unit,
      currency: '',
      frequency: '',
      description: '',
      sources: ['src'],
      first_date: null,
      last_date: null,
      as_of: '2026-11-18T10:00:00Z',
      last_ingest: null,
      source_name: '',
      asset_class: 'EQ',
      attributes: {},
      updating: false,
      built_in: false,
    },
    dividends: [],
    capital_gains: [],
    splits: [],
    points: rows.map(([time, value]) => ({ time, value })),
    bars: null,
  }
}

describe('parseArg', () => {
  it('reads plain, ratio and spread arguments', () => {
    expect(parseArg('AAPL')).toEqual({ kind: 'plain', id: 'AAPL' })
    expect(parseArg('AAPL/MSFT')).toEqual({ kind: 'derived', op: 'ratio', a: 'AAPL', b: 'MSFT' })
    expect(parseArg('A~B')).toEqual({ kind: 'derived', op: 'spread', a: 'A', b: 'B' })
  })

  it('keeps hyphenated tickers whole and ignores dangling operators', () => {
    expect(parseArg('BTC-USD')).toEqual({ kind: 'plain', id: 'BTC-USD' })
    expect(parseArg('AAPL/')).toEqual({ kind: 'plain', id: 'AAPL/' })
  })
})

describe('operandIds', () => {
  it('lists each series once', () => {
    const args = ['AAPL', 'AAPL/MSFT', 'MSFT'].map(parseArg)
    expect(operandIds(args)).toEqual(['AAPL', 'MSFT'])
  })
})

describe('align', () => {
  it('carries the sparser series forward and starts when both exist', () => {
    const daily = tv([
      ['2026-01-01', 1],
      ['2026-01-02', 2],
      ['2026-01-03', 3],
    ])
    const monthly = tv([['2026-01-02', 10]])
    expect(align(daily, monthly)).toEqual([
      { time: '2026-01-02', a: 2, b: 10 },
      { time: '2026-01-03', a: 3, b: 10 },
    ])
  })

  it('is empty when either side is', () => {
    expect(align([], tv([['2026-01-01', 1]]))).toEqual([])
  })
})

describe('combine', () => {
  it('divides and subtracts, skipping division by zero', () => {
    const a = tv([
      ['2026-01-01', 10],
      ['2026-01-02', 9],
    ])
    const b = tv([
      ['2026-01-01', 4],
      ['2026-01-02', 0],
    ])
    expect(combine('ratio', a, b)).toEqual([{ time: '2026-01-01', value: 2.5 }])
    expect(combine('spread', a, b).map((p) => p.value)).toEqual([6, 9])
  })
})

describe('deriveSeries', () => {
  it('builds a series shaped like any other', () => {
    const d = deriveSeries(
      'ratio',
      data('EQ:A', [['2026-01-01', 10]]),
      data('EQ:B', [['2026-01-01', 5]]),
    )
    expect(d.series.id).toBe('EQ:A/EQ:B')
    expect(d.series.unit).toBe('ratio')
    expect(d.points).toEqual([{ time: '2026-01-01', value: 2 }])
    expect(d.series.last_date).toBe('2026-01-01')
    expect(d.bars).toBeNull()
  })

  it('refuses a spread across different units', () => {
    expect(() =>
      deriveSeries(
        'spread',
        data('A', [['2026-01-01', 1]], 'USD'),
        data('B', [['2026-01-01', 1]], '%'),
      ),
    ).toThrow(/different units/)
  })
})

describe('resolveArgs', () => {
  it('mixes plain and derived and reports unmakeable ones', () => {
    const loaded = new Map([
      ['A', data('A', [['2026-01-01', 1]], 'USD')],
      ['B', data('B', [['2026-01-01', 2]], '%')],
    ])
    const { series, errors } = resolveArgs(['A', 'A/B', 'A~B', 'A/MISSING'].map(parseArg), loaded)
    expect(series.map((s) => s.series.id)).toEqual(['A', 'A/B'])
    expect(errors).toHaveLength(1)
  })
})
