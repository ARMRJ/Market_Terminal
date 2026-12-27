import { describe, expect, it } from 'vitest'
import {
  type Benchmark,
  type Draft,
  drawdown,
  gainsByCause,
  growthPlot,
  minus,
  type Performance,
  type Period,
  pickPeriod,
  readDraft,
  rebased,
  toDraft,
  whereToFix,
} from './performance'

const period = (over: Partial<Period>): Period => ({
  period: 'START',
  start: '2026-01-01',
  end: '2026-01-04',
  annualized: false,
  portfolio: 10,
  benchmark: 8,
  money_weighted: 9,
  benchmark_money_weighted: 7,
  start_value: 0,
  net_deposits: 1000,
  end_value: 1100,
  benchmark_end_value: 1080,
  drawdown: -2,
  benchmark_drawdown: -3,
  contributions: [],
  ...over,
})

const levels = (...values: number[]) =>
  values.map((value, i) => ({ time: `2026-01-0${i + 1}`, value }))

describe('pickPeriod', () => {
  it('falls back to the longest period when the history is too short', () => {
    const month = period({ period: '1M' })
    const start = period({})
    expect(pickPeriod([month, start], '1M')).toBe(month)
    expect(pickPeriod([month, start], '3Y')).toBe(start)
    expect(pickPeriod([], '1M')).toBeUndefined()
  })
})

describe('growth', () => {
  it('starts at 100 on the last level before the period', () => {
    expect(rebased(levels(50, 200, 300), '2026-01-02').map((l) => l.value)).toEqual([100, 150])
    expect(rebased([], '2026-01-02')).toEqual([])
  })
  it('measures falls from the earlier peak', () => {
    expect(drawdown(levels(100, 120, 90)).map((l) => l.value)).toEqual([0, 0, -25])
  })
  it('lets a late benchmark join at the level the portfolio had reached', () => {
    const perf = {
      benchmark: { name: 'Mix' },
      portfolio_growth: levels(100, 150, 160),
      benchmark_growth: levels(1, 10, 11).slice(1),
    } as Performance
    const plot = growthPlot(perf, period({}), ['red', 'blue'])
    const theirs = plot.panes[0]?.series[1]
    expect(theirs?.label).toBe('Mix')
    expect(theirs?.points).toEqual([
      { time: '2026-01-02', value: 150 },
      { time: '2026-01-03', value: 165 },
    ])
    expect(plot.panes[1]?.series.map((s) => s.id)).toEqual(['mine-dd', 'theirs-dd'])
  })
  it('draws the portfolio alone without a benchmark', () => {
    const perf = { benchmark: null, portfolio_growth: levels(1, 2), benchmark_growth: [] }
    const plot = growthPlot(perf as unknown as Performance, period({}), [])
    expect(plot.panes.map((p) => p.series.length)).toEqual([1, 1])
  })
})

it('adds up gains by cause', () => {
  const row = { symbol: 'AAA', contribution: 1, price: 10, currency: -2, income: 3, gain: 11 }
  expect(gainsByCause([row, { ...row, symbol: null }])).toEqual({
    contribution: 2,
    price: 20,
    currency: -4,
    income: 6,
    gain: 22,
  })
  expect(minus(5, 3)).toBe(2)
  expect(minus(5, null)).toBeNull()
})

it('says where a ticker that failed can be corrected', () => {
  const perf = {
    currency: 'CAD',
    benchmark: { components: [{ symbol: 'XICC.TO', weight: 100 }] },
    holding_symbols: ['OLD.TO'],
  } as Performance
  expect(whereToFix(perf, 'XICC.TO')).toMatch(/in the benchmark/)
  expect(whereToFix(perf, 'USDCAD')).toBe('')
  expect(whereToFix(perf, 'OLD.TO')).toMatch(/under Positions/)
})

describe('editing a benchmark', () => {
  const draft = (...rows: [string, string][]): Draft => ({
    name: 'Mine',
    rebalance: 'quarterly',
    rows: rows.map(([symbol, weight], key) => ({ key, symbol, weight })),
  })
  it('reads tickers and weights, ignoring blank rows', () => {
    expect(readDraft(draft(['xic.to', '40'], ['', ''], ['XUS.TO', '60%']))).toEqual({
      mix: {
        name: 'Mine',
        rebalance: 'quarterly',
        components: [
          { symbol: 'XIC.TO', weight: 40 },
          { symbol: 'XUS.TO', weight: 60 },
        ],
      },
    })
  })
  it('says what is wrong', () => {
    const problem = (d: Draft) => (readDraft(d) as { problem: string }).problem
    expect(problem({ ...draft(['A', '100']), name: ' ' })).toMatch(/name/)
    expect(problem(draft())).toMatch(/at least one/)
    expect(problem(draft(['', '100']))).toMatch(/no ticker/)
    expect(problem(draft(['A', '110'], ['B', '-10']))).toMatch(/above zero/)
    expect(problem(draft(['A', 'x']))).toMatch(/above zero/)
    expect(problem(draft(['A', '50'], ['a', '50']))).toMatch(/twice/)
    expect(problem(draft(['A', '50'], ['B', '40.5']))).toBe('Weights add to 90.5%, not 100%')
  })
  it('refuses the name of another benchmark, but takes thirds', () => {
    const thirds = draft(['A', '33.33'], ['B', '33.33'], ['C', '33.33'])
    expect(readDraft(thirds)).toHaveProperty('mix')
    expect(readDraft(thirds, ['mine'])).toEqual({ problem: 'Another benchmark has that name' })
  })
  it('round-trips a saved benchmark', () => {
    const saved: Benchmark = {
      name: 'Mix',
      rebalance: 'yearly',
      components: [{ symbol: 'XEQT.TO', weight: 100 }],
      saved_at: '2026-12-26T00:00:00Z',
    }
    const { saved_at: _, ...mix } = saved
    expect(readDraft(toDraft(saved))).toEqual({ mix })
  })
})
