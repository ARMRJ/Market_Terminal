import { Pause, Play } from 'lucide-react'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/utils'
import type { RadarMode } from './radar'
import type { RadarLayer } from './useRadarLayer'

const MODES = [
  { value: 'off', label: 'Off', title: 'No radar' },
  { value: 'rain', label: 'Rain', title: 'Radar as rain rate, mm/h (North America)' },
  { value: 'snow', label: 'Snow', title: 'Radar as snowfall rate, cm/h (North America)' },
] as const

/** Off / Rain / Snow, play the last hour, and the time of the image showing. */
export function RadarControls({
  mode,
  onMode,
  layer,
  formatTime,
}: {
  mode: RadarMode
  onMode(mode: RadarMode): void
  layer: RadarLayer
  formatTime(unixS: number): string
}) {
  const { playing, setPlaying, stale, current } = layer
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-2xs uppercase tracking-wider text-fg-subtle">Radar</span>
      <Segmented<RadarMode> label="Radar" options={MODES} value={mode} onChange={onMode} />
      {mode !== 'off' && (
        <>
          <button
            type="button"
            aria-label={playing ? 'Stop radar loop' : 'Play the last hour of radar'}
            title={playing ? 'Stop' : 'Play the last hour'}
            onClick={() => setPlaying(!playing)}
            className="grid size-5 place-items-center rounded-sm text-fg-muted hover:bg-surface-3 hover:text-fg"
          >
            {playing ? <Pause size={11} /> : <Play size={11} />}
          </button>
          <span
            className={cn('num text-2xs', stale ? 'text-warn' : 'text-fg')}
            title={stale ? 'The newest radar image is over 30 minutes old' : 'Image time'}
          >
            {current === undefined ? '—' : formatTime(current)}
            {stale && ' old'}
          </span>
        </>
      )}
    </div>
  )
}
