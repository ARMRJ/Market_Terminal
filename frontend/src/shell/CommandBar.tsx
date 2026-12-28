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

interface CommandBodyProps {
  search: string
  setSearch(search: string): void
  /** False while hidden: no series lookups. */
  active: boolean
  showSuggestions: boolean
  onDone(): void
  inputRef: RefObject<HTMLInputElement | null>
}

/** The persistent command field and its optional suggestions. */
function CommandBody({
  search,
  setSearch,
  active,
  showSuggestions,
  onDone,
  inputRef,
}: CommandBodyProps) {
  const openPanel = useTabs((s) => s.openPanel)
  const replacePanel = useTabs((s) => s.replacePanel)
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

  /** Loads the function into the page: it replaces what is there (the newest panel, if several). */
  const run = (mnemonic: string) => {
    const args = argsFor(mnemonic, search)
    const loaded = panels.at(-1)
    if (!loaded) openPanel(mnemonic, args)
    else if (loaded.mnemonic === mnemonic && getScreen(mnemonic)?.argsMode !== 'append') {
      // The same function again keeps its settings (GP's drawings). Not W: changing its args
      // would edit the open sheet, where `AAPL W` means a new one.
      setPanelArgs(loaded.id, args)
    } else replacePanel(loaded.id, mnemonic, args)
    onDone()
  }

  return (
    <>
      <div className="border-b border-border bg-bg px-3 py-2">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a click beside the input counts as one in it */}
        <div
          onMouseDown={(e) => {
            if (e.target === inputRef.current) return
            e.preventDefault()
            inputRef.current?.focus()
            useCommandBar.getState().show()
          }}
          className="field flex h-9 cursor-text items-center gap-2 px-3"
        >
          <span className="num font-semibold text-accent">&gt;</span>
          <Command.Input
            ref={inputRef}
            value={search}
            onValueChange={setSearch}
            onClick={() => {
              if (!active) useCommandBar.getState().show()
            }}
            // Text left in the field gets its suggestions back, e.g. on return to the window.
            onFocus={() => {
              if (!active && search) useCommandBar.getState().show()
            }}
            onBlur={() => {
              if (showSuggestions) useCommandBar.getState().hide()
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                useCommandBar.getState().hide()
                setSearch('')
              } else if (e.key === 'Enter' && !active && search && !e.nativeEvent.isComposing) {
                // Nothing is selected while the suggestions are closed: show them first.
                e.preventDefault()
                useCommandBar.getState().show()
              }
            }}
            placeholder="AAPL G, W …"
            aria-label="Command bar"
            className="num h-8 flex-1 bg-transparent text-[14px] uppercase text-fg outline-none placeholder:normal-case"
          />
        </div>
      </div>
      {showSuggestions && (
        // biome-ignore lint/a11y/noStaticElementInteractions: only keeps focus in the input, as blur would close the suggestions before the click
        <div
          onMouseDown={(e) => e.preventDefault()}
          className="absolute left-3 top-full z-50 mt-1 w-[min(640px,calc(100vw-1.5rem))] overflow-hidden rounded-md border border-border-strong bg-surface shadow-2xl shadow-black/40"
        >
          <Command.List className="max-h-[min(70vh,32rem)] overflow-y-auto p-1">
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
                        {[s.currency || s.unit, s.frequency, s.source_name]
                          .filter(Boolean)
                          .join(' · ')}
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
            <span>esc close</span>
            <span className="ml-auto">[ARGS] FUNCTION · A/B ratio · A~B spread</span>
          </div>
        </div>
      )}
    </>
  )
}

/** Ctrl+K (or start typing anywhere): `[ARGS] FUNCTION`, e.g. `AAPL MSFT G`. */
export function CommandBar() {
  const { open, initial, hide, show } = useCommandBar()
  /** The active tab's id while it has no panels, else null. */
  const emptyTabId = useTabs((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeId)
    return tab && tab.panels.length === 0 ? tab.id : null
  })
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState('')
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    if (initial) setSearch(initial)
    input.current?.focus()
  }, [open, initial])

  // Without a selection, the list selects its first item when it opens again.
  useEffect(() => {
    if (!open) setSelected('')
  }, [open])

  // The suggestions belong to one tab's panels, so they close when the tab changes.
  useEffect(
    () =>
      useTabs.subscribe((s, before) => {
        if (s.activeId !== before.activeId) hide()
      }),
    [hide],
  )

  // An empty tab starts with an empty, focused field.
  useEffect(() => {
    if (!emptyTabId) return
    const focus = () => {
      input.current?.focus()
      hide() // last: focusing a field that still has its old text opens the suggestions
    }
    setSearch('')
    focus()
    // Again once a click on the tab is over, as that moves the focus to the tab.
    const timer = setTimeout(() => {
      if (document.activeElement !== input.current) focus()
    })
    return () => clearTimeout(timer)
  }, [emptyTabId, hide])

  const done = () => {
    hide()
    setSearch('')
    input.current?.blur()
  }

  return (
    <Command
      label="Command"
      filter={filter}
      value={selected}
      onValueChange={setSelected}
      className="relative z-20 shrink-0"
    >
      <CommandBody
        search={search}
        setSearch={(value) => {
          setSearch(value)
          if (value && !open) show()
        }}
        active={open}
        showSuggestions={open}
        onDone={done}
        inputRef={input}
      />
    </Command>
  )
}
