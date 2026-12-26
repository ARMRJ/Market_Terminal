# 0009: W, a worksheet in place of MON

Status: accepted, 2026-12-25

## Context
MON was a fixed table of live prices. The user wants something closer to Bloomberg's worksheets: choose the live columns, type in cells of their own, calculate, and keep several named sheets with groups.

## Decision
- **W replaces MON.** `MON` stays as an alias (`ScreenDef.aliases`). Saved MON lists become sheets (migration 009) and saved MON tabs become W tabs (`shell/persist.ts`). The old `watchlists` table is kept but unused, so an earlier version of the app still opens the database.
- **A sheet is one JSON document**, owned and versioned by the front end like the workspace (`screens/w/sheet.ts`). The backend stores it with its symbols alongside, which is all it needs to say where a series is used. A sheet with a version the app doesn't know is shown as such and never overwritten.
- **Three kinds of column:** live fields (`fields.ts`), the user's own, and formulas. A formula column applies to every row; typing in one of its cells overrides that row.
- **Our own formula engine** (`formula.ts`), Excel syntax. A letter or `[Header]` is the same row's cell, and `B:B` is the whole column. There are no references to a single cell in another row (`B7`), because rows are sorted and regrouped. Formulas are stored with column ids, so moving a column doesn't change them.
- **Two differences from Excel.** Blank is not 0 in arithmetic: the result is blank, so a price that hasn't loaded can't look like a real answer. Live percentages are fractions in formulas (5% is 0.05), as they would be in Excel, although the API sends 5.
- **AG Grid Community only draws the sheet.** Order, sorting (within each group), values and formatting come from the sheet, because grouping and clipboard features are in AG Grid's paid edition.

## Alternatives
- **HyperFormula:** a complete Excel engine, but GPL or a paid licence, and built around fixed cell addresses.
- **A spreadsheet component (Univer, Handsontable):** heavy, or paid, and live rows keyed by security don't fit a free grid of cells.

## Consequences
- No copy and paste of cell ranges, and no subtotals per group yet.
- Two windows open on the same sheet: the last one to save wins, as with the workspace.
