"""The account day by day: units, cash, value, and what each holding gained or lost.

Transactions are replayed forward from the first one. Every day is valued at that day's close
and exchange rate (the last known ones on holidays). Everything is on the trade date.

A dividend counts from its ex-date, when the price drops, not from the day it is paid: until
the broker's row arrives we carry the announced amount as money owed, then replace it with
what was really paid.

Money counts as deposited from the moment it is spent: when a purchase comes a few days before
the deposit that pays for it, that part of the deposit is moved back to the purchase.

For each day, exactly:
    value = previous value + deposits - withdrawals + the sum of all gains
"""

from __future__ import annotations

from bisect import bisect_right
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta

from market_terminal.domain.models import Observation
from market_terminal.portfolio.csv_export import record_units
from market_terminal.portfolio.ledger import EPS, in_order
from market_terminal.portfolio.models import Transaction

CENT = 0.01
#: Cash may dip below zero for a few days while trades and deposits settle.
SETTLING = timedelta(days=5)
#: An ex-date and the record date of the same dividend are at most this far apart.
RECORD_WINDOW = timedelta(days=5)
#: How close an amount must be to an announced dividend to be taken for it.
SAME_DIVIDEND = 0.25
#: The "holding" that collects fees, interest and other rows without a symbol.
ACCOUNT = ""
#: An announced dividend not paid by then was not for us (or was never paid in cash).
UNPAID_AFTER = timedelta(days=60)

_TRADES = frozenset({"buy", "sell", "reinvest"})
_EXTERNAL = frozenset({"deposit", "withdrawal"})


@dataclass(frozen=True)
class Quotes:
    """Market data for one symbol, oldest first."""

    #: Split-adjusted closes, in the price's currency, all above zero (see market.py).
    closes: Sequence[Observation] = ()
    #: Account currency per unit of the price's currency. None: same currency.
    fx: Sequence[Observation] | None = None
    #: Cash per unit by ex-date, split-adjusted, in the price's currency.
    payouts: Mapping[date, float] = field(default_factory=dict)


@dataclass
class Gain:
    """What a holding made, in the account currency."""

    #: Price moves, including the difference between trade prices (with commission) and closes.
    price: float = 0.0
    #: Exchange-rate moves.
    currency: float = 0.0
    #: Dividends and free units (at their first known price), less taxes and fees charged to
    #: the holding.
    income: float = 0.0

    @property
    def total(self) -> float:
        return self.price + self.currency + self.income

    def add(self, other: Gain) -> None:
        self.price += other.price
        self.currency += other.currency
        self.income += other.income


@dataclass(frozen=True)
class Day:
    date: date
    value: float
    cash: float
    deposits: float
    #: Positive.
    withdrawals: float
    #: By symbol; ACCOUNT for fees and interest.
    gains: dict[str, Gain]


@dataclass
class History:
    days: list[Day]
    #: Units by symbol at the end of each day they changed, on today's split basis.
    units: dict[str, list[tuple[date, float]]]
    #: Symbols sold beyond what the history shows, with the date.
    oversold: dict[str, date]
    #: Symbols valued at the broker's trade prices on some days, for lack of market prices.
    estimated: list[str]
    #: Dividends the market announced while the units were held, but the broker never paid.
    unpaid: list[tuple[str, date]]

    def units_on(self, symbol: str, day: date) -> float:
        changes = self.units.get(symbol, [])
        i = bisect_right(changes, day, key=lambda c: c[0])
        return changes[i - 1][1] if i else 0.0


class Carried:
    """The last value on or before a date. Dates must be asked for in order."""

    def __init__(self, points: Sequence[Observation]) -> None:
        self._points = points
        self._next = 0

    def at(self, day: date) -> float | None:
        while self._next < len(self._points) and self._points[self._next].date <= day:
            self._next += 1
        return self._points[self._next - 1].value if self._next else None


@dataclass(frozen=True)
class _Mark:
    #: Account currency per unit.
    value: float
    #: Price in its own currency and the rate; None when valued at a trade price.
    local: float | None = None
    fx: float | None = None


