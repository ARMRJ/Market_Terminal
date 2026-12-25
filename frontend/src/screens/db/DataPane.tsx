import type { ColDef, ValueFormatterParams } from 'ag-grid-community'
import { AgGridReact } from 'ag-grid-react'
import { AlertTriangle, Loader2, X } from 'lucide-react'
import { useMemo } from 'react'
import { gridTheme } from '@/grid/theme'
import { useSeries } from '../g/useSeries'
import { decimalsFor, formatNumber, formatVolume } from '../mon/watchlist'
import { className, type DataRow, type DateRange, dataRows } from './database'

function columnsFor(rows: DataRow[], bars: boolean): ColDef<DataRow>[] {
  const decimals = decimalsFor(rows.slice(0, 50).map((r) => r.value))
  const number = (
    field: keyof DataRow,
    headerName: string,
    digits = decimals,
  ): ColDef<DataRow> => ({
    field,
    headerName,
    type: 'rightAligned',
    width: 88,
    valueFormatter: (p: ValueFormatterParams<DataRow>) =>
      typeof p.value === 'number' ? formatNumber(p.value, digits) : '',
  })
  const time: ColDef<DataRow> = { field: 'time', headerName: 'Date', width: 100, pinned: 'left' }
  if (!bars) return [time, { ...number('value', 'Value'), width: 130 }]
  const has = (field: keyof DataRow) => rows.some((r) => r[field] !== undefined)
  return [
    time,
    number('open', 'Open'),
    number('high', 'High'),
    number('low', 'Low'),
    number('value', 'Close'),
    number('adjClose', 'Adj close'),
    {
      ...number('volume', 'Volume'),
      valueFormatter: (p) => (typeof p.value === 'number' ? formatVolume(p.value) : ''),
    },
    ...(has('dividend') ? [number('dividend', 'Dividend', 4)] : []),
    ...(has('gain') ? [number('gain', 'Cap. gain', 4)] : []),
    ...(has('split') ? [number('split', 'Split', 2)] : []),
  ]
}

/** The stored data of one series, newest first. */
export function DataPane({
  id,
  range,
  onGraph,
  onClose,
}: {
  id: string
  range: DateRange
  onGraph(): void
  onClose(): void
}) {
  const [query] = useSeries([id])
  const theme = useMemo(() => gridTheme(), [])
  const data = query?.data
  const rows = useMemo(() => (data ? dataRows(data, range) : []), [data, range])
  const columns = useMemo(() => columnsFor(rows, data?.bars != null), [rows, data])
  const info = data?.series
  const details = info
    ? [
        className(info.asset_class),
        info.source_name,
        info.unit,
        info.frequency,
        ...Object.values(info.attributes),
      ].filter(Boolean)
    : []

  return (
    <aside
      aria-label={`Data of ${id}`}
      className="flex w-1/2 min-w-72 max-w-2xl shrink-0 flex-col border-l border-border"
    >
      <header className="flex shrink-0 flex-col gap-1 border-b border-border px-3 py-1.5">
        <div className="flex items-center gap-2">
          <span className="num text-fg">{id}</span>
          <span className="truncate text-fg-muted">{info?.title}</span>
          {info?.updating && (
            <span title="Fetching newer data">
              <Loader2 size={11} className="animate-spin text-fg-subtle" />
            </span>
          )}
          <button
            type="button"
            onClick={onGraph}
            className="ml-auto h-5 rounded-sm border border-border px-1.5 text-2xs text-fg-muted hover:text-fg"
          >
            Graph
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close data"
            className="text-fg-subtle hover:text-fg"
          >
            <X size={13} />
          </button>
        </div>
        <span className="truncate text-2xs text-fg-subtle">{details.join(' · ')}</span>
        {info?.description && (
          <p className="line-clamp-2 text-2xs text-fg-subtle" title={info.description}>
            {info.description}
          </p>
        )}
      </header>
      {query?.error ? (
        <p className="m-auto flex items-center gap-1 text-down">
          <AlertTriangle size={12} /> {query.error.message}
        </p>
      ) : !data ? (
        <p className="m-auto text-fg-subtle">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="m-auto text-fg-subtle">
          {data.points.length === 0 ? 'Nothing stored yet.' : 'Nothing in these dates.'}
        </p>
      ) : (
        <>
          <div className="min-h-0 flex-1">
            <AgGridReact<DataRow>
              theme={theme}
              rowData={rows}
              columnDefs={columns}
              defaultColDef={{ sortable: true, resizable: true }}
              getRowId={(p) => p.data.time}
              animateRows={false}
            />
          </div>
          <footer className="num shrink-0 border-t border-border px-3 py-0.5 text-2xs text-fg-subtle">
            {rows.length.toLocaleString('en-CA')} {rows.length === 1 ? 'row' : 'rows'}
          </footer>
        </>
      )}
    </aside>
  )
}
