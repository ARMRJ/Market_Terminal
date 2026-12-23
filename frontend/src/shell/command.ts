/**
 * Command-bar parsing. Syntax follows Bloomberg: arguments first, function last
 * (`AAPL G`). Function first (`G AAPL`) is also accepted.
 */

function tokenize(search: string): string[] {
  return search.trim().toUpperCase().split(/\s+/).filter(Boolean)
}

/** Which token of the input names the function, if any: prefers the last token. */
function functionTokenIndex(tokens: string[], mnemonic: string): number {
  const last = tokens.length - 1
  if (last >= 0 && mnemonic.startsWith(tokens[last] ?? '')) return last
  if (last > 0 && mnemonic.startsWith(tokens[0] ?? '')) return 0
  return -1
}

/**
 * How well a function matches what the user typed, from 0 (hide) to 1.
 * An exact mnemonic in the function position ranks highest; a title match lowest.
 */
export function matchScore(mnemonic: string, title: string, search: string): number {
  const tokens = tokenize(search)
  if (tokens.length === 0) return 1
  const m = mnemonic.toUpperCase()
  const index = functionTokenIndex(tokens, m)
  if (index >= 0) {
    const exact = tokens[index] === m
    return (exact ? 1 : 0.8) - (index === 0 && tokens.length > 1 ? 0.1 : 0)
  }
  return title.toUpperCase().includes(search.trim().toUpperCase()) ? 0.3 : 0
}

/** Panel arguments from typed text: `aapl  msft/spy` → `['AAPL', 'MSFT/SPY']`. */
export function parseArgs(input: string): string[] {
  return tokenize(input)
}

/**
 * The series name being typed: the end of the last token, after any `/` or `~` operator
 * (`AAPL/MS` → `MS`). Empty once the user has typed a space after it.
 */
export function seriesFragment(search: string): string {
  if (/\s$/.test(search)) return ''
  const last = search.split(/\s+/).at(-1) ?? ''
  return (last.split(/[/~]/).at(-1) ?? '').toUpperCase()
}

/** `search` with the fragment being typed replaced by `name`, ready for the next token. */
export function completeSeries(search: string, name: string): string {
  const fragment = seriesFragment(search)
  return `${search.slice(0, search.length - fragment.length)}${name} `
}

/**
 * What to type for a series: its code (`FX:USDCAD` → `USDCAD`), unless another listed
 * series has the same code, then the full id.
 */
export function seriesName(id: string, others: readonly string[]): string {
  const code = (s: string) => s.split(':').at(-1) ?? s
  const shared = others.some((o) => o !== id && code(o) === code(id))
  return shared ? id : code(id)
}

/** The arguments to pass when the user picks `mnemonic`: every token except the function's. */
export function argsFor(mnemonic: string, search: string): string[] {
  const tokens = tokenize(search)
  const index = functionTokenIndex(tokens, mnemonic.toUpperCase())
  if (index < 0) return tokens.length === 1 ? [] : tokens
  return tokens.filter((_, i) => i !== index)
}

/** A panel's new args when tickers typed alone are sent to it: replaced, or appended once. */
export function retarget(
  current: readonly string[],
  typed: readonly string[],
  mode: 'replace' | 'append',
): string[] {
  if (mode === 'replace') return [...typed]
  return [...current, ...typed.filter((t, i) => !current.includes(t) && typed.indexOf(t) === i)]
}

/** True when the input names a function (`AAPL G`, `MO`), so it isn't just tickers. */
export function namesFunction(
  screens: readonly { mnemonic: string; title: string }[],
  search: string,
): boolean {
  return screens.some((s) => matchScore(s.mnemonic, s.title, search) >= 0.8)
}
