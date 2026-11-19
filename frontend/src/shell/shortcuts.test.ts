import { type KeyInput, shortcutFor } from './shortcuts'

const key = (overrides: Partial<KeyInput>): KeyInput => ({
  key: '',
  code: '',
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...overrides,
})

describe('Ctrl shortcuts (desktop window)', () => {
  it.each([
    [{ key: 't', code: 'KeyT' }, { type: 'newTab' }],
    [{ key: 'w', code: 'KeyW' }, { type: 'closeTab' }],
    [{ key: 'k', code: 'KeyK' }, { type: 'toggleCommandBar' }],
    [
      { key: 'Tab', code: 'Tab' },
      { type: 'offset', delta: 1 },
    ],
    [
      { key: 'Tab', code: 'Tab', shiftKey: true },
      { type: 'offset', delta: -1 },
    ],
    [
      { key: '3', code: 'Digit3' },
      { type: 'index', index: 2 },
    ],
    [
      { key: '9', code: 'Digit9' },
      { type: 'index', index: -1 },
    ],
  ])('%o', (input, expected) => {
    expect(shortcutFor(key({ ...input, ctrlKey: true }))).toEqual(expected)
  })
})

describe('Alt shortcuts (work in the browser too)', () => {
  it.each([
    [{ code: 'KeyT' }, { type: 'newTab' }],
    [{ code: 'KeyW' }, { type: 'closeTab' }],
    [{ code: 'BracketLeft' }, { type: 'offset', delta: -1 }],
    [{ code: 'BracketRight' }, { type: 'offset', delta: 1 }],
    [{ code: 'Digit1' }, { type: 'index', index: 0 }],
    [{ code: 'Digit9' }, { type: 'index', index: -1 }],
  ])('%o', (input, expected) => {
    // e.key deliberately odd: Alt can change it on some layouts.
    expect(shortcutFor(key({ ...input, key: '†', altKey: true }))).toEqual(expected)
  })
})

describe('no shortcut', () => {
  it('ignores plain letters (they open the command bar instead)', () => {
    expect(shortcutFor(key({ key: 't', code: 'KeyT' }))).toBeNull()
  })

  it('ignores Ctrl+Alt combinations', () => {
    expect(shortcutFor(key({ key: 't', code: 'KeyT', ctrlKey: true, altKey: true }))).toBeNull()
  })

  it('ignores Alt+Shift combinations', () => {
    expect(shortcutFor(key({ code: 'KeyT', altKey: true, shiftKey: true }))).toBeNull()
  })
})
