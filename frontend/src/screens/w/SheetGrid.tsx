import type {
  CellDoubleClickedEvent,
  ColDef,
  ColumnMovedEvent,
  ColumnResizedEvent,
  GridApi,
  ICellRendererParams,
  RowDragEndEvent,
  SuppressKeyboardEventParams,
} from 'ag-grid-community'
import { AgGridReact, type CustomCellEditorProps, type CustomHeaderProps } from 'ag-grid-react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  GripVertical,
  LineChart,
  Loader2,
  Pencil,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { gridTheme } from '@/grid/theme'
import { cn } from '@/lib/utils'
import { ChartCell, type ChartData, NumberCell } from './CellGraphics'
import { type CurrentCell, FormulaBar } from './FormulaBar'
import { FormulaInput } from './FormulaInput'
import { FIELDS } from './fields'
import { type ColumnName, columnLetter } from './formula'
import { CHARTS, type Histories, pricesOf, rangeOf, type Scale } from './graphics'
import {
  type Cell,
  type Column,
  columnNames,
  columnScales,
  computeSheet,
  displayCell,
  displayOf,
  type GroupRow,
  groupSizes,
  isLive,
  moveRow,
  orderColumns,
  removeRow,
  type SecurityRow,
  type Sheet,
  type Sort,
  SYMBOL,
  setCell,
  setSymbol,
  typedCell,
  updateGroup,
  visibleRows,
} from './sheet'
import type { Quote } from './useQuotes'

interface SecurityItem {
  id: string
  kind: 'security'
  row: SecurityRow
  cells: Record<string, Cell>
  shown: Record<string, string>
  /** What the chart columns draw, by column id. */
  charts: Record<string, ChartData>
  /** What bars and colours are measured against, by column id; the same for every row. */
  scales: Record<string, Scale>
  /** Why the symbol couldn't be added, or the last fetch's error. */
  problem: string | null
  adding: boolean
}
interface GroupItem {
  id: string
  kind: 'group'
  row: GroupRow
  size: number
}
type Item = SecurityItem | GroupItem

/** What the user typed in a cell, as opposed to the value the cell shows. */
class Typed {
  text: string
  constructor(text: string) {
    this.text = text
  }
}

interface GridContext {
  edit(change: (sheet: Sheet) => Sheet): void
  openGraph(symbol: string): void
  /** A cell is being typed in, or no longer. */
  onCellEditing(editing: boolean): void
}
const contextOf = (p: { context: unknown }) => p.context as GridContext

const isPrintable = (e: KeyboardEvent) =>
  e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey

// -- cells ------------------------------------------------------------------------------

