import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PanelState } from '@/shell/tabsStore'
import { getScreen } from '../registry'
import './WxScreen'
import type { Place, Weather } from './weather'

const GET = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({ api: { GET }, errorMessage: (_: unknown, f: string) => f }))

const uk: Place = {
  id: 1,
  name: 'London',
  region: 'England',
  country: 'United Kingdom',
  country_code: 'GB',
  lat: 51.5,
  lon: -0.13,
  timezone: 'Europe/London',
}
const ontario: Place = { ...uk, id: 2, region: 'Ontario', country: 'Canada', country_code: 'CA' }

const weather: Weather = {
  current: {
    source: 'EC',
    filled: ['uv'],
    time: '2026-12-24T17:00:00Z',
    condition: 'Light Rain',
    temperature: 14.6,
    feels_like: null,
    humidity: 88,
    dew_point: 12.6,
    pressure: 1001,
    visibility: null,
    wind_speed: 49,
    wind_gust: 67,
    wind_direction: 158,
    uv: 3,
  },
  hours: [],
  days: [],
  alerts: { covered: true, alerts: [], fetched_at: null, error: 'down' },
  official_source: 'EC',
  fallback_source: 'Open-Meteo',
  site: 'London',
  site_distance_km: 4,
  issued: null,
  fetched_at: null,
  notes: [],
  errors: ['Could not reach EC'],
}

function Panel({ args }: { args: string[] }) {
  const [state, setState] = useState<PanelState>({})
  const Wx = getScreen('WX')?.component
  if (!Wx) return null
  return (
    <Wx
      args={args}
      setArgs={() => {}}
      state={state}
      setState={(patch) => setState((s) => ({ ...s, ...patch }))}
      openPanel={() => {}}
    />
  )
}

function show(args: string[], places: Place[]) {
  GET.mockImplementation(async (path: string) => ({
    data: path.endsWith('/places') ? { places, error: null } : weather,
  }))
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Panel args={args} />
    </QueryClientProvider>,
  )
}

afterEach(() => GET.mockReset())

describe('WX', () => {
  it('asks which place when several match, then shows the one picked', async () => {
    show(['LONDON'], [uk, ontario])
    await userEvent.click(await screen.findByText('London, Ontario, Canada'))
    expect(await screen.findByText('14.6°')).toBeTruthy()
    const call = GET.mock.calls.find(([path]) => path === '/api/weather')
    expect(call?.[1].params.query).toMatchObject({ country: 'CA' })
    await userEvent.click(screen.getByText('Change'))
    expect(await screen.findByText('Which one?')).toBeTruthy()
  })

  it('goes straight to a single match, marks filled values and admits what it can’t load', async () => {
    show(['LONDON'], [ontario])
    expect((await screen.findByText('3')).getAttribute('title')).toBe('From Open-Meteo')
    expect(screen.getByText('88%').getAttribute('title')).toBeNull()
    expect(screen.getByText('Alerts unavailable')).toBeTruthy()
    expect(screen.queryByText('No alerts in force')).toBeNull()
    expect(screen.getByText('Could not reach EC')).toBeTruthy()
  })

  it('says when nothing matches', async () => {
    show(['XYZZY'], [])
    expect(await screen.findByText(/No place found/)).toBeTruthy()
  })
})
