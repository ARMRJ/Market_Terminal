import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { apiGet } from './api'

interface Health {
  status: string
  version: string
}

const HEALTH_POLL_MS = 10_000

function useHealth(): Health | null | undefined {
  // undefined = first check pending, null = API unreachable
  const [health, setHealth] = useState<Health | null | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    const check = () =>
      apiGet<Health>('/health', controller.signal).then(setHealth, () => {
        if (!controller.signal.aborted) setHealth(null)
      })
    check()
    const timer = window.setInterval(check, HEALTH_POLL_MS)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [])
  return health
}

function useClock(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

const time = (d: Date, timeZone?: string) =>
  d.toLocaleTimeString('en-CA', { hour12: false, timeZone })

export function StatusBar() {
  const health = useHealth()
  const now = useClock()
  const state = health === undefined ? 'checking' : health ? 'connected' : 'offline'

  return (
    <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-border bg-bg px-3 text-2xs text-fg-subtle">
      <span className="flex items-center gap-1.5">
        <span
          className={cn(
            'size-1.5 rounded-full',
            state === 'connected' && 'bg-up',
            state === 'offline' && 'bg-down',
            state === 'checking' && 'bg-fg-subtle',
          )}
        />
        API {state}
        {health && <span className="num">v{health.version}</span>}
      </span>
      <span className="ml-auto num">
        {time(now)} <span className="text-fg-subtle/70">LOCAL</span>
      </span>
      <span className="num">
        {time(now, 'UTC')} <span className="text-fg-subtle/70">UTC</span>
      </span>
    </footer>
  )
}
