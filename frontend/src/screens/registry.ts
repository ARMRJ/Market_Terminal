import type { ComponentType } from 'react'
import type { PanelState } from '@/shell/tabsStore'

/**
 * Every terminal function (W, G, ...) registers itself here. The command bar
 * and workspace only read the registry, so adding a screen touches nothing else.
 */

export interface ScreenProps {
  args: string[]
  /** Replace this panel's arguments (e.g. W's symbol list); saved with the tab. */
  setArgs(args: string[]): void
  /** This panel's saved settings, restored with the tab (see `usePanelValue`). */
  state: PanelState
  /** Merge settings into `state`; they are saved with the workspace. */
  setState(patch: PanelState): void
  /** Open another function in the same tab, e.g. G from a W row. */
  openPanel(mnemonic: string, args: string[]): void
}

export interface ScreenDef {
  /** What the user types, e.g. "GP". Upper case. */
  mnemonic: string
  /** Older names that still open this screen, e.g. MON for W. */
  aliases?: string[]
  title: string
  description: string
  component: ComponentType<ScreenProps>
  /**
   * What tickers typed alone in the command bar do to an open panel of this screen:
   * replace its securities (G, GP; the default) or add to them (W's sheet).
   */
  argsMode?: 'replace' | 'append'
}

const screens = new Map<string, ScreenDef>()
const aliases = new Map<string, ScreenDef>()

export function registerScreen(def: ScreenDef): void {
  screens.set(def.mnemonic.toUpperCase(), def)
  for (const alias of def.aliases ?? []) aliases.set(alias.toUpperCase(), def)
}

export function getScreen(mnemonic: string): ScreenDef | undefined {
  const key = mnemonic.toUpperCase()
  return screens.get(key) ?? aliases.get(key)
}

/** Every function the user can type; an alias is listed under its own name. */
export function listScreens(): ScreenDef[] {
  const old = [...aliases].map(([mnemonic, def]) => ({
    ...def,
    mnemonic,
    description: `Now ${def.mnemonic}`,
  }))
  return [...screens.values(), ...old].sort((a, b) => a.mnemonic.localeCompare(b.mnemonic))
}
