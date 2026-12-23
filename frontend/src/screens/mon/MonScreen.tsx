import type {
  CellClickedEvent,
  CellKeyDownEvent,
  ColDef,
  ICellRendererParams,
  ValueFormatterParams,
} from 'ag-grid-community'
import { AgGridReact } from 'ag-grid-react'
import { AlertTriangle, Loader2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Segmented } from '@/components/ui/segmented'
import { gridTheme } from '@/grid/theme'
import { usePanelValue } from '../panelState'
import { registerScreen, type ScreenProps } from '../registry'
import { type Quote, useQuotes } from './useQuotes'
import { WatchlistMenu } from './WatchlistMenu'
import {
  addSymbols,
  decimalsFor,
  formatNumber,
  formatSigned,
  formatVolume,
  removeSymbol,
} from './watchlist'

/** How often MON asks our API for quotes. The backend refreshes watched series from the
 * provider on its own schedule (`MT_QUOTE_REFRESH_MINUTES`). */
const POLL_OPTIONS = [
  { value: '15000', label: '15s' },
  { value: '60000', label: '1m' },
  { value: '300000', label: '5m' },
] as const
type Poll = (typeof POLL_OPTIONS)[number]['value']

interface Row {
  symbol: string
  quote: Quote | undefined
  decimals: number
  /** Why the symbol couldn't be added, or the last fetch's error. */
  problem: string | null
  adding: boolean
}

const upDown = (v: unknown) =>
  typeof v === 'number' && v > 0 ? 'text-up' : typeof v === 'number' && v < 0 ? 'text-down' : ''

function formatFetched(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  const today = new Date().toDateString() === d.toDateString()
  return today
    ? d.toLocaleTimeString('en-CA', { hour: '2-digit', minute: '2-digit', hour12: false })
    : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })
}

function SymbolCell({ data }: ICellRendererParams<Row>) {
  if (!data) return null
  return (
    <span className="flex items-center gap-1.5">
      <span className="text-fg">{data.symbol}</span>
      {data.adding && <Loader2 size={11} className="animate-spin text-fg-subtle" />}
      {data.problem && (
        <span title={data.problem} className="text-down">
          <AlertTriangle size={11} />
        </span>
      )}
    </span>
  )
}

function RemoveCell() {
  return (
    <span
      title="Remove from the list (Delete)"
      className="grid h-full place-items-center text-fg-subtle hover:text-fg"
    >
      <X size={12} />
    </span>
  )
}

const num = (format: (row: Row, v: number | null) => string): Partial<ColDef<Row>> => ({
  type: 'rightAligned',
  valueFormatter: (p: ValueFormatterParams<Row>) =>
    p.data ? format(p.data, (p.value as number | null) ?? null) : '',
})

const COLUMNS: ColDef<Row>[] = [
  {
    colId: 'symbol',
    headerName: 'Symbol',
    valueGetter: (p) => p.data?.symbol,
    cellRenderer: SymbolCell,
    pinned: 'left',
    width: 120,
  },
  {
    colId: 'name',
    headerName: 'Name',
    valueGetter: (p) =>
      p.data?.quote?.title || (p.data?.adding ? 'Adding…' : (p.data?.problem ?? '')),
    flex: 1,
    minWidth: 140,
    cellClass: 'font-sans text-fg-muted',
  },
  {
    colId: 'last',
    headerName: 'Last',
    valueGetter: (p) => p.data?.quote?.last ?? null,
    ...num((r, v) => formatNumber(v, r.decimals)),
    width: 110,
  },
  {
    colId: 'change',
    headerName: 'Chg',
    valueGetter: (p) => p.data?.quote?.change ?? null,
    ...num((r, v) => formatSigned(v, r.decimals)),
    cellClass: (p) => upDown(p.value),
    width: 95,
  },
  {
    colId: 'change_pct',
    headerName: '% Chg',
    valueGetter: (p) => p.data?.quote?.change_pct ?? null,
    ...num((_, v) => formatSigned(v, 2, '%')),
    cellClass: (p) => upDown(p.value),
    width: 90,
  },
  {
    colId: 'volume',
    headerName: 'Volume',
    valueGetter: (p) => p.data?.quote?.volume ?? null,
    ...num((_, v) => formatVolume(v)),
    width: 90,
  },
  {
    colId: 'date',
    headerName: 'Date',
    headerTooltip: 'Date of the last value (exchange or publication date)',
    valueGetter: (p) => p.data?.quote?.date ?? null,
    valueFormatter: (p) => p.value ?? '—',
    cellClass: 'text-fg-muted',
    width: 100,
  },
  {
    colId: 'as_of',
    headerName: 'Fetched',
    headerTooltip: 'When the value was last fetched from the provider',
    valueGetter: (p) => p.data?.quote?.as_of ?? null,
    valueFormatter: (p) => formatFetched(p.value),
    cellClass: 'text-fg-subtle',
    width: 80,
  },
  {
    colId: 'source',
    headerName: 'Source',
    valueGetter: (p) => p.data?.quote?.sources.join(', ') ?? '',
    cellClass: 'font-sans text-fg-subtle',
    width: 130,
  },
  {
    colId: 'remove',
    headerName: '',
    cellRenderer: RemoveCell,
    sortable: false,
    resizable: false,
    width: 36,
    pinned: 'right',
  },
]

