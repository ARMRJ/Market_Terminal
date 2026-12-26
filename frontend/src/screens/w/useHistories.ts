import { keepPreviousData, type UseQueryResult, useQueries } from '@tanstack/react-query'
import { api, errorMessage } from '@/api/client'
import { type Histories, type History, type HistoryPeriod, needsBars } from './graphics'
import type { Column } from './sheet'
import type { Quote } from './useQuotes'

/** The most symbols the API takes in one request. */
const MAX_IDS = 200
/** Past prices rarely change; the last one comes with the quotes. */
const REFRESH_MS = 10 * 60_000

interface Loaded {
  period: HistoryPeriod
  bySymbol: Record<string, History>
}

/** Plain data, so that the query library can tell when nothing changed. */
function combine(results: UseQueryResult<Loaded>[]): {
  histories: Histories
  error: string | null
} {
  const histories: Histories = {}
  for (const { data } of results) if (data) histories[data.period] = data.bySymbol
  return { histories, error: results.find((r) => r.error)?.error?.message ?? null }
}

/** The prices the sheet's chart columns draw: one request per period, however many columns. */
export function useHistories(columns: readonly Column[], quotes: readonly Quote[]) {
  const wanted = new Map<HistoryPeriod, boolean>()
  for (const c of columns) {
    if (c.kind !== 'chart' || c.period === '1D') continue
    wanted.set(c.period, wanted.get(c.period) || needsBars(c.chart))
  }
  // Only series that have data. A new date asks again, so a series added a moment ago, or
  // the first price of a new day, brings its history along.
  const ready = quotes.filter((q) => q.id !== null && q.date !== null)
  const symbols = ready.map((q) => q.symbol)
  const version = ready.map((q) => `${q.symbol} ${q.date}`).join(' ')

  return useQueries({
    queries: [...wanted].map(([period, bars]) => ({
      queryKey: ['history', period, bars, version],
      queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Loaded> => {
        const parts: string[][] = []
        for (let i = 0; i < symbols.length; i += MAX_IDS) parts.push(symbols.slice(i, i + MAX_IDS))
        const loaded = await Promise.all(
          parts.map(async (ids) => {
            const { data, error } = await api.GET('/api/history', {
              params: { query: { ids, period, bars } },
              signal,
            })
            if (error || !data) throw new Error(errorMessage(error, 'Could not load the charts'))
            return data
          }),
        )
        return { period, bySymbol: Object.fromEntries(loaded.flat().map((h) => [h.symbol, h])) }
      },
      enabled: symbols.length > 0,
      staleTime: REFRESH_MS,
      refetchInterval: REFRESH_MS,
      placeholderData: keepPreviousData,
    })),
    combine,
  })
}
