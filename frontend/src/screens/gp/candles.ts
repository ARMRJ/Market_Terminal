/** GP's data mapping: our series into candles for the TA chart. Pure, tested. */
import type { SeriesData } from '@/api/client'
import type { Candle } from '@/charts/taChart'
import { decimalsFor } from '../mon/watchlist'

/** `2026-11-18` → UTC midnight in ms (the chart runs in UTC, so the date shows as is). */
export const dayToMs = (day: string) => Date.parse(`${day}T00:00:00Z`)

/**
 * Candles for a series. Bar series give real OHLC (split-adjusted, as quoted). Value
 * series (central bank, macro) have one number per date, so each candle is flat and the
 * chart draws them as a line.
 */
export function toCandles(data: SeriesData): Candle[] {
  if (data.bars) {
    return data.bars.map((b) => ({
      time: dayToMs(b.time),
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume ?? null,
    }))
  }
  return data.points.map((p) => ({
    time: dayToMs(p.time),
    open: p.value,
    high: p.value,
    low: p.value,
    close: p.value,
    volume: null,
  }))
}

/** Decimals for the price axis and labels, from the latest closes. */
export function pricePrecision(candles: readonly Candle[]): number {
  return decimalsFor(
    candles
      .slice(-20)
      .map((c) => c.close)
      .reverse(),
  )
}
