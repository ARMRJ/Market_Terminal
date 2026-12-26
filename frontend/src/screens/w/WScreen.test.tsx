import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionToken } from '@/shell/api'
import { useCommandBar } from '@/shell/commandBarStore'
import { useTabs } from '@/shell/tabsStore'
import { useShortcuts } from '@/shell/useShortcuts'
import { Workspace } from '@/shell/Workspace'
import { type SecurityRow, type Sheet, setCell } from './sheet'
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

const history = (symbol: string) => ({
  symbol,
  end: '2026-12-24',
  base: 20,
  closes: [18, 22, 25],
  opens: [20, 18, 22],
  highs: [21, 23, 26],
  lows: [17, 18, 21],
  volumes: [10, 20, 30],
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
/** The histories asked for. */
let asked: string[]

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
  if (resource === 'history') {
    const period = url.searchParams.get('period')
    asked.push(`${period} ${url.searchParams.get('bars')}`)
    return json(url.searchParams.getAll('ids').map(history))
  }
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

let client: QueryClient
/** New prices arrive, as they do every few seconds. */
async function poll(prices: Record<string, number>) {
  Object.assign(PRICES, prices)
  await act(() => client.invalidateQueries())
  await waitFor(() => expect(cell('a', 'last')).toHaveTextContent(String(PRICES.AAA)))
  await settle()
}
/** Let the grid's own timers run, and rows held while typing move again. */
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 300)))
const rowOrder = () =>
  [...document.querySelectorAll<HTMLElement>('[row-id]')]
    .filter((r) => r.querySelector('[col-id="last"]'))
    .sort((x, y) => Number(x.getAttribute('row-index')) - Number(y.getAttribute('row-index')))
    .map((r) => r.getAttribute('row-id'))
const qty = (rowId: string) => {
  const row = sheetNamed('Tech').rows.find((r) => r.id === rowId)
  return row?.kind === 'security' ? row.cells.qty : undefined
}

