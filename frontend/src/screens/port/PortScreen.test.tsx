import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelState } from '@/shell/tabsStore'
import { getScreen } from '../registry'
import './PortScreen'
import type { Benchmark, Performance, Period } from './performance'
import type { Portfolio, Position } from './portfolio'

const api = vi.hoisted(() => ({ GET: vi.fn(), PUT: vi.fn(), POST: vi.fn(), DELETE: vi.fn() }))
const chart = vi.hoisted(() => ({ setPlot: vi.fn(), destroy: vi.fn() }))
vi.mock('@/api/client', () => ({ api, errorMessage: (_: unknown, f: string) => f }))
const createTimeSeriesChart = vi.hoisted(() => vi.fn())
vi.mock('@/charts/timeSeriesChart', () => ({ createTimeSeriesChart })) // no canvas

const benchmark: Benchmark = {
  name: 'All equity (XEQT)',
  rebalance: 'quarterly',
  components: [{ symbol: 'XEQT.TO', weight: 100 }],
  saved_at: '2026-12-26T12:00:00Z',
}
const other: Benchmark = {
  ...benchmark,
  name: '60/40 (XBAL)',
  components: [{ symbol: 'XBAL.TO', weight: 100 }],
}

const start: Period = {
  period: 'START',
  start: '2025-01-02',
  end: '2026-12-24',
  annualized: true,
  portfolio: 12,
  benchmark: 10,
  money_weighted: 9,
  benchmark_money_weighted: 8,
  start_value: 0,
  net_deposits: 1000,
  end_value: 1250,
  benchmark_end_value: 1200,
  drawdown: -5,
  benchmark_drawdown: -6,
  contributions: [
    { symbol: 'AAA', contribution: 26, price: 200, currency: 10, income: 50, gain: 260 },
    { symbol: null, contribution: -1, price: 0, currency: 0, income: -10, gain: -10 },
  ],
}

const performance: Performance = {
  currency: 'CAD',
  benchmark,
  blocked: [],
  notes: ['AAA was valued at trade prices'],
  checks_passed: 4,
  checks: 4,
  end: '2026-12-24',
  end_reason: null,
  periods: [{ ...start, period: '1M', annualized: false, portfolio: 1.5 }, start],
  portfolio_growth: [
    { time: '2025-01-02', value: 100 },
    { time: '2026-12-24', value: 125 },
  ],
  benchmark_growth: [],
  years: [
    {
      year: 2026,
      portfolio: 11,
      benchmark: 10.5,
      months: [{ month: 12, portfolio: 1.25, benchmark: 1, partial: true }],
    },
  ],
  symbols: ['OLD.TO', 'XEQT.TO'],
  holding_symbols: ['OLD.TO'],
}

const account = { account: '9999', name: 'Test', type: 'RRSP', currency: 'CAD' }
const portfolio: Portfolio = {
  accounts: [account],
  account,
  currency: 'CAD',
  snapshot_date: '2026-12-24',
  history_start: '2025-01-02',
  history_end: '2026-12-24',
  positions: [],
  closed: [
    {
      symbol: 'OLD',
      realized: 5,
      income: 0,
      last_trade: '2026-01-05',
      incomplete: false,
      quote_symbol: 'OLD.TO',
      price_currency: 'CAD',
    },
  ],
  gaps: [],
  totals: {
    book_value: 0,
    market_value: 0,
    unrealized: 0,
    day_change: 0,
    realized: 5,
    income: 0,
    interest: 0,
    fees: 0,
    taxes: 0,
    deposits: 1000,
    withdrawals: 0,
  },
  unpriced: [],
  unrecognised: 0,
  skipped: [],
}

