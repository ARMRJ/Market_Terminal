import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { api, errorMessage } from '@/api/client'
import { useQuotes } from '../w/useQuotes'
import type { Window } from './risk'

const POLL_MS = 5 * 60_000
const NONE: string[] = []

/**
 * Risk measures for an account's holdings. Tickers that aren't in the database yet are added
 * one by one, and the figures are read again as their prices arrive.
 */
export function useRisk(
  account: string,
  benchmark: string,
  /** When the benchmark was saved, so that a change to it is a new question. */
  version: string | undefined,
  window: Window,
  without: string[],
  /** False until the benchmark's version is known. */
  enabled: boolean,
) {
  const query = useQuery({
    // Under 'portfolio', so an import or a ticker change refreshes it too.
    queryKey: ['portfolio', 'risk', account, benchmark, version ?? '', window, ...without],
    enabled,
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/portfolio/risk', {
        params: { query: { account, benchmark, window, without } },
        signal,
      })
      if (error || !data) throw new Error(errorMessage(error, 'Could not measure the risk'))
      return data
    },
    // Keep showing the figures while others load, but never another account's.
    placeholderData: (previous, query) => (query?.queryKey[2] === account ? previous : undefined),
  })
  const quotes = useQuotes(query.data?.symbols ?? NONE, POLL_MS)
  const { refetch } = query
  useEffect(() => {
    if (quotes.dataUpdatedAt) void refetch()
  }, [quotes.dataUpdatedAt, refetch])
  // isPlaceholderData: these are still the figures of the previous choice.
  return { ...query, adding: quotes.adding, addErrors: quotes.addErrors }
}