function open(mnemonic: string, args: string[] = [], state?: Record<string, unknown>) {
  useTabs.getState().openPanel(mnemonic, args)
  const id = panel()?.id
  if (id && state) useTabs.getState().setPanelState(id, state)
  client = new QueryClient()
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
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
  asked = []
  Object.assign(PRICES, { AAA: 10, BBB: 30, CCC: 20 })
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
  it('W opens the first sheet and lists its symbols in the header', async () => {
    open('W')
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

  it('a panel from before W adds what it had to its saved list', async () => {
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

  const bar = () => screen.getByLabelText('Formula bar')
  const where = () => screen.getByLabelText('Current cell')

  it('the bar tells which cell this is and what is in it', async () => {
    expect(where()).toHaveTextContent('Click a cell')
    await user.click(cell('a', 'val'))
    await waitFor(() => expect(where()).toHaveTextContent('DAAAVal'))
    expect(bar()).toHaveValue('=B*C')
    screen.getByText("The column's formula")
    await user.keyboard('{ArrowLeft}')
    await waitFor(() => expect(where()).toHaveTextContent('CAAAQty'))
    expect(bar()).toHaveValue('5')
    await user.click(cell('a', 'last'))
    await waitFor(() => expect(bar()).toHaveAttribute('readonly'))
    screen.getByText('Live: Last price')
  })

  it('the bar edits the cell, and Enter goes back to the grid', async () => {
    await user.click(cell('a', 'qty'))
    await waitFor(() => expect(bar()).toHaveValue('5'))
    await user.clear(bar())
    await user.type(bar(), '=B/0{Enter}')
    await waitFor(() => expect(cell('a', 'qty')).toHaveTextContent('#DIV/0!'))
    screen.getByText('#DIV/0! Divides by zero')
    expect(cell('a', 'qty')).toHaveFocus()
    await user.click(bar())
    await user.type(bar(), '99{Escape}')
    expect(bar()).toHaveValue('=B/0')
    expect(sheetNamed('Tech').rows[0]).toMatchObject({ cells: { qty: '=[last]/0' } })
  })

  it('an edit in the bar goes to its cell when another one is clicked', async () => {
    await user.click(cell('a', 'qty'))
    await waitFor(() => expect(bar()).toHaveValue('5'))
    await user.type(bar(), '0')
    await user.click(cell('b', 'qty'))
    await waitFor(() => expect(cell('a', 'qty')).toHaveTextContent('50'))
    expect(cell('b', 'qty')).toHaveTextContent('2')
    expect(bar()).toHaveValue('2')
  })

  it('the bar stays with its cell when rows move', async () => {
    await user.type(screen.getByLabelText('Add tickers'), 'ccc{Enter}')
    await waitFor(() => expect(symbols('Tech')).toContain('CCC'))
    await user.click(cell('b', 'last'))
    await waitFor(() => expect(where()).toHaveTextContent('BBBBLast'))
    await user.click(screen.getByRole('button', { name: /B\s*Last/ })) // CCC now comes first
    await settle()
    expect(where()).toHaveTextContent('BBBBLast')
  })

  it('suggestions complete a formula in a cell without ending the edit', async () => {
    await user.click(cell('a', 'qty'))
    await user.keyboard('=su')
    await screen.findByRole('option', { name: /SUM/ })
    await user.keyboard('{Tab}')
    const input = screen.getByLabelText('Cell')
    expect(input).toHaveValue('=SUM(')
    screen.getByText(/The total/)
    await user.keyboard('la')
    await user.click(await screen.findByRole('option', { name: /all of Last/ }))
    expect(input).toHaveValue('=SUM(B:B')
    await user.keyboard('){Enter}')
    await waitFor(() => expect(cell('a', 'qty')).toHaveTextContent('40'))
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('Esc hides the suggestions first, then leaves the cell', async () => {
    await user.click(cell('a', 'qty'))
    await user.keyboard('=su')
    await screen.findByRole('listbox')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.getByLabelText('Cell')).toHaveValue('=su')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByLabelText('Cell')).toBeNull())
    expect(cell('a', 'qty')).toHaveTextContent('5')
  })

  it('suggestions work in the column editor, which stays open', async () => {
    await user.click(screen.getByRole('button', { name: 'Column' }))
    await user.click(screen.getByRole('button', { name: 'Formula' }))
    const input = screen.getByLabelText('Formula')
    await user.type(input, '=qt')
    await user.click(await screen.findByRole('option', { name: /Qty/ }))
    await user.keyboard('*ro{ArrowDown}{Enter}')
    expect(input).toHaveValue('=C*ROUND(')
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

describe('prices that re-sort the sheet', () => {
  beforeEach(async () => {
    const rows = SHEET.rows.filter((r) => r.kind === 'security')
    saved = [{ name: 'Tech', version: 1, data: { ...SHEET, rows } }]
    open('W')
    await waitFor(() => expect(cell('a', 'val')).toHaveTextContent('50.00'))
    await user.click(screen.getByRole('button', { name: /B\s*Last/ }))
    await settle()
    expect(rowOrder()).toEqual(['a', 'b'])
    await user.click(cell('a', 'qty'))
  })
  const where = () => screen.getByLabelText('Current cell')

  it("don't move the cell being typed in", async () => {
    await user.keyboard('7')
    await poll({ AAA: 99 })
    expect(rowOrder()).toEqual(['a', 'b'])
    await user.keyboard('8{Enter}')
    await settle()
    expect([qty('a'), qty('b')]).toEqual(['78', '2'])
    expect(rowOrder()).toEqual(['b', 'a']) // sorted again once done
  })

  it('take the current cell along', async () => {
    await poll({ AAA: 99 })
    expect(rowOrder()).toEqual(['b', 'a'])
    expect(where()).toHaveTextContent('CAAAQty')
    expect(cell('a', 'qty')).toHaveFocus()
    await user.keyboard('7{Enter}')
    await settle()
    expect([qty('a'), qty('b')]).toEqual(['7', '2'])
    await user.click(cell('a', 'qty'))
    await poll({ AAA: 5 })
    await user.keyboard('{Delete}')
    expect([qty('a'), qty('b')]).toEqual([undefined, '2'])
  })

  it('never put the focus on another row, not even for a moment', async () => {
    const seen = new Set<string>()
    const poller = setInterval(() => {
      if (rowOrder()[0] !== 'b') return
      const active = document.activeElement?.closest('[row-id]')
      seen.add(active?.getAttribute('row-id') ?? 'none')
    })
    await poll({ AAA: 99 })
    clearInterval(poller)
    expect([...seen]).toEqual(['a'])
  })

  it("don't take the focus from elsewhere", async () => {
    await user.click(screen.getByLabelText('Add tickers'))
    await poll({ AAA: 99 })
    expect(rowOrder()).toEqual(['b', 'a'])
    expect(screen.getByLabelText('Add tickers')).toHaveFocus()
    expect(where()).toHaveTextContent('CAAAQty')
    expect(document.querySelector('.ag-cell-focus')).toBeNull()
  })

  it("don't change which cell the bar edits", async () => {
    const bar = screen.getByLabelText('Formula bar')
    await user.click(bar)
    await poll({ AAA: 99 })
    await user.keyboard('7{Enter}')
    await settle()
    expect([qty('a'), qty('b')]).toEqual(['57', '2'])
    expect(where()).toHaveTextContent('CAAAQty')
    expect(cell('a', 'qty')).toHaveFocus()
  })
})

describe('typing and leaving', () => {
  beforeEach(async () => {
    open('W')
    await waitFor(() => expect(cell('a', 'val')).toHaveTextContent('50.00'))
  })
  const undoSteps = () => useSheets.getState().undoable.Tech?.length ?? 0

  it('looking at a cell changes nothing', async () => {
    act(() => useSheets.getState().edit('Tech', (s) => setCell(s, 'a', 'qty', '=[Last]*2')))
    const steps = undoSteps()
    for (const column of ['qty', 'val']) {
      await user.dblClick(cell('a', column))
      await screen.findByLabelText('Cell')
      await user.keyboard('{Enter}')
      await settle()
    }
    await user.click(cell('b', 'val'))
    await user.keyboard('{Delete}')
    expect(undoSteps()).toBe(steps)
  })

  it('switching tabs with the keyboard keeps what was typed in the bar', async () => {
    await user.click(cell('a', 'qty'))
    await user.type(screen.getByLabelText('Formula bar'), '0')
    act(() => useTabs.getState().newTab())
    expect(qty('a')).toBe('50')
  })

  it('and in a cell', async () => {
    await user.click(cell('a', 'qty'))
    await user.keyboard('42')
    act(() => useTabs.getState().newTab())
    expect(qty('a')).toBe('42')
  })

  it('taking a suggestion that is already typed leaves the caret after it', async () => {
    await user.click(cell('a', 'qty'))
    await user.keyboard('=B*D')
    await user.click((await screen.findAllByRole('option'))[0] as HTMLElement)
    await user.keyboard('+2')
    expect(screen.getByLabelText('Cell')).toHaveValue('=B*D+2')
  })
})

describe('graphics', () => {
  beforeEach(async () => {
    open('W')
    await waitFor(() => expect(cell('a', 'val')).toHaveTextContent('50.00'))
  })
  /** Add a chart column with these choices; returns its id. */
  const addChart = async (choices: Record<string, string>, number = false) => {
    await user.click(screen.getByRole('button', { name: 'Column' }))
    await user.click(screen.getByRole('button', { name: 'Chart' }))
    for (const [label, value] of Object.entries(choices)) {
      await user.selectOptions(screen.getByLabelText(label), value)
    }
    if (number) await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Add' }))
    return sheetNamed('Tech').columns.at(-1)?.id ?? ''
  }

  it('sparklines rise green and fall red, up to the live price', async () => {
    const id = await addChart({}, true)
    expect(sheetNamed('Tech').columns.at(-1)).toMatchObject({ header: '3M', label: true })
    const up = await within(cell('b', id)).findByRole('img') // 20 → 30
    expect(up).toHaveAttribute('data-tone', 'up')
    expect(up).toHaveAccessibleName('BBB 3M line +50.0%')
    expect(cell('b', id)).toHaveTextContent('+50.0%')
    expect(within(cell('a', id)).getByRole('img')).toHaveAttribute('data-tone', 'down') // → 10
    expect(new Set(asked)).toEqual(new Set(['3M false']))
  })

  it('every kind of chart draws', async () => {
    for (const [chart, shapes, count] of [
      ['area', 'path', 4], // the start, the area, the line and the dot
      ['updown', 'rect', 3],
      ['candles', 'g', 3],
      ['volume', 'rect', 3],
    ] as const) {
      const id = await addChart({ Chart: chart, Period: '1Y' })
      await waitFor(() => expect(cell('b', id).querySelectorAll(shapes)).toHaveLength(count))
      act(() => useSheets.getState().undo('Tech')) // only so many fit in the test's grid
    }
    expect(asked).toContain('1Y true')
  })

  it('a range can be of the day', async () => {
    const id = await addChart({ Chart: 'range', Period: '1D' }, true)
    expect(sheetNamed('Tech').columns.at(-1)?.header).toBe('1D range')
    expect(cell('a', id)).toHaveTextContent('—') // this quote has no high and low
    expect(asked).toEqual([])
  })

  it('a chart can be changed, keeping a name the user gave it', async () => {
    const id = await addChart({})
    const change = async (choices: Record<string, string>, name?: string) => {
      const { header } = sheetNamed('Tech').columns.at(-1) as { header: string }
      await user.click(screen.getByRole('button', { name: `Change column ${header}` }))
      for (const [label, value] of Object.entries(choices)) {
        await user.selectOptions(screen.getByLabelText(label), value)
      }
      if (name) {
        await user.clear(screen.getByLabelText('Name'))
        await user.type(screen.getByLabelText('Name'), name)
      }
      await user.click(screen.getByRole('button', { name: 'Save' }))
      return sheetNamed('Tech').columns.at(-1)
    }
    expect(await change({ Period: '1Y' })).toMatchObject({ id, header: '1Y', period: '1Y' })
    expect(await change({}, 'Trend')).toMatchObject({ header: 'Trend' })
    expect(await change({ Chart: 'area' })).toMatchObject({ header: 'Trend', chart: 'area' })
    // Redrawn at once: the area is there too.
    await waitFor(() => expect(cell('b', id).querySelectorAll('path')).toHaveLength(4))
  })

  it('numbers can have bars, which follow the other rows', async () => {
    await user.click(screen.getByRole('button', { name: 'Change column Last' }))
    await user.selectOptions(screen.getByLabelText('Show as'), 'bar')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const width = () => cell('a', 'last').querySelector<HTMLElement>('[data-graphic]')?.style.width
    await waitFor(() => expect(width()).toBe('33.33%')) // 10 of 30
    expect(cell('a', 'last')).toHaveTextContent('10')
    PRICES.BBB = 100
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(width()).toBe('10%'))
  })

  it('a column of the user own keeps editing as before when drawn', async () => {
    await user.click(screen.getByRole('button', { name: 'Change column Qty' }))
    await user.selectOptions(screen.getByLabelText('Show as'), 'heat')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await user.click(cell('a', 'qty'))
    await user.keyboard('-7{Enter}')
    await waitFor(() => expect(cell('a', 'qty')).toHaveTextContent('-7'))
    expect(cell('a', 'qty').querySelector('[data-graphic="down"]')).not.toBeNull()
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
