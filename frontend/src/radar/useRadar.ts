import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, errorMessage } from '@/api/client'
import { type RadarFrames, type RadarKind, type RadarMode, shownFrames } from './radar'

/** New images come every 6 minutes. */
const POLL_MS = 2 * 60_000
const FRAME_MS = 500
/** Hold the newest frame a little longer before the loop restarts. */
const LAST_FRAME_MS = 1500

/** Radar frames for `mode`, and the one to show now (moving while `playing`). */
export function useRadar(mode: RadarMode, playing: boolean) {
  const query = useQuery({
    queryKey: ['radar', mode],
    queryFn: async ({ signal }): Promise<RadarFrames> => {
      const { data, error } = await api.GET('/api/weather/radar/{kind}', {
        params: { path: { kind: mode as RadarKind } },
        signal,
      })
      if (error || !data) throw new Error(errorMessage(error, 'Could not load radar'))
      return data
    },
    enabled: mode !== 'off',
    refetchInterval: POLL_MS,
  })
  const data = mode === 'off' ? undefined : query.data
  const frames = shownFrames(data?.frames ?? [], playing)

  const [step, setStep] = useState(0)
  const index = playing && frames.length > 0 ? step % frames.length : frames.length - 1
  const last = index === frames.length - 1
  useEffect(() => {
    if (!playing || frames.length < 2) return
    const timer = setTimeout(() => setStep(last ? 0 : index + 1), last ? LAST_FRAME_MS : FRAME_MS)
    return () => clearTimeout(timer)
  }, [playing, frames.length, index, last])

  return {
    data,
    frames,
    current: frames[index],
    error: mode === 'off' ? null : (data?.error ?? query.error?.message ?? null),
  }
}
