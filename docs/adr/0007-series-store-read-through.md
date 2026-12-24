# 0007: Series database: check the store first, fetch only what's missing

Status: accepted (2026-12-24)

## Context
Every series was already stored in DuckDB, but nothing decided whether data was missing: monthly CPI was requested daily, and opening a chart never brought newer data. Yahoo rewrites its whole adjusted history at each dividend, so rows fetched at different times didn't match. Two ids could point at one source series, and registering an existing id overwrote it.

## Decision
- **Identity:** the readable `CLASS:CODE` id stays the only identifier. One id is one series from one source, and one source series has one id; unique indexes enforce both. The same measure from two sources is two series. When a catalog entry moves to another source, the new history replaces the old data in one transaction, once it has been downloaded.
- **Read, then update behind:** a request returns stored data at once. If data may be missing it queues a background update and says so (`series.updating`), and the screen reads again after 3 seconds. `ingest/freshness.py` decides from the frequency, the usual publication time and the last fetch.
- **Fetch only the end:** from the last stored date minus an overlap for revisions. The whole history is downloaded on first use, after a split or restated prices, after a source change, and every 90 days.
- **Our own adjusted close:** dividends, capital gains and splits are stored, and `adj_close` is calculated on read: each payout scales earlier closes by `1 - payout / previous close`. Splits are not applied, because Yahoo's prices already include them. A new dividend is one new row. After each full download our result is compared with Yahoo's, and a difference above 0.5% is logged.
- **Classes:** `domain/instruments.py` has one class per asset type with only the attributes that make sense for it. `SeriesLibrary.get("AAPL")` returns a `Stock`. The class comes from the id's prefix and isn't stored separately, so the two can't disagree.
- **Revisions:** when a source changes a published value, the old one is kept in `observation_revisions`.
- **Backups:** `data/backups/` gets a copy each day (7 kept) and before each migration (3 kept). If the copy before a migration fails, the migration doesn't run.

## Restoring a backup
1. Close the app.
2. Move `data/market.duckdb` and, if it exists, `data/market.duckdb.wal` somewhere safe. Don't leave the old `.wal` behind: it belongs to the old file.
3. Copy the backup to `data/market.duckdb`. If the backup has a `.wal` file next to it, copy that to `data/market.duckdb.wal`.
4. Start the app. An older backup is migrated on opening.

## Consequences
- Some companies pay dividends in a different currency from their share price (e.g. TSX stocks paying in USD). yfinance drops the dividend's currency before we see it, so we may treat US$1 as C$1. The comparison catches this only if Yahoo's own figure is right. A fix needs another dividend source.
- Market holidays aren't known: a daily series may be asked for again hourly on a holiday, but only when it is opened or a scheduled update runs.
- Revision times say when we saw a change, not when it was released. Nothing is known about revisions before this feature.
- Backups are on the same disk as the database, so they don't protect against disk failure.
- A company that changes its ticker appears as a new series.
