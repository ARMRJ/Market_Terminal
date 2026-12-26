import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '@/api/client'
import type { components } from '@/api/schema'

export type Quote = components['schemas']['Quote']

/** The most symbols the API takes in one request. */
const MAX_IDS = 200

const quotesKey = (symbols: readonly string[]) => ['quotes', ...symbols] as const

/**
 * Quotes for `symbols`, polled every `pollMs`. Symbols the backend doesn't know yet are
 * added once each (looked up with the provider, history downloaded), like typing them in G.
 * `addErrors` holds the reason a symbol couldn't be added.
 */
export function useQuotes(symbols: readonly string[], pollMs: number) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: quotesKey(symbols),
    queryFn: async ({ signal }) => {
      const parts: string[][] = []
      for (let i = 0; i < symbols.length; i += MAX_IDS) parts.push(symbols.slice(i, i + MAX_IDS))
      const quotes = await Promise.all(
        parts.map(async (ids) => {
          const { data, error } = await api.GET('/api/quotes', {
            params: { query: { ids } },
            signal,
          })
          if (error || !data) throw new Error(errorMessage(error, 'Could not load quotes'))
          return data
        }),
      )
      return quotes.flat()
    },
    enabled: symbols.length > 0,
    refetchInterval: pollMs,
    placeholderData: keepPreviousData,
  })

  const tried = useRef(new Set<string>())
  const [addErrors, setAddErrors] = useState<Record<string, string>>({})
  const unknown = (query.data ?? []).filter((q) => q.id === null).map((q) => q.symbol)
  const unknownKey = unknown.join(' ')

  // biome-ignore lint/correctness/useExhaustiveDependencies: unknownKey stands for `unknown`
  useEffect(() => {
    const todo = unknown.filter((s) => !tried.current.has(s))
    if (todo.length === 0) return
    for (const s of todo) tried.current.add(s)
    // One at a time: each add downloads a full history from the provider.
    void (async () => {
      for (const symbol of todo) {
        const { error } = await api.POST('/api/series', { body: { symbol } })
        if (error) setAddErrors((e) => ({ ...e, [symbol]: errorMessage(error, 'Unknown') }))
        await client.invalidateQueries({ queryKey: ['quotes'] })
      }
    })()
  }, [unknownKey, client])

  const adding = unknown.filter((s) => !(s in addErrors))
  return { ...query, addErrors, adding }
}
