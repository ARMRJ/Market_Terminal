import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerScreen } from '@/screens/registry'
import { CommandBar } from './CommandBar'
import { useCommandBar } from './commandBarStore'
import { TitleBar } from './TitleBar'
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

registerScreen({
  mnemonic: 'SHEET',
  title: 'Adds tickers',
  description: '',
  argsMode: 'append',
  component: ({ args }) => <p>sheet {args.join(' ')}</p>,
})

function Shell() {
  useShortcuts()
  return (
    <>
      <TitleBar />
      <CommandBar />
      <Workspace />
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

it('shows a focused command field on a new tab and runs the command typed there', async () => {
  expect(field().value).toBe('')
  expect(document.activeElement).toBe(field())
  await userEvent.keyboard('aapl tst{Enter}')
  expect(screen.getByText('showing AAPL')).toBeTruthy()
  expect(field()).toBeTruthy()
  expect(field().value).toBe('')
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

it('keeps the command field visible and opens suggestions on a tab with panels', async () => {
  act(() => useTabs.getState().openPanel('TST', []))
  await userEvent.keyboard('g')
  expect(field()).toBeTruthy()
  expect(field().value).toBe('g')
  expect(screen.getByRole('listbox')).toBeTruthy()
})

it('keeps the command field available while switching tabs', () => {
  act(() => useTabs.getState().openPanel('TST', []))
  const loadedTab = useTabs.getState().activeId
  act(() => useTabs.getState().newTab())
  expect(field()).toBeTruthy()
  act(() => useTabs.getState().activate(loadedTab))
  expect(field()).toBeTruthy()
  expect(screen.getByText('showing')).toBeTruthy()
})

it('runs a suggestion clicked with the mouse', async () => {
  await userEvent.keyboard('aapl tst')
  await userEvent.click(screen.getByRole('option', { name: /test screen/i }))
  expect(screen.getByText('showing AAPL')).toBeTruthy()
  expect(field().value).toBe('')
  expect(screen.queryByRole('listbox')).toBeNull()
})

const activePanels = () => {
  const { tabs, activeId } = useTabs.getState()
  return tabs.find((t) => t.id === activeId)?.panels ?? []
}

it('replaces the loaded function instead of splitting the page', async () => {
  act(() => useTabs.getState().openPanel('TST', ['MSFT']))
  await userEvent.keyboard('nosec{Enter}')
  expect(activePanels().map((p) => p.mnemonic)).toEqual(['NOSEC'])
  expect(screen.queryByText('showing MSFT')).toBeNull()
  expect(screen.getByText('pages')).toBeTruthy()
})

it('replaces only the newest panel of a page that is already split', async () => {
  act(() => {
    useTabs.getState().openPanel('TST', ['MSFT'])
    useTabs.getState().openPanel('TST', ['IBM'])
  })
  await userEvent.keyboard('nosec{Enter}')
  expect(activePanels().map((p) => p.mnemonic)).toEqual(['TST', 'NOSEC'])
  expect(screen.getByText('showing MSFT')).toBeTruthy()
})

it('keeps the settings when the same function is run again', async () => {
  act(() => useTabs.getState().openPanel('TST', ['MSFT']))
  act(() => useTabs.getState().setPanelState(activePanels()[0]?.id ?? '', { range: '1Y' }))
  await userEvent.keyboard('aapl tst{Enter}')
  expect(activePanels()).toMatchObject([{ args: ['AAPL'], state: { range: '1Y' } }])
})

it('starts a new sheet rather than editing the open one', async () => {
  act(() => useTabs.getState().openPanel('SHEET', ['MSFT']))
  const before = activePanels()[0]?.id
  act(() => useTabs.getState().setPanelState(before ?? '', { sheet: 'Sheet' }))
  await userEvent.keyboard('aapl sheet{Enter}')
  expect(activePanels()).toHaveLength(1)
  expect(activePanels()[0]).toMatchObject({ mnemonic: 'SHEET', args: ['AAPL'] })
  expect(activePanels()[0]?.id).not.toBe(before)
  expect(activePanels()[0]?.state).toBeUndefined()
})

it('shows clicked tickers in an open panel', async () => {
  act(() => useTabs.getState().openPanel('TST', []))
  await userEvent.keyboard('aapl')
  await userEvent.click(screen.getByRole('option', { name: /show aapl/i }))
  expect(screen.getByText('showing AAPL')).toBeTruthy()
})

it('closes the suggestions on a click elsewhere and brings them back with the focus', async () => {
  act(() => useTabs.getState().openPanel('TST', ['MSFT']))
  await userEvent.keyboard('aapl tst')
  await userEvent.click(screen.getByText('showing MSFT'))
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(field().value).toBe('aapl tst')
  act(() => field().focus())
  expect(screen.getByRole('listbox')).toBeTruthy()
  await userEvent.keyboard('{Enter}')
  expect(screen.getByText('showing AAPL')).toBeTruthy()
})

it('reopens closed suggestions with Enter, then runs the command', async () => {
  await userEvent.keyboard('aapl tst{Control>}k{/Control}')
  expect(screen.queryByRole('listbox')).toBeNull()
  await userEvent.keyboard('{Enter}')
  expect(screen.getByRole('listbox')).toBeTruthy()
  expect(screen.queryByText('showing AAPL')).toBeNull()
  await userEvent.keyboard('{Enter}')
  expect(screen.getByText('showing AAPL')).toBeTruthy()
})

it('clears the text with Escape when the suggestions are already closed', async () => {
  await userEvent.keyboard('aapl{Control>}k{/Control}')
  expect(field().value).toBe('aapl')
  await userEvent.keyboard('{Escape}')
  expect(field().value).toBe('')
})

it('starts a new tab with an empty, focused field and no suggestions', async () => {
  await userEvent.keyboard('aapl')
  act(() => useTabs.getState().newTab())
  expect(field().value).toBe('')
  expect(document.activeElement).toBe(field())
  expect(screen.queryByRole('listbox')).toBeNull()
})

it('starts a new tab without suggestions when text was left in the field', async () => {
  act(() => useTabs.getState().openPanel('TST', ['MSFT']))
  await userEvent.keyboard('aapl')
  await userEvent.click(screen.getByRole('button', { name: 'New tab' }))
  expect(field().value).toBe('')
  expect(document.activeElement).toBe(field())
  expect(screen.queryByRole('listbox')).toBeNull()
})

it('focuses the field when an empty tab is clicked', async () => {
  const emptyTab = useTabs.getState().activeId
  act(() => {
    useTabs.getState().newTab()
    useTabs.getState().openPanel('TST', ['MSFT'])
  })
  await userEvent.click(screen.getAllByRole('tab', { selected: false }).at(-1) as HTMLElement)
  expect(useTabs.getState().activeId).toBe(emptyTab)
  await waitFor(() => expect(document.activeElement).toBe(field()))
  expect(screen.queryByRole('listbox')).toBeNull()
})

it('treats a click on the prompt as a click in the field', async () => {
  await userEvent.keyboard('aapl ')
  await userEvent.click(screen.getByText('>'))
  expect(document.activeElement).toBe(field())
  expect(screen.getByRole('listbox')).toBeTruthy()
  await userEvent.keyboard('tst{Enter}')
  expect(screen.getByText('showing AAPL')).toBeTruthy()
})

const selected = () => screen.queryByRole('option', { selected: true })

it('selects the first suggestion each time the list opens', async () => {
  await userEvent.keyboard('{Control>}k{/Control}')
  const first = selected()?.textContent
  expect(first).toBeTruthy()
  await userEvent.keyboard('{ArrowDown}')
  expect(selected()?.textContent).not.toBe(first)
  await userEvent.keyboard('{Escape}{Control>}k{/Control}')
  expect(selected()?.textContent).toBe(first)
})

it('selects a panel of the new tab when the field is reopened there', async () => {
  act(() => useTabs.getState().openPanel('TST', ['MSFT']))
  const other = useTabs.getState().activeId
  act(() => {
    useTabs.getState().newTab()
    useTabs.getState().openPanel('TST', ['IBM'])
    useTabs.getState().openPanel('TST', ['KO'])
  })
  await userEvent.keyboard('aapl ')
  act(() => useTabs.getState().activate(other))
  await userEvent.click(field())
  expect(selected()?.textContent).toMatch(/show aapl/i)
  await userEvent.keyboard('{Enter}')
  expect(screen.getByText('showing AAPL')).toBeTruthy()
})

it('offers typed tickers only to panels that show securities', () => {
  act(() => useTabs.getState().openPanel('NOSEC', []))
  act(() => useCommandBar.getState().show('aapl'))
  expect(field().value).toBe('aapl')
  expect(screen.queryByText('This tab')).toBeNull()
  act(() => useTabs.getState().openPanel('TST', []))
  expect(screen.getAllByRole('option', { name: /show aapl/i })).toHaveLength(1)
})
