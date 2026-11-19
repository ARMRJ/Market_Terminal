import { create } from 'zustand'

interface CommandBarState {
  open: boolean
  /** Text to start with, e.g. the letter that was typed to open the bar. */
  initial: string
  show(initial?: string): void
  hide(): void
}

export const useCommandBar = create<CommandBarState>()((set) => ({
  open: false,
  initial: '',
  show: (initial = '') => set({ open: true, initial }),
  hide: () => set({ open: false, initial: '' }),
}))
