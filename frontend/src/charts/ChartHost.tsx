import { useEffect, useRef } from 'react'
import { createTimeSeriesChart, type Plot, type TimeSeriesChart } from './timeSeriesChart'

/**
 * Fills its (positioned) parent with a time-series chart of `plot`. `wheel`: false inside a
 * scrolling page, so that the mouse wheel scrolls the page instead of zooming the chart.
 */
export function ChartHost({
  plot,
  fitKey,
  wheel = true,
}: {
  plot: Plot
  fitKey: string
  wheel?: boolean
}) {
  const container = useRef<HTMLDivElement>(null)
  const chart = useRef<TimeSeriesChart | null>(null)

  useEffect(() => {
    if (!container.current) return
    chart.current = createTimeSeriesChart(container.current, { wheel })
    return () => {
      chart.current?.destroy()
      chart.current = null
    }
  }, [wheel])

  useEffect(() => {
    chart.current?.setPlot(plot, fitKey)
  }, [plot, fitKey])

  return <div ref={container} className="absolute inset-0" />
}
