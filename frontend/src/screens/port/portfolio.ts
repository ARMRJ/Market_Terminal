import type { components } from '@/api/schema'

export type Portfolio = components['schemas']['Portfolio']
export type Position = components['schemas']['Position']
export type ClosedPosition = components['schemas']['ClosedPosition']
export type Transaction = components['schemas']['TransactionOut']
export type ImportResult = components['schemas']['ImportOut']

export type View = 'positions' | 'performance' | 'risk' | 'transactions'
export type Shown = 'held' | 'closed'

export const VIEWS: { value: View; label: string }[] = [
  { value: 'positions', label: 'Positions' },
  { value: 'performance', label: 'Performance' },
  { value: 'risk', label: 'Risk' },
  { value: 'transactions', label: 'Transactions' },
]

/**
 * The page to show: the one named in the command (`PORT PERFORMANCE`, or its first letters
 * from three up), else the one saved with the panel. "Closed" used to be a page of its own
 * and is now a filter on Positions.
 */
export function pageOf(args: readonly string[], saved: string): { view: View; shown?: Shown } {
  const typed = args[0]?.toLowerCase() ?? ''
  const named = typed.length >= 3 ? VIEWS.find((v) => v.value.startsWith(typed)) : undefined
  if (named) return { view: named.value }
  if (typed === 'closed' || saved === 'closed') return { view: 'positions', shown: 'closed' }
  return { view: VIEWS.find((v) => v.value === saved)?.value ?? 'positions' }
}

/** Money with thousands separators and cents: 12,345.67. Signed adds a + for gains. */
export function formatMoney(value: number | null | undefined, signed = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const text = Math.abs(value).toLocaleString('en-CA', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  if (value < 0) return `-${text}`
  return signed && value > 0 ? `+${text}` : text
}

export function formatPct(value: number | null | undefined, signed = true): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const text = `${Math.abs(value).toFixed(2)}%`
  if (value < 0) return `-${text}`
  return signed && value > 0 ? `+${text}` : text
}

/** Units: whole numbers plain, fractions to 4 places (DRIP units can be fractional). */
export function formatQty(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  return Number.isInteger(value)
    ? value.toLocaleString('en-CA')
    : value.toLocaleString('en-CA', { maximumFractionDigits: 4 })
}

/** Tickers to keep priced: each position's quote symbol, plus the FX rates converting
 * foreign-priced positions into the account currency (e.g. USDCAD). */
export function symbolsToWatch(portfolio: Portfolio | undefined): string[] {
  if (!portfolio) return []
  const out = new Set<string>()
  for (const p of portfolio.positions) {
    out.add(p.quote_symbol)
    if (p.price_currency !== portfolio.currency) out.add(`${p.price_currency}${portfolio.currency}`)
  }
  return [...out].sort()
}

const KIND_LABELS: Record<string, string> = {
  buy: 'Buy',
  sell: 'Sell',
  reinvest: 'Reinvest',
  distribution: 'Distribution',
  stock_dividend: 'Stock dividend',
  fee: 'Fee',
  tax: 'Tax',
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
  interest: 'Interest',
  other: 'Other',
}

export function kindLabel(kind: string, amount: number): string {
  if (kind === 'fee' && amount > 0) return 'Rebate'
  return KIND_LABELS[kind] ?? kind
}

/** Read a picked file as text for upload. Exports are small CSVs. */
export function readText(file: File): Promise<string> {
  return file.text()
}

/** A ticker as typed, without spaces around it. Left blank, it keeps the old one: a holding
 * always needs a ticker. */
export function readTicker(typed: unknown, old: string): string {
  return String(typed ?? '').trim() || old
}

/** Unreadable rows named in an import message. PORT's banner lists them all. */
const MAX_REASONS = 5

export function describeImport(r: ImportResult): string {
  const what = r.kind === 'holdings' ? 'holdings' : 'transactions'
  const result =
    r.error ?? (r.duplicate ? 'already imported' : `${r.added} of ${r.rows} ${what} new`)
  const text = `${r.name}: ${result}`
  const count = r.skipped.length
  if (count === 0) return text
  // The message starts with the file's name already.
  const reasons = r.skipped.slice(0, MAX_REASONS).map((s) => s.replace(`${r.name}, `, ''))
  if (count > MAX_REASONS) reasons.push(`and ${count - MAX_REASONS} more`)
  const rows = count === 1 ? '1 row' : `${count} rows`
  return `${text.replace(/\.$/, '')}. ${rows} could not be read: ${reasons.join('; ')}`
}
