import type { ScreenProps } from './registry'

/** True if `saved` has the same basic shape as `fallback` (so old or odd saves are ignored). */
export function sameShape<T>(saved: unknown, fallback: T): saved is T {
  if (saved === undefined || saved === null) return false
  if (Array.isArray(fallback)) return Array.isArray(saved)
  return typeof saved === typeof fallback && Array.isArray(saved) === false
}

/**
 * One saved setting of a panel, like `useState` but kept in the panel's state so it is
 * restored with the workspace. Saved values of the wrong shape fall back to `initial`.
 */
export function usePanelValue<T>(
  { state, setState }: Pick<ScreenProps, 'state' | 'setState'>,
  key: string,
  initial: T,
): [T, (value: T) => void] {
  const saved = state[key]
  const value = sameShape(saved, initial) ? saved : initial
  return [value, (next: T) => setState({ [key]: next })]
}
