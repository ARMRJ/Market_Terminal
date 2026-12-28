/**
 * What the Risk page shows. Every measure says what it means and how it was worked out, with
 * the figures it was worked out from, so that nothing has to be taken on trust. Pure, tested.
 */
import type { components } from '@/api/schema'
import type { Plot, PlotSeries } from '@/charts/timeSeriesChart'
import { drawdown } from './performance'

export type Risk = components['schemas']['Risk']
export type Measures = components['schemas']['Measures']
export type Against = components['schemas']['Against']
export type Within = components['schemas']['Within']
export type RiskPosition = components['schemas']['RiskPosition']
export type Window = '1Y' | '3Y' | '5Y' | 'MAX'

export const WINDOWS: { value: Window; label: string; title: string }[] = [
  { value: '1Y', label: '1Y', title: 'The last year' },
  { value: '3Y', label: '3Y', title: 'The last 3 years' },
  { value: '5Y', label: '5Y', title: 'The last 5 years' },
  { value: 'MAX', label: 'Max', title: 'As far back as every holding has prices' },
]

const YEAR = 252
/** The fall used for "if the benchmark falls". */
const DROP = 20

/** One line of the table: the portfolio, the benchmark or a holding. */
export interface Row {
  id: string
  kind: 'portfolio' | 'benchmark' | 'position'
  label: string
  name: string
  /** Null for the benchmark, which isn't an amount of money. */
  value: number | null
  weight: number | null
  m: Measures
  within: Within | null
  against: Against | null
}

export function rowsOf(risk: Risk): { top: Row[]; positions: Row[] } {
  const top: Row[] = []
  if (risk.portfolio)
    top.push({
      id: 'portfolio',
      kind: 'portfolio',
      label: 'Portfolio',
      name: 'All measured holdings',
      value: risk.value,
      weight: 100,
      m: risk.portfolio,
      within: null,
      against: risk.portfolio_against,
    })
  if (risk.benchmark)
    top.push({
      id: 'benchmark',
      kind: 'benchmark',
      label: 'Benchmark',
      name: risk.benchmark_name ?? '',
      value: null,
      weight: null,
      m: risk.benchmark,
      within: null,
      against: null,
    })
  const positions = risk.positions.map(
    (p): Row => ({
      id: `position:${p.symbol}`,
      kind: 'position',
      label: p.symbol,
      name: p.name,
      value: p.value,
      weight: p.weight,
      m: p.measures,
      within: p.within,
      against: p.against,
    }),
  )
  return { top, positions }
}

// -- numbers as text -------------------------------------------------------------------

const missing = (v: number | null | undefined): v is null | undefined =>
  v === null || v === undefined || !Number.isFinite(v)

/** Percent with a sign only when negative. */
export const pct = (v: number | null | undefined, digits = 2) =>
  missing(v) ? '—' : `${v.toFixed(digits)}%`
export const ratio = (v: number | null | undefined) => (missing(v) ? '—' : v.toFixed(2))
/** Inputs of a sum, with enough digits for it to come out right by hand. */
const pct4 = (v: number | null | undefined) => pct(v, 4)
const ratio4 = (v: number | null | undefined) => (missing(v) ? '—' : v.toFixed(4))
/** Whole dollars: these are estimates. */
export const dollarText = (v: number | null | undefined) =>
  missing(v) ? '—' : Math.round(v).toLocaleString('en-CA').replace('-0', '0')
const money = (v: number | null | undefined) => (missing(v) ? '—' : `$${dollarText(Math.abs(v))}`)

export function format(measure: Measure, value: number | null): string {
  if (measure.unit === 'percent') return pct(value)
  if (measure.unit === 'money') return dollarText(value)
  if (measure.unit === 'days') return missing(value) ? '—' : value.toLocaleString('en-CA')
  return ratio(value)
}

const dollars = (row: Row, percent: number | null | undefined) =>
  row.value === null || missing(percent) ? null : (row.value * percent) / 100

const years = (risk: Risk) =>
  risk.start && risk.end ? (Date.parse(risk.end) - Date.parse(risk.start)) / 86_400_000 / 365 : 0

// -- measures --------------------------------------------------------------------------

export type Group = 'share' | 'moves' | 'losses' | 'benchmark' | 'reward' | 'shape'

