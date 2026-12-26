import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Segmented } from '@/components/ui/segmented'
import { FormulaInput } from './FormulaInput'
import { FIELD_KEYS, FIELDS, type FieldKey } from './fields'
import { toStored, toTyped } from './formula'
import {
  CHART_TYPES,
  CHARTS,
  type ChartColor,
  type ChartSpec,
  type ChartType,
  chartHeader,
  DISPLAYS,
  type Display,
  type Period,
  periodsFor,
} from './graphics'
import {
  type Column,
  chartColumn,
  columnNames,
  displayOf,
  FORMATS,
  type Format,
  fieldColumn,
  hasNumbers,
  newId,
} from './sheet'

const KINDS = [
  { value: 'field', label: 'Live data' },
  { value: 'chart', label: 'Chart' },
  { value: 'input', label: 'My own' },
  { value: 'formula', label: 'Formula' },
] as const
type Kind = Column['kind']

const HELP: Record<Kind, string> = {
  field: 'Updates with prices.',
  chart: 'Daily prices, ending with the live one.',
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
    column?.kind === 'input' || column?.kind === 'formula' ? column.format : 'auto',
  )
  const [display, setDisplay] = useState<Display>(column ? displayOf(column) : 'plain')
  const [chart, setChart] = useState<ChartSpec>(
    column?.kind === 'chart'
      ? { chart: column.chart, period: column.period, color: column.color, label: column.label }
      : { chart: 'line', period: '3M', color: 'trend', label: false },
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
    const drawn = display === 'plain' ? {} : { display }
    if (kind === 'chart') {
      const fresh = chartColumn(chart)
      const before = column?.kind === 'chart' ? column : null
      // As with fields: a changed chart brings its own name, unless the user wrote one.
      const own = name !== '' && name !== (before ? chartHeader(before) : '')
      onSave({
        ...fresh,
        id: column?.id ?? fresh.id,
        // Room for the number when it is switched on, unless the user set a width.
        width: !before || before.width === chartColumn(before).width ? fresh.width : before.width,
        header: own ? name : fresh.header,
      })
      return
    }
    if (kind === 'field') {
      const fresh = fieldColumn(field)
      // A changed field brings its own name, unless the user wrote one.
      const renamed = name !== '' && name !== column?.header
      const sameField = column?.kind === 'field' && column.field === field
      onSave({
        ...fresh,
        ...(hasNumbers(fresh) && drawn),
        id: column?.id ?? fresh.id,
        width: column?.width ?? fresh.width,
        header: name && (renamed || sameField) ? name : fresh.header,
      })
      return
    }
    const base = { id: column?.id ?? newId(), width: column?.width ?? 110, format, ...drawn }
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
      {kind === 'chart' && (
        <>
          <Labelled label="Chart">
            <select
              value={chart.chart}
              onChange={(e) => {
                const next = e.target.value as ChartType
                const period = periodsFor(next).find((p) => p === chart.period) ?? '3M'
                setChart({ ...chart, chart: next, period })
              }}
              className="field h-6 min-w-0 flex-1 px-1"
            >
              {CHART_TYPES.map((type) => (
                <option key={type} value={type}>
                  {CHARTS[type].label}
                </option>
              ))}
            </select>
          </Labelled>
          <Labelled label="Period">
            <select
              value={chart.period}
              onChange={(e) => setChart({ ...chart, period: e.target.value as Period })}
              className="field num h-6 min-w-0 flex-1 px-1"
            >
              {periodsFor(chart.chart).map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </Labelled>
          {(chart.chart === 'line' || chart.chart === 'area') && (
            <Labelled label="Colour">
              <select
                value={chart.color}
                onChange={(e) => setChart({ ...chart, color: e.target.value as ChartColor })}
                className="field h-6 min-w-0 flex-1 px-1"
              >
                <option value="trend">Green up, red down</option>
                <option value="plain">Blue</option>
              </select>
            </Labelled>
          )}
          <Labelled label="Number">
            <input
              type="checkbox"
              checked={chart.label}
              onChange={(e) => setChart({ ...chart, label: e.target.checked })}
              className="accent-accent"
            />
            <span className="text-fg-subtle">{CHARTS[chart.chart].number}</span>
          </Labelled>
        </>
      )}
      {kind === 'formula' && (
        <Labelled label="Formula">
          <FormulaInput
            value={formula}
            onChange={setFormula}
            columns={columnNames(columns)}
            exclude={column?.id}
            always
            beside
            placeholder="=(D-C)/C"
            className="field num h-6 min-w-0 flex-1 px-1.5"
          />
        </Labelled>
      )}
      <Labelled label="Name">
        <input
          value={header}
          onChange={(e) => setHeader(e.target.value)}
          maxLength={40}
          placeholder={
            kind === 'field' ? FIELDS[field].header : kind === 'chart' ? chartHeader(chart) : ''
          }
          className="field h-6 min-w-0 flex-1 px-1.5"
        />
      </Labelled>
      {(kind === 'input' || kind === 'formula') && (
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
      {kind !== 'chart' && (kind !== 'field' || hasNumbers(fieldColumn(field))) && (
        <Labelled label="Show as">
          <select
            value={display}
            onChange={(e) => setDisplay(e.target.value as Display)}
            className="field h-6 min-w-0 flex-1 px-1"
          >
            {DISPLAYS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </Labelled>
      )}
      <p className="text-2xs text-fg-subtle">{HELP[kind]}</p>
      {kind === 'formula' && (
        <p className="text-2xs text-fg-subtle">
          <span className="num">B</span> or <span className="num">[Last]</span> is this row's cell,{' '}
          <span className="num">SUM(B:B)</span> the whole column. Suggestions show as you type.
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
