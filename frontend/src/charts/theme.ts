/** Reads design tokens (CSS custom properties from index.css) for canvas-based charts. */

export interface ChartTheme {
  background: string
  text: string
  /** Least prominent text: inactive things (e.g. aircraft on the ground). */
  subtle: string
  accent: string
  grid: string
  border: string
  crosshair: string
  labelBackground: string
  fontFamily: string
  up: string
  down: string
  series: string[]
}

const SERIES_TOKENS = 5

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

export function readChartTheme(): ChartTheme {
  return {
    background: token('--color-surface', '#13171d'),
    text: token('--color-fg-muted', '#8b94a3'),
    subtle: token('--color-fg-subtle', '#5d6573'),
    accent: token('--color-accent', '#4c8dff'),
    grid: token('--color-border', '#262c36'),
    border: token('--color-border', '#262c36'),
    crosshair: token('--color-border-strong', '#343b47'),
    labelBackground: token('--color-surface-3', '#222833'),
    fontFamily: token('--font-mono', 'monospace'),
    up: token('--color-up', '#2db87d'),
    down: token('--color-down', '#e5534b'),
    series: Array.from({ length: SERIES_TOKENS }, (_, i) =>
      token(`--color-series-${i + 1}`, '#4c8dff'),
    ),
  }
}
