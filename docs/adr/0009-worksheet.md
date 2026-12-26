# 0009: W, a worksheet in place of MON

Status: accepted, 2026-12-25

## Context
MON was a fixed table of live prices. The user wants something closer to Bloomberg's worksheets: choose the live columns, type in cells of their own, calculate, and keep several named sheets with groups.

## Decision
- **W replaces MON.** The `MON` command is gone. Saved MON lists become sheets (migration 009) and saved MON tabs become W tabs (`shell/persist.ts`). The old `watchlists` table is kept but unused, so an earlier version of the app still opens the database.
- **A sheet is one JSON document**, owned and versioned by the front end like the workspace (`screens/w/sheet.ts`). The backend stores it with its symbols alongside, which is all it needs to say where a series is used. A sheet with a version the app doesn't know is shown as such and never overwritten.
- **Three kinds of column:** live fields (`fields.ts`), the user's own, and formulas. A formula column applies to every row; typing in one of its cells overrides that row.
- **Graphics in cells** (added the same day; `graphics.ts`, `CellGraphics.tsx`). A fourth kind of column draws a small chart per security: line, area, up/down days, candles, volume, or where the price is in its range. It also has a number, which is what it sorts by and what formulas see. Number columns can show a bar, a heat map or an arrow (`display`). Charts are our own SVG: AG Grid's sparklines are in its paid edition, and a chart library per cell is too heavy. `GET /api/history` returns prices for many series in one call; the live quote replaces the last point, so the chart and the price agree between history refreshes. This made sheets version 2.
- **Our own formula engine** (`formula.ts`), Excel syntax. A letter or `[Header]` is the same row's cell, and `B:B` is the whole column. There are no references to a single cell in another row (`B7`), because rows are sorted and regrouped. Formulas are stored with column ids, so moving a column doesn't change them.
- **Two differences from Excel.** Blank is not 0 in arithmetic: the result is blank, so a price that hasn't loaded can't look like a real answer. Live percentages are fractions in formulas (5% is 0.05), as they would be in Excel, although the API sends 5.
- **Help while typing formulas** (`formulaAssist.ts`, `FormulaInput.tsx`): suggestions for functions and columns, and which argument comes next. The bar above the grid (`FormulaBar.tsx`) names the current cell and edits what is in it.
- **The current cell is a security and a column, not a position.** Prices can re-sort the sheet at any time and AG Grid keeps its focus by row number, so the sheet moves the focus along with the row, and rows stay where they are while something is being typed. Otherwise typing could end up in another security.
- **AG Grid Community only draws the sheet.** Order, sorting (within each group), values and formatting come from the sheet, because grouping and clipboard features are in AG Grid's paid edition.

## Alternatives
- **HyperFormula:** a complete Excel engine, but GPL or a paid licence, and built around fixed cell addresses.
- **A spreadsheet component (Univer, Handsontable):** heavy, or paid, and live rows keyed by security don't fit a free grid of cells.

## Consequences
- No copy and paste of cell ranges, and no subtotals per group yet.
- Two windows open on the same sheet: the last one to save wins, as with the workspace.