export const GROUPS: { value: Group; label: string }[] = [
  { value: 'share', label: 'Share of the risk' },
  { value: 'moves', label: 'Size of moves' },
  { value: 'losses', label: 'Losses' },
  { value: 'benchmark', label: 'Against the benchmark' },
  { value: 'reward', label: 'Return for the risk' },
  { value: 'shape', label: 'Shape' },
]

export interface Measure {
  key: string
  group: Group
  label: string
  unit: 'percent' | 'ratio' | 'money' | 'days'
  /** Below zero is bad, so it is shown in red. */
  signed?: boolean
  /** What it tells you, in a sentence. */
  what: string
  get(row: Row): number | null
  /** The sum behind this figure, with its numbers. Only called when there is a figure. */
  how(row: Row, risk: Risk): string
}

const LESS_THAN_A_YEAR = 'Needs at least a year of prices.'

/** Why a figure is missing. */
function whyMissing(measure: Measure, row: Row, risk: Risk): string {
  if (measure.group === 'share' && row.kind !== 'position')
    return 'Only holdings have a share of the portfolio’s risk.'
  if (measure.key === 'without') return 'It is the only holding measured, so nothing would be left.'
  if (measure.group === 'benchmark' || measure.key === 'treynor' || measure.key === 'information') {
    if (row.kind === 'benchmark') return 'This is the benchmark itself.'
    if (!risk.benchmark) return risk.benchmark_problem ?? 'Pick a benchmark to compare with.'
  }
  if (row.kind === 'benchmark' && measure.unit === 'money') return 'It isn’t an amount you hold.'
  if (measure.group === 'reward' && row.m.annual_return === null) return LESS_THAN_A_YEAR
  if (measure.key === 'alpha' && row.m.annual_return === null) return LESS_THAN_A_YEAR
  return 'It can’t be worked out, because a figure it is divided by is zero.'
}

const oneDay = (m: Measures) => m.volatility / Math.sqrt(YEAR)

