import type { SeriesData } from '@/api/client'
import { precisionOf, toLines } from './lines'

const series = (id: string, values: number[]): SeriesData => ({
  series: {
    id,
    title: id,
    unit: '',
    frequency: '',
    description: '',
    sources: [],
    first_date: null,
    last_date: null,
    as_of: null,
    last_ingest: null,
  },
  points: values.map((value, i) => ({ time: `2026-11-${10 + i}`, value })),
})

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

describe('toLines', () => {
  const palette = ['#a', '#b']

  it('puts the second series on the left axis and the rest on the right', () => {
    const lines = toLines(
      [series('FX:USDCAD', [1.4]), series('RATE:CA', [2.5]), series('X', [1])],
      palette,
    )
    expect(lines.map((l) => l.axis)).toEqual(['right', 'left', 'right'])
  })

  it('cycles the palette and keeps points', () => {
    const lines = toLines([series('A', [1.25, 1.5]), series('B', [2]), series('C', [3])], palette)
    expect(lines.map((l) => l.color)).toEqual(['#a', '#b', '#a'])
    expect(lines[0]?.points).toEqual([
      { time: '2026-11-10', value: 1.25 },
      { time: '2026-11-11', value: 1.5 },
    ])
    expect(lines[0]?.precision).toBe(2)
  })
})
