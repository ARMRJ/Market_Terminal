import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api } from '@/api/client'
import { cn } from '@/lib/utils'

const HEALTH_POLL_MS = 10_000

function useHealth() {
  return useQuery({
    queryKey: ['health'],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/health', { signal })
      if (error || !data) throw new Error('API unreachable')
      return data
    },
    refetchInterval: HEALTH_POLL_MS,
    retry: false,
  })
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
  const { data: health, isPending, isError } = useHealth()
  const now = useClock()
  const state = isPending ? 'checking' : isError ? 'offline' : 'connected'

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
        {health && !isError && <span className="num">v{health.version}</span>}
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
