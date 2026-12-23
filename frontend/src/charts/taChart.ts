/**
 * Technical-analysis chart for GP: one instrument's candles, indicators and drawing tools,
 * on KLineChart (docs/adr/0003). Everything KLineChart-specific lives in this module; the
 * screen speaks in our own terms (Candle, DrawTool, indicator names).
 */
import {
  type Chart,
  type DeepPartial,
  dispose,
  init,
  type KLineData,
  type OverlayMode,
  type Styles,
} from 'klinecharts'
import type { ChartTheme } from './theme'

export interface Candle {
  /** Start of the bar, ms since epoch (UTC midnight for daily bars). */
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number | null
}

export type CandleStyle = 'candles' | 'hollow' | 'ohlc' | 'line'

/** Indicators drawn over the candles, and in their own pane below. */
export const MAIN_INDICATORS = ['MA', 'EMA', 'BOLL', 'SAR'] as const
export const SUB_INDICATORS = ['VOL', 'MACD', 'RSI', 'KDJ', 'CCI', 'OBV'] as const
export type MainIndicator = (typeof MAIN_INDICATORS)[number]
export type SubIndicator = (typeof SUB_INDICATORS)[number]

export const DRAW_TOOLS = {
  trend: { label: 'Trend line', overlay: 'segment' },
  ray: { label: 'Ray', overlay: 'rayLine' },
  extended: { label: 'Extended line', overlay: 'straightLine' },
  hline: { label: 'Horizontal line', overlay: 'horizontalStraightLine' },
  price: { label: 'Price level', overlay: 'priceLine' },
  vline: { label: 'Vertical line', overlay: 'verticalStraightLine' },
  parallel: { label: 'Parallel channel', overlay: 'parallelStraightLine' },
  channel: { label: 'Price channel', overlay: 'priceChannelLine' },
  fib: { label: 'Fibonacci retracement', overlay: 'fibonacciLine' },
  note: { label: 'Note', overlay: 'simpleAnnotation' },
  brush: { label: 'Brush', overlay: 'brush' },
} as const
export type DrawTool = keyof typeof DRAW_TOOLS

export interface InstrumentInfo {
  ticker: string
  pricePrecision: number
  volumePrecision: number
}

/** A drawing as saved with the panel: which tool, where (time, price), and a note's text. */
export interface Drawing {
  tool: DrawTool
  points: { time: number; value: number }[]
  text?: string
}

export interface TaChart {
  /** Show `candles`. For a different instrument than before, its `drawings` replace the
   * current ones (they belong to each instrument's prices). */
  setData(candles: Candle[], info: InstrumentInfo, drawings?: readonly Drawing[]): void
  setStyle(style: CandleStyle): void
  setIndicators(main: readonly string[], sub: readonly string[]): void
  /** Start drawing with `tool`; the user places its points on the chart. */
  draw(tool: DrawTool, text?: string): void
  /** Snap drawing points to candle open/high/low/close. */
  setMagnet(on: boolean): void
  clearDrawings(): void
  /** Called with all drawings after the user adds, moves or removes one. */
  onDrawingsChange(listener: (drawings: Drawing[]) => void): void
  destroy(): void
}

const CANDLE_PANE = 'candle_pane'
const DRAWINGS = 'drawings'

const CANDLE_TYPES = {
  candles: 'candle_solid',
  hollow: 'candle_up_stroke',
  ohlc: 'ohlc',
  line: 'area',
} as const

/** `#rrggbb` → `rgba(r, g, b, alpha)`; other colour formats are returned as is. */
function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color)
  if (!m) return color
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => Number.parseInt(h ?? '0', 16))
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function stylesFrom(t: ChartTheme): DeepPartial<Styles> {
  const line = t.series[0] ?? t.text
  const axis = {
    axisLine: { color: t.border },
    tickLine: { color: t.border },
    tickText: { color: t.text, family: t.fontFamily, size: 11 },
  }
  const label = {
    color: t.text,
    family: t.fontFamily,
    size: 11,
    backgroundColor: t.labelBackground,
    borderColor: t.border,
  }
  const tooltipText = { color: t.text, family: t.fontFamily, size: 11 }
  return {
    grid: { horizontal: { color: t.grid }, vertical: { color: t.grid } },
    candle: {
      bar: {
        upColor: t.up,
        downColor: t.down,
        noChangeColor: t.text,
        upBorderColor: t.up,
        downBorderColor: t.down,
        noChangeBorderColor: t.text,
        upWickColor: t.up,
        downWickColor: t.down,
        noChangeWickColor: t.text,
      },
      area: {
        lineColor: line,
        lineSize: 1.5,
        backgroundColor: [
          { offset: 0, color: withAlpha(line, 0.02) },
          { offset: 1, color: withAlpha(line, 0.2) },
        ],
      },
      priceMark: {
        high: { color: t.text, textFamily: t.fontFamily },
        low: { color: t.text, textFamily: t.fontFamily },
        last: { upColor: t.up, downColor: t.down, noChangeColor: t.text },
      },
      tooltip: { title: tooltipText, legend: tooltipText },
    },
    indicator: {
      lines: t.series.map((color) => ({ color, size: 1 })),
      bars: [
        {
          upColor: withAlpha(t.up, 0.6),
          downColor: withAlpha(t.down, 0.6),
          noChangeColor: t.text,
        },
      ],
      tooltip: { title: tooltipText, legend: tooltipText },
      lastValueMark: { text: { family: t.fontFamily } },
    },
    xAxis: axis,
    yAxis: axis,
    separator: { color: t.border, activeBackgroundColor: t.labelBackground },
    crosshair: {
      horizontal: { line: { color: t.crosshair }, text: label },
      vertical: { line: { color: t.crosshair }, text: label },
    },
    overlay: {
      line: { color: t.series[0] },
      point: {
        color: t.series[0],
        borderColor: withAlpha(t.series[0] ?? t.text, 0.35),
        activeColor: t.series[0],
        activeBorderColor: withAlpha(t.series[0] ?? t.text, 0.35),
      },
      text: { color: t.text, family: t.fontFamily },
    },
  } as DeepPartial<Styles>
}

