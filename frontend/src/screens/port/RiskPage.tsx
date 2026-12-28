/** PORT's Risk page: today's holdings, at today's weights, over past prices (ADR 0011). */
import type { CellFocusedEvent, ColDef, ColGroupDef } from 'ag-grid-community'
import { AgGridReact } from 'ag-grid-react'
import { AlertTriangle } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { ChartHost } from '@/charts/ChartHost'
import { readChartTheme } from '@/charts/theme'
import { Segmented } from '@/components/ui/segmented'
import { gridTheme } from '@/grid/theme'
import { cn } from '@/lib/utils'
import { usePanelValue } from '../panelState'
import type { ScreenProps } from '../registry'
import { BenchmarkSelect, rowHead, Section, td, th, tone } from './parts'
import { DEFAULT_BENCHMARK } from './performance'
import {
  BY,
  type By,
  dollarText,
  explain,
  facts,
  format,
  GROUPS,
  type Group,
  MEASURES,
  type Measure,
  pct,
  type Risk,
  type RiskPosition,
  type Row,
  ratio,
  riskPlot,
  rowsOf,
  slices,
  WINDOWS,
  type Window,
} from './risk'
import { useBenchmarks } from './usePerformance'
import { useRisk } from './useRisk'

const NONE: string[] = []

// -- what is measured ------------------------------------------------------------------

