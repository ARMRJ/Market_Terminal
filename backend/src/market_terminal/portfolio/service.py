"""Importing broker files and valuing the portfolio. Everything stays on this machine:
files are archived under data/imports and parsed rows go into the local store."""

from __future__ import annotations

import hashlib
import logging
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path

from market_terminal.portfolio.csv_export import ExportFormatError, parse_export
from market_terminal.portfolio.ledger import EPS, Gap, Ledger, SymbolBook, build_ledger
from market_terminal.portfolio.models import Holding, ParsedExport, Transaction
from market_terminal.portfolio.splits import Splits, on_todays_basis
from market_terminal.store import AmbiguousSymbolError, SeriesStore
from market_terminal.store.portfolio_store import ImportFile

log = logging.getLogger(__name__)

IMPORT_SUFFIXES = {".csv"}


@dataclass
class ImportResult:
    name: str
    kind: str | None
    account: str | None
    as_of: date | None
    rows: int = 0
    added: int = 0
    #: The same bytes were imported before; nothing was done.
    duplicate: bool = False
    error: str | None = None
    warnings: list[str] = field(default_factory=list)


def guess_quote_symbol(symbol: str, price_currency: str) -> str:
    """The Yahoo ticker most likely to price `symbol`: Toronto for CAD (with share classes
    written RCI-B.TO), the symbol itself for USD. Editable when wrong (e.g. Cboe Canada
    listings, which Yahoo suffixes .NE)."""
    if price_currency.upper() == "CAD":
        return symbol.replace(".", "-") + ".TO"
    return symbol


def import_bytes(
    store: SeriesStore,
    archive_dir: Path,
    name: str,
    content: bytes,
    account: str | None = None,
) -> ImportResult:
    """Import one export. Idempotent: the same file twice is skipped; overlapping
    transaction exports add only rows not stored yet."""
    file_id = hashlib.sha256(content).hexdigest()
    result = ImportResult(name=name, kind=None, account=None, as_of=None)
    if store.import_file(file_id) is not None:
        previous = store.import_file(file_id)
        assert previous is not None
        result.kind, result.account, result.as_of = previous.kind, previous.account, previous.as_of
        result.rows, result.duplicate = previous.rows, True
        return result
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = content.decode("cp1252")
    try:
        parsed = parse_export(text, name, account)
    except (ExportFormatError, ValueError) as exc:
        result.error = str(exc)
        return result

    result.kind, result.account, result.as_of = parsed.kind, parsed.account, parsed.as_of
    result.warnings = parsed.warnings
    if parsed.kind == "holdings":
        as_of = parsed.as_of or datetime.now(UTC).date()
        result.as_of = as_of
        result.rows = result.added = store.replace_holdings(
            parsed.account, as_of, parsed.holdings, file_id
        )
    else:
        result.rows = len(parsed.transactions)
        result.added = store.add_transactions(parsed.transactions, file_id)

    _remember_symbols(store, parsed)
    currency = next((t.currency for t in parsed.transactions), "CAD")
    store.ensure_account(parsed.account, currency)
    _archive(archive_dir, file_id, name, content)
    store.record_import(
        ImportFile(
            file_id=file_id,
            account=parsed.account,
            kind=parsed.kind,
            name=name,
            as_of=result.as_of,
            rows=result.rows,
            added=result.added,
            imported_at=datetime.now(UTC),
        )
    )
    log.info("imported %s: %s rows, %s new", name, result.rows, result.added)
    return result


def import_folder(store: SeriesStore, archive_dir: Path, folder: Path) -> list[ImportResult]:
    """Import every export in `folder` (not recursive), holdings last so their snapshot
    is checked against the full history."""
    if not folder.is_dir():
        return []
    files = sorted(
        (p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in IMPORT_SUFFIXES),
        key=lambda p: (p.name.lower().startswith("account_details"), p.name),
    )
    return [import_bytes(store, archive_dir, p.name, p.read_bytes()) for p in files]