const toKLine = (c: Candle): KLineData => ({
  timestamp: c.time,
  open: c.open,
  high: c.high,
  low: c.low,
  close: c.close,
  ...(c.volume !== null ? { volume: c.volume } : {}),
})

export function createTaChart(container: HTMLElement, theme: ChartTheme): TaChart {
  const chart = init(container, { timezone: 'UTC', styles: stylesFrom(theme) }) as Chart
  let data: KLineData[] = []
  let ticker: string | null = null
  let mode: OverlayMode = 'normal'
  const shown = new Set<string>()
  let listener: ((drawings: Drawing[]) => void) | null = null
  /** Set while we change drawings ourselves, so only user edits are reported. */
  let quiet = false

  const toolOf = (overlay: string) =>
    (Object.keys(DRAW_TOOLS) as DrawTool[]).find((t) => DRAW_TOOLS[t].overlay === overlay)

  const drawings = (): Drawing[] =>
    chart.getOverlays({ groupId: DRAWINGS }).flatMap((o) => {
      const tool = toolOf(o.name)
      const points = o.points.flatMap((p) =>
        typeof p.timestamp === 'number' && typeof p.value === 'number'
          ? [{ time: p.timestamp, value: p.value }]
          : [],
      )
      if (!tool || points.length === 0) return []
      return [{ tool, points, ...(typeof o.extendData === 'string' ? { text: o.extendData } : {}) }]
    })

  const emit = () => {
    if (!quiet) listener?.(drawings())
  }

  const create = (tool: DrawTool, extra: { points?: Drawing['points']; text?: string }) => {
    chart.createOverlay({
      name: DRAW_TOOLS[tool].overlay,
      groupId: DRAWINGS,
      mode,
      ...(extra.text ? { extendData: extra.text } : {}),
      ...(extra.points
        ? { points: extra.points.map((p) => ({ timestamp: p.time, value: p.value })) }
        : {}),
      onDrawEnd: emit,
      onPressedMoveEnd: emit,
      onRemoved: emit,
      // Right-click a drawing to delete it.
      onRightClick: ({ overlay }) => {
        chart.removeOverlay({ id: overlay.id })
      },
    })
  }

  const replaceDrawings = (list: readonly Drawing[]) => {
    quiet = true
    try {
      chart.removeOverlay({ groupId: DRAWINGS })
      for (const d of list) {
        if (DRAW_TOOLS[d.tool]) create(d.tool, { points: d.points, text: d.text })
      }
    } finally {
      quiet = false
    }
  }

  chart.setDataLoader({
    // All history is loaded at once; there is nothing further to page in.
    getBars: ({ type, callback }) => callback(type === 'init' ? data : [], false),
  })
  chart.setPeriod({ type: 'day', span: 1 })

  const observer = new ResizeObserver(() => chart.resize())
  observer.observe(container)

  return {
    setData(candles, info, saved = []) {
      data = candles.map(toKLine)
      if (info.ticker !== ticker) {
        ticker = info.ticker
        // Loads the data through the loader.
        chart.setSymbol({
          ticker: info.ticker,
          pricePrecision: info.pricePrecision,
          volumePrecision: info.volumePrecision,
        })
        replaceDrawings(saved)
      } else {
        chart.resetData() // same instrument, new bars: drawings stay
      }
    },

    setStyle(style) {
      chart.setStyles({ candle: { type: CANDLE_TYPES[style] } })
    },

    setIndicators(main, sub) {
      const wanted = new Set([...main.map((n) => `main:${n}`), ...sub.map((n) => `sub:${n}`)])
      for (const key of shown) {
        if (wanted.has(key)) continue
        const [where, name] = key.split(':') as [string, string]
        chart.removeIndicator({ name, ...(where === 'main' ? { paneId: CANDLE_PANE } : {}) })
        shown.delete(key)
      }
      for (const key of wanted) {
        if (shown.has(key)) continue
        const [where, name] = key.split(':') as [string, string]
        if (where === 'main') chart.createIndicator({ name, paneId: CANDLE_PANE }, true)
        else chart.createIndicator({ name, paneId: `pane_${name}` })
        shown.add(key)
      }
    },

    draw(tool, text) {
      create(tool, { text })
    },

    setMagnet(on) {
      mode = on ? 'strong_magnet' : 'normal'
      chart.overrideOverlay({ groupId: DRAWINGS, mode })
    },

    clearDrawings() {
      quiet = true
      chart.removeOverlay({ groupId: DRAWINGS })
      quiet = false
      emit()
    },

    onDrawingsChange(next) {
      listener = next
    },

    destroy() {
      observer.disconnect()
      dispose(chart)
    },
  }
}
