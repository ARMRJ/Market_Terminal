import { useEffect } from 'react'
import { useCommandBar } from './commandBarStore'
import { useTabs } from './tabsStore'

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  )
}

/**
 * Global keyboard shortcuts. Browser-style tab keys (Ctrl+T/W/Tab) only reach us in the
 * desktop window; in a regular browser during `make dev` the browser keeps them.
 */
export function useShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tabs = useTabs.getState()
      const bar = useCommandBar.getState()
      const ctrl = e.ctrlKey || e.metaKey

      const handled = (action: () => void) => {
        e.preventDefault()
        action()
      }

      if (ctrl && !e.altKey) {
        const key = e.key.toLowerCase()
        if (key === 'k') return handled(() => (bar.open ? bar.hide() : bar.show()))
        if (key === 't') return handled(tabs.newTab)
        if (key === 'w') return handled(() => tabs.closeTab(tabs.activeId))
        if (e.key === 'Tab') return handled(() => tabs.activateOffset(e.shiftKey ? -1 : 1))
        if (e.key === 'PageDown') return handled(() => tabs.activateOffset(1))
        if (e.key === 'PageUp') return handled(() => tabs.activateOffset(-1))
        if (/^[1-9]$/.test(e.key)) {
          const n = Number(e.key)
          return handled(() => tabs.activateIndex(n === 9 ? -1 : n - 1))
        }
        return
      }

      // Bloomberg-style: start typing anywhere and the command bar opens with that text.
      const printable = e.key.length === 1 && /[a-z0-9]/i.test(e.key)
      if (printable && !e.altKey && !bar.open && !isTyping(e.target)) {
        handled(() => bar.show(e.key))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
