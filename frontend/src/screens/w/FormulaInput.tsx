import {
  type ComponentProps,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'
import type { ColumnName } from './formula'
import { type Assist, assist, type Hint } from './formulaAssist'

const POPUP_WIDTH = 340
const POPUP_HEIGHT = 230

type InputProps = Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'ref'>

interface FormulaInputProps extends InputProps {
  value: string
  onChange(text: string): void
  columns: readonly ColumnName[]
  /** The column being worked out, which a formula in it can't use. */
  exclude?: string | undefined
  /** The text is always a formula, with or without its `=`. */
  always?: boolean
  /** Show the help to the right, where it doesn't cover what is below. */
  beside?: boolean
  inputRef?: RefObject<HTMLInputElement | null>
}

function HintLine({ hint }: { hint: Hint }) {
  return (
    <div className="border-b border-border px-2 py-1 text-2xs">
      <span className="num text-fg-muted">
        {hint.name}(
        {hint.args.map((arg, i) => (
          <span key={arg}>
            {i > 0 && ', '}
            <span className={cn(i === hint.current && 'font-semibold text-fg')}>
              {arg.endsWith('?') ? `[${arg.slice(0, -1)}]` : arg}
            </span>
          </span>
        ))}
        )
      </span>
      <p className="text-fg-subtle">{hint.summary}</p>
    </div>
  )
}

/**
 * A text box that helps with formulas: suggests functions and columns, and shows the
 * arguments of the function being typed. Text that isn't a formula gets no help.
 */
export function FormulaInput({
  value,
  onChange,
  columns,
  exclude,
  always = false,
  beside = false,
  inputRef,
  onFocus,
  onBlur,
  onSelect,
  ...props
}: FormulaInputProps) {
  const own = useRef<HTMLInputElement>(null)
  const input = inputRef ?? own
  const popup = useRef<HTMLDivElement>(null)
  const listId = useId()
  const [focused, setFocused] = useState(false)
  const [caret, setCaret] = useState(value.length)
  /** The suggestion chosen with the arrow keys; -1 for none. */
  const [chosen, setChosen] = useState(-1)
  /** Esc hides the list until the text changes. */
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [place, setPlace] = useState<{ left: number; top: number; above: boolean } | null>(null)
  /** Where the caret goes once a suggestion has been put in. */
  const nextCaret = useRef<number | null>(null)

  const active = focused && (always || value.trimStart().startsWith('='))
  const help: Assist | null = active
    ? assist(value, Math.min(caret, value.length), columns, exclude)
    : null
  const suggestions = help && dismissed !== value ? help.suggestions : []
  const listed = suggestions.length > 0
  const open = listed || Boolean(help?.hint)

  const take = (index: number) => {
    const suggestion = suggestions[index]
    if (!help || !suggestion) return
    const text = value.slice(0, help.from) + suggestion.insert + value.slice(help.to)
    const end = help.from + suggestion.insert.length
    // Unchanged text doesn't render again, so the caret has to move now.
    if (text === value) input.current?.setSelectionRange(end, end)
    else nextCaret.current = end
    setCaret(end)
    setChosen(-1)
    // A column is a finished word: don't offer the same one again.
    setDismissed(suggestion.kind === 'function' ? null : text)
    if (text !== value) onChange(text)
  }

  useLayoutEffect(() => {
    if (nextCaret.current === null || input.current?.value !== value) return
    input.current.setSelectionRange(nextCaret.current, nextCaret.current)
    nextCaret.current = null
  }, [value, input])

  // Keys are read natively: the grid listens natively above its cell editors, so React's
  // handlers would run after it has already ended the edit.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {})
  onKey.current = (e) => {
    if (!listed || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return
    const used = () => {
      e.preventDefault()
      e.stopPropagation()
    }
    const count = suggestions.length
    if (e.key === 'ArrowDown') {
      setChosen((i) => (i + 1) % count)
      used()
    } else if (e.key === 'ArrowUp') {
      setChosen((i) => (i <= 0 ? count - 1 : i - 1))
      used()
    } else if (e.key === 'Escape') {
      setDismissed(value)
      used()
    } else if (e.key === 'Enter' && chosen >= 0) {
      take(chosen)
      used()
    } else if (e.key === 'Tab' && !e.shiftKey && (chosen >= 0 || !help?.complete)) {
      take(Math.max(0, chosen))
      used()
    }
  }
  useEffect(() => {
    const el = input.current
    const listener = (e: KeyboardEvent) => onKey.current(e)
    el?.addEventListener('keydown', listener)
    return () => el?.removeEventListener('keydown', listener)
  }, [input])

  useEffect(() => {
    if (chosen < 0) return
    document.getElementById(`${listId}-${chosen}`)?.scrollIntoView({ block: 'nearest' })
  }, [chosen, listId])

  // Placed over the page, since a grid cell would clip it; follows the input when scrolled.
  useLayoutEffect(() => {
    if (!open) return
    const update = (e?: Event) => {
      // Not for the list's own scrolling.
      if (e?.target instanceof Node && popup.current?.contains(e.target)) return
      const box = input.current?.getBoundingClientRect()
      if (!box) return
      if (beside && box.right + POPUP_WIDTH + 20 < window.innerWidth) {
        setPlace({ left: box.right + 16, top: box.top, above: false })
        return
      }
      const above = box.bottom + POPUP_HEIGHT > window.innerHeight && box.top > POPUP_HEIGHT
      setPlace({
        left: Math.max(4, Math.min(box.left, window.innerWidth - POPUP_WIDTH - 4)),
        top: above ? box.top - 2 : box.bottom + 2,
        above,
      })
    }
    update()
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [open, input, beside])

  return (
    <>
      <input
        {...props}
        ref={input}
        value={value}
        spellCheck={false}
        autoComplete="off"
        role="combobox"
        aria-expanded={listed}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={chosen >= 0 ? `${listId}-${chosen}` : undefined}
        onChange={(e) => {
          nextCaret.current = null
          setCaret(e.target.selectionStart ?? e.target.value.length)
          setChosen(-1)
          setDismissed(null)
          onChange(e.target.value)
        }}
        onSelect={(e) => {
          const next = e.currentTarget.selectionStart ?? 0
          if (next !== caret) setChosen(-1)
          setCaret(next)
          onSelect?.(e)
        }}
        onFocus={(e) => {
          setFocused(true)
          onFocus?.(e)
        }}
        onBlur={(e) => {
          setFocused(false)
          onBlur?.(e)
        }}
      />
      {open &&
        place &&
        createPortal(
          // biome-ignore lint/a11y/noStaticElementInteractions: only keeps the focus in the input
          <div
            ref={popup}
            style={{
              left: place.left,
              top: place.top,
              width: POPUP_WIDTH,
              transform: place.above ? 'translateY(-100%)' : undefined,
            }}
            className="fixed z-[60] overflow-hidden rounded-sm border border-border-strong bg-surface text-fg shadow-xl shadow-black/40"
            // Clicking here must not blur the input, which would end the edit, nor count as a
            // click outside the column editor.
            onMouseDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
          >
            {help?.hint && <HintLine hint={help.hint} />}
            {listed && (
              <>
                <div id={listId} role="listbox" className="max-h-40 overflow-y-auto py-0.5">
                  {suggestions.map((s, i) => (
                    // biome-ignore lint/a11y/useKeyWithClickEvents: the input handles the keys
                    <div
                      key={`${s.kind} ${s.label}`}
                      id={`${listId}-${i}`}
                      role="option"
                      aria-selected={i === chosen}
                      tabIndex={-1}
                      onClick={() => take(i)}
                      className={cn(
                        'flex cursor-default items-baseline gap-2 px-2 py-0.5 text-2xs',
                        i === chosen ? 'bg-accent-muted' : 'hover:bg-surface-2',
                      )}
                    >
                      <span className="num w-16 shrink-0">{s.label}</span>
                      <span className="truncate text-fg-muted">{s.detail}</span>
                    </div>
                  ))}
                </div>
                <div className="flex gap-3 border-t border-border px-2 py-0.5 text-2xs text-fg-subtle">
                  <span>⇥ take</span>
                  <span>↑↓ choose</span>
                  <span>esc hide</span>
                </div>
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}
