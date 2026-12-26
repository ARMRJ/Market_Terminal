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
const createPlaceMap = vi.hoisted(() => vi.fn())
vi.mock('@/charts/placeMap', () => ({ createPlaceMap })) // jsdom has no WebGL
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
const ontario: Place = {
  ...uk,
  id: 2,
  region: 'Ontario',
  country: 'Canada',
  country_code: 'CA',
  timezone: 'America/Toronto',
}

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

const FRAME = Date.parse('2026-12-24T17:36:00Z') / 1000
const setRadar = vi.fn()
const destroy = vi.fn()

function show(args: string[], places: Place[], report = weather) {
  GET.mockImplementation(async (path: string) => ({
    data: path.endsWith('/places')
      ? { places, error: null }
      : path.includes('/radar/')
        ? path.endsWith('.png')
          ? undefined
          : { kind: 'rain', frames: [FRAME - 360, FRAME], max_zoom: 8, source: 'EC', error: null }
        : report,
  }))
  createPlaceMap.mockReturnValue({ setRadar, destroy })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Panel args={args} />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  for (const mock of [GET, createPlaceMap, setRadar, destroy]) mock.mockReset()
})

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

  it('shows radar around the place, newest image first, until switched off', async () => {
    show(['LONDON'], [ontario])
    expect(await screen.findByText(/^12:36/)).toBeTruthy() // the place's own time
    expect(createPlaceMap.mock.calls[0]?.[2]).toEqual({ lat: ontario.lat, lon: ontario.lon })
    const shown = setRadar.mock.calls.at(-1)?.[0]
    expect(shown.tiles).toHaveLength(1)
    expect(shown.current).toContain(`/api/weather/radar/rain/${FRAME}/`)
    await userEvent.click(screen.getByRole('button', { name: 'Snow' }))
    expect(setRadar.mock.calls.at(-1)?.[0].current).toContain('/radar/snow/')
    await userEvent.click(screen.getByRole('button', { name: 'Off' }))
    expect(destroy).toHaveBeenCalled()
  })

  it('has no radar outside its area', async () => {
    show(['LONDON'], [uk])
    expect(await screen.findByText(/Radar is only available/)).toBeTruthy()
    expect(createPlaceMap).not.toHaveBeenCalled()
  })

  it('puts an icon before the conditions in both tables', async () => {
    const row = {
      source: 'EC',
      filled: [],
      condition: 'Light Rain',
      precip_chance: null,
      precip_mm: null,
      wind_gust: null,
      uv: null,
    }
    show(['LONDON'], [uk], {
      ...weather,
      hours: [
        {
          ...row,
          time: '2026-12-24T18:00:00Z',
          temperature: 14,
          feels_like: null,
          wind_speed: null,
          wind_direction: null,
        },
      ],
      days: [
        {
          ...row,
          date: '2026-12-24',
          condition: 'Sunny',
          summary: 'Sunny.',
          night_summary: null,
          high: 16,
          low: 2,
          sunrise: null,
          sunset: null,
        },
      ],
    })
    const hours = await screen.findByRole('table', { name: 'Next 48 hours' })
    expect(hours.querySelector('[data-condition="rain"]')).toBeTruthy()
    const days = screen.getByRole('table', { name: 'Next 14 days' })
    expect(days.querySelector('[data-condition="clear"]')).toBeTruthy()
  })

  it('says when nothing matches', async () => {
    show(['XYZZY'], [])
    expect(await screen.findByText(/No place found/)).toBeTruthy()
  })
})
