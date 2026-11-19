import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage, type SeriesData } from '@/api/client'

/** Poll quickly while a series has no data yet (the startup ingest is probably running). */
const EMPTY_POLL_MS = 3_000
const POLL_MS = 10 * 60_000

export const seriesKey = (id: string) => ['series', id.toUpperCase()] as const

async function fetchSeries(id: string, signal: AbortSignal): Promise<SeriesData> {
  const { data, error } = await api.GET('/api/series/{series_id}', {
    params: { path: { series_id: id } },
    signal,
  })
  if (error || !data) throw new Error(errorMessage(error, `Could not load ${id}`))
  return data
}

export function useSeries(ids: string[]) {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: seriesKey(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchSeries(id, signal),
      retry: false,
      refetchInterval: (query: { state: { data?: SeriesData } }) =>
        query.state.data && query.state.data.points.length === 0 ? EMPTY_POLL_MS : POLL_MS,
    })),
  })
}

/** Ask the backend to fetch from the provider now, then reload the chart data. */
export function useRefreshSeries() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await api.POST('/api/series/{series_id}/refresh', {
        params: { path: { series_id: id } },
      })
      if (error || !data) throw new Error(errorMessage(error, `Could not refresh ${id}`))
      return data
    },
    onSettled: (_data, _error, id) => client.invalidateQueries({ queryKey: seriesKey(id) }),
  })
}
