import { Pencil } from 'lucide-react'
import { type KeyboardEvent, useState } from 'react'
import { cn } from '@/lib/utils'
import { completeSeries, parseArgs, seriesFragment, seriesName } from './command'
import { shortArgs } from './tabsStore'
import { useSeriesSearch } from './useSeriesSearch'

/**
 * The panel's securities, in its header. Click (or focus and press Enter) to change them:
 * type, pick a suggestion with ↑↓ and Tab/Enter, then Enter to apply; Esc cancels.
 * Works for every screen, since a panel's securities are its args.
 */
export function SymbolEditor({
  args,
  onChange,
}: {
  args: readonly string[]
  onChange(args: string[]): void
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [highlight, setHighlight] = useState(-1)

  const fragment = editing ? seriesFragment(value) : ''
  const search = useSeriesSearch(fragment, editing)
  const suggestions = fragment ? (search.data ?? []) : []
  const ids = suggestions.map((s) => s.id)

  const start = () => {
    setValue(args.length > 0 ? `${args.join(' ')} ` : '')
    setHighlight(-1)
    setEditing(true)
  }
  const stop = () => setEditing(false)
  const apply = () => {
    const next = parseArgs(value)
    if (next.join(' ') !== args.join(' ')) onChange(next)
    stop()
  }
  const complete = (index: number) => {
    const s = suggestions[index]
    if (!s) return
    setValue(completeSeries(value, seriesName(s.id, ids)))
    setHighlight(-1)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Typing here must not open the command bar or trigger tab shortcuts.
    e.stopPropagation()
    if (e.key === 'Escape') stop()
    else if (e.key === 'ArrowDown' && suggestions.length > 0) {
      e.preventDefault()
      setHighlight((h) => Math.min(suggestions.length - 1, h + 1))
    } else if (e.key === 'ArrowUp' && suggestions.length > 0) {
      e.preventDefault()
      setHighlight((h) => Math.max(-1, h - 1))
    } else if (e.key === 'Tab' && suggestions.length > 0) {
      e.preventDefault()
      complete(Math.max(0, highlight))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (highlight >= 0) complete(highlight)
      else apply()
    }
  }

  if (!editing) {
    return (
      <button
        type="button"
        onClick={start}
        title={`${args.length > 3 ? `${args.join(' ')}\n\n` : ''}Change securities (click, type, Enter)`}
        className="group flex min-w-0 items-center gap-1 rounded-sm px-1 hover:bg-surface-3"
      >
        <span className={cn('num truncate text-2xs', args.length ? 'text-fg' : 'text-fg-subtle')}>
          {args.length ? shortArgs(args) : 'Add security'}
        </span>
        <Pencil size={10} className="shrink-0 text-fg-subtle opacity-0 group-hover:opacity-100" />
      </button>
    )
  }

  return (
    <div className="relative min-w-0">
      <input
        // biome-ignore lint/a11y/noAutofocus: the user just asked to edit
        autoFocus
        value={value}
        onChange={(e) => {
          setValue(e.target.value)
          setHighlight(-1)
        }}
        onKeyDown={onKeyDown}
        onBlur={stop}
        onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        aria-label="Securities"
        placeholder="AAPL MSFT, USDCAD, A/B …"
        className="num h-5 w-72 rounded-sm border border-accent bg-surface-2 px-1.5 text-2xs uppercase text-fg outline-none placeholder:normal-case placeholder:text-fg-subtle"
      />
      <div className="absolute left-0 top-6 z-50 w-96 overflow-hidden rounded-sm border border-border-strong bg-surface shadow-xl shadow-black/40">
        {suggestions.map((s, i) => (
          <button
            key={s.id}
            type="button"
            // Keep focus in the input (blur would close the editor before the click).
            onMouseDown={(e) => {
              e.preventDefault()
              complete(i)
            }}
            className={cn(
              'flex w-full items-center gap-3 px-2 py-1 text-left',
              i === highlight ? 'bg-accent-muted' : 'hover:bg-surface-2',
            )}
          >
            <span className="num w-24 shrink-0 truncate text-2xs text-fg">
              {seriesName(s.id, ids)}
            </span>
            <span className="truncate text-2xs text-fg-muted">{s.title}</span>
            <span className="num ml-auto shrink-0 text-2xs text-fg-subtle">
              {s.currency || s.unit}
            </span>
          </button>
        ))}
        <div className="flex gap-3 border-t border-border px-2 py-1 text-2xs text-fg-subtle">
          <span>↵ apply</span>
          <span>⇥ complete</span>
          <span>esc cancel</span>
          <span className="ml-auto">A/B ratio · A~B spread</span>
        </div>
      </div>
    </div>
  )
}
