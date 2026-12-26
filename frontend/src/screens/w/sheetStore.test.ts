import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { newSheet, removeRow, symbolsOf } from './sheet'
import { useSheets } from './sheetStore'

// The API client keeps the `fetch` and `Request` it finds when it is imported.
const net = vi.hoisted(() => {
  const state = { failing: false, sheets: new Map<string, string[]>(), log: [] as string[] }
  const NodeRequest = globalThis.Request
  globalThis.Request = class extends NodeRequest {
    constructor(input: RequestInfo | URL, { signal: _, ...init }: RequestInit = {}) {
      super(typeof input === 'string' ? new URL(input, 'http://test') : input, init)
    }
  }
  globalThis.fetch = async (input) => {
    const request = input as Request
    const [, , , name = '', action] = new URL(request.url).pathname.split('/')
    if (request.method === 'GET') return new Response('[]')
    state.log.push([request.method, name, action].filter(Boolean).join(' '))
    if (state.failing) return new Response('{"detail":"Disk full"}', { status: 500 })
    if (request.method === 'PUT') state.sheets.set(name, (await request.json()).symbols)
    if (request.method === 'DELETE') state.sheets.delete(name)
    if (request.method === 'POST') {
      const found = state.sheets.get(name)
      if (!found) return new Response('{"detail":"No worksheet"}', { status: 404 })
      state.sheets.delete(name)
      state.sheets.set((await request.json()).name, found)
    }
    return request.method === 'PUT' ? new Response('{}') : new Response(null, { status: 204 })
  }
  return state
})

vi.mock('@/shell/api', () => ({ sessionToken: async () => '', TOKEN_HEADER: 'X-MT-Token' }))

const store = () => useSheets.getState()
const names = () => store().sheets.map((s) => s.name)
/** Let the save delay pass and the queued calls finish. */
const settle = (ms = 700) => vi.advanceTimersByTimeAsync(ms)
const dropFirst = () => store().edit('A', (s) => removeRow(s, s.rows[0]?.id ?? ''))

beforeEach(async () => {
  vi.useFakeTimers()
  net.failing = false
  net.sheets.clear()
  useSheets.setState({ status: 'idle', sheets: [], undoable: {}, error: null })
  await store().load()
  store().add('A', newSheet(['AAA', 'BBB']))
  await settle()
  net.log.length = 0
})

afterEach(async () => {
  await settle(20_000)
  vi.useRealTimers()
})

it('saves once after a burst of changes', async () => {
  dropFirst()
  dropFirst()
  await settle()
  expect(net.log).toEqual(['PUT A'])
  expect(net.sheets.get('A')).toEqual([])
})

it('says so when a save fails, and tries again', async () => {
  net.failing = true
  dropFirst()
  await settle()
  expect(store().error).toBe('Disk full')
  net.failing = false
  await settle(6_000)
  expect(net.sheets.get('A')).toEqual(['BBB'])
  expect(store().error).toBeNull()
})

it('a rename carries changes that were not saved yet', async () => {
  dropFirst()
  expect(store().rename('A', ' B ')).toBe(true)
  await settle()
  expect([...net.sheets]).toEqual([['B', ['BBB']]])
  expect(names()).toEqual(['B'])
})

it('a sheet renamed at once is saved under its new name only', async () => {
  store().add('New', newSheet(['CCC']))
  store().rename('New', 'Ideas')
  await settle()
  expect([...net.sheets.keys()]).toEqual(['A', 'Ideas'])
})

it('refuses empty and taken names', () => {
  store().add('B', newSheet())
  expect(store().rename('A', 'B')).toBe(false)
  expect(store().rename('A', '  ')).toBe(false)
  expect(names()).toEqual(['A', 'B'])
})

it('a deleted sheet is not brought back by a pending save', async () => {
  dropFirst()
  store().remove('A')
  await settle()
  expect(net.log).toEqual(['DELETE A'])
  expect(net.sheets.size).toBe(0)
})

it('undo goes back step by step, and saves', async () => {
  const symbols = () => symbolsOf(store().sheets[0]?.sheet ?? newSheet())
  dropFirst()
  dropFirst()
  store().undo('A')
  expect(symbols()).toEqual(['BBB'])
  store().undo('A')
  store().undo('A') // nothing left
  expect(symbols()).toEqual(['AAA', 'BBB'])
  await settle()
  expect(net.sheets.get('A')).toEqual(['AAA', 'BBB'])
})
