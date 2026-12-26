/**
 * W's worksheet: columns (live fields, the user's own, formulas) and rows (securities under
 * group headings), as plain data saved through the backend. Every edit returns a new sheet.
 * Pure, tested; the grid that shows it is WScreen. What the columns can hold is in fields.ts.
 */
import type { components } from '@/api/schema'
import { decimalsFor, formatNumber, formatSigned, formatVolume } from '@/lib/format'
import { FIELD_KEYS, FIELDS, type Field, type FieldKey } from './fields'
import {
  type ColumnName,
  evaluate,
  FormulaError,
  parseNumber,
  toStored,
  toTyped,
  type Value,
} from './formula'

import {
  CHART_TYPES,
  type ChartSpec,
  chartHeader,
  chartValue,
  DISPLAYS,
  type Display,
  type Histories,
  periodsFor,
  type Scale,
  scaleOf,
} from './graphics'

type Quote = components['schemas']['Quote']

/** 2 added chart columns and `display`; a version 1 sheet is read as it is. */
export const SHEET_VERSION = 2
/** The API's limits. */
export const MAX_SYMBOLS = 500
const MAX_SYMBOL_LENGTH = 40

/** The first column; always there, so it isn't in `columns`. Formulas can use it (`A`). */
export const SYMBOL = 'symbol'

export const FORMATS = [
  { value: 'auto', label: 'Auto' },
  { value: '0', label: '1,234' },
  { value: '2', label: '1,234.50' },
  { value: '4', label: '1,234.5000' },
  { value: 'percent', label: '12.50%' },
] as const
export type Format = (typeof FORMATS)[number]['value']

interface BaseColumn {
  id: string
  header: string
  width: number
}
export type Column =
  /** `display` draws something with the numbers; without it they are plain. */
  | (BaseColumn & { kind: 'field'; field: FieldKey; display?: Display })
  | (BaseColumn & { kind: 'input'; format: Format; display?: Display })
  /** `formula` is in stored form and applies to every row that doesn't have its own. */
  | (BaseColumn & { kind: 'formula'; format: Format; formula: string; display?: Display })
  /** A small chart of each security's prices. */
  | (BaseColumn & { kind: 'chart' } & ChartSpec)

/** Filled from market data, so its cells can't be typed in. */
export const isLive = (column: Column): column is Extract<Column, { kind: 'field' | 'chart' }> =>
  column.kind === 'field' || column.kind === 'chart'

/** Can its cells hold numbers to draw bars, colours or arrows with? */
export const hasNumbers = (column: Column): boolean =>
  column.kind === 'field'
    ? !['text', 'time'].includes(FIELDS[column.field].look)
    : column.kind !== 'chart'

export const displayOf = (column: Column): Display =>
  (column.kind !== 'chart' && hasNumbers(column) && column.display) || 'plain'

export interface SecurityRow {
  id: string
  kind: 'security'
  symbol: string
  /** What the user typed, by column id; formulas in stored form. */
  cells: Record<string, string>
}
/** A heading. The rows below it, up to the next heading, are its members. */
export interface GroupRow {
  id: string
  kind: 'group'
  label: string
  collapsed: boolean
}
export type Row = SecurityRow | GroupRow

export interface Sheet {
  columns: Column[]
  rows: Row[]
}

// Random, never reused: a new column must not revive a formula's reference to a deleted one.
export const newId = () => Math.random().toString(36).slice(2, 10)

// -- creating and reading ---------------------------------------------------------------

export function fieldColumn(field: FieldKey): Column {
  const { header, width } = FIELDS[field]
  return { id: newId(), kind: 'field', field, header, width }
}

export function chartColumn(spec: ChartSpec): Column {
  const width = spec.label ? 180 : 130
  return { ...spec, id: newId(), kind: 'chart', header: chartHeader(spec), width }
}

/** The usual live columns, plus one to write in. */
function defaultColumns(): Column[] {
  const live = (['name', 'last', 'change', 'change_pct', 'volume'] as const).map(fieldColumn)
  const notes: Column = { id: newId(), kind: 'input', header: 'Notes', format: 'auto', width: 160 }
  return [...live, notes, ...(['date', 'as_of', 'source'] as const).map(fieldColumn)]
}

export function newSheet(symbols: readonly string[] = []): Sheet {
  return addSymbols({ columns: defaultColumns(), rows: [] }, symbols.join(' '))
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown): v is string => typeof v === 'string'

