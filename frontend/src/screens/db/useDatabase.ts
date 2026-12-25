import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, errorMessage, type SeriesInfo } from '@/api/client'
import { nativeApi } from '@/shell/bridge'
import { type DateRange, exportName, exportQuery } from './database'

const DATABASE_KEY = ['database'] as const
const POLL_MS = 15_000

/** Every stored series, and the state of the backups. */
export function useDatabase() {
  const series = useQuery({
    queryKey: [...DATABASE_KEY, 'series'],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/series', { signal })
      if (error || !data) throw new Error(errorMessage(error, 'Could not load the series'))
      return data
    },
    refetchInterval: POLL_MS,
  })
  const status = useQuery({
    queryKey: [...DATABASE_KEY, 'status'],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/database', { signal })
      if (error || !data) throw new Error(errorMessage(error, 'Could not load the backup status'))
      return data
    },
    refetchInterval: POLL_MS,
  })
  return { series, status }
}

export function useRefresh() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.POST('/api/series/{series_id}/refresh', {
        params: { path: { series_id: id } },
      })
      if (error) throw new Error(errorMessage(error, `Could not refresh ${id}`))
    },
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: DATABASE_KEY })
      // All open charts: a panel may know this series by a short name (AAPL for EQ:AAPL).
      await client.invalidateQueries({ queryKey: ['series'] })
    },
  })
}

/** Where a series is used; asked before removing it. */
export function useUsage(id: string) {
  return useQuery({
    queryKey: [...DATABASE_KEY, 'usage', id],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/series/{series_id}/usage', {
        params: { path: { series_id: id } },
        signal,
      })
      if (error || !data) throw new Error(errorMessage(error, `Could not check ${id}`))
      return data
    },
    staleTime: 0,
  })
}

export function useRemove() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.DELETE('/api/series/{series_id}', {
        params: { path: { series_id: id } },
      })
      if (error) throw new Error(errorMessage(error, `Could not remove ${id}`))
    },
    onSuccess: (_data, id) => {
      client.setQueryData<SeriesInfo[]>([...DATABASE_KEY, 'series'], (old) =>
        old?.filter((s) => s.id !== id),
      )
    },
    onSettled: () => client.invalidateQueries({ queryKey: DATABASE_KEY }),
  })
}

/**
 * Save series to an Excel file. On desktop the launcher asks where and downloads it (the
 * webview has no downloads); in a browser it is a normal download. Resolves to where it was
 * saved, or null if cancelled.
 */
export function useExport() {
  return useMutation({
    mutationFn: async ({ ids, range }: { ids: string[]; range: DateRange }) => {
      const name = exportName(ids, new Date())
      const native = await nativeApi()
      if (native) return native.save_export(exportQuery(ids, range), name)

      const { data, error } = await api.GET('/api/export/series.xlsx', {
        params: { query: { ids, start: range.from || undefined, end: range.to || undefined } },
        parseAs: 'blob',
      })
      if (error || !data) throw new Error(errorMessage(error, 'Could not export'))
      const url = URL.createObjectURL(data as Blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
      return `your downloads as ${name}`
    },
  })
}
