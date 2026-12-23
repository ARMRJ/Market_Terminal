import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage } from '@/api/client'

const newsKey = (query: string) => ['news', query] as const

/**
 * Headlines matching `query` (all words, case ignored), polled every `pollMs` from our API,
 * which reads the store. The backend fetches the feeds on its own schedule
 * (`MT_NEWS_REFRESH_MINUTES`); `refresh` asks it to fetch them all now.
 */
export function useNews(query: string, pollMs: number) {
  const client = useQueryClient()
  const params = { query: { q: query } }

  const news = useQuery({
    queryKey: newsKey(query),
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/news', { params, signal })
      if (error || !data) throw new Error(errorMessage(error, 'Could not load news'))
      return data
    },
    refetchInterval: pollMs,
    placeholderData: keepPreviousData,
  })

  const refresh = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/news/refresh', { params })
      if (error || !data) throw new Error(errorMessage(error, 'Could not refresh the feeds'))
      return data
    },
    // Other NEWS panels (other searches) pick the new items up at their next poll.
    onSuccess: (data) => client.setQueryData(newsKey(query), data),
  })

  return { news, refresh }
}
