# 0003: Charting libraries, split by job

Status: accepted (2026-11-19)

## Context
G compares different series against each other (FX vs a policy rate vs CPI): mixed units and frequencies. The user also wants TradingView-style technical analysis: trend lines, horizontal levels, indicators and most drawing tools. No free library does both well, and TradingView's own Advanced Charts library needs an application that is usually granted to public-facing companies.

## Decision
Split charting by job, as Bloomberg separates G from GP:
- **G (compare series): TradingView Lightweight Charts** (Apache 2.0). Built-in log, percentage and rebase-to-100 scales, panes for different units, fast on long histories. No drawing tools or indicators. Keeps TradingView's attribution logo (their licence terms).
- **GP (technical analysis on one instrument): KLineChart**, with KLineChart Pro's toolbar if it holds up (both Apache 2.0). Built-in indicators and drawing tools, candle-centred. Needs OHLC data, so it arrives with the equity/crypto adapters (phase 4).
- **ECharts** only later, for non-time-series views (yield curve, correlation heatmap, scatter).
- Each chart library sits behind a small interface inside its screen, so a library can be swapped (e.g. for TradingView Advanced Charts if ever approved) by changing one module.
- All chart themes read the colour tokens in `frontend/src/index.css`.

## Consequences
- Two chart libraries to keep themed consistently (both ~50 KB gzipped).
- Indicators and drawing tools in G, if wanted, come from KLineChart in GP rather than being rebuilt.
- KLineChart Pro is far less active than the core (checked 2026-11-19); evaluate it before relying on it.
