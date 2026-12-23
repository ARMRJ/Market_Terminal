/** MON's list editing and number formatting. Pure, tested. */
import { precisionOf } from '../g/lines'

/** Symbols typed in the add box (space- or comma-separated), appended without duplicates. */
export function addSymbols(list: readonly string[], input: string): string[] {
  const out = [...list]
  for (const raw of input.toUpperCase().split(/[\s,]+/)) {
    if (raw && !out.includes(raw)) out.push(raw)
  }
  return out
}

export function removeSymbol(list: readonly string[], symbol: string): string[] {
  return list.filter((s) => s !== symbol)
}

/**
 * Decimals to show for a quote: as published (1.4326 → 4, a 2.25 % rate → 2), capped by size
 * so float noise from providers (232.6999969) doesn't leak through.
 */
export function decimalsFor(values: readonly (number | null)[]): number {
  const nums = values.filter((v): v is number => v !== null)
  const first = nums[0]
  if (first === undefined) return 2
  const size = Math.abs(first)
  const cap = size < 1 ? 6 : size < 10 ? 4 : 2
  return Math.min(precisionOf(nums), cap)
}

export function formatNumber(value: number | null, decimals: number): string {
  if (value === null) return '—'
  return value.toLocaleString('en-CA', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
}

/** A change with an explicit sign: +1.25, −0.40, 0.00. */
export function formatSigned(value: number | null, decimals: number, suffix = ''): string {
  if (value === null) return '—'
  const text = formatNumber(Math.abs(value), decimals)
  const sign = value > 0 ? '+' : value < 0 ? '−' : ''
  return `${Number(text.replace(/,/g, '')) === 0 ? '' : sign}${text}${suffix}`
}

/** 55000000 → 55.0M, 1234 → 1.2K. */
export function formatVolume(value: number | null): string {
  if (value === null) return '—'
  const units: [number, string][] = [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ]
  for (const [size, suffix] of units) {
    if (Math.abs(value) >= size) return `${(value / size).toFixed(1)}${suffix}`
  }
  return value.toFixed(0)
}