function readColumn(raw: unknown): Column | null {
  if (!isObject(raw) || !isText(raw.id) || !raw.id || raw.id === SYMBOL) return null
  const width = typeof raw.width === 'number' && raw.width >= 30 ? raw.width : 100
  const base = { id: raw.id, header: isText(raw.header) ? raw.header : '', width }
  const format = FORMATS.find((f) => f.value === raw.format)?.value ?? 'auto'
  const display = DISPLAYS.find((d) => d.value === raw.display)?.value ?? 'plain'
  const drawn = display === 'plain' ? {} : { display }
  if (raw.kind === 'field') {
    const field = FIELD_KEYS.find((k) => k === raw.field)
    return field ? { ...base, ...drawn, kind: 'field', field } : null
  }
  if (raw.kind === 'input') return { ...base, ...drawn, kind: 'input', format }
  if (raw.kind === 'formula' && isText(raw.formula)) {
    return { ...base, ...drawn, kind: 'formula', format, formula: raw.formula }
  }
  if (raw.kind === 'chart') {
    const chart = CHART_TYPES.find((c) => c === raw.chart)
    const period = chart && periodsFor(chart).find((p) => p === raw.period)
    if (!chart || !period) return null
    const color = raw.color === 'plain' ? 'plain' : 'trend'
    return { ...base, kind: 'chart', chart, period, color, label: raw.label === true }
  }
  return null
}

function readRow(raw: unknown): Row | null {
  if (!isObject(raw) || !isText(raw.id) || !raw.id) return null
  if (raw.kind === 'group') {
    const label = isText(raw.label) ? raw.label : ''
    return { id: raw.id, kind: 'group', label, collapsed: raw.collapsed === true }
  }
  if (raw.kind !== 'security' || !isText(raw.symbol) || !raw.symbol) return null
  const entries = isObject(raw.cells) ? Object.entries(raw.cells) : []
  const cells = Object.fromEntries(entries.filter((e): e is [string, string] => isText(e[1])))
  return { id: raw.id, kind: 'security', symbol: raw.symbol, cells }
}

function readList<T>(raw: unknown, read: (item: unknown) => T | null): T[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) => {
    const value = read(item)
    return value === null ? [] : [value]
  })
}

/**
 * A saved sheet. Version 0 is a plain symbol list from before W. Damaged columns or
 * rows are dropped. Null for a version we don't know, which must not be overwritten.
 */
export function readSheet(version: number, data: unknown): Sheet | null {
  if (!isObject(data)) return null
  if (version === 0) {
    return newSheet(Array.isArray(data.symbols) ? data.symbols.filter(isText) : [])
  }
  if (version !== 1 && version !== SHEET_VERSION) return null
  return { columns: readList(data.columns, readColumn), rows: readList(data.rows, readRow) }
}

export function symbolsOf(sheet: Sheet): string[] {
  return sheet.rows.flatMap((r) => (r.kind === 'security' ? [r.symbol] : []))
}

/** Columns as formulas name them: Symbol is A, the first of `columns` is B. */
export function columnNames(columns: readonly Column[]): ColumnName[] {
  return [{ id: SYMBOL, header: 'Symbol' }, ...columns]
}

/** `base`, or `base 2`, `base 3`... if it is taken. */
export function freeName(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base
  for (let n = 2; ; n++) if (!taken.includes(`${base} ${n}`)) return `${base} ${n}`
}

// -- rows -------------------------------------------------------------------------------

/** Add typed symbols (space- or comma-separated) at the end, skipping ones already there. */
export function addSymbols(sheet: Sheet, input: string): Sheet {
  const have = new Set(symbolsOf(sheet))
  const added: Row[] = []
  for (const symbol of input.toUpperCase().split(/[\s,]+/)) {
    if (!symbol || symbol.length > MAX_SYMBOL_LENGTH || have.has(symbol)) continue
    if (have.size >= MAX_SYMBOLS) break
    have.add(symbol)
    added.push({ id: newId(), kind: 'security', symbol, cells: {} })
  }
  return added.length > 0 ? { ...sheet, rows: [...sheet.rows, ...added] } : sheet
}

/** Make the sheet list exactly `symbols` (edited in the panel header): add and remove rows. */
export function matchSymbols(sheet: Sheet, symbols: readonly string[]): Sheet {
  const rows = sheet.rows.filter((r) => r.kind === 'group' || symbols.includes(r.symbol))
  const kept = rows.length === sheet.rows.length ? sheet : { ...sheet, rows }
  return addSymbols(kept, symbols.join(' '))
}

