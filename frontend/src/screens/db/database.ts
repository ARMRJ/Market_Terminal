/** Pure logic of the DB screen: what state each series is in, and which rows to show. */
import type { SeriesInfo } from '@/api/client'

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
