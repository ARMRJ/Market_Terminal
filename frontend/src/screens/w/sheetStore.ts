/**
 * The worksheets, shared by every W panel. Loaded once, edited in memory, and saved through
 * the backend shortly after each change. API calls run one at a time and in order, so a
 * save can't overtake a rename or bring back a deleted sheet.
 */
import { create } from 'zustand'
import { api, errorMessage } from '@/api/client'
import { readSheet, SHEET_VERSION, type Sheet, symbolsOf } from './sheet'

const SAVE_DELAY_MS = 600
const RETRY_MS = 5_000
const UNDO_STEPS = 50

export interface NamedSheet {
  name: string
  /** Null if a newer version of the app saved it: shown as such, never overwritten. */
  sheet: Sheet | null
}

interface SheetsState {
  status: 'idle' | 'loading' | 'ready' | 'failed'
  sheets: NamedSheet[]
  /** Earlier states of each sheet, by name, oldest first. */
  undoable: Record<string, Sheet[]>
  /** Why the last load or save failed; saving is retried. */
  error: string | null
  load(): Promise<void>
  edit(name: string, change: (sheet: Sheet) => Sheet): void
  undo(name: string): void
  add(name: string, sheet: Sheet): void
  /** False if the name is empty or taken. */
  rename(name: string, newName: string): boolean
  remove(name: string): void
  reorder(names: string[]): void
}

let queue: Promise<void> = Promise.resolve()
const unsaved = new Set<string>()
let timer: ReturnType<typeof setTimeout> | undefined

export const useSheets = create<SheetsState>()((set, get) => {
  const fail = (e: unknown) => set({ error: errorMessage(e, 'Could not save the worksheet') })
  const enqueue = (task: () => Promise<void>) => {
    queue = queue.then(task).catch(fail)
  }

  const put = async (name: string, keepalive = false) => {
    const sheet = get().sheets.find((s) => s.name === name)?.sheet
    if (!sheet) return
    unsaved.delete(name)
    try {
      const { error } = await api.PUT('/api/worksheets/{name}', {
        params: { path: { name } },
        body: {
          version: SHEET_VERSION,
          data: sheet as unknown as Record<string, unknown>,
          symbols: symbolsOf(sheet),
        },
        keepalive,
      })
      if (error) throw new Error(errorMessage(error, 'Could not save the worksheet'))
      set({ error: null })
    } catch (e) {
      // Keep it for the next try, unless it was renamed or deleted meanwhile.
      if (get().sheets.some((s) => s.name === name)) unsaved.add(name)
      fail(e)
      schedule(RETRY_MS)
    }
  }

  const flush = (keepalive = false) => {
    clearTimeout(timer)
    for (const name of [...unsaved]) {
      if (keepalive) void put(name, true)
      else enqueue(() => put(name))
    }
  }
  const schedule = (delay = SAVE_DELAY_MS) => {
    clearTimeout(timer)
    timer = setTimeout(flush, delay)
  }
  window.addEventListener('pagehide', () => flush(true))

  const replace = (name: string, sheet: Sheet, undoable: Sheet[]) => {
    set((s) => ({
      sheets: s.sheets.map((x) => (x.name === name ? { name, sheet } : x)),
      undoable: { ...s.undoable, [name]: undoable },
    }))
    unsaved.add(name)
    schedule()
  }

  return {
    status: 'idle',
    sheets: [],
    undoable: {},
    error: null,

    async load() {
      if (get().status === 'loading' || get().status === 'ready') return
      set({ status: 'loading' })
      try {
        const { data, error } = await api.GET('/api/worksheets')
        if (error || !data) throw new Error(errorMessage(error, 'Could not load worksheets'))
        const sheets = data.map((w) => ({ name: w.name, sheet: readSheet(w.version, w.data) }))
        set({ status: 'ready', sheets, error: null })
      } catch (e) {
        set({ status: 'failed', error: errorMessage(e, 'Could not load worksheets') })
      }
    },

    edit(name, change) {
      const sheet = get().sheets.find((s) => s.name === name)?.sheet
      if (!sheet) return
      const next = change(sheet)
      if (next === sheet) return
      replace(name, next, [...(get().undoable[name] ?? []), sheet].slice(-UNDO_STEPS))
    },

    undo(name) {
      const steps = get().undoable[name] ?? []
      const last = steps.at(-1)
      if (last) replace(name, last, steps.slice(0, -1))
    },

    add(name, sheet) {
      set((s) => ({ sheets: [...s.sheets, { name, sheet }] }))
      unsaved.add(name)
      flush()
    },

    rename(name, newName) {
      const clean = newName.trim().slice(0, 60)
      if (clean === name) return true
      if (!clean || get().sheets.some((s) => s.name === clean)) return false
      // Edits not saved yet follow, under the new name, after the rename.
      if (unsaved.delete(name)) unsaved.add(clean)
      set((s) => {
        const { [name]: steps = [], ...others } = s.undoable
        return {
          sheets: s.sheets.map((x) => (x.name === name ? { ...x, name: clean } : x)),
          undoable: { ...others, [clean]: steps },
        }
      })
      enqueue(async () => {
        const { error, response } = await api.POST('/api/worksheets/{name}/rename', {
          params: { path: { name } },
          body: { name: clean },
        })
        if (response.status === 404) {
          // Renamed before it was ever saved: save it under the new name.
          unsaved.add(clean)
          schedule()
        } else if (error) throw new Error(errorMessage(error, 'Could not rename the worksheet'))
      })
      if (unsaved.has(clean)) schedule()
      return true
    },

    remove(name) {
      unsaved.delete(name)
      set((s) => {
        const { [name]: _, ...undoable } = s.undoable
        return { sheets: s.sheets.filter((x) => x.name !== name), undoable }
      })
      enqueue(async () => {
        const { error, response } = await api.DELETE('/api/worksheets/{name}', {
          params: { path: { name } },
        })
        if (error && response.status !== 404) {
          throw new Error(errorMessage(error, 'Could not delete the worksheet'))
        }
      })
    },

    reorder(names) {
      set((s) => ({
        sheets: names.flatMap((n) => s.sheets.find((x) => x.name === n) ?? []),
      }))
      enqueue(async () => {
        const { error } = await api.PUT('/api/worksheet-order', { body: { names } })
        if (error) throw new Error(errorMessage(error, 'Could not reorder the worksheets'))
      })
    },
  }
})
