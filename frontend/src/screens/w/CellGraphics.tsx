import { cn } from '@/lib/utils'
import {
  type Box,
  barOf,
  type ChartSpec,
  candleShapes,
  changeBoxes,
  type Display,
  heatOf,
  lineShape,
  type Prices,
  type RangeOf,
  rangeShare,
  resample,
  type Scale,
  type Tone,
  volumeBoxes,
} from './graphics'

const TEXT: Record<Tone, string> = { up: 'text-up', down: 'text-down', plain: 'text-series-1' }
const FILL: Record<Tone, string> = { up: 'bg-up', down: 'bg-down', plain: 'bg-series-1' }

/** Pixels a bar or candle needs to be told from the next one. */
const SLOT_PX = 4
const LABEL_PX = 60
const PADDING_PX = 20

/** A line drawn in the stretched box keeps its thickness. */
const STROKE = { fill: 'none', stroke: 'currentColor', vectorEffect: 'non-scaling-stroke' } as const

function Line({ prices, area }: { prices: Prices; area: boolean }) {
  const shape = lineShape(prices)
  if (!shape) return null
  return (
    <>
      <path
        {...STROKE}
        d={`M0 ${shape.baseline}H100`}
        className="text-fg-subtle"
        strokeWidth={1}
        strokeDasharray="2 3"
        opacity={0.6}
      />
      {area && <path d={shape.area} fill="currentColor" opacity={0.18} />}
      <path {...STROKE} d={shape.line} strokeWidth={1.25} strokeLinejoin="round" />
      {/* A dot: a line without length but with round ends, which isn't stretched. */}
      <path {...STROKE} d={`M100 ${shape.end}h0`} strokeWidth={3.5} strokeLinecap="round" />
    </>
  )
}

function Boxes({ boxes }: { boxes: readonly Box[] }) {
  return boxes.map((b) => (
    <rect
      key={b.x}
      x={b.x}
      y={b.y}
      width={b.width}
      height={b.height}
      className={b.up ? 'fill-up' : 'fill-down'}
    />
  ))
}

function Candles({ prices }: { prices: Prices }) {
  return candleShapes(prices).map((c) => (
    <g key={c.x} className={c.up ? 'text-up' : 'text-down'}>
      <path {...STROKE} d={`M${c.middle} ${c.high}V${c.low}`} strokeWidth={1} />
      <rect x={c.x} y={c.y} width={c.width} height={c.height} fill="currentColor" />
    </g>
  ))
}

function RangeBar({ range, name }: { range: RangeOf; name: string }) {
  const at = `${(rangeShare(range) ?? 0.5) * 100}%`
  return (
    <span role="img" aria-label={name} className="relative h-full min-w-0 flex-1">
      <span className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-surface-3" />
      <span
        style={{ width: at }}
        className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-series-1/50"
      />
      <span
        style={{ left: at }}
        className="absolute top-1/2 h-3 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-fg"
      />
    </span>
  )
}

export interface ChartData {
  prices: Prices | null
  /** For range charts only. */
  range: RangeOf | null
}

/** A small chart, and its number if the column shows it. */
export function ChartCell({
  spec,
  data,
  width,
  text,
  name,
}: {
  spec: ChartSpec
  data: ChartData
  /** The column's, in pixels. */
  width: number
  text: string
  /** What it shows, for screen readers. */
  name: string
}) {
  const { chart, color } = spec
  const { prices, range } = data
  if (!prices && !range) return <span className="text-fg-subtle">—</span>

  const label = spec.label && <span className="w-13 shrink-0 text-right text-fg-muted">{text}</span>
  if (range) {
    return (
      <span className="flex size-full items-center gap-2">
        <RangeBar range={range} name={name} />
        {label}
      </span>
    )
  }
  if (!prices) return null

  // Series without bars, such as exchange rates, have no candles to draw.
  const line = chart === 'line' || chart === 'area' || (chart === 'candles' && !prices.bars)
  const room = width - PADDING_PX - (spec.label ? LABEL_PX : 0)
  const drawn = { ...prices, points: resample(prices.points, room / (line ? 1 : SLOT_PX)) }
  const start = prices.base ?? prices.points[0]?.c ?? 0
  const rose = (prices.points.at(-1)?.c ?? 0) >= start
  const tone: Tone = color === 'plain' ? 'plain' : rose ? 'up' : 'down'
  return (
    <span className="flex size-full items-center gap-2">
      <svg
        role="img"
        aria-label={name}
        data-tone={tone}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className={cn('h-[18px] min-w-0 flex-1 overflow-visible', TEXT[tone])}
      >
        {line && <Line prices={drawn} area={chart === 'area'} />}
        {chart === 'updown' && <Boxes boxes={changeBoxes(drawn)} />}
        {chart === 'volume' && <Boxes boxes={volumeBoxes(drawn)} />}
        {chart === 'candles' && !line && <Candles prices={drawn} />}
      </svg>
      {label}
    </span>
  )
}

/** A number with a bar or colour behind it, or an arrow before it. */
export function NumberCell({
  display,
  value,
  scale,
  text,
}: {
  display: Display
  value: number
  scale: Scale
  text: string
}) {
  const bar = display === 'bar' ? barOf(value, scale) : null
  const heat = display === 'heat' ? heatOf(value, scale) : null
  return (
    <>
      {bar && (
        <span className="pointer-events-none absolute inset-1">
          <span
            data-graphic={bar.tone}
            style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
            className={cn('absolute inset-y-0 rounded-[1px] opacity-35', FILL[bar.tone])}
          />
        </span>
      )}
      {heat && (
        <span
          data-graphic={heat.tone}
          style={{ opacity: heat.opacity }}
          className={cn('pointer-events-none absolute inset-0', FILL[heat.tone])}
        />
      )}
      {display === 'arrow' && value !== 0 && (
        <span className={cn('mr-1.5 text-[9px]', value > 0 ? 'text-up' : 'text-down')}>
          {value > 0 ? '▲' : '▼'}
        </span>
      )}
      {/* On a coloured cell the number is plain: green on green is hard to read. */}
      <span className={cn('relative', heat && 'text-fg')}>{text}</span>
    </>
  )
}