def _archive(archive_dir: Path, file_id: str, name: str, content: bytes) -> None:
    archive_dir.mkdir(parents=True, exist_ok=True)
    safe = "".join(c if c.isalnum() or c in "._-" else "_" for c in Path(name).name)
    target = archive_dir / f"{file_id[:12]}_{safe}"
    if not target.exists():
        target.write_bytes(content)


def _remember_symbols(store: SeriesStore, parsed: ParsedExport) -> None:
    currencies: dict[str, str] = {}
    for h in parsed.holdings:
        currencies.setdefault(h.symbol, h.currency or "CAD")
    # Transactions know the real price currency (holdings label US listings CAD).
    for t in sorted(parsed.transactions, key=lambda t: t.trade_date):
        if t.symbol and t.kind in ("buy", "sell"):
            currencies[t.symbol] = t.price_currency
    known = store.symbol_settings()
    for symbol, currency in currencies.items():
        if symbol in known and parsed.kind == "holdings":
            continue  # a holdings file can't tell USD listings apart; keep what we have
        store.guess_symbol(symbol, guess_quote_symbol(symbol, currency), currency)


# -- valuation -----------------------------------------------------------------------


@dataclass
class ValuedPosition:
    symbol: str
    name: str
    asset_class: str
    quantity: float
    avg_cost: float | None
    book_value: float
    quote_symbol: str
    price_currency: str
    price: float | None
    price_date: date | None
    #: "quote" (stored market data), "snapshot" (the broker's price on the export date)
    #: or None when there is no price.
    price_source: str | None
    #: Account currency per unit of price currency.
    fx: float | None
    market_value: float | None
    unrealized: float | None
    unrealized_pct: float | None
    #: Change in market value since the previous close, in the account currency.
    day_change: float | None
    day_change_pct: float | None
    weight: float | None
    income: float
    realized: float
    #: Units the history is missing (snapshot minus history); None when it agrees.
    gap_quantity: float | None


@dataclass
class Valuation:
    ledger: Ledger
    currency: str
    positions: list[ValuedPosition]
    book_value: float
    market_value: float
    unrealized: float
    day_change: float
    #: Positions without any price; market totals leave them out.
    unpriced: list[str]
    #: Rows of a kind we don't know, which positions leave out.
    unrecognised: int


def _latest(store: SeriesStore, query: str, n: int = 2) -> tuple[list[tuple[date, float]], str]:
    try:
        series = store.resolve(query)
    except AmbiguousSymbolError:
        return [], ""  # shown as unpriced; the user can set the full id as the ticker
    if series is None:
        return [], ""
    return [(d, v) for d, v, _ in store.latest(series.series_id, n)], series.currency


#: Recent rates to look through for the one in force on a price's date.
_RECENT_RATES = 15


def _fx(store: SeriesStore, from_ccy: str, to_ccy: str, on: date | None = None) -> float | None:
    """The latest rate, or the last one on or before `on`."""
    if from_ccy == to_ccy:
        return 1.0
    n = 1 if on is None else _RECENT_RATES
    for query, inverse in ((f"FX:{from_ccy}{to_ccy}", False), (f"FX:{to_ccy}{from_ccy}", True)):
        rows, _ = _latest(store, query, n)
        if rows:
            rate = next((v for d, v in rows if on is None or d <= on), None)
            return 1 / rate if inverse and rate else rate
    return None


def splits_for(store: SeriesStore, txns: list[Transaction], holdings: list[Holding]) -> Splits:
    """Stored splits of everything ever held, by the broker's symbol."""
    settings = store.symbol_settings()
    out: Splits = {}
    for symbol in {t.symbol for t in txns if t.symbol} | {h.symbol for h in holdings}:
        setting = settings.get(symbol)
        if setting is None:
            continue
        try:
            series = store.resolve(setting.quote_symbol)
        except AmbiguousSymbolError:
            continue
        actions = store.actions(series.series_id) if series else []
        found = [a for a in actions if a.kind == "split"]
        if found:
            out[symbol] = found
    return out


