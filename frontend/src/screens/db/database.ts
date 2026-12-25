/** Pure logic of the DB screen: what state each series is in, and which rows to show. */
import type { SeriesData, SeriesInfo } from '@/api/client'

export type Status = 'ok' | 'updating' | 'error' | 'empty'

export function statusOf(s: SeriesInfo): Status {
  if (s.updating) return 'updating'
  if (s.last_ingest?.status === 'error') return 'error'
  if (s.last_date === null) return 'empty'
  return 'ok'
}

const STATUS_TEXT: Record<Status, string> = {
  ok: 'OK',
  updating: 'Updating…',
  error: 'Failed',
  empty: 'No data',
}

export function statusText(s: SeriesInfo): string {
  return STATUS_TEXT[statusOf(s)]
}

/** The last fetch failed, or nothing was ever stored. */
export function hasProblem(s: SeriesInfo): boolean {
  const status = statusOf(s)
  return status === 'error' || status === 'empty'
}

const CLASS_NAMES: Record<string, string> = {
  EQ: 'Stock',
  ETF: 'ETF',
  FUND: 'Fund',
  CRYPTO: 'Crypto',
  INDEX: 'Index',
  FUT: 'Future',
  FX: 'FX',
  RATE: 'Rate',
  MACRO: 'Economic',
}

export const className = (assetClass: string) => CLASS_NAMES[assetClass] ?? assetClass

/** Series matching every word of `filter` (id, name, class, source, unit or frequency). */
export function filterSeries(
  series: SeriesInfo[],
  filter: string,
  problemsOnly: boolean,
): SeriesInfo[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  return series.filter((s) => {
    if (problemsOnly && !hasProblem(s)) return false
    const text = [s.id, s.title, className(s.asset_class), s.source_name, s.unit, s.frequency]
      .join(' ')
      .toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** What to warn about before removing a series: the places that would add it back. */
export function usageWarning(usage: { watchlists: string[]; positions: string[] }): string | null {
  const places = [
    usage.watchlists.length > 0 && `watchlists: ${usage.watchlists.join(', ')}`,
    usage.positions.length > 0 && `portfolio: ${usage.positions.join(', ')}`,
  ].filter((p): p is string => p !== false)
  return places.length > 0 ? `Used in ${places.join('; ')}. Opening those will add it again.` : null
}

export interface DateRange {
  /** ISO dates (inclusive), or empty for no limit. */
  from: string
  to: string
}

/** One date of a series. Value series only have `value`. */
export interface DataRow {
  time: string
  value: number | null
  open?: number
  high?: number
  low?: number
  adjClose?: number
  volume?: number | null
  dividend?: number
  gain?: number
  split?: number
}

/** The stored data of a series as table rows, newest first, within `range`. */
export function dataRows(data: SeriesData, range: DateRange): DataRow[] {
  const rows = new Map<string, DataRow>()
  if (data.bars) {
    for (const b of data.bars) {
      rows.set(b.time, {
        time: b.time,
        value: b.close,
        open: b.open,
        high: b.high,
        low: b.low,
        adjClose: b.adj_close,
        volume: b.volume,
      })
    }
  } else {
    for (const p of data.points) rows.set(p.time, { time: p.time, value: p.value })
  }
  const events = [
    ['dividend', data.dividends],
    ['gain', data.capital_gains],
    ['split', data.splits],
  ] as const
  for (const [key, list] of events) {
    for (const e of list) {
      // An ex-date without trading still gets its row.
      const row = rows.get(e.time) ?? { time: e.time, value: null }
      rows.set(e.time, { ...row, [key]: e.value })
    }
  }
  return [...rows.values()]
    .filter((r) => (!range.from || r.time >= range.from) && (!range.to || r.time <= range.to))
    .sort((a, b) => (a.time < b.time ? 1 : -1))
}

/** Most series one workbook may hold (the API's limit). */
export const MAX_EXPORT = 100

/** What the export button covers: the ticked series still listed, else the open one. */
export function exportIds(listed: SeriesInfo[], ticked: string[], open: string | null): string[] {
  const visible = new Set(listed.map((s) => s.id))
  const chosen = ticked.filter((id) => visible.has(id))
  if (chosen.length > 0) return chosen
  return open ? [open] : []
}

/** Query string of the Excel export. */
export function exportQuery(ids: string[], range: DateRange): string {
  const query = new URLSearchParams(ids.map((id) => ['ids', id]))
  if (range.from) query.set('start', range.from)
  if (range.to) query.set('end', range.to)
  return query.toString()
}

/** Suggested file name, e.g. "EQ-AAPL 2026-12-24.xlsx" or "market-data 2026-12-24.xlsx". */
export function exportName(ids: string[], today: Date): string {
  const [only] = ids
  const base = ids.length === 1 && only ? only.replace(/[^\w.-]+/g, '-') : 'market-data'
  return `${base} ${today.toLocaleDateString('en-CA')}.xlsx`
}
