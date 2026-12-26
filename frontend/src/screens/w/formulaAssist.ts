/**
 * What to offer while a formula is being typed: functions and columns that match the word at
 * the caret, and which argument of which function the caret is in. Pure, tested; the input
 * that shows it is FormulaInput.
 */
import { type ColumnName, columnLetter } from './formula'

export interface FunctionHelp {
  /** Argument names; one ending in `?` can be left out, `...` means as many as you like. */
  args: string[]
  summary: string
}

export const FUNCTION_HELP: Record<string, FunctionHelp> = {
  ABS: { args: ['number'], summary: 'The number without its sign' },
  AND: { args: ['test', '...'], summary: 'TRUE if every test is true' },
  AVERAGE: { args: ['numbers', '...'], summary: 'The average, e.g. of a whole column B:B' },
  COUNT: { args: ['numbers', '...'], summary: 'How many numbers there are' },
  EXP: { args: ['number'], summary: 'e to the power of a number' },
  IF: {
    args: ['test', 'if true', 'if false?'],
    summary: 'One result if the test is true, another if not',
  },
  IFERROR: { args: ['value', 'if error'], summary: 'The value, or this instead if it fails' },
  LN: { args: ['number'], summary: 'The natural logarithm' },
  MAX: { args: ['numbers', '...'], summary: 'The largest number' },
  MIN: { args: ['numbers', '...'], summary: 'The smallest number' },
  NOT: { args: ['test'], summary: 'TRUE if the test is false' },
  OR: { args: ['test', '...'], summary: 'TRUE if any test is true' },
  ROUND: { args: ['number', 'decimals?'], summary: 'Rounded to so many decimals' },
  SQRT: { args: ['number'], summary: 'The square root' },
  SUM: { args: ['numbers', '...'], summary: 'The total, e.g. of a whole column B:B' },
}

/** Functions that take a whole column (`B:B`). */
const TAKES_COLUMN = new Set(['AVERAGE', 'COUNT', 'MAX', 'MIN', 'SUM'])

export interface Suggestion {
  kind: 'function' | 'column' | 'whole column'
  /** What is offered: `SUM`, `B`, `B:B`. */
  label: string
  detail: string
  /** What replaces the word being typed. */
  insert: string
}

export interface Hint extends FunctionHelp {
  name: string
  /** The argument being typed, from 0; the last one if there are more than it lists. */
  current: number
}

export interface Assist {
  suggestions: Suggestion[]
  /** The part of the text a suggestion replaces. */
  from: number
  to: number
  /** The word is already a complete column letter, so Tab should move on, not complete it. */
  complete: boolean
  hint: Hint | null
}

interface Call {
  /** Empty for plain brackets. */
  name: string
  arg: number
}

/** The brackets open at the end of `text`, outermost first; null inside quotes. */
function openCalls(text: string): { calls: Call[]; bracket: number } | null {
  const calls: Call[] = []
  let bracket = -1
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (bracket >= 0) {
      if (c === ']') bracket = -1
    } else if (c === '"') {
      // A doubled quote inside a string closes and reopens it, which comes to the same.
      const end = text.indexOf('"', i + 1)
      if (end < 0) return null
      i = end
    } else if (c === '[') bracket = i
    else if (c === '(') {
      const name = /([a-z_][a-z0-9_.]*)\s*$/i.exec(text.slice(0, i))?.[1] ?? ''
      calls.push({ name: name.toUpperCase(), arg: 0 })
    } else if (c === ')') calls.pop()
    else if (c === ',') {
      const call = calls.at(-1)
      if (call) call.arg++
    }
  }
  return { calls, bracket }
}

function hintFor(calls: readonly Call[]): Hint | null {
  const call = calls.findLast((c) => Object.hasOwn(FUNCTION_HELP, c.name))
  const help = call && FUNCTION_HELP[call.name]
  return help
    ? { ...help, name: call.name, current: Math.min(call.arg, help.args.length - 1) }
    : null
}

/**
 * Help for `text` with the caret at `caret`. `exclude` is the column the formula is for: using
 * it would make the cell depend on itself, so it isn't offered.
 */
