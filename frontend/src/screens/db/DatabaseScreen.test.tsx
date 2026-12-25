import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SeriesInfo } from '@/api/client'
import type { PanelState } from '@/shell/tabsStore'
import { getScreen } from '../registry'
import './DatabaseScreen'

const GET = vi.hoisted(() => vi.fn())
const save_export = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({ api: { GET }, errorMessage: (_: unknown, f: string) => f }))
vi.mock('@/shell/bridge', () => ({ nativeApi: async () => ({ save_export }) }))

const cpi = {
  id: 'MACRO:TEST',
  title: 'Test prices',
  asset_class: 'MACRO',
  source_name: 'Test source',
  unit: 'Index',
  frequency: 'Monthly',
  attributes: {},
  updating: false,
  built_in: true,
} as unknown as SeriesInfo

function Panel({ initial }: { initial: PanelState }) {
  const [state, setState] = useState<PanelState>(initial)
  const Db = getScreen('DB')?.component
  if (!Db) return null
  return (
    <Db
      args={[]}
      setArgs={() => {}}
      state={state}
      setState={(patch) => setState((s) => ({ ...s, ...patch }))}
      openPanel={() => {}}
    />
  )
}

function show(initial: PanelState) {
  GET.mockImplementation(async (path: string) => ({
    response: { status: 200 },
    data:
      path === '/api/series'
        ? [cpi]
        : path === '/api/series/{series_id}'
          ? {
              series: cpi,
              points: [
                { time: '2026-10-01', value: 160.5 },
                { time: '2026-11-01', value: 161.2 },
              ],
              bars: null,
              dividends: [],
              capital_gains: [],
              splits: [],
            }
          : { last_backup: null, backup_error: null, duplicates: [] },
  }))
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Panel initial={initial} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  GET.mockReset()
  save_export.mockReset()
})

describe('DB', () => {
  it('opens a clicked series and exports it for the chosen dates', async () => {
    save_export.mockResolvedValue('/home/me/test.xlsx')
    show({ from: '2026-11-01' })
    await userEvent.click(await screen.findByText('Test prices'))
    expect(await screen.findByText('1 row')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Export to Excel (1)' }))
    expect(await screen.findByText('Saved to /home/me/test.xlsx')).toBeTruthy()
    expect(save_export.mock.calls[0]?.[0]).toBe('ids=MACRO%3ATEST&start=2026-11-01')
  })

  it('never loads an open series that has been removed, which would add it back', async () => {
    show({ open: 'EQ:GONE' })
    const button = await screen.findByRole('button', { name: 'Export to Excel (0)' })
    await screen.findByText(/^1 series/)
    expect(button).toHaveProperty('disabled', true)
    expect(GET.mock.calls.some(([path]) => path === '/api/series/{series_id}')).toBe(false)
  })
})
