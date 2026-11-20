import { changeOver, percentChange, precisionOf, rebase } from './lines'

const pts = (...values: number[]) => values.map((value, i) => ({ time: `2026-11-1${i}`, value }))

describe('precisionOf', () => {
  it('uses the most decimals present', () => {
    expect(precisionOf([1.43, 1.4326, 1.4])).toBe(4)
  })

  it('is 0 for whole numbers and empty input', () => {
    expect(precisionOf([100, 2])).toBe(0)
    expect(precisionOf([])).toBe(0)
  })

  it('caps very long decimals', () => {
    expect(precisionOf([0.1 + 0.2])).toBe(6)
  })
})

/** Compare number lists with a tolerance: these are floating-point ratios. */
function expectClose(actual: number[], expected: number[]) {
  expect(actual).toHaveLength(expected.length)
  actual.forEach((v, i) => {
    expect(v).toBeCloseTo(expected[i] ?? Number.NaN, 9)
  })
}

describe('rebase and percentChange', () => {
  it('indexes to 100 at the first value', () => {
    expectClose(
      rebase(pts(50, 55, 40)).map((p) => p.value),
      [100, 110, 80],
    )
  })

  it('expresses change since the first value in percent', () => {
    expectClose(
      percentChange(pts(50, 55, 40)).map((p) => p.value),
      [0, 10, -20],
    )
  })

  it('skips a zero base rather than dividing by zero', () => {
    expect(rebase(pts(0, 2, 4)).map((p) => p.value)).toEqual([0, 100, 200])
  })

  it('returns nothing for an all-zero or empty series', () => {
    expect(rebase(pts(0, 0))).toEqual([])
    expect(rebase([])).toEqual([])
  })
})

describe('changeOver', () => {
  it('is the first-to-last change in percent', () => {
    expect(changeOver(pts(200, 210, 250))).toBeCloseTo(25)
  })

  it('is null with fewer than two points', () => {
    expect(changeOver(pts(1))).toBeNull()
    expect(changeOver([])).toBeNull()
  })
})
