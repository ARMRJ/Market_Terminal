"""Yahoo Finance through the unofficial `yfinance` library: stocks, ETFs, indices, crypto, FX.

Unofficial: Yahoo can change or rate-limit it, and its data isn't licensed for
redistribution. Fine for personal use; everything Yahoo-specific stays in this file so a
paid vendor can replace it.

Prices: requested with auto_adjust=False, so Open/High/Low/Close are split-adjusted (as
quoted) and "Adj Close" is also dividend-adjusted. We calculate our own adjusted close
from the dividends Yahoo lists (domain/adjust.py) and use Yahoo's only to check it. Don't use
yfinance's `repair` option: it changes prices too.

Known limit: some companies pay dividends in another currency than their price (e.g. TSX
stocks paying in USD). yfinance drops the dividend's currency, so we can't convert it.
"""

from __future__ import annotations

import math
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date
from typing import Any, Protocol

from market_terminal.domain.models import (
    ActionKind,
    Bar,
    CorporateAction,
    FetchedSeries,
    SymbolDetails,
    SymbolInfo,
)
from market_terminal.domain.ports import RateLimitedError, UnsupportedSymbolError

#: Shortest time between two calls. Yahoo publishes no limit; bursts are what it refuses.
MIN_INTERVAL_S = 0.5
#: Leave Yahoo alone this long after a refusal (it doesn't say how long).
RATE_LIMIT_WAIT_S = 15 * 60

# Yahoo instrumentType -> our series-id class prefix.
ASSET_CLASSES = {
    "EQUITY": "EQ",
    "ETF": "ETF",
    "CRYPTOCURRENCY": "CRYPTO",
    "INDEX": "INDEX",
    "CURRENCY": "FX",
    "FUTURE": "FUT",
    "MUTUALFUND": "FUND",
}


class YahooClient(Protocol):
    """The yfinance calls we use; tests substitute a fake."""

    def history(self, symbol: str, start: date | None) -> Any:  # pandas.DataFrame
        ...

    def metadata(self, symbol: str) -> dict[str, Any]: ...

    def info(self, symbol: str) -> dict[str, Any]: ...


