import type { SeriesInfo } from '@/api/client'
import { filterSeries, hasProblem, statusOf, usageWarning } from './database'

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