/** Change a row's security, keeping its cells. Ignored if blank or already in the sheet. */
export function setSymbol(sheet: Sheet, rowId: string, typed: string): Sheet {
  const symbol = typed.trim().toUpperCase()
  if (!symbol || /[\s,]/.test(symbol) || symbol.length > MAX_SYMBOL_LENGTH) return sheet
  if (symbolsOf(sheet).includes(symbol)) return sheet
  return {
    ...sheet,
    rows: sheet.rows.map((r) => (r.id === rowId && r.kind === 'security' ? { ...r, symbol } : r)),
  }
}

/** Remove a security, or a heading (its members stay). */
export function removeRow(sheet: Sheet, rowId: string): Sheet {
  return { ...sheet, rows: sheet.rows.filter((r) => r.id !== rowId) }
}

export function addGroup(sheet: Sheet, label: string): Sheet {
  const group: GroupRow = { id: newId(), kind: 'group', label, collapsed: false }
  return { ...sheet, rows: [...sheet.rows, group] }
}

export function updateGroup(
  sheet: Sheet,
  rowId: string,
  patch: Partial<Pick<GroupRow, 'label' | 'collapsed'>>,
): Sheet {
  return {
    ...sheet,
    rows: sheet.rows.map((r) => (r.id === rowId && r.kind === 'group' ? { ...r, ...patch } : r)),
  }
}

interface Block {
  /** Null for the rows above the first heading. */
  group: GroupRow | null
  members: SecurityRow[]
}

/** The rows as blocks: those above the first heading, then each heading with its members. */
function blocksOf(rows: readonly Row[]): Block[] {
  const out: Block[] = [{ group: null, members: [] }]
  for (const row of rows) {
    if (row.kind === 'group') out.push({ group: row, members: [] })
    else out.at(-1)?.members.push(row)
  }
  return out
}

const rowsOf = (blocks: readonly Block[]): Row[] =>
  blocks.flatMap((b) => [...(b.group ? [b.group] : []), ...b.members])

/** How many securities are under each heading, by row id. */
export function groupSizes(sheet: Sheet): Map<string, number> {
  const sizes = new Map<string, number>()
  for (const { group, members } of blocksOf(sheet.rows))
    if (group) sizes.set(group.id, members.length)
  return sizes
}

/**
 * Rows after dragging `movedId`, given the visible rows in their new order. A security joins
 * the heading it lands under; a heading takes its members along, and never splits a group.
 */
export function moveRow(sheet: Sheet, movedId: string, visible: readonly string[]): Sheet {
  const blocks = blocksOf(sheet.rows)
  const byId = new Map(sheet.rows.map((r) => [r.id, r]))
  const moved = blocks.find((b) => b.group?.id === movedId)

  if (moved) {
    // It goes before the next heading below where it was dropped; none means the end.
    const next = visible
      .slice(visible.indexOf(movedId) + 1)
      .find((id) => byId.get(id)?.kind === 'group')
    const rest = blocks.filter((b) => b !== moved)
    const at = next ? rest.findIndex((b) => b.group?.id === next) : rest.length
    return { ...sheet, rows: rowsOf([...rest.slice(0, at), moved, ...rest.slice(at)]) }
  }

  const shown = new Set(visible)
  const hidden = new Map<string, SecurityRow[]>()
  for (const { group, members } of blocks) {
    if (group)
      hidden.set(
        group.id,
        members.filter((m) => !shown.has(m.id)),
      )
  }
  const rows = visible.flatMap((id) => {
    const row = byId.get(id)
    return row ? [row, ...(hidden.get(id) ?? [])] : []
  })
  // Never lose a row to a stale list.
  return rows.length === sheet.rows.length ? { ...sheet, rows } : sheet
}

// -- columns ----------------------------------------------------------------------------

/** Insert after the column `afterId` (which may be Symbol), or at the end. */
export function addColumn(sheet: Sheet, column: Column, afterId?: string): Sheet {
  const found = sheet.columns.findIndex((c) => c.id === afterId)
  const at = afterId === SYMBOL ? 0 : found < 0 ? sheet.columns.length : found + 1
  return { ...sheet, columns: [...sheet.columns.slice(0, at), column, ...sheet.columns.slice(at)] }
}

