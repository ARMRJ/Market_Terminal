import { Command } from 'cmdk'
import { type RefObject, useEffect, useRef, useState } from 'react'
import type { SeriesInfo } from '@/api/client'
import { getScreen, listScreens } from '@/screens/registry'
import {
  argsFor,
  completeSeries,
  matchScore,
  namesFunction,
  parseArgs,
  retarget,
  seriesFragment,
  seriesName,
} from './command'
import { useCommandBar } from './commandBarStore'
import { type Panel, useTabs } from './tabsStore'
import { useSeriesSearch } from './useSeriesSearch'

/** Marks series items for the filter: the server already matched them. */
const SERIES = '\u0000series'
/** Below a function matched by mnemonic (≥ 0.8), above one matched only by title (0.3). */
const SERIES_SCORE = 0.5
/** Marks "show these tickers in an open panel" items. Below series, so Enter on a partly
 * typed ticker completes it first; once complete, Enter sends it to the panel. */
const PANEL = '\u0000panel'
const PANEL_SCORE = 0.4
const NO_PANELS: Panel[] = []

const groupClass =
  '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-fg-subtle'
const itemClass =
  'flex cursor-default items-center gap-3 rounded-sm px-2 py-1.5 data-[selected=true]:bg-accent-muted'

/** Series and panel items are already matched; functions are ranked against what is typed. */
function filter(value: string, query: string, keywords?: string[]): number {
  if (keywords?.[0] === SERIES) return SERIES_SCORE
  if (keywords?.[0] === PANEL) return PANEL_SCORE
  return matchScore(value, keywords?.[0] ?? '', query)
}

/** An empty tab shows the command bar in the page, so the pop-up one stays away. */
function useTabIsEmpty(): boolean {
  return useTabs((s) => !s.tabs.find((t) => t.id === s.activeId)?.panels.length)
}

interface CommandBodyProps {
  search: string
  setSearch(search: string): void
  /** False while hidden: no series lookups. */
  active: boolean
  onDone(): void
  escHint: string
  inputRef?: RefObject<HTMLInputElement | null>
}

