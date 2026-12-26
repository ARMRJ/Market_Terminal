import {
  argsFor,
  completeSeries,
  matchScore,
  namesFunction,
  parseArgs,
  retarget,
  seriesFragment,
  seriesName,
} from './command'

describe('parseArgs', () => {
  it('upper-cases and splits on whitespace, keeping derived series whole', () => {
    expect(parseArgs(' aapl  msft/spy ')).toEqual(['AAPL', 'MSFT/SPY'])
    expect(parseArgs('   ')).toEqual([])
  })
})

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
    expect(matchScore('PORT', 'My portfolio', '')).toBe(1)
  })

  it('ranks an exact function in last position highest', () => {
    expect(matchScore('G', 'Graph', 'aapl g')).toBe(1)
  })

  it('matches a partly typed function', () => {
    expect(matchScore('PORT', 'My portfolio', 'po')).toBe(0.8)
  })

  it('accepts the function first, ranked slightly lower', () => {
    expect(matchScore('G', 'Graph', 'g aapl')).toBeCloseTo(0.9)
  })

  it('falls back to the title', () => {
    expect(matchScore('PORT', 'My portfolio', 'portfolio')).toBe(0.3)
  })

  it('hides functions that do not match', () => {
    expect(matchScore('PORT', 'My portfolio', 'aapl g')).toBe(0)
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
    expect(argsFor('PORT', 'port')).toEqual([])
  })

  it('returns no args when the item was picked by title', () => {
    expect(argsFor('PORT', 'portfolio')).toEqual([])
  })
})

describe('retarget', () => {
  it('replaces a graph’s securities', () => {
    expect(retarget(['AAPL'], ['MSFT', 'SPY'], 'replace')).toEqual(['MSFT', 'SPY'])
  })

  it('adds to a list without duplicates', () => {
    expect(retarget(['AAPL'], ['MSFT', 'AAPL', 'MSFT'], 'append')).toEqual(['AAPL', 'MSFT'])
  })
})

describe('namesFunction', () => {
  const screens = [
    { mnemonic: 'G', title: 'Graph' },
    { mnemonic: 'PORT', title: 'My portfolio' },
  ]

  it('is true when a function is typed', () => {
    expect(namesFunction(screens, 'aapl g')).toBe(true)
    expect(namesFunction(screens, 'po')).toBe(true)
  })

  it('is false for tickers alone', () => {
    expect(namesFunction(screens, 'msft spy')).toBe(false)
  })
})
