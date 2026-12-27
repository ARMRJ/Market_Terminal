/**
 * The time-series chart behind G. Screens describe *what* to draw as a `Plot`; this file is
 * the one place that knows about Lightweight Charts, so the library can be swapped (ADR 0003).
 */
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  type IChartApi,
  type ISeriesApi,
  LineSeries,
  PriceScaleMode,
} from 'lightweight-charts'
import { readChartTheme } from './theme'

export interface Candle {
  time: string
  open: number
  high: number
  low: number
  close: number
}

export interface PlotSeries {
  id: string
  label: string
  color: string
  kind: 'line' | 'candles'
  /** Decimal places for axis labels and the last-value tag. */
  precision: number
  /** Appended to axis labels, e.g. "%". */
  suffix?: string
  points?: { time: string; value: number }[]
  bars?: Candle[]
}

export interface PlotPane {
  /** Stable identity of the pane (e.g. its unit), used to detect layout changes. */
  key: string
  series: PlotSeries[]
}

export interface Plot {
  panes: PlotPane[]
  log: boolean
}

export interface TimeSeriesChart {
  /** Draw `plot`. `fitKey` changing (e.g. a new date range) re-fits the time axis. */
  setPlot(plot: Plot, fitKey: string): void
  destroy(): void
}

type AnySeries = ISeriesApi<'Line'> | ISeriesApi<'Candlestick'>

/** Layout identity: panes, series and how each is drawn. Data changes don't alter it. */
function structureOf(plot: Plot): string {
  return plot.panes
    .map((p) => `${p.key}[${p.series.map((s) => `${s.id}/${s.kind}/${s.suffix ?? ''}`).join(',')}]`)
    .join('|')
}

/** `wheel`: false leaves the mouse wheel to the page the chart is in. */
export function createTimeSeriesChart(
  container: HTMLElement,
  { wheel = true }: { wheel?: boolean } = {},
): TimeSeriesChart {
  const theme = readChartTheme()

  const build = (): IChartApi =>
    createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: theme.background },
        textColor: theme.text,
        fontFamily: theme.fontFamily,
        fontSize: 11,
        attributionLogo: true, // required by TradingView's licence terms
        panes: { separatorColor: theme.border, separatorHoverColor: theme.crosshair },
      },
      grid: {
        vertLines: { color: theme.grid },
        horzLines: { color: theme.grid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: theme.crosshair, labelBackgroundColor: theme.labelBackground },
        horzLine: { color: theme.crosshair, labelBackgroundColor: theme.labelBackground },
      },
      rightPriceScale: { borderColor: theme.border },
      timeScale: { borderColor: theme.border, rightOffset: 4 },
      handleScale: { mouseWheel: wheel },
      handleScroll: { mouseWheel: wheel },
    })

  let chart = build()
  let structure = ''
  let fitted = ''
  let drawn = new Map<string, AnySeries>()

  const addSeries = (s: PlotSeries, paneIndex: number): AnySeries => {
    const priceFormat = s.suffix
      ? {
          type: 'custom' as const,
          minMove: 10 ** -s.precision,
          formatter: (v: number) => `${v.toFixed(s.precision)}${s.suffix}`,
        }
      : { type: 'price' as const, precision: s.precision, minMove: 10 ** -s.precision }
    if (s.kind === 'candles') {
      return chart.addSeries(
        CandlestickSeries,
        {
          upColor: theme.up,
          downColor: theme.down,
          wickUpColor: theme.up,
          wickDownColor: theme.down,
          borderVisible: false,
          priceLineVisible: false,
          priceFormat,
        },
        paneIndex,
      )
    }
    return chart.addSeries(
      LineSeries,
      { color: s.color, lineWidth: 2, priceLineVisible: false, priceFormat },
      paneIndex,
    )
  }

  return {
    setPlot(plot, fitKey) {
      const nextStructure = structureOf(plot)
      if (nextStructure !== structure) {
        // Panes and series changed: start from a clean chart rather than patching panes.
        chart.remove()
        chart = build()
        drawn = new Map()
        plot.panes.forEach((pane, paneIndex) => {
          for (const s of pane.series) drawn.set(s.id, addSeries(s, paneIndex))
        })
        structure = nextStructure
        fitted = ''
      }

      for (const pane of plot.panes) {
        for (const s of pane.series) {
          const target = drawn.get(s.id)
          if (!target) continue
          if (s.kind === 'candles') (target as ISeriesApi<'Candlestick'>).setData(s.bars ?? [])
          else (target as ISeriesApi<'Line'>).setData(s.points ?? [])
        }
      }

      const mode = plot.log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal
      plot.panes.forEach((_, i) => {
        chart.priceScale('right', i).applyOptions({ mode })
      })

      const hasData = plot.panes.some((p) =>
        p.series.some((s) => (s.points?.length ?? 0) + (s.bars?.length ?? 0) > 0),
      )
      // Fit only when the layout or range changes, so a data refresh keeps the user's zoom.
      if (hasData && fitKey !== fitted) {
        chart.timeScale().fitContent()
        fitted = fitKey
      }
    },
    destroy() {
      chart.remove()
    },
  }
}
