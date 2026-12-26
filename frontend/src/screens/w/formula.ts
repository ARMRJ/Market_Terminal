/**
 * W's formulas: Excel syntax, worked out within a row. `=B*C` multiplies two columns of the
 * same row; `C:C` is the whole column, for SUM and the like. Pure, tested.
 *
 * Formulas are stored with column ids (`=[c3]*[c5]`) and shown with letters, so moving or
 * inserting a column never changes what a formula refers to.
 */

export type Value = number | string | boolean | null

/** An Excel-style error code: `#DIV/0!`, `#REF!`, `#NAME?`, `#VALUE!`, `#CYCLE!`, `#ERROR!`. */
export class FormulaError extends Error {
  code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}

export interface FormulaContext {
  /** This row's value in a column. Throws FormulaError if the cell has an error. */
  cell(columnId: string): Value
  /** Every security row's value in a column. */
  column(columnId: string): Value[]
}

/** Marks a stored `[name]` that is no column: a typo, unlike the id of a deleted column. */
const UNKNOWN = '?'

type Token =
  | { type: 'number'; value: number }
  | { type: 'string'; value: string }
  | { type: 'ref'; id: string }
  | { type: 'name'; name: string }
  | { type: 'op'; op: string }

type Node =
  | { type: 'value'; value: Value }
  | { type: 'ref'; id: string }
  | { type: 'range'; id: string }
  | { type: 'unary'; op: string; arg: Node }
  | { type: 'binary'; op: string; left: Node; right: Node }
  | { type: 'call'; name: string; args: Node[] }

// String | [id] | number | name | operator. Order matters: strings hide what is in them.
const TOKEN =
  /\s*(?:("(?:[^"]|"")*")|\[([^\]]*)\]|(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)|([a-z_][a-z0-9_.]*)|(<>|<=|>=|[-+*/^&=<>(),:%]))/iy

function tokenize(source: string): Token[] {
  const out: Token[] = []
  TOKEN.lastIndex = 0
  const text = source.trimEnd()
  while (TOKEN.lastIndex < text.length) {
    const m = TOKEN.exec(text)
    if (!m) throw new FormulaError('#ERROR!')
    if (m[1] !== undefined) {
      out.push({ type: 'string', value: m[1].slice(1, -1).replace(/""/g, '"') })
    } else if (m[2] !== undefined) out.push({ type: 'ref', id: m[2] })
    else if (m[3] !== undefined) out.push({ type: 'number', value: Number(m[3]) })
    else if (m[4] !== undefined) out.push({ type: 'name', name: m[4].toUpperCase() })
    else out.push({ type: 'op', op: m[5] ?? '' })
  }
  return out
}

/** Loosest first, as in Excel. */
const BINARY: string[][] = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']]

function parse(source: string): Node {
  const tokens = tokenize(source)
  let at = 0
  const isOp = (op: string) => {
    const t = tokens[at]
    return t?.type === 'op' && t.op === op
  }
  const expect = (op: string) => {
    if (!isOp(op)) throw new FormulaError('#ERROR!')
    at++
  }

  const binary = (level: number): Node => {
    const ops = BINARY[level]
    if (!ops) return unary()
    let left = binary(level + 1)
    for (;;) {
      const t = tokens[at]
      if (t?.type !== 'op' || !ops.includes(t.op)) return left
      at++
      left = { type: 'binary', op: t.op, left, right: binary(level + 1) }
    }
  }

  // Signs bind tighter than ^, as in Excel: -2^2 is 4.
  const unary = (): Node => {
    for (const op of ['-', '+']) {
      if (isOp(op)) {
        at++
        return { type: 'unary', op, arg: unary() }
      }
    }
    let node = primary()
    while (isOp('%')) {
      at++
      node = { type: 'unary', op: '%', arg: node }
    }
    return node
  }

  const primary = (): Node => {
    const t = tokens[at++]
    if (!t) throw new FormulaError('#ERROR!')
    if (t.type === 'number' || t.type === 'string') return { type: 'value', value: t.value }
    if (t.type === 'ref') {
      if (t.id.startsWith(UNKNOWN)) throw new FormulaError('#NAME?')
      if (!isOp(':')) return { type: 'ref', id: t.id }
      at++
      const end = tokens[at++]
      if (end?.type !== 'ref' || end.id !== t.id) throw new FormulaError('#REF!')
      return { type: 'range', id: t.id }
    }
    if (t.type === 'name') {
      if (isOp('(')) {
        at++
        const args: Node[] = []
        if (!isOp(')')) {
          args.push(binary(0))
          while (isOp(',')) {
            at++
            args.push(binary(0))
          }
        }
        expect(')')
        return { type: 'call', name: t.name, args }
      }
      if (t.name === 'TRUE' || t.name === 'FALSE') {
        return { type: 'value', value: t.name === 'TRUE' }
      }
      throw new FormulaError('#NAME?')
    }
    if (t.op === '(') {
      const node = binary(0)
      expect(')')
      return node
    }
    throw new FormulaError('#ERROR!')
  }

  const node = binary(0)
  if (at < tokens.length) throw new FormulaError('#ERROR!')
  return node
}

