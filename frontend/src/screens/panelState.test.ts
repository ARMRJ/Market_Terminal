import { sameShape } from './panelState'

describe('sameShape', () => {
  it('accepts values shaped like the fallback', () => {
    expect(sameShape(['MA'], [] as string[])).toBe(true)
    expect(sameShape('line', 'candles')).toBe(true)
    expect(sameShape({ range: '1Y' }, { range: '6M' })).toBe(true)
    expect(sameShape(false, true)).toBe(true)
  })

  it('rejects missing or differently shaped values', () => {
    expect(sameShape(undefined, 'x')).toBe(false)
    expect(sameShape(null, {})).toBe(false)
    expect(sameShape('MA', [] as string[])).toBe(false)
    expect(sameShape(['a'], {})).toBe(false)
    expect(sameShape(3, 'x')).toBe(false)
  })
})
