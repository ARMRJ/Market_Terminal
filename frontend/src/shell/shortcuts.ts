/**
 * Keyboard shortcut mapping, kept pure so it can be tested.
 *
 * Two sets of tab keys:
 * - Ctrl (Chrome-style): only reach the app in the desktop window. Browsers reserve
 *   Ctrl+T/W/Tab and never pass them to a page.
 * - Alt: work everywhere, including the browser during `make dev`.
 */

export type ShortcutAction =
  | { type: 'toggleCommandBar' }
  | { type: 'newTab' }
  | { type: 'closeTab' }
  | { type: 'offset'; delta: number }
  /** Tab position; -1 means the last tab. */
  | { type: 'index'; index: number }

export type KeyInput = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
>

/** Digit 1-8 jumps to that tab, 9 to the last one (as in Chrome). */
function indexForDigit(digit: number): ShortcutAction {
  return { type: 'index', index: digit === 9 ? -1 : digit - 1 }
}

function ctrlShortcut(e: KeyInput): ShortcutAction | null {
  const key = e.key.toLowerCase()
  if (key === 'k') return { type: 'toggleCommandBar' }
  if (key === 't') return { type: 'newTab' }
  if (key === 'w') return { type: 'closeTab' }
  if (e.key === 'Tab') return { type: 'offset', delta: e.shiftKey ? -1 : 1 }
  if (e.key === 'PageDown') return { type: 'offset', delta: 1 }
  if (e.key === 'PageUp') return { type: 'offset', delta: -1 }
  if (/^[1-9]$/.test(e.key)) return indexForDigit(Number(e.key))
  return null
}

// Alt can change the character produced (e.key) on some layouts, so match physical keys.
function altShortcut(e: KeyInput): ShortcutAction | null {
  if (e.code === 'KeyT') return { type: 'newTab' }
  if (e.code === 'KeyW') return { type: 'closeTab' }
  if (e.code === 'BracketLeft') return { type: 'offset', delta: -1 }
  if (e.code === 'BracketRight') return { type: 'offset', delta: 1 }
  const digit = /^Digit([1-9])$/.exec(e.code)?.[1]
  if (digit) return indexForDigit(Number(digit))
  return null
}

export function shortcutFor(e: KeyInput): ShortcutAction | null {
  const ctrl = e.ctrlKey || e.metaKey
  if (ctrl && !e.altKey) return ctrlShortcut(e)
  if (e.altKey && !ctrl && !e.shiftKey) return altShortcut(e)
  return null
}