export function replaceColumn(sheet: Sheet, column: Column): Sheet {
  return { ...sheet, columns: sheet.columns.map((c) => (c.id === column.id ? column : c)) }
}

/** Delete a column and what was typed in it. Formulas that used it show #REF!. */
export function removeColumn(sheet: Sheet, id: string): Sheet {
  return {
    columns: sheet.columns.filter((c) => c.id !== id),
    rows: sheet.rows.map((r) => {
      if (r.kind === 'group' || !(id in r.cells)) return r
      const { [id]: _, ...cells } = r.cells
      return { ...r, cells }
    }),
  }
}

/** Would deleting this column lose anything the user typed? */
export function columnHasContent(sheet: Sheet, id: string): boolean {
  return sheet.rows.some((r) => r.kind === 'security' && Boolean(r.cells[id]))
}

export function orderColumns(sheet: Sheet, ids: readonly string[]): Sheet {
  const columns = ids.flatMap((id) => sheet.columns.find((c) => c.id === id) ?? [])
  return columns.length === sheet.columns.length ? { ...sheet, columns } : sheet
}

// -- cells ------------------------------------------------------------------------------

/** What the cell holds, as the user types it: text, a number, or a formula with letters. */
export function typedCell(columns: readonly Column[], row: SecurityRow, column: Column): string {
  if (isLive(column)) return ''
  const stored = row.cells[column.id] ?? (column.kind === 'formula' ? column.formula : '')
  return stored.startsWith('=') ? toTyped(stored, columnNames(columns)) : stored
}

/** Type into a cell. Clearing a formula column's cell goes back to the column's formula. */
export function setCell(sheet: Sheet, rowId: string, columnId: string, typed: string): Sheet {
  const column = sheet.columns.find((c) => c.id === columnId)
  if (!column || isLive(column)) return sheet
  const text = typed.trim()
  const stored = text.startsWith('=') ? toStored(text, columnNames(sheet.columns)) : text
  const clear = !stored || (column.kind === 'formula' && stored === column.formula)
  // Unchanged: the same sheet, so there is nothing to undo.
  const row = sheet.rows.find((r) => r.id === rowId)
  if (row?.kind !== 'security' || (row.cells[columnId] ?? '') === (clear ? '' : stored))
    return sheet
  return {
    ...sheet,
    rows: sheet.rows.map((r) => {
      if (r.id !== rowId || r.kind === 'group') return r
      const { [columnId]: _, ...others } = r.cells
      return { ...r, cells: clear ? others : { ...others, [columnId]: stored } }
    }),
  }
}

/** A worked-out cell: its value, or an Excel-style error code. */
export interface Cell {
  value: Value
  error?: string
}
export type Cells = ReadonlyMap<string, Record<string, Cell>>

/** Every cell of the sheet, by row id then column id. */
export function computeSheet(
  sheet: Sheet,
  quotes: ReadonlyMap<string, Quote>,
  histories: Histories = {},
): Cells {
  const securities = sheet.rows.filter((r) => r.kind === 'security')
  const columns = new Map(sheet.columns.map((c) => [c.id, c]))
  const out = new Map<string, Record<string, Cell>>(securities.map((r) => [r.id, {}]))

  const read = (row: SecurityRow, columnId: string): Value => {
    const { value, error } = cell(row, columnId)
    if (error) throw new FormulaError(error)
    return value
  }

  const workOut = (row: SecurityRow, column: Column): Cell => {
    if (column.kind === 'field') {
      const quote = quotes.get(row.symbol)
      const field: Field = FIELDS[column.field]
      return { value: quote ? field.get(quote) : null }
    }
    if (column.kind === 'chart') {
      const history = column.period === '1D' ? undefined : histories[column.period]?.[row.symbol]
      return { value: chartValue(column, history, quotes.get(row.symbol)) }
    }
    const stored = row.cells[column.id] ?? (column.kind === 'formula' ? column.formula : '')
    if (!stored.startsWith('=')) return { value: stored ? (parseNumber(stored) ?? stored) : null }
    try {
      return {
        value: evaluate(stored, {
          cell: (id) => read(row, id),
          column: (id) => securities.map((r) => read(r, id)),
        }),
      }
    } catch (e) {
      return { value: null, error: e instanceof FormulaError ? e.code : '#ERROR!' }
    }
  }

  const cell = (row: SecurityRow, columnId: string): Cell => {
    if (columnId === SYMBOL) return { value: row.symbol }
    const column = columns.get(columnId)
    const done = out.get(row.id)
    if (!column || !done) return { value: null, error: '#REF!' }
    const known = done[columnId]
    if (known) return known
    // If this is read again while being worked out, the cell depends on itself.
    done[columnId] = { value: null, error: '#CYCLE!' }
    const result = workOut(row, column)
    done[columnId] = result
    return result
  }

  for (const row of securities) for (const column of sheet.columns) cell(row, column.id)
  return out
}

