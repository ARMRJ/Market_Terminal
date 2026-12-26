import { useEffect, useRef, useState } from 'react'
import { FormulaInput } from './FormulaInput'
import { FIELDS } from './fields'
import { columnLetter } from './formula'
import { ERROR_HELP } from './formulaAssist'
import { CHARTS } from './graphics'
import {
  type Cell,
  type Column,
  columnNames,
  isLive,
  type SecurityRow,
  SYMBOL,
  typedCell,
} from './sheet'

/** The cell the user is in. */
export interface CurrentCell {
  row: SecurityRow
  /** Null for the Symbol column. */
  column: Column | null
  cell: Cell | undefined
}

/** What kind of cell this is, or what is wrong with it. */
function describe({ row, column, cell }: CurrentCell): string {
  if (cell?.error) return `${cell.error} ${ERROR_HELP[cell.error] ?? ''}`
  if (!column) return ''
  if (column.kind === 'field') return `Live: ${FIELDS[column.field].description}`
  if (column.kind === 'chart') return `Live, ${column.period}: ${CHARTS[column.chart].number}`
  if (column.kind === 'formula') {
    return row.cells[column.id] ? "Typed over the column's formula" : "The column's formula"
  }
  return ''
}

/**
 * Like Excel's: which cell this is, and what is in it. Editing here is the same as editing
 * the cell. An edit belongs to the cell it was started in, even if the rows move meanwhile.
 */
export function FormulaBar({
  current,
  columns,
  onCommit,
  onDone,
  onEditing,
}: {
  current: CurrentCell | null
  columns: readonly Column[]
  onCommit(rowId: string, columnId: string, text: string): void
  /** Editing ended with Enter or Esc: the grid takes the focus back. */
  onDone(): void
  /** The bar got or lost the focus. */
  onEditing(editing: boolean): void
}) {
  const [draft, setDraft] = useState<{ target: CurrentCell; before: string; text: string } | null>(
    null,
  )
  // Enter commits and then blurs, Esc drops and then blurs; the blur must see that.
  const draftNow = useRef(draft)
  const change = (next: typeof draft) => {
    draftNow.current = next
    setDraft(next)
  }

  const sameCell =
    draft?.target.row.id === current?.row.id && draft?.target.column?.id === current?.column?.id
  const shown = draft && !sameCell ? draft.target : current
  const typed = !shown
    ? ''
    : shown.column
      ? typedCell(columns, shown.row, shown.column)
      : shown.row.symbol
  const live = Boolean(shown?.column && isLive(shown.column))
  const index = shown?.column ? columns.findIndex((c) => c.id === shown.column?.id) + 1 : 0
  const names = columnNames(columns)

  const commit = () => {
    const done = draftNow.current
    change(null)
    if (done && done.text !== done.before) {
      onCommit(done.target.row.id, done.target.column?.id ?? SYMBOL, done.text)
    }
  }

  // Changing tabs with the keyboard takes the bar away without a blur.
  const commitNow = useRef(commit)
  commitNow.current = commit
  useEffect(() => () => commitNow.current(), [])

  return (
    <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border px-3 text-2xs">
      <output
        aria-label="Current cell"
        className="flex w-52 shrink-0 items-center gap-1.5 truncate text-fg-muted"
      >
        {shown ? (
          <>
            <span className="num rounded-sm bg-accent-muted px-1 font-semibold text-fg">
              {columnLetter(index)}
            </span>
            <span className="num text-fg">{shown.row.symbol}</span>
            <span className="truncate">{shown.column?.header ?? 'Symbol'}</span>
          </>
        ) : (
          'Click a cell'
        )}
      </output>
      <span className="shrink-0 text-fg-subtle italic">fx</span>
      <FormulaInput
        aria-label="Formula bar"
        value={draft?.text ?? typed}
        columns={names}
        exclude={shown?.column?.id}
        readOnly={!shown || live}
        placeholder={shown && !live ? 'Empty. Type a value, or = for a formula' : ''}
        onChange={(text) => {
          if (shown) change({ target: shown, before: draft?.before ?? typed, text })
        }}
        // From here on this cell is the one being edited, wherever the rows go.
        onFocus={() => {
          onEditing(true)
          if (shown && !live) change({ target: shown, before: typed, text: typed })
        }}
        onBlur={() => {
          commit()
          onEditing(false)
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return
          if (e.key === 'Enter') commit()
          else change(null)
          onDone()
        }}
        className="num h-5 min-w-0 flex-1 rounded-sm bg-transparent px-1.5 text-fg outline-none placeholder:font-sans placeholder:text-fg-subtle focus:bg-surface-3 read-only:focus:bg-transparent"
      />
      {shown && (
        <span
          className={
            shown.cell?.error
              ? 'max-w-[45%] truncate text-down'
              : 'max-w-[45%] truncate text-fg-subtle'
          }
          title={describe(shown)}
        >
          {describe(shown)}
        </span>
      )}
    </div>
  )
}
