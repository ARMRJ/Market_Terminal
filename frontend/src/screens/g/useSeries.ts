import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage, type SeriesData } from '@/api/client'

/** Poll quickly while the backend is fetching newer data, or a series has none yet. */
const UPDATING_POLL_MS = 3_000
const POLL_MS = 10 * 60_000

export const seriesKey = (id: string) => ['series', id.toUpperCase()] as const

function getSeries(id: string, signal: AbortSignal) {
  return api.GET('/api/series/{series_id}', { params: { path: { series_id: id } }, signal })
}

/**
 * Load a series. If the backend doesn't know it yet (404), ask it to add the ticker
 * (looked up with the provider, history downloaded), then load it.
 */
async function fetchSeries(id: string, signal: AbortSignal): Promise<SeriesData> {
  let result = await getSeries(id, signal)
  if (result.response.status === 404) {
    const added = await api.POST('/api/series', { body: { symbol: id }, signal })
    if (added.error || !added.data) throw new Error(errorMessage(added.error, `Unknown ${id}`))
    result = await getSeries(added.data.id, signal)
  }
  if (result.error || !result.data)
    throw new Error(errorMessage(result.error, `Could not load ${id}`))
  return result.data
}

/** Opening a series shows what is stored; newer data may follow within seconds. */
export function needsQuickPoll(data: SeriesData): boolean {
  return data.series.updating || data.points.length === 0
}

export function useSeries(ids: string[]) {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: seriesKey(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchSeries(id, signal),
      retry: false,
      refetchInterval: (query: { state: { data?: SeriesData } }) =>
        query.state.data && needsQuickPoll(query.state.data) ? UPDATING_POLL_MS : POLL_MS,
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
