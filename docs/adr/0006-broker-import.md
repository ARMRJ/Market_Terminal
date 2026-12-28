# 0006: Broker import (PORT): holdings anchor positions, transactions explain them

Status: accepted (2026-12-23)

## Context
The user's broker (an RRSP account, CAD) exports two CSV files: holdings (one row per position, export date only in the file name) and transaction history (no transaction ids, newest first). The sample history has a gap and doesn't reach back to the account's start, so replaying transactions alone gets some positions wrong. The plan in claude.md said positions are derived from trades only; that assumes a complete history.

## Decision
- **Parser per export format** (`portfolio/csv_export.py`), told apart by header row. It maps broker rows to our `Transaction` and `Holding` (`portfolio/models.py`); nothing downstream sees broker column names. Quirks handled there:
  - signed sells, blank symbols on cash rows;
  - "Stock dividend" with quantity 0 is a cash distribution;
  - DRIP buys with price 0, price taken from the description;
  - fee rows that are rebates when positive;
  - US-listed securities whose holdings price columns are USD though labelled CAD (the transactions' price currency decides).
- **Positions = latest holdings snapshot + later transactions.** Replaying the history up to the snapshot date checks it: differences are reported as gaps (UI: warning icon and banner), never filled in by guessing. Without a snapshot, positions come from the history alone.
- **Average cost** (Canadian method, matches the broker's book value): buys add the full settlement amount (commission and FX included); sells take out their share at the average and book the rest as realized P&L. A sell needing more units than the history shows is flagged as partial.
- **Idempotent imports:** a file whose sha256 was seen is skipped; transaction rows are keyed by a hash of their contents plus how many identical rows came before them in the file, so overlapping exports add nothing while genuinely repeated rows (two equal rebates on a day) are kept. A holdings file replaces the snapshot for its account and date.
- **Privacy:** accounts are keyed by the last four digits of the account number; digit runs of 6 or more in descriptions (account, bank, confirmation numbers) are masked to their last four. Originals are archived in `data/imports/` (gitignored), rows in the local DuckDB. Nothing goes to outside services.
- **Prices:** each symbol has a quote ticker, guessed on import (`XIU` → `XIU.TO` for CAD, as-is for USD) and editable in PORT (Cboe Canada listings are `.NE` on Yahoo). Valuation uses the stored close when it is at least as new as the snapshot, else the broker's snapshot price; foreign prices convert with the stored FX series (`FX:USDCAD`), falling back to the rate implied by the snapshot.
- **RRSP:** tax-deferred, so no tax lots, ACB reporting or withholding analysis. Realized P&L is shown as performance only.

## Consequences
- Income, fees and realized P&L cover only the imported history; the UI says so. Importing an older transaction export closes gaps (the check is re-run each time).
- Cash balance is not shown: the holdings export doesn't include it and the history is incomplete.
- Splits on imported trades are handled since ADR 0010. Ticker changes are still open (see claude.md open questions).
- Adding a broker means a new parser module producing the same models; the store and ledger don't change.

## Changed 2026-12-27
- **Unreadable rows are kept with their file** and shown on every PORT page until the file is read in full or the user dismisses them. A file seen before is read again if it had such rows, or was imported before they were recorded; only rows not stored yet are added.
- **Trades on the snapshot's own day** count as later than it when the snapshot's units only match the history without them. All of a symbol's rows that day are taken together: if the export fell between two of them, the difference stays a gap until a newer holdings export.
