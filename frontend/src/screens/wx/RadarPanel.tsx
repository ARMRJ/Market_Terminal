import { AlertTriangle } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPlaceMap, type PlaceMap } from '@/charts/placeMap'
import { readChartTheme } from '@/charts/theme'
import { RadarControls } from '@/radar/RadarControls'
import { RadarLegend } from '@/radar/RadarLegend'
import type { RadarMode } from '@/radar/radar'
import { useRadarLayer } from '@/radar/useRadarLayer'
import { clockAt, type Place } from './weather'

/** Radar for the region around `place`. The map is only loaded while radar is on. */
export function RadarPanel({
  place,
  mode,
  onMode,
}: {
  place: Place
  mode: RadarMode
  onMode(mode: RadarMode): void
}) {
  const theme = useMemo(() => readChartTheme(), [])
  const containerRef = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<PlaceMap | null>(null)
  const [basemapError, setBasemapError] = useState<string | null>(null)
  const { lat, lon } = place
  const on = mode !== 'off'

  useEffect(() => {
    const el = containerRef.current
    if (!on || !el) return
    setBasemapError(null)
    const next = createPlaceMap(el, theme, { lat, lon }, setBasemapError)
    setMap(next)
    return () => {
      setMap(null)
      next.destroy()
    }
  }, [on, theme, lat, lon])

  const layer = useRadarLayer(map, mode)
  const problem = [layer.error, on && basemapError && `map: ${basemapError}`]
    .filter(Boolean)
    .join(' · ')

  return (
    <section aria-label="Radar" className="border-b border-border">
      <div className="flex items-center gap-3 px-2 py-1">
        <RadarControls
          mode={mode}
          onMode={onMode}
          layer={layer}
          formatTime={(t) => clockAt(new Date(t * 1000).toISOString(), place.timezone)}
        />
        {problem && (
          <span className="flex min-w-0 items-center gap-1 text-2xs text-fg-muted">
            <AlertTriangle size={11} className="shrink-0 text-warn" />
            <span className="truncate">{problem}</span>
          </span>
        )}
      </div>
      {on && (
        <div className="relative h-80">
          {/* MapLibre makes its container position: relative, so it fills a positioned wrapper. */}
          <div className="absolute inset-0">
            <div ref={containerRef} className="h-full w-full" />
          </div>
          <RadarLegend kind={mode} />
          <span className="pointer-events-none absolute bottom-1 left-2 text-2xs text-fg-subtle">
            {layer.source && `${layer.source} · `}blank: no precipitation, or out of radar range
          </span>
        </div>
      )}
    </section>
  )
}