class _YFinanceClient:
    """The real yfinance calls. Network failures raise; "no such ticker" and "nothing new
    since `start`" are normal answers, not errors."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._next_call = 0.0

    @contextmanager
    def _call(self) -> Iterator[None]:
        """Space calls out, across threads, and report a refusal as our own error."""
        from yfinance.exceptions import YFRateLimitError

        with self._lock:
            now = time.monotonic()
            at = max(now, self._next_call)
            self._next_call = at + MIN_INTERVAL_S
        time.sleep(at - now)
        try:
            yield
        except YFRateLimitError as exc:
            raise RateLimitedError(
                RATE_LIMIT_WAIT_S, "Yahoo Finance is refusing requests for now"
            ) from exc

    def history(self, symbol: str, start: date | None) -> Any:
        import pandas as pd
        import yfinance as yf  # imported lazily: heavy, and only needed when fetching
        from yfinance.exceptions import YFPricesMissingError

        span: dict[str, str] = {"start": start.isoformat()} if start else {"period": "max"}
        try:
            with self._call():
                return yf.Ticker(symbol).history(
                    interval="1d", auto_adjust=False, actions=True, raise_errors=True, **span
                )
        except YFPricesMissingError:
            if start is None:
                raise
            return pd.DataFrame()  # e.g. a weekend refresh: no new trading days yet

    def metadata(self, symbol: str) -> dict[str, Any]:
        import yfinance as yf
        from yfinance.exceptions import YFTickerMissingError

        ticker = yf.Ticker(symbol)
        try:
            with self._call():
                md = dict(ticker.get_history_metadata() or {})
            if md.get("instrumentType"):
                return md
            # get_history_metadata() swallows network errors and returns nothing, so empty
            # metadata can mean "no such ticker" OR "Yahoo unreachable / rate-limiting".
            # A strict request tells them apart: the second raises with the real reason.
            with self._call():
                ticker.history(period="5d", interval="1d", raise_errors=True)
                return dict(ticker.get_history_metadata() or {})
        except YFTickerMissingError:
            return {}  # unknown ticker

    def info(self, symbol: str) -> dict[str, Any]:
        import yfinance as yf

        with self._call():
            return dict(yf.Ticker(symbol).info or {})


def _number(value: Any) -> float | None:
    if value is None:
        return None
    number = float(value)
    return None if math.isnan(number) else number


def parse_history(frame: Any) -> list[Bar]:
    """yfinance DataFrame (DatetimeIndex in the exchange's time zone) -> bars by trading date."""
    bars: list[Bar] = []
    if frame is None or len(frame) == 0:
        return bars
    has_adj = "Adj Close" in frame.columns
    for timestamp, row in frame.iterrows():
        close = _number(row["Close"])
        if close is None:
            continue  # Yahoo sometimes returns empty rows (holidays, halted days)
        adj = _number(row["Adj Close"]) if has_adj else None
        bars.append(
            Bar(
                date=timestamp.date(),
                open=_number(row["Open"]) or close,
                high=_number(row["High"]) or close,
                low=_number(row["Low"]) or close,
                close=close,
                adj_close=adj if adj is not None else close,
                volume=_number(row.get("Volume")),
            )
        )
    bars.sort(key=lambda b: b.date)
    return bars


_ACTION_COLUMNS: dict[str, ActionKind] = {
    "Dividends": "dividend",
    "Capital Gains": "capital_gain",
    "Stock Splits": "split",
}


def parse_actions(frame: Any) -> list[CorporateAction]:
    """Dividends, capital gains and splits: the non-zero cells of their columns."""
    actions: list[CorporateAction] = []
    if frame is None or len(frame) == 0:
        return actions
    for column, kind in _ACTION_COLUMNS.items():
        if column not in frame.columns:
            continue
        for timestamp, raw in frame[column].items():
            value = _number(raw)
            if value:
                actions.append(CorporateAction(timestamp.date(), kind, value))
    actions.sort(key=lambda a: (a.ex_date, a.kind))
    return actions


def parse_metadata(symbol: str, md: dict[str, Any]) -> SymbolInfo | None:
    instrument = md.get("instrumentType")
    if not instrument or not md.get("currency"):
        return None  # Yahoo doesn't know this symbol
    asset_class = ASSET_CLASSES.get(str(instrument).upper())
    if asset_class is None:
        raise UnsupportedSymbolError(f"{symbol} is a {instrument}, which isn't supported yet")
    return SymbolInfo(
        symbol=md.get("symbol") or symbol.upper(),
        asset_class=asset_class,
        title=md.get("longName") or md.get("shortName") or symbol.upper(),
        currency=str(md["currency"]).upper(),
        exchange=md.get("fullExchangeName") or md.get("exchangeName") or "",
    )


class YahooFinance:
    name = "yfinance"
    source_label = "Yahoo Finance"

    def __init__(self, client: YahooClient | None = None) -> None:
        self._client = client or _YFinanceClient()

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        frame = self._client.history(code, start)
        bars = parse_history(frame)
        if not bars and start is None:
            raise LookupError(f"Yahoo Finance returned no history for {code}")
        return FetchedSeries(bars=bars, actions=parse_actions(frame), frequency="Daily")

    def lookup(self, symbol: str) -> SymbolInfo | None:
        return parse_metadata(symbol, self._client.metadata(symbol.upper()))

    def details(self, code: str) -> SymbolDetails:
        info = self._client.info(code)
        return SymbolDetails(
            description=str(info.get("longBusinessSummary") or "").strip(),
            sector=str(info.get("sector") or "").strip(),
            industry=str(info.get("industry") or "").strip(),
        )