/** What each column's bars or colours are measured against, by column id. */
export function columnScales(sheet: Sheet, cells: Cells): Record<string, Scale> {
  const out: Record<string, Scale> = {}
  for (const column of sheet.columns) {
    if (displayOf(column) === 'plain') continue
    const signed = column.kind === 'field' && FIELDS[column.field].look.startsWith('signed')
    const values = [...cells.values()].map((row) => row[column.id]?.value ?? null)
    const scale = scaleOf(values, signed)
    if (scale) out[column.id] = scale
  }
  return out
}

function formatTime(iso: string): string {
  const d = new Date(iso)
  return new Date().toDateString() === d.toDateString()
    ? d.toLocaleTimeString('en-CA', { hour: '2-digit', minute: '2-digit', hour12: false })
    : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })
}

function formatOwn(value: Value, format: Format): string {
  if (value === null) return ''
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'string') return value
  if (format === 'percent') return `${formatNumber(value * 100, 2)}%`
  if (format !== 'auto') return formatNumber(value, Number(format))
  return value.toLocaleString('en-CA', { maximumFractionDigits: Math.abs(value) < 1 ? 4 : 2 })
}

/** The cell as shown. */
export function displayCell(
  column: Column,
  cell: Cell | undefined,
  row: SecurityRow,
  quote: Quote | undefined,
): string {
  if (!cell) return ''
  if (cell.error) return cell.error
  const { value } = cell
  if (column.kind === 'chart') {
    if (typeof value !== 'number') return ''
    if (column.chart === 'range') return `${formatNumber(value * 100, 0)}%`
    if (column.chart === 'volume') return `${formatNumber(value, 1)}×`
    return formatSigned(value * 100, 1, '%')
  }
  if (column.kind !== 'field') {
    // A number typed by hand reads as typed, unless the column has a format.
    const typed = row.cells[column.id]
    if (typed && !typed.startsWith('=') && column.format === 'auto') return typed
    return formatOwn(value, column.format)
  }
  const { look } = FIELDS[column.field]
  if (value === null || value === '') return look === 'text' ? '' : '—'
  if (typeof value !== 'number') return look === 'time' ? formatTime(String(value)) : String(value)
  if (look === 'volume') return formatVolume(value)
  if (look === 'signed-percent') return formatSigned(value * 100, 2, '%')
  const last = quote?.last ?? null
  const change = quote?.change ?? null
  const decimals = decimalsFor([last, last !== null && change !== null ? last - change : null])
  return look === 'signed' ? formatSigned(value, decimals) : formatNumber(value, decimals)
}

// -- what the grid shows ----------------------------------------------------------------

export interface Sort {
  column: string
  descending: boolean
}

/** Numbers before text before blanks and errors, whichever the direction. */
function compareCells(a: Cell | undefined, b: Cell | undefined, descending: boolean): number {
  const rank = (c: Cell | undefined) =>
    !c || c.error || c.value === null || c.value === '' ? 2 : typeof c.value === 'string' ? 1 : 0
  const [ra, rb] = [rank(a), rank(b)]
  if (ra !== rb) return ra - rb
  if (ra === 2) return 0
  const order =
    ra === 1
      ? String(a?.value).localeCompare(String(b?.value))
      : Number(a?.value) - Number(b?.value)
  return descending ? -order : order
}

/** The rows to show: members of collapsed groups left out, each group sorted on its own. */
export function visibleRows(sheet: Sheet, cells: Cells, sort: Sort | null): Row[] {
  const at = (row: SecurityRow): Cell | undefined =>
    sort?.column === SYMBOL ? { value: row.symbol } : cells.get(row.id)?.[sort?.column ?? '']
  return blocksOf(sheet.rows).flatMap(({ group, members }) => {
    const sorted = sort
      ? [...members].sort((a, b) => compareCells(at(a), at(b), sort.descending))
      : members
    return [...(group ? [group] : []), ...(group?.collapsed ? [] : sorted)]
  })
}
