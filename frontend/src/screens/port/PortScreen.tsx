import type {
  CellClickedEvent,
  CellValueChangedEvent,
  ColDef,
  ICellRendererParams,
  ValueFormatterParams,
  ValueParserParams,
} from 'ag-grid-community'
import { AgGridReact } from 'ag-grid-react'
import { AlertTriangle, FolderInput, Loader2, Pencil, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Segmented } from '@/components/ui/segmented'
import { gridTheme } from '@/grid/theme'
import { usePanelValue } from '../panelState'
import { registerScreen, type ScreenProps } from '../registry'
import { useQuotes } from '../w/useQuotes'
import { PerformancePage } from './PerformancePage'
import {
  type ClosedPosition,
  describeImport,
  formatMoney,
  formatPct,
  formatQty,
  type ImportResult,
  kindLabel,
  type Portfolio,
  type Position,
  pageOf,
  readTicker,
  type Shown,
  symbolsToWatch,
  type Transaction,
  VIEWS,
  type View,
} from './portfolio'
import { RiskPage } from './RiskPage'
import {
  useDismissSkipped,
  useImport,
  usePortfolio,
  useSetQuoteSymbol,
  useTransactions,
  useUpdateAccount,
} from './usePortfolio'

const SHOWN: { value: Shown; label: string }[] = [
  { value: 'held', label: 'Held' },
  { value: 'closed', label: 'Closed' },
]

const POLL_MS = 60_000

const upDown = (v: unknown) =>
  typeof v === 'number' && v > 0 ? 'text-up' : typeof v === 'number' && v < 0 ? 'text-down' : ''

const money = <T,>(signed = false): Partial<ColDef<T>> => ({
  type: 'rightAligned',
  valueFormatter: (p: ValueFormatterParams<T>) => formatMoney(p.value as number | null, signed),
  width: 110,
})

const signedMoney = <T,>(): Partial<ColDef<T>> => ({
  ...money<T>(true),
  cellClass: (p) => upDown(p.value),
})

function SymbolCell({ data }: ICellRendererParams<Position>) {
  if (!data) return null
  const gap = data.gap_quantity
  return (
    <span className="flex items-center gap-1.5">
      <span className="text-fg">{data.symbol}</span>
      {gap !== null && (
        <span
          className="text-warn"
          title={`The imported transactions account for ${formatQty(data.quantity - gap)} of ${formatQty(data.quantity)} units: ${formatQty(gap)} are missing from the history. Positions use the broker's holdings.`}
        >
          <AlertTriangle size={11} />
        </span>
      )}
    </span>
  )
}

function PriceCell({ data, valueFormatted }: ICellRendererParams<Position>) {
  if (!data) return null
  const title =
    data.price_source === 'snapshot'
      ? `Broker's price on ${data.price_date} (no market data for ${data.quote_symbol} yet)`
      : data.price_source === 'quote'
        ? `${data.quote_symbol} close on ${data.price_date}`
        : `No price: check the ticker (${data.quote_symbol})`
  return (
    <span title={title} className={data.price_source === 'quote' ? '' : 'text-fg-subtle italic'}>
      {valueFormatted}
      {data.price_currency !== 'CAD' && data.price !== null && (
        <span className="ml-1 text-fg-subtle">{data.price_currency}</span>
      )}
    </span>
  )
}

const TICKER = {
  headerName: 'Ticker',
  headerTooltip: 'Ticker that prices this holding. Double-click to change (e.g. ABC.NE).',
  editable: true,
  // Also runs when the Delete key clears the cell.
  valueParser: (p: ValueParserParams) => readTicker(p.newValue, p.oldValue),
  cellClass: 'text-fg-muted',
  width: 95,
}