/** The text field, its suggestions and key hints; shared by the pop-up and the empty tab. */
function CommandBody({ search, setSearch, active, onDone, escHint, inputRef }: CommandBodyProps) {
  const openPanel = useTabs((s) => s.openPanel)
  const setPanelArgs = useTabs((s) => s.setPanelArgs)
  const tab = useTabs((s) => s.tabs.find((t) => t.id === s.activeId))
  const panels = tab?.panels ?? NO_PANELS
  const screens = listScreens()
  const fragment = seriesFragment(search)
  const found = useSeriesSearch(fragment, active)
  const series: SeriesInfo[] = fragment ? (found.data ?? []) : []
  const ids = series.map((s) => s.id)

  const typed = parseArgs(search)
  const targets =
    typed.length > 0 && !namesFunction(screens, search)
      ? panels.filter((p) => getScreen(p.mnemonic)?.securities !== false)
      : []

  const run = (mnemonic: string) => {
    openPanel(mnemonic, argsFor(mnemonic, search))
    onDone()
  }

  return (
    <>
      <div className="border-b border-border p-2">
        <div className="field flex items-center gap-2 px-3">
          <span className="num font-semibold text-accent">&gt;</span>
          <Command.Input
            ref={inputRef}
            value={search}
            onValueChange={setSearch}
            placeholder="AAPL G, W …"
            className="num h-10 flex-1 bg-transparent text-[14px] uppercase text-fg outline-none placeholder:normal-case"
          />
        </div>
      </div>
      <Command.List className="max-h-80 overflow-y-auto p-1">
        <Command.Empty className="px-3 py-6 text-center text-fg-subtle">
          No function matches. Type arguments then a function, e.g.{' '}
          <span className="num">AAPL G</span>
        </Command.Empty>
        <Command.Group heading="Functions" className={groupClass}>
          {screens.map((s) => (
            <Command.Item
              key={s.mnemonic}
              value={s.mnemonic}
              keywords={[s.title]}
              onSelect={run}
              className={itemClass}
            >
              <span className="num w-12 rounded-sm border border-border-strong bg-surface-2 px-1.5 py-0.5 text-center text-2xs text-accent">
                {s.mnemonic}
              </span>
              <span className="text-fg">{s.title}</span>
              <span className="ml-auto truncate text-fg-subtle">{s.description}</span>
            </Command.Item>
          ))}
        </Command.Group>
        {series.length > 0 && (
          <Command.Group heading="Series" className={groupClass}>
            {series.map((s) => {
              const name = seriesName(s.id, ids)
              return (
                <Command.Item
                  key={s.id}
                  value={`series:${s.id}`}
                  keywords={[SERIES]}
                  onSelect={() => setSearch(completeSeries(search, name))}
                  className={itemClass}
                >
                  <span className="num w-24 shrink-0 truncate text-fg">{name}</span>
                  <span className="truncate text-fg-muted">{s.title}</span>
                  <span className="num ml-auto shrink-0 text-2xs text-fg-subtle">
                    {[s.currency || s.unit, s.frequency, s.source_name].filter(Boolean).join(' · ')}
                  </span>
                </Command.Item>
              )
            })}
          </Command.Group>
        )}
        {targets.length > 0 && (
          <Command.Group heading="This tab" className={groupClass}>
            {targets.map((p) => {
              const mode = getScreen(p.mnemonic)?.argsMode ?? 'replace'
              return (
                <Command.Item
                  key={p.id}
                  value={`panel:${p.id}`}
                  keywords={[PANEL]}
                  onSelect={() => {
                    setPanelArgs(p.id, retarget(p.args, typed, mode))
                    onDone()
                  }}
                  className={itemClass}
                >
                  <span className="num w-12 rounded-sm border border-border-strong bg-surface-2 px-1.5 py-0.5 text-center text-2xs text-accent">
                    {p.mnemonic}
                  </span>
                  <span className="num truncate text-fg">
                    {mode === 'append' ? 'Add ' : 'Show '}
                    {typed.join(' ')}
                  </span>
                  <span className="num ml-auto truncate text-2xs text-fg-subtle">
                    {mode === 'append' ? 'to' : 'instead of'} {p.args.join(' ') || 'nothing'}
                  </span>
                </Command.Item>
              )
            })}
          </Command.Group>
        )}
      </Command.List>
      <div className="flex gap-4 border-t border-border px-3 py-1.5 text-2xs text-fg-subtle">
        <span>↵ open / complete</span>
        <span>↑↓ select</span>
        <span>esc {escHint}</span>
        <span className="ml-auto">[ARGS] FUNCTION · A/B ratio · A~B spread</span>
      </div>
    </>
  )
}

/** Ctrl+K (or start typing anywhere): `[ARGS] FUNCTION`, e.g. `AAPL MSFT G`. */
export function CommandBar() {
  const { open, initial, hide } = useCommandBar()
  const empty = useTabIsEmpty()
  const [search, setSearch] = useState('')
  const visible = open && !empty

  useEffect(() => {
    if (open) setSearch(initial)
  }, [open, initial])

  return (
    <Command.Dialog
      open={visible}
      onOpenChange={(next) => (next ? undefined : hide())}
      label="Command"
      filter={filter}
      // Anchored top left, just below the tab strip (h-9 in TitleBar), which stays visible.
      overlayClassName="fixed inset-x-0 bottom-0 top-9 bg-black/40"
      contentClassName="fixed left-2 top-10 w-[min(560px,calc(100vw-1rem))] overflow-hidden rounded-md border border-border-strong bg-surface shadow-2xl shadow-black/40"
    >
      <CommandBody
        search={search}
        setSearch={setSearch}
        active={visible}
        onDone={hide}
        escHint="close"
      />
    </Command.Dialog>
  )
}

/** The command bar of an empty tab: always there, focused, ready for a command. */
export function InlineCommandBar() {
  const { open, initial, hide } = useCommandBar()
  const [search, setSearch] = useState('')
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
  }, [])

  // Ctrl+K, or typing while the focus is elsewhere, comes here instead of opening the pop-up.
  useEffect(() => {
    if (!open) return
    if (initial) setSearch((s) => s + initial)
    input.current?.focus()
    hide()
  }, [open, initial, hide])

  return (
    <Command
      label="Command"
      filter={filter}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setSearch('')
      }}
      className="w-[min(640px,calc(100vw-2rem))] overflow-hidden rounded-md border border-border-strong bg-surface"
    >
      <CommandBody
        search={search}
        setSearch={setSearch}
        active
        onDone={hide}
        escHint="clear"
        inputRef={input}
      />
    </Command>
  )
}
