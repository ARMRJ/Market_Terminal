import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api } from '@/api/client'
import type { RadarKind } from './radar'

/** The source's own colour scale. Fetched as data: an <img> address can't carry the token. */
export function RadarLegend({ kind }: { kind: RadarKind }) {
  const { data } = useQuery({
    queryKey: ['radar-legend', kind],
    queryFn: async ({ signal }): Promise<Blob> => {
      const { data, error } = await api.GET('/api/weather/radar/{kind}/legend.png', {
        params: { path: { kind } },
        parseAs: 'blob',
        signal,
      })
      if (error || !data) throw new Error('Could not load the radar legend')
      return data as Blob
    },
    staleTime: Number.POSITIVE_INFINITY,
  })
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!data) return
    const next = URL.createObjectURL(data)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [data])
  if (!url) return null
  return (
    <img
      src={url}
      alt={kind === 'rain' ? 'Rain rate, mm/h' : 'Snowfall rate, cm/h'}
      className="pointer-events-none absolute bottom-6 left-2 max-h-[45%] rounded-sm opacity-85"
    />
  )
}
