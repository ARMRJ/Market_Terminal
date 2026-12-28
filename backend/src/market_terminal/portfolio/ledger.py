"""Positions, average cost and P&L from transactions and holdings snapshots.

Average cost (the Canadian method, and what the broker reports): buys add their full
settlement amount (price, commission, FX) to the book value; a sell takes out its share
of the book value at the average cost and books the difference as realized P&L.

The transaction history may be incomplete, so the latest holdings snapshot anchors the
positions: we start from what the broker says was held on the snapshot date and replay only
later transactions. Replaying the history up to that date as well shows where it falls short
of the snapshot; those differences are reported as gaps, never guessed at.

The export has a date but no time. Trades of that same day are taken to be in it, unless its
units only match the history without them: then they came later that day.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date

from market_terminal.portfolio.models import UNIT_KINDS, Holding, Transaction

EPS = 1e-6

#: Same-day order: units in before units out, so a buy and a sell on one day replay safely.
_DAY_ORDER = {"buy": 0, "reinvest": 0, "stock_dividend": 0, "sell": 1}


@dataclass
class SymbolBook:
    symbol: str
    quantity: float = 0.0
    #: Account currency.
    book_value: float = 0.0
    realized: float = 0.0
    #: Cash distributions received.
    income: float = 0.0
    #: A sell needed more units than the history shows; its realized P&L is partial.
    short: bool = False
    last_trade: date | None = None

    @property
    def avg_cost(self) -> float | None:
        return self.book_value / self.quantity if self.quantity > EPS else None


@dataclass(frozen=True)
class Gap:
    """Where the transaction history disagrees with the broker's holdings."""

    symbol: str
    snapshot_quantity: float
    history_quantity: float
    snapshot_book: float
    history_book: float

    @property
    def missing_quantity(self) -> float:
        return self.snapshot_quantity - self.history_quantity


@dataclass
class Totals:
    deposits: float = 0.0
    withdrawals: float = 0.0
    #: Net of rebates: negative means the account paid.
    fees: float = 0.0
    taxes: float = 0.0
    income: float = 0.0
    interest: float = 0.0
    realized: float = 0.0
    other: float = 0.0


@dataclass
class Ledger:
    account: str
    #: Open positions: units still held.
    positions: list[SymbolBook]
    #: Symbols fully sold, with what they made.
    closed: list[SymbolBook]
    gaps: list[Gap]
    totals: Totals
    snapshot_date: date | None
    #: Holdings rows from the snapshot, by symbol (names, asset classes, broker prices).
    snapshot: dict[str, Holding] = field(default_factory=dict)
    history_start: date | None = None
    history_end: date | None = None
    #: Symbols traded on the snapshot's date, but after it was exported.
    late: frozenset[str] = frozenset()


def in_order(txns: Iterable[Transaction]) -> list[Transaction]:
    """By trade date. The store returns same-day rows in no useful order."""
    return sorted(txns, key=lambda t: (t.trade_date, _DAY_ORDER.get(t.kind, 0)))


def replay(
    txns: Iterable[Transaction], start: dict[str, SymbolBook] | None = None
) -> dict[str, SymbolBook]:
    """Apply transactions in date order to starting books (copied, not changed)."""
    books = {
        s: SymbolBook(s, b.quantity, b.book_value, b.realized, b.income, b.short, b.last_trade)
        for s, b in (start or {}).items()
    }
    for t in in_order(txns):
        if not t.symbol:
            continue
        book = books.setdefault(t.symbol, SymbolBook(t.symbol))
        if t.kind in ("buy", "reinvest"):
            book.quantity += t.quantity
            book.book_value += -t.amount if t.amount else (t.price or 0) * t.quantity
            book.last_trade = t.trade_date
        elif t.kind == "stock_dividend":
            book.quantity += t.quantity  # free units: book value unchanged
            if t.quantity < 0 and book.quantity < EPS:  # the last fraction, settled in cash
                book.realized -= book.book_value
                book.quantity = book.book_value = 0.0
        elif t.kind == "sell":
            units = -t.quantity
            if units <= EPS:
                continue
            held = max(book.quantity, 0.0)
            covered = min(units, held)
            if units > held + EPS:
                book.short = True
            cost = book.book_value * covered / held if held > EPS else 0.0
            book.realized += t.amount * covered / units - cost
            book.quantity -= covered
            book.book_value -= cost
            if book.quantity < EPS:
                book.quantity = 0.0
                book.book_value = 0.0
            book.last_trade = t.trade_date
        elif t.kind == "distribution":
            book.income += t.amount
    return books