const POSITION_COLUMNS: ColDef<Position>[] = [
  { field: 'symbol', headerName: 'Symbol', cellRenderer: SymbolCell, pinned: 'left', width: 95 },
  {
    field: 'name',
    headerName: 'Name',
    flex: 1,
    minWidth: 160,
    cellClass: 'font-sans text-fg-muted',
    tooltipField: 'name',
  },
  {
    field: 'quantity',
    headerName: 'Qty',
    type: 'rightAligned',
    valueFormatter: (p) => formatQty(p.value),
    width: 80,
  },
  { field: 'avg_cost', headerName: 'Avg cost', ...money<Position>(), width: 95 },
  {
    field: 'price',
    headerName: 'Price',
    type: 'rightAligned',
    valueFormatter: (p) => formatMoney(p.value),
    cellRenderer: PriceCell,
    width: 105,
  },
  { field: 'book_value', headerName: 'Book', ...money<Position>() },
  { field: 'market_value', headerName: 'Mkt value', ...money<Position>() },
  { field: 'day_change', headerName: 'Day', ...signedMoney<Position>(), width: 90 },
  {
    field: 'day_change_pct',
    headerName: 'Day %',
    type: 'rightAligned',
    valueFormatter: (p) => formatPct(p.value),
    cellClass: (p) => upDown(p.value),
    width: 80,
  },
  { field: 'unrealized', headerName: 'Unreal', ...signedMoney<Position>() },
  {
    field: 'unrealized_pct',
    headerName: 'Unreal %',
    type: 'rightAligned',
    valueFormatter: (p) => formatPct(p.value),
    cellClass: (p) => upDown(p.value),
    width: 90,
  },
  {
    field: 'weight',
    headerName: 'Weight',
    type: 'rightAligned',
    valueFormatter: (p) => formatPct(p.value, false),
    width: 80,
  },
  {
    field: 'income',
    headerName: 'Income',
    headerTooltip: 'Distributions received over the imported history',
    ...money<Position>(),
    width: 90,
  },
  {
    field: 'realized',
    headerName: 'Realized',
    headerTooltip: 'From sells over the imported history',
    ...signedMoney<Position>(),
    width: 95,
  },
  { field: 'asset_class', headerName: 'Class', cellClass: 'font-sans text-fg-muted', width: 120 },
  { field: 'quote_symbol', ...TICKER },
]

const CLOSED_COLUMNS: ColDef<ClosedPosition>[] = [
  { field: 'symbol', headerName: 'Symbol', width: 100 },
  { field: 'realized', headerName: 'Realized', ...signedMoney<ClosedPosition>() },
  { field: 'income', headerName: 'Income', ...money<ClosedPosition>() },
  { field: 'last_trade', headerName: 'Last trade', width: 110, cellClass: 'text-fg-muted' },
  { field: 'quote_symbol', ...TICKER },
  {
    field: 'incomplete',
    headerName: '',
    flex: 1,
    cellClass: 'font-sans text-warn',
    valueFormatter: (p) =>
      p.value ? 'Sold more than the history shows: realized P&L is partial' : '',
  },
]

const TXN_COLUMNS: ColDef<Transaction>[] = [
  { field: 'trade_date', headerName: 'Date', width: 105, sort: 'desc' },
  {
    field: 'kind',
    headerName: 'Type',
    valueFormatter: (p) => (p.data ? kindLabel(p.data.kind, p.data.amount) : ''),
    cellClass: 'font-sans',
    width: 115,
  },
  { field: 'symbol', headerName: 'Symbol', width: 85, valueFormatter: (p) => p.value ?? '' },
  {
    field: 'quantity',
    headerName: 'Qty',
    type: 'rightAligned',
    valueFormatter: (p) => (p.value ? formatQty(p.value) : ''),
    width: 80,
  },
  {
    field: 'price',
    headerName: 'Price',
    type: 'rightAligned',
    valueFormatter: (p) =>
      p.value && p.data
        ? `${formatMoney(p.value)}${p.data.price_currency !== p.data.currency ? ` ${p.data.price_currency}` : ''}`
        : '',
    width: 105,
  },
  { field: 'amount', headerName: 'Amount', ...signedMoney<Transaction>() },
  {
    field: 'description',
    headerName: 'Description',
    flex: 1,
    minWidth: 200,
    cellClass: 'font-sans text-fg-muted',
    tooltipField: 'description',
  },
]

