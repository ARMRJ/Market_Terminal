import { AlertTriangle, Columns3, Rows3, Undo2 } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Segmented } from '@/components/ui/segmented'
import { useTabs } from '@/shell/tabsStore'
import { usePanelValue } from '../panelState'
import { registerScreen, type ScreenProps } from '../registry'
import { ColumnEditor } from './ColumnEditor'
import { SheetGrid } from './SheetGrid'
import { SheetTabs } from './SheetTabs'
import {
  addColumn,
  addGroup,
  addSymbols,
  columnHasContent,
  freeName,
  matchSymbols,
  newSheet,
  removeColumn,
  replaceColumn,
  type Sheet,
  type Sort,
  symbolsOf,
} from './sheet'
import { useSheets } from './sheetStore'
import { useHistories } from './useHistories'
import { useQuotes } from './useQuotes'

/** How often W asks our API for quotes. The backend refreshes watched series from the
 * provider on its own schedule (`MT_QUOTE_REFRESH_MINUTES`). */
const POLL_OPTIONS = [
  { value: '15000', label: '15s' },
  { value: '60000', label: '1m' },
  { value: '300000', label: '5m' },
] as const
type Poll = (typeof POLL_OPTIONS)[number]['value']

const NO_SYMBOLS: string[] = []
const NO_QUOTES: never[] = []
const NO_COLUMNS: never[] = []
const keyOf = (symbols: readonly string[]) => symbols.join(' ')

/**
 * Which sheet this panel shows. A new panel opened with securities (`AAPL MSFT W`) gets a
 * new sheet; without any it shows the first one. Panels saved before W existed add their own
 * symbols to the list they were showing.
 */
function usePanelSheet({ args, state, setState }: ScreenProps) {
  const { status, sheets, load, add, edit } = useSheets()
  const wanted = typeof state.sheet === 'string' ? state.sheet : ''
  const adopt = state.adopt === true
  const current = sheets.find((s) => s.name === wanted) ?? null
  // Effects can run twice before `state` catches up; a second run must not add another sheet.
  const chosen = useRef(false)

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (status !== 'ready') return
    if (current) {
      chosen.current = false
      if (!adopt) return
      edit(current.name, (s) => addSymbols(s, args.join(' ')))
      setState({ adopt: false })
      return
    }
    if (chosen.current) return
    chosen.current = true
    // The first sheet, unless the panel came with securities of its own. (A panel whose
    // sheet was deleted elsewhere still lists that sheet's: those aren't its own.)
    const own = !wanted || adopt
    const first = useSheets.getState().sheets[0]
    if (first && !(own && args.length > 0)) {
      setState({ sheet: first.name, adopt: false })
      return
    }
    const taken = useSheets.getState().sheets.map((s) => s.name)
    const name = freeName(adopt && wanted ? wanted : 'Sheet', taken)
    add(name, newSheet(own ? args : []))
    setState({ sheet: name, adopt: false })
  }, [status, current, wanted, adopt, args, add, edit, setState])

  return current && !adopt ? current : null
}

/**
 * Keep the panel's args (its header, and what the command bar adds to) and the sheet's
 * symbols the same. The sheet wins, except for a change made to the args.
 */
function useArgsSync(name: string | null, sheet: Sheet | null, props: ScreenProps) {
  const { args, setArgs } = props
  const edit = useSheets((s) => s.edit)
  const seen = useRef<{ name: string; key: string; argsKey: string } | null>(null)

  useEffect(() => {
    if (!name || !sheet) return
    const symbols = symbolsOf(sheet)
    const key = keyOf(symbols)
    const argsKey = keyOf(args)
    const before = seen.current
    seen.current = { name, key, argsKey }
    if (argsKey === key) return
    // Only the args changed since last time: the user edited them.
    if (before?.name === name && before.key === key && before.argsKey !== argsKey) {
      edit(name, (s) => matchSymbols(s, args))
      // Reordering in the header, or a refused symbol, leaves the sheet as it was.
      const now = useSheets.getState().sheets.find((s) => s.name === name)?.sheet
      if (now === sheet) setArgs(symbols)
    } else setArgs(symbols)
  }, [name, sheet, args, setArgs, edit])
}

