"""Everything PORT's Performance page shows for one account: gathers stored data, checks that
the history can be trusted, and runs the calculations. Reads the local store only."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta

from market_terminal.domain.adjust import payouts
from market_terminal.domain.models import Bar, Observation, SeriesDef
from market_terminal.portfolio import performance as perf
from market_terminal.portfolio.benchmark import Benchmark, Prices, benchmark_levels
from market_terminal.portfolio.csv_export import record_units
from market_terminal.portfolio.history import SETTLING, History, Quotes, build_history
from market_terminal.portfolio.ledger import EPS, Ledger
from market_terminal.portfolio.models import UNIT_KINDS, Transaction
from market_terminal.portfolio.price_checks import price_problems, trade_problems
from market_terminal.portfolio.service import load_ledger
from market_terminal.portfolio.splits import factor
from market_terminal.store import AmbiguousSymbolError, SeriesStore

#: Share of all deposits that is too small to matter in a check.
SMALL = 0.01
#: Holders on the record date bought a day or more earlier (longer over a weekend, or when
#: trades took two days to settle).
RECORD_LAG = timedelta(days=5)


@dataclass
class Report:
    currency: str
    #: Why returns can't be calculated. When set, nothing below is filled in.
    blocked: list[str] = field(default_factory=list)
    #: Things that may affect the figures.
    notes: list[str] = field(default_factory=list)
    #: Distribution rows whose units agree with ours, and all that could be compared.
    checks_passed: int = 0
    checks: int = 0
    #: The last day the figures cover, and why it isn't today.
    end: date | None = None
    end_reason: str | None = None
    periods: list[perf.PeriodResult] = field(default_factory=list)
    levels: list[perf.Level] = field(default_factory=list)
    benchmark_levels: list[perf.Level] = field(default_factory=list)
    months: list[perf.MonthResult] = field(default_factory=list)
    #: Tickers these figures need, for the screen to register and keep up to date.
    symbols: list[str] = field(default_factory=list)
    #: Those that price holdings, past and present. The history is checked with their splits.
    holding_symbols: list[str] = field(default_factory=list)


def _find(store: SeriesStore, query: str) -> SeriesDef | None:
    try:
        return store.resolve(query)
    except AmbiguousSymbolError:
        return None


class _Rates:
    """Exchange rates into the account currency, each read once."""

    def __init__(self, store: SeriesStore, currency: str) -> None:
        self._store = store
        self._currency = currency
        self._rates: dict[str, list[Observation]] = {}
        self.needed: set[str] = set()

    def into(self, currency: str) -> list[Observation] | None:
        """None if it is the account currency; empty if we have no rate."""
        if not currency or currency == self._currency:
            return None
        self.needed.add(f"{currency}{self._currency}")
        if currency not in self._rates:
            self._rates[currency] = self._read(currency)
        return self._rates[currency]

    def _read(self, currency: str) -> list[Observation]:
        for query, inverse in (
            (f"FX:{currency}{self._currency}", False),
            (f"FX:{self._currency}{currency}", True),
        ):
            series = _find(self._store, query)
            if series is None:
                continue
            if series.kind == "bars":
                rows = [Observation(b.date, b.close) for b in self._store.bars(series.series_id)]
            else:
                rows = self._store.observations(series.series_id)
            if rows:
                return [
                    Observation(o.date, 1 / o.value if inverse else o.value)
                    for o in rows
                    if o.value > 0
                ]
        return []


@dataclass
class _Market:
    """Stored data of one ticker."""

    series: SeriesDef | None
    bars: list[Bar]
    quotes: Quotes


def _market(store: SeriesStore, ticker: str, rates: _Rates) -> _Market:
    series = _find(store, ticker)
    if series is None:
        return _Market(None, [], Quotes())
    bars = store.bars(series.series_id)
    return _Market(
        series,
        bars,
        Quotes(
            closes=[Observation(b.date, b.close) for b in bars],
            fx=rates.into(series.currency),
            payouts=payouts(bars, store.actions(series.series_id)),
        ),
    )


# -- can the history be trusted? -----------------------------------------------------------


def _unknown_rows(txns: Sequence[Transaction], small: float) -> list[str]:
    """Rows we can't interpret and that are too big to ignore: counting a transfer as a gain
    would be worse than showing nothing."""
    rows = [t for t in txns if t.kind == "other" and (t.quantity or abs(t.amount) > small)]
    if not rows:
        return []
    labels = ", ".join(sorted({t.activity or "no label" for t in rows}))
    return [f"The importer doesn't know this kind of row: {labels} ({len(rows)} imported)"]


def _overdrawn(history: History, small: float) -> date | None:
    """The day cash went negative for longer than settling explains: a deposit or a sale is
    missing from the history."""
    since: date | None = None
    for day in history.days:
        if day.cash >= -small:
            since = None
            continue
        since = since or day.date
        if day.date - since > SETTLING:
            return since
    return None


def _blocked(ledger: Ledger, txns: Sequence[Transaction], history: History) -> list[str]:
    small = SMALL * sum(t.amount for t in txns if t.kind == "deposit")
    out = _unknown_rows(txns, small)
    for symbol, day in sorted(history.oversold.items()):
        out.append(f"More {symbol} was sold on {day} than the history shows was held")
    overdrawn = _overdrawn(history, small)
    if overdrawn:
        out.append(
            f"The history spends more than was deposited from {overdrawn}: "
            "a deposit, a sale or an earlier export is missing"
        )
    snapshot = ledger.snapshot_date
    if ledger.gaps and snapshot and history.days and not out:
        names = ", ".join(g.symbol for g in ledger.gaps)
        # Trades between the two exports explain a gap only if nothing came after them and
        # there was cash to pay for them.
        cost = sum(g.snapshot_book - g.history_book for g in ledger.gaps)
        if any(t.trade_date > snapshot for t in txns) or cost > history.days[-1].cash + small:
            out.append(f"Transactions are missing for {names}")
    return out


def _unit_checks(
    txns: Sequence[Transaction], history: History, splits_of: dict[str, list]
) -> tuple[int, int, list[str]]:
    """Compare our units with those the broker wrote on each distribution."""
    passed = total = 0
    failed: dict[str, date] = {}
    for t in txns:
        stated = record_units(t.description) if t.kind == "distribution" and t.symbol else None
        if stated is None or not t.symbol:
            continue
        units, record = stated
        total += 1
        ours = {
            history.units_on(t.symbol, d) / factor(splits_of.get(t.symbol, []), d)
            for d in (record - timedelta(days=n) for n in range(RECORD_LAG.days + 1))
        }
        if any(abs(o - units) < 0.001 for o in ours):
            passed += 1
        else:
            failed.setdefault(t.symbol, record)
    notes = [
        f"{s}: the broker paid a distribution on a different number of units ({d})"
        for s, d in sorted(failed.items())
    ]
    return passed, total, notes


# -- putting it together -------------------------------------------------------------------


def _held_from_to(history: History, symbol: str, end: date) -> tuple[date, date] | None:
    changes = history.units.get(symbol)
    if not changes:
        return None
    last_day, units = changes[-1]
    return changes[0][0], end if units > EPS else last_day


def _price_notes(
    symbol: str, market: _Market, trades: list[Transaction], held: tuple[date, date], ticker: str
) -> list[str]:
    name = symbol if ticker == symbol else f"{symbol} ({ticker})"
    found = price_problems(market.bars, *held)
    if market.series is not None:
        found += trade_problems(trades, market.bars, market.series.currency)
    if market.quotes.fx is not None and not market.quotes.fx:
        found.append("no exchange rate")
    return [f"{name}: {problem}" for problem in found]


def performance_report(
    store: SeriesStore, account: str, currency: str, benchmark: Benchmark | None
) -> Report:
    ledger, txns = load_ledger(store, account)
    out = Report(currency)
    rates = _Rates(store, currency)
    settings = store.symbol_settings()
    trades: dict[str, list[Transaction]] = defaultdict(list)
    for t in txns:
        if t.symbol and t.kind in UNIT_KINDS:
            trades[t.symbol].append(t)
    tickers = {s: settings[s].quote_symbol if s in settings else s for s in trades}
    markets = {s: _market(store, ticker, rates) for s, ticker in tickers.items()}
    parts = [
        (c, _market(store, c.symbol, rates)) for c in (benchmark.components if benchmark else ())
    ]
    for symbol in trades:  # the rate is needed before the ticker itself is known
        if symbol in settings:
            rates.into(settings[symbol].price_currency)
    out.symbols = sorted({*tickers.values(), *(c.symbol for c, _ in parts), *rates.needed})
    out.holding_symbols = sorted(set(tickers.values()))
    if not txns:
        out.blocked.append("No transactions have been imported")
        return out

    # Where the figures stop. If units don't match the holdings export, they are only known
    # up to the last transaction; otherwise up to the newest price.
    last_txn = max(t.trade_date for t in txns)
    held = [b.symbol for b in ledger.positions]
    newest = max(
        (markets[s].bars[-1].date for s in held if s in markets and markets[s].bars),
        default=last_txn,
    )
    out.end = max(newest, last_txn)
    if ledger.gaps:
        out.end = last_txn
        names = ", ".join(g.symbol for g in ledger.gaps)
        out.end_reason = (
            f"The holdings export has trades in {names} that the transactions don't reach. "
            "Import a newer transaction export to continue"
        )

    quotes = {s: m.quotes for s, m in markets.items()}
    history = build_history(txns, quotes, out.end)
    out.blocked = _blocked(ledger, txns, history)
    if out.blocked:
        out.end = out.end_reason = None
        return out

    splits_of = {
        s: [a for a in store.actions(m.series.series_id) if a.kind == "split"]
        for s, m in markets.items()
        if m.series is not None
    }
    out.checks_passed, out.checks, out.notes = _unit_checks(txns, history, splits_of)
    for symbol in sorted(trades):
        span = _held_from_to(history, symbol, out.end)
        if span:
            out.notes += _price_notes(
                symbol, markets[symbol], trades[symbol], span, tickers[symbol]
            )
    if history.estimated:
        out.notes.append(
            f"Valued at your own trade prices where no market price was stored: "
            f"{', '.join(history.estimated)}"
        )
    for symbol, ex_date in history.unpaid:
        out.notes.append(f"{symbol}: a dividend announced for {ex_date} was never paid in cash")

    out.levels = perf.growth(history.days)
    first = out.levels[0].date
    if benchmark:
        out.benchmark_levels = benchmark_levels(
            [
                (
                    c,
                    Prices([Observation(b.date, b.adj_close) for b in m.bars], m.quotes.fx),
                )
                for c, m in parts
            ],
            benchmark.rebalance,
            [x.date for x in out.levels],
        )
        missing = [c.symbol for c, m in parts if not m.bars]
        if missing:
            out.notes.append(f"Benchmark: no prices stored yet for {', '.join(missing)}")
        elif not out.benchmark_levels:
            out.notes.append("Benchmark: no exchange rate or prices for these dates")
        elif out.benchmark_levels[0].date > first:
            out.notes.append(
                f"The benchmark's prices start on {out.benchmark_levels[0].date}, so longer "
                "periods have no comparison"
            )
        for c, m in parts:
            if m.bars:
                begins = max(first, m.bars[0].date)
                out.notes += [
                    f"Benchmark {c.symbol}: {p}" for p in price_problems(m.bars, begins, out.end)
                ]
    results = (
        perf.period_result(p, history.days, out.levels, out.benchmark_levels) for p in perf.PERIODS
    )
    out.periods = [r for r in results if r]
    out.months = perf.monthly(out.levels, out.benchmark_levels)
    return out