export const MEASURES: Measure[] = [
  // -- share of the risk
  {
    key: 'weight',
    group: 'share',
    label: 'Weight',
    unit: 'percent',
    what: 'Its share of the money.',
    get: (r) => r.weight,
    how: (r, k) => `${money(r.value)} of the ${money(k.value)} measured.`,
  },
  {
    key: 'risk_share',
    group: 'share',
    label: 'Risk share',
    unit: 'percent',
    what: 'Its share of the portfolio’s ups and downs. Above its weight, a little more of it would have made the portfolio rougher; below, calmer. Selling all of it can differ: see Volatility without. All holdings add up to 100%.',
    get: (r) => (r.kind === 'portfolio' ? 100 : (r.within?.risk_share ?? null)),
    how: (r) =>
      r.kind === 'portfolio'
        ? 'The holdings’ shares add up to 100%.'
        : `Weight ${pct(r.weight)} × ${ratio4(r.within?.beta)}, how much it moves per 1% of the portfolio (Beta to portfolio).`,
  },
  {
    key: 'risk_points',
    group: 'share',
    label: 'Risk points',
    unit: 'percent',
    what: 'How many points of the portfolio’s volatility come from it. All holdings add up to the portfolio’s volatility.',
    get: (r) => (r.kind === 'portfolio' ? r.m.volatility : (r.within?.risk_points ?? null)),
    how: (r, k) =>
      r.kind === 'portfolio'
        ? 'The holdings’ points add up to the portfolio’s volatility.'
        : `Risk share ${pct(r.within?.risk_share)} × the portfolio’s volatility ${pct(k.portfolio?.volatility)}.`,
  },
  {
    key: 'tail_share',
    group: 'share',
    label: 'Bad-day share',
    unit: 'percent',
    what: 'Its share of the loss on the portfolio’s worst days. All holdings add up to 100%; below zero, it gained on those days.',
    get: (r) => (r.kind === 'portfolio' ? 100 : (r.within?.tail_share ?? null)),
    how: (r, k) =>
      r.kind === 'portfolio'
        ? 'The holdings’ shares add up to 100%.'
        : `What it lost (weight × its return) over the portfolio’s ${k.portfolio?.days95} worst days, divided by what the portfolio lost.`,
  },
  {
    key: 'beta_within',
    group: 'share',
    label: 'Beta to portfolio',
    unit: 'ratio',
    what: 'How much it has moved, on average, for each 1% the portfolio moved.',
    get: (r) => (r.kind === 'portfolio' ? 1 : (r.within?.beta ?? null)),
    how: (r, k) =>
      r.kind === 'portfolio'
        ? 'Compared with itself.'
        : `Correlation ${ratio4(r.within?.correlation)} × its volatility ${pct(r.m.volatility)} ÷ the portfolio’s ${pct(k.portfolio?.volatility)}.`,
  },
  {
    key: 'correlation_within',
    group: 'share',
    label: 'Corr. to portfolio',
    unit: 'ratio',
    what: 'How closely it moves with the portfolio: 1 is always together, 0 is no link, -1 is always opposite.',
    get: (r) => (r.kind === 'portfolio' ? 1 : (r.within?.correlation ?? null)),
    how: (r, k) =>
      r.kind === 'portfolio'
        ? 'Compared with itself.'
        : `From ${k.days} pairs of daily returns. The portfolio includes this holding, so a large one always scores high.`,
  },
  {
    key: 'without',
    group: 'share',
    label: 'Volatility without',
    unit: 'percent',
    what: 'The portfolio’s volatility if you sold this and spread the money over the others.',
    get: (r) => r.within?.volatility_without ?? null,
    how: (r, k) => {
      const now = k.portfolio?.volatility ?? 0
      const then = r.within?.volatility_without ?? 0
      return `The same days, with the other holdings scaled up to 100%. It is ${pct(now)} with it, so selling would have made the portfolio ${then < now ? 'calmer' : 'rougher'} by ${Math.abs(then - now).toFixed(2)} points.`
    },
  },
  // -- size of moves
  {
    key: 'volatility',
    group: 'moves',
    label: 'Volatility',
    unit: 'percent',
    what: 'How much it swings in a year. In about 2 years out of 3, the return should be within this much of its average.',
    get: (r) => r.m.volatility,
    how: (r, k) =>
      `The standard deviation of ${k.days} daily returns, ${pct4(oneDay(r.m))}, × √${YEAR} trading days in a year.`,
  },
  {
    key: 'day',
    group: 'moves',
    label: '1 std. dev. day ($)',
    unit: 'money',
    what: 'One standard deviation of a day. About 2 days in 3, often more, moved less than this, up or down.',
    get: (r) => dollars(r, oneDay(r.m)),
    how: (r) => `${pct4(oneDay(r.m))} (volatility ÷ √${YEAR}) of ${money(r.value)}.`,
  },
  {
    key: 'downside',
    group: 'moves',
    label: 'Downside vol.',
    unit: 'percent',
    what: 'Like volatility, but only for days that did worse than cash. Gains don’t count as risk.',
    get: (r) => r.m.downside,
    how: (_, k) =>
      `For each of the ${k.days} days, how far it was below the cash rate (${pct4(k.cash_rate / YEAR)} a day), or 0 if above. Squared, averaged, square root, × √${YEAR}.`,
  },
  // -- losses
  {
    key: 'var95',
    group: 'losses',
    label: 'VaR 95%',
    unit: 'percent',
    signed: true,
    what: 'Value at risk: 1 day in 20 was this bad or worse.',
    get: (r) => r.m.var95,
    how: (r, k) =>
      `The worst 5% of ${k.days} days are ${r.m.days95} days. This is the mildest of those.`,
  },
  {
    key: 'var95_money',
    group: 'losses',
    label: 'VaR 95% ($)',
    unit: 'money',
    signed: true,
    what: 'The same loss on what you hold today: 1 day in 20 in this window was this bad or worse.',
    get: (r) => dollars(r, r.m.var95),
    how: (r) => `${pct4(r.m.var95)} of ${money(r.value)}.`,
  },
  {
    key: 'shortfall95',
    group: 'losses',
    label: 'Shortfall 95%',
    unit: 'percent',
    signed: true,
    what: 'Expected shortfall: the average loss on those worst days.',
    get: (r) => r.m.shortfall95,
    how: (r) => `The average of the ${r.m.days95} worst days.`,
  },
  {
    key: 'shortfall95_money',
    group: 'losses',
    label: 'Shortfall 95% ($)',
    unit: 'money',
    signed: true,
    what: 'The average loss on those worst days, on what you hold today.',
    get: (r) => dollars(r, r.m.shortfall95),
    how: (r) => `${pct4(r.m.shortfall95)} of ${money(r.value)}.`,
  },
  {
    key: 'var99',
    group: 'losses',
    label: 'VaR 99%',
    unit: 'percent',
    signed: true,
    what: 'Value at risk: 1 day in 100 was this bad or worse.',
    get: (r) => r.m.var99,
    how: (r, k) => `${few(r.m.days99, k.days)} This is the mildest of those.`,
  },
  {
    key: 'shortfall99',
    group: 'losses',
    label: 'Shortfall 99%',
    unit: 'percent',
    signed: true,
    what: 'Expected shortfall: the average loss on the worst 1% of days.',
    get: (r) => r.m.shortfall99,
    how: (r, k) => `${few(r.m.days99, k.days)} This is their average.`,
  },
  {
    key: 'worst_day',
    group: 'losses',
    label: 'Worst day',
    unit: 'percent',
    signed: true,
    what: 'The largest one-day loss in this window.',
    get: (r) => r.m.worst_day,
    how: (r) => `On ${r.m.worst_day_date}.`,
  },
  {
    key: 'worst_month',
    group: 'losses',
    label: 'Worst month',
    unit: 'percent',
    signed: true,
    what: 'The worst 21 trading days in a row.',
    get: (r) => r.m.worst_month,
    how: (r) => `From the close of ${r.m.worst_month_start} to that of ${r.m.worst_month_end}.`,
  },
  {
    key: 'drawdown',
    group: 'losses',
    label: 'Worst fall',
    unit: 'percent',
    signed: true,
    what: 'Maximum drawdown: the largest drop from an earlier high.',
    get: (r) => r.m.drawdown,
    how: ({ m }) =>
      m.drawdown_peak && m.drawdown_trough
        ? `From the high of ${m.drawdown_peak} to the low of ${m.drawdown_trough}. ${m.drawdown_recovered ? `Back at that high on ${m.drawdown_recovered}.` : 'It hasn’t been back at that high since.'}`
        : 'It never closed below an earlier high.',
  },
  {
    key: 'drawdown_now',
    group: 'losses',
    label: 'Below high now',
    unit: 'percent',
    signed: true,
    what: 'How far it is below its highest close in this window.',
    get: (r) => r.m.drawdown_now,
    how: (_, k) => `At the close of ${k.end}, dividends included.`,
  },
  {
    key: 'drawdown_longest',
    group: 'losses',
    label: 'Longest below high (days)',
    unit: 'days',
    what: 'The longest it took to get back to an earlier high, in calendar days, including a wait that isn’t over.',
    get: (r) => r.m.drawdown_longest,
    how: () => 'Counted from the high to the day it was passed again, or to the last day.',
  },
  {
    key: 'ulcer',
    group: 'losses',
    label: 'Ulcer index',
    unit: 'percent',
    what: 'How deep and how long the falls were, in one figure. 0 is a line that only rises.',
    get: (r) => r.m.ulcer,
    how: (_, k) =>
      `Its distance below the last high on each of ${k.days + 1} closes, squared, averaged, square root.`,
  },
  // -- against the benchmark
  {
    key: 'beta',
    group: 'benchmark',
    label: 'Beta',
    unit: 'ratio',
    what: 'How much it has moved, on average, for each 1% the benchmark moved.',
    get: (r) => r.against?.beta ?? null,
    how: (r, k) =>
      `Correlation ${ratio4(r.against?.correlation)} × its volatility ${pct(r.m.volatility)} ÷ the benchmark’s ${pct(k.benchmark?.volatility)}.`,
  },
  {
    key: 'drop',
    group: 'benchmark',
    label: `If it falls ${DROP}% ($)`,
    unit: 'money',
    signed: true,
    what: `What beta suggests you would lose if the benchmark fell ${DROP}%. Real falls are often worse than beta says.`,
    get: (r) => (missing(r.against?.beta) ? null : dollars(r, -DROP * r.against.beta)),
    how: (r) => `Beta ${ratio4(r.against?.beta)} × -${DROP}% × ${money(r.value)}.`,
  },
  {
    key: 'correlation',
    group: 'benchmark',
    label: 'Correlation',
    unit: 'ratio',
    what: 'How closely it moves with the benchmark: 1 is always together, 0 is no link, -1 is always opposite.',
    get: (r) => r.against?.correlation ?? null,
    how: (_, k) => `From ${k.days} pairs of daily returns.`,
  },
  {
    key: 'r2',
    group: 'benchmark',
    label: 'R²',
    unit: 'percent',
    what: 'The part of its moves the benchmark explains. The rest is its own.',
    get: (r) => (missing(r.against?.correlation) ? null : 100 * r.against.correlation ** 2),
    how: (r) => `Correlation ${ratio4(r.against?.correlation)} squared.`,
  },
  {
    key: 'tracking',
    group: 'benchmark',
    label: 'Tracking error',
    unit: 'percent',
    what: 'How far its return strays from the benchmark’s in a typical year.',
    get: (r) => r.against?.tracking_error ?? null,
    how: (_, k) =>
      `The standard deviation of the daily difference between the two over ${k.days} days, × √${YEAR}.`,
  },
  {
    key: 'alpha',
    group: 'benchmark',
    label: 'Alpha',
    unit: 'percent',
    signed: true,
    what: 'Return per year beyond what its beta explains.',
    get: (r) => r.against?.alpha ?? null,
    how: (r, k) =>
      `Its return ${pct(r.m.annual_return)} less what beta earns: cash rate ${pct(k.cash_rate)} + beta ${ratio4(r.against?.beta)} × (benchmark ${pct(k.benchmark?.annual_return)} - cash rate ${pct(k.cash_rate)}).${hindsight(r)}`,
  },
  {
    key: 'up',
    group: 'benchmark',
    label: 'Up capture',
    unit: 'percent',
    what: 'On days the benchmark rose, how much of its gain it made. Above 100% is more than the benchmark.',
    get: (r) => r.against?.up_capture ?? null,
    how: () => 'The sum of its returns on those days ÷ the sum of the benchmark’s.',
  },
  {
    key: 'down',
    group: 'benchmark',
    label: 'Down capture',
    unit: 'percent',
    what: 'On days the benchmark fell, how much of its loss it took. Lower is better.',
    get: (r) => r.against?.down_capture ?? null,
    how: () => 'The sum of its returns on those days ÷ the sum of the benchmark’s.',
  },
  // -- return for the risk
  {
    key: 'return',
    group: 'reward',
    label: 'Return a year',
    unit: 'percent',
    signed: true,
    what: 'Dividends included, in the account’s currency. For today’s holdings, not what you earned: that is on Performance.',
    get: (r) => r.m.annual_return,
    how: (r, k) =>
      `${pct(r.m.total_return)} from ${k.start} to ${k.end}${years(k) > 1.01 ? `, compounded over ${years(k).toFixed(1)} years` : ''}.${hindsight(r)}`,
  },
  {
    key: 'sharpe',
    group: 'reward',
    label: 'Sharpe',
    unit: 'ratio',
    signed: true,
    what: 'Return above cash for each point of volatility. Higher is better.',
    get: (r) => r.m.sharpe,
    how: (r, k) =>
      `(Return ${pct(r.m.annual_return)} - cash rate ${pct(k.cash_rate)}) ÷ volatility ${pct(r.m.volatility)}. With ${years(k).toFixed(1)} years of prices, the margin of error is about ±${sharpeMargin(r.m.annual_return ?? 0, years(k)).toFixed(1)} (19 times in 20).${hindsight(r)}`,
  },
  {
    key: 'sortino',
    group: 'reward',
    label: 'Sortino',
    unit: 'ratio',
    signed: true,
    what: 'Like Sharpe, but only counts moves below cash as risk.',
    get: (r) => r.m.sortino,
    how: (r, k) =>
      `(Return ${pct(r.m.annual_return)} - cash rate ${pct(k.cash_rate)}) ÷ downside volatility ${pct(r.m.downside)}.${hindsight(r)}`,
  },
  {
    key: 'treynor',
    group: 'reward',
    label: 'Treynor',
    unit: 'percent',
    signed: true,
    what: 'Return above cash for each unit of beta. Compare it with the benchmark’s own return above cash.',
    get: (r) => r.against?.treynor ?? null,
    how: (r, k) =>
      `(Return ${pct(r.m.annual_return)} - cash rate ${pct(k.cash_rate)}) ÷ beta ${ratio4(r.against?.beta)}. The benchmark made ${pct((k.benchmark?.annual_return ?? 0) - k.cash_rate)} above cash.${hindsight(r)}`,
  },
  {
    key: 'information',
    group: 'reward',
    label: 'Information',
    unit: 'ratio',
    signed: true,
    what: 'How much it beat the benchmark for each point it strayed from it.',
    get: (r) => r.against?.information ?? null,
    how: (r, k) =>
      `(Return ${pct(r.m.annual_return)} - benchmark ${pct(k.benchmark?.annual_return)}) ÷ tracking error ${pct(r.against?.tracking_error)}.${hindsight(r)}`,
  },
  {
    key: 'calmar',
    group: 'reward',
    label: 'Calmar',
    unit: 'ratio',
    signed: true,
    what: 'Return a year for each point of the worst fall.',
    get: (r) => r.m.calmar,
    how: (r) =>
      `Return ${pct(r.m.annual_return)} ÷ worst fall ${pct(Math.abs(r.m.drawdown))}.${hindsight(r)}`,
  },
  // -- shape
  {
    key: 'skew',
    group: 'shape',
    label: 'Skew',
    unit: 'ratio',
    signed: true,
    what: 'Below 0: its largest moves were mostly losses. Above 0: mostly gains.',
    get: (r) => r.m.skew,
    how: (_, k) =>
      `The average cubed distance from the mean over ${k.days} days, in standard deviations.`,
  },
  {
    key: 'kurtosis',
    group: 'shape',
    label: 'Fat tails',
    unit: 'ratio',
    what: 'Excess kurtosis: how far extreme days dominate, compared with a bell curve, where it is 0. Higher means larger or more frequent extremes. It isn’t a number of times, and one very bad day can cause it.',
    get: (r) => r.m.kurtosis,
    how: (_, k) =>
      `The average distance from the mean to the 4th power over ${k.days} days, in standard deviations, less 3.`,
  },
]

