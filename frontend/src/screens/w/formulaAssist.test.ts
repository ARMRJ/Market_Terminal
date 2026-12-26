import { FUNCTIONS } from './formula'
import { assist, FUNCTION_HELP } from './formulaAssist'

const COLUMNS = [
  { id: 'symbol', header: 'Symbol' },
  { id: 'last', header: 'Last' },
  { id: 'qty', header: 'Qty' },
  { id: 'cost', header: 'Avg cost' },
  { id: 'low', header: '52W Low' },
]
/** Help with the caret at `|`. */
const at = (marked: string, exclude?: string) =>
  assist(marked.replace('|', ''), marked.indexOf('|'), COLUMNS, exclude)
const labels = (marked: string, exclude?: string) =>
  at(marked, exclude).suggestions.map((s) => s.label)
/** The text after taking the first suggestion. */
const take = (marked: string) => {
  const { suggestions, from, to } = at(marked)
  const text = marked.replace('|', '')
  return text.slice(0, from) + suggestions[0]?.insert + text.slice(to)
}

it('describes every function there is, and no others', () => {
  expect(Object.keys(FUNCTION_HELP).sort()).toEqual([...FUNCTIONS])
})

describe('suggestions', () => {
  it('offer everything right after =', () => {
    expect(labels('=|').slice(0, 6)).toEqual(['A', 'B', 'C', 'D', 'E', 'ABS'])
    expect(labels('=|')).toHaveLength(COLUMNS.length + FUNCTIONS.length)
  })

  it('match functions by their start, and columns by letter or any part of the name', () => {
    expect(labels('=su|')).toEqual(['SUM'])
    expect(labels('=l|')).toEqual(['LN', 'B', 'A', 'E'])
    expect(labels('=c|')).toEqual(['C', 'COUNT', 'D'])
    expect(labels('=B*cost|')).toEqual(['D'])
    expect(labels('=zzz|')).toEqual([])
  })

  it('match names in square brackets', () => {
    expect(labels('=[|')).toEqual(['A', 'B', 'C', 'D', 'E'])
    expect(labels('=[avg c|')).toEqual(['D'])
    expect(take('=[la|st]*2')).toBe('=B*2')
  })

  it('offer whole columns where they can be used', () => {
    expect(labels('=SUM(last|')).toEqual(['B:B', 'B'])
    expect(labels('=IF(last|')).toEqual(['B'])
    expect(labels('=SUM(IF(last|')).toEqual(['B'])
  })

  it('offer a whole column only as an argument by itself', () => {
    expect(labels('=SUM(B*qt|')).toEqual(['C'])
    expect(labels('=SUM(B, qt|')).toEqual(['C:C', 'C'])
    expect(labels('=SUM((qt|')).toEqual(['C'])
  })

  it('finish or replace a range as a whole', () => {
    expect(labels('=SUM([Last]:[|')).toEqual(['B'])
    expect(labels('=SUM(B:[la|')).toEqual(['B'])
    expect(labels('=SUM(B:[qt|')).toEqual([])
    expect(take('=SUM(qt|:B)')).toBe('=SUM(C:C)')
    expect(take('=SUM([qt|]:[Last])')).toBe('=SUM(C:C)')
  })

  it('put the best match in brackets first', () => {
    const columns = ['Symbol', '% Chg', 'Chg'].map((header) => ({ id: header, header }))
    expect(assist('=[chg', 5, columns).suggestions.map((s) => s.label)).toEqual(['C', 'B'])
  })

  it('leave out the column the formula is for', () => {
    expect(labels('=qty|', 'qty')).toEqual([])
    expect(labels('=C|', 'qty')).not.toContain('C')
  })

  it('stay away from text, numbers and finished ranges', () => {
    for (const marked of ['="su|', '=1e|', '=SUM(B:B|', '=B+|', '=B*2|']) {
      expect(labels(marked)).toEqual([])
    }
    expect(labels('="text"&su|')).toEqual(['SUM'])
  })

  it('replace the word they were made for', () => {
    expect(take('=2*su|')).toBe('=2*SUM(')
    expect(take('=2*su|m(B:B)')).toBe('=2*SUM(B:B)') // keeps the bracket already there
    expect(take('=ro|B*C')).toBe('=ROUND(B*C') // B is not part of the word
    expect(take('=su|B:B')).toBe('=SUM(B:B')
  })

  it('know when a column letter is complete', () => {
    expect(at('=B*c|').complete).toBe(true)
    expect(at('=B*co|').complete).toBe(false)
  })
})

describe('the argument hint', () => {
  const hint = (marked: string) => {
    const h = at(marked).hint
    return h && `${h.name} ${h.args[h.current]}`
  }

  it('follows the caret', () => {
    expect(hint('=IF(|')).toBe('IF test')
    expect(hint('=IF(B>1, |')).toBe('IF if true')
    expect(hint('=IF(B>1, "a, b", |')).toBe('IF if false?')
    expect(hint('=IF(MAX(B, C|), 1)')).toBe('MAX ...')
    expect(hint('=IF(MAX(B, C), |1)')).toBe('IF if true')
    expect(hint('=ROUND((B+C|')).toBe('ROUND number') // through plain brackets
  })

  it('goes away outside functions', () => {
    expect(hint('=SUM(B:B)|')).toBeNull()
    expect(hint('=nope(|')).toBeNull()
    expect(hint('=constructor(|')).toBeNull()
  })
})