export function assist(
  text: string,
  caret: number,
  columns: readonly ColumnName[],
  exclude?: string,
): Assist {
  const none: Assist = { suggestions: [], from: caret, to: caret, complete: false, hint: null }
  const before = text.slice(0, caret)
  const after = text.slice(caret)
  const open = openCalls(before)
  if (!open) return none
  const { calls, bracket } = open
  const hint = hintFor(calls)

  const word = bracket >= 0 ? '' : (/[a-z_][a-z0-9_.]*$/i.exec(before)?.[0] ?? '')
  const from = bracket >= 0 ? bracket : caret - word.length
  const lead = before.slice(0, from).trimEnd()
  const previous = lead.at(-1) ?? ''

  // A whole column is an argument by itself: SUM(B:B), but not SUM(2*B:B).
  const wholeToo =
    TAKES_COLUMN.has(calls.at(-1)?.name ?? '') && (previous === '(' || previous === ',')
  /** The end of what a suggestion replaces; all of `B:B` when its first half is typed again. */
  const upTo = (end: number) => {
    const range = /^\s*:(?:\s*(?:\[[^\]]*\]|[a-z]+))?/i.exec(text.slice(end))?.[0] ?? ''
    return { to: end + (wholeToo ? range.length : 0), inRange: range !== '' }
  }
  const offer = (list: { letter: string; header: string }[], inRange: boolean): Suggestion[] =>
    list.flatMap(({ letter, header }): Suggestion[] => {
      const one: Suggestion = { kind: 'column', label: letter, detail: header, insert: letter }
      if (!wholeToo) return [one]
      const label = `${letter}:${letter}`
      const whole: Suggestion = {
        kind: 'whole column',
        label,
        detail: `all of ${header}`,
        insert: label,
      }
      return inRange ? [whole] : [whole, one]
    })
  const named = columns
    .map((c, i) => ({ id: c.id, letter: columnLetter(i), header: c.header }))
    .filter((c) => c.id !== exclude)

  if (bracket >= 0) {
    const typed = before
      .slice(bracket + 1)
      .trim()
      .toUpperCase()
    // Replace the whole [name], including what is already there after the caret.
    const rest = /^[^[\]]*\]/.exec(after)?.[0].length ?? 0
    const { to, inRange } = upTo(caret + rest)
    // The end of a range can only be the column it starts with.
    const start = /(?:\[([^\]]*)\]|([a-z]+))\s*:$/i.exec(lead)
    const [name, letter] = [start?.[1]?.trim().toUpperCase(), start?.[2]?.toUpperCase()]
    const usable =
      previous === ':'
        ? named.filter((c) => c.letter === letter || c.header.trim().toUpperCase() === name)
        : named
    // The best match first, since Tab takes it: the name itself, its start, any part of it.
    const rank = (header: string) => (header === typed ? 0 : header.startsWith(typed) ? 1 : 2)
    const found = usable
      .map((c) => ({ ...c, upper: c.header.trim().toUpperCase() }))
      .filter((c) => c.upper.includes(typed))
      .sort((a, b) => rank(a.upper) - rank(b.upper))
    return { ...none, suggestions: offer(found, inRange), from, to, hint }
  }

  // Right after `=` everything is offered. The `e` of 1e5 and the end of B:B are not names.
  const start = word === '' && /^\s*=\s*$/.test(before) && after.trim() === ''
  if ((!word && !start) || previous === ':' || /[\d.]/.test(before[from - 1] ?? '')) {
    return { ...none, hint }
  }

  const key = word.toUpperCase()
  // What follows the caret is replaced too if it is the rest of the same name (`su|m`), but
  // not if the word was typed in front of something else (`ro|B*C`).
  const tail = /^[a-z0-9_.]*/i.exec(after)?.[0] ?? ''
  const full = key + tail.toUpperCase()
  const sameName =
    Object.keys(FUNCTION_HELP).some((name) => name.startsWith(full)) ||
    named.some((c) => c.letter === full || c.header.toUpperCase().includes(full))
  const { to, inRange } = upTo(caret + (word && sameName ? tail.length : 0))
  const exact = named.filter((c) => c.letter === key)
  const byHeader = (match: (header: string) => boolean) =>
    named.filter((c) => !exact.includes(c) && match(c.header.toUpperCase()))
  const starting = byHeader((h) => h.startsWith(key))
  const containing = byHeader((h) => h.includes(key) && !h.startsWith(key))
  const functions = Object.entries(FUNCTION_HELP)
    .filter(([name]) => name.startsWith(key) && !inRange)
    .map(
      ([name, help]): Suggestion => ({
        kind: 'function',
        label: name,
        detail: help.summary,
        // Don't double a bracket that is already there.
        insert: /^\s*\(/.test(text.slice(to)) ? name : `${name}(`,
      }),
    )
  const suggestions = start
    ? [...offer(named, inRange), ...functions]
    : [...offer(exact, inRange), ...functions, ...offer([...starting, ...containing], inRange)]
  return { suggestions, from, to, complete: exact.length > 0, hint }
}

/** What each error means, for the formula bar. */
export const ERROR_HELP: Record<string, string> = {
  '#DIV/0!': 'Divides by zero',
  '#REF!': 'Uses a column that was deleted, or a range over more than one column',
  '#NAME?': 'Has an unknown name. Columns go by letter, or by name in brackets: [Last]',
  '#VALUE!': 'Does arithmetic on text, or uses a whole column outside SUM and the like',
  '#NUM!': 'The result is not a real number, or too large',
  '#CYCLE!': 'Depends on itself',
  '#ERROR!': "Can't be read: check brackets, commas and the number of arguments",
}