function few(count: number, days: number): string {
  const which =
    count === 1
      ? `The worst 1% of ${days} days is a single day.`
      : `The worst 1% of ${days} days are ${count} days.`
  return count < 10 ? `${which} So few days make this a rough figure.` : which
}

/** Today's holdings were chosen knowing part of this history. */
const hindsight = (row: Row) =>
  row.kind === 'benchmark'
    ? ''
    : ' You chose today’s holdings knowing this past, so it says little about the future.'

/** How far the Sharpe ratio may be off, 19 times in 20. The error of a compounded return is its
 * growth × volatility ÷ √years; the volatility cancels out. */
export const sharpeMargin = (annualReturn: number, span: number) =>
  span > 0 ? (1.96 * (1 + annualReturn / 100)) / Math.sqrt(span) : 0

export interface Explanation {
  title: string
  value: string
  what: string
  how: string
}

/** What a figure means and the sum behind it. */
export function explain(measure: Measure, row: Row, risk: Risk): Explanation {
  const value = measure.get(row)
  return {
    title: `${row.label}: ${measure.label}`,
    value: format(measure, value),
    what: measure.what,
    how: value === null ? whyMissing(measure, row, risk) : measure.how(row, risk),
  }
}

// -- where the risk is -----------------------------------------------------------------

