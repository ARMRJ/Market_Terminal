/**
 * Typed API client. Types come from the backend's OpenAPI schema: run `make gen-client`
 * after changing an endpoint or response model; never edit schema.d.ts by hand.
 */
import { QueryClient } from '@tanstack/react-query'
import createClient from 'openapi-fetch'
import { sessionToken, TOKEN_HEADER } from '@/shell/api'
import type { components, paths } from './schema'

export type SeriesInfo = components['schemas']['SeriesInfo']
export type SeriesData = components['schemas']['SeriesData']
export type Point = components['schemas']['Point']

export const api = createClient<paths>({ baseUrl: '' })

api.use({
  async onRequest({ request }) {
    const token = await sessionToken()
    if (token) request.headers.set(TOKEN_HEADER, token)
    return request
  },
})

/** The API's error message (FastAPI puts it in `detail`), or a generic one. */
export function errorMessage(error: unknown, fallback = 'Request failed'): string {
  if (error && typeof error === 'object' && 'detail' in error) {
    const { detail } = error as { detail: unknown }
    if (typeof detail === 'string') return detail
  }
  return error instanceof Error ? error.message : fallback
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 60_000, retry: 1, refetchOnWindowFocus: false },
  },
})
