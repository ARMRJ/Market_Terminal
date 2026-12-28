import { AlertTriangle, Pencil, Plus } from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'
import { ChartHost } from '@/charts/ChartHost'
import { readChartTheme } from '@/charts/theme'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/utils'
import { usePanelValue } from '../panelState'
import type { ScreenProps } from '../registry'
import { BenchmarkEditor } from './BenchmarkEditor'
import {
  type Benchmark,
  DEFAULT_BENCHMARK,
  gainsByCause,
  growthPlot,
  minus,
  PERIODS,
  type Performance,
  type Period,
  type PeriodKey,
  pickPeriod,
  whereToFix,
} from './performance'
import { formatMoney, formatPct } from './portfolio'
import { useBenchmarks, usePerformance } from './usePerformance'

/** Saved when the user wants no comparison. No benchmark can have this name's meaning. */
const NO_BENCHMARK = '-'
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const tone = (v: number | null | undefined) =>
  v && v > 0 ? 'text-up' : v && v < 0 ? 'text-down' : 'text-fg'

const th = 'px-2 py-1 text-right font-normal text-fg-subtle'
const td = 'num px-2 py-0.5 text-right'
const rowHead = 'px-3 py-0.5 text-left font-normal text-fg-muted whitespace-nowrap'

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="min-w-0 shrink-0 border-b border-border py-1.5">
      <h3 className="px-3 pb-1 text-2xs text-fg">
        {title}
        {note && <span className="ml-2 text-fg-subtle">{note}</span>}
      </h3>
      <div className="overflow-x-auto">{children}</div>
    </section>
  )
}

// -- returns ---------------------------------------------------------------------------

interface ReturnRow {
  label: string
  title: string
  get(p: Period): number | null
  money?: boolean
  /** Coloured by sign. */
  toned?: boolean
  /** Starts a new group: a line above it. */
  first?: boolean
  /** Only when there is a benchmark. */
  compares?: boolean
}

const RETURN_ROWS: ReturnRow[] = [
  {
    label: 'Investments',
    title: 'Time-weighted: how the investments did, whatever you deposited and when',
    get: (p) => p.portfolio,
    toned: true,
  },
  {
    label: 'Benchmark',
    title: 'Time-weighted, dividends reinvested, in the account currency',
    get: (p) => p.benchmark,
    toned: true,
    compares: true,
  },
  {
    label: 'Difference',
    title: 'Investments less benchmark, in percentage points',
    get: (p) => minus(p.portfolio, p.benchmark),
    toned: true,
    compares: true,
  },
  {
    label: 'Your money',
    title: 'Money-weighted: what your own dollars earned, including when you deposited them',
    get: (p) => p.money_weighted,
    toned: true,
    first: true,
  },
  {
    label: 'Same deposits in benchmark',
    title: 'Money-weighted: your deposits, on the same days, put into the benchmark',
    get: (p) => p.benchmark_money_weighted,
    toned: true,
    compares: true,
  },
  {
    label: 'Ahead or behind ($)',
    title: 'Your end value less what the same deposits would be worth in the benchmark',
    get: (p) => minus(p.end_value, p.benchmark_end_value),
    money: true,
    toned: true,
    compares: true,
  },
  {
    label: 'Worst fall',
    title: 'Largest drop from an earlier peak within the period, not counting withdrawals',
    get: (p) => p.drawdown,
    first: true,
  },
  {
    label: "Benchmark's worst fall",
    title: 'Largest drop from an earlier peak within the period',
    get: (p) => p.benchmark_drawdown,
    compares: true,
  },
]