export type By = 'holding' | 'sector' | 'kind' | 'currency'

export const BY: { value: By; label: string }[] = [
  { value: 'holding', label: 'Holding' },
  { value: 'sector', label: 'Sector' },
  { value: 'kind', label: 'Type' },
  { value: 'currency', label: 'Currency' },
]

const KINDS: Record<string, string> = {
  EQ: 'Stocks',
  ETF: 'ETFs',
  FUND: 'Funds',
  CRYPTO: 'Crypto',
}

export interface Slice {
  name: string
  weight: number
  risk: number
  value: number
}

function sliceName(p: RiskPosition, by: By): string {
  if (by === 'holding') return p.symbol
  if (by === 'currency') return p.currency
  if (by === 'kind') return KINDS[p.kind] ?? p.kind
  if (p.sector) return p.sector
  return p.kind === 'EQ' ? 'Sector not known' : (KINDS[p.kind] ?? p.kind)
}

/** Weight and share of risk added up by group, riskiest first. */
export function slices(risk: Risk, by: By): Slice[] {
  const out = new Map<string, Slice>()
  for (const p of risk.positions) {
    const name = sliceName(p, by)
    const s = out.get(name) ?? { name, weight: 0, risk: 0, value: 0 }
    s.weight += p.weight
    s.risk += p.within.risk_share ?? 0
    s.value += p.value
    out.set(name, s)
  }
  return [...out.values()].sort((a, b) => b.risk - a.risk)
}

