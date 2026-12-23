import { describe, expect, it } from 'vitest'
import {
  describeImport,
  formatMoney,
  formatPct,
  formatQty,
  kindLabel,
  type Portfolio,
  type Position,
  symbolsToWatch,
} from './portfolio'

const position = (over: Partial<Position>): Position => ({
  symbol: 'AAA',
  name: 'Acme',
  asset_class: 'Equity',
  quantity: 10,
  avg_cost: 10,
  book_value: 100,
  quote_symbol: 'AAA.TO',
  price_currency: 'CAD',
  price: 11,
  price_date: '2026-12-31',
  price_source: 'quote',
  fx: 1,
  market_value: 110,
  unrealized: 10,
  unrealized_pct: 10,
  day_change: null,
  day_change_pct: null,
  weight: 100,
  income: 0,
  realized: 0,
  gap_quantity: null,
  ...over,
})

describe('formatting', () => {
  it('formats money with separators and signs', () => {
    expect(formatMoney(12345.678)).toBe('12,345.68')
    expect(formatMoney(-5)).toBe('-5.00')
    expect(formatMoney(5, true)).toBe('+5.00')
    expect(formatMoney(null)).toBe('—')
  })
  it('formats percents and units', () => {
    expect(formatPct(1.234)).toBe('+1.23%')
    expect(formatPct(-0.5)).toBe('-0.50%')
    expect(formatQty(1000)).toBe('1,000')
    expect(formatQty(1.23456)).toBe('1.2346')
  })
})

describe('symbolsToWatch', () => {
  it('lists quote symbols and the FX needed for foreign listings', () => {
    const portfolio = {
      currency: 'CAD',
      positions: [
        position({}),
        position({ symbol: 'QQQX', quote_symbol: 'QQQX', price_currency: 'USD' }),
      ],
    } as Portfolio
    expect(symbolsToWatch(portfolio)).toEqual(['AAA.TO', 'QQQX', 'USDCAD'])
    expect(symbolsToWatch(undefined)).toEqual([])
  })
})

describe('labels', () => {
  it('calls positive fees rebates', () => {
    expect(kindLabel('fee', 9.99)).toBe('Rebate')
    expect(kindLabel('fee', -100)).toBe('Fee')
    expect(kindLabel('stock_dividend', 0)).toBe('Stock dividend')
  })
  it('describes import results', () => {
    const base = {
      name: 'f.csv',
      kind: 'transactions',
      account: '9999',
      as_of: null,
      rows: 10,
      added: 4,
      duplicate: false,
      error: null,
      warnings: [],
    }
    expect(describeImport(base)).toBe('f.csv: 4 of 10 transactions new')
    expect(describeImport({ ...base, duplicate: true })).toBe('f.csv: already imported')
    expect(describeImport({ ...base, error: 'bad' })).toBe('f.csv: bad')
  })
})
