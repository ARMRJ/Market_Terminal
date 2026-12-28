import { describe, expect, it } from 'vitest'
import {
  describeImport,
  formatMoney,
  formatPct,
  formatQty,
  kindLabel,
  type Portfolio,
  type Position,
  pageOf,
  readTicker,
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

describe('pageOf', () => {
  it('takes the page named in the command, whole or by its first letters', () => {
    expect(pageOf(['PERFORMANCE'], 'transactions')).toEqual({ view: 'performance' })
    expect(pageOf(['PERF'], 'positions')).toEqual({ view: 'performance' })
    expect(pageOf(['POS'], 'performance')).toEqual({ view: 'positions' })
  })
  it('falls back to the saved page, then to positions', () => {
    expect(pageOf([], 'performance')).toEqual({ view: 'performance' })
    expect(pageOf(['P'], 'transactions')).toEqual({ view: 'transactions' })
    expect(pageOf(['XYZ'], 'gone')).toEqual({ view: 'positions' })
  })
  it('opens the old Closed page as a filter on positions', () => {
    expect(pageOf([], 'closed')).toEqual({ view: 'positions', shown: 'closed' })
    expect(pageOf(['CLOSED'], 'performance')).toEqual({ view: 'positions', shown: 'closed' })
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
      skipped: [],
    }
    expect(describeImport(base)).toBe('f.csv: 4 of 10 transactions new')
    expect(describeImport({ ...base, duplicate: true })).toBe('f.csv: already imported')
    expect(describeImport({ ...base, error: 'bad' })).toBe('f.csv: bad')
  })
  it('says which rows of an import could not be read, and why', () => {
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
      skipped: ['f.csv, line 3: bad date'],
    }
    expect(describeImport(base)).toBe(
      'f.csv: 4 of 10 transactions new. 1 row could not be read: line 3: bad date',
    )
    expect(describeImport({ ...base, duplicate: true })).toBe(
      'f.csv: already imported. 1 row could not be read: line 3: bad date',
    )
    const skipped = [3, 4, 5, 6, 7, 8, 9].map((n) => `f.csv, line ${n}: bad`)
    expect(describeImport({ ...base, error: 'Nothing to import.', skipped })).toBe(
      'f.csv: Nothing to import. 7 rows could not be read: line 3: bad; line 4: bad; line 5: bad; line 6: bad; line 7: bad; and 2 more',
    )
  })
})

it('keeps the old ticker when an edit is left blank', () => {
  expect(readTicker(' ABC.NE ', 'ABC.TO')).toBe('ABC.NE')
  expect(readTicker('  ', 'ABC.TO')).toBe('ABC.TO')
  expect(readTicker(null, 'ABC.TO')).toBe('ABC.TO')
})
