import type {
  CellClickedEvent,
  CellKeyDownEvent,
  ColDef,
  ICellRendererParams,
} from 'ag-grid-community'
import { AgGridReact } from 'ag-grid-react'
import { AlertTriangle, RefreshCw, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { SeriesInfo } from '@/api/client'
import { gridTheme } from '@/grid/theme'
import { cn } from '@/lib/utils'
import { usePanelValue } from '../panelState'
import { registerScreen, type ScreenProps } from '../registry'
import { className, filterSeries, hasProblem, statusOf, statusText, usageWarning } from './database'
import { useDatabase, useRefresh, useRemove, useUsage } from './useDatabase'

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-CA', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function RemoveCell({ data }: ICellRendererParams<SeriesInfo>) {
  if (!data || data.built_in) return null
  return (
    <span
      title="Remove from the database (Delete)"
      className="grid h-full place-items-center text-fg-subtle hover:text-fg"
    >
      <X size={12} />
    </span>
  )
}

function RefreshCell() {
  return (
    <span title="Fetch now" className="grid h-full place-items-center text-fg-subtle hover:text-fg">
      <RefreshCw size={11} />
    </span>
  )
}

const action: Partial<ColDef<SeriesInfo>> = {
  headerName: '',
  sortable: false,
  resizable: false,
  width: 34,
  pinned: 'right',
}

const COLUMNS: ColDef<SeriesInfo>[] = [
  { field: 'id', headerName: 'ID', pinned: 'left', width: 150 },
  {
    field: 'title',
    headerName: 'Name',
    flex: 1,
    minWidth: 150,
    cellClass: 'font-sans text-fg-muted',
    tooltipField: 'description',
  },
  {
    colId: 'class',
    headerName: 'Class',
    valueGetter: (p) => (p.data ? className(p.data.asset_class) : ''),
    cellClass: 'font-sans',
    width: 85,
  },
  { field: 'source_name', headerName: 'Source', cellClass: 'font-sans text-fg-muted', width: 140 },
  { field: 'unit', headerName: 'Units', cellClass: 'font-sans text-fg-muted', width: 130 },
  { field: 'frequency', headerName: 'Frequency', cellClass: 'font-sans', width: 105 },
  { field: 'first_date', headerName: 'First', valueFormatter: (p) => p.value ?? '—', width: 95 },
  { field: 'last_date', headerName: 'Last', valueFormatter: (p) => p.value ?? '—', width: 95 },
  {
    field: 'as_of',
    headerName: 'Updated',
    headerTooltip: 'Last successful fetch',
    valueFormatter: (p) => formatTime(p.value),
    cellClass: 'text-fg-subtle',
    width: 115,
  },
  {
    colId: 'status',
    headerName: 'Status',
    valueGetter: (p) => (p.data ? statusText(p.data) : ''),
    cellClass: (p) =>
      cn('font-sans', p.data && statusOf(p.data) === 'error' ? 'text-down' : 'text-fg-muted'),
    tooltipValueGetter: (p) => p.data?.last_ingest?.error ?? '',
    width: 90,
  },
  { ...action, colId: 'refresh', cellRenderer: RefreshCell },
  { ...action, colId: 'remove', cellRenderer: RemoveCell },
]

const buttonClass =
  'h-6 rounded-sm border border-border px-2 text-2xs text-fg-muted hover:text-fg disabled:opacity-60'

function ConfirmRemove({ id, onClose }: { id: string; onClose(): void }) {
  const usage = useUsage(id)
  const remove = useRemove()
  const warning = usage.data ? usageWarning(usage.data) : null
  const error = usage.error ?? remove.error
  return (
    <div
      role="alertdialog"
      aria-label={`Remove ${id}`}
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface-2 px-3 py-1.5 text-2xs"
    >
      <span className="text-fg">
        Remove <span className="num">{id}</span> and all its stored data?
      </span>
      {warning && <span className="text-fg-muted">{warning}</span>}
      {error && <span className="text-down">{error.message}</span>}
      <span className="ml-auto flex gap-2">
        <button type="button" onClick={onClose} className={buttonClass}>
          Cancel
        </button>
        <button
          type="button"
          disabled={!usage.data || remove.isPending}
          onClick={() => remove.mutate(id, { onSuccess: onClose })}
          className={cn(buttonClass, 'text-down hover:text-down')}
        >
          {remove.isPending ? 'Removing…' : 'Remove'}
        </button>
      </span>
    </div>
  )
}

