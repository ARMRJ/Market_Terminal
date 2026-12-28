/** What the Performance page shows, worked out from the API's figures. Pure, tested. */
import type { components } from '@/api/schema'
import type { Plot, PlotSeries } from '@/charts/timeSeriesChart'

export type Performance = components['schemas']['Performance']
export type Period = components['schemas']['PeriodOut']
export type PeriodKey = Period['period']
export type Contribution = components['schemas']['ContributionOut']
export type Benchmark = components['schemas']['BenchmarkOut']
export type BenchmarkIn = components['schemas']['BenchmarkIn']
export type Rebalance = BenchmarkIn['rebalance']
type Level = components['schemas']['LevelOut']

export const PERIODS: { value: PeriodKey; label: string }[] = [
  { value: '1M', label: '1M' },
  { value: '3M', label: '3M' },
  { value: 'YTD', label: 'YTD' },
  { value: '1Y', label: '1Y' },
  { value: '3Y', label: '3Y' },
  { value: 'START', label: 'Start' },
]

export const DEFAULT_BENCHMARK = 'All equity (XEQT)'
/** Saved when the user wants no comparison. No benchmark can have this name's meaning. */
export const NO_BENCHMARK = '-'

/** The period asked for, or the longest one there is when the history is too short for it. */
export function pickPeriod(periods: readonly Period[], wanted: PeriodKey): Period | undefined {
  return periods.find((p) => p.period === wanted) ?? periods.at(-1)
}

export const minus = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : a - b

/** Growth from the last level on or before `start`, scaled so the first point is `base`. */
export function rebased(levels: readonly Level[], start: string, base = 100): Level[] {
  let from = 0
  while (from + 1 < levels.length && (levels[from + 1]?.time ?? '') <= start) from++
  const first = levels[from]
  if (!first) return []
  return levels.slice(from).map((l) => ({ time: l.time, value: (l.value / first.value) * base }))
}

/** How far below its earlier peak each level is, in percent. */
export function drawdown(levels: readonly Level[]): Level[] {
  let peak = 0
  return levels.map((l) => {
    peak = Math.max(peak, l.value)
    return { time: l.time, value: peak ? (l.value / peak - 1) * 100 : 0 }
  })
}

/**
 * Growth of 100 over the period with drawdown below it. A benchmark whose prices start later
 * joins at the portfolio's level on that day.
 */
export function growthPlot(perf: Performance, period: Period, palette: string[]): Plot {
  const mine = rebased(perf.portfolio_growth, period.start)
  const joins = perf.benchmark_growth[0]?.time
  const level = joins ? mine.findLast((l) => l.time <= joins)?.value : undefined
  const theirs = rebased(perf.benchmark_growth, period.start, level ?? 100)
  const line = (
    id: string,
    label: string,
    color: number,
    points: Level[],
    suffix?: string,
  ): PlotSeries => ({
    id,
    label,
    color: palette[color] ?? '#4c8dff',
    kind: 'line',
    precision: 2,
    suffix,
    points,
  })
  const name = perf.benchmark?.name ?? 'Benchmark'
  const growth = [line('mine', 'Portfolio', 0, mine)]
  const falls = [line('mine-dd', 'Portfolio drawdown', 0, drawdown(mine), '%')]
  if (theirs.length > 0) {
    growth.push(line('theirs', name, 1, theirs))
    falls.push(line('theirs-dd', `${name} drawdown`, 1, drawdown(theirs), '%'))
  }
  return {
    panes: [
      { key: 'growth', series: growth },
      { key: 'drawdown', series: falls },
    ],
    log: false,
  }
}

/** What moved the account from its start value to its end value, besides deposits. */
export function gainsByCause(contributions: readonly Contribution[]) {
  const sum = (pick: (c: Contribution) => number) =>
    contributions.reduce((total, c) => total + pick(c), 0)
  return {
    price: sum((c) => c.price),
    currency: sum((c) => c.currency),
    income: sum((c) => c.income),
    gain: sum((c) => c.gain),
    contribution: sum((c) => c.contribution),
  }
}

/** Where to fix a ticker that couldn't be added; exchange rates have no such place. */
export function whereToFix(perf: Performance, symbol: string): string {
  if (perf.holding_symbols.includes(symbol))
    return ' Check the ticker under Positions, held or closed.'
  return perf.benchmark?.components.some((c) => c.symbol === symbol)
    ? ' Change it in the benchmark.'
    : ''
}

// -- editing a benchmark ---------------------------------------------------------------

export interface DraftRow {
  key: number
  symbol: string
  weight: string
}

export interface Draft {
  name: string
  rebalance: Rebalance
  rows: DraftRow[]
}

export function toDraft(b: Benchmark | null): Draft {
  if (!b) return { name: '', rebalance: 'quarterly', rows: [{ key: 0, symbol: '', weight: '' }] }
  return {
    name: b.name,
    rebalance: b.rebalance,
    rows: b.components.map((c, key) => ({ key, symbol: c.symbol, weight: String(c.weight) })),
  }
}

const weightOf = (text: string) => Number(text.replace(',', '.').replace('%', ''))

export function draftTotal(draft: Draft): number {
  return draft.rows.reduce((sum, r) => sum + (weightOf(r.weight) || 0), 0)
}

/**
 * The mix to save, or what still has to be fixed. Rows left blank are ignored. `taken`: names
 * of the other benchmarks, which saving would replace.
 */
export function readDraft(
  draft: Draft,
  taken: readonly string[] = [],
): { mix: BenchmarkIn } | { problem: string } {
  const components = draft.rows
    .filter((r) => r.symbol.trim() || r.weight.trim())
    .map((r) => ({ symbol: r.symbol.trim().toUpperCase(), weight: weightOf(r.weight) }))
  const name = draft.name.trim()
  if (!name) return { problem: 'Give it a name' }
  if (taken.some((n) => n.toLowerCase() === name.toLowerCase()))
    return { problem: 'Another benchmark has that name' }
  if (components.length === 0) return { problem: 'Add at least one ticker' }
  if (components.some((c) => !c.symbol)) return { problem: 'A row has no ticker' }
  if (components.some((c) => !(c.weight > 0))) return { problem: 'Every weight must be above zero' }
  if (new Set(components.map((c) => c.symbol)).size < components.length)
    return { problem: 'A ticker is listed twice' }
  const total = draftTotal(draft)
  if (Number(Math.abs(total - 100).toFixed(6)) > 0.01)
    return { problem: `Weights add to ${Number(total.toFixed(2))}%, not 100%` }
  return { mix: { name, rebalance: draft.rebalance, components } }
}
