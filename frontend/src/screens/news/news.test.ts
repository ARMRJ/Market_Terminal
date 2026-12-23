import {
  type Feed,
  feedHealth,
  formatNewsTime,
  itemTime,
  type NewsItem,
  queryToArgs,
  sourceCounts,
} from './news'

const item = (over: Partial<NewsItem>): NewsItem => ({
  id: 'x',
  title: 'T',
  link: 'https://example.com',
  source: 'WSJ',
  summary: '',
  published_at: null,
  first_seen_at: '2026-12-22T10:00:00Z',
  ...over,
})

const feed = (over: Partial<Feed>): Feed => ({
  url: 'https://a.example/rss',
  name: 'A',
  last_ok_at: null,
  last_run_at: null,
  items: 0,
  error: null,
  ...over,
})

describe('itemTime', () => {
  it('prefers the publication time, else first seen', () => {
    expect(itemTime(item({ published_at: '2026-12-22T09:00:00Z' }))).toBe('2026-12-22T09:00:00Z')
    expect(itemTime(item({}))).toBe('2026-12-22T10:00:00Z')
  })
})

describe('formatNewsTime', () => {
  const now = new Date(2026, 11, 22, 15, 0)
  it('shows the time for today', () => {
    expect(formatNewsTime(new Date(2026, 11, 22, 9, 5).toISOString(), now)).toBe('09:05')
  })
  it('shows the date for earlier days, with the year only if different', () => {
    expect(formatNewsTime(new Date(2026, 11, 21, 9, 5).toISOString(), now)).toBe('Dec 21')
    expect(formatNewsTime(new Date(2025, 11, 21, 9, 5).toISOString(), now)).toBe('Dec 21, 2025')
  })
})

describe('sourceCounts', () => {
  it('counts stories per source, most first', () => {
    const items = [item({ source: 'B' }), item({ source: 'A' }), item({ source: 'B' })]
    expect(sourceCounts(items)).toEqual([
      { source: 'B', count: 2 },
      { source: 'A', count: 1 },
    ])
  })
})

describe('feedHealth', () => {
  it('reports failing feeds and the latest good fetch', () => {
    const health = feedHealth([
      feed({ last_run_at: 't', last_ok_at: '2026-12-22T10:00:00Z' }),
      feed({ last_run_at: 't', last_ok_at: '2026-12-22T11:00:00Z' }),
      feed({ last_run_at: 't', error: 'HTTPStatusError: 403' }),
    ])
    expect(health.total).toBe(3)
    expect(health.failing).toHaveLength(1)
    expect(health.lastOk).toBe('2026-12-22T11:00:00Z')
    expect(health.pending).toBe(false)
  })
  it('is pending until the first fetch', () => {
    expect(feedHealth([feed({})]).pending).toBe(true)
    expect(feedHealth([]).pending).toBe(false)
  })
})

describe('queryToArgs', () => {
  it('splits words and drops blanks', () => {
    expect(queryToArgs('  fed  rates ')).toEqual(['fed', 'rates'])
    expect(queryToArgs('   ')).toEqual([])
  })
})
