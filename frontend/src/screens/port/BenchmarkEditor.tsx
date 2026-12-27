import { Plus, X } from 'lucide-react'
import { useState } from 'react'
import { Segmented } from '@/components/ui/segmented'
import {
  type Benchmark,
  type Draft,
  type DraftRow,
  draftTotal,
  type Rebalance,
  readDraft,
  toDraft,
} from './performance'
import { useDeleteBenchmark, useSaveBenchmark } from './usePerformance'

const REBALANCES: { value: Rebalance; label: string }[] = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'yearly', label: 'Yearly' },
]

const button =
  'h-6 rounded-sm border border-border px-2 text-2xs text-fg-muted hover:text-fg disabled:opacity-40'

/**
 * Change `benchmark`, or make a new one when null. `onDone` gets the name to show next: null
 * to keep the current one, empty after deleting it.
 */
export function BenchmarkEditor({
  benchmark,
  list,
  onDone,
}: {
  benchmark: Benchmark | null
  /** All saved benchmarks. */
  list: Benchmark[]
  onDone(name: string | null): void
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(benchmark))
  const [confirming, setConfirming] = useState(false)
  const save = useSaveBenchmark()
  const remove = useDeleteBenchmark()
  const read = readDraft(
    draft,
    list.map((b) => b.name).filter((name) => name.toLowerCase() !== benchmark?.name.toLowerCase()),
  )
  const problem = 'problem' in read ? read.problem : null
  const error = save.error ?? remove.error

  const setRow = (key: number, patch: Partial<DraftRow>) =>
    setDraft((d) => ({ ...d, rows: d.rows.map((r) => (r.key === key ? { ...r, ...patch } : r)) }))
  const addRow = () =>
    setDraft((d) => ({
      ...d,
      rows: [
        ...d.rows,
        { key: Math.max(-1, ...d.rows.map((r) => r.key)) + 1, symbol: '', weight: '' },
      ],
    }))

  return (
    <form
      aria-label="Benchmark"
      className="flex shrink-0 flex-col gap-2 border-b border-border bg-surface-2 px-3 py-2"
      onKeyDown={(e) => {
        e.stopPropagation() // typing here must not open the command bar
        if (e.key === 'Escape') onDone(null)
      }}
      onSubmit={(e) => {
        e.preventDefault()
        if ('mix' in read) save.mutate(read.mix, { onSuccess: (b) => onDone(b.name) })
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          // biome-ignore lint/a11y/noAutofocus: the user just asked to edit
          autoFocus
          className="field h-6 w-48 px-2 text-2xs"
          aria-label="Benchmark name"
          placeholder="Name"
          maxLength={60}
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
        <span className="text-2xs text-fg-subtle">Reset weights</span>
        <Segmented<Rebalance>
          label="Reset weights"
          options={REBALANCES}
          value={draft.rebalance}
          onChange={(rebalance) => setDraft({ ...draft, rebalance })}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {draft.rows.map((r, i) => (
          <div key={r.key} className="flex items-center gap-1">
            <input
              className="field num h-6 w-24 px-2 text-2xs uppercase"
              aria-label={`Ticker ${i + 1}`}
              placeholder="XIC.TO"
              value={r.symbol}
              onChange={(e) => setRow(r.key, { symbol: e.target.value })}
            />
            <input
              className="field num h-6 w-14 px-2 text-right text-2xs"
              aria-label={`Weight ${i + 1}`}
              inputMode="decimal"
              placeholder="25"
              value={r.weight}
              onChange={(e) => setRow(r.key, { weight: e.target.value })}
            />
            <span className="text-2xs text-fg-subtle">%</span>
            <button
              type="button"
              aria-label={`Remove row ${i + 1}`}
              className="grid size-5 place-items-center text-fg-subtle hover:text-fg"
              onClick={() =>
                setDraft((d) => ({ ...d, rows: d.rows.filter((x) => x.key !== r.key) }))
              }
            >
              <X size={11} />
            </button>
          </div>
        ))}
        <button type="button" className={`${button} flex items-center gap-1`} onClick={addRow}>
          <Plus size={11} /> Ticker
        </button>
        <span className="num text-2xs text-fg-muted">
          Total {Number(draftTotal(draft).toFixed(2))}%
        </span>
      </div>
      <div className="flex items-center gap-2">
        <button type="submit" className={button} disabled={problem !== null || save.isPending}>
          Save
        </button>
        <button type="button" className={button} onClick={() => onDone(null)}>
          Cancel
        </button>
        {benchmark && (
          <button
            type="button"
            className={`${button} ${confirming ? 'text-down' : ''}`}
            onClick={() =>
              confirming
                ? remove.mutate(benchmark.name, { onSuccess: () => onDone('') })
                : setConfirming(true)
            }
          >
            {confirming ? 'Delete for good?' : 'Delete'}
          </button>
        )}
        <span className={`text-2xs ${error ? 'text-down' : 'text-fg-subtle'}`}>
          {error?.message ?? (save.isPending ? 'Saving…' : problem) ?? ''}
        </span>
      </div>
    </form>
  )
}