function SymbolCell(p: ICellRendererParams<Item>) {
  const item = p.data
  if (item?.kind !== 'security') return null
  const { symbol } = item.row
  return (
    <span className="group/symbol flex items-center gap-1.5">
      <span className="truncate text-fg" title={symbol}>
        {symbol}
      </span>
      {item.adding && <Loader2 size={11} className="shrink-0 animate-spin text-fg-subtle" />}
      {item.problem && (
        <span title={item.problem} className="shrink-0 text-down">
          <AlertTriangle size={11} />
        </span>
      )}
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Graph ${symbol}`}
        title="Graph (G)"
        onClick={() => contextOf(p).openGraph(symbol)}
        className="ml-auto shrink-0 text-fg-subtle opacity-0 hover:text-fg group-hover/symbol:opacity-100"
      >
        <LineChart size={12} />
      </button>
    </span>
  )
}

function RemoveCell(p: ICellRendererParams<Item>) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label="Remove row"
      title="Remove this row (Ctrl+Z undoes)"
      onClick={() => p.data && contextOf(p).edit((s) => removeRow(s, p.data?.id ?? ''))}
      className="grid size-full place-items-center text-fg-subtle hover:text-fg"
    >
      <X size={12} />
    </button>
  )
}

/** Cells with a drawing in them: a small chart, or a number with a bar, colour or arrow. */
function GraphicCell({
  data: item,
  sheetColumn: column,
}: ICellRendererParams<Item> & { sheetColumn: Column }) {
  if (item?.kind !== 'security') return null
  const text = item.shown[column.id] ?? ''
  if (column.kind === 'chart') {
    const data = item.charts[column.id]
    if (!data) return null
    const { label } = CHARTS[column.chart]
    const name = `${item.row.symbol} ${column.period} ${label.toLowerCase()} ${text}`.trim()
    return <ChartCell spec={column} data={data} width={column.width} text={text} name={name} />
  }
  const value = item.cells[column.id]?.value
  const scale = item.scales[column.id]
  if (typeof value !== 'number' || !scale) return text
  return <NumberCell display={displayOf(column)} value={value} scale={scale} text={text} />
}

/** Edits what was typed (a formula, not its result). A typed character replaces it. */
function CellEditor({
  typed,
  names,
  column,
  eventKey,
  onValueChange,
  context,
}: CustomCellEditorProps<Item, unknown> & { typed: string; names: readonly ColumnName[] }) {
  const replaces = eventKey?.length === 1
  const [text, setText] = useState(replaces ? eventKey : eventKey === 'Backspace' ? '' : typed)
  const input = useRef<HTMLInputElement>(null)

  const { onCellEditing } = contextOf({ context })
  useLayoutEffect(() => {
    onCellEditing(true)
    return () => onCellEditing(false)
  }, [onCellEditing])

  // Reported even if unchanged, so the grid never takes the shown value for a typed one.
  useEffect(() => onValueChange(new Typed(text)), [text, onValueChange])
  useEffect(() => {
    const el = input.current
    if (!el) return
    el.focus()
    // A formula is usually corrected, not replaced, and with the caret at its end the
    // help for what is there shows.
    if (replaces || typed.startsWith('=')) el.setSelectionRange(el.value.length, el.value.length)
    else el.select()
  }, [replaces, typed])

  return (
    <FormulaInput
      inputRef={input}
      value={text}
      onChange={setText}
      columns={names}
      exclude={column.getColId()}
      aria-label="Cell"
      className="num size-full bg-surface-3 px-2 text-fg outline-none"
    />
  )
}

/** A group heading across the whole width. */
function GroupHeading(p: ICellRendererParams<Item>) {
  const item = p.data
  const grip = useRef<HTMLSpanElement>(null)
  const [editing, setEditing] = useState(false)
  const { registerRowDragger } = p

  useEffect(() => {
    if (grip.current) registerRowDragger(grip.current)
  }, [registerRowDragger])

  const rowId = item?.id ?? ''
  const { edit } = contextOf(p)
  // The grid handles keys on its rows natively, before React would see them, so typing here
  // has to be kept from it natively too.
  const input = useCallback(
    (el: HTMLInputElement | null) => {
      if (!el) return
      el.focus()
      el.select()
      const onKeyDown = (e: KeyboardEvent) => {
        e.stopPropagation()
        if (e.key === 'Enter') el.blur()
        else if (e.key === 'Escape') setEditing(false)
      }
      const onBlur = () => {
        const label = el.value.trim()
        if (label) edit((s) => updateGroup(s, rowId, { label }))
        setEditing(false)
      }
      el.addEventListener('keydown', onKeyDown)
      el.addEventListener('blur', onBlur)
      return () => {
        el.removeEventListener('keydown', onKeyDown)
        el.removeEventListener('blur', onBlur)
      }
    },
    [edit, rowId],
  )

  if (item?.kind !== 'group') return null
  const { label, collapsed } = item.row
  const Chevron = collapsed ? ChevronRight : ChevronDown
  const button = 'text-fg-subtle opacity-0 hover:text-fg group-hover/heading:opacity-100'
  return (
    <div className="group/heading flex h-full items-center gap-1.5 bg-surface-2 px-2 text-2xs">
      <span ref={grip} title="Drag to move the group" className="cursor-grab text-fg-subtle">
        <GripVertical size={12} />
      </span>
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={() => edit((s) => updateGroup(s, item.id, { collapsed: !collapsed }))}
        className="flex items-center gap-1 text-fg-muted hover:text-fg"
      >
        <Chevron size={12} />
        {!editing && <span className="font-semibold text-fg">{label}</span>}
      </button>
      {editing && (
        <input
          ref={input}
          defaultValue={label}
          maxLength={60}
          aria-label="Group name"
          className="field h-5 w-48 px-1.5"
        />
      )}
      <span className="num text-fg-subtle">{item.size}</span>
      <button
        type="button"
        aria-label={`Rename ${label}`}
        title="Rename this group"
        onClick={() => setEditing(true)}
        className={button}
      >
        <Pencil size={11} />
      </button>
      <button
        type="button"
        aria-label={`Remove heading ${label}`}
        title="Remove this heading; its rows stay"
        onClick={() => edit((s) => removeRow(s, item.id))}
        className={button}
      >
        <X size={12} />
      </button>
    </div>
  )
}

// -- headers ----------------------------------------------------------------------------

interface HeaderExtras {
  letter: string
  hint: string
  sorted: 'up' | 'down' | null
  onSort(): void
  onMenu: (() => void) | null
}

/** Letter (for formulas), name, sort direction, and a button to change the column. */
function Header({
  displayName,
  letter,
  hint,
  sorted,
  onSort,
  onMenu,
  api,
  column,
}: CustomHeaderProps<Item> & HeaderExtras) {
  // Marks the column of the current cell.
  const [here, setHere] = useState(false)
  useEffect(() => {
    const update = () => setHere(api.getFocusedCell()?.column.getColId() === column.getColId())
    update()
    api.addEventListener('cellFocused', update)
    return () => {
      if (!api.isDestroyed()) api.removeEventListener('cellFocused', update)
    }
  }, [api, column])
  return (
    <div className="group/header flex w-full min-w-0 items-center gap-1">
      <button
        type="button"
        onClick={onSort}
        title={hint}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        <span
          className={cn(
            'num shrink-0 rounded-sm px-1',
            here ? 'bg-accent-muted font-semibold text-fg' : 'opacity-60',
          )}
        >
          {letter}
        </span>
        <span className="truncate text-fg-muted">{displayName}</span>
        {sorted === 'up' && <ArrowUp size={10} className="shrink-0 text-accent" />}
        {sorted === 'down' && <ArrowDown size={10} className="shrink-0 text-accent" />}
      </button>
      {onMenu && (
        <button
          type="button"
          aria-label={`Change column ${displayName}`}
          title="Change, delete or insert a column"
          // Before the editor's own click-elsewhere handler, so this opens rather than closes.
          onMouseDown={(e) => e.stopPropagation()}
          onClick={onMenu}
          className="shrink-0 opacity-0 hover:text-fg focus-visible:opacity-100 group-hover/header:opacity-100"
        >
          <ChevronDown size={11} />
        </button>
      )}
    </div>
  )
}

/** How long the rows stay put after typing ends. */
const RELEASE_MS = 150

// -- grid -------------------------------------------------------------------------------

/** Keys the sheet handles itself; true keeps the grid from handling them too. */
function onKey(p: SuppressKeyboardEventParams<Item>, column: Column | null): boolean {
  const { event: e, editing, data } = p
  if (editing || data?.kind !== 'security') return false
  const { edit, openGraph } = contextOf(p)
  const editable = column !== null && !isLive(column)
  if (editable) {
    if (e.key === 'Delete' || e.key === 'Backspace') {
      edit((s) => setCell(s, data.id, column.id, ''))
      return true
    }
    // Typing goes into the cell, so it must not also open the command bar.
    if (isPrintable(e)) e.stopPropagation()
    return false
  }
  if (e.key === 'Enter') {
    openGraph(data.row.symbol)
    return true
  }
  if (e.key === 'Delete') {
    edit((s) => removeRow(s, data.id))
    return true
  }
  // Elsewhere, letters open the command bar as usual rather than overwriting the symbol.
  return isPrintable(e) || e.key === 'Backspace'
}

const hasSign = (column: Column) =>
  column.kind === 'field' && FIELDS[column.field].look.startsWith('signed')

function columnDef(column: Column, columns: readonly Column[], extras: HeaderExtras): ColDef<Item> {
  const cellOf = (p: { data?: Item | undefined }): Cell | undefined =>
    p.data?.kind === 'security' ? p.data.cells[column.id] : undefined
  const signOf = (p: { data?: Item | undefined }) => {
    const value = hasSign(column) ? cellOf(p)?.value : null
    return typeof value === 'number' ? Math.sign(value) : 0
  }
  const quiet =
    column.kind === 'field' && (FIELDS[column.field].look === 'text' || column.field === 'as_of')
  const graphic = column.kind === 'chart' || displayOf(column) !== 'plain'
  return {
    colId: column.id,
    headerName: column.header,
    headerComponent: Header,
    headerComponentParams: extras,
    width: column.width,
    minWidth: 40,
    valueGetter: (p) => (p.data?.kind === 'security' ? (p.data.shown[column.id] ?? '') : ''),
    tooltipValueGetter: (p) =>
      p.data?.kind === 'security' ? p.data.shown[column.id] || undefined : undefined,
    // A drawing can change when its text doesn't: with earlier prices, or with other rows.
    ...(graphic && {
      cellRenderer: GraphicCell,
      cellRendererParams: { sheetColumn: column },
      equals: () => false,
    }),
    cellClassRules: {
      'text-right': (p) => {
        if (column.kind === 'chart') return false
        if (column.kind === 'field') return !quiet
        return typeof cellOf(p)?.value === 'number'
      },
      'font-sans': () => quiet,
      'text-fg-muted': () => quiet,
      'text-up': (p) => signOf(p) > 0,
      'text-down': (p) => signOf(p) < 0 || Boolean(cellOf(p)?.error),
    },
    suppressKeyboardEvent: (p) => onKey(p, column),
    ...(!isLive(column) && {
      editable: (p) => p.data?.kind === 'security',
      cellEditor: CellEditor,
      cellEditorParams: (p: { data: Item }) => ({
        typed: p.data.kind === 'security' ? typedCell(columns, p.data.row, column) : '',
        names: columnNames(columns),
      }),
      // The sheet is the source of truth: it changes, then the grid gets new rows.
      valueSetter: (p) => {
        const value: unknown = p.newValue
        if (!(value instanceof Typed) || p.data.kind !== 'security') return false
        // Only looked at: a formula with a deleted column wouldn't read back the same.
        if (value.text !== typedCell(columns, p.data.row, column)) {
          contextOf(p).edit((s) => setCell(s, p.data.id, column.id, value.text))
        }
        return false
      },
    }),
  }
}

export function SheetGrid({
  sheet,
  quotes,
  histories,
  addErrors,
  adding,
  sort,
  onSort,
  edit,
  openGraph,
  onEditColumn,
}: {
  sheet: Sheet
  quotes: readonly Quote[]
  histories: Histories
  addErrors: Record<string, string>
  adding: readonly string[]
  sort: Sort | null
  onSort(sort: Sort | null): void
  edit(change: (sheet: Sheet) => Sheet): void
  openGraph(symbol: string): void
  onEditColumn(id: string): void
}) {
  const theme = useMemo(() => gridTheme(), [])

  // While something is being typed the rows stay where they are, whatever prices do.
  const [held, setHeld] = useState(false)
  const typingIn = useRef(new Set<'cell' | 'bar'>())
  const release = useRef<ReturnType<typeof setTimeout>>(undefined)
  const hold = useCallback((where: 'cell' | 'bar', editing: boolean) => {
    clearTimeout(release.current)
    if (editing) typingIn.current.add(where)
    else typingIn.current.delete(where)
    if (editing) setHeld(true)
    // Not at once: Enter or a click also moves to another cell, and the grid reports that a
    // moment later by its position, so the rows must still be where they were.
    else if (typingIn.current.size === 0) {
      release.current = setTimeout(() => setHeld(false), RELEASE_MS)
    }
  }, [])
  const onCellEditing = useCallback((editing: boolean) => hold('cell', editing), [hold])
  const onBarEditing = useCallback((editing: boolean) => hold('bar', editing), [hold])
  /** The rows as last shown, by id. */
  const order = useRef<string[]>([])

  const context = useMemo<GridContext>(
    () => ({ edit, openGraph, onCellEditing }),
    [edit, openGraph, onCellEditing],
  )

  const items = useMemo<Item[]>(() => {
    const bySymbol = new Map(quotes.map((q) => [q.symbol, q]))
    const cells = computeSheet(sheet, bySymbol, histories)
    const scales = columnScales(sheet, cells)
    const sizes = groupSizes(sheet)
    let rows = visibleRows(sheet, cells, sort)
    if (held) {
      const byId = new Map(rows.map((r) => [r.id, r]))
      const before = order.current.flatMap((id) => byId.get(id) ?? [])
      if (before.length === rows.length) rows = before
    }
    return rows.map((row): Item => {
      if (row.kind === 'group') {
        return { id: row.id, kind: 'group', row, size: sizes.get(row.id) ?? 0 }
      }
      const quote = bySymbol.get(row.symbol)
      const own = cells.get(row.id) ?? {}
      const shown = Object.fromEntries(
        sheet.columns.map((c) => [c.id, displayCell(c, own[c.id], row, quote)]),
      )
      const charts: Record<string, ChartData> = {}
      for (const c of sheet.columns) {
        if (c.kind !== 'chart') continue
        const history = c.period === '1D' ? undefined : histories[c.period]?.[row.symbol]
        charts[c.id] =
          c.chart === 'range'
            ? { prices: null, range: rangeOf(c.period, history, quote) }
            : { prices: pricesOf(history, quote), range: null }
      }
      return {
        id: row.id,
        kind: 'security',
        row,
        cells: own,
        shown,
        charts,
        scales,
        problem: addErrors[row.symbol] ?? (quote?.id ? (quote.error ?? null) : null),
        adding: adding.includes(row.symbol),
      }
    })
  }, [sheet, quotes, histories, addErrors, adding, sort, held])

  const { columns } = sheet
  const columnDefs = useMemo<ColDef<Item>[]>(() => {
    // Click a header: ascending, descending, then back to the sheet's own order.
    const extras = (id: string, index: number, hint: string): HeaderExtras => ({
      letter: columnLetter(index),
      hint: `${hint}\nClick to sort`,
      sorted: sort?.column !== id ? null : sort.descending ? 'down' : 'up',
      onSort: () => {
        if (sort?.column !== id) onSort({ column: id, descending: false })
        else onSort(sort.descending ? null : { column: id, descending: true })
      },
      onMenu: id === SYMBOL ? null : () => onEditColumn(id),
    })
    return [
      {
        colId: SYMBOL,
        headerName: 'Symbol',
        headerComponent: Header,
        headerComponentParams: extras(SYMBOL, 0, 'Symbol'),
        valueGetter: (p) => (p.data?.kind === 'security' ? p.data.row.symbol : ''),
        // The cell also shows the row's state, which the value doesn't tell.
        equals: () => false,
        cellRenderer: SymbolCell,
        pinned: 'left',
        lockPosition: 'left',
        width: 130,
        // Rows keep the sorted order while a sort is on, so there is nothing to drag.
        rowDrag: sort === null,
        editable: true,
        cellEditor: CellEditor,
        cellEditorParams: (p: { data: Item }) => ({
          typed: p.data.kind === 'security' ? p.data.row.symbol : '',
          names: [],
        }),
        valueSetter: (p) => {
          const value: unknown = p.newValue
          if (value instanceof Typed) {
            contextOf(p).edit((s) => setSymbol(s, p.data.id, value.text))
          }
          return false
        },
        suppressKeyboardEvent: (p) => onKey(p, null),
      },
      ...columns.map((c, i) => {
        const hint =
          c.kind === 'field'
            ? FIELDS[c.field].description
            : c.kind === 'chart'
              ? `${CHARTS[c.chart].label}, ${c.period}. Sorts by: ${CHARTS[c.chart].number}`
              : c.header
        return columnDef(c, columns, extras(c.id, i + 1, hint))
      }),
      {
        colId: 'remove',
        headerName: '',
        cellRenderer: RemoveCell,
        valueGetter: () => '',
        resizable: false,
        suppressMovable: true,
        suppressNavigable: true,
        width: 34,
        pinned: 'right',
      },
    ]
  }, [columns, sort, onSort, onEditColumn])

  // The current cell, by ids: the grid itself only knows a row's position, and rows move.
  const grid = useRef<AgGridReact<Item>>(null)
  const [at, setAt] = useState<{ row: string; column: string } | null>(null)
  const followFocus = useCallback((e: { api: GridApi<Item> }) => {
    const focused = e.api.getFocusedCell()
    const row = focused && e.api.getDisplayedRowAtIndex(focused.rowIndex)?.data?.id
    const column = focused?.column.getColId()
    if (!row || !column) return
    setAt((was) => (was?.row === row && was.column === column ? was : { row, column }))
  }, [])
  // The grid keeps the focus at its position when rows move, which is then another security:
  // what is typed next would go there. Take it along with its row, in the same step.
  useLayoutEffect(() => {
    const before = order.current
    order.current = items.map((i) => i.id)
    const api = grid.current?.api
    const focused = api?.getFocusedCell()
    const row = focused && before[focused.rowIndex]
    const index = row ? order.current.indexOf(row) : -1
    if (!api || !focused || index < 0 || index === focused.rowIndex) return
    if (document.activeElement?.closest('.ag-cell')) api.setFocusedCell(index, focused.column)
    // The user is typing elsewhere: don't take the focus, but don't mark a wrong cell either.
    else api.clearFocusedCell()
  }, [items])
  // Changing tabs with the keyboard must not lose what is being typed in a cell.
  useLayoutEffect(() => () => grid.current?.api?.stopEditing(), [])
  const current = useMemo<CurrentCell | null>(() => {
    const item = items.find((i) => i.id === at?.row)
    if (!at || item?.kind !== 'security') return null
    const column = columns.find((c) => c.id === at.column) ?? null
    if (!column && at.column !== SYMBOL) return null
    return { row: item.row, column, cell: item.cells[at.column] }
  }, [items, columns, at])

  const onBarDone = () => {
    const api = grid.current?.api
    const index = at && api?.getRowNode(at.row)?.rowIndex
    if (at && typeof index === 'number') api?.setFocusedCell(index, at.column)
  }

  const onCellDoubleClicked = (e: CellDoubleClickedEvent<Item>) => {
    const column = columns.find((c) => c.id === e.column.getColId())
    if (column && isLive(column) && e.data?.kind === 'security') openGraph(e.data.row.symbol)
  }

  const onRowDragEnd = (e: RowDragEndEvent<Item>) => {
    const moved = e.node.data?.id
    if (!moved) return
    const order: string[] = []
    e.api.forEachNodeAfterFilterAndSort((node) => {
      if (node.data) order.push(node.data.id)
    })
    edit((s) => moveRow(s, moved, order))
  }

  const onColumnMoved = (e: ColumnMovedEvent<Item>) => {
    if (!e.finished || e.source !== 'uiColumnMoved') return
    const order = e.api
      .getAllGridColumns()
      .map((c) => c.getColId())
      .filter((id) => columns.some((c) => c.id === id))
    if (order.some((id, i) => columns[i]?.id !== id)) edit((s) => orderColumns(s, order))
  }

  const onColumnResized = (e: ColumnResizedEvent<Item>) => {
    if (!e.finished || !e.source.startsWith('ui')) return
    const widths = new Map(e.columns?.map((c) => [c.getColId(), c.getActualWidth()]))
    if (!columns.some((c) => widths.has(c.id) && widths.get(c.id) !== c.width)) return
    edit((s) => ({
      ...s,
      columns: s.columns.map((c) => ({ ...c, width: widths.get(c.id) ?? c.width })),
    }))
  }

  return (
    <>
      <FormulaBar
        current={current}
        columns={columns}
        onCommit={(rowId, columnId, text) =>
          edit((s) =>
            columnId === SYMBOL ? setSymbol(s, rowId, text) : setCell(s, rowId, columnId, text),
          )
        }
        onDone={onBarDone}
        onEditing={onBarEditing}
      />
      <div className="min-h-0 flex-1">
        <AgGridReact<Item>
          ref={grid}
          onCellFocused={followFocus}
          onModelUpdated={followFocus}
          theme={theme}
          context={context}
          rowData={items}
          columnDefs={columnDefs}
          // Sorting is the sheet's own (within groups); values are text the sheet formatted.
          defaultColDef={{ sortable: false, resizable: true, cellDataType: false }}
          getRowId={(p) => p.data.id}
          isFullWidthRow={(p) => p.rowNode.data?.kind === 'group'}
          fullWidthCellRenderer={GroupHeading}
          rowDragManaged
          suppressMoveWhenRowDragging
          onRowDragEnd={onRowDragEnd}
          onColumnMoved={onColumnMoved}
          onColumnResized={onColumnResized}
          onCellDoubleClicked={onCellDoubleClicked}
          enterNavigatesVerticallyAfterEdit
          stopEditingWhenCellsLoseFocus
          suppressDragLeaveHidesColumns
          animateRows={false}
        />
      </div>
    </>
  )
}
