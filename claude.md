# Market Terminal

Personal Bloomberg-style market data web app. Status: phase 6 (broker import, PORT) and the series database (DB) built; live checks of 3a, 3b, 4, 5, 6 and the series database pending on the user's machine. See Roadmap.

## Commands
Run `make help`. Main ones: `make install`, `make dev` (browser at http://127.0.0.1:5173), `make desktop`, `make desktop-dev`, `make test`, `make lint`, `make format`, `make ingest`, `make gen-client`.
- After changing an API endpoint or response model: `make gen-client` (regenerates `frontend/src/api/schema.d.ts`; never edit it by hand). openapi-typescript runs through `npx` with its own TypeScript 5 because the project uses TypeScript 7.
- DuckDB allows one writing process: `make ingest`, `make dev` and `make desktop` can't hold `data/market.duckdb` at the same time. The app ingests on its own (startup catch-up, daily schedule, and when a screen opens a series that may be missing data) and G and DB have refresh buttons. `make ingest` skips up-to-date series; `SERIES=...` forces one. `make load-indices` adds every S&P 500 and S&P/TSX Composite stock and 25 sector ETFs (`ingest/indices.py`; resumable, paced for Yahoo).
- The Claude Code sandbox can't reach provider APIs (bankofcanada.ca etc.). Test adapters with recorded fixtures; live fetches happen on the user's machine.
- Backend venv: `backend/.venv`, created with `--system-site-packages` (pywebview needs system PyGObject). pip + `pyproject.toml`, not uv (uv isn't installed here).
- Front end: npm (no pnpm). In the Claude Code sandbox, npm needs `npm_config_cache=$TMPDIR/npm-cache`.
- Before finishing any change: `make lint` and `make test` must pass.

## Stack (details and rationale in docs/adr/)
- **Backend:** Python 3.12+, FastAPI, Pydantic v2, pydantic-settings (`MT_` env prefix), DuckDB behind `SeriesStore`, httpx, APScheduler 3 (in-process). Planned: Parquet, Polars. pytest + respx, ruff, pyright.
- **Front end:** Vite, React 19, strict TypeScript, Tailwind v4 with shadcn/ui conventions (`components.json`, `cn()` in `src/lib/utils.ts`), cmdk command bar, dnd-kit tab strip, Zustand, TanStack Query, openapi-fetch with generated types, Lightweight Charts (G), AG Grid Community (W, PORT, DB), KLineChart (GP). Planned: ECharts only for non-time-series views, dockview. Biome, Vitest.
- **Desktop:** pywebview, GTK backend, frameless window (`desktop/launcher.py`).

## Repo layout
```
backend/src/market_terminal/   app.py (factory, lifespan, token middleware), config.py, catalog.py (known series)
  domain/                      models (Observation, SeriesDef, IngestRun), ports (SeriesProvider), adjust.py (our adjusted close),
                               instruments.py (one class per asset type)
  adapters/                    one module per provider (boc.py, ecb.py, statcan.py, yahoo.py); default_providers()
  store/                       SeriesStore (DuckDB) + numbered SQL migrations, backup.py
  services/                    SeriesLibrary: `get("AAPL")` returns a Stock, etc.
  ingest/                      IngestService, freshness.py (is anything missing?), scheduler, `python -m market_terminal.ingest`
  api/                         routers (health, series incl. /series/search, quotes); response models are the API contract
backend/tests/                 offline: fixtures/ hold recorded provider responses; FakeProvider in conftest
frontend/src/api/              generated schema.d.ts, typed client + QueryClient
frontend/src/charts/           chart wrappers (library-specific code lives only here) + theme from tokens
frontend/src/grid/             AG Grid setup (module registration, theme from tokens)
frontend/src/components/ui/    shared controls (Segmented)
frontend/src/shell/            title bar + tabs, command bar, workspace, status bar, shortcuts, session token
frontend/src/screens/          registry.ts; one folder per function (w/, g/), each registers itself
desktop/launcher.py            starts API thread, opens the window, JS bridge
docs/adr/                      architecture decision records
```

## Visual direction: institutional, modern, sleek
References: Koyfin, current TradingView, Linear. Dark neutral greys (not pure black), 1px borders, no heavy shadows. Inter for UI, JetBrains Mono with tabular figures (`.num` class) for every number. One accent (bright red; brighter than the muted red of `down`), muted green/red for up/down. Dense, small type, strict alignment. Subtle motion only. All colours and fonts are tokens in `frontend/src/index.css` (`@theme`); never hard-code colours in components. AG Grid and chart themes must read the same tokens.

## Goals
- Web front end, Bloomberg-style (dense panels, keyboard-driven command bar), run as a desktop app through pywebview.
- Chrome-style tabs: open, close, reorder, rename; each tab is an independent workspace (its own panels, symbols, layout) saved and restored on restart.
- Delayed data is acceptable for now; real-time may come later.
- Scalable later; data providers must be easy to swap.
- Scope: equities, macro/rates, crypto, options, and official sources (Statistics Canada, ECB, Bank of Canada).
- Later: import the user's own trade history from broker Excel exports (portfolio, positions, P&L views).

## Screens (opened from the command bar by typing the mnemonic)
Each screen opens inside the current tab as a panel; a tab can hold several panels. A function run from the command bar replaces the tab's loaded one (the newest panel if there are several) instead of splitting the page; the same function again keeps its settings, except W, which starts a new sheet. A screen's own `openPanel` still adds a panel beside it.
- Command syntax (decided): Bloomberg order, arguments then function: `AAPL MSFT G`. Function first (`G AAPL`) also works. Typing any letter outside an input opens the command bar (top left, below the tabs); Ctrl+K too. An empty tab shows the command bar in the page, focused; typing and Ctrl+K go there. Every text entry box uses the `field` class (`index.css`).
- Screen registry: each screen calls `registerScreen({ mnemonic, title, description, component })` (`securities: false` if its arguments aren't tickers) and is imported in `frontend/src/screens/index.ts`. The command bar and workspace only read the registry; a new screen touches nothing else.
- Shortcuts (mapping in `frontend/src/shell/shortcuts.ts`): two sets for tabs.
  - Ctrl, Chrome-style, desktop window only (browsers reserve these and never pass them to a page): Ctrl+T new, Ctrl+W close, Ctrl+Tab / Ctrl+Shift+Tab or Ctrl+PgDn/PgUp switch, Ctrl+1..8 jump, Ctrl+9 last. Ctrl+K command bar.
  - Alt, work everywhere including the browser: Alt+T new, Alt+W close, Alt+[ / Alt+] previous/next, Alt+1..8 jump, Alt+9 last. Matched on physical keys (`e.code`).
  - Double-click a tab to rename; middle-click closes.

### W: worksheet (docs/adr/0009)
- Excel-like sheets of securities. `W` opens the first sheet; `AAPL MSFT W` makes a new one. The panel's args mirror the sheet's symbols, so the header editor and the command bar add and remove rows.
- Columns: live fields (`screens/w/fields.ts`), the user's own cells, and formulas (`formula.ts`; same-row cells by letter or `[Header]`, whole column as `B:B`). A formula column applies to every row and one cell can override it. Percentages are fractions in formulas.
- Chart columns (sparkline, area, up/down days, candles, volume, range; 1M to 5Y, range also 1D) and `display` on number columns (bar, heat map, arrow): `graphics.ts` (pure), `CellGraphics.tsx`, `useHistories.ts`, fed by `GET /api/history` (`api/history.py`; 5Y is weekly). A chart column sorts by its number and formulas can use it.
- Group headings hold the rows below them; drag to move, click to collapse. A header click sorts within groups and is only a view.
- Keys: type or double-click to edit, F2 on a symbol, Enter or double-click on live data opens G, Delete clears a cell or removes a row, Ctrl+Z undoes.
- The bar above the grid names the current cell and edits its content; typing `=` suggests functions and columns (`formulaAssist.ts`). The current cell follows its row when prices re-sort the sheet, and rows don't move while something is being typed (`SheetGrid.tsx`).
- The sheet model is pure (`sheet.ts`); `sheetStore.ts` loads once, saves 600 ms after a change and runs API calls in order. `/api/worksheets` stores each sheet as one JSON document the front end owns, plus its symbols.
- `/api/quotes` gives last, change from the previous value (no % change for Percent-unit series), day and 52-week range, 1M/YTD/1Y change, volume, data date, fetch time, source, error. Polls 15s/1m/5m. Asking for quotes marks series as watched; the scheduler re-fetches watched bar series every `MT_QUOTE_REFRESH_MINUTES` (default 5).

### G: graph
- Plots one or more series: `AAPL G`, `AAPL MSFT RY.TO G`, `USDCAD G`. Any series from any source can be mixed. Unknown tickers are added on demand (docs/adr/0004).
- Built (3a): date ranges (1M 3M 6M YTD 1Y 5Y MAX), modes Price / =100 (rebase) / % (change since range start), Lin/Log, Candles/Line.
  - Price mode: series with the same currency/unit share a pane and axis; other units get their own pane. Candles only for a single bar series in its pane.
  - Rebase and % modes: one pane, lines, on dividend-adjusted closes (total return) from the range start. Log is off in % mode.
  - Legend: last price, change over the range (total return for bar series), data date, fetch time, source, fetch errors, refresh.
  - Logic is pure and tested in `screens/g/plot.ts` and `lines.ts`; `charts/timeSeriesChart.ts` only draws a `Plot`.
- Built (3b): derived series `A/B` (ratio) and `A~B` (spread, same unit only), computed in the front end (`screens/g/derive.ts`). Inputs of different frequencies are aligned on the union of their dates with the last value carried forward; the method is in the series description.
- Built (3b): the command bar suggests known series (`/api/series/search`) for the name being typed, including the operand after `/` or `~`; picking one completes it. Unknown tickers are still added on demand when G loads them.
- Series come through the generic `get_series` contract using our own series ids, so G never knows which provider or frequency produced them. The API aligns series of different frequencies (daily prices vs monthly macro) by resampling, with the method shown to the user.
- Chart settings (series list, range, mode, scale, style) are per panel and saved with the workspace.
- Charting: TradingView Lightweight Charts (see docs/adr/0003). Built-in log, % and rebase-to-100 scales; panes for different units; max two visible y-axes per pane. Downsample long histories (LTTB) before plotting.

### GP: price graph with technical analysis
- One instrument's candles with indicators and drawing tools (trend lines, horizontal levels, Fibonacci, notes): KLineChart 10 core with our own toolbar (Pro didn't hold up; docs/adr/0003). `AAPL GP`.
- Built (4): candles/hollow/OHLC/line, overlay indicators MA EMA BOLL SAR, pane indicators VOL MACD RSI KDJ CCI OBV, drawing tools with magnet; right-click a drawing to delete it. Value series (e.g. USDCAD from the BoC) are drawn as a line without volume. Chart code only in `charts/taChart.ts`; data mapping in `screens/gp/candles.ts`.
- Needs OHLC data, so it comes with the equity/crypto adapters. The Bank of Canada only publishes one daily value.

### PORT: portfolio
- Built: broker holdings and P&L from imported CSV exports (docs/adr/0006). Summary strip (market value, day, unrealized, book, realized, income, fees, contributions), Positions (held or closed) / Performance / Risk / Transactions pages (`PORT PERFORMANCE` opens one by name; `pageOf` in `portfolio.ts`), gap warnings where the history doesn't explain the holdings, and a banner for rows of imported files that couldn't be read (importing such a file again reads it again; the user can dismiss it). "Import files" uploads CSVs; "Import folder" reads `imports/` (`MT_BROKER_IMPORT_DIR`). Click a position for G; double-click its Ticker to fix the pricing ticker (e.g. `ABC.NE`). Positions are priced from stored quotes (registered and kept fresh through `/api/quotes`), else the broker's snapshot price.
- Performance page, built (docs/adr/0010): time- and money-weighted returns by period, growth and drawdown against a benchmark, contribution per holding (price, currency, income), returns by month. Benchmarks are dated ETF mixes the user edits on the page. `GET /api/portfolio/performance`, `/api/portfolio/benchmarks`; the maths is in `portfolio/` (`history.py` replay, `performance.py`, `benchmark.py`, `report.py` puts it together). If the history doesn't add up, the page says why and shows no returns. Performance and Risk read stored prices and rates through `portfolio/market.py`; Positions uses `_latest` and `_fx` in `service.py`.
- Risk page, built (docs/adr/0011, `PORT RISK`): every usual risk measure per holding and for the portfolio (share of risk, volatility, VaR, expected shortfall, drawdown, beta, alpha, Sharpe...), correlations, past market falls. Today's holdings at today's weights over past prices. Clicking a figure explains it with its own numbers: each measure in `screens/port/risk.ts` must have `what` and `how`. `GET /api/portfolio/risk`; maths in `portfolio/risk.py`, data in `risk_report.py`.
- Later, only if asked: attribution, ideas and screening. A Mix page (best-Sharpe asset mix with the user's views) was built and removed on 2026-12-28: too many inputs, and a result the user couldn't trace. Don't bring back an optimizer, for asset classes or single holdings, unless asked.

### DB: series database
- Built (docs/adr/0007): every stored series with its ID, class, source, units, frequency, dates, last update and error; filter box, "problems only", time of the last backup. Click or Enter opens a series' stored data beside the list (`DataPane.tsx`: prices or values, dividends, capital gains, splits, newest first); double-click opens G; the row buttons fetch now or remove (Delete key) after a confirmation that names the watchlists and portfolio symbols using it. Catalog series can't be removed. Logic in `screens/db/database.ts`.
- Excel export: tick series (or open one), optionally set From/To, "Export to Excel". `GET /api/export/series.xlsx` (`api/export.py`, `services/excel.py`; full ids, at most 100) writes a "Series" sheet of details, a "Combined" sheet of closes/values by date when there are several, then one sheet per series. Text is always written as text, never as a formula. On desktop the launcher's `save_export` asks where to save and never overwrites a file; a browser downloads it.

### NEWS: headlines
- Built: a table of headlines (time, source, headline, summary) from the RSS/Atom feeds listed in `rss_urls.txt` (`MT_NEWS_FEEDS_FILE`; one URL per line, optional label after it, `#` comments; re-read on every fetch). `FED NEWS` or the search box filters (all words, case ignored; saved as the panel's args); a source dropdown filters further. Click/Enter opens the article in the system browser (bridge `open_url`, http(s) only).
- Ingest/serve split as for series: `adapters/rss.py` (stdlib XML; drops non-http links, strips HTML), `ingest/news.py` fetches all feeds every `MT_NEWS_REFRESH_MINUTES` (default 10) and at startup, 8 at a time; `news_items` keyed on the article link so a story in two feeds is stored once; kept `MT_NEWS_RETENTION_DAYS` (30). Each feed's last fetch/error is in `news_feeds` and shown on the screen ("n failing"). `GET /api/news`, `POST /api/news/refresh`.

### FLY: flight map
- Live aircraft positions on a map (docs/adr/0005). `FLY` shows everything in view; arguments filter by flight number, callsign prefix or ICAO24 address: `AC871 FLY`, `ACA WJA FLY`. Flight numbers (IATA, `AC871`) are matched to the ICAO callsigns aircraft broadcast (`ACA871`) through `IATA_TO_ICAO` in `screens/fly/flights.ts` (major carriers; extend as needed).
- Details card: route (departure and destination airports, progress, km to go) and takeoff/landing times from `GET /api/flights/route` (looked up on click, cached 10 min; unknown flights 30 min). AeroDataBox via RapidAPI gives scheduled, estimated and actual (runway) times, gates and aircraft model when a key is set (`MT_AERODATABOX_KEY`, or `AERODATABOX_API_KEY`/`AERODATABOX_KEY`/`RAPIDAPI_KEY`, in the environment or the repo-root `.env`); otherwise adsbdb gives the route only and arrival is estimated from distance left and ground speed. Times shown in each airport's local time. Logic in `screens/fly/route.ts`.
- Search box in the strip: finds a flight in the loaded area, else with one worldwide request (4 credits), then selects it and flies the map there. A selected flight always shows, even if the filter would hide it.
- Built: OpenSky Network through `/api/flights` (cached per 1° box, backs off on 429; optional OAuth client via `MT_OPENSKY_CLIENT_ID`/`MT_OPENSKY_CLIENT_SECRET`), MapLibre GL with the CARTO Dark Matter basemap, planes rotated to their track and coloured by altitude band, dead-reckoned between polls. Strip: count, as-of time, credits left and cost per request, altitude legend, poll 5s (with a client)/10s/30s/60s. Click a plane for details (altitude, speed, track, vertical rate, squawk with emergencies flagged, type). Map code only in `charts/baseMap.ts` and `charts/flightMap.ts`; logic in `screens/fly/flights.ts`.
- Radar (docs/adr/0008): Off / Rain / Snow in the strip, saved with the panel; ECCC's North American composite under the planes, newest image or the last hour played. Shared with WX: `frontend/src/radar/` (logic, controls), `charts/baseMap.ts` (map layers).

### WX: weather
- Built (docs/adr/0008): `MONTREAL WX`, `NEW YORK WX`: all arguments are one place name; if several match, a picker, and the choice is saved with the panel. Alerts, current conditions, radar around the place (Canada and continental US; rain or snow by temperature until the user picks), 48 hours, 14 days, in the place's local time.
- In Canada ECCC wins and Open-Meteo fills the gaps (dotted underline); elsewhere Open-Meteo alone. Rules in `backend/src/market_terminal/weather/merge.py`; caching in `weather/service.py`; `GET /api/weather`, `/api/weather/places`, `/api/weather/radar/...`. Front-end logic in `screens/wx/weather.ts`.

## Architecture principles
- Ingest and serve are separate. Scheduled ingest jobs write to our own store; the API reads only from our store. Requests never wait for a provider, but opening a series may queue a background update (`series.updating`; docs/adr/0007). Adding a new ticker and the refresh button are the exceptions: they fetch before answering.
- Our own schema and storage are the source of truth. Start with Parquet + DuckDB or Postgres (TimescaleDB if time-series load grows).
- A data contract of our own (`get_quote`, `get_history`, `get_fundamentals`, `get_news`, `get_series`, `get_option_chain`) with our own field names. UI and API never see vendor field names.
- One adapter per provider implements the contract. The provider used for each data type is chosen in config.
- Modular monolith first: one codebase, clean module boundaries. Split into services only when needed.
- The UI talks only to our API and never knows which vendor supplied data.
- Cache between adapters and store to absorb rate limits. An adapter raises `RateLimitedError` when refused; scheduled and background updates then leave that provider alone until its wait is over. Yahoo publishes no limit: calls are spaced 0.5 s apart, 15 min pause after a refusal.
- Shell: pywebview opens a native window around the web UI. The backend is a local FastAPI server started alongside it. The UI uses plain HTTP (and later WebSocket) so the API can move to a remote server without front-end changes. Avoid depending on the pywebview JS bridge for data; use it only for native things (window controls, file dialogs).
- Tabs are implemented in the front end (tab strip in HTML/JS), not as separate webviews. Tab/workspace state is serialized to JSON and persisted by the backend. For a Chrome look, use a frameless window with a custom title bar holding the tab strip; test this on Linux first (needs a GTK/WebKit or Qt backend; frameless/drag behaviour varies by platform).
- Leave room for a streaming path later; do not build it yet.
- Contract-first: the FastAPI OpenAPI schema is the source of truth; generate the TS client from it (openapi-typescript) once real endpoints exist. `frontend/src/shell/api.ts` is the stopgap.
- Series ids (decided): our own, provider-independent, `CLASS:CODE`, e.g. `EQ:AAPL`, `CRYPTO:BTC-USD`, `MACRO:CA.CPI`, `RATE:CA.POLICY`, `FX:USDCAD`. The `series_registry` table maps each id to provider, provider code, unit and frequency; it is seeded from `backend/src/market_terminal/catalog.py` at startup. Adding a series = a `SeriesDef` in the catalog; swapping its provider = changing provider/provider_code there. The API also resolves the code part (`USDCAD`) and the provider's code (`FXUSDCAD`). A currency column comes with the FX-conversion work.
- One id = one series from one source, and one source series = one id, enforced by unique indexes. `add_series` never overwrites; changing a catalog entry's provider replaces its data on the next fetch.
- Asset classes: `domain/instruments.py` has one class per id prefix; class-specific details (exchange, sector, tenor, country...) live in the registry's JSON `attributes`. A new type = a class there plus its prefix.
- Ingest first decides whether anything can be missing (`ingest/freshness.py`), then fetches from the last stored date minus an overlap (values 7 days, bars 14 days, monthly and slower 3 years) and upserts by (series, date). Whole history again after a split, restated prices, a source change, or 90 days. Changed values are kept in `observation_revisions`.
- Write rows to DuckDB as one list per column (`unnest`), never `executemany`: 11,000 bars took 43 s row by row and 0.14 s this way, all of it holding the store lock. Provider failures are recorded in `ingest_runs` and surfaced in the API (`last_ingest`), never raised to the user as a crash.
- Local API security: bound to 127.0.0.1 only; every `/api` request needs the per-session token in header `X-MT-Token` (generated by the launcher, handed to the page via the JS bridge). Never weaken this; tests and `make dev` run with no token set.

## Broker import (PORT, built; docs/adr/0006)
- One parser per export format (`backend/src/market_terminal/portfolio/csv_export.py` for the user's broker CSVs) mapping rows to our `Transaction`/`Holding` models. The rest of the app never sees broker column names.
- Positions = latest holdings snapshot rolled forward by later transactions; the history up to the snapshot is replayed to report gaps, never to guess. Average cost; realized P&L only over the imported history.
- Idempotent: file sha256, then row hash + occurrence count. Originals archived in `data/imports/`; accounts keyed by last four digits; long digit runs in descriptions masked.
- Account: RRSP (tax-deferred): no tax lots or ACB reporting needed.
- Trade data is private: local DuckDB only, never sent to external services, never committed (`data/`, `imports/`, `Sample_Docs/` are gitignored). Test fixtures are synthetic.

## Data sources
- Yahoo Finance via `yfinance` (adapters/yahoo.py): stocks, ETFs, indices, crypto, FX, as daily OHLC bars. Unofficial; personal use only. Candles use split-adjusted prices, comparisons use our own dividend-adjusted close, calculated from Yahoo's dividends (`domain/adjust.py`, docs/adr/0007).
- Weather: Environment Canada (MSC GeoMet, adapters/eccc.py) and Open-Meteo (adapters/open_meteo.py; free for non-commercial use only). `make check-weather` tests both live.
- OpenBB Open Data Platform (`pip install openbb`, `openbb-api`) is an optional adapter for fast prototyping across many sources. It is not the foundation and must be removable without touching anything else. OpenBB Workspace (its UI) is not part of the open-source platform as far as we checked.
- Official macro sources are called directly through their own adapters: Bank of Canada (Valet API), ECB (SDMX data API), Statistics Canada (Web Data Service).
- Licensing: many free equity/crypto sources (e.g. yfinance) are scraped or not licensed for redistribution. Fine for personal use. If other people ever use the app, we need commercial licenses (e.g. Polygon, Databento, IEX).

## Data correctness and reliability (apply from the first adapter)
- Every stored value carries its source and an as-of timestamp, and the UI shows them. Never show stale data silently.
- Store timestamps in UTC, display local. Use exchange calendars (`exchange_calendars`) so market holidays aren't treated as missing data.
- Macro data gets revised: charts show the latest value and earlier ones are kept with the time we saw the change (not the official release date).
- Corporate actions: decided for charts (split-adjusted candles, dividend-adjusted comparisons; docs/adr/0004). Splits on imported trades: docs/adr/0010. Still open for P&L: ticker changes, transfers in kind and mergers.
- One base currency (CAD) and one FX source for conversions.
- Check free-source coverage of the actual symbols (TSX, options) before building screens on them.
- The database is backed up daily (7 kept) and before each migration (3 kept) in `data/backups/`, on the same disk; restore steps in docs/adr/0007. Imported broker files are archived in `data/imports/`.
- Keyboard-first everywhere. Offer a colour-blind palette option (blue/orange) for up/down.

## Roadmap (each phase has a done-check)
0. Foundations: repo, venv + Vite, Makefile, CI, ADRs. **Done.**
1. Shell spike: frameless pywebview window, Chrome-style tabs, command bar with screen registry, status bar. **Done**, verified on Hyprland (window findings in docs/adr/0002).
2. Walking skeleton: Bank of Canada adapter → ingest → DuckDB → `/api/series` → G plots one series. **Done** with USD/CAD (`USDCAD G`), verified with live Bank of Canada data.
3. G complete.
   - 3a: yfinance adapter, OHLC bars, tickers on demand, candles, panes per unit, rebase/%/log, date ranges. **Built**; live check pending.
   - 3b: spreads/ratios, frequency alignment, series search, more macro adapters (BoC rates, StatCan, ECB). **Built**; live check pending (catalog codes for BoC/ECB/StatCan were entered from docs: run `make ingest` and look for failed runs).
4. Watchlist + GP on the yfinance data, polling, row click opens G. **Built**; the watchlist is now W (6b).
5. Workspaces: persist and restore tabs and panels through the backend (state already has a `version` field). **Built**: `GET/PUT /api/workspace` stores one JSON document the front end owns (`shell/persist.ts` validates and migrates by `version`; `shell/useWorkspaceSync.ts` loads at start, saves 600 ms after changes and on window close, and never saves before a successful load). Screens keep settings with `usePanelValue(props, key, initial)` (`screens/panelState.ts`): G's view, GP's style/indicators/magnet and drawings per instrument, MON's refresh and list name.
6. Broker import: parser for the user's broker, idempotent import, positions and P&L. **Built** (PORT screen; `/api/portfolio`); live check pending.
   - 6b: W worksheet in place of the watchlist. **Built**; live check pending.
7. Packaging: PyInstaller build.

## Open questions
- Options data: chains are large and free data is weak; decide the source early.
- Not yet verified: OpenBB's fetcher pipeline internals. Read one provider (e.g. yfinance) in a scratch clone before relying on it.
- Write down the ~5 questions the terminal should answer each morning; they set the order of work after phase 3.

## Conventions
- Never import OpenBB or any vendor SDK outside its adapter module.
- Do not commit API keys; use environment variables or an untracked config file.
- Do not commit broker exports or the trades database.
- Work on short-lived branches off `main`, small commits, conventional commit messages. Record significant decisions as a new ADR in `docs/adr/`.
- Tests on core logic (stores, parsers, adapters, alignment, P&L); adapters are tested offline with recorded fixtures, never against live APIs.
