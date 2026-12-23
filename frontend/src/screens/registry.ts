import type { ComponentType } from 'react'
import type { PanelState } from '@/shell/tabsStore'

/**
 * Every terminal function (MON, G, ...) registers itself here. The command bar
 * and workspace only read the registry, so adding a screen touches nothing else.
 */

export interface ScreenProps {
  args: string[]
  /** Replace this panel's arguments (e.g. MON's symbol list); saved with the tab. */
  setArgs(args: string[]): void
  /** This panel's saved settings, restored with the tab (see `usePanelValue`). */
  state: PanelState
  /** Merge settings into `state`; they are saved with the workspace. */
  setState(patch: PanelState): void
  /** Open another function in the same tab, e.g. G from a MON row. */
  openPanel(mnemonic: string, args: string[]): void
}

export interface ScreenDef {
  /** What the user types, e.g. "MON". Upper case. */
  mnemonic: string
  title: string
  description: string
  component: ComponentType<ScreenProps>
  /**
   * What tickers typed alone in the command bar do to an open panel of this screen:
   * replace its securities (G, GP; the default) or add to them (MON's list).
   */
  argsMode?: 'replace' | 'append'
}

const screens = new Map<string, ScreenDef>()

export function registerScreen(def: ScreenDef): void {
  screens.set(def.mnemonic.toUpperCase(), def)
}

export function getScreen(mnemonic: string): ScreenDef | undefined {
  return screens.get(mnemonic.toUpperCase())
}

export function listScreens(): ScreenDef[] {
  return [...screens.values()].sort((a, b) => a.mnemonic.localeCompare(b.mnemonic))
}