function AddBox({ onAdd }: { onAdd(input: string): void }) {
  const [value, setValue] = useState('')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onAdd(value)
        setValue('')
      }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Add tickers, e.g. AAPL RY.TO BTC-USD"
        aria-label="Add tickers"
        className="field num h-6 w-64 px-2 text-2xs uppercase placeholder:normal-case"
      />
    </form>
  )
}

function ToolButton(props: {
  label: string
  title: string
  icon: ReactNode
  disabled?: boolean
  onClick(): void
}) {
  return (
    <button
      type="button"
      title={props.title}
      disabled={props.disabled}
      onClick={props.onClick}
      className="flex h-6 items-center gap-1 rounded-sm border border-border px-1.5 text-2xs text-fg-muted hover:text-fg disabled:opacity-40"
    >
      {props.icon} {props.label}
    </button>
  )
}

/** Point every W panel showing `from` at `to`, so a rename doesn't lose them their sheet. */
function followRename(from: string, to: string) {
  const { tabs, setPanelState } = useTabs.getState()
  for (const panel of tabs.flatMap((t) => t.panels)) {
    if (panel.mnemonic === 'W' && panel.state?.sheet === from) {
      setPanelState(panel.id, { sheet: to })
    }
  }
}

/** The column editor: closed, adding (after a column, or at the end), or changing one. */
type Editing = { mode: 'add'; after?: string } | { mode: 'change'; id: string } | null