function DatabaseScreen(props: ScreenProps) {
  const { openPanel } = props
  const [filter, setFilter] = usePanelValue<string>(props, 'filter', '')
  const [problemsOnly, setProblemsOnly] = usePanelValue<boolean>(props, 'problems', false)
  const [removing, setRemoving] = useState<string | null>(null)
  const { series, status } = useDatabase()
  const refresh = useRefresh()
  const theme = useMemo(() => gridTheme(), [])

  const all = series.data ?? []
  const rows = useMemo(
    () => filterSeries(series.data ?? [], filter, problemsOnly),
    [series.data, filter, problemsOnly],
  )
  const problems = all.filter(hasProblem).length
  const error = series.error ?? refresh.error ?? status.error
  const warnings = [
    status.data?.backup_error && `Backup failed: ${status.data.backup_error}`,
    ...(status.data?.duplicates ?? []),
  ].filter(Boolean)

  const askRemove = (s: SeriesInfo) => {
    if (!s.built_in) setRemoving(s.id)
  }
  const onCellClicked = (e: CellClickedEvent<SeriesInfo>) => {
    if (!e.data) return
    if (e.column.getColId() === 'refresh') refresh.mutate(e.data.id)
    else if (e.column.getColId() === 'remove') askRemove(e.data)
  }
  const onCellKeyDown = (e: CellKeyDownEvent<SeriesInfo>) => {
    const key = (e.event as KeyboardEvent | null | undefined)?.key
    if (!e.data || !key) return
    if (key === 'Enter') openPanel('G', [e.data.id])
    else if (key === 'Delete') askRemove(e.data)
    else return // letters still open the command bar
    e.event?.stopPropagation()
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          // Typing here must not open the command bar.
          onKeyDown={(e) => e.stopPropagation()}
          placeholder="Filter, e.g. yahoo etf"
          aria-label="Filter series"
          className="h-6 w-52 rounded-sm border border-border bg-surface-2 px-2 text-2xs text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
        />
        <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
          <input
            type="checkbox"
            checked={problemsOnly}
            onChange={(e) => setProblemsOnly(e.target.checked)}
          />
          Problems only <span className="num">({problems})</span>
        </label>
        {refresh.isPending && (
          <span className="flex items-center gap-1 text-2xs text-fg-subtle">
            <RefreshCw size={11} className="animate-spin" /> Fetching {refresh.variables}
          </span>
        )}
        {error && (
          <span className="flex items-center gap-1 text-2xs text-down">
            <AlertTriangle size={12} /> {error.message}
          </span>
        )}
        {warnings.length > 0 && (
          <span className="flex items-center gap-1 text-2xs text-down" title={warnings.join('\n')}>
            <AlertTriangle size={12} /> {warnings[0]}
            {warnings.length > 1 && ` (+${warnings.length - 1})`}
          </span>
        )}
        <span className="num ml-auto text-2xs text-fg-subtle">
          {rows.length === all.length ? all.length : `${rows.length} of ${all.length}`} series ·
          backup {formatTime(status.data?.last_backup)}
        </span>
      </div>
      {removing && <ConfirmRemove key={removing} id={removing} onClose={() => setRemoving(null)} />}
      {series.isPending ? (
        <p className="m-auto text-fg-subtle">Loading…</p>
      ) : (
        <div className="min-h-0 flex-1">
          <AgGridReact<SeriesInfo>
            theme={theme}
            rowData={rows}
            columnDefs={COLUMNS}
            defaultColDef={{ sortable: true, resizable: true }}
            getRowId={(p) => p.data.id}
            onCellClicked={onCellClicked}
            onCellDoubleClicked={(e) => {
              const column = e.column.getColId()
              if (e.data && column !== 'refresh' && column !== 'remove') openPanel('G', [e.data.id])
            }}
            onCellKeyDown={onCellKeyDown}
            tooltipShowDelay={400}
            animateRows={false}
          />
        </div>
      )}
    </div>
  )
}

registerScreen({
  mnemonic: 'DB',
  title: 'Series database',
  description: 'Every stored series: source, units, last update; refresh or remove',
  component: DatabaseScreen,
})
