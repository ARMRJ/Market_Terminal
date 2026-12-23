import { argsFor, completeSeries, matchScore, seriesFragment, seriesName } from './command'

describe('seriesFragment', () => {
  it('is the last token being typed', () => {
    expect(seriesFragment('aapl ms')).toBe('MS')
  })

  it('is the operand after a ratio or spread operator', () => {
    expect(seriesFragment('AAPL/ms')).toBe('MS')
    expect(seriesFragment('USDCAD~eur')).toBe('EUR')
  })

  it('is empty after a space or an operator', () => {
    expect(seriesFragment('AAPL ')).toBe('')
    expect(seriesFragment('AAPL/')).toBe('')
    expect(seriesFragment('')).toBe('')
  })
})

describe('completeSeries', () => {
  it('replaces the fragment and adds a space', () => {
    expect(completeSeries('aapl ms', 'MSFT')).toBe('aapl MSFT ')
  })

  it('keeps the first operand of a derived series', () => {
    expect(completeSeries('AAPL/ms', 'MSFT')).toBe('AAPL/MSFT ')
  })
})

describe('seriesName', () => {
  it('uses the code part of the id', () => {
    expect(seriesName('FX:USDCAD', ['FX:USDCAD', 'FX:EURCAD'])).toBe('USDCAD')
  })

  it('uses the full id when another series shares the code', () => {
    expect(seriesName('RATE:X', ['RATE:X', 'MACRO:X'])).toBe('RATE:X')
  })
})

describe('matchScore', () => {
  it('shows every function for an empty search', () => {
    expect(matchScore('MON', 'Market monitor', '')).toBe(1)
  })

  it('ranks an exact function in last position highest', () => {
    expect(matchScore('G', 'Graph', 'aapl g')).toBe(1)
  })

  it('matches a partly typed function', () => {
    expect(matchScore('MON', 'Market monitor', 'mo')).toBe(0.8)
  })

  it('accepts the function first, ranked slightly lower', () => {
    expect(matchScore('G', 'Graph', 'g aapl')).toBeCloseTo(0.9)
  })

  it('falls back to the title', () => {
    expect(matchScore('MON', 'Market monitor', 'monitor')).toBe(0.3)
  })

  it('hides functions that do not match', () => {
    expect(matchScore('MON', 'Market monitor', 'aapl g')).toBe(0)
  })
})

describe('argsFor', () => {
  it('strips the trailing function', () => {
    expect(argsFor('G', 'aapl msft g')).toEqual(['AAPL', 'MSFT'])
  })

  it('strips a leading function', () => {
    expect(argsFor('G', 'g aapl')).toEqual(['AAPL'])
  })

  it('returns no args for the function alone', () => {
    expect(argsFor('MON', 'mon')).toEqual([])
  })

  it('returns no args when the item was picked by title', () => {
    expect(argsFor('MON', 'monitor')).toEqual([])
  })
})
