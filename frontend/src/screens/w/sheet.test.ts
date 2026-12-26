import type { components } from '@/api/schema'
import {
  addColumn,
  addGroup,
  addSymbols,
  type Column,
  computeSheet,
  displayCell,
  fieldColumn,
  freeName,
  matchSymbols,
  moveRow,
  newSheet,
  orderColumns,
  readSheet,
  removeColumn,
  type SecurityRow,
  type Sheet,
  setCell,
  setSymbol,
  symbolsOf,
  typedCell,
  updateGroup,
  visibleRows,
} from './sheet'

type Quote = components['schemas']['Quote']

const quote = (symbol: string, last: number | null, change_pct: number | null = null): Quote => ({
  symbol,
  id: `EQ:${symbol}`,
  title: `${symbol} Inc`,
  kind: 'bars',
  unit: '',
  currency: 'USD',
  last,
  change: null,
  change_pct,
  volume: null,
  date: null,
  prev_date: null,
  as_of: null,
  sources: [],
  error: null,
})
const QUOTES = new Map([
  ['AAA', quote('AAA', 10, 2.5)],
  ['BBB', quote('BBB', 30, -1)],
])

const VALUE: Column = {
  id: 'value',
  kind: 'formula',
  header: 'Value',
  format: '2',
  formula: '=[last]*[qty]',
  width: 100,
}
const COLUMNS: Column[] = [
  { id: 'last', kind: 'field', field: 'last', header: 'Last', width: 100 },
  { id: 'pct', kind: 'field', field: 'change_pct', header: '% Chg', width: 100 },
  { id: 'qty', kind: 'input', header: 'Qty', format: 'auto', width: 100 },
  VALUE,
]
const row = (symbol: string, cells: Record<string, string> = {}): SecurityRow => ({
  id: symbol.toLowerCase(),
  kind: 'security',
  symbol,
  cells,
})
const group = (id: string) => ({ id, kind: 'group', label: id, collapsed: false }) as const
const AAA = row('AAA', { qty: '5' })
const BBB = row('BBB', { qty: '2' })
const SHEET: Sheet = { columns: COLUMNS, rows: [AAA, BBB] }

const order = (sheet: Sheet) => sheet.rows.map((r) => r.id).join(' ')
const shown = (sheet: Sheet, rowId: string, columnId: string) => {
  const r = sheet.rows.find((x) => x.id === rowId) as SecurityRow
  const c = sheet.columns.find((x) => x.id === columnId) as Column
  return displayCell(c, computeSheet(sheet, QUOTES).get(rowId)?.[columnId], r, QUOTES.get(r.symbol))
}

describe('symbols', () => {
  it('are added once, upper-cased, from spaces or commas', () => {
    const next = addSymbols(SHEET, 'ccc, aaa  ry.to ccc')
    expect(symbolsOf(next)).toEqual(['AAA', 'BBB', 'CCC', 'RY.TO'])
    expect(addSymbols(SHEET, ' ')).toBe(SHEET)
  })

  it('stop at the most the API accepts', () => {
    const many = Array.from({ length: 600 }, (_, i) => `S${i}`).join(' ')
    expect(symbolsOf(addSymbols(SHEET, many))).toHaveLength(500)
  })

  it('can be changed in place, keeping the cells', () => {
    const next = setSymbol(SHEET, 'aaa', ' ccc ')
    expect(next.rows[0]).toMatchObject({ symbol: 'CCC', cells: { qty: '5' } })
    expect(setSymbol(SHEET, 'aaa', 'BBB')).toBe(SHEET) // already there
    expect(setSymbol(SHEET, 'aaa', '')).toBe(SHEET)
  })

  it('follow the panel header, keeping headings and what was typed', () => {
    const sheet = { ...SHEET, rows: [group('g'), AAA, BBB] }
    const next = matchSymbols(sheet, ['BBB', 'CCC'])
    expect(symbolsOf(next)).toEqual(['BBB', 'CCC'])
    expect(next.rows[0]?.id).toBe('g')
    expect(next.rows[1]).toBe(BBB)
    expect(matchSymbols(sheet, ['AAA', 'BBB'])).toBe(sheet)
  })
})

describe('cells', () => {
  it('work out live, typed and formula columns', () => {
    expect(shown(SHEET, 'aaa', 'last')).toBe('10')
    expect(shown(SHEET, 'aaa', 'pct')).toBe('+2.50%')
    expect(shown(SHEET, 'aaa', 'qty')).toBe('5')
    expect(shown(SHEET, 'aaa', 'value')).toBe('50.00')
  })

  it('treat live percentages as Excel does', () => {
    const sheet = setCell(SHEET, 'aaa', 'qty', '=IF(C>2%, "up", "flat")')
    expect(shown(sheet, 'aaa', 'qty')).toBe('up')
  })

  it('total a whole column', () => {
    expect(shown(setCell(SHEET, 'aaa', 'value', '=SUM(D:D)'), 'aaa', 'value')).toBe('7.00')
  })

  it('let one row override the column formula, and go back when cleared', () => {
    const own = setCell(SHEET, 'aaa', 'value', '=B*100')
    expect(shown(own, 'aaa', 'value')).toBe('1,000.00')
    expect(shown(own, 'bbb', 'value')).toBe('60.00')
    expect(shown(setCell(own, 'aaa', 'value', ''), 'aaa', 'value')).toBe('50.00')
    // Pressing Enter on an unchanged cell doesn't pin a copy of the formula to the row.
    expect(typedCell(COLUMNS, AAA, VALUE)).toBe('=B*D')
    expect(setCell(SHEET, 'aaa', 'value', '=B*D')).toEqual(SHEET)
  })

  it('report cells that depend on themselves', () => {
    const sheet = setCell(SHEET, 'aaa', 'qty', '=E')
    expect(shown(sheet, 'aaa', 'qty')).toBe('#CYCLE!')
    expect(shown(sheet, 'aaa', 'value')).toBe('#CYCLE!')
    expect(shown(sheet, 'bbb', 'value')).toBe('60.00')
  })

  it('stay blank until the price is in', () => {
    expect(computeSheet(SHEET, new Map()).get('aaa')?.value).toEqual({ value: null })
  })
})

