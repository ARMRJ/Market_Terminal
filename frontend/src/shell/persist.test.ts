import { restoreTabs, snapshot, WORKSPACE_VERSION } from './persist'
import { initialTabs } from './tabsStore'

const saved = {
  version: 1,
  activeId: 'tab-2',
  tabs: [
    { id: 'tab-1', customTitle: null, panels: [{ id: 'p-1', mnemonic: 'GP', args: ['AAPL'] }] },
    {
      id: 'tab-2',
      customTitle: 'Macro',
      panels: [{ id: 'p-2', mnemonic: 'G', args: ['USDCAD'], state: { view: { range: '5Y' } } }],
    },
  ],
}

describe('restoreTabs', () => {
  it('round-trips a snapshot', () => {
    const tabs = restoreTabs(WORKSPACE_VERSION, saved)
    expect(tabs).toEqual(saved)
    expect(tabs && snapshot(tabs)).toEqual(saved)
  })

  it('refuses unknown versions and empty saves', () => {
    expect(restoreTabs(99, saved)).toBeNull()
    expect(restoreTabs(1, { tabs: [] })).toBeNull()
    expect(restoreTabs(1, null)).toBeNull()
  })

  it('drops damaged tabs and panels, keeps the rest', () => {
    const tabs = restoreTabs(1, {
      activeId: 'gone',
      tabs: [
        { nope: true },
        {
          id: 't',
          panels: [{ id: 'p', mnemonic: 'G', args: ['AAPL', 3] }, { mnemonic: 'G' }],
        },
      ],
    })
    expect(tabs?.tabs).toEqual([
      { id: 't', customTitle: null, panels: [{ id: 'p', mnemonic: 'G', args: ['AAPL'] }] },
    ])
    expect(tabs?.activeId).toBe('t') // missing active tab falls back to the first
  })
})

describe('MON panels', () => {
  const restore = (panel: object) =>
    restoreTabs(1, { tabs: [{ id: 't', panels: [{ id: 'p', mnemonic: 'MON', ...panel }] }] })
      ?.tabs[0]?.panels[0]

  it('become W, on the sheet made from the list they showed', () => {
    expect(restore({ args: ['AAPL'], state: { list: 'Tech', poll: '60000' } })).toEqual({
      id: 'p',
      mnemonic: 'W',
      args: ['AAPL'],
      state: { sheet: 'Tech', poll: '60000', adopt: true },
    })
  })

  it('keep their symbols when they had no saved list', () => {
    expect(restore({ args: ['AAPL'] })).toEqual({
      id: 'p',
      mnemonic: 'W',
      args: ['AAPL'],
      state: { adopt: true },
    })
  })
})

describe('snapshot', () => {
  it('keeps only data', () => {
    const state = { ...initialTabs(), newTab: () => {} }
    expect(Object.keys(snapshot(state))).toEqual(['version', 'tabs', 'activeId'])
  })
})