function ReturnTable({
  perf,
  selected,
  onSelect,
}: {
  perf: Performance
  selected: PeriodKey
  onSelect(p: PeriodKey): void
}) {
  const columns = PERIODS.map((c) => ({ ...c, p: perf.periods.find((p) => p.period === c.value) }))
  const rows = RETURN_ROWS.filter((r) => !r.compares || perf.benchmark !== null)
  return (
    <table className="w-full text-2xs">
      <thead>
        <tr>
          <th className={rowHead} />
          {columns.map(({ value, label, p }) => (
            <th key={value} scope="col" className={th}>
              <button
                type="button"
                disabled={!p}
                aria-pressed={value === selected}
                onClick={() => onSelect(value)}
                title={p ? `From the close of ${p.start} to ${p.end}` : 'The history is shorter'}
                className={cn('hover:text-fg', value === selected && 'text-accent')}
              >
                {label}
                {p?.annualized && ' /yr'}
              </button>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label} className={cn(r.first && 'border-t border-border')}>
            <th scope="row" className={rowHead} title={r.title}>
              {r.label}
            </th>
            {columns.map(({ value, p }) => {
              const v = p ? r.get(p) : null
              return (
                <td key={value} className={cn(td, r.toned ? tone(v) : 'text-fg')}>
                  {r.money ? formatMoney(v, true) : formatPct(v)}
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

// -- contributions and months ----------------------------------------------------------

function ContributionTable({ period }: { period: Period }) {
  const total = gainsByCause(period.contributions)
  const cells = (c: typeof total) => (
    <>
      <td className={cn(td, tone(c.contribution))}>{formatPct(c.contribution)}</td>
      <td className={cn(td, tone(c.price))}>{formatMoney(c.price, true)}</td>
      <td className={cn(td, tone(c.currency))}>{formatMoney(c.currency, true)}</td>
      <td className={cn(td, tone(c.income))}>{formatMoney(c.income, true)}</td>
      <td className={cn(td, tone(c.gain))}>{formatMoney(c.gain, true)}</td>
    </>
  )
  return (
    <table className="w-full text-2xs">
      <thead>
        <tr>
          <th className={rowHead}>Holding</th>
          <th
            className={th}
            title={`Percentage points of the period's return${period.annualized ? ', over the whole period rather than per year' : ''}. The rows add up to it.`}
          >
            Contribution
          </th>
          <th className={th} title="Price moves, including commissions and trades during the day">
            Price
          </th>
          <th className={th} title="Exchange-rate moves on holdings priced in another currency">
            Currency
          </th>
          <th className={th} title="Dividends from their ex-date, less taxes and fees">
            Income
          </th>
          <th className={th}>Total ($)</th>
        </tr>
      </thead>
      <tbody>
        {period.contributions.map((c) => (
          <tr key={c.symbol ?? ''} className="hover:bg-surface-2">
            <th scope="row" className={cn(rowHead, 'text-fg', c.symbol && 'num')}>
              {c.symbol ?? 'Fees and interest'}
            </th>
            {cells(c)}
          </tr>
        ))}
        <tr className="border-t border-border">
          <th scope="row" className={rowHead}>
            Total
          </th>
          {cells(total)}
        </tr>
      </tbody>
    </table>
  )
}

function MonthTable({ perf }: { perf: Performance }) {
  return (
    <table className="w-full text-2xs">
      <thead>
        <tr>
          <th className={rowHead} />
          {MONTHS.map((m) => (
            <th key={m} scope="col" className={th}>
              {m}
            </th>
          ))}
          <th className={th}>Year</th>
          {perf.benchmark && <th className={th}>Benchmark</th>}
        </tr>
      </thead>
      <tbody>
        {perf.years.map((y) => (
          <tr key={y.year}>
            <th scope="row" className={cn(rowHead, 'num')}>
              {y.year}
            </th>
            {MONTHS.map((name, i) => {
              const m = y.months.find((x) => x.month === i + 1)
              if (!m) return <td key={name} />
              const title = [
                m.benchmark !== null && `Benchmark ${formatPct(m.benchmark)}`,
                m.partial && 'Part of the month',
              ]
              return (
                <td
                  key={name}
                  title={title.filter(Boolean).join(' · ') || undefined}
                  className={cn(td, tone(m.portfolio), m.partial && 'italic opacity-70')}
                >
                  {formatPct(m.portfolio)}
                </td>
              )
            })}
            <td className={cn(td, tone(y.portfolio))}>{formatPct(y.portfolio)}</td>
            {perf.benchmark && (
              <td className={cn(td, tone(y.benchmark))}>{formatPct(y.benchmark)}</td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

// -- status ----------------------------------------------------------------------------

interface Prices {
  adding: string[]
  addErrors: Record<string, string>
}

/** Tickers that couldn't be added, and where to correct them. */
function failures(
  perf: Performance,
  addErrors: Record<string, string>,
  symbols = perf.symbols,
): string[] {
  return symbols
    .filter((s) => s in addErrors)
    .map((s) => `${s}: ${addErrors[s]?.replace(/\.$/, '')}.${whereToFix(perf, s)}`)
}

/** Where the figures come from and what may be wrong with them. */
function Status({ perf, adding, addErrors }: Prices & { perf: Performance }) {
  const notes = [...failures(perf, addErrors), ...perf.notes]
  return (
    <div className="flex shrink-0 flex-col gap-0.5 border-b border-border px-3 py-1 text-2xs text-fg-subtle">
      <span>
        {perf.end && `Figures to ${perf.end}`}
        {perf.checks > 0 &&
          ` · units agree with ${perf.checks_passed} of the broker's ${perf.checks} distributions`}
        {adding.length > 0 && ` · downloading prices for ${adding.join(', ')}`}
      </span>
      {perf.end_reason && (
        <span className="flex items-center gap-1 text-warn">
          <AlertTriangle size={11} className="shrink-0" /> {perf.end_reason}.
        </span>
      )}
      {notes.length > 0 && (
        <details>
          <summary className="cursor-pointer text-warn">
            {notes.length === 1 ? '1 thing' : `${notes.length} things`} may affect these figures
          </summary>
          <ul className="py-1 pl-4">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/** Splits come with the prices, so a ticker still missing can be the whole problem. */
function Blocked({ perf, adding, addErrors }: Prices & { perf: Performance }) {
  const failed = failures(perf, addErrors, perf.holding_symbols)
  const coming = adding.filter((s) => perf.holding_symbols.includes(s))
  return (
    <div className="m-auto max-w-lg px-6 text-center text-fg-subtle">
      <p className="text-fg">Returns can't be calculated from this history yet.</p>
      <ul className="py-2 text-warn">
        {perf.blocked.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      {coming.length > 0 && (
        <p className="pb-2">
          Downloading {coming.join(', ')}. The history is checked again when that is done, because a
          split can explain a difference.
        </p>
      )}
      {failed.length > 0 && (
        <div className="pb-2">
          <p>These have no prices or splits, which may be the cause:</p>
          <ul className="text-warn">
            {failed.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      )}
      <p>
        Import transaction exports that reach back to the first deposit. Nothing is shown until the
        history adds up, because the returns would be wrong.
      </p>
    </div>
  )
}

// -- page ------------------------------------------------------------------------------

function BenchmarkPicker({
  list,
  current,
  onPick,
  onEdit,
}: {
  list: Benchmark[]
  current: Benchmark | null
  onPick(name: string): void
  onEdit(what: 'edit' | 'new'): void
}) {
  const icon =
    'grid size-6 place-items-center rounded-sm border border-border text-fg-muted hover:text-fg'
  return (
    <>
      <label className="flex items-center gap-1 text-2xs text-fg-subtle">
        Benchmark
        <select
          value={current?.name ?? NO_BENCHMARK}
          onChange={(e) => onPick(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
          className="h-6 rounded-sm border border-border bg-surface-2 px-1 text-2xs text-fg"
        >
          <option value={NO_BENCHMARK}>None</option>
          {list.map((b) => (
            <option key={b.name} value={b.name}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      {current && (
        <button
          type="button"
          className={icon}
          title="Change this benchmark"
          aria-label="Change this benchmark"
          onClick={() => onEdit('edit')}
        >
          <Pencil size={11} />
        </button>
      )}
      <button
        type="button"
        className={icon}
        title="New benchmark"
        aria-label="New benchmark"
        onClick={() => onEdit('new')}
      >
        <Plus size={11} />
      </button>
      {current && (
        <span
          className="text-2xs text-fg-subtle"
          title="Results before this date were already known when the mix was chosen"
        >
          {current.components.map((c) => `${c.weight}% ${c.symbol}`).join(' · ')} · chosen{' '}
          {new Date(current.saved_at).toLocaleDateString('en-CA')}
        </span>
      )}
    </>
  )
}

export function PerformancePage({
  account,
  panel,
}: {
  account: string
  panel: Pick<ScreenProps, 'state' | 'setState'>
}) {
  const [saved, setBenchmark] = usePanelValue<string>(panel, 'benchmark', DEFAULT_BENCHMARK)
  const [wanted, setPeriod] = usePanelValue<PeriodKey>(panel, 'period', 'START')
  const [editing, setEditing] = useState<'no' | 'edit' | 'new'>('no')
  const benchmarks = useBenchmarks()
  const query = usePerformance(account, saved)
  const perf = query.data
  const period = perf ? pickPeriod(perf.periods, wanted) : undefined
  const palette = useMemo(() => readChartTheme().series, [])
  const plot = useMemo(
    () => (perf && period ? growthPlot(perf, period, palette) : null),
    [perf, period, palette],
  )
  const list = benchmarks.data ?? []
  const listed = list.find((b) => b.name.toLowerCase() === saved.toLowerCase()) ?? null
  const measured = perf?.benchmark
  // Another window may have saved it again since the list was read.
  const newer =
    listed &&
    measured?.name === listed.name &&
    Date.parse(measured.saved_at) > Date.parse(listed.saved_at)
  const current = newer ? measured : listed
  const error = query.error ?? benchmarks.error
  const ready = perf !== undefined && perf.blocked.length === 0
  // Saved again under the same name: these figures are still those of the earlier weights.
  const outdated = Boolean(measured && current && measured.saved_at !== current.saved_at)
  const stale = query.isPlaceholderData || outdated

  return (
    <div className="flex h-full flex-col overflow-auto">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1">
        <Segmented<PeriodKey>
          label="Period"
          options={PERIODS.map((o) => ({
            ...o,
            disabled: !perf?.periods.some((p) => p.period === o.value),
          }))}
          value={period?.period ?? wanted}
          onChange={setPeriod}
        />
        <BenchmarkPicker
          list={list}
          current={current}
          onPick={(name) => {
            setBenchmark(name)
            setEditing('no')
          }}
          onEdit={setEditing}
        />
        {stale && !error && <span className="text-2xs text-warn">Calculating…</span>}
      </div>
      {editing !== 'no' && (
        <BenchmarkEditor
          key={editing === 'edit' ? saved : ''}
          benchmark={editing === 'edit' ? current : null}
          list={list}
          onDone={(name) => {
            if (name !== null) setBenchmark(name || NO_BENCHMARK)
            setEditing('no')
          }}
        />
      )}
      {error && <p className="px-3 py-1 text-2xs text-down">{error.message}</p>}
      {!perf && !error && <p className="m-auto text-fg-subtle">Calculating…</p>}
      {perf && !ready && <Blocked perf={perf} adding={query.adding} addErrors={query.addErrors} />}
      {ready && <Status perf={perf} adding={query.adding} addErrors={query.addErrors} />}
      {ready && !period && <p className="m-auto text-fg-subtle">Not enough history yet.</p>}
      {ready && period && plot && (
        // The old figures stay up, dimmed, until the new ones arrive.
        <div aria-busy={stale} className={cn('shrink-0', stale && 'opacity-40')}>
          <Section title="Returns" note="Click a period to see it below">
            <ReturnTable perf={perf} selected={period.period} onSelect={setPeriod} />
          </Section>
          <Section
            title="Growth of 100"
            note={`${period.start} to ${period.end}, with the fall from the last peak below`}
          >
            <div className="flex gap-4 px-3 text-2xs text-fg-muted">
              {plot.panes[0]?.series.map((s) => (
                <span key={s.id} className="flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: s.color }} />
                  {s.label}
                </span>
              ))}
            </div>
            <div className="relative h-72">
              <ChartHost wheel={false} plot={plot} fitKey={`${period.period}|${period.start}`} />
            </div>
          </Section>
          <Section
            title="Where it came from"
            note={`${formatMoney(period.start_value)} at the start, ${formatMoney(period.net_deposits, true)} deposited, ${formatMoney(period.end_value - period.start_value - period.net_deposits, true)} gained, ${formatMoney(period.end_value)} at the end`}
          >
            <ContributionTable period={period} />
          </Section>
          <Section title="By month" note="Time-weighted">
            <MonthTable perf={perf} />
          </Section>
        </div>
      )}
    </div>
  )
}