function finite(n: number): number {
  if (!Number.isFinite(n)) throw new FormulaError('#NUM!')
  return n
}

/** A value as a number; blank stays blank. */
function toNumber(v: Value): number | null {
  if (v === null || v === '') return null
  if (typeof v === 'boolean') return v ? 1 : 0
  const n = typeof v === 'number' ? v : parseNumber(v)
  if (n === null) throw new FormulaError('#VALUE!')
  return n
}

function compare(op: string, a: Value, b: Value): boolean {
  const blank = (v: Value) => v === null || v === ''
  let order: number
  if (blank(a) || blank(b)) {
    // Blank equals only blank; nothing is greater or less than it.
    const same = blank(a) && blank(b)
    if (op === '=') return same
    if (op === '<>') return !same
    return same && (op === '<=' || op === '>=')
  }
  if (typeof a === 'string' && typeof b === 'string') {
    order = a.toUpperCase().localeCompare(b.toUpperCase())
  } else {
    if (typeof a === 'string' || typeof b === 'string') return op === '<>'
    order = Number(a) - Number(b)
  }
  switch (op) {
    case '=':
      return order === 0
    case '<>':
      return order !== 0
    case '<':
      return order < 0
    case '>':
      return order > 0
    case '<=':
      return order <= 0
    default:
      return order >= 0
  }
}

/** Functions of a list of numbers; blanks and text in columns are skipped, as in Excel. */
const AGGREGATES: Record<string, (ns: number[]) => number | null> = {
  SUM: (ns) => ns.reduce((a, b) => a + b, 0),
  AVERAGE: (ns) => (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null),
  MIN: (ns) => (ns.length ? ns.reduce((a, b) => Math.min(a, b)) : null),
  MAX: (ns) => (ns.length ? ns.reduce((a, b) => Math.max(a, b)) : null),
  COUNT: (ns) => ns.length,
}

/** Functions of plain numbers: [fewest arguments, most, function]. */
const MATH: Record<string, [number, number, (...ns: number[]) => number]> = {
  ABS: [1, 1, Math.abs],
  SQRT: [1, 1, Math.sqrt],
  LN: [1, 1, Math.log],
  EXP: [1, 1, Math.exp],
  ROUND: [
    1,
    2,
    (x, digits = 0) => {
      const scale = 10 ** digits
      return (Math.sign(x) * Math.round((Math.abs(x) + Number.EPSILON) * scale)) / scale
    },
  ],
}

export const FUNCTIONS = [
  ...Object.keys(AGGREGATES),
  ...Object.keys(MATH),
  'IF',
  'IFERROR',
  'AND',
  'OR',
  'NOT',
].sort()

function run(node: Node, ctx: FormulaContext): Value {
  switch (node.type) {
    case 'value':
      return node.value
    case 'ref':
      return ctx.cell(node.id)
    case 'range':
      throw new FormulaError('#VALUE!') // a whole column only makes sense inside SUM etc.
    case 'unary': {
      const n = toNumber(run(node.arg, ctx))
      if (n === null) return null
      return node.op === '-' ? -n : node.op === '%' ? n / 100 : n
    }
    case 'binary': {
      const left = run(node.left, ctx)
      const right = run(node.right, ctx)
      if (node.op === '&') return `${left ?? ''}${right ?? ''}`
      if (BINARY[0]?.includes(node.op)) return compare(node.op, left, right)
      const a = toNumber(left)
      const b = toNumber(right)
      // Unlike Excel, blank isn't 0: a price that hasn't loaded must not look like a result.
      if (a === null || b === null) return null
      if (node.op === '+') return finite(a + b)
      if (node.op === '-') return finite(a - b)
      if (node.op === '*') return finite(a * b)
      if (node.op === '^') return finite(a ** b)
      if (b === 0) throw new FormulaError('#DIV/0!')
      return finite(a / b)
    }
    case 'call':
      return call(node.name, node.args, ctx)
  }
}

