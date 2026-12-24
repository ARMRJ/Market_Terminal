import { initialTabs, shortArgs, tabLabel, useTabs } from './tabsStore'

const state = () => useTabs.getState()
const ids = () => state().tabs.map((t) => t.id)
const firstLabel = () => {
  const tab = state().tabs[0]
  if (!tab) throw new Error('no tabs')
  return tabLabel(tab)
}

beforeEach(() => {
  useTabs.setState(initialTabs())
})

describe('tabs', () => {
  it('starts with one blank tab selected', () => {
    expect(state().tabs).toHaveLength(1)
    expect(state().activeId).toBe(ids()[0])
  })

  it('opens a new tab and selects it', () => {
    state().newTab()
    expect(state().tabs).toHaveLength(2)
    expect(state().activeId).toBe(ids()[1])
  })

  it('selects the right neighbour when the active tab closes', () => {
    state().newTab()
    state().newTab()
    const [a, b, c] = ids()
    state().activate(b ?? '')
    state().closeTab(b ?? '')
    expect(ids()).toEqual([a, c])
    expect(state().activeId).toBe(c)
  })

  it('selects the left neighbour when the last tab in the strip closes', () => {
    state().newTab()
    const [a, b] = ids()
    state().closeTab(b ?? '')
    expect(state().activeId).toBe(a)
  })

  it('keeps the selection when an inactive tab closes', () => {
    state().newTab()
    const [a, b] = ids()
    state().closeTab(a ?? '')
    expect(state().activeId).toBe(b)
  })

  it('replaces the only tab with a fresh one instead of leaving none', () => {
    const [only] = ids()
    state().closeTab(only ?? '')
    expect(state().tabs).toHaveLength(1)
    expect(ids()[0]).not.toBe(only)
  })

  it('reorders by drag', () => {
    state().newTab()
    state().newTab()
    const [a, b, c] = ids()
    state().move(a ?? '', c ?? '')
    expect(ids()).toEqual([b, c, a])
  })

  it('cycles with wrap-around', () => {
    state().newTab()
    const [a, b] = ids()
    expect(state().activeId).toBe(b)
    state().activateOffset(1)
    expect(state().activeId).toBe(a)
    state().activateOffset(-1)
    expect(state().activeId).toBe(b)
  })

  it('selects the last tab with index -1', () => {
    state().newTab()
    state().newTab()
    state().activateIndex(0)
    state().activateIndex(-1)
    expect(state().activeId).toBe(ids()[2])
  })
})

describe('labels and panels', () => {
  it('labels a blank tab "New tab"', () => {
    expect(firstLabel()).toBe('New tab')
  })

  it('labels a tab by its panels until renamed', () => {
    state().openPanel('G', ['AAPL', 'MSFT'])
    state().openPanel('MON', [])
    expect(firstLabel()).toBe('AAPL MSFT G · MON')
    state().rename(state().activeId, '  Macro  ')
    expect(firstLabel()).toBe('Macro')
  })

  it('reverts to the automatic label when renamed to blank', () => {
    state().rename(state().activeId, 'X')
    state().rename(state().activeId, '   ')
    expect(firstLabel()).toBe('New tab')
  })

  it('opens panels in the active tab only and closes them', () => {
    state().newTab()
    state().openPanel('MON', [])
    const [first, second] = state().tabs
    expect(first?.panels).toHaveLength(0)
    expect(second?.panels).toHaveLength(1)
    state().closePanel(second?.panels[0]?.id ?? '')
    expect(state().tabs[1]?.panels).toHaveLength(0)
  })

  it('replaces one panel’s args and relabels the tab', () => {
    state().openPanel('MON', ['AAPL'])
    state().openPanel('G', ['AAPL'])
    const [mon, g] = state().tabs[0]?.panels ?? []
    state().setPanelArgs(mon?.id ?? '', ['AAPL', 'MSFT'])
    const panels = state().tabs[0]?.panels
    expect(panels?.[0]?.args).toEqual(['AAPL', 'MSFT'])
    expect(panels?.[1]).toBe(g)
    expect(firstLabel()).toBe('AAPL MSFT MON · AAPL G')
  })
})

describe('shortArgs', () => {
  it('lists up to three securities, then counts the rest', () => {
    expect(shortArgs([])).toBe('')
    expect(shortArgs(['A', 'B', 'C'])).toBe('A B C')
    expect(shortArgs(['A', 'B', 'C', 'D', 'E'])).toBe('A B C +2')
  })
})