class _Marker:
    """Prices one symbol: the market's close, else the broker's last trade price."""

    def __init__(self, quotes: Quotes, trades: Sequence[Transaction]) -> None:
        self._close = Carried(quotes.closes)
        self._fx = Carried(quotes.fx) if quotes.fx is not None else None
        self._trade = Carried(
            [
                Observation(t.trade_date, abs(t.amount / t.quantity))
                for t in trades
                if t.kind in _TRADES and abs(t.quantity) > EPS and t.amount
            ]
        )

    def at(self, day: date) -> _Mark | None:
        close = self._close.at(day)
        fx = self._fx.at(day) if self._fx is not None else 1.0
        trade = self._trade.at(day)
        if close is not None and fx is not None:
            return _Mark(close * fx, close, fx)
        return _Mark(trade) if trade is not None else None


def _move(units: float, before: _Mark, after: _Mark) -> Gain:
    if before.local is None or before.fx is None or after.local is None or after.fx is None:
        return Gain(price=units * (after.value - before.value))
    return Gain(
        price=units * (after.local - before.local) * before.fx,
        currency=units * after.local * (after.fx - before.fx),
    )


class _Holding:
    """One symbol's state while the days are replayed."""

    def __init__(self, quotes: Quotes, trades: Sequence[Transaction]) -> None:
        self.marker = _Marker(quotes, trades)
        self.payouts = sorted(quotes.payouts.items())
        self.next_payout = 0
        self.units = 0.0
        self.mark: _Mark | None = None
        #: Dividends past their ex-date and not paid yet: ex-date and amount.
        self.owed: list[tuple[date, float]] = []

    @property
    def value(self) -> float:
        held = self.units * self.mark.value if self.mark and self.units else 0.0
        return held + sum(amount for _, amount in self.owed)


def _flows(txns: Sequence[Transaction]) -> tuple[dict[date, float], dict[date, float]]:
    """Money put in and taken out, by day, both positive. An entry reversed the same day
    cancels out. The part of a deposit that pays for an earlier shortfall, still open and not
    older than SETTLING, counts from the day of that shortfall: until then the gains would be
    measured on too little money."""
    external: dict[tuple[date, str], float] = defaultdict(float)
    rest: dict[date, float] = defaultdict(float)
    for t in txns:
        if t.kind in _EXTERNAL:
            external[t.trade_date, t.kind] += t.amount
        else:
            rest[t.trade_date] += t.amount
    put_in: dict[date, float] = defaultdict(float)
    taken_out: dict[date, float] = defaultdict(float)
    for (day, _), amount in external.items():  # by sign: a deposit can be reversed later
        if amount > 0:
            put_in[day] += amount
        else:
            taken_out[day] -= amount

    cash = 0.0
    shortfalls: list[tuple[date, float]] = []  # still open, oldest first

    def receive(amount: float) -> list[tuple[date, float]]:
        """Close shortfalls with `amount`, keep the rest as cash; what went to which day."""
        nonlocal cash
        used: list[tuple[date, float]] = []
        while shortfalls and amount > 0:
            since, short = shortfalls.pop(0)
            part = min(short, amount)
            amount -= part
            used.append((since, part))
            if short > part:
                shortfalls.insert(0, (since, short - part))
        cash += amount
        return used

    for day in sorted({day for day, _ in external} | set(rest)):
        change = rest[day] - taken_out[day]
        if change >= 0:
            receive(change)  # a sale pays for an earlier purchase
        else:
            cash += change
            if cash < 0:
                shortfalls.append((day, -cash))
                cash = 0.0
        for since, part in receive(put_in[day]):
            if since < day and day - since <= SETTLING:
                put_in[since] += part
                put_in[day] -= part
    return put_in, taken_out