function call(name: string, args: Node[], ctx: FormulaContext): Value {
  const arity = (min: number, max: number) => {
    if (args.length < min || args.length > max) throw new FormulaError('#ERROR!')
  }
  const arg = (i: number): Value => {
    const node = args[i]
    return node ? run(node, ctx) : null
  }

  if (Object.hasOwn(AGGREGATES, name)) {
    arity(1, 255)
    const ns: number[] = []
    for (const node of args) {
      if (node.type === 'range') {
        for (const v of ctx.column(node.id)) if (typeof v === 'number') ns.push(v)
      } else {
        const n = toNumber(run(node, ctx))
        if (n !== null) ns.push(n)
      }
    }
    return AGGREGATES[name]?.(ns) ?? null
  }

  const math = Object.hasOwn(MATH, name) ? MATH[name] : undefined
  if (math) {
    const [min, max, fn] = math
    arity(min, max)
    const ns = args.map((a) => toNumber(run(a, ctx)))
    if (ns.some((n) => n === null)) return null
    return finite(fn(...(ns as number[])))
  }

  switch (name) {
    case 'IF': {
      arity(2, 3)
      const test = arg(0)
      if (test === null) return null
      return toNumber(test) ? arg(1) : args.length > 2 ? arg(2) : false
    }
    case 'IFERROR':
      arity(2, 2)
      try {
        return arg(0)
      } catch (e) {
        if (e instanceof FormulaError) return arg(1)
        throw e
      }
    case 'AND':
      arity(1, 255)
      return args.every((_, i) => Boolean(toNumber(arg(i))))
    case 'OR':
      arity(1, 255)
      return args.some((_, i) => Boolean(toNumber(arg(i))))
    case 'NOT':
      arity(1, 1)
      return !toNumber(arg(0))
    default:
      throw new FormulaError('#NAME?')
  }
}

const parsed = new Map<string, Node | FormulaError>()

/** The value of a stored formula (`=[c3]*2`). Throws FormulaError. */
export function evaluate(stored: string, ctx: FormulaContext): Value {
  let node = parsed.get(stored)
  if (!node) {
    try {
      node = parse(stored.replace(/^=/, ''))
    } catch (e) {
      node = e instanceof FormulaError ? e : new FormulaError('#ERROR!')
    }
    if (parsed.size > 2_000) parsed.clear()
    parsed.set(stored, node)
  }
  if (node instanceof FormulaError) throw node
  return run(node, ctx)
}

/** A typed number: `1,234.5`, `$12`, `-3`, `5%` (0.05). Null if it isn't one. */
export function parseNumber(text: string): number | null {
  const m = /^\s*([-+−]?)\s*\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d*)?|\d+\.?\d*|\.\d+)\s*(%?)\s*$/.exec(
    text,
  )
  if (!m) return null
  const n = Number((m[2] ?? '').replace(/,/g, '')) / (m[3] ? 100 : 1)
  return m[1] === '-' || m[1] === '−' ? -n : n
}

// -- letters <-> ids -------------------------------------------------------------------

/** 0 → A, 25 → Z, 26 → AA. */
export function columnLetter(index: number): string {
  let out = ''
  for (let i = index; i >= 0; i = Math.floor(i / 26) - 1) {
    out = String.fromCharCode(65 + (i % 26)) + out
  }
  return out
}

export interface ColumnName {
  id: string
  header: string
}

// A string, a [bracketed] name, a number (the e of 1e-3 is no column), or a word with
// whatever follows it.
const PARTS =
  /"(?:[^"]|"")*"|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|\[([^\]]*)\]|([a-z_][a-z0-9_.]*)(\s*\()?/gi

/**
 * A typed formula with its columns as ids. Columns can be given by letter (`B`) or by header
 * (`[Last]`). Anything unrecognised reads back as typed and shows `#NAME?`.
 */
export function toStored(typed: string, columns: readonly ColumnName[]): string {
  const byLetter = new Map(columns.map((c, i) => [columnLetter(i), c.id]))
  const byHeader = new Map([...columns].reverse().map((c) => [c.header.trim().toUpperCase(), c.id]))
  return typed.replace(PARTS, (all, bracket?: string, word?: string, paren?: string) => {
    if (bracket !== undefined) {
      const id = byHeader.get(bracket.trim().toUpperCase())
      return `[${id ?? UNKNOWN + bracket}]`
    }
    if (word === undefined || paren) return all
    const id = byLetter.get(word.toUpperCase())
    return id ? `[${id}]` : all
  })
}

/** A stored formula as the user reads it: ids become letters, deleted columns `#REF!`. */
export function toTyped(stored: string, columns: readonly ColumnName[]): string {
  const letters = new Map(columns.map((c, i) => [c.id, columnLetter(i)]))
  return stored.replace(PARTS, (all, bracket?: string) => {
    if (bracket === undefined) return all
    if (bracket.startsWith(UNKNOWN)) return `[${bracket.slice(UNKNOWN.length)}]`
    return letters.get(bracket) ?? '#REF!'
  })
}
