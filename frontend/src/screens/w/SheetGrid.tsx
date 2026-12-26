import type {
  CellDoubleClickedEvent,
  ColDef,
  ColumnMovedEvent,
  ColumnResizedEvent,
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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { gridTheme } from '@/grid/theme'
import { FIELDS } from './fields'
import { columnLetter } from './formula'
import {
  type Cell,
  type Column,
  computeSheet,
  displayCell,
  type GroupRow,
  groupSizes,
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

/** Edits what was typed (a formula, not its result). A typed character replaces it. */
function CellEditor({
  typed,
  eventKey,
  onValueChange,
}: CustomCellEditorProps<Item, unknown> & { typed: string }) {
  const replaces = eventKey?.length === 1
  const [text, setText] = useState(replaces ? eventKey : eventKey === 'Backspace' ? '' : typed)
  const input = useRef<HTMLInputElement>(null)

  // Reported even if unchanged, so the grid never takes the shown value for a typed one.
  useEffect(() => onValueChange(new Typed(text)), [text, onValueChange])
  useEffect(() => {
    input.current?.focus()
    if (!replaces) input.current?.select()
  }, [replaces])

  return (
    <input
      ref={input}
      value={text}
      onChange={(e) => setText(e.target.value)}
      aria-label="Cell"
      spellCheck={false}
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
}: CustomHeaderProps<Item> & HeaderExtras) {
  return (
    <div className="group/header flex w-full min-w-0 items-center gap-1">
      <button
        type="button"
        onClick={onSort}
        title={hint}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        <span className="num shrink-0 opacity-60">{letter}</span>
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

// -- grid -------------------------------------------------------------------------------

/** Keys the sheet handles itself; true keeps the grid from handling them too. */
function onKey(p: SuppressKeyboardEventParams<Item>, column: Column | null): boolean {
  const { event: e, editing, data } = p
  if (editing || data?.kind !== 'security') return false
  const { edit, openGraph } = contextOf(p)
  const editable = column !== null && column.kind !== 'field'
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
    cellClassRules: {
      'text-right': (p) => {
        if (column.kind === 'field') return !quiet
        return typeof cellOf(p)?.value === 'number'
      },
      'font-sans': () => quiet,
      'text-fg-muted': () => quiet,
      'text-up': (p) => signOf(p) > 0,
      'text-down': (p) => signOf(p) < 0 || Boolean(cellOf(p)?.error),
    },
    suppressKeyboardEvent: (p) => onKey(p, column),
    ...(column.kind !== 'field' && {
      editable: (p) => p.data?.kind === 'security',
      cellEditor: CellEditor,
      cellEditorParams: (p: { data: Item }) => ({
        typed: p.data.kind === 'security' ? typedCell(columns, p.data.row, column) : '',
      }),
      // The sheet is the source of truth: it changes, then the grid gets new rows.
      valueSetter: (p) => {
        const value: unknown = p.newValue
        if (value instanceof Typed && p.data.id) {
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
  addErrors: Record<string, string>
  adding: readonly string[]
  sort: Sort | null
  onSort(sort: Sort | null): void
  edit(change: (sheet: Sheet) => Sheet): void
  openGraph(symbol: string): void
  onEditColumn(id: string): void
}) {
  const theme = useMemo(() => gridTheme(), [])
  const context = useMemo<GridContext>(() => ({ edit, openGraph }), [edit, openGraph])

  const items = useMemo<Item[]>(() => {
    const bySymbol = new Map(quotes.map((q) => [q.symbol, q]))
    const cells = computeSheet(sheet, bySymbol)
    const sizes = groupSizes(sheet)
    return visibleRows(sheet, cells, sort).map((row): Item => {
      if (row.kind === 'group') {
        return { id: row.id, kind: 'group', row, size: sizes.get(row.id) ?? 0 }
      }
      const quote = bySymbol.get(row.symbol)
      const own = cells.get(row.id) ?? {}
      const shown = Object.fromEntries(
        sheet.columns.map((c) => [c.id, displayCell(c, own[c.id], row, quote)]),
      )
      return {
        id: row.id,
        kind: 'security',
        row,
        cells: own,
        shown,
        problem: addErrors[row.symbol] ?? (quote?.id ? (quote.error ?? null) : null),
        adding: adding.includes(row.symbol),
      }
    })
  }, [sheet, quotes, addErrors, adding, sort])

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
        const hint = c.kind === 'field' ? FIELDS[c.field].description : c.header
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

  const onCellDoubleClicked = (e: CellDoubleClickedEvent<Item>) => {
    const column = columns.find((c) => c.id === e.column.getColId())
    if (column?.kind === 'field' && e.data?.kind === 'security') openGraph(e.data.row.symbol)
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
    <div className="min-h-0 flex-1">
      <AgGridReact<Item>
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
  )
}