function WScreen(props: ScreenProps) {
  const { openPanel, setState } = props
  const store = useSheets()
  const current = usePanelSheet(props)
  const name = current?.name ?? null
  const sheet = current?.sheet ?? null
  useArgsSync(name, sheet, props)

  const [savedPoll, setPoll] = usePanelValue<Poll>(props, 'poll', '15000')
  const poll = POLL_OPTIONS.some((o) => o.value === savedPoll) ? savedPoll : '15000'
  // Not saved: a sort is a way of looking at the sheet, and it blocks dragging rows.
  const [sort, setSort] = useState<Sort | null>(null)
  const [editing, setEditing] = useState<Editing>(null)

  const symbolsKey = sheet ? keyOf(symbolsOf(sheet)) : ''
  const symbols = symbolsKey ? symbolsKey.split(' ') : NO_SYMBOLS
  const quotes = useQuotes(symbols, Number(poll))
  const { histories, error: chartError } = useHistories(
    sheet?.columns ?? NO_COLUMNS,
    quotes.data ?? NO_QUOTES,
  )

  const { edit: editSheet, undo } = store
  const edit = useCallback(
    (change: (s: Sheet) => Sheet) => {
      if (name) editSheet(name, change)
    },
    [name, editSheet],
  )
  const openRef = useRef(openPanel)
  openRef.current = openPanel
  const openGraph = useCallback((symbol: string) => openRef.current('G', [symbol]), [])
  const onEditColumn = useCallback((id: string) => setEditing({ mode: 'change', id }), [])
  const closeEditor = useCallback(() => setEditing(null), [])

  const select = (next: string) => {
    setState({ sheet: next })
    setSort(null)
    setEditing(null)
  }

  if (store.status === 'failed') {
    return (
      <p className="m-auto flex h-full items-center justify-center gap-2 text-fg-subtle">
        {store.error}
        <button type="button" onClick={() => void store.load()} className="text-accent">
          Retry
        </button>
      </p>
    )
  }

  const canUndo = name !== null && (store.undoable[name]?.length ?? 0) > 0
  const changing =
    editing?.mode === 'change' ? sheet?.columns.find((c) => c.id === editing.id) : undefined
  const names = store.sheets.map((s) => s.name)

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Z anywhere in the panel; the button covers the mouse
    <div
      className="flex h-full flex-col"
      onKeyDown={(e) => {
        const typing = e.target instanceof HTMLInputElement
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing && name) {
          e.preventDefault()
          undo(name)
        }
      }}
    >
      <div className="relative flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1">
        <AddBox onAdd={(input) => edit((s) => addSymbols(s, input))} />
        <ToolButton
          label="Column"
          title="Add a column: live data, a chart, your own, or a formula"
          icon={<Columns3 size={12} />}
          disabled={!sheet}
          onClick={() => setEditing({ mode: 'add' })}
        />
        <ToolButton
          label="Group"
          title="Add a group heading at the bottom; drag rows under it"
          icon={<Rows3 size={12} />}
          disabled={!sheet}
          onClick={() => {
            const taken = sheet?.rows.flatMap((r) => (r.kind === 'group' ? [r.label] : [])) ?? []
            edit((s) => addGroup(s, freeName('Group', taken)))
          }}
        />
        <ToolButton
          label="Undo"
          title="Undo the last change to this sheet (Ctrl+Z)"
          icon={<Undo2 size={12} />}
          disabled={!canUndo}
          onClick={() => name && undo(name)}
        />
        <Segmented<Poll> label="Refresh" options={POLL_OPTIONS} value={poll} onChange={setPoll} />
        {(store.error || quotes.error || chartError) && (
          <span className="flex items-center gap-1 text-2xs text-down">
            <AlertTriangle size={12} /> {store.error ?? quotes.error?.message ?? chartError}
          </span>
        )}
        {sheet && editing && (editing.mode === 'add' || changing) && (
          <ColumnEditor
            key={editing.mode === 'add' ? `add ${editing.after}` : editing.id}
            column={changing ?? null}
            columns={sheet.columns}
            hasContent={changing ? columnHasContent(sheet, changing.id) : false}
            onSave={(column) => {
              edit((s) =>
                editing.mode === 'add'
                  ? addColumn(s, column, editing.after)
                  : replaceColumn(s, column),
              )
              closeEditor()
            }}
            onDelete={() => {
              if (changing) edit((s) => removeColumn(s, changing.id))
              closeEditor()
            }}
            onInsertAfter={() => changing && setEditing({ mode: 'add', after: changing.id })}
            onClose={closeEditor}
          />
        )}
      </div>
      {current && !sheet ? (
        <p className="m-auto max-w-sm text-center text-fg-subtle">
          This sheet was saved by a newer version of the app, so it can't be opened here.
        </p>
      ) : sheet && sheet.rows.length === 0 ? (
        <p className="m-auto max-w-sm text-center text-fg-subtle">
          Add tickers above. Stocks, ETFs, indices, crypto, FX and the catalog series (e.g.{' '}
          <span className="num text-fg">USDCAD</span>) can share one sheet.
        </p>
      ) : sheet && name ? (
        <SheetGrid
          key={name}
          sheet={sheet}
          quotes={quotes.data ?? NO_QUOTES}
          histories={histories}
          addErrors={quotes.addErrors}
          adding={quotes.adding}
          sort={sort}
          onSort={setSort}
          edit={edit}
          openGraph={openGraph}
          onEditColumn={onEditColumn}
        />
      ) : (
        <p className="m-auto text-fg-subtle">Loading…</p>
      )}
      <SheetTabs
        names={names}
        current={name}
        onSelect={select}
        onAdd={() => {
          const next = freeName('Sheet', names)
          store.add(next, newSheet())
          select(next)
        }}
        onRename={(from, to) => {
          if (!store.rename(from, to)) return false
          followRename(from, to.trim().slice(0, 60))
          return true
        }}
        onDelete={(gone) => {
          const at = names.indexOf(gone)
          const next = names[at + 1] ?? names[at - 1] ?? freeName('Sheet', [])
          if (names.length === 1) store.add(next, newSheet())
          store.remove(gone)
          select(next)
        }}
        onReorder={store.reorder}
      />
    </div>
  )
}

registerScreen({
  mnemonic: 'W',
  title: 'Worksheet',
  description: 'Tickers with live, chart, own and formula columns',
  component: WScreen,
  argsMode: 'append',
})
