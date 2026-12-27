import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PanelState } from '@/shell/tabsStore'
import { getScreen } from '../registry'
import './PortScreen'
import type { Benchmark, Performance, Period } from './performance'
import type { Portfolio } from './portfolio'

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
}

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
      openPanel={() => {}}
    />
  )
}

function show(perf: Performance, unknown = false) {
  createTimeSeriesChart.mockReturnValue(chart)
  api.POST.mockResolvedValue({ error: {} })
  api.GET.mockImplementation(async (path: string) => {
    if (path === '/api/portfolio/performance') return { data: perf }
    if (path === '/api/portfolio/benchmarks') return { data: [benchmark, other] }
    if (path === '/api/quotes')
      return { data: ['OLD.TO', 'XEQT.TO'].map((symbol) => ({ id: unknown ? null : 'x', symbol })) }
    return { data: path === '/api/portfolio' ? portfolio : [] }
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <Panel args={['PERF']} />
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
