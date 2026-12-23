import { X } from 'lucide-react'
import { getScreen } from '@/screens/registry'
import { SymbolEditor } from './SymbolEditor'
import { type Panel, type PanelState, useTabs } from './tabsStore'

const NO_STATE: PanelState = {}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="num rounded-sm border border-border-strong bg-surface-2 px-1.5 py-0.5 text-2xs text-fg-muted">
      {children}
    </kbd>
  )
}

function PanelFrame({ panel }: { panel: Panel }) {
  const closePanel = useTabs((s) => s.closePanel)
  const setPanelArgs = useTabs((s) => s.setPanelArgs)
  const setPanelState = useTabs((s) => s.setPanelState)
  const openPanel = useTabs((s) => s.openPanel)
  const screen = getScreen(panel.mnemonic)
  const Screen = screen?.component

  return (
    <section className="flex min-h-0 min-w-0 flex-col bg-surface">
      <header className="flex h-7 shrink-0 items-center gap-2 border-b border-border px-2">
        <span className="num text-2xs font-semibold text-accent">{panel.mnemonic}</span>
        <SymbolEditor args={panel.args} onChange={(args) => setPanelArgs(panel.id, args)} />
        <span className="truncate text-2xs text-fg-subtle">{screen?.title}</span>
        <button
          type="button"
          aria-label="Close panel"
          onClick={() => closePanel(panel.id)}
          className="ml-auto grid size-5 place-items-center rounded-sm text-fg-subtle hover:bg-surface-3 hover:text-fg"
        >
          <X size={12} />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {Screen ? (
          <Screen
            args={panel.args}
            setArgs={(args) => setPanelArgs(panel.id, args)}
            state={panel.state ?? NO_STATE}
            setState={(patch) => setPanelState(panel.id, patch)}
            openPanel={openPanel}
          />
        ) : (
          <p className="p-3 text-down">Unknown function {panel.mnemonic}</p>
        )}
      </div>
    </section>
  )
}

/** The active tab's panels. Simple grid for now; dockview replaces it when panels need docking. */
export function Workspace() {
  const tab = useTabs((s) => s.tabs.find((t) => t.id === s.activeId))

  if (!tab || tab.panels.length === 0) {
    return (
      <main className="grid flex-1 place-items-center bg-surface">
        <div className="flex flex-col items-center gap-3 text-fg-subtle">
          <p>
            Start typing a function, or press <Kbd>Ctrl K</Kbd>
          </p>
          <p className="flex gap-4 text-2xs">
            <span>
              <Kbd>MON</Kbd> market monitor
            </span>
            <span>
              <Kbd>AAPL G</Kbd> graph
            </span>
          </p>
        </div>
      </main>
    )
  }

  return (
    <main className="grid min-h-0 flex-1 auto-rows-fr grid-cols-[repeat(auto-fit,minmax(min(420px,100%),1fr))] gap-px bg-border">
      {tab.panels.map((panel) => (
        <PanelFrame key={panel.id} panel={panel} />
      ))}
    </main>
  )
}
