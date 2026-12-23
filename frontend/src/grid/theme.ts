/**
 * AG Grid theme built from the design tokens in index.css, so grids match the rest of the
 * app. Grid-specific code lives under src/grid/, as chart code lives under src/charts/.
 */
import { AllCommunityModule, colorSchemeDark, ModuleRegistry, themeQuartz } from 'ag-grid-community'

ModuleRegistry.registerModules([AllCommunityModule])

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

export function gridTheme() {
  const mono = token('--font-mono', 'monospace')
  return themeQuartz.withPart(colorSchemeDark).withParams({
    backgroundColor: token('--color-surface', '#13171d'),
    chromeBackgroundColor: token('--color-surface', '#13171d'),
    foregroundColor: token('--color-fg', '#e4e7ec'),
    subtleTextColor: token('--color-fg-subtle', '#5d6573'),
    headerTextColor: token('--color-fg-subtle', '#5d6573'),
    borderColor: token('--color-border', '#262c36'),
    accentColor: token('--color-accent', '#4c8dff'),
    rowHoverColor: token('--color-surface-2', '#1a1f27'),
    selectedRowBackgroundColor: token('--color-accent-muted', '#4c8dff26'),
    fontFamily: token('--font-sans', 'sans-serif'),
    cellFontFamily: mono,
    fontSize: 12,
    headerFontSize: 11,
    headerFontWeight: 500,
    rowHeight: 26,
    headerHeight: 28,
    spacing: 4,
    cellHorizontalPadding: 10,
    wrapperBorder: false,
    wrapperBorderRadius: 0,
    borderRadius: 2,
    columnBorder: false,
    headerColumnBorder: false,
  })
}
