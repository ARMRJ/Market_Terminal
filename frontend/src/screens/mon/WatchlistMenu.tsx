import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Save, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '@/api/client'
import { cn } from '@/lib/utils'

const KEY = ['watchlists'] as const

/**
 * Named watchlists, shared by every MON panel and kept in the local store: load one into
 * this panel, save this panel's list under a name, or delete one.
 */
export function WatchlistMenu({
  symbols,
  current,
  onLoad,
}: {
  symbols: readonly string[]
  /** The list this panel was last loaded from or saved as, if any. */
  current: string | null
  onLoad(name: string, symbols: string[]): void
}) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const box = useRef<HTMLDivElement>(null)

  const lists = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const { data, error } = await api.GET('/api/watchlists')
      if (error || !data) throw new Error(errorMessage(error, 'Could not load watchlists'))
      return data
    },
    enabled: open,
  })

  const save = useMutation({
    mutationFn: async (listName: string) => {
      const { data, error } = await api.PUT('/api/watchlists/{name}', {
        params: { path: { name: listName } },
        body: { symbols: [...symbols] },
      })
      if (error || !data) throw new Error(errorMessage(error, 'Could not save'))
      return data
    },
    onSuccess: (saved) => {
      onLoad(saved.name, saved.symbols)
      setName('')
      void client.invalidateQueries({ queryKey: KEY })
    },
  })

  const remove = useMutation({
    mutationFn: async (listName: string) => {
      const { error } = await api.DELETE('/api/watchlists/{name}', {
        params: { path: { name: listName } },
      })
      if (error) throw new Error(errorMessage(error, 'Could not delete'))
    },
    onSettled: () => client.invalidateQueries({ queryKey: KEY }),
  })

  // Close when clicking elsewhere.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])

  const error = lists.error ?? save.error ?? remove.error

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title="Saved watchlists"
        className="flex h-6 items-center gap-1 rounded-sm border border-border px-2 text-2xs text-fg-muted hover:text-fg"
      >
        <span className="max-w-32 truncate">{current ?? 'Lists'}</span>
        <ChevronDown size={11} />
      </button>
      {open && (
        <div className="absolute left-0 top-7 z-50 w-64 rounded-sm border border-border-strong bg-surface shadow-xl shadow-black/40">
          <div className="max-h-60 overflow-y-auto py-1">
            {lists.data?.length === 0 && (
              <p className="px-2 py-1.5 text-2xs text-fg-subtle">No saved lists yet.</p>
            )}
            {lists.data?.map((w) => (
              <div
                key={w.name}
                className={cn(
                  'group flex items-center gap-2 px-2 py-1 hover:bg-surface-2',
                  w.name === current && 'bg-accent-muted',
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    onLoad(w.name, w.symbols)
                    setOpen(false)
                  }}
                  className="flex min-w-0 flex-1 items-baseline gap-2 text-left"
                  title={w.symbols.join(' ')}
                >
                  <span className="truncate text-2xs text-fg">{w.name}</span>
                  <span className="num shrink-0 text-2xs text-fg-subtle">{w.symbols.length}</span>
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${w.name}`}
                  title="Delete this list"
                  onClick={() => remove.mutate(w.name)}
                  className="text-fg-subtle opacity-0 hover:text-down group-hover:opacity-100"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
          <form
            className="flex items-center gap-1 border-t border-border p-1"
            onSubmit={(e) => {
              e.preventDefault()
              const n = name.trim() || current
              if (n) save.mutate(n)
            }}
          >
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation() // typing here must not open the command bar
                if (e.key === 'Escape') setOpen(false)
              }}
              maxLength={60}
              placeholder={current ? `Save as ${current}` : 'Name this list'}
              aria-label="Watchlist name"
              className="h-6 min-w-0 flex-1 rounded-sm bg-surface-2 px-1.5 text-2xs text-fg outline-none placeholder:text-fg-subtle"
            />
            <button
              type="submit"
              disabled={symbols.length === 0 || (!name.trim() && !current) || save.isPending}
              title="Save this panel's list"
              className="grid size-6 place-items-center rounded-sm text-fg-muted hover:bg-surface-3 hover:text-fg disabled:opacity-40"
            >
              <Save size={12} />
            </button>
          </form>
          {error && <p className="px-2 pb-1.5 text-2xs text-down">{error.message}</p>}
        </div>
      )}
    </div>
  )
}
