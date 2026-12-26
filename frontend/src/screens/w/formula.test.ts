import {
  columnLetter,
  evaluate,
  type FormulaContext,
  FormulaError,
  parseNumber,
  toStored,
  toTyped,
  type Value,
} from './formula'

const COLUMNS = [
  { id: 'symbol', header: 'Symbol' },
  { id: 'last', header: 'Last' },
  { id: 'qty', header: 'Qty' },
  { id: 'note', header: 'Note' },
  { id: 'none', header: 'Empty' },
]
const ROW: Record<string, Value> = { symbol: 'AAA', last: 50, qty: 4, note: 'hold', none: null }
const ctx: FormulaContext = {
  cell: (id) => {
    if (!(id in ROW)) throw new FormulaError('#REF!')
    return ROW[id] ?? null
  },
  column: () => [10, null, 'n/a', 30],
}
const calc = (typed: string) => evaluate(toStored(typed, COLUMNS), ctx)
const fails = (typed: string) => {
  try {
    calc(typed)
  } catch (e) {
    return (e as FormulaError).code
  }
  return 'no error'
}

describe('evaluate', () => {
  it('follows the usual order of operations', () => {
    expect(calc('=1+2*3')).toBe(7)
    expect(calc('=(1+2)*3')).toBe(9)
    expect(calc('=10-4-3')).toBe(3)
    expect(calc('=2*3^2')).toBe(18)
    expect(calc('=-2^2')).toBe(4) // as Excel does
    expect(calc('=200*5%')).toBe(10)
  })

  it('reads columns of the same row by letter or header', () => {
    expect(calc('=B*C')).toBe(200)
    expect(calc('=b*[qty]')).toBe(200)
    expect(calc('=A&" x"&C')).toBe('AAA x4')
  })

  it('has whole-column totals that skip blanks and text', () => {
    expect(calc('=SUM(B:B)')).toBe(40)
    expect(calc('=AVERAGE(B:B)')).toBe(20)
    expect(calc('=B/SUM(B:B)')).toBe(1.25)
    expect(calc('=MAX(B, C, 60)')).toBe(60)
  })

  it('has conditions, text and logic', () => {
    expect(calc('=IF(B>40,"Sell","Hold")')).toBe('Sell')
    expect(calc('=IF(AND(B>40, C>10), 1, 2)')).toBe(2)
    expect(calc('=IF(D="HOLD", 1, 0)')).toBe(1)
    expect(calc('=ROUND(2.345, 2)')).toBe(2.35)
    expect(calc('=ROUND(-2.5)')).toBe(-3)
  })

  it('keeps blanks blank instead of counting them as 0', () => {
    expect(calc('=B*E')).toBeNull()
    expect(calc('=IF(E="", "none", E)')).toBe('none')
    expect(calc('=IF(E<5, "low", "ok")')).toBe('ok')
  })

  it('reports errors like Excel, and only in the branch used', () => {
    expect(fails('=B/0')).toBe('#DIV/0!')
    expect(fails('=B*D')).toBe('#VALUE!')
    expect(fails('=NOPE(1)')).toBe('#NAME?')
    expect(fails('=constructor(1)')).toBe('#NAME?')
    expect(fails('=Z')).toBe('#NAME?')
    expect(fails('=(1+2')).toBe('#ERROR!')
    expect(fails('=1 2')).toBe('#ERROR!')
    expect(fails('=')).toBe('#ERROR!')
    expect(fails('=B:B')).toBe('#VALUE!')
    expect(fails('=B:C')).toBe('#REF!')
    expect(calc('=IFERROR(B/0, "n/a")')).toBe('n/a')
    expect(calc('=IF(TRUE, 1, B/0)')).toBe(1)
  })
})

describe('column references', () => {
  it('follow their column when it moves', () => {
    const stored = toStored('=B*C', COLUMNS)
    const moved = [COLUMNS[0], COLUMNS[2], COLUMNS[1]].filter((c) => c !== undefined)
    expect(toTyped(stored, COLUMNS)).toBe('=B*C')
    expect(toTyped(stored, moved)).toBe('=C*B')
  })

  it('show #REF! once their column is deleted', () => {
    const stored = toStored('=B*C', COLUMNS)
    expect(toTyped(stored, COLUMNS.slice(0, 2))).toBe('=B*#REF!')
  })

  it('keep a mistyped name as typed', () => {
    const stored = toStored('=[Lst]*2', COLUMNS)
    expect(toTyped(stored, COLUMNS)).toBe('=[Lst]*2')
    expect(toStored(toTyped(stored, COLUMNS), COLUMNS)).toBe(stored)
    expect(fails('=[Lst]*2')).toBe('#NAME?')
  })

  it('leave the e of a number alone', () => {
    expect(toStored('=B*1e-3+E', COLUMNS)).toBe('=[last]*1e-3+[none]')
    expect(calc('=B*1e-1')).toBe(5)
  })

  it('leave text in quotes and function names alone', () => {
    expect(toStored('=IF(B>1,"B [Last]",C)', COLUMNS)).toBe('=IF([last]>1,"B [Last]",[qty])')
  })

  it('letters continue after Z', () => {
    expect([0, 25, 26, 51, 52].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA'])
  })
})

describe('parseNumber', () => {
  it('reads numbers as people type them', () => {
    expect(parseNumber('1,234.5')).toBe(1234.5)
    expect(parseNumber(' $12 ')).toBe(12)
    expect(parseNumber('-5%')).toBe(-0.05)
  })

  it('leaves anything else as text', () => {
    for (const text of ['', 'Q3', '12 shares', '1,2', '2026-12-25']) {
      expect(parseNumber(text)).toBeNull()
    }
  })
})