describe('columns', () => {
  it('can be moved without breaking formulas', () => {
    const moved = orderColumns(SHEET, ['qty', 'value', 'last', 'pct'])
    expect(shown(moved, 'aaa', 'value')).toBe('50.00')
    expect(typedCell(moved.columns, AAA, VALUE)).toBe('=D*B')
  })

  it('can be inserted anywhere after Symbol', () => {
    const headers = (after?: string) =>
      addColumn(SHEET, fieldColumn('open'), after).columns.map((c) => c.header)
    expect(headers('last')).toEqual(['Last', 'Open', '% Chg', 'Qty', 'Value'])
    expect(headers().at(-1)).toBe('Open')
    expect(headers('symbol')[0]).toBe('Open')
  })

  it('take their cells along when deleted, leaving #REF! in formulas', () => {
    const sheet = removeColumn(SHEET, 'qty')
    expect((sheet.rows[0] as SecurityRow).cells).toEqual({})
    expect(shown(sheet, 'aaa', 'value')).toBe('#REF!')
  })
})

describe('groups', () => {
  const sheet: Sheet = {
    columns: COLUMNS,
    rows: [row('T'), group('g1'), row('AAA'), row('BBB'), group('g2'), row('C')],
  }
  const drag = (from: Sheet, id: string, visible: string) =>
    order(moveRow(from, id, visible.split(' ')))

  it('hide their members when collapsed', () => {
    const next = updateGroup(sheet, 'g1', { collapsed: true })
    expect(visibleRows(next, new Map(), null).map((r) => r.id)).toEqual(['t', 'g1', 'g2', 'c'])
    expect(symbolsOf(next)).toHaveLength(4)
  })

  it('are sorted one by one, blanks last either way', () => {
    const sorted = (s: Sheet, descending: boolean) =>
      visibleRows(s, computeSheet(s, QUOTES), { column: 'last', descending })
        .map((r) => r.id)
        .join(' ')
    expect(sorted(sheet, true)).toBe('t g1 bbb aaa g2 c')
    expect(sorted(sheet, false)).toBe('t g1 aaa bbb g2 c')
    const flat = { ...sheet, rows: [row('X'), row('AAA'), row('BBB')] }
    expect(sorted(flat, true)).toBe('bbb aaa x')
    expect(sorted(flat, false)).toBe('aaa bbb x')
  })

  it('take in a security dragged under them', () => {
    expect(drag(sheet, 't', 'g1 aaa t bbb g2 c')).toBe('g1 aaa t bbb g2 c')
  })

  it('keep hidden members in place while others move', () => {
    const next = updateGroup(sheet, 'g1', { collapsed: true })
    expect(drag(next, 'c', 'c t g1 g2')).toBe('c t g1 aaa bbb g2')
  })

  it('move with their members and never split another group', () => {
    expect(drag(sheet, 'g2', 't g1 g2 aaa bbb c')).toBe(order(sheet))
    expect(drag(sheet, 'g2', 't g2 g1 aaa bbb c')).toBe('t g2 c g1 aaa bbb')
    expect(drag(sheet, 'g1', 't aaa bbb g2 c g1')).toBe('t g2 c g1 aaa bbb')
  })

  it('never lose rows to a stale drag', () => {
    expect(moveRow(sheet, 't', ['t', 'g1'])).toBe(sheet)
  })
})

describe('readSheet', () => {
  it('returns what was saved', () => {
    const sheet = addGroup(SHEET, 'Banks')
    expect(readSheet(1, JSON.parse(JSON.stringify(sheet)))).toEqual(sheet)
  })

  it('turns a MON list into a sheet with the default columns', () => {
    const sheet = readSheet(0, { symbols: ['AAPL', 'RY.TO'] })
    expect(sheet && symbolsOf(sheet)).toEqual(['AAPL', 'RY.TO'])
    expect(sheet?.columns.map((c) => c.header)).toContain('Notes')
  })

  it('drops damaged parts, and refuses versions it does not know', () => {
    const damaged = { columns: [{ id: 'x' }, VALUE], rows: [null, { kind: 'security' }, AAA] }
    expect(readSheet(1, damaged)).toEqual({ columns: [VALUE], rows: [AAA] })
    expect(readSheet(2, SHEET)).toBeNull()
  })
})

it('new sheets get a free name', () => {
  expect(freeName('Sheet', [])).toBe('Sheet')
  expect(freeName('Sheet', ['Sheet', 'Sheet 2'])).toBe('Sheet 3')
  expect(symbolsOf(newSheet(['AAPL', 'MSFT']))).toEqual(['AAPL', 'MSFT'])
})
