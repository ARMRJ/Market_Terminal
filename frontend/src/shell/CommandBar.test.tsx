import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerScreen } from '@/screens/registry'
import { CommandBar } from './CommandBar'
import { useCommandBar } from './commandBarStore'
import { useTabs } from './tabsStore'
import { useShortcuts } from './useShortcuts'
import { Workspace } from './Workspace'

registerScreen({
  mnemonic: 'TST',
  title: 'Test screen',
  description: '',
  component: ({ args }) => <p>showing {args.join(' ')}</p>,
})

registerScreen({
  mnemonic: 'NOSEC',
  title: 'Takes no tickers',
  description: '',
  securities: false,
  component: () => <p>pages</p>,
})

function Shell() {
  useShortcuts()
  return (
    <>
      <Workspace />
      <CommandBar />
    </>
  )
}

beforeEach(() => {
  // cmdk needs these; jsdom has neither.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('fetch', async () => new Response('[]', { status: 200 }))
  useCommandBar.getState().hide()
  useTabs.getState().newTab()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Shell />
    </QueryClientProvider>,
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const field = () => screen.getByRole<HTMLInputElement>('combobox')

it('shows an empty, focused field on a new tab and runs the command typed there', async () => {
  expect(field().value).toBe('')
  expect(document.activeElement).toBe(field())
  await userEvent.keyboard('aapl tst{Enter}')
  expect(screen.getByText('showing AAPL')).toBeTruthy()
  expect(screen.queryByRole('combobox')).toBeNull()
})

it('sends typing and Ctrl+K to the field instead of opening the pop-up', async () => {
  act(() => field().blur())
  await userEvent.keyboard('tst')
  expect(field().value).toBe('tst')
  act(() => field().blur())
  await userEvent.keyboard('{Control>}k{/Control}')
  expect(document.activeElement).toBe(field())
  expect(field().value).toBe('tst')
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.keyboard('{Escape}')
  expect(field().value).toBe('')
})

it('still opens the pop-up on a tab with panels', async () => {
  act(() => useTabs.getState().openPanel('TST', []))
  await userEvent.keyboard('g')
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(field().value).toBe('g')
})

it('offers typed tickers only to panels that show securities', () => {
  act(() => useTabs.getState().openPanel('NOSEC', []))
  act(() => useCommandBar.getState().show('aapl'))
  expect(field().value).toBe('aapl')
  expect(screen.queryByText('This tab')).toBeNull()
  act(() => useTabs.getState().openPanel('TST', []))
  expect(screen.getAllByRole('option', { name: /show aapl/i })).toHaveLength(1)
})
