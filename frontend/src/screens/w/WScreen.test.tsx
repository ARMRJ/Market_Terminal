import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionToken } from '@/shell/api'
import { useCommandBar } from '@/shell/commandBarStore'
import { useTabs } from '@/shell/tabsStore'
import { useShortcuts } from '@/shell/useShortcuts'
import { Workspace } from '@/shell/Workspace'
import type { SecurityRow, Sheet } from './sheet'
import { useSheets } from './sheetStore'
import './WScreen'

// The API client keeps the `fetch` and `Request` it finds when it is imported, so these are in
// place before that. Node's Request also needs full URLs, and its own kind of signal.
const net = vi.hoisted(() => {
  const handler = { current: async (_: Request): Promise<Response> => new Response('[]') }
  const NodeRequest = globalThis.Request
  globalThis.Request = class extends NodeRequest {
    constructor(input: RequestInfo | URL, { signal: _, ...init }: RequestInit = {}) {
      super(typeof input === 'string' ? new URL(input, 'http://test') : input, init)
    }
  }
  globalThis.fetch = (input, init) => handler.current(new Request(input, init))
  return handler
})

const PRICES: Record<string, number> = { AAA: 10, BBB: 30, CCC: 20 }

const quote = (symbol: string) => ({
  symbol,
  id: `EQ:${symbol}`,
  title: `${symbol} Inc`,
  kind: 'bars',
  unit: '',
  currency: 'USD',
  last: PRICES[symbol] ?? null,
  change: 1,
  change_pct: 5,
  volume: 1000,
  date: '2026-12-24',
  prev_date: null,
  as_of: null,
  sources: ['Test'],
  error: null,
})

// Narrow columns: without layout the grid only draws the first few hundred pixels.
const SHEET: Sheet = {
  columns: [
    { id: 'last', kind: 'field', field: 'last', header: 'Last', width: 50 },
    { id: 'qty', kind: 'input', header: 'Qty', format: 'auto', width: 50 },
    {
      id: 'val',
      kind: 'formula',
      header: 'Val',
      format: '2',
      formula: '=[last]*[qty]',
      width: 50,
    },
  ],
  rows: [
    { id: 'a', kind: 'security', symbol: 'AAA', cells: { qty: '5' } },
    { id: 'g', kind: 'group', label: 'Banks', collapsed: false },
    { id: 'b', kind: 'security', symbol: 'BBB', cells: { qty: '2' } },
  ],
}

type Saved = { name: string; version: number; data: unknown }
let saved: Saved[]
let calls: string[]

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

/** A small stand-in for the backend. */
async function backend(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const [, , resource = '', rawName = '', action] = url.pathname.split('/')
  const name = decodeURIComponent(rawName)
  if (resource === 'quotes') return json(url.searchParams.getAll('ids').map(quote))
  if (resource !== 'worksheets') return json([])
  if (request.method !== 'GET') calls.push(`${request.method} ${name}${action ? ` ${action}` : ''}`)
  if (request.method === 'PUT') {
    const body = await request.json()
    const sheet = { name, version: body.version, data: body.data }
    saved = [...saved.filter((s) => s.name !== name), sheet]
    return json(sheet)
  }
  if (request.method === 'POST') {
    const body = await request.json()
    saved = saved.map((s) => (s.name === name ? { ...s, name: body.name } : s))
    return new Response(null, { status: 204 })
  }
  if (request.method === 'DELETE') {
    saved = saved.filter((s) => s.name !== name)
    return new Response(null, { status: 204 })
  }
  return json(saved)
}

function Shell() {
  useShortcuts()
  return <Workspace />
}

const user = userEvent.setup()
const panel = () => useTabs.getState().tabs.flatMap((t) => t.panels)[0]
const sheetNamed = (name: string) =>
  useSheets.getState().sheets.find((s) => s.name === name)?.sheet as Sheet
const symbols = (name: string) =>
  sheetNamed(name).rows.flatMap((r) => (r.kind === 'security' ? [r.symbol] : []))

/** The cell of a row (by its id) and column. */
const cell = (rowId: string, columnId: string) => {
  const found = document.querySelector<HTMLElement>(`[row-id="${rowId}"] [col-id="${columnId}"]`)
  if (!found) throw new Error(`No cell ${rowId}/${columnId}`)
  return found
}

