import { describe, expect, it } from 'vitest'
import {
  explain,
  facts,
  GROUPS,
  MEASURES,
  type Risk,
  type Row,
  riskPlot,
  rowsOf,
  sharpeMargin,
  slices,
} from './risk'
import { against, measures, RISK } from './risk.fixture'

const { top, positions } = rowsOf(RISK)
const [portfolio, benchmark] = top as [Row, Row]
const aaa = positions[0] as Row
const told = (key: string, row: Row, risk: Risk = RISK) => {
  const measure = MEASURES.find((m) => m.key === key)
  if (!measure) throw new Error(key)
  return explain(measure, row, risk)
}

describe('measures', () => {
  it('explains every measure for every row in finished sentences', () => {
    const bare: Risk = {
      ...RISK,
      benchmark: null,
      benchmark_name: null,
      portfolio_against: null,
      positions: RISK.positions.map((p) => ({ ...p, against: null })),
    }
    const young = { ...measures, annual_return: null, sharpe: null, sortino: null, calmar: null }
    for (const risk of [RISK, bare, { ...RISK, portfolio: young }])
      for (const row of [...rowsOf(risk).top, ...rowsOf(risk).positions])
        for (const m of MEASURES) {
          const e = explain(m, row, risk)
          const text = `${e.title} ${e.value} ${e.what} ${e.how}`
          expect(text).not.toMatch(/undefined|null|NaN|Infinity/)
          expect(e.what).toMatch(/\.$/)
          expect(e.how).toMatch(/\.$/)
        }
  })

  it('puts each measure in a group, once', () => {
    expect(new Set(MEASURES.map((m) => m.key)).size).toBe(MEASURES.length)
    for (const g of GROUPS) expect(MEASURES.some((m) => m.group === g.value)).toBe(true)
  })

  it('shows the figures that make up each result', () => {
    expect(told('risk_share', aaa)).toMatchObject({ value: '75.00%' })
    expect(told('risk_share', aaa).how).toContain('Weight 60.00% × 1.2500') // = 75%
    expect(told('risk_points', aaa).how).toContain('75.00% × the portfolio’s volatility 16.00%')
    expect(told('beta_within', aaa).how).toContain('0.8000 × its volatility 25.00% ÷')
    expect(told('without', aaa).how).toContain('calmer by 2.00 points')
    expect(told('without', positions[1] as Row).how).toContain('rougher by 9.00 points')
    expect(told('sharpe', portfolio).how).toContain(
      '(Return 10.00% - cash rate 2.00%) ÷ volatility 16.00%',
    )
    expect(told('beta', portfolio).how).toContain('0.9000 × its volatility 16.00% ÷')
    expect(told('drop', portfolio)).toMatchObject({ value: '-2,400' }) // 1.2 × 20% × 10,000
    expect(told('var95_money', portfolio)).toMatchObject({ value: '-150' })
    expect(told('var99', portfolio).how).toContain('7 days. So few days')
    expect(told('drawdown', portfolio).how).toContain('2025-02-19 to the low of 2025-04-08')
    expect(told('drawdown', portfolio).how).toContain('hasn’t been back')
  })

  it('says why a figure is missing', () => {
    expect(told('risk_share', benchmark)).toMatchObject({ value: '—' })
    expect(told('risk_share', benchmark).how).toMatch(/Only holdings/)
    expect(told('beta', benchmark).how).toMatch(/benchmark itself/)
    expect(told('var95_money', benchmark).how).toMatch(/isn’t an amount/)
    const none = { ...RISK, benchmark: null, benchmark_problem: 'No prices stored yet for XEQT.TO' }
    expect(told('beta', { ...aaa, against: null }, none).how).toMatch(/No prices stored yet/)
    const young = { ...aaa, m: { ...measures, annual_return: null, sharpe: null } }
    expect(told('sharpe', young).how).toMatch(/a year of prices/)
    const only = { ...aaa, within: null }
    expect(told('without', only).how).toMatch(/only holding measured/)
    expect(told('risk_share', only).how).toMatch(/is zero/)
    const flat = { ...aaa, against: { ...against, beta: null } }
    expect(told('beta', flat).how).toMatch(/is zero/)
  })

  it('knows how rough a Sharpe ratio is', () => {
    expect(sharpeMargin(0, 1)).toBeCloseTo(1.96)
    expect(sharpeMargin(25, 4)).toBeCloseTo((1.96 * 1.25) / 2)
  })
})

describe('slices', () => {
  it('adds up weight and risk by group, riskiest first', () => {
    expect(slices(RISK, 'holding').map((s) => [s.name, s.weight, s.risk])).toEqual([
      ['AAA', 60, 75],
      ['BBB', 40, 25],
    ])
    expect(slices(RISK, 'currency')).toEqual([{ name: 'CAD', weight: 100, risk: 100, value: 1e4 }])
    expect(slices(RISK, 'kind').map((s) => s.name)).toEqual(['Stocks', 'ETFs'])
    expect(slices(RISK, 'sector').map((s) => s.name)).toEqual(['Energy', 'ETFs'])
  })
})

describe('headline', () => {
  it('puts the main figures in dollars and plain words', () => {
    const all = Object.fromEntries(facts(RISK).map((f) => [f.label, f]))
    expect(all['Most days stay within']?.value).toBe('± $101') // 16% / √252 of 10,000
    expect(all['1 day in 20 lost at least']).toMatchObject({ value: '$150' })
    const calm = { ...RISK, portfolio: { ...measures, var95: 0.01, shortfall95: -0.02 } }
    expect(facts(calm)[1]).toMatchObject({
      value: '$0',
      detail: 'Fewer than 1 day in 20 lost anything',
    })
    const cash = { ...RISK, portfolio: { ...measures, var95: 0.01, worst_day: 0.01 } }
    expect(facts(cash)[1]?.detail).toMatch(/No day in this window lost/)
    expect(all['Diversification removes']?.value).toBe('20%')
    expect(all['As concentrated as']?.value).toBe('1.9 equal holdings')
    expect(facts({ ...RISK, portfolio: null })).toEqual([])
  })
})

it('draws the falls and the volatility, with the benchmark if there is one', () => {
  const plot = riskPlot(RISK, ['a', 'b'])
  expect(plot.panes.map((p) => p.series.length)).toEqual([2, 2])
  expect(plot.panes[0]?.series[0]?.points?.at(-1)?.value).toBeCloseTo(-20)
  const alone = riskPlot({ ...RISK, benchmark_growth: [] }, ['a', 'b'])
  expect(alone.panes.map((p) => p.series.length)).toEqual([1, 1])
})
