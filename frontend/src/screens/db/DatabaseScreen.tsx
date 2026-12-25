import type {
  CellClickedEvent,
  CellKeyDownEvent,
  ColDef,
  ICellRendererParams,
  RowSelectionOptions,
} from 'ag-grid-community'
import { AgGridReact } from 'ag-grid-react'
import { AlertTriangle, Download, RefreshCw, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { SeriesInfo } from '@/api/client'
import { gridTheme } from '@/grid/theme'
import { cn } from '@/lib/utils'
import { usePanelValue } from '../panelState'
import { registerScreen, type ScreenProps } from '../registry'
import { DataPane } from './DataPane'
import {
  className,
  type DateRange,
  exportIds,
  filterSeries,
  hasProblem,
  MAX_EXPORT,
  statusOf,
  statusText,
  usageWarning,
} from './database'
import { useDatabase, useExport, useRefresh, useRemove, useUsage } from './useDatabase'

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

/** Tick rows to export them; clicking elsewhere on a row opens its data. */
const ROW_SELECTION: RowSelectionOptions = {
  mode: 'multiRow',
  checkboxes: true,
  headerCheckbox: true,
  enableClickSelection: false,
}
const SELECTION_COLUMN: ColDef = { pinned: 'left' }
/** Columns whose cells act on click instead of opening the data. */
const ACTION_COLUMNS = ['refresh', 'remove', 'ag-Grid-SelectionColumn']

const buttonClass =
  'h-6 rounded-sm border border-border px-2 text-2xs text-fg-muted hover:text-fg disabled:opacity-60'

function ConfirmRemove({
  id,
  onRemove,
  onClose,
}: {
  id: string
  onRemove(): void
  onClose(): void
}) {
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
          onClick={() => {
            onRemove()
            remove.mutate(id, { onSuccess: onClose })
          }}
          className={cn(buttonClass, 'text-down hover:text-down')}
        >
          {remove.isPending ? 'Removing…' : 'Remove'}
        </button>
      </span>
    </div>
  )
}

function DateBox({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange(value: string): void
}) {
  return (
    <label className="flex items-center gap-1 text-2xs text-fg-muted">
      {label}
      <input
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
        className="num h-6 rounded-sm border border-border bg-surface-2 px-1 text-2xs text-fg outline-none [color-scheme:dark] focus:border-accent"
      />
    </label>
  )
}

function DatabaseScreen(props: ScreenProps) {
  const { openPanel } = props
  const [filter, setFilter] = usePanelValue<string>(props, 'filter', '')
  const [problemsOnly, setProblemsOnly] = usePanelValue<boolean>(props, 'problems', false)
  const [from, setFrom] = usePanelValue<string>(props, 'from', '')
  const [to, setTo] = usePanelValue<string>(props, 'to', '')
  const [open, setOpen] = usePanelValue<string>(props, 'open', '')
  const [ticked, setTicked] = useState<string[]>([])
  const [removing, setRemoving] = useState<string | null>(null)
  const { series, status } = useDatabase()
  const refresh = useRefresh()
  const save = useExport()
  const theme = useMemo(() => gridTheme(), [])

  const all = series.data ?? []
  const rows = useMemo(
    () => filterSeries(series.data ?? [], filter, problemsOnly),
    [series.data, filter, problemsOnly],
  )
  const range = useMemo<DateRange>(() => ({ from, to }), [from, to])
  const reversed = from !== '' && to !== '' && from > to
  // Loading an unknown series adds it, so never open one that has been removed.
  const shown = open && all.some((s) => s.id === open) ? open : null
  const chosen = exportIds(rows, ticked, shown)
  const exportHint = reversed
    ? 'The From date is after the To date'
    : chosen.length > MAX_EXPORT
      ? `At most ${MAX_EXPORT} series at a time`
      : chosen.length === 0
        ? 'Tick series, or click one to open it'
        : `Save ${chosen.length === 1 ? chosen[0] : `${chosen.length} series`} to an Excel file`
  const canExport = !reversed && chosen.length > 0 && chosen.length <= MAX_EXPORT
  const problems = all.filter(hasProblem).length
  const error = series.error ?? refresh.error ?? save.error ?? status.error
  const warnings = [
    status.data?.backup_error && `Backup failed: ${status.data.backup_error}`,
    ...(status.data?.duplicates ?? []),
  ].filter(Boolean)

  const askRemove = (s: SeriesInfo) => {
    if (!s.built_in) setRemoving(s.id)
  }
  const onCellClicked = (e: CellClickedEvent<SeriesInfo>) => {
    if (!e.data) return
    const column = e.column.getColId()
    if (column === 'refresh') refresh.mutate(e.data.id)
    else if (column === 'remove') askRemove(e.data)
    else if (!ACTION_COLUMNS.includes(column)) setOpen(e.data.id)
  }
  const onCellKeyDown = (e: CellKeyDownEvent<SeriesInfo>) => {
    const key = (e.event as KeyboardEvent | null | undefined)?.key
    if (!e.data || !key) return
    if (key === 'Enter') setOpen(e.data.id)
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
        <DateBox label="From" value={from} onChange={setFrom} />
        <DateBox label="To" value={to} onChange={setTo} />
        <button
          type="button"
          disabled={!canExport || save.isPending}
          onClick={() => save.mutate({ ids: chosen, range })}
          title={exportHint}
          className={cn(buttonClass, 'flex items-center gap-1')}
        >
          <Download size={11} />
          {save.isPending ? 'Exporting…' : `Export to Excel (${chosen.length})`}
        </button>
        {save.data && (
          <span className="max-w-80 truncate text-2xs text-fg-subtle" title={save.data}>
            Saved to {save.data}
          </span>
        )}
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
      {removing && (
        <ConfirmRemove
          key={removing}
          id={removing}
          // An open data pane would load the series again, which adds it back.
          onRemove={() => removing === open && setOpen('')}
          onClose={() => setRemoving(null)}
        />
      )}
      {series.isPending ? (
        <p className="m-auto text-fg-subtle">Loading…</p>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="min-w-0 flex-1">
            <AgGridReact<SeriesInfo>
              theme={theme}
              rowData={rows}
              columnDefs={COLUMNS}
              defaultColDef={{ sortable: true, resizable: true }}
              getRowId={(p) => p.data.id}
              rowSelection={ROW_SELECTION}
              selectionColumnDef={SELECTION_COLUMN}
              onSelectionChanged={(e) => setTicked(e.api.getSelectedRows().map((s) => s.id))}
              onCellClicked={onCellClicked}
              onCellDoubleClicked={(e) => {
                if (e.data && !ACTION_COLUMNS.includes(e.column.getColId()))
                  openPanel('G', [e.data.id])
              }}
              onCellKeyDown={onCellKeyDown}
              tooltipShowDelay={400}
              animateRows={false}
            />
          </div>
          {shown && (
            <DataPane
              key={shown}
              id={shown}
              range={range}
              onGraph={() => openPanel('G', [shown])}
              onClose={() => setOpen('')}
            />
          )}
        </div>
      )}
    </div>
  )
}

registerScreen({
  mnemonic: 'DB',
  title: 'Series database',
  description: 'Browse every stored series and its data; export to Excel',
  component: DatabaseScreen,
})