function Stat({
  label,
  value,
  tone,
  title,
}: {
  label: string
  value: string
  tone?: number | null
  title?: string
}) {
  return (
    <div className="flex flex-col leading-tight" title={title}>
      <span className="text-2xs text-fg-subtle">{label}</span>
      <span className={`num text-xs ${tone === undefined ? 'text-fg' : upDown(tone) || 'text-fg'}`}>
        {value}
      </span>
    </div>
  )
}

function Summary({ p }: { p: Portfolio }) {
  const t = p.totals
  const unrealPct = t.book_value ? (t.unrealized / t.book_value) * 100 : null
  return (
    <div className="flex shrink-0 flex-wrap items-end gap-x-5 gap-y-1 border-b border-border px-3 py-1.5">
      <Stat label={`Market value (${p.currency})`} value={formatMoney(t.market_value)} />
      <Stat label="Day" value={formatMoney(t.day_change, true)} tone={t.day_change} />
      <Stat
        label="Unrealized"
        value={`${formatMoney(t.unrealized, true)} (${formatPct(unrealPct)})`}
        tone={t.unrealized}
      />
      <Stat label="Book value" value={formatMoney(t.book_value)} />
      <Stat
        label="Realized"
        value={formatMoney(t.realized, true)}
        tone={t.realized}
        title="Sells over the imported history"
      />
      <Stat
        label="Income"
        value={formatMoney(t.income + t.interest)}
        title="Distributions and interest over the imported history"
      />
      <Stat
        label="Fees & tax"
        value={formatMoney(t.fees + t.taxes, true)}
        tone={t.fees + t.taxes}
        title="Net of rebates, over the imported history"
      />
      <Stat
        label="Contributions"
        value={formatMoney(t.deposits + t.withdrawals)}
        title="Deposits less withdrawals over the imported history"
      />
      <span className="ml-auto text-2xs text-fg-subtle">
        {p.snapshot_date && <>Holdings as of {p.snapshot_date} · </>}
        History {p.history_start ?? '—'} to {p.history_end ?? '—'}
      </span>
    </div>
  )
}

function AccountPicker({ p, onPick }: { p: Portfolio; onPick(account: string): void }) {
  if (p.accounts.length < 2) return null
  return (
    <select
      aria-label="Account"
      value={p.account?.account ?? ''}
      onChange={(e) => onPick(e.target.value)}
      onKeyDown={(e) => e.stopPropagation()}
      className="h-6 rounded-sm border border-border bg-surface-2 px-1 text-2xs text-fg"
    >
      {p.accounts.map((a) => (
        <option key={a.account} value={a.account}>
          {a.name} …{a.account}
        </option>
      ))}
    </select>
  )
}

function AccountLabel({ p }: { p: Portfolio }) {
  const update = useUpdateAccount()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [type, setType] = useState('')
  const account = p.account
  if (!account) return null
  if (!editing)
    return (
      <button
        type="button"
        onClick={() => {
          setName(account.name)
          setType(account.type)
          update.reset()
          setEditing(true)
        }}
        className="flex items-center gap-1 text-xs text-fg hover:text-accent"
        title="Rename the account or set its type"
      >
        {account.name}
        {account.type && <span className="text-fg-muted">· {account.type}</span>}
        <span className="num text-fg-subtle">…{account.account}</span>
        <Pencil size={10} className="text-fg-subtle" />
      </button>
    )
  const input = 'field h-6 px-2 text-2xs'
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim()) return setEditing(false)
        // Stays open until it is saved, so a failure doesn't lose what was typed.
        update.mutate(
          { account: account.account, name: name.trim(), type: type.trim() },
          { onSuccess: () => setEditing(false) },
        )
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') setEditing(false)
      }}
    >
      <input
        className={`${input} w-36`}
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label="Account name"
      />
      <input
        className={`${input} w-20`}
        value={type}
        placeholder="RRSP"
        onChange={(e) => setType(e.target.value)}
        aria-label="Account type"
      />
      <button
        type="submit"
        disabled={update.isPending}
        className="text-2xs text-accent disabled:opacity-40"
      >
        Save
      </button>
      {update.error && <span className="text-2xs text-down">{update.error.message}</span>}
    </form>
  )
}

