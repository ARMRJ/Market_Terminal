import type { SeriesData, SeriesInfo } from '@/api/client'
import {
  dataRows,
  exportIds,
  exportName,
  exportQuery,
  filterSeries,
  hasProblem,
  statusOf,
  usageWarning,
} from './database'

function series(id: string, patch: Partial<SeriesInfo> = {}): SeriesInfo {
  return {
    id,
    title: id,
    kind: 'values',
    unit: 'Percent',
    currency: '',
    frequency: 'Monthly',
    source_name: 'Statistics Canada',
    asset_class: id.split(':')[0] ?? '',
    attributes: {},
    description: '',
    sources: [],
    first_date: '2020-01-01',
    last_date: '2026-10-01',
    as_of: null,
    last_ingest: { status: 'ok', finished_at: '2026-11-18T22:00:00Z', rows: 1, error: null },
    updating: false,
    built_in: false,
    ...patch,
  }
}

const failed = { status: 'error', finished_at: '2026-11-18T22:00:00Z', rows: 0, error: 'down' }

describe('statusOf', () => {
  it('tells apart ok, updating, failed and empty', () => {
    expect(statusOf(series('EQ:A'))).toBe('ok')
    expect(statusOf(series('EQ:A', { updating: true, last_ingest: failed }))).toBe('updating')
    expect(statusOf(series('EQ:A', { last_ingest: failed }))).toBe('error')
    expect(statusOf(series('EQ:A', { last_date: null, last_ingest: null }))).toBe('empty')
  })

  it('counts failed and empty as problems, but not updating', () => {
    expect(hasProblem(series('EQ:A', { last_ingest: failed }))).toBe(true)
    expect(hasProblem(series('EQ:A', { last_date: null }))).toBe(true)
    expect(hasProblem(series('EQ:A', { last_date: null, updating: true }))).toBe(false)
  })
})

describe('filterSeries', () => {
  const all = [
    series('MACRO:CA.CPI', { title: 'Canada CPI' }),
    series('EQ:AAPL', { title: 'Apple', source_name: 'Yahoo Finance', last_ingest: failed }),
  ]
  const ids = (filter: string, problems = false) =>
    filterSeries(all, filter, problems).map((s) => s.id)

  it('matches every word across the columns', () => {
    expect(ids('')).toEqual(['MACRO:CA.CPI', 'EQ:AAPL'])
    expect(ids('yahoo stock')).toEqual(['EQ:AAPL'])
    expect(ids('economic CPI')).toEqual(['MACRO:CA.CPI'])
    expect(ids('yahoo cpi')).toEqual([])
  })

  it('can show only problems', () => {
    expect(ids('', true)).toEqual(['EQ:AAPL'])
  })
})

describe('usageWarning', () => {
  it('names the places that use the series', () => {
    expect(usageWarning({ watchlists: [], positions: [] })).toBeNull()
    expect(usageWarning({ watchlists: ['Tech', 'All'], positions: ['ABC'] })).toBe(
      'Used in watchlists: Tech, All; portfolio: ABC. Opening those will add it again.',
    )
  })
})

describe('dataRows', () => {
  const bar = { open: 1, high: 3, low: 0.5, close: 2, adj_close: 1.9, volume: 10 }
  const stock: SeriesData = {
    series: series('EQ:A', { kind: 'bars' }),
    points: [],
    bars: [
      { time: '2026-11-16', ...bar },
      { time: '2026-11-18', ...bar },
    ],
    dividends: [
      { time: '2026-11-17', value: 0.5 },
      { time: '2026-11-18', value: 0.1 },
    ],
    capital_gains: [],
    splits: [],
  }

  it('lists prices with dividends, newest first', () => {
    const rows = dataRows(stock, { from: '', to: '' })
    expect(rows.map((r) => [r.time, r.value, r.dividend])).toEqual([
      ['2026-11-18', 2, 0.1],
      ['2026-11-17', null, 0.5], // an ex-date without trading
      ['2026-11-16', 2, undefined],
    ])
  })

  it('limits both ends, inclusive', () => {
    const rows = dataRows(stock, { from: '2026-11-17', to: '2026-11-17' })
    expect(rows.map((r) => r.time)).toEqual(['2026-11-17'])
  })
})

describe('export', () => {
  const listed = [series('EQ:A'), series('EQ:B')]

  it('takes the ticked series that are still listed, else the open one', () => {
    expect(exportIds(listed, ['EQ:B', 'EQ:GONE'], 'EQ:A')).toEqual(['EQ:B'])
    expect(exportIds(listed, [], 'EQ:A')).toEqual(['EQ:A'])
    expect(exportIds(listed, [], null)).toEqual([])
  })

  it('builds the query and file name', () => {
    expect(exportQuery(['INDEX:^GSPC', 'EQ:B'], { from: '2026-01-01', to: '' })).toBe(
      'ids=INDEX%3A%5EGSPC&ids=EQ%3AB&start=2026-01-01',
    )
    const day = new Date(2026, 11, 24)
    expect(exportName(['INDEX:^GSPC'], day)).toBe('INDEX-GSPC 2026-12-24.xlsx')
    expect(exportName(['EQ:A', 'EQ:B'], day)).toBe('market-data 2026-12-24.xlsx')
  })
})
