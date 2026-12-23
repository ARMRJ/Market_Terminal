import type { components } from '@/api/schema'

export type Portfolio = components['schemas']['Portfolio']
export type Position = components['schemas']['Position']
export type ClosedPosition = components['schemas']['ClosedPosition']
export type Transaction = components['schemas']['TransactionOut']
export type ImportResult = components['schemas']['ImportOut']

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

export function describeImport(r: ImportResult): string {
  if (r.error) return `${r.name}: ${r.error}`
  if (r.duplicate) return `${r.name}: already imported`
  const what = r.kind === 'holdings' ? 'holdings' : 'transactions'
  return `${r.name}: ${r.added} of ${r.rows} ${what} new`
}
