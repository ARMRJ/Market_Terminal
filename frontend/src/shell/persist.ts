/**
 * Saving and restoring the workspace (tabs, panels, each panel's settings) through the
 * backend. The saved document is ours; `version` lets later versions migrate old saves.
 * Pure parts here are tested; the hook that wires them to the API is in useWorkspaceSync.
 */
import type { Panel, PanelState, Tab, TabsData } from './tabsStore'

export const WORKSPACE_VERSION = 1

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isString = (v: unknown): v is string => typeof v === 'string'

/**
 * For tabs saved before W replaced MON, and nothing else: MON itself is gone. The saved list a panel was showing is now the sheet of that name; `adopt`
 * tells W to add the panel's own symbols to it, which MON kept apart from the saved list.
 */
function monToW(id: string, args: string[], state: PanelState | undefined): Panel {
  const { list, ...rest } = state ?? {}
  return {
    id,
    mnemonic: 'W',
    args,
    state: { ...rest, ...(isString(list) && list ? { sheet: list } : {}), adopt: true },
  }
}

function restorePanel(raw: unknown): Panel | null {
  if (!isObject(raw) || !isString(raw.id) || !isString(raw.mnemonic)) return null
  const args = Array.isArray(raw.args) ? raw.args.filter(isString) : []
  const state = isObject(raw.state) ? (raw.state as PanelState) : undefined
  if (raw.mnemonic === 'MON') return monToW(raw.id, args, state)
  return { id: raw.id, mnemonic: raw.mnemonic, args, ...(state ? { state } : {}) }
}

function restoreTab(raw: unknown): Tab | null {
  if (!isObject(raw) || !isString(raw.id)) return null
  const panels = Array.isArray(raw.panels)
    ? raw.panels.map(restorePanel).filter((p): p is Panel => p !== null)
    : []
  return {
    id: raw.id,
    customTitle: isString(raw.customTitle) && raw.customTitle ? raw.customTitle : null,
    panels,
  }
}

/**
 * Tabs from a saved document, or null if it can't be used (unknown version, no tabs).
 * Damaged tabs or panels are dropped rather than failing the whole restore.
 */
export function restoreTabs(version: number, data: unknown): TabsData | null {
  if (version !== WORKSPACE_VERSION || !isObject(data) || !Array.isArray(data.tabs)) return null
  const tabs = data.tabs.map(restoreTab).filter((t): t is Tab => t !== null)
  const first = tabs[0]
  if (!first) return null
  const activeId =
    isString(data.activeId) && tabs.some((t) => t.id === data.activeId) ? data.activeId : first.id
  return { version: 1, tabs, activeId }
}

/** What gets saved: the data part of the store, without its actions. */
export function snapshot(state: TabsData): TabsData {
  return { version: state.version, tabs: state.tabs, activeId: state.activeId }
}