function open(mnemonic: string, args: string[] = [], state?: Record<string, unknown>) {
  useTabs.getState().openPanel(mnemonic, args)
  const id = panel()?.id
  if (id && state) useTabs.getState().setPanelState(id, state)
  render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>
        <Shell />
      </QueryClientProvider>
    </StrictMode>,
  )
}

// The first API call waits a while for the desktop window's bridge.
beforeAll(async () => {
  await sessionToken()
})

beforeEach(() => {
  saved = [{ name: 'Tech', version: 1, data: SHEET }]
  calls = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  Element.prototype.scrollIntoView = () => {}
  // jsdom has no layout; give the grid room to draw its columns.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  net.current = backend
  useSheets.setState({ status: 'idle', sheets: [], undoable: {}, error: null })
  useTabs.setState({ tabs: [{ id: 't', customTitle: null, panels: [] }], activeId: 't' })
  useCommandBar.getState().hide()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('which sheet opens', () => {
  it('MON opens W on the first sheet and lists its symbols in the header', async () => {
    open('MON')
    await waitFor(() => expect(cell('a', 'last')).toHaveTextContent('10'))
    expect(panel()?.mnemonic).toBe('W')
    expect(panel()?.args).toEqual(['AAA', 'BBB'])
    expect(symbols('Tech')).toEqual(['AAA', 'BBB'])
    expect(calls).toEqual([]) // looking at a sheet doesn't change it
  })

  it('securities typed with the function get one new sheet', async () => {
    open('W', ['CCC'])
    await waitFor(() => expect(calls).toEqual(['PUT Sheet']))
    expect(symbols('Sheet')).toEqual(['CCC'])
    expect(symbols('Tech')).toEqual(['AAA', 'BBB'])
  })

  it('a MON panel adds what it had to its saved list', async () => {
    saved = [{ name: 'Tech', version: 0, data: { symbols: ['AAA', 'BBB'] } }]
    open('W', ['BBB', 'CCC'], { sheet: 'Tech', adopt: true })
    await waitFor(() => expect(symbols('Tech')).toEqual(['AAA', 'BBB', 'CCC']))
    await waitFor(() => expect(panel()?.args).toEqual(['AAA', 'BBB', 'CCC']))
  })

  it('an empty store gets a first sheet', async () => {
    saved = []
    open('W')
    await screen.findByRole('tab', { name: /Sheet/ })
    expect(useSheets.getState().sheets.map((s) => s.name)).toEqual(['Sheet'])
  })
})

describe('editing', () => {
  beforeEach(async () => {
    open('W')
    await waitFor(() => expect(cell('a', 'val')).toHaveTextContent('50.00'))
  })

  it('typing replaces a cell, updates formulas, saves, and skips the command bar', async () => {
    await user.click(cell('a', 'qty'))
    await user.keyboard('7')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(cell('a', 'qty')).toHaveTextContent('7'))
    expect(cell('a', 'val')).toHaveTextContent('70.00')
    expect(useCommandBar.getState().open).toBe(false)
    await waitFor(() => expect(calls).toEqual(['PUT Tech']), { timeout: 2000 })
  })

  it('a double-click edits the formula, not its result', async () => {
    await user.dblClick(cell('a', 'val'))
    const input = await screen.findByLabelText('Cell')
    expect(input).toHaveValue('=B*C')
    await user.clear(input)
    await user.type(input, '=B*100{Enter}')
    await waitFor(() => expect(cell('a', 'val')).toHaveTextContent('1,000.00'))
    expect(cell('b', 'val')).toHaveTextContent('60.00') // only this row
  })

  it('Escape leaves the cell alone', async () => {
    await user.dblClick(cell('a', 'qty'))
    await user.type(await screen.findByLabelText('Cell'), '99{Escape}')
    await waitFor(() => expect(screen.queryByLabelText('Cell')).toBeNull())
    expect((sheetNamed('Tech').rows[0] as SecurityRow).cells.qty).toBe('5')
  })

  it('Delete clears a cell and Ctrl+Z brings it back', async () => {
    await user.click(cell('a', 'qty'))
    await user.keyboard('{Delete}')
    await waitFor(() => expect(cell('a', 'val')).toHaveTextContent(/^$/))
    await user.keyboard('{Control>}z{/Control}')
    await waitFor(() => expect(cell('a', 'val')).toHaveTextContent('50.00'))
  })

  it('letters on a live cell open the command bar, and Enter opens G', async () => {
    await user.click(cell('a', 'last'))
    await user.keyboard('g')
    expect(useCommandBar.getState().open).toBe(true)
    useCommandBar.getState().hide()
    await user.keyboard('{Enter}')
    expect(useTabs.getState().tabs[0]?.panels[1]).toMatchObject({ mnemonic: 'G', args: ['AAA'] })
  })

  it('tickers can be added in the box, changed in the header, and removed', async () => {
    await user.type(screen.getByLabelText('Add tickers'), 'ccc{Enter}')
    await waitFor(() => expect(panel()?.args).toEqual(['AAA', 'BBB', 'CCC']))
    useTabs.getState().setPanelArgs(panel()?.id ?? '', ['AAA', 'CCC'])
    await waitFor(() => expect(symbols('Tech')).toEqual(['AAA', 'CCC']))
    await user.click(within(cell('a', 'remove')).getByRole('button'))
    await waitFor(() => expect(panel()?.args).toEqual(['CCC']))
  })

  it('a formula column can be added and used at once', async () => {
    await user.click(screen.getByRole('button', { name: 'Column' }))
    await user.click(screen.getByRole('button', { name: 'Formula' }))
    await user.type(screen.getByLabelText('Formula'), '=D/SUM(D:D)')
    await user.type(screen.getByLabelText('Name'), 'Weight')
    await user.selectOptions(screen.getByLabelText('Numbers'), 'percent')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    const added = sheetNamed('Tech').columns.at(-1)
    expect(added).toMatchObject({ header: 'Weight', formula: '=[val]/SUM([val]:[val])' })
    await waitFor(() => expect(cell('a', added?.id ?? '')).toHaveTextContent('45.45%'))
  })

  it('groups collapse, and can be renamed', async () => {
    await user.click(screen.getByRole('button', { name: 'Banks' }))
    await waitFor(() => expect(document.querySelector('[row-id="b"]')).toBeNull())
    await user.click(screen.getByRole('button', { name: 'Rename Banks' }))
    const input = await screen.findByLabelText('Group name')
    await user.clear(input)
    await user.type(input, 'Lenders{Enter}')
    await screen.findByRole('button', { name: 'Lenders' })
  })

  it('a header click sorts within groups', async () => {
    await user.type(screen.getByLabelText('Add tickers'), 'ccc{Enter}')
    const prices = () =>
      [...document.querySelectorAll<HTMLElement>('[row-index]')]
        .filter((r) => r.querySelector('[col-id="last"]'))
        .sort((x, y) => Number(x.getAttribute('row-index')) - Number(y.getAttribute('row-index')))
        .map((r) => r.querySelector('[col-id="last"]')?.textContent)
    await waitFor(() => expect(prices()).toEqual(['10', '30', '20']))
    await user.click(screen.getByRole('button', { name: /B\s*Last/ }))
    await waitFor(() => expect(prices()).toEqual(['10', '20', '30']))
  })
})

describe('sheets', () => {
  it('can be added, renamed and deleted', async () => {
    open('W')
    await screen.findByRole('tab', { name: /Tech/ })
    await user.click(screen.getByRole('button', { name: 'New sheet' }))
    await waitFor(() => expect(panel()?.state?.sheet).toBe('Sheet'))
    await user.dblClick(screen.getByRole('tab', { name: /^Sheet/ }))
    const input = screen.getByLabelText('Sheet name')
    await user.clear(input)
    await user.type(input, 'Ideas{Enter}')
    await waitFor(() => expect(panel()?.state?.sheet).toBe('Ideas'))
    await waitFor(() => expect(saved.map((s) => s.name)).toEqual(['Tech', 'Ideas']))

    await user.click(screen.getByRole('button', { name: 'Delete Ideas' }))
    expect(saved).toHaveLength(2) // asks first
    await user.click(screen.getByRole('button', { name: 'Confirm deleting Ideas' }))
    await waitFor(() => expect(saved.map((s) => s.name)).toEqual(['Tech']))
    expect(panel()?.state?.sheet).toBe('Tech')
  })

  it('from a newer version are left alone', async () => {
    saved = [{ name: 'Future', version: 9, data: {} }]
    open('W')
    await screen.findByText(/saved by a newer version/)
    expect(calls).toEqual([])
  })
})