function AddBox({ onAdd }: { onAdd(input: string): void }) {
  const [value, setValue] = useState('')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onAdd(value)
        setValue('')
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        // Typing here must not open the command bar.
        onKeyDown={(e) => e.stopPropagation()}
        placeholder="Add tickers, e.g. AAPL RY.TO BTC-USD"
        aria-label="Add tickers"
        className="num h-6 w-64 rounded-sm border border-border bg-surface-2 px-2 text-2xs uppercase text-fg outline-none placeholder:normal-case placeholder:text-fg-subtle focus:border-accent"
      />
    </form>
  )
}

function MonScreen(props: ScreenProps) {
  const { args, setArgs, openPanel, setState } = props
  const [savedPoll, setPoll] = usePanelValue<Poll>(props, 'poll', '15000')
  const poll = POLL_OPTIONS.some((o) => o.value === savedPoll) ? savedPoll : '15000'
  const [listName] = usePanelValue<string>(props, 'list', '')
  const quotes = useQuotes(args, Number(poll))
  const theme = useMemo(() => gridTheme(), [])

  const rows = useMemo<Row[]>(() => {
    const bySymbol = new Map((quotes.data ?? []).map((q) => [q.symbol, q]))
    return args.map((symbol) => {
      const quote = bySymbol.get(symbol)
      const last = quote?.last ?? null
      const change = quote?.change ?? null
      return {
        symbol,
        quote,
        decimals: decimalsFor([last, last !== null && change !== null ? last - change : null]),
        problem: quotes.addErrors[symbol] ?? (quote?.id ? (quote.error ?? null) : null),
        adding: quotes.adding.includes(symbol),
      }
    })
  }, [args, quotes.data, quotes.addErrors, quotes.adding])

  const remove = (symbol: string) => setArgs(removeSymbol(args, symbol))
  const openGraph = (symbol: string) => openPanel('G', [symbol])

  const onCellClicked = (e: CellClickedEvent<Row>) => {
    if (!e.data) return
    if (e.column.getColId() === 'remove') remove(e.data.symbol)
    else openGraph(e.data.symbol)
  }

  const onCellKeyDown = (e: CellKeyDownEvent<Row>) => {
    const key = (e.event as KeyboardEvent | null | undefined)?.key
    if (!e.data || !key) return
    if (key === 'Enter') openGraph(e.data.symbol)
    else if (key === 'Delete' || key === 'Backspace') remove(e.data.symbol)
    else return // letters still open the command bar; Alt/Ctrl shortcuts still work
    e.event?.stopPropagation()
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1">
        <AddBox onAdd={(input) => setArgs(addSymbols(args, input))} />
        <WatchlistMenu
          symbols={args}
          current={listName || null}
          onLoad={(name, symbols) => {
            setArgs(symbols)
            setState({ list: name })
          }}
        />
        <Segmented<Poll> label="Refresh" options={POLL_OPTIONS} value={poll} onChange={setPoll} />
        {quotes.error && (
          <span className="flex items-center gap-1 text-2xs text-down">
            <AlertTriangle size={12} /> {quotes.error.message}
          </span>
        )}
        <span className="ml-auto text-2xs text-fg-subtle">
          {args.length > 0 && 'Click a row or press Enter for G · Delete removes'}
        </span>
      </div>
      {args.length === 0 ? (
        <p className="m-auto max-w-sm text-center text-fg-subtle">
          Add tickers above, or open MON with them:{' '}
          <span className="num text-fg">AAPL MSFT MON</span>. Stocks, ETFs, indices, crypto, FX and
          the catalog series (e.g. <span className="num text-fg">USDCAD</span>) can share one list.
        </p>
      ) : (
        <div className="min-h-0 flex-1">
          <AgGridReact<Row>
            theme={theme}
            rowData={rows}
            columnDefs={COLUMNS}
            defaultColDef={{ sortable: true, resizable: true, suppressMovable: false }}
            getRowId={(p) => p.data.symbol}
            onCellClicked={onCellClicked}
            onCellKeyDown={onCellKeyDown}
            suppressCellFocus={false}
            animateRows={false}
          />
        </div>
      )}
    </div>
  )
}

registerScreen({
  mnemonic: 'MON',
  title: 'Market monitor',
  description: 'Watchlist of tickers across asset classes',
  component: MonScreen,
  argsMode: 'append',
})
