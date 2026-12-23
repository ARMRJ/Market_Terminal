import type { components } from '@/api/schema'

export type NewsItem = components['schemas']['NewsItemOut']
export type Feed = components['schemas']['FeedOut']

/** When a story is dated: by its publisher, else when we first saw it. ISO string. */
export function itemTime(item: NewsItem): string {
  return item.published_at ?? item.first_seen_at
}

/** "14:05" for today, "Dec 21" before, "Dec 21, 2025" in another year. Local time. */
export function formatNewsTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('en-CA', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  return d.toLocaleDateString('en-CA', {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  })
}

/** Full local date and time, for tooltips. */
export function formatFull(iso: string): string {
  return new Date(iso).toLocaleString('en-CA', {
    dateStyle: 'medium',
    timeStyle: 'short',
    hour12: false,
  })
}

/** Sources present in `items`, by number of stories, then name. */
export function sourceCounts(items: readonly NewsItem[]): { source: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const i of items) counts.set(i.source, (counts.get(i.source) ?? 0) + 1)
  return [...counts]
    .map(([source, count]) => ({ source, count }))
    .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source))
}

export interface FeedHealth {
  total: number
  failing: Feed[]
  /** No feed has been fetched yet (the app just started). */
  pending: boolean
  /** Most recent successful fetch of any feed, ISO. */
  lastOk: string | null
}

export function feedHealth(feeds: readonly Feed[]): FeedHealth {
  const lastOk = feeds
    .map((f) => f.last_ok_at)
    .filter((t): t is string => !!t)
    .sort()
    .at(-1)
  return {
    total: feeds.length,
    failing: feeds.filter((f) => f.error),
    pending: feeds.length > 0 && feeds.every((f) => !f.last_run_at),
    lastOk: lastOk ?? null,
  }
}

/** The search box's words as panel args (saved with the tab), and back. */
export const queryToArgs = (query: string): string[] => query.trim().split(/\s+/).filter(Boolean)
export const argsToQuery = (args: readonly string[]): string => args.join(' ')