def _totals(txns: Iterable[Transaction], books: Iterable[SymbolBook]) -> Totals:
    totals = Totals()
    for t in txns:
        if t.kind == "deposit":
            totals.deposits += t.amount
        elif t.kind == "withdrawal":
            totals.withdrawals += t.amount
        elif t.kind == "fee":
            totals.fees += t.amount
        elif t.kind == "tax":
            totals.taxes += t.amount
        elif t.kind == "distribution":
            totals.income += t.amount
        elif t.kind == "interest":
            totals.interest += t.amount
        elif t.kind == "other":
            totals.other += t.amount
    totals.realized = sum(b.realized for b in books)
    return totals


def _traded_later_that_day(
    txns: list[Transaction], day: date, snapshot: dict[str, Holding]
) -> frozenset[str]:
    """Symbols whose units in the snapshot of `day` match the history only without that day's
    rows. If neither matches, or both do, there is nothing to tell by."""
    traded = {t.symbol for t in txns if t.trade_date == day and t.symbol and t.kind in UNIT_KINDS}
    with_day = replay(t for t in txns if t.trade_date <= day)
    without = replay(t for t in txns if t.trade_date < day)

    def matches(books: dict[str, SymbolBook], symbol: str) -> bool:
        units = books[symbol].quantity if symbol in books else 0.0
        held = snapshot[symbol].quantity if symbol in snapshot else 0.0
        return abs(units - held) <= EPS

    return frozenset(s for s in traded if matches(without, s) and not matches(with_day, s))


def build_ledger(
    account: str,
    txns: list[Transaction],
    snapshot_date: date | None = None,
    holdings: list[Holding] | None = None,
) -> Ledger:
    """The account's positions and P&L. With a snapshot, positions are the snapshot rolled
    forward by later transactions; without one, they come from the history alone."""
    snapshot = {h.symbol: h for h in holdings or []}
    gaps: list[Gap] = []
    late: frozenset[str] = frozenset()
    if snapshot_date is not None and snapshot:
        late = _traded_later_that_day(txns, snapshot_date, snapshot)
        before: list[Transaction] = []
        after: list[Transaction] = []
        for t in txns:
            is_late = t.trade_date == snapshot_date and t.symbol in late
            (after if is_late or t.trade_date > snapshot_date else before).append(t)
        history = replay(before)
        for symbol in sorted(set(snapshot) | {s for s, b in history.items() if b.quantity > EPS}):
            h = snapshot.get(symbol)
            b = history.get(symbol, SymbolBook(symbol))
            snap_qty = h.quantity if h else 0.0
            if abs(snap_qty - b.quantity) > EPS:
                gaps.append(
                    Gap(symbol, snap_qty, b.quantity, h.book_value if h else 0.0, b.book_value)
                )
        start = {
            s: SymbolBook(
                s,
                h.quantity,
                h.book_value,
                realized=history[s].realized if s in history else 0.0,
                income=history[s].income if s in history else 0.0,
                short=history[s].short if s in history else False,
                last_trade=history[s].last_trade if s in history else None,
            )
            for s, h in snapshot.items()
        }
        # Closed before the snapshot: keep their realized P&L and income.
        for s, b in history.items():
            if s not in start:
                start[s] = SymbolBook(s, 0.0, 0.0, b.realized, b.income, b.short, b.last_trade)
        books = replay(after, start)
    else:
        snapshot_date = None
        books = replay(txns)

    units = [t for t in txns if t.kind in UNIT_KINDS]
    ordered = sorted(books.values(), key=lambda b: b.symbol)
    return Ledger(
        account=account,
        positions=[b for b in ordered if b.quantity > EPS],
        closed=[b for b in ordered if b.quantity <= EPS and (b.realized or b.income or b.short)],
        gaps=gaps,
        totals=_totals(txns, ordered),
        snapshot_date=snapshot_date,
        snapshot=snapshot,
        history_start=min((t.trade_date for t in txns), default=None),
        history_end=max((t.trade_date for t in units or txns), default=None),
        late=late,
    )