function ImportButtons({ onResult }: { onResult(lines: string[]): void }) {
  const fileInput = useRef<HTMLInputElement>(null)
  const run = useImport()
  const done = (results: ImportResult[]) =>
    onResult(results.length ? results.map(describeImport) : ['No CSV files found'])
  const button =
    'flex h-6 items-center gap-1 rounded-sm border border-border px-2 text-2xs text-fg-muted hover:text-fg disabled:opacity-40'
  return (
    <>
      <input
        ref={fileInput}
        type="file"
        accept=".csv,text/csv"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          if (files.length)
            run.mutate(files, {
              onSuccess: done,
              onError: (err) => onResult([err.message]),
            })
        }}
      />
      <button
        type="button"
        className={button}
        disabled={run.isPending}
        onClick={() => fileInput.current?.click()}
        title="Import broker CSV exports (holdings and transactions). Re-importing is safe."
      >
        {run.isPending ? <Loader2 size={11} className="animate-spin" /> : <Upload size={11} />}
        Import files
      </button>
      <button
        type="button"
        className={button}
        disabled={run.isPending}
        onClick={() =>
          run.mutate('folder', { onSuccess: done, onError: (err) => onResult([err.message]) })
        }
        title="Import every CSV in the import folder (./imports, or MT_BROKER_IMPORT_DIR)"
      >
        <FolderInput size={11} /> Import folder
      </button>
    </>
  )
}

function GapNotice({ p }: { p: Portfolio }) {
  if (p.gaps.length === 0) return null
  const list = p.gaps
    .map((g) => `${g.symbol} ${g.missing_quantity > 0 ? '+' : ''}${formatQty(g.missing_quantity)}`)
    .join(', ')
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-surface-2 px-3 py-1 text-2xs text-warn">
      <AlertTriangle size={12} />
      The transaction history doesn't fully explain the holdings ({list} units). Positions use the
      broker's holdings; income and realized P&L cover only the imported history.{' '}
      {p.history_end && p.snapshot_date && p.history_end < p.snapshot_date
        ? `Transactions end ${p.history_end} but holdings are from ${p.snapshot_date}: trades in between (e.g. today's) close the gap once a newer transaction export is imported.`
        : 'Import an older transaction export to close the gap.'}
    </div>
  )
}

/** Rows missing from every figure, so this shows on every page. */
function SkippedNotice({ rows, account }: { rows: string[]; account: string }) {
  const dismiss = useDismissSkipped()
  if (rows.length === 0) return null
  return (
    <div className="flex shrink-0 items-start gap-1.5 border-b border-border bg-surface-2 px-3 py-1 text-2xs text-warn">
      <AlertTriangle size={12} className="mt-0.5 shrink-0" />
      <details className="min-w-0">
        <summary className="cursor-pointer">
          {rows.length === 1 ? '1 row' : `${rows.length} rows`} of the imported files couldn't be
          read. Figures may be wrong without {rows.length === 1 ? 'it' : 'them'}.
        </summary>
        <ul className="max-h-40 overflow-y-auto py-1 pl-4">
          {rows.map((row, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two files can share a name and a line
            <li key={i}>{row}</li>
          ))}
        </ul>
        <button
          type="button"
          className="text-fg-muted underline hover:text-fg"
          disabled={dismiss.isPending}
          onClick={() => dismiss.mutate(account)}
          title="For rows you have imported from another file or don't need. New ones will still show."
        >
          I've dealt with these
        </button>
        {dismiss.error && <span className="ml-2 text-down">{dismiss.error.message}</span>}
      </details>
    </div>
  )
}

