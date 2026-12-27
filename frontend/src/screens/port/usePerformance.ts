import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { api, errorMessage } from '@/api/client'
import { useQuotes } from '../w/useQuotes'
import type { BenchmarkIn } from './performance'

const POLL_MS = 5 * 60_000
const NONE: string[] = []

/**
 * Returns for an account against a saved benchmark. The tickers they need (sold holdings,
 * benchmark parts, exchange rates) are added to the database the first time, one by one, and
 * the figures are read again as their prices arrive.
 */
export function usePerformance(account: string, benchmark: string) {
  const query = useQuery({
    // Under 'portfolio', so an import or a ticker change refreshes it too.
    queryKey: ['portfolio', 'performance', account, benchmark],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/portfolio/performance', {
        params: { query: { account, benchmark } },
        signal,
      })
      if (error || !data) throw new Error(errorMessage(error, 'Could not calculate returns'))
      return data
    },
    // Keep showing the figures while another benchmark loads, but never another account's.
    placeholderData: (previous, query) => (query?.queryKey[2] === account ? previous : undefined),
  })
  const quotes = useQuotes(query.data?.symbols ?? NONE, POLL_MS)
  const { refetch } = query
  useEffect(() => {
    if (quotes.dataUpdatedAt) void refetch()
  }, [quotes.dataUpdatedAt, refetch])
  // isPlaceholderData: these are still the previous benchmark's figures.
  return { ...query, adding: quotes.adding, addErrors: quotes.addErrors }
}

const benchmarksKey = ['portfolio-benchmarks'] as const

export function useBenchmarks() {
  return useQuery({
    queryKey: benchmarksKey,
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/portfolio/benchmarks', { signal })
      if (error || !data) throw new Error(errorMessage(error, 'Could not load benchmarks'))
      return data
    },
  })
}

function useRefresh() {
  const client = useQueryClient()
  return () => {
    // Not waited for: recalculating takes a moment, and the editor can close before that.
    void client.invalidateQueries({ queryKey: ['portfolio', 'performance'] })
    return client.invalidateQueries({ queryKey: benchmarksKey })
  }
}

export function useSaveBenchmark() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: async (body: BenchmarkIn) => {
      const { data, error } = await api.PUT('/api/portfolio/benchmarks', { body })
      if (error || !data) throw new Error(errorMessage(error, 'Could not save the benchmark'))
      return data
    },
    onSuccess: refresh,
  })
}

export function useDeleteBenchmark() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: async (name: string) => {
      const { error } = await api.DELETE('/api/portfolio/benchmarks', {
        params: { query: { name } },
      })
      if (error) throw new Error(errorMessage(error, 'Could not delete the benchmark'))
    },
    onSuccess: refresh,
  })
}
