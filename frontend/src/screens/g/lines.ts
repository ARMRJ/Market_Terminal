/** Number helpers for G's series: precision and comparison transforms. Pure, tested. */

export interface TimeValue {
  time: string
  value: number
}

const MAX_PRECISION = 6

/** Decimal places needed to show every value as published (e.g. 1.4326 -> 4). */
export function precisionOf(values: number[]): number {
  let precision = 0
  for (const v of values) {
    const decimals = (String(v).split('.')[1] ?? '').length
    precision = Math.max(precision, Math.min(decimals, MAX_PRECISION))
  }
  return precision
}

/** Values relative to the first one, as an index starting at 100. */
export function rebase(points: TimeValue[]): TimeValue[] {
  const base = points.find((p) => p.value !== 0)?.value
  if (base === undefined) return []
  return points.map((p) => ({ time: p.time, value: (p.value / base) * 100 }))
}

/** Change since the first value, in percent (first point is 0%). */
export function percentChange(points: TimeValue[]): TimeValue[] {
  return rebase(points).map((p) => ({ time: p.time, value: p.value - 100 }))
}

/** Percentage change from the first to the last value, or null if there's too little data. */
export function changeOver(points: TimeValue[]): number | null {
  const first = points[0]?.value
  const last = points.at(-1)?.value
  if (first === undefined || last === undefined || first === 0 || points.length < 2) return null
  return (last / first - 1) * 100
}