function PortScreen(props: ScreenProps) {
  const { args, setArgs, setState, openPanel } = props
  const [savedView] = usePanelValue<string>(props, 'view', 'positions')
  const [savedShown] = usePanelValue<Shown>(props, 'shown', 'held')
  const page = pageOf(args, savedView)
  const view = page.view
  const shown = page.shown ?? savedShown
  // Once the user picks a page, their choice replaces the one named in the command.
  const show = (patch: { view?: View; shown?: Shown }) => {
    setState({ view, shown, ...patch })
    if (args.length > 0) setArgs([])
  }
  const [account, setAccount] = usePanelValue<string>(props, 'account', '')
  const portfolio = usePortfolio(account || null, POLL_MS)
  const p = portfolio.data
  const transactions = useTransactions(p?.account?.account ?? null, view === 'transactions')
  const setTicker = useSetQuoteSymbol()
  const [messages, setMessages] = useState<string[]>([])
  const theme = useMemo(() => gridTheme(), [])

  // Asking W's quote endpoint for these registers unknown tickers (downloading their
  // history) and keeps them refreshed by the scheduler; reload the portfolio when they move.
  const watch = useMemo(() => symbolsToWatch(p), [p])
  const quotes = useQuotes(watch, POLL_MS)
  const refetch = portfolio.refetch
  useEffect(() => {
    if (quotes.dataUpdatedAt) void refetch()
  }, [quotes.dataUpdatedAt, refetch])

  const onPositionClick = (e: CellClickedEvent<Position>) => {
    const ticker = e.data?.quote_symbol
    if (ticker && e.column.getColId() !== 'quote_symbol') openPanel('G', [ticker])
  }
  const onTickerEdit = (
    e: CellValueChangedEvent<Position> | CellValueChangedEvent<ClosedPosition>,
  ) => {
    const value = readTicker(e.newValue, '')
    if (!e.data || !value || value === e.oldValue) return
    const row = e.data
    const { symbol, price_currency } = row
    const about = `${symbol}: ticker `
    setTicker
      .mutateAsync({
        symbol,
        quote_symbol: value,
        price_currency: value.includes('.') ? 'CAD' : price_currency,
      })
      .then(() => setMessages((old) => old.filter((m) => !m.startsWith(about))))
      .catch((err: Error) => {
        // Back to what is stored, so that typing it again counts as a change.
        if (row.quote_symbol === value) row.quote_symbol = String(e.oldValue ?? '')
        if (!e.api.isDestroyed()) e.api.refreshCells({ columns: ['quote_symbol'], force: true })
        // Caught per edit: a second edit must not hide that the first one failed.
        const text = `${about}${value} was not saved. ${err.message}`
        setMessages((old) => [...old.filter((m) => m !== text), text])
      })
  }

  const loadError = portfolio.error ?? (view === 'transactions' ? transactions.error : null)
  const empty = p && !p.account
  // These pages have their own notes on what they cover, and need the room.
  const analysis = view === 'performance' || view === 'risk'
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1">
        {p && <AccountPicker p={p} onPick={setAccount} />}
        {p && <AccountLabel key={p.account?.account} p={p} />}
        <Segmented<View>
          label="View"
          options={VIEWS}
          value={view}
          onChange={(next) => show({ view: next })}
        />
        {view === 'positions' && (
          <Segmented<Shown>
            label="Positions shown"
            options={SHOWN}
            value={shown}
            onChange={(next) => show({ shown: next })}
          />
        )}
        <ImportButtons onResult={setMessages} />
        {loadError && (
          <span className="flex items-center gap-1 text-2xs text-down">
            <AlertTriangle size={12} /> {loadError.message}
          </span>
        )}
        {p && p.unpriced.length > 0 && (
          <span className="text-2xs text-warn" title="Check their tickers in the Ticker column">
            No price: {p.unpriced.join(', ')}
          </span>
        )}
        <span className="ml-auto text-2xs text-fg-subtle">
          {view === 'positions' && shown === 'held' && p?.positions.length
            ? 'Click a row for G · double-click Ticker to change it'
            : ''}
        </span>
      </div>
      {messages.length > 0 && (
        <button
          type="button"
          onClick={() => setMessages([])}
          title="Dismiss"
          className="shrink-0 border-b border-border px-3 py-1 text-left text-2xs text-fg-muted"
        >
          {messages.map((m) => (
            <div key={m}>{m}</div>
          ))}
        </button>
      )}
      {p && !empty && !analysis && <Summary p={p} />}
      {p && !analysis && <GapNotice p={p} />}
      {p?.account && <SkippedNotice rows={p.skipped} account={p.account.account} />}
      {p && p.unrecognised > 0 && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-surface-2 px-3 py-1 text-2xs text-warn">
          <AlertTriangle size={12} className="shrink-0" />
          {p.unrecognised === 1 ? '1 imported row is' : `${p.unrecognised} imported rows are`} of a
          kind the importer doesn't know, and left out of positions. They are listed as Other under
          Transactions.
        </div>
      )}
      {empty ? (
        <p className="m-auto max-w-md text-center text-fg-subtle">
          No broker data yet. Use <span className="text-fg">Import files</span> to pick your
          holdings and transaction CSV exports, or put them in the{' '}
          <span className="num text-fg">imports/</span> folder and use{' '}
          <span className="text-fg">Import folder</span>. Everything stays on this computer.
        </p>
      ) : !p ? (
        <p className="m-auto text-fg-subtle">{portfolio.isLoading ? 'Loading…' : ''}</p>
      ) : (
        <div className="min-h-0 flex-1">
          {view === 'positions' && shown === 'held' && (
            <AgGridReact<Position>
              theme={theme}
              rowData={p.positions}
              columnDefs={POSITION_COLUMNS}
              defaultColDef={{ sortable: true, resizable: true }}
              getRowId={(r) => r.data.symbol}
              onCellClicked={onPositionClick}
              onCellValueChanged={onTickerEdit}
              stopEditingWhenCellsLoseFocus
              animateRows={false}
              tooltipShowDelay={300}
            />
          )}
          {view === 'positions' && shown === 'closed' && (
            <AgGridReact<ClosedPosition>
              theme={theme}
              rowData={p.closed}
              columnDefs={CLOSED_COLUMNS}
              defaultColDef={{ sortable: true, resizable: true }}
              getRowId={(r) => r.data.symbol}
              onCellValueChanged={onTickerEdit}
              stopEditingWhenCellsLoseFocus
              animateRows={false}
            />
          )}
          {view === 'performance' && p.account && (
            <PerformancePage account={p.account.account} panel={props} />
          )}
          {view === 'risk' && p.account && (
            <RiskPage key={p.account.account} account={p.account.account} panel={props} />
          )}
          {/* After a failed load, an empty grid would look like an account with none. */}
          {view === 'transactions' && (transactions.data || !transactions.error) && (
            <AgGridReact<Transaction>
              theme={theme}
              rowData={transactions.data ?? []}
              columnDefs={TXN_COLUMNS}
              defaultColDef={{ sortable: true, resizable: true, filter: true }}
              getRowId={(r) => r.data.id}
              animateRows={false}
              tooltipShowDelay={300}
              loading={transactions.isLoading}
            />
          )}
        </div>
      )}
    </div>
  )
}

registerScreen({
  mnemonic: 'PORT',
  title: 'Portfolio',
  description: 'Holdings, performance, risk and transactions (PORT RISK)',
  securities: false,
  component: PortScreen,
})