function Coverage({
  risk,
  adding,
  addErrors,
  without,
  onWithout,
}: {
  risk: Risk
  adding: string[]
  addErrors: Record<string, string>
  without: string[]
  onWithout(symbols: string[]): void
}) {
  const link = 'text-fg-muted underline hover:text-fg'
  const failed = risk.symbols
    .filter((s) => s in addErrors)
    .map((s) => `${s}: ${addErrors[s]?.replace(/\.$/, '')}`)
  const notes = [...failed, ...risk.notes]
  const { limit } = risk
  const late = limit?.symbols.join(', ')
  return (
    <div className="flex shrink-0 flex-col gap-0.5 border-b border-border px-3 py-1 text-2xs text-fg-subtle">
      {risk.start && (
        <span>
          Today's holdings, at today's weights, over the {risk.days} trading days from {risk.start}{' '}
          to {risk.end}. This is not what you earned (see Performance), and cash isn't included.
        </span>
      )}
      {risk.start && risk.cash_source && (
        <span>
          Ratios compare with a cash rate of {pct(risk.cash_rate)} a year, the average{' '}
          {risk.cash_source} over these days.
        </span>
      )}
      {adding.length > 0 && <span>Downloading prices for {adding.join(', ')}…</span>}
      {limit && (
        <span className="flex items-center gap-1 text-warn">
          <AlertTriangle size={11} className="shrink-0" />
          <span>
            Every figure starts on {risk.start}, because{' '}
            {limit.rate
              ? `the ${limit.rate} rate stored here does. It is needed for ${late}.`
              : `there are no earlier prices for ${late}.`}{' '}
            {limit.others && (
              <button
                type="button"
                className={link}
                onClick={() => onWithout([...new Set([...without, ...limit.symbols])])}
              >
                Leave {limit.symbols.length > 1 ? 'them' : late} out to go back further
              </button>
            )}
          </span>
        </span>
      )}
      {risk.left_out.length > 0 && (
        <ul aria-label="Left out" className="text-warn">
          {risk.left_out.map((x) => (
            <li key={x.symbol}>
              Without {x.symbol}
              {x.value !== null && ` ($${dollarText(x.value)})`}: {x.reason}.{' '}
              {x.by_user && (
                <button
                  type="button"
                  className={link}
                  onClick={() => onWithout(without.filter((s) => s !== x.symbol))}
                >
                  Put {x.symbol} back
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {risk.benchmark_problem && (
        <span className="text-warn">No comparison: {risk.benchmark_problem}.</span>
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

function Headline({ risk }: { risk: Risk }) {
  return (
    <dl className="flex shrink-0 flex-wrap gap-x-8 gap-y-2 border-b border-border px-3 py-2">
      {facts(risk).map((f) => (
        <div key={f.label}>
          <dt className="text-2xs text-fg-subtle">{f.label}</dt>
          <dd className="num text-base text-fg">{f.value}</dd>
          <dd className="text-2xs text-fg-muted">{f.detail}</dd>
        </div>
      ))}
    </dl>
  )
}

// -- every measure ---------------------------------------------------------------------

type Shown = Group | 'all'

const SHOWN: { value: Shown; label: string }[] = [{ value: 'all', label: 'All' }, ...GROUPS]

const toColumn = (m: Measure): ColDef<Row> => ({
  colId: m.key,
  headerName: m.label,
  headerTooltip: m.what,
  type: 'rightAligned',
  width: Math.max(90, 34 + m.label.length * 6.5),
  valueGetter: (p) => (p.data ? m.get(p.data) : null),
  valueFormatter: (p) => format(m, p.value),
  cellClass: (p) =>
    cn(p.value === null && 'text-fg-subtle', m.signed && p.value < 0 && 'text-down'),
})

/** Kept outside the component: a new object would reset the user's column widths. */
const EVERY_COLUMN: ColDef<Row> = { sortable: true, resizable: true, suppressMovable: true }

const NAME: ColDef<Row> = {
  colId: 'label',
  headerName: 'Holding',
  valueGetter: (p) => p.data?.label,
  tooltipValueGetter: (p) => p.data?.name,
  pinned: 'left',
  width: 105,
  cellClass: (p) => (p.data?.kind === 'position' ? 'text-fg' : 'font-sans text-fg'),
}

function columnsFor(shown: Shown): (ColDef<Row> | ColGroupDef<Row>)[] {
  return [
    NAME,
    ...GROUPS.filter((g) => shown === 'all' || g.value === shown).map(
      (g): ColGroupDef<Row> => ({
        headerName: g.label,
        children: MEASURES.filter((m) => m.group === g.value).map(toColumn),
      }),
    ),
  ]
}

function MeasureTable({ risk }: { risk: Risk }) {
  const [shown, setShown] = useState<Shown>('all')
  const [picked, setPicked] = useState({ row: 'portfolio', measure: 'volatility' })
  const theme = useMemo(() => gridTheme(), [])
  const columns = useMemo(() => columnsFor(shown), [shown])
  const { top, positions } = useMemo(() => rowsOf(risk), [risk])
  // Clicking a cell and moving with the arrow keys both focus it.
  const onFocus = useCallback((e: CellFocusedEvent<Row>) => {
    if (e.rowIndex === null || !e.column || typeof e.column === 'string') return
    const node = e.rowPinned
      ? e.api.getPinnedTopRow(e.rowIndex)
      : e.api.getDisplayedRowAtIndex(e.rowIndex)
    const row = node?.data?.id
    const measure = e.column.getColId()
    if (row) setPicked((old) => ({ row, measure: measure === 'label' ? old.measure : measure }))
  }, [])
  const row = [...top, ...positions].find((r) => r.id === picked.row) ?? top[0]
  const measure = MEASURES.find((m) => m.key === picked.measure)
  const told = row && measure ? explain(measure, row, risk) : null
  return (
    <Section
      title="Every measure"
      note="Click any figure to see what it means and how it was worked out"
    >
      <div className="flex px-3 pb-1.5">
        <Segmented<Shown> label="Measures" options={SHOWN} value={shown} onChange={setShown} />
      </div>
      {told && (
        <div
          aria-live="polite"
          className="mx-3 mb-1.5 min-h-14 border-l-2 border-accent bg-surface-2 px-3 py-1.5 text-2xs"
        >
          <p>
            <span className="text-fg">{told.title}</span>{' '}
            <span className="num ml-1 text-fg">{told.value}</span>
            <span className="ml-3 text-fg-muted">{told.what}</span>
          </p>
          <p className="pt-0.5 text-fg-muted">
            <span className="text-fg-subtle">How: </span>
            {told.how}
          </p>
        </div>
      )}
      <AgGridReact<Row>
        theme={theme}
        rowData={positions}
        pinnedTopRowData={top}
        columnDefs={columns}
        defaultColDef={EVERY_COLUMN}
        getRowId={(r) => r.data.id}
        onCellFocused={onFocus}
        domLayout="autoHeight"
        animateRows={false}
        tooltipShowDelay={300}
      />
    </Section>
  )
}

// -- where the risk is -----------------------------------------------------------------

function Bar({ value, className }: { value: number; className: string }) {
  return (
    <div className="h-1.5 w-full bg-surface-3">
      <div
        className={cn('h-full', className)}
        style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
      />
    </div>
  )
}

function Slices({ risk }: { risk: Risk }) {
  const [by, setBy] = useState<By>('holding')
  const rows = slices(risk, by)
  return (
    <Section title="Where the risk is" note="Share of the money against share of the risk">
      <div className="flex items-center gap-3 px-3 pb-1.5 text-2xs text-fg-subtle">
        <Segmented<By> label="Group by" options={BY} value={by} onChange={setBy} />
        {by === 'sector' && 'ETFs and funds hold several sectors, so they are kept apart.'}
        {by === 'currency' &&
          'The currency it trades in. A Canadian-listed fund of US stocks counts as CAD.'}
      </div>
      <table className="w-full max-w-3xl text-2xs">
        <thead>
          <tr>
            <th className={rowHead} />
            <th className={th}>Value ($)</th>
            <th className={th}>Weight</th>
            <th className={th} title="These add up to 100%. Below zero: it offsets the others.">
              Risk share
            </th>
            <th className="w-1/2" />
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.name}>
              <th scope="row" className={cn(rowHead, 'text-fg', by === 'holding' && 'num')}>
                {s.name}
              </th>
              <td className={cn(td, 'text-fg')}>{dollarText(s.value)}</td>
              <td className={cn(td, 'text-fg')}>{pct(s.weight, 1)}</td>
              <td
                className={cn(
                  td,
                  Number(s.risk.toFixed(1)) > Number(s.weight.toFixed(1)) ? 'text-warn' : 'text-fg',
                )}
              >
                {pct(s.risk, 1)}
              </td>
              <td className="px-3">
                <Bar value={s.weight} className="bg-series-1" />
                <Bar value={s.risk} className="bg-series-2" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex gap-4 px-3 pt-1 text-2xs text-fg-muted">
        <span className="flex items-center gap-1.5">
          <span className="size-2 bg-series-1" /> Weight
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2 bg-series-2" /> Risk share
        </span>
      </div>
    </Section>
  )
}

function Correlations({ risk }: { risk: Risk }) {
  const names = risk.positions.map((p) => p.symbol)
  if (names.length < 2) return null
  return (
    <Section
      title="Which holdings move together"
      note="Correlation of daily returns: 1 is always together, 0 is no link. Pairs that move together don't diversify each other"
    >
      <table className="ml-3 text-2xs">
        <thead>
          <tr>
            <th />
            {names.map((n) => (
              <th key={n} scope="col" className={cn(th, 'num')}>
                {n}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {names.map((a, i) => (
            <tr key={a}>
              <th scope="row" className="num pr-2 text-left font-normal text-fg-muted">
                {a}
              </th>
              {names.map((b, j) => {
                if (j > i) return <td key={b} />
                const v = risk.correlations[i]?.[j] ?? null
                const color = v !== null && v < 0 ? '--color-series-1' : '--color-series-2'
                const depth = i === j ? 0 : Math.round(Math.abs(v ?? 0) * 60)
                return (
                  <td
                    key={b}
                    title={`${a} and ${b}`}
                    className={cn(
                      'num min-w-12 px-2 py-0.5 text-right',
                      i === j ? 'text-fg-subtle' : 'text-fg',
                    )}
                    style={{
                      background: `color-mix(in srgb, var(${color}) ${depth}%, transparent)`,
                    }}
                  >
                    {ratio(v)}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  )
}

// -- past falls and over time ----------------------------------------------------------

const startOf = (p: RiskPosition) =>
  p.first_rate
    ? `The ${p.first_rate} rate stored here starts on ${p.first}`
    : `Its prices start on ${p.first}`

function Falls({ risk }: { risk: Risk }) {
  return (
    <Section
      title="What today's holdings did when the market fell"
      note="From the S&P 500's high to its low. Only the holdings that had prices then are counted, at today's weights"
    >
      <table className="w-full text-2xs">
        <thead>
          <tr>
            <th className={rowHead} />
            {risk.falls.map((f) => (
              <th key={f.name} scope="col" className={th}>
                <div className="text-fg-muted">{f.name}</div>
                <div className="num whitespace-nowrap">{f.start}</div>
                <div className="num whitespace-nowrap">{f.end}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" className={rowHead} title="Share of the portfolio with prices then">
              Part that had prices
            </th>
            {risk.falls.map((f) => (
              <td key={f.name} className={cn(td, f.covered < 99.5 ? 'text-warn' : 'text-fg')}>
                {pct(f.covered, 0)}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row" className={cn(rowHead, 'text-fg')}>
              Change of that part
            </th>
            {risk.falls.map((f) => (
              <td key={f.name} className={cn(td, tone(f.portfolio))}>
                {pct(f.portfolio, 1)}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row" className={rowHead} title="Its value today × the change">
              On that part's value today ($)
            </th>
            {risk.falls.map((f) => {
              const v =
                f.portfolio === null ? null : (f.portfolio / 100) * (f.covered / 100) * risk.value
              return (
                <td key={f.name} className={cn(td, tone(v))}>
                  {dollarText(v)}
                </td>
              )
            })}
          </tr>
          {risk.benchmark_name && (
            <tr>
              <th scope="row" className={rowHead}>
                {risk.benchmark_name}
              </th>
              {risk.falls.map((f) => (
                <td key={f.name} className={cn(td, tone(f.benchmark))}>
                  {pct(f.benchmark, 1)}
                </td>
              ))}
            </tr>
          )}
          {risk.positions.map((p, i) => (
            <tr key={p.symbol} className={cn(i === 0 && 'border-t border-border')}>
              <th scope="row" className={cn(rowHead, 'num')}>
                {p.symbol}
              </th>
              {risk.falls.map((f) => {
                const v = f.positions[p.symbol]
                return (
                  <td
                    key={f.name}
                    title={v === null ? startOf(p) : undefined}
                    className={cn(td, tone(v))}
                  >
                    {pct(v, 1)}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  )
}

function OverTime({ risk }: { risk: Risk }) {
  const palette = useMemo(() => readChartTheme().series, [])
  const plot = useMemo(() => riskPlot(risk, palette), [risk, palette])
  return (
    <Section
      title="Over time"
      note="Above: fall from the last high. Below: volatility a year, over the last 63 trading days (3 months)"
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
        <ChartHost wheel={false} plot={plot} fitKey={`${risk.start}|${risk.end}`} />
      </div>
    </Section>
  )
}

// -- page ------------------------------------------------------------------------------

export function RiskPage({
  account,
  panel,
}: {
  account: string
  panel: Pick<ScreenProps, 'state' | 'setState'>
}) {
  // The same benchmark as on Performance, where it can be changed.
  const [benchmark, setBenchmark] = usePanelValue<string>(panel, 'benchmark', DEFAULT_BENCHMARK)
  const [savedWindow, setWindow] = usePanelValue<string>(panel, 'riskWindow', '3Y')
  const [without, setWithout] = usePanelValue<string[]>(panel, `riskWithout:${account}`, NONE)
  const window: Window = WINDOWS.find((w) => w.value === savedWindow)?.value ?? '3Y'
  const benchmarks = useBenchmarks()
  const list = benchmarks.data ?? []
  const current = list.find((b) => b.name.toLowerCase() === benchmark.toLowerCase())
  const query = useRisk(
    account,
    benchmark,
    current?.saved_at,
    window,
    without,
    !benchmarks.isPending,
  )
  const risk = query.data
  const error = query.error ?? benchmarks.error
  const stale = query.isPlaceholderData

  return (
    <div className="flex h-full flex-col overflow-auto">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1">
        <Segmented<Window> label="Window" options={WINDOWS} value={window} onChange={setWindow} />
        <BenchmarkSelect list={list} value={current?.name ?? null} onPick={setBenchmark} />
        {stale && !error && <span className="text-2xs text-warn">Calculating…</span>}
      </div>
      {error && <p className="px-3 py-1 text-2xs text-down">{error.message}</p>}
      {!risk && !error && <p className="m-auto text-fg-subtle">Calculating…</p>}
      {risk && (
        <div aria-busy={stale} className={cn('shrink-0', stale && 'opacity-40')}>
          <Coverage
            risk={risk}
            adding={query.adding}
            addErrors={query.addErrors}
            without={without}
            onWithout={setWithout}
          />
          {risk.portfolio ? (
            <>
              <Headline risk={risk} />
              <MeasureTable risk={risk} />
              <Slices risk={risk} />
              <Correlations risk={risk} />
              <Falls risk={risk} />
              <OverTime risk={risk} />
            </>
          ) : (
            <p className="px-3 py-6 text-center text-fg-subtle">
              {query.adding.length > 0
                ? 'Nothing can be measured until the prices have arrived.'
                : 'None of the holdings can be measured yet.'}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
