import { useEffect } from 'react'
import { api } from '@/api/client'
import { restoreTabs, snapshot, WORKSPACE_VERSION } from './persist'
import { useTabs } from './tabsStore'

const SAVE_DELAY_MS = 600
const LOAD_RETRIES = 10
const LOAD_RETRY_MS = 1_000

/**
 * Restore the workspace from the backend at startup, then save it shortly after every
 * change, and once more when the window closes. Nothing is saved until the load has
 * succeeded, so a slow or failed start never overwrites a good save with a blank one.
 */
export function useWorkspaceSync() {
  useEffect(() => {
    let cancelled = false
    let unsubscribe: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastSaved = ''

    const save = (keepalive = false) => {
      clearTimeout(timer)
      const data = snapshot(useTabs.getState())
      const json = JSON.stringify(data)
      if (json === lastSaved) return
      lastSaved = json
      void api
        .PUT('/api/workspace', {
          body: { version: WORKSPACE_VERSION, data: data as unknown as Record<string, unknown> },
          keepalive,
        })
        .then(({ error }) => {
          if (error) lastSaved = '' // try again on the next change
        })
    }
    const flush = () => save(true)

    const load = async () => {
      for (let attempt = 0; attempt < LOAD_RETRIES && !cancelled; attempt++) {
        try {
          const { data, error } = await api.GET('/api/workspace')
          if (!error) {
            const restored = data ? restoreTabs(data.version, data.data) : null
            if (restored && !cancelled) useTabs.setState(restored)
            return true
          }
        } catch {
          // backend still starting: retry
        }
        await new Promise((r) => setTimeout(r, LOAD_RETRY_MS))
      }
      return false
    }

    void load().then((ok) => {
      if (!ok || cancelled) return
      lastSaved = JSON.stringify(snapshot(useTabs.getState()))
      unsubscribe = useTabs.subscribe(() => {
        clearTimeout(timer)
        timer = setTimeout(save, SAVE_DELAY_MS)
      })
      window.addEventListener('pagehide', flush)
    })

    return () => {
      cancelled = true
      unsubscribe?.()
      clearTimeout(timer)
      window.removeEventListener('pagehide', flush)
    }
  }, [])
}
