# 0004: Market data from yfinance, OHLC bars, tickers added on demand

Status: accepted (2026-11-19). Amended by [0007](0007-series-store-read-through.md): the adjusted close is now our own calculation, and series are updated only when data may be missing.

## Context
The user wants stocks, ETFs, indices and crypto with candlestick charts, for personal use, free. Until now every series had one value per date and came from a fixed catalog.

## Decision
- **Source:** Yahoo Finance through the unofficial `yfinance` library (`adapters/yahoo.py`). Fine for personal use; not licensed for redistribution and can break or rate-limit. Everything Yahoo-specific stays in that file so a paid vendor (Polygon, Databento, ...) can replace it.
- **Bars:** a `bars` table (open/high/low/close/adj_close/volume). Series have a `kind`: `values` or `bars`.
- **Price adjustment** (yfinance `auto_adjust=False`):
  - Candles and price lines use **split-adjusted** OHLC (as quoted, matches TradingView's default).
  - Comparisons (rebase to 100, % change, change over range, later spreads/ratios) use **adj_close**, split- *and* dividend-adjusted, i.e. total return.
- **On-demand tickers:** `POST /api/series {symbol}` looks the symbol up with any provider implementing `SymbolLookup`, registers it as `CLASS:SYMBOL` (`EQ:AAPL`, `EQ:RY.TO`, `CRYPTO:BTC-USD`, `INDEX:^GSPC`, `ETF:...`, `FX:...=X`) and ingests full history. G calls it automatically when a GET returns 404. Afterwards the series is served from the store and refreshed by the scheduler like any other.
- **Errors:** unknown ticker -> 404; provider unreachable -> 502 with the reason; "no new prices since last fetch" (weekends) is not an error.

## Consequences
- Each new ticker costs one full-history download on first use (seconds).
- The registry grows with every ticker tried; the scheduler refreshes all of them daily. Fine at personal scale; revisit (e.g. only refresh recently viewed) if it grows to hundreds.
- Yahoo's daily bar dates are the exchange's local trading date; crypto uses UTC days.
