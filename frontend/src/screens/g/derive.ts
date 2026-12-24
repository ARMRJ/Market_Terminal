/**
 * Derived series for G: `A/B` is a ratio, `A~B` a spread (A minus B). Pure, tested.
 *
 * Alignment (shown to the user in the series description): the two inputs are combined on
 * the union of their dates, and each carries its last value forward over dates where only
 * the other one published (e.g. a monthly macro value against daily prices). Nothing is
 * produced before both inputs have started. If one input ends earlier, its last value keeps
 * being carried forward until the other one ends.
 */
import type { SeriesData } from '@/api/client'
import type { TimeValue } from './lines'

export type Op = 'ratio' | 'spread'

export type Arg = { kind: 'plain'; id: string } | { kind: 'derived'; op: Op; a: string; b: string }

const OPERATORS: { char: string; op: Op }[] = [
  { char: '/', op: 'ratio' },
  { char: '~', op: 'spread' },
]

/** Parse one command argument: `AAPL`, `AAPL/MSFT` (ratio) or `USDCAD~EURCAD` (spread). */
export function parseArg(arg: string): Arg {
  for (const { char, op } of OPERATORS) {
    const parts = arg.split(char)
    const [a, b] = parts
    if (parts.length === 2 && a && b) return { kind: 'derived', op, a, b }
  }
  return { kind: 'plain', id: arg }
}

/** Every series that has to be loaded to draw `args`, without duplicates. */
export function operandIds(args: Arg[]): string[] {
  const ids = args.flatMap((a) => (a.kind === 'plain' ? [a.id] : [a.a, a.b]))
  return [...new Set(ids)]
}

/** Forward-fill `a` and `b` onto the union of their dates, from when both have started. */
export function align(a: TimeValue[], b: TimeValue[]): { time: string; a: number; b: number }[] {
  const firstA = a[0]
  const firstB = b[0]
  if (!firstA || !firstB) return []
  const times = [...new Set([...a, ...b].map((p) => p.time))].sort()
  // biome-ignore lint/complexity/useMathMinMax: these are date strings, not numbers
  const start = firstA.time > firstB.time ? firstA.time : firstB.time
  let i = 0
  let j = 0
  const out: { time: string; a: number; b: number }[] = []
  for (const time of times) {
    while (i + 1 < a.length && (a[i + 1]?.time ?? '') <= time) i++
    while (j + 1 < b.length && (b[j + 1]?.time ?? '') <= time) j++
    if (time < start) continue
    const va = a[i]
    const vb = b[j]
    if (va && vb) out.push({ time, a: va.value, b: vb.value })
  }
  return out
}

export function combine(op: Op, a: TimeValue[], b: TimeValue[]): TimeValue[] {
  const out: TimeValue[] = []
  for (const row of align(a, b)) {
    if (op === 'ratio') {
      if (row.b !== 0) out.push({ time: row.time, value: row.a / row.b })
    } else {
      out.push({ time: row.time, value: row.a - row.b })
    }
  }
  return out
}

const unitOf = (d: SeriesData) => d.series.currency || d.series.unit

/**
 * Build a derived series from two loaded ones, shaped like any other `SeriesData` so the
 * rest of G treats it the same. Throws if a spread would mix different units.
 */
export function deriveSeries(op: Op, a: SeriesData, b: SeriesData): SeriesData {
  if (op === 'spread' && unitOf(a) !== unitOf(b)) {
    throw new Error(
      `Can't take the spread ${a.series.id}~${b.series.id}: different units ` +
        `(${unitOf(a) || 'none'} vs ${unitOf(b) || 'none'}). Use / for a ratio.`,
    )
  }
  const points = combine(
    op,
    a.points.map((p) => ({ time: p.time, value: p.value })),
    b.points.map((p) => ({ time: p.time, value: p.value })),
  )
  const sign = op === 'ratio' ? '/' : '~'
  const asOfs = [a.series.as_of, b.series.as_of].filter((x): x is string => !!x).sort()
  return {
    series: {
      id: `${a.series.id}${sign}${b.series.id}`,
      title: `${a.series.title} ${op === 'ratio' ? '÷' : '−'} ${b.series.title}`,
      kind: 'values',
      unit: op === 'ratio' ? 'ratio' : unitOf(a),
      currency: op === 'ratio' ? '' : a.series.currency,
      frequency: 'Aligned',
      description:
        'Derived. Both inputs are aligned on the union of their dates; the last value is ' +
        'carried forward where only one published.',
      source_name: [...new Set([a.series.source_name, b.series.source_name])]
        .filter(Boolean)
        .join(', '),
      asset_class: 'DERIVED',
      attributes: {},
      built_in: false,
      updating: a.series.updating || b.series.updating,
      sources: [...new Set([...a.series.sources, ...b.series.sources])],
      first_date: points[0]?.time ?? null,
      last_date: points.at(-1)?.time ?? null,
      // As old as the stalest input.
      as_of: asOfs[0] ?? null,
      last_ingest: null,
    },
    points,
    bars: null,
    dividends: [],
    capital_gains: [],
    splits: [],
  }
}

/** Resolve parsed args against loaded operands (keyed by upper-case id). Missing ones drop out;
 * a derivation that can't be made (e.g. a spread across units) is reported in `errors`. */
export function resolveArgs(
  args: Arg[],
  loaded: Map<string, SeriesData>,
): { series: SeriesData[]; errors: string[] } {
  const series: SeriesData[] = []
  const errors: string[] = []
  for (const arg of args) {
    if (arg.kind === 'plain') {
      const d = loaded.get(arg.id)
      if (d) series.push(d)
      continue
    }
    const a = loaded.get(arg.a)
    const b = loaded.get(arg.b)
    if (!a || !b) continue
    try {
      series.push(deriveSeries(arg.op, a, b))
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e))
    }
  }
  return { series, errors }
}