def build_history(txns: Sequence[Transaction], quotes: Mapping[str, Quotes], end: date) -> History:
    """Replay `txns` (on today's split basis; see splits.py) up to `end`."""
    txns = [t for t in txns if t.trade_date <= end]
    result = History([], defaultdict(list), {}, [], [])
    if not txns:
        return result
    start = min(t.trade_date for t in txns)
    last_txn = max(t.trade_date for t in txns)
    by_symbol: dict[str, list[Transaction]] = defaultdict(list)
    by_day: dict[date, list[Transaction]] = defaultdict(list)
    for t in in_order(txns):
        by_day[t.trade_date].append(t)
        if t.symbol:
            by_symbol[t.symbol].append(t)
    holdings = {s: _Holding(quotes.get(s, Quotes()), rows) for s, rows in by_symbol.items()}

    dates = set(by_day)
    for s in holdings:
        dates |= {o.date for o in quotes.get(s, Quotes()).closes if start <= o.date <= end}

    put_in, taken_out = _flows(txns)
    cash = 0.0
    estimated: set[str] = set()
    for day in sorted(dates):
        gains: dict[str, Gain] = defaultdict(Gain)
        deposits, withdrawals = put_in.get(day, 0.0), taken_out.get(day, 0.0)
        cash += deposits - withdrawals
        today: dict[str, list[Transaction]] = defaultdict(list)
        for t in by_day.get(day, ()):
            if t.kind in _EXTERNAL:
                continue
            cash += t.amount
            if t.symbol:
                today[t.symbol].append(t)
            else:
                gains[ACCOUNT].income += t.amount

        for symbol, h in holdings.items():
            rows = today.get(symbol, [])
            mark = h.marker.at(day) or h.mark
            gain = Gain()
            if h.units and mark and h.mark:
                gain.add(_move(h.units, h.mark, mark))
            elif h.units and mark:  # free units, and only now a price for them
                gain.income += h.units * mark.value
            _dividends(h, day, mark, gain)
            for t in rows:
                _apply(t, symbol, h, mark, gain, day, result)
            _drop_unpaid(h, symbol, day, last_txn, gain, result)
            h.mark = mark
            if rows and any(t.quantity for t in rows):
                result.units[symbol].append((day, h.units))
            if h.units and (mark is None or mark.local is None):
                estimated.add(symbol)
            if rows or gain.total or gain.price or gain.currency:
                gains[symbol] = gain

        value = cash + sum(h.value for h in holdings.values())
        result.days.append(Day(day, value, cash, deposits, withdrawals, dict(gains)))
    result.estimated = sorted(estimated)
    return result


def _dividends(h: _Holding, day: date, mark: _Mark | None, gain: Gain) -> None:
    """Book dividends that went ex since the last day, on the units held before today."""
    while h.next_payout < len(h.payouts) and h.payouts[h.next_payout][0] <= day:
        ex_date, per_unit = h.payouts[h.next_payout]
        h.next_payout += 1
        if h.units and mark and mark.fx is not None:
            amount = h.units * per_unit * mark.fx
            h.owed.append((ex_date, amount))
            gain.income += amount


def _settle(h: _Holding, amount: float, record: date | None, only_similar: bool = False) -> float:
    """Take the dividend that `amount` pays off the ones owed and return what was announced:
    0 if it pays none of them. The record date settles which one; without it, the newest of
    about that amount, so that one the broker skips is left to expire."""
    if amount <= 0:  # a correction of an earlier payment
        return 0.0
    if record is not None:
        near = [o for o in h.owed if abs(o[0] - record) <= RECORD_WINDOW]
        found = min(near, key=lambda o: abs(o[0] - record), default=None)
    else:
        similar = [o for o in h.owed if abs(amount - o[1]) <= SAME_DIVIDEND * o[1]]
        candidates = similar or ([] if only_similar else h.owed)
        found = candidates[-1] if candidates else None
    if found is None:
        return 0.0
    h.owed.remove(found)
    return found[1]


def _apply(
    t: Transaction,
    symbol: str,
    h: _Holding,
    mark: _Mark | None,
    gain: Gain,
    day: date,
    result: History,
) -> None:
    worth = t.quantity * mark.value if mark else 0.0
    if t.kind in _TRADES:
        if t.kind == "sell" and -t.quantity > h.units + EPS:
            result.oversold[symbol] = day
        h.units += t.quantity
        if t.kind == "reinvest" and not t.amount:
            # Units for a dividend the broker didn't list separately.
            gain.income += worth - _settle(h, worth, None)
        else:
            gain.price += worth + t.amount
    elif t.kind == "stock_dividend":
        h.units += t.quantity
        paid = worth + t.amount
        gain.income += paid - _settle(h, paid, None, only_similar=True)
    elif t.kind == "distribution":
        # The difference corrects our estimate.
        stated = record_units(t.description)
        gain.income += t.amount - _settle(h, t.amount, stated[1] if stated else None)
    else:  # tax, fee, interest or an unknown row naming this holding
        gain.income += t.amount
    if abs(h.units) < EPS:
        h.units = 0.0


def _drop_unpaid(
    h: _Holding, symbol: str, day: date, last_txn: date, gain: Gain, result: History
) -> None:
    """Take back dividends that were never paid. Not after the last transaction we have: the
    payment may simply not have been imported yet."""
    while h.owed and h.owed[0][0] + UNPAID_AFTER <= min(day, last_txn):
        ex_date, amount = h.owed.pop(0)
        gain.income -= amount
        result.unpaid.append((symbol, ex_date))
