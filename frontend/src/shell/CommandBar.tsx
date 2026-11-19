import { Command } from 'cmdk'
import { useEffect, useState } from 'react'
import { listScreens } from '@/screens/registry'
import { argsFor, matchScore } from './command'
import { useCommandBar } from './commandBarStore'
import { useTabs } from './tabsStore'

/** Ctrl+K (or start typing anywhere): `[ARGS] FUNCTION`, e.g. `AAPL MSFT G`. */
export function CommandBar() {
  const { open, initial, hide } = useCommandBar()
  const openPanel = useTabs((s) => s.openPanel)
  const [search, setSearch] = useState('')
  const screens = listScreens()

  useEffect(() => {
    if (open) setSearch(initial)
  }, [open, initial])

  const run = (mnemonic: string) => {
    openPanel(mnemonic, argsFor(mnemonic, search))
    hide()
  }

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(next) => (next ? undefined : hide())}
      label="Command"
      filter={(value, query, keywords) => matchScore(value, keywords?.[0] ?? '', query)}
      overlayClassName="fixed inset-0 bg-black/50"
      contentClassName="fixed left-1/2 top-[18%] w-[min(560px,90vw)] -translate-x-1/2 overflow-hidden rounded-md border border-border-strong bg-surface shadow-2xl shadow-black/40"
    >
      <div className="flex items-center gap-2 border-b border-border px-3">
        <span className="num text-accent">&gt;</span>
        <Command.Input
          value={search}
          onValueChange={setSearch}
          placeholder="AAPL G, MON …"
          className="num h-10 flex-1 bg-transparent text-[14px] uppercase text-fg outline-none placeholder:normal-case placeholder:text-fg-subtle"
        />
      </div>
      <Command.List className="max-h-80 overflow-y-auto p-1">
        <Command.Empty className="px-3 py-6 text-center text-fg-subtle">
          No function matches. Type arguments then a function, e.g.{' '}
          <span className="num">AAPL G</span>
        </Command.Empty>
        <Command.Group
          heading="Functions"
          className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-fg-subtle"
        >
          {screens.map((s) => (
            <Command.Item
              key={s.mnemonic}
              value={s.mnemonic}
              keywords={[s.title]}
              onSelect={run}
              className="flex cursor-default items-center gap-3 rounded-sm px-2 py-1.5 data-[selected=true]:bg-accent-muted"
            >
              <span className="num w-12 rounded-sm border border-border-strong bg-surface-2 px-1.5 py-0.5 text-center text-2xs text-accent">
                {s.mnemonic}
              </span>
              <span className="text-fg">{s.title}</span>
              <span className="ml-auto truncate text-fg-subtle">{s.description}</span>
            </Command.Item>
          ))}
        </Command.Group>
      </Command.List>
      <div className="flex gap-4 border-t border-border px-3 py-1.5 text-2xs text-fg-subtle">
        <span>↵ open</span>
        <span>↑↓ select</span>
        <span>esc close</span>
        <span className="ml-auto">[ARGS] FUNCTION</span>
      </div>
    </Command.Dialog>
  )
}