const held: Position = {
  symbol: 'AAA',
  name: 'Acme',
  asset_class: 'Equity',
  quantity: 10,
  avg_cost: 10,
  book_value: 100,
  quote_symbol: 'AAA.TO',
  price_currency: 'CAD',
  price: 11,
  price_date: '2026-12-24',
  price_source: 'quote',
  fx: 1,
  market_value: 110,
  unrealized: 10,
  unrealized_pct: 10,
  day_change: null,
  day_change_pct: null,
  weight: 100,
  income: 0,
  realized: 0,
  gap_quantity: null,
}

const openPanel = vi.fn()

function Panel({ args: typed }: { args: string[] }) {
  const [state, setState] = useState<PanelState>({})
  const [args, setArgs] = useState(typed)
  const Port = getScreen('PORT')?.component
  if (!Port) return null
  return (
    <Port
      args={args}
      setArgs={setArgs}
      state={state}
      setState={(patch) => setState((s) => ({ ...s, ...patch }))}
      openPanel={openPanel}
    />
  )
}

function show(perf: Performance, unknown = false, page = 'PERF', shown = portfolio) {
  createTimeSeriesChart.mockReturnValue(chart)
  api.POST.mockResolvedValue({ error: {} })
  api.GET.mockImplementation(async (path: string) => {
    if (path === '/api/portfolio/performance') return { data: perf }
    if (path === '/api/portfolio/benchmarks') return { data: [benchmark, other] }
    if (path === '/api/quotes')
      return { data: ['OLD.TO', 'XEQT.TO'].map((symbol) => ({ id: unknown ? null : 'x', symbol })) }
    return { data: path === '/api/portfolio' ? shown : [] }
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <Panel args={[page]} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const row = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name}`) })

describe('PORT PERFORMANCE', () => {
  it('shows returns, where they came from, and the months', async () => {
    show(performance)
    expect(await screen.findByText('Growth of 100')).toBeTruthy()
    expect(within(row('Investments')).getByText('+12.00%')).toBeTruthy()
    expect(within(row('Difference')).getAllByText('+2.00%')).toHaveLength(1)
    expect(within(row('Ahead or behind')).getAllByText('+50.00')).toHaveLength(2)
    expect(within(row('Fees and interest')).getAllByText('-10.00')).toHaveLength(2)
    expect(within(row('Total')).getByText('+25.00%')).toBeTruthy()
    expect(within(row('2026')).getByText('+1.25%').title).toBe(
      'Benchmark +1.00% · Part of the month',
    )
    expect(screen.getByText(/units agree with 4 of the broker's 4/)).toBeTruthy()
    const periods = within(screen.getByRole('group', { name: 'Period' }))
    expect(periods.getByRole<HTMLButtonElement>('button', { name: '3Y' }).disabled).toBe(true)
  })

  it('compares with nothing when asked, and keeps the page after leaving the command', async () => {
    show({ ...performance, benchmark: null })
    await screen.findByText('Growth of 100')
    await userEvent.selectOptions(screen.getByLabelText('Benchmark'), 'None')
    expect(api.GET).toHaveBeenCalledWith(
      '/api/portfolio/performance',
      expect.objectContaining({ params: { query: { account: '9999', benchmark: '-' } } }),
    )
    expect(screen.queryByText('Difference')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Performance' }))
    expect(await screen.findByText('Growth of 100')).toBeTruthy()
  })

  it('explains why nothing is shown when the history does not add up', async () => {
    show({ ...performance, blocked: ['Cash goes below zero'], periods: [], years: [] })
    expect(await screen.findByText('Cash goes below zero')).toBeTruthy()
    expect(screen.queryByText('Returns')).toBeNull()
  })

  it('names the tickers without data when blocked, because a split may explain it', async () => {
    const blocked = ['More OLD was sold than held']
    show({ ...performance, blocked, periods: [], years: [] }, true)
    expect(await screen.findByText(/^OLD.TO: Unknown\. Check the ticker/)).toBeTruthy()
    // The benchmark has no part in that check.
    expect(screen.queryByText(/^XEQT.TO: Unknown/)).toBeNull()
  })

  it('leaves the mouse wheel to the page', async () => {
    show(performance)
    await screen.findByText('Growth of 100')
    expect(createTimeSeriesChart).toHaveBeenCalledWith(expect.anything(), { wheel: false })
  })

  it('marks the old figures while another benchmark loads, and closes the editor', async () => {
    show(performance)
    await screen.findByText('Growth of 100')
    await userEvent.click(screen.getByRole('button', { name: 'Change this benchmark' }))
    expect(screen.getByLabelText<HTMLInputElement>('Ticker 1').value).toBe('XEQT.TO')
    const answer = api.GET.getMockImplementation()
    api.GET.mockImplementation((path: string) =>
      path === '/api/portfolio/performance' ? new Promise(() => {}) : answer?.(path),
    )
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Benchmark' }), other.name)
    expect(screen.getByText('Calculating…')).toBeTruthy()
    expect(screen.queryByLabelText('Ticker 1')).toBeNull()
  })

  it('marks the old figures after new weights are saved under the same name', async () => {
    const changed = { ...benchmark, saved_at: '2026-12-27T12:00:00Z' }
    api.PUT.mockResolvedValue({ data: changed })
    show(performance)
    await screen.findByText('Growth of 100')
    expect(screen.queryByText('Calculating…')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Change this benchmark' }))
    let finish = (_: { data: Performance }) => {}
    const slow = new Promise((resolve) => {
      finish = resolve
    })
    api.GET.mockImplementation((path: string) =>
      path === '/api/portfolio/benchmarks' ? Promise.resolve({ data: [changed, other] }) : slow,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Calculating…')).toBeTruthy()
    expect(screen.getByText('Growth of 100').closest('[aria-busy="true"]')).toBeTruthy()
    finish({ data: { ...performance, benchmark: changed } })
    await waitFor(() => expect(screen.queryByText('Calculating…')).toBeNull())
  })

  it('uses the newer benchmark when another window has saved it again', async () => {
    const changed = {
      ...benchmark,
      saved_at: '2026-12-27T12:00:00Z',
      components: [{ symbol: 'VEQT.TO', weight: 100 }],
    }
    show({ ...performance, benchmark: changed }) // the list still has the old one
    await screen.findByText('Growth of 100')
    expect(screen.queryByText('Calculating…')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Change this benchmark' }))
    expect(screen.getByLabelText<HTMLInputElement>('Ticker 1').value).toBe('VEQT.TO')
  })

  it('closes the editor as soon as a benchmark is saved', async () => {
    const mine = { ...other, name: 'Mine' }
    api.PUT.mockResolvedValue({ data: mine })
    show(performance)
    await screen.findByText('Growth of 100')
    await userEvent.click(screen.getByRole('button', { name: 'New benchmark' }))
    await userEvent.type(screen.getByLabelText('Benchmark name'), 'Mine')
    await userEvent.type(screen.getByLabelText('Ticker 1'), 'XBAL.TO')
    await userEvent.type(screen.getByLabelText('Weight 1'), '100')
    // The list has it at once; the returns take a while.
    api.GET.mockImplementation((path: string) =>
      path === '/api/portfolio/benchmarks'
        ? Promise.resolve({ data: [benchmark, other, mine] })
        : new Promise(() => {}),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByLabelText('Benchmark name')).toBeNull())
  })

  it('will not replace another benchmark by accident', async () => {
    show(performance)
    await screen.findByText('Growth of 100')
    await userEvent.click(screen.getByRole('button', { name: 'New benchmark' }))
    await userEvent.type(screen.getByLabelText('Benchmark name'), '60/40 (xbal)')
    expect(screen.getByText('Another benchmark has that name')).toBeTruthy()
  })

  it('saves a new benchmark once its weights add to 100', async () => {
    api.PUT.mockImplementation(async (_: string, { body }: { body: Benchmark }) => ({
      data: { ...body, saved_at: benchmark.saved_at },
    }))
    show(performance)
    await screen.findByText('Growth of 100')
    await userEvent.click(screen.getByRole('button', { name: 'New benchmark' }))
    await userEvent.type(screen.getByLabelText('Benchmark name'), 'Mine')
    await userEvent.type(screen.getByLabelText('Ticker 1'), 'xic.to')
    await userEvent.type(screen.getByLabelText('Weight 1'), '90')
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' })
    expect(save.disabled).toBe(true)
    await userEvent.clear(screen.getByLabelText('Weight 1'))
    await userEvent.type(screen.getByLabelText('Weight 1'), '100')
    await userEvent.click(save)
    expect(api.PUT).toHaveBeenCalledWith('/api/portfolio/benchmarks', {
      body: {
        name: 'Mine',
        rebalance: 'quarterly',
        components: [{ symbol: 'XIC.TO', weight: 100 }],
      },
    })
    expect(screen.queryByLabelText('Benchmark name')).toBeNull()
  })
})

describe('PORT tickers', () => {
  // jsdom has no layout, and the grid only draws the columns that fit its width.
  const wide = document.createElement('style')
  wide.textContent = '[class*="viewport"] { width: 3000px !important }'
  beforeEach(() => document.head.append(wide))
  afterEach(() => wide.remove())

  const cell = async (name: string) => {
    const row = await screen.findByText(name)
    await waitFor(() =>
      expect(document.querySelector('[col-id="quote_symbol"].ag-cell')).toBeTruthy(),
    )
    return { row, ticker: document.querySelector('[col-id="quote_symbol"].ag-cell') as HTMLElement }
  }
  const edit = async (ticker: HTMLElement, text: string) => {
    await userEvent.dblClick(ticker)
    const input = await waitFor(() => {
      const found = ticker.querySelector('input')
      if (!found) throw new Error('not editing')
      return found
    })
    await userEvent.clear(input)
    await userEvent.type(input, `${text}{Enter}`)
  }

  it('keeps the ticker when it is cleared, so a click still opens G with it', async () => {
    show(performance, false, 'POS', { ...portfolio, positions: [held] })
    const { row, ticker } = await cell('AAA')
    await edit(ticker, ' ')
    expect(ticker.textContent).toBe('AAA.TO')
    ticker.focus()
    await userEvent.keyboard('{Delete}')
    expect(ticker.textContent).toBe('AAA.TO')
    expect(api.PUT).not.toHaveBeenCalled()
    await userEvent.click(row)
    expect(openPanel).toHaveBeenCalledExactlyOnceWith('G', ['AAA.TO'])
  })

  it('opens nothing for a position without a ticker', async () => {
    show(performance, false, 'POS', { ...portfolio, positions: [{ ...held, quote_symbol: '' }] })
    await userEvent.click((await cell('AAA')).row)
    expect(openPanel).not.toHaveBeenCalled()
  })

  it('keeps a closed position its ticker, trims a new one, and says when it is not saved', async () => {
    api.PUT.mockResolvedValue({ error: {} })
    show(performance, false, 'CLOSED')
    const { ticker } = await cell('OLD')
    await edit(ticker, '')
    expect(ticker.textContent).toBe('OLD.TO')
    expect(api.PUT).not.toHaveBeenCalled()
    await edit(ticker, ' OLD.NE ')
    expect(api.PUT).toHaveBeenCalledWith('/api/portfolio/symbols/{symbol}', {
      params: { path: { symbol: 'OLD' } },
      body: { quote_symbol: 'OLD.NE', price_currency: 'CAD' },
    })
    expect(
      await screen.findByText('OLD: ticker OLD.NE was not saved. Could not save the ticker'),
    ).toBeTruthy()
    // The stored ticker is back, so the same one can be tried again.
    await waitFor(() => expect(ticker.textContent).toBe('OLD.TO'))
    api.PUT.mockResolvedValue({ data: {} })
    await edit(ticker, 'OLD.NE')
    expect(api.PUT).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(screen.queryByText(/was not saved/)).toBeNull())
  })
})

describe('PORT accounts and imports', () => {
  const second = { ...account, account: '8888', name: 'Second' }
  const two = { ...portfolio, accounts: [account, second] }

  it('drops a half-typed name when another account is picked', async () => {
    show(performance, false, 'CLOSED', two)
    await userEvent.click(await screen.findByTitle(/^Rename the account/))
    await userEvent.type(screen.getByLabelText('Account name'), ' changed')
    const answer = api.GET.getMockImplementation()
    api.GET.mockImplementation((path: string, options: unknown) =>
      path === '/api/portfolio'
        ? Promise.resolve({ data: { ...two, account: second } })
        : answer?.(path, options),
    )
    await userEvent.selectOptions(screen.getByLabelText('Account'), '8888')
    expect((await screen.findByTitle(/^Rename the account/)).textContent).toContain('Second')
    expect(screen.queryByLabelText('Account name')).toBeNull()
    await userEvent.click(screen.getByTitle(/^Rename the account/))
    expect(screen.getByLabelText<HTMLInputElement>('Account name').value).toBe('Second')
  })

  it('says when a name is not saved, and keeps what was typed', async () => {
    api.PUT.mockResolvedValue({ error: {} })
    show(performance, false, 'CLOSED')
    await userEvent.click(await screen.findByTitle(/^Rename the account/))
    await userEvent.type(screen.getByLabelText('Account name'), ' two')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Could not save the account')).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Account name').value).toBe('Test two')
    api.PUT.mockResolvedValue({ data: account })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByLabelText('Account name')).toBeNull())
    expect(screen.queryByText('Could not save the account')).toBeNull()
  })

  it('lists the rows that could not be read, on every page', async () => {
    const skipped = ['f.csv, line 3: bad date', 'f.csv, line 9: no amount']
    show(performance, false, 'POS', { ...portfolio, skipped })
    for (const page of ['Positions', 'Performance', 'Transactions']) {
      await userEvent.click(await screen.findByRole('button', { name: page }))
      expect(screen.getByText(/^2 rows of the imported files couldn't be read/)).toBeTruthy()
      expect(screen.getByText('f.csv, line 9: no amount')).toBeTruthy()
    }
  })

  it('hides those rows once they are dealt with, and says when that fails', async () => {
    show(performance, false, 'CLOSED', { ...portfolio, skipped: ['f.csv, line 3: bad date'] })
    const done = await screen.findByRole('button', { name: "I've dealt with these", hidden: true })
    await userEvent.click(done)
    expect(await screen.findByText('Could not dismiss them')).toBeTruthy()
    api.POST.mockResolvedValue({})
    const answer = api.GET.getMockImplementation()
    api.GET.mockImplementation((path: string) =>
      path === '/api/portfolio' ? Promise.resolve({ data: portfolio }) : answer?.(path),
    )
    await userEvent.click(done)
    expect(api.POST).toHaveBeenLastCalledWith('/api/portfolio/accounts/{account}/dismiss-skipped', {
      params: { path: { account: '9999' } },
    })
    await waitFor(() => expect(screen.queryByText('f.csv, line 3: bad date')).toBeNull())
  })

  it('says when transactions could not be loaded, instead of an empty grid', async () => {
    show(performance, false, 'CLOSED')
    await screen.findByText('OLD')
    const answer = api.GET.getMockImplementation()
    api.GET.mockImplementation((path: string, options: unknown) =>
      path === '/api/portfolio/transactions'
        ? Promise.resolve({ error: {} })
        : answer?.(path, options),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Transactions' }))
    expect(await screen.findByText('Could not load transactions')).toBeTruthy()
    expect(document.querySelector('.ag-root')).toBeNull()
  })
})
