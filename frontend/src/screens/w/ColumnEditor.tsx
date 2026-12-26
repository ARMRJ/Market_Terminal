import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Segmented } from '@/components/ui/segmented'
import { FIELD_KEYS, FIELDS, type FieldKey } from './fields'
import { FUNCTIONS, toStored, toTyped } from './formula'
import { type Column, columnNames, FORMATS, type Format, fieldColumn, newId } from './sheet'

const KINDS = [
  { value: 'field', label: 'Live data' },
  { value: 'input', label: 'My own' },
  { value: 'formula', label: 'Formula' },
] as const
type Kind = Column['kind']

const HELP: Record<Kind, string> = {
  field: 'Updates with prices.',
  input: 'Type anything in each cell: a number, a note, or a formula starting with =.',
  formula: 'Worked out for every row. You can still type over a single cell.',
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed as children
    <label className="flex items-center gap-2 text-2xs text-fg-muted">
      <span className="w-14 shrink-0">{label}</span>
      {children}
    </label>
  )
}

/** Add a column, or change one. Closes on Esc or a click elsewhere. */
export function ColumnEditor({
  column,
  columns,
  hasContent,
  onSave,
  onDelete,
  onInsertAfter,
  onClose,
}: {
  /** The column to change; null to add one. */
  column: Column | null
  columns: readonly Column[]
  /** The column holds cells the user typed, so deleting says so. */
  hasContent: boolean
  onSave(column: Column): void
  onDelete(): void
  onInsertAfter(): void
  onClose(): void
}) {
  const [kind, setKind] = useState<Kind>(column?.kind ?? 'field')
  const [field, setField] = useState<FieldKey>(column?.kind === 'field' ? column.field : 'high_52w')
  const [header, setHeader] = useState(column?.header ?? '')
  const [format, setFormat] = useState<Format>(
    column && column.kind !== 'field' ? column.format : 'auto',
  )
  const [formula, setFormula] = useState(
    column?.kind === 'formula' ? toTyped(column.formula, columnNames(columns)) : '',
  )
  const box = useRef<HTMLFormElement>(null)

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) onClose()
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [onClose])

  const save = () => {
    const name = header.trim()
    if (kind === 'field') {
      const fresh = fieldColumn(field)
      // A changed field brings its own name, unless the user wrote one.
      const renamed = name !== '' && name !== column?.header
      const sameField = column?.kind === 'field' && column.field === field
      onSave({
        ...fresh,
        id: column?.id ?? fresh.id,
        width: column?.width ?? fresh.width,
        header: name && (renamed || sameField) ? name : fresh.header,
      })
      return
    }
    const base = { id: column?.id ?? newId(), width: column?.width ?? 110, format }
    if (kind === 'input') {
      onSave({ ...base, kind, header: name || 'Notes' })
      return
    }
    const typed = formula.trim()
    if (!typed) return
    const stored = toStored(typed.startsWith('=') ? typed : `=${typed}`, columnNames(columns))
    onSave({ ...base, kind, header: name || 'Formula', formula: stored })
  }

  return (
    <form
      ref={box}
      aria-label={column ? `Column ${column.header}` : 'New column'}
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
      className="absolute left-3 top-8 z-50 flex w-80 flex-col gap-2 rounded-sm border border-border-strong bg-surface p-2 shadow-xl shadow-black/40"
    >
      {!column && <Segmented<Kind> label="Kind" options={KINDS} value={kind} onChange={setKind} />}
      {kind === 'field' && (
        <Labelled label="Data">
          <select
            value={field}
            onChange={(e) => setField(e.target.value as FieldKey)}
            className="field h-6 min-w-0 flex-1 px-1"
          >
            {FIELD_KEYS.map((key) => (
              <option key={key} value={key}>
                {FIELDS[key].description}
              </option>
            ))}
          </select>
        </Labelled>
      )}
      {kind === 'formula' && (
        <Labelled label="Formula">
          <input
            value={formula}
            onChange={(e) => setFormula(e.target.value)}
            placeholder="=(D-C)/C"
            spellCheck={false}
            className="field num h-6 min-w-0 flex-1 px-1.5"
          />
        </Labelled>
      )}
      <Labelled label="Name">
        <input
          value={header}
          onChange={(e) => setHeader(e.target.value)}
          maxLength={40}
          placeholder={kind === 'field' ? FIELDS[field].header : ''}
          className="field h-6 min-w-0 flex-1 px-1.5"
        />
      </Labelled>
      {kind !== 'field' && (
        <Labelled label="Numbers">
          <select
            value={format}
            onChange={(e) => setFormat(e.target.value as Format)}
            className="field num h-6 min-w-0 flex-1 px-1"
          >
            {FORMATS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </Labelled>
      )}
      <p className="text-2xs text-fg-subtle">{HELP[kind]}</p>
      {kind === 'formula' && (
        <p className="text-2xs text-fg-subtle">
          <span className="num">B</span> or <span className="num">[Last]</span> is this row's cell,{' '}
          <span className="num">SUM(B:B)</span> the whole column.{' '}
          <span className="num">{FUNCTIONS.join(' ')}</span>
        </p>
      )}
      <div className="flex items-center gap-2 border-t border-border pt-2 text-2xs">
        {column && (
          <>
            <button
              type="button"
              onClick={onDelete}
              title={hasContent ? 'Also deletes what you typed in it (Ctrl+Z undoes)' : undefined}
              className="text-down hover:underline"
            >
              Delete{hasContent ? ' with its cells' : ''}
            </button>
            <button
              type="button"
              onClick={onInsertAfter}
              className="text-fg-muted hover:text-fg hover:underline"
            >
              Insert after
            </button>
          </>
        )}
        <button
          type="submit"
          disabled={kind === 'formula' && !formula.trim()}
          className="ml-auto rounded-sm border border-border-strong bg-surface-3 px-2 py-0.5 text-fg hover:border-accent disabled:opacity-40"
        >
          {column ? 'Save' : 'Add'}
        </button>
      </div>
    </form>
  )
}
