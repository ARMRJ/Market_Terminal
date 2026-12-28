import { arrayMove } from '@dnd-kit/sortable'
import { create } from 'zustand'

/**
 * Tabs and their workspaces. Kept serializable (plain data, `version` field) so
 * phase 5 can persist it through the backend and migrate old saves.
 */

/** A screen's own saved settings (G's range, GP's indicators and drawings, ...). */
export type PanelState = Record<string, unknown>

export interface Panel {
  id: string
  mnemonic: string
  args: string[]
  state?: PanelState
}

export interface Tab {
  id: string
  /** Set when the user renames the tab; otherwise the label follows its panels. */
  customTitle: string | null
  panels: Panel[]
}

export interface TabsData {
  version: 1
  tabs: Tab[]
  activeId: string
}

interface TabsActions {
  newTab(): void
  closeTab(id: string): void
  activate(id: string): void
  /** Move the selection by `delta` tabs, wrapping around (Ctrl+Tab / Ctrl+Shift+Tab). */
  activateOffset(delta: number): void
  /** Select by position; -1 selects the last tab (Ctrl+9). */
  activateIndex(index: number): void
  rename(id: string, title: string): void
  move(id: string, overId: string): void
  /** Add a panel beside the active tab's others. */
  openPanel(mnemonic: string, args: string[]): void
  /** Put a new panel in place of `panelId`, dropping that panel's settings. */
  replacePanel(panelId: string, mnemonic: string, args: string[]): void
  closePanel(panelId: string): void
  setPanelArgs(panelId: string, args: string[]): void
  /** Merge `patch` into a panel's saved settings. */
  setPanelState(panelId: string, patch: PanelState): void
}

let counter = 0
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`

const blankTab = (): Tab => ({ id: newId('tab'), customTitle: null, panels: [] })

export function initialTabs(): TabsData {
  const tab = blankTab()
  return { version: 1, tabs: [tab], activeId: tab.id }
}

/** A panel's securities for headers and tabs: the first few, then "+N" so long lists stay short. */
export function shortArgs(args: readonly string[], max = 3): string {
  if (args.length <= max) return args.join(' ')
  return `${args.slice(0, max).join(' ')} +${args.length - max}`
}

export function tabLabel(tab: Tab): string {
  if (tab.customTitle) return tab.customTitle
  if (tab.panels.length === 0) return 'New tab'
  return tab.panels
    .map((p) => [shortArgs(p.args), p.mnemonic].filter(Boolean).join(' '))
    .join(' · ')
}

export const useTabs = create<TabsData & TabsActions>()((set, get) => ({
  ...initialTabs(),

  newTab() {
    const tab = blankTab()
    set((s) => ({ tabs: [...s.tabs, tab], activeId: tab.id }))
  },

  closeTab(id) {
    const { tabs, activeId } = get()
    const index = tabs.findIndex((t) => t.id === id)
    if (index < 0) return
    if (tabs.length === 1) {
      // Closing the last tab leaves a fresh one rather than an empty window.
      set(initialTabs())
      return
    }
    const remaining = tabs.filter((t) => t.id !== id)
    // Like Chrome: closing the active tab selects its right neighbour, else its left.
    const next = id === activeId ? (remaining[index] ?? remaining[index - 1]) : undefined
    set({ tabs: remaining, activeId: next ? next.id : activeId })
  },

  activate(id) {
    if (get().tabs.some((t) => t.id === id)) set({ activeId: id })
  },

  activateOffset(delta) {
    const { tabs, activeId } = get()
    const index = tabs.findIndex((t) => t.id === activeId)
    const target = tabs[(index + delta + tabs.length) % tabs.length]
    if (target) set({ activeId: target.id })
  },

  activateIndex(index) {
    const { tabs } = get()
    const target = index === -1 ? tabs.at(-1) : tabs[index]
    if (target) set({ activeId: target.id })
  },

  rename(id, title) {
    const trimmed = title.trim()
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id ? { ...t, customTitle: trimmed || null } : t)),
    }))
  },

  move(id, overId) {
    const { tabs } = get()
    const from = tabs.findIndex((t) => t.id === id)
    const to = tabs.findIndex((t) => t.id === overId)
    if (from < 0 || to < 0 || from === to) return
    set({ tabs: arrayMove(tabs, from, to) })
  },

  openPanel(mnemonic, args) {
    const panel: Panel = { id: newId('panel'), mnemonic, args }
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === s.activeId ? { ...t, panels: [...t.panels, panel] } : t)),
    }))
  },

  replacePanel(panelId, mnemonic, args) {
    // A new id, so the screen starts afresh even if the function is the same.
    const panel: Panel = { id: newId('panel'), mnemonic, args }
    set((s) => ({
      tabs: s.tabs.map((t) => ({
        ...t,
        panels: t.panels.map((p) => (p.id === panelId ? panel : p)),
      })),
    }))
  },

  setPanelArgs(panelId, args) {
    set((s) => ({
      tabs: s.tabs.map((t) => ({
        ...t,
        panels: t.panels.map((p) => (p.id === panelId ? { ...p, args } : p)),
      })),
    }))
  },

  setPanelState(panelId, patch) {
    set((s) => ({
      tabs: s.tabs.map((t) => ({
        ...t,
        panels: t.panels.map((p) =>
          p.id === panelId ? { ...p, state: { ...p.state, ...patch } } : p,
        ),
      })),
    }))
  },

  closePanel(panelId) {
    set((s) => ({
      tabs: s.tabs.map((t) => ({ ...t, panels: t.panels.filter((p) => p.id !== panelId) })),
    }))
  },
}))
