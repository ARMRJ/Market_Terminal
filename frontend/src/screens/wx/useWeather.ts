import { useQuery } from '@tanstack/react-query'
import { api, errorMessage } from '@/api/client'
import type { Place, Weather } from './weather'

/** Alerts are the quickest thing to change; the backend caches the rest for longer. */
const POLL_MS = 2 * 60_000

export function usePlaces(query: string, enabled: boolean) {
  return useQuery({
    queryKey: ['places', query],
    queryFn: async ({ signal }): Promise<Place[]> => {
      const { data, error } = await api.GET('/api/weather/places', {
        params: { query: { q: query } },
        signal,
      })
      if (error || !data) throw new Error(errorMessage(error, 'Place search failed'))
      if (data.error && data.places.length === 0) throw new Error(data.error)
      return data.places
    },
    enabled: enabled && query.length >= 2,
    staleTime: 60 * 60_000,
  })
}

export function useWeather(place: Place | null) {
  return useQuery({
    queryKey: ['weather', place?.lat, place?.lon, place?.timezone],
    queryFn: async ({ signal }): Promise<Weather> => {
      if (!place) throw new Error('No place')
      const { data, error } = await api.GET('/api/weather', {
        params: {
          query: {
            lat: place.lat,
            lon: place.lon,
            timezone: place.timezone,
            country: place.country_code,
          },
        },
        signal,
      })
      if (error || !data) throw new Error(errorMessage(error, 'Could not load the weather'))
      return data
    },
    enabled: place !== null,
    refetchInterval: POLL_MS,
  })
}