def load_ledger(store: SeriesStore, account: str) -> tuple[Ledger, list[Transaction]]:
    """The account's ledger and its transactions, both on today's split basis."""
    snapshot = store.latest_holdings(account)
    raw = store.transactions(account)
    if snapshot is None:
        txns, _ = on_todays_basis(raw, splits_for(store, raw, []))
        return build_ledger(account, txns), txns
    as_of, rows = snapshot
    txns, holdings = on_todays_basis(raw, splits_for(store, raw, rows), as_of, rows)
    return build_ledger(account, txns, as_of, holdings), txns


def value_account(store: SeriesStore, account: str) -> Valuation:
    ledger, txns = load_ledger(store, account)
    accounts = {a.account: a for a in store.accounts()}
    currency = accounts[account].currency if account in accounts else "CAD"
    settings = store.symbol_settings()
    gaps: dict[str, Gap] = {g.symbol: g for g in ledger.gaps}

    positions = [_value(store, book, ledger, settings, gaps, currency) for book in ledger.positions]
    priced = [p for p in positions if p.market_value is not None]
    market = sum(p.market_value or 0 for p in priced)
    for p in priced:
        p.weight = (p.market_value or 0) / market * 100 if market else None
    return Valuation(
        ledger=ledger,
        currency=currency,
        positions=positions,
        book_value=sum(p.book_value for p in positions),
        market_value=market,
        unrealized=sum(p.unrealized or 0 for p in priced),
        day_change=sum(p.day_change or 0 for p in priced),
        unpriced=[p.symbol for p in positions if p.market_value is None],
        unrecognised=sum(t.kind == "other" for t in txns),
    )


def _value(
    store: SeriesStore,
    book: SymbolBook,
    ledger: Ledger,
    settings: dict,
    gaps: dict[str, Gap],
    currency: str,
) -> ValuedPosition:
    held: Holding | None = ledger.snapshot.get(book.symbol)
    setting = settings.get(book.symbol)
    price_currency = setting.price_currency if setting else (held.currency if held else currency)
    quote_symbol = setting.quote_symbol if setting else guess_quote_symbol(book.symbol, currency)

    rows, series_ccy = _latest(store, quote_symbol)
    price = prev = fx = prev_fx = None
    price_date: date | None = None
    source: str | None = None
    if rows and (ledger.snapshot_date is None or rows[0][0] >= ledger.snapshot_date or not held):
        price_date, price = rows[0]
        prev = rows[1][1] if len(rows) > 1 else None
        source = "quote"
        price_currency = series_ccy or price_currency
        fx = _fx(store, price_currency, currency)
        if len(rows) > 1:  # the day's change includes the currency's
            prev_fx = _fx(store, price_currency, currency, rows[1][0]) or fx
    elif held and held.market_price is not None:
        price, price_date, source = held.market_price, ledger.snapshot_date, "snapshot"
        fx = _fx(store, price_currency, currency)
        if fx is None and held.market_value and held.quantity:
            fx = held.market_value / (held.quantity * held.market_price)

    market = price * book.quantity * fx if price is not None and fx is not None else None
    unrealized = market - book.book_value if market is not None else None
    day = day_pct = None
    if price is not None and fx is not None and prev is not None and prev_fx is not None:
        day = (price * fx - prev * prev_fx) * book.quantity
        day_pct = (price * fx / (prev * prev_fx) - 1) * 100 if prev * prev_fx else None
    gap = gaps.get(book.symbol)
    return ValuedPosition(
        symbol=book.symbol,
        name=held.name if held else book.symbol,
        asset_class=held.asset_class if held else "",
        quantity=book.quantity,
        avg_cost=book.avg_cost,
        book_value=book.book_value,
        quote_symbol=quote_symbol,
        price_currency=price_currency,
        price=price,
        price_date=price_date,
        price_source=source,
        fx=fx,
        market_value=market,
        unrealized=unrealized,
        unrealized_pct=(
            unrealized / book.book_value * 100
            if unrealized is not None and book.book_value > EPS
            else None
        ),
        day_change=day,
        day_change_pct=day_pct,
        weight=None,
        income=book.income,
        realized=book.realized,
        gap_quantity=gap.missing_quantity if gap else None,
    )
