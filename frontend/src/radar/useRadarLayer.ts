import { useEffect, useState } from 'react'
import { isStale, type RadarLayers, type RadarMode, radarTileUrl } from './radar'
import { useRadar } from './useRadar'

/** Keeps `map`'s radar in step with `mode`, and holds what the controls show. */
export function useRadarLayer(
  map: { setRadar(radar: RadarLayers | null): void } | null,
  mode: RadarMode,
) {
  const [playing, setPlaying] = useState(false)
  const [tileError, setTileError] = useState(false)
  const { data, frames, current, error } = useRadar(mode, playing)
  const kept = frames.join()
  const maxZoom = data?.max_zoom ?? 0
  useEffect(() => {
    if (!map) return
    if (mode === 'off' || !kept || current === undefined) {
      map.setRadar(null)
      return
    }
    const address = (frame: number) => radarTileUrl(window.location.origin, mode, frame)
    map.setRadar({
      tiles: kept.split(',').map((f) => address(Number(f))),
      current: address(current),
      maxZoom,
      onTileError: () => setTileError(true),
    })
  }, [map, mode, kept, current, maxZoom])
  const newest = data?.frames.at(-1)
  // A missed tile is worth a warning until the next image or mode change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are the triggers
  useEffect(() => setTileError(false), [mode, newest])

  return {
    playing,
    setPlaying,
    /** Unix time of the image showing. */
    current,
    source: data?.source,
    stale: newest !== undefined && isStale(newest, Date.now() / 1000),
    error:
      mode === 'off' ? null : (error ?? (tileError ? 'some radar tiles could not load' : null)),
  }
}

export type RadarLayer = ReturnType<typeof useRadarLayer>
