import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'

/** Known series matching the name being typed. */
export function useSeriesSearch(fragment: string, enabled: boolean) {
  return useQuery({
    queryKey: ['series-search', fragment],
    queryFn: async ({ signal }) => {
      const { data } = await api.GET('/api/series/search', {
        params: { query: { q: fragment, limit: 8 } },
        signal,
      })
      return data ?? []
    },
    enabled: enabled && fragment.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })
}
