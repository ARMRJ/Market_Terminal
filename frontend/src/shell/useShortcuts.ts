import { useEffect } from 'react'
import { useCommandBar } from './commandBarStore'
import { type ShortcutAction, shortcutFor } from './shortcuts'
import { useTabs } from './tabsStore'

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  )
}

function run(action: ShortcutAction): void {
  const tabs = useTabs.getState()
  const bar = useCommandBar.getState()
  switch (action.type) {
    case 'toggleCommandBar':
      if (bar.open) bar.hide()
      else bar.show()
      break
    case 'newTab':
      tabs.newTab()
      break
    case 'closeTab':
      tabs.closeTab(tabs.activeId)
      break
    case 'offset':
      tabs.activateOffset(action.delta)
      break
    case 'index':
      tabs.activateIndex(action.index)
      break
  }
}

/** Global keyboard shortcuts; the key mapping lives in shortcuts.ts. */
export function useShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const action = shortcutFor(e)
      if (action) {
        e.preventDefault()
        run(action)
        return
      }

      // Bloomberg-style: start typing anywhere and the command bar opens with that text.
      const bar = useCommandBar.getState()
      const printable = e.key.length === 1 && /[a-z0-9]/i.test(e.key)
      const modified = e.ctrlKey || e.metaKey || e.altKey
      if (printable && !modified && !bar.open && !isTyping(e.target)) {
        e.preventDefault()
        bar.show(e.key)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