// -- the headline ----------------------------------------------------------------------

export interface Fact {
  label: string
  value: string
  detail: string
}

export function facts(risk: Risk): Fact[] {
  const m = risk.portfolio
  const row = rowsOf(risk).top[0]
  if (!m || !row) return []
  const out: Fact[] = [
    {
      label: 'Most days stay within',
      value: `± ${money(dollars(row, oneDay(m)))}`,
      detail: `${pct(oneDay(m))} of ${money(risk.value)}, one standard deviation`,
    },
    {
      label: '1 day in 20 lost at least',
      ...(m.var95 < 0
        ? {
            value: money(dollars(row, m.var95)),
            detail: `${pct(m.var95)}, and ${money(dollars(row, m.shortfall95))} on average`,
          }
        : {
            value: '$0',
            detail:
              m.worst_day < 0
                ? 'Fewer than 1 day in 20 lost anything'
                : 'No day in this window lost anything',
          }),
    },
    {
      label: 'Volatility a year',
      value: pct(m.volatility, 1),
      detail: risk.benchmark
        ? `Benchmark ${pct(risk.benchmark.volatility, 1)}`
        : 'How much it swings in a year',
    },
    {
      label: 'Worst fall',
      value: pct(m.drawdown, 1),
      detail:
        m.drawdown_peak && m.drawdown_trough
          ? `${m.drawdown_peak} to ${m.drawdown_trough}`
          : 'None in this window',
    },
  ]
  if (!missing(risk.portfolio_against?.beta))
    out.push({
      label: 'Beta',
      value: ratio(risk.portfolio_against.beta),
      detail: 'Move for each 1% of the benchmark',
    })
  if (risk.average_volatility && risk.effective_holdings) {
    const saved = 100 * (1 - m.volatility / risk.average_volatility)
    out.push({
      label: 'Diversification removes',
      value: pct(saved, 0),
      detail: `Holdings average ${pct(risk.average_volatility, 1)} volatility; together ${pct(m.volatility, 1)}. Average correlation ${ratio(risk.average_correlation)}`,
    })
    out.push({
      label: 'As concentrated as',
      value: `${risk.effective_holdings.toFixed(1)} equal holdings`,
      detail: `You have ${risk.positions.length}. By weight only (1 ÷ the sum of squared weights): a fund counts as one, whatever it holds`,
    })
  }
  return out
}

// -- over time -------------------------------------------------------------------------

export function riskPlot(risk: Risk, palette: string[]): Plot {
  const line = (
    id: string,
    label: string,
    color: number,
    points: { time: string; value: number }[],
  ): PlotSeries => ({
    id,
    label,
    color: palette[color] ?? '#4c8dff',
    kind: 'line',
    precision: 1,
    suffix: '%',
    points,
  })
  const name = risk.benchmark_name ?? 'Benchmark'
  const falls = [line('mine-dd', 'Portfolio', 0, drawdown(risk.growth))]
  const swings = [line('mine-vol', 'Portfolio', 0, risk.volatility)]
  if (risk.benchmark_growth.length > 0) {
    falls.push(line('theirs-dd', name, 1, drawdown(risk.benchmark_growth)))
    swings.push(line('theirs-vol', name, 1, risk.benchmark_volatility))
  }
  return {
    panes: [
      { key: 'falls', series: falls },
      { key: 'swings', series: swings },
    ],
    log: false,
  }
}
