/**
 * The time-series chart behind G. Screens use only `TimeSeriesChart`; this file is the one
 * place that knows about Lightweight Charts, so the library can be swapped (ADR 0003).
 */
import {
  ColorType,
  CrosshairMode,
  createChart,
  type IChartApi,
  type ISeriesApi,
  LineSeries,
} from 'lightweight-charts'
import { readChartTheme } from './theme'

export interface LineInput {
  id: string
  label: string
  color: string
  axis: 'left' | 'right'
  /** Decimal places for axis labels and the last-value tag. */
  precision: number
  points: { time: string; value: number }[]
}

export interface TimeSeriesChart {
  setLines(lines: LineInput[]): void
  destroy(): void
}

export function createTimeSeriesChart(container: HTMLElement): TimeSeriesChart {
  const theme = readChartTheme()
  const chart: IChartApi = createChart(container, {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: theme.background },
      textColor: theme.text,
      fontFamily: theme.fontFamily,
      fontSize: 11,
      attributionLogo: true, // required by TradingView's licence terms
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
    leftPriceScale: { borderColor: theme.border, visible: false },
    timeScale: { borderColor: theme.border, rightOffset: 4 },
  })

  let series = new Map<string, ISeriesApi<'Line'>>()
  let fittedFor = ''

  return {
    setLines(lines) {
      const next = new Map<string, ISeriesApi<'Line'>>()
      for (const line of lines) {
        const minMove = 10 ** -line.precision
        const options = {
          color: line.color,
          lineWidth: 2 as const,
          priceScaleId: line.axis,
          title: line.label,
          priceLineVisible: false,
          priceFormat: { type: 'price' as const, precision: line.precision, minMove },
        }
        const existing = series.get(line.id)
        const s = existing ?? chart.addSeries(LineSeries, options)
        if (existing) existing.applyOptions(options)
        s.setData(line.points)
        next.set(line.id, s)
      }
      for (const [id, s] of series) if (!next.has(id)) chart.removeSeries(s)
      series = next

      chart.applyOptions({ leftPriceScale: { visible: lines.some((l) => l.axis === 'left') } })
      // Fit the whole history when the set of series changes, not on every data refresh,
      // so a refresh doesn't undo the user's zoom.
      const key = lines.map((l) => l.id).join('|')
      if (key !== fittedFor && lines.some((l) => l.points.length > 0)) {
        chart.timeScale().fitContent()
        fittedFor = key
      }
    },
    destroy() {
      chart.remove()
    },
  }
}
