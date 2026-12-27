# 0010: Portfolio performance and benchmarks

Status: accepted, 2026-12-26

## Context
PORT showed what is held and its profit, not how the portfolio did over time or against an alternative. The broker exports have transactions and one holdings snapshot, but no daily values and no cash balance.

## Decision
- **Replay forward.** `portfolio/history.py` rebuilds units and cash day by day from the first deposit, on the trade date, and values each day at the stored close and exchange rate (the last known one on holidays). PORT's positions still roll the snapshot forward (ADR 0006); the two are compared, not merged.
- **Nothing shown if the history doesn't add up.** Returns are blocked, with the reason, when more was sold than held, cash stays negative for over 5 days, rows of an unknown kind have units or matter in size (over 1% of deposits), or holdings differ from the snapshot in a way later purchases can't explain. If only the newest trades are missing, the figures stop at the last imported transaction and say so.
- **A second check:** the broker writes the units held on each distribution row. The page says how many agree with ours.
- **Two returns.** Time-weighted (how the investments did) compares with a benchmark; money-weighted (how the user's dollars did) compares with the same deposits, on the same days, in the benchmark. A day's return is `(value + withdrawals) / (previous value + deposits) - 1`: deposits count from the start of their day, withdrawals from the end, in both returns. Periods over 366 days are per year; shorter ones never are.
- **No return on almost no money.** The part of a deposit that pays for a purchase up to 5 days earlier, if no sale has, is moved back to that purchase; otherwise the days between would be measured on next to nothing. Once a withdrawal or a fee leaves under 1% of the account, returns pause until the next deposit, so a closing fee isn't a loss of 100%.
- **Contributions add up.** Each day's gain per holding splits into price, currency and income, and is linked by the growth so far, so the rows sum exactly to the period's return.
- **Dividends count from the ex-date**, when the price drops, as money owed. The broker's payment replaces the estimate, matched by the record date in its description, else the newest dividend of about that amount. One not paid within 60 days is taken back.
- **Splits.** `portfolio/splits.py` puts trades and the snapshot on today's units, matching the split-adjusted closes, for positions too. The broker's own split row (within 10 days of the ex-date) is recognised, and only its difference from the exact ratio is kept, so units match the broker's. That row's date also decides whether a snapshot already includes the split. This settles the point ADR 0006 left open.
- **Holdings without market data** (often sold ones) are valued at the user's own trade prices, and listed. The page asks `/api/quotes` for every ticker it needs, so missing ones are added on first use.
- **Benchmarks are mixes of ETFs** with weights reset monthly, quarterly or yearly, dividends reinvested, in the account currency. Saving a change adds a version with its date (migration 010), because a mix chosen after seeing its results proves little; the page shows the date. ETFs include their fees, so they are something the user could really have bought.
- **Calculated on request**, not stored: imports, ticker changes and corrected prices show up at once.

## Consequences
- Trades are valued at that day's close, so the gap between trade price and close counts as that day's price gain.
- Currency gain covers only the currency a holding is quoted in, not what a Canadian-listed fund of foreign shares holds.
- Yahoo sometimes records a spin-off as a split. Such an action would change the units wrongly; the snapshot and distribution checks should catch it.
- Prices quoted in pence (London) are stored as if in pounds, for PORT positions too, so such a holding shows 100 times its value. Not fixed: nothing here holds one.
- Transfers in kind, ticker changes and mergers aren't understood yet; they block the figures instead of bending them.
- No risk-adjusted figures yet: too little history to mean much.
