import { addSymbols, decimalsFor, formatSigned, formatVolume, removeSymbol } from './watchlist'

describe('addSymbols', () => {
  it('appends upper-cased symbols from spaces or commas, skipping duplicates', () => {
    expect(addSymbols(['AAPL'], 'msft, aapl  ry.to')).toEqual(['AAPL', 'MSFT', 'RY.TO'])
  })

  it('ignores blank input', () => {
    expect(addSymbols(['AAPL'], '  ')).toEqual(['AAPL'])
  })
})

describe('removeSymbol', () => {
  it('removes only that symbol', () => {
    expect(removeSymbol(['AAPL', 'MSFT'], 'AAPL')).toEqual(['MSFT'])
  })
})

describe('decimalsFor', () => {
  it('keeps FX precision', () => {
    expect(decimalsFor([1.4326, 1.4291])).toBe(4)
  })

  it('caps float noise on prices', () => {
    expect(decimalsFor([232.6999969482422, 230.4])).toBe(2)
  })

  it('shows a rate as published', () => {
    expect(decimalsFor([2.25, 2.5])).toBe(2)
  })

  it('allows more decimals for small prices', () => {
    expect(decimalsFor([0.000123, null])).toBe(6)
  })

  it('defaults to 2 without data', () => {
    expect(decimalsFor([null])).toBe(2)
  })
})

describe('formatSigned', () => {
  it('signs gains and losses', () => {
    expect(formatSigned(2.3, 2)).toBe('+2.30')
    expect(formatSigned(-0.4, 2, '%')).toBe('−0.40%')
  })

  it('shows zero (and values that round to zero) unsigned', () => {
    expect(formatSigned(0, 2)).toBe('0.00')
    expect(formatSigned(-0.001, 2)).toBe('0.00')
  })

  it('shows a dash for missing values', () => {
    expect(formatSigned(null, 2)).toBe('—')
  })
})

describe('formatVolume', () => {
  it('abbreviates', () => {
    expect(formatVolume(55_000_000)).toBe('55.0M')
    expect(formatVolume(1234)).toBe('1.2K')
    expect(formatVolume(999)).toBe('999')
    expect(formatVolume(null)).toBe('—')
  })
})
