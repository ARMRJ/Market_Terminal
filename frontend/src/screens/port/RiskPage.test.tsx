import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelState } from '@/shell/tabsStore'
import { RiskPage } from './RiskPage'
import type { Risk } from './risk'
import { RISK } from './risk.fixture'

const api = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn() }))
vi.mock('@/api/client', () => ({ api, errorMessage: (_: unknown, f: string) => f }))
vi.mock('@/charts/timeSeriesChart', () => ({
  createTimeSeriesChart: () => ({ setPlot: vi.fn(), destroy: vi.fn() }), // no canvas
}))

const benchmark = {
  name: 'All equity (XEQT)',
  rebalance: 'quarterly',
  components: [{ symbol: 'XEQT.TO', weight: 100 }],
  saved_at: '2026-12-26T12:00:00Z',
}

function Page() {
  const [state, setState] = useState<PanelState>({})
  const patch = (p: PanelState) => setState((s) => ({ ...s, ...p }))
  return <RiskPage account="9999" panel={{ state, setState: patch }} />
}

let answer: (query: { window: string; without: string[] }) => unknown

function show(risk: Risk = RISK) {
  answer = () => ({ data: risk })
  api.POST.mockResolvedValue({ error: {} })
  api.GET.mockImplementation(async (path: string, options: { params: { query: never } }) => {
    if (path === '/api/portfolio/risk') return answer(options.params.query)
    return { data: path === '/api/portfolio/benchmarks' ? [benchmark] : [] }
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  )
  return client
}

const asked = () =>
  api.GET.mock.calls
    .filter(([path]) => path === '/api/portfolio/risk')
    .map(([, options]) => options.params.query)

// jsdom has no layout, and the grid only draws the columns that fit its width.
const wide = document.createElement('style')
wide.textContent = '[class*="viewport"] { width: 9000px !important }'
beforeEach(() => document.head.append(wide))
afterEach(() => {
  wide.remove()
  cleanup()
  vi.clearAllMocks()
})

const cell = (row: string, column: string) =>
  waitFor(() => {
    const found = document.querySelector(`[row-id="${row}"] [col-id="${column}"]`)
    if (!found) throw new Error(`no ${column} for ${row}`)
    return found as HTMLElement
  })

describe('PORT RISK', () => {
  it('shows every measure for the portfolio, the benchmark and each holding', async () => {
    show()
    expect(await screen.findByText(/over the 756 trading days/)).toBeTruthy()
    expect((await cell('portfolio', 'volatility')).textContent).toBe('16.00%')
    expect((await cell('benchmark', 'volatility')).textContent).toBe('12.00%')
    expect((await cell('position:AAA', 'risk_share')).textContent).toBe('75.00%')
    expect((await cell('position:BBB', 'kurtosis')).textContent).toBe('3.20')
    expect(asked()[0]).toMatchObject({ account: '9999', window: '3Y', without: [] })
  })

  it('explains the figure that is clicked', async () => {
    show()
    expect(await screen.findByText('Portfolio: Volatility')).toBeTruthy()
    await userEvent.click(await cell('position:AAA', 'risk_share'))
    expect(await screen.findByText('AAA: Risk share')).toBeTruthy()
    expect(screen.getByText(/Weight 60.00% × 1.2500/)).toBeTruthy()
    await userEvent.click(await cell('portfolio', 'sharpe'))
    expect(await screen.findByText('Portfolio: Sharpe')).toBeTruthy()
  })

  it('shows one group of measures at a time when asked', async () => {
    show()
    await cell('portfolio', 'volatility')
    await userEvent.click(screen.getByRole('button', { name: 'Losses' }))
    await cell('portfolio', 'var95')
    await waitFor(() => expect(document.querySelector('[col-id="volatility"]')).toBeNull())
  })

  it('offers to leave out the holding that cuts the window, and to put it back', async () => {
    show({ ...RISK, limit: { symbols: ['BBB'], rate: null, others: true } })
    await userEvent.click(await screen.findByRole('button', { name: /Leave BBB out/ }))
    await waitFor(() => expect(asked().at(-1)).toMatchObject({ without: ['BBB'] }))
    cleanup()
    const out = { symbol: 'BBB', ticker: 'BBB.TO', value: 4000, by_user: true }
    show({ ...RISK, left_out: [{ ...out, reason: 'left out by you' }] })
    expect(await screen.findByText(/Without BBB \(\$4,000\): left out by you/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Put BBB back' })).toBeTruthy()
  })

  it('blames the exchange rate when that is what is missing', async () => {
    show({ ...RISK, limit: { symbols: ['AAA', 'BBB'], rate: 'USD/CAD', others: false } })
    expect(
      await screen.findByText(/the USD\/CAD rate stored here does. It is needed for AAA, BBB/),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: /out to go back/ })).toBeNull()
  })

  it('shows only bad figures in red', async () => {
    const [aaa] = RISK.positions
    if (!aaa) throw new Error('no position')
    const hedge = { ...aaa, within: { ...aaa.within, risk_share: -3 } }
    show({ ...RISK, positions: [hedge] })
    expect((await cell('position:AAA', 'risk_share')).className).not.toContain('text-down')
    expect((await cell('position:AAA', 'worst_day')).className).toContain('text-down')
  })

  it('asks again, dimmed, when the benchmark has been changed', async () => {
    const client = show()
    await screen.findByText(/over the 756 trading days/)
    answer = () => new Promise(() => {})
    client.setQueryData(
      ['portfolio-benchmarks'],
      [{ ...benchmark, saved_at: '2026-12-27T12:00:00Z' }],
    )
    expect(await screen.findByText('Calculating…')).toBeTruthy()
  })

  it('keeps the figures, dimmed, while another window loads', async () => {
    show()
    await screen.findByText(/over the 756 trading days/)
    answer = () => new Promise(() => {})
    await userEvent.click(screen.getByRole('button', { name: '5Y' }))
    expect(screen.getByText('Calculating…')).toBeTruthy()
    expect(screen.getByText('Every measure').closest('[aria-busy="true"]')).toBeTruthy()
  })

  it('groups the risk, and shows how much of the portfolio a past fall covers', async () => {
    show()
    const where = (await screen.findByText('Where the risk is')).closest('section') as HTMLElement
    await userEvent.click(within(where).getByRole('button', { name: 'Sector' }))
    expect(within(where).getByRole('row', { name: /^Energy/ }).textContent).toContain('75.0%')
    const falls = screen.getByText(/when the market fell/).closest('section') as HTMLElement
    expect(within(falls).getByRole('row', { name: /^Part that had/ }).textContent).toContain('60%')
    expect(within(falls).getByRole('row', { name: /^On that part/ }).textContent).toContain(
      '-1,800',
    )
    expect(within(falls).getByTitle('Its prices start on 2022-03-01').textContent).toBe('—')
  })

  it('says why nothing is measured, and when loading fails', async () => {
    const reason = "CCC.TO isn't in the database"
    const left_out = [{ symbol: 'CCC', ticker: 'CCC.TO', value: 10, reason, by_user: false }]
    show({ ...RISK, portfolio: null, start: null, end: null, positions: [], left_out })
    expect(await screen.findByText(/None of the holdings can be measured/)).toBeTruthy()
    expect(screen.getByText(/CCC.TO isn't in the database/)).toBeTruthy()
    cleanup()
    show()
    answer = () => ({ error: {} })
    expect(await screen.findByText('Could not measure the risk')).toBeTruthy()
  })
})
