"""Putting imported units on today's split basis.

Stored closes are split-adjusted, so units traded before a split must be multiplied by its
ratio before they are priced. Done once, on the way out of the store: everything downstream
(positions, history, performance) works in today's units.

The broker may also record a split itself, as free units a few days before or after the
ex-date. We apply the ratio from the ex-date and keep of the broker's row only the difference
(a fraction settled in cash), so the units end up exactly as the broker counts them.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from math import prod

from market_terminal.domain.models import CorporateAction
from market_terminal.portfolio.ledger import EPS, in_order
from market_terminal.portfolio.models import UNIT_KINDS, Holding, Transaction

#: A broker may record a split as free units within this many days of the ex-date.
SPLIT_ROW_WINDOW = timedelta(days=10)

Splits = Mapping[str, Sequence[CorporateAction]]


def factor(splits: Sequence[CorporateAction], day: date) -> float:
    """Today's units per unit held at the end of `day`."""
    return prod(s.value for s in splits if s.ex_date > day and s.value > 0)


@dataclass(frozen=True)
class _SplitRow:
    """The broker's own row for a split."""

    split: CorporateAction
    #: The units it adds (or takes away, for a reverse split), and what the exact ratio gives.
    units: float
    exact: float
    #: From when the difference between the two counts.
    day: date


@dataclass
class _Booking:
    """How the broker's unit count of one symbol follows its splits, oldest split first."""

    #: By position in the symbol's rows.
    rows: dict[int, _SplitRow] = field(default_factory=dict)
    #: Each split with the day the broker's count changed (its row's, else the ex-date) and
    #: the units its row adds, if there is one.
    splits: list[tuple[CorporateAction, date, float | None]] = field(default_factory=list)

    def restate(self, units: float, as_of: date) -> float:
        """The broker's units on `as_of`, brought past the splits it hadn't booked by then."""
        for split, booked, added in self.splits:
            if booked <= as_of:
                continue
            if split.ex_date <= as_of and added is not None:
                units += added  # units traded since the ex-date are in new units already
            else:
                units *= split.value
        return units


def _book_splits(
    rows: Sequence[Transaction],
    splits: Sequence[CorporateAction],
    snapshot: tuple[date, float] | None,
) -> _Booking:
    """`rows`: one symbol's, in order. `snapshot`: its date and the units held then."""
    out = _Booking()

    def traded(first: date, until: date, skip: int) -> float:
        """Units in and out from `first` up to but not on `until`, after the splits so far,
        without the row at `skip`."""
        total = 0.0
        for i, t in enumerate(rows):
            if t.kind not in UNIT_KINDS or i == skip:
                continue
            units, day, since = t.quantity, t.trade_date, t.trade_date
            if row := out.rows.get(i):
                units, day, since = row.units - row.exact, row.day, row.split.ex_date
            if first <= day < until:
                total += units * prod(s.value for s, _, _ in out.splits if s.ex_date > since)
        return total

    def candidates(i: int, split: CorporateAction) -> Iterable[float]:
        """Units the split may have applied to: by the snapshot, then by the history, which
        may be incomplete."""
        row_day = rows[i].trade_date
        # Going into the ex-date; for a row dated earlier, before or after that day's trades.
        days = [split.ex_date]
        if row_day < split.ex_date:
            days = [row_day, row_day + timedelta(days=1)]
        for day in days:
            if snapshot is not None:
                as_of, units = snapshot
                after = as_of + timedelta(days=1)
                if as_of < row_day:
                    units = out.restate(units, as_of)
                    yield units + (
                        traded(after, day, i) if after <= day else -traded(day, after, i)
                    )
                elif as_of < split.ex_date:  # the row is in it already
                    yield units - rows[i].quantity - traded(day, after, i)
            yield traded(date.min, day, i)

    for split in sorted(splits, key=lambda s: s.ex_date):
        if split.value <= 0:
            continue
        booked, added = split.ex_date, None
        for i, t in enumerate(rows):
            if i in out.rows or t.kind != "stock_dividend" or not t.quantity:
                continue
            if abs(split.ex_date - t.trade_date) > SPLIT_ROW_WINDOW:
                continue
            possible = [units * (split.value - 1) for units in candidates(i, split)]
            exact = min(possible, key=lambda x: abs(t.quantity - x))
            if exact * t.quantity > 0 and abs(t.quantity - exact) <= max(1.0, 0.02 * abs(exact)):
                booked, added = t.trade_date, t.quantity
                day = min(split.ex_date, t.trade_date)
                out.rows[i] = _SplitRow(split, t.quantity, exact, day)
                break
        out.splits.append((split, booked, added))
    return out


def on_todays_basis(
    txns: Iterable[Transaction],
    splits: Splits,
    as_of: date | None = None,
    holdings: Sequence[Holding] = (),
) -> tuple[list[Transaction], list[Holding]]:
    """The transactions, in order, and the holdings of the snapshot taken on `as_of`, with
    quantities and prices restated for later splits. Values don't change."""
    out: list[Transaction] = []
    by_symbol: dict[str, list[Transaction]] = defaultdict(list)
    for t in in_order(txns):
        if t.symbol and splits.get(t.symbol):
            by_symbol[t.symbol].append(t)
        else:
            out.append(t)
    held = {h.symbol: h for h in holdings}
    for symbol in {*by_symbol, *(s for s in held if splits.get(s))}:
        rows, actions, h = by_symbol.get(symbol, []), splits[symbol], held.get(symbol)
        snapshot = (as_of, h.quantity if h else 0.0) if as_of else None
        booking = _book_splits(rows, actions, snapshot)
        if as_of and h:
            units = booking.restate(h.quantity, as_of)
            held[symbol] = _restated(h, units, factor(actions, as_of))
        for i, t in enumerate(rows):
            if row := booking.rows.get(i):
                rest = row.units - row.exact
                if abs(rest) > EPS or t.amount:
                    rest *= factor(actions, row.split.ex_date)
                    out.append(replace(t, trade_date=row.day, quantity=rest, price=None))
                continue
            f = factor(actions, t.trade_date)
            price = t.price / f if t.price is not None else None
            out.append(replace(t, quantity=t.quantity * f, price=price))
    return in_order(out), [held[h.symbol] for h in holdings]


def _restated(h: Holding, units: float, price_factor: float) -> Holding:
    """`price_factor`: prices follow the ex-date, whenever the broker books the units."""
    if units == h.quantity and price_factor == 1:
        return h
    return replace(
        h,
        quantity=units,
        avg_cost=h.avg_cost * h.quantity / units if h.avg_cost is not None and units else None,
        market_price=h.market_price / price_factor if h.market_price is not None else None,
    )
