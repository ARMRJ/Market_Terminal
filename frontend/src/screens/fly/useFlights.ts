import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, errorMessage } from '@/api/client'
import type { FlightsResponse, View } from './flights'

/**
 * Aircraft in `view` (already rounded with roundView, so small pans reuse the query), polled
 * every `pollMs`. After a rate limit, waits as long as the API says before asking again.
 */
export function useFlights(view: View | null, pollMs: number) {
  return useQuery({
    queryKey: ['flights', view?.lamin, view?.lomin, view?.lamax, view?.lomax],
    queryFn: async ({ signal }): Promise<FlightsResponse> => {
      if (!view) throw new Error('No view')
      const { data, error } = await api.GET('/api/flights', { params: { query: view }, signal })
      if (error || !data) throw new Error(errorMessage(error, 'Could not load flights'))
      return data
    },
    enabled: view !== null,
    staleTime: 0,
    refetchInterval: (query) => {
      const wait = query.state.data?.retry_after
      return wait ? Math.max(pollMs, wait * 1000) : pollMs
    },
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
  })
}
