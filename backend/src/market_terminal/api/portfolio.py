"""Portfolio (PORT): broker imports, positions and P&L. Private data: everything here reads
and writes the local store only; nothing is sent to any outside service."""

from __future__ import annotations

import datetime as dt
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Path, Query, Request
from pydantic import BaseModel, Field

from market_terminal.api.series import StoreDep
from market_terminal.config import Settings
from market_terminal.portfolio import service
from market_terminal.store.portfolio_store import Account as StoredAccount

router = APIRouter(prefix="/portfolio", tags=["portfolio"])

MAX_UPLOAD_CHARS = 5_000_000

AccountId = Annotated[str, Path(min_length=1, max_length=20)]
Symbol = Annotated[str, Path(min_length=1, max_length=20)]


# -- models ----------------------------------------------------------------------------


class Account(BaseModel):
    #: Last four digits of the broker account number.
    account: str
    name: str
    #: Free text, e.g. "RRSP".
    type: str
    currency: str


class AccountIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    type: str = Field(default="", max_length=30)


class Position(BaseModel):
    symbol: str
    name: str
    asset_class: str
    quantity: float
    #: Account currency per unit.
    avg_cost: float | None
    book_value: float
    #: Ticker that prices it (Yahoo), and that ticker's currency.
    quote_symbol: str
    price_currency: str
    price: float | None
    price_date: dt.date | None
    #: "quote": latest stored market data. "snapshot": the broker's price on the export
    #: date (used until market data is available). None: no price.
    price_source: Literal["quote", "snapshot"] | None
    #: Account currency per unit of price currency.
    fx: float | None
    market_value: float | None
    unrealized: float | None
    unrealized_pct: float | None
    day_change: float | None
    day_change_pct: float | None
    #: Percent of the priced market value.
    weight: float | None
    #: Cash distributions received, over the imported history.
    income: float
    #: Realized P&L from sells, over the imported history.
    realized: float
    #: Units the transaction history doesn't account for. None when it agrees.
    gap_quantity: float | None


class ClosedPosition(BaseModel):
    symbol: str
    #: Ticker that prices its past, for Performance.
    quote_symbol: str
    price_currency: str
    realized: float
    income: float
    last_trade: dt.date | None
    #: A sell needed more units than the history shows: realized P&L is incomplete.
    incomplete: bool


class Gap(BaseModel):
    symbol: str
    snapshot_quantity: float
    history_quantity: float
    missing_quantity: float
    snapshot_book: float
    history_book: float


class Totals(BaseModel):
    book_value: float
    market_value: float
    unrealized: float
    day_change: float
    realized: float
    income: float
    interest: float
    #: Net of rebates; negative means the account paid.
    fees: float
    taxes: float
    deposits: float
    withdrawals: float


class Portfolio(BaseModel):
    accounts: list[Account]
    #: The account shown, or None when nothing has been imported.
    account: Account | None
    currency: str
    #: Date of the holdings snapshot positions start from. None: history only.
    snapshot_date: dt.date | None
    history_start: dt.date | None
    history_end: dt.date | None
    positions: list[Position]
    closed: list[ClosedPosition]
    gaps: list[Gap]
    totals: Totals
    #: Positions with no price, left out of market totals.
    unpriced: list[str]
    #: Rows the importer didn't recognise: kept, but not counted in positions.
    unrecognised: int
    #: Rows of this account's files that couldn't be read and are missing from everything
    #: here, each with its file and line.
    skipped: list[str]


class TransactionOut(BaseModel):
    id: str
    account: str
    trade_date: dt.date
    settle_date: dt.date | None
    kind: str
    symbol: str | None
    description: str
    quantity: float
    price: float | None
    price_currency: str
    amount: float
    currency: str
    activity: str


class Upload(BaseModel):
    #: File name as chosen; the account and export date are read from it.
    name: str = Field(min_length=1, max_length=200)
    content: str = Field(max_length=MAX_UPLOAD_CHARS)
    #: Overrides the account taken from the file name (last four digits are kept).
    account: str | None = Field(default=None, max_length=20)


class ImportOut(BaseModel):
    name: str
    kind: str | None
    account: str | None
    as_of: dt.date | None
    rows: int
    added: int
    duplicate: bool
    error: str | None
    warnings: list[str]
    #: Rows of this file that couldn't be read, each with the file and line.
    skipped: list[str]


class ImportFileOut(BaseModel):
    name: str
    account: str
    kind: str
    as_of: dt.date | None
    rows: int
    added: int
    imported_at: dt.datetime


class SymbolIn(BaseModel):
    quote_symbol: str = Field(min_length=1, max_length=40)
    price_currency: str = Field(min_length=3, max_length=3)


class SymbolOut(BaseModel):
    symbol: str
    quote_symbol: str
    price_currency: str
    edited: bool


# -- helpers ---------------------------------------------------------------------------


def _settings(request: Request) -> Settings:
    return request.app.state.settings


def _account(a: StoredAccount) -> Account:
    return Account(account=a.account, name=a.name, type=a.type, currency=a.currency)


def _import_out(r: service.ImportResult) -> ImportOut:
    return ImportOut(**r.__dict__)


# -- routes ----------------------------------------------------------------------------


@router.get("")
def get_portfolio(
    store: StoreDep, account: Annotated[str | None, Query(max_length=20)] = None
) -> Portfolio:
    """Positions, P&L and gaps for one account (the first if none is given)."""
    accounts = store.accounts()
    if account is not None and account not in {a.account for a in accounts}:
        raise HTTPException(404, f"No account {account}")
    chosen = account or (accounts[0].account if accounts else None)
    if chosen is None:
        return Portfolio(
            accounts=[],
            account=None,
            currency="CAD",
            snapshot_date=None,
            history_start=None,
            history_end=None,
            positions=[],
            closed=[],
            gaps=[],
            totals=Totals(
                book_value=0,
                market_value=0,
                unrealized=0,
                day_change=0,
                realized=0,
                income=0,
                interest=0,
                fees=0,
                taxes=0,
                deposits=0,
                withdrawals=0,
            ),
            unpriced=[],
            unrecognised=0,
            skipped=[],
        )
    v = service.value_account(store, chosen)
    ledger = v.ledger
    t = ledger.totals
    settings = store.symbol_settings()
    priced_by = {b.symbol: service.pricing(settings, b.symbol, v.currency) for b in ledger.closed}
    return Portfolio(
        accounts=[_account(a) for a in accounts],
        account=next(_account(a) for a in accounts if a.account == chosen),
        currency=v.currency,
        snapshot_date=ledger.snapshot_date,
        history_start=ledger.history_start,
        history_end=ledger.history_end,
        positions=[Position(**p.__dict__) for p in v.positions],
        closed=[
            ClosedPosition(
                symbol=b.symbol,
                quote_symbol=priced_by[b.symbol].quote_symbol,
                price_currency=priced_by[b.symbol].price_currency,
                realized=b.realized,
                income=b.income,
                last_trade=b.last_trade,
                incomplete=b.short,
            )
            for b in ledger.closed
        ],
        gaps=[
            Gap(
                symbol=g.symbol,
                snapshot_quantity=g.snapshot_quantity,
                history_quantity=g.history_quantity,
                missing_quantity=g.missing_quantity,
                snapshot_book=g.snapshot_book,
                history_book=g.history_book,
            )
            for g in ledger.gaps
        ],
        totals=Totals(
            book_value=v.book_value,
            market_value=v.market_value,
            unrealized=v.unrealized,
            day_change=v.day_change,
            realized=t.realized,
            income=t.income,
            interest=t.interest,
            fees=t.fees,
            taxes=t.taxes,
            deposits=t.deposits,
            withdrawals=t.withdrawals,
        ),
        unpriced=v.unpriced,
        unrecognised=v.unrecognised,
        skipped=store.skipped_rows(chosen),
    )


@router.get("/transactions")
def list_transactions(
    store: StoreDep,
    account: Annotated[str | None, Query(max_length=20)] = None,
    symbol: Annotated[str | None, Query(max_length=20)] = None,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> list[TransactionOut]:
    """Imported transactions, newest first; all of them unless `limit` is given."""
    txns = store.transactions(account)
    if symbol:
        txns = [t for t in txns if t.symbol == symbol.upper()]
    return [
        TransactionOut(
            id=t.txn_id,
            account=t.account,
            trade_date=t.trade_date,
            settle_date=t.settle_date,
            kind=t.kind,
            symbol=t.symbol,
            description=t.description,
            quantity=t.quantity,
            price=t.price,
            price_currency=t.price_currency,
            amount=t.amount,
            currency=t.currency,
            activity=t.activity,
        )
        for t in txns[:limit]
    ]


@router.post("/import")
def import_file(body: Upload, store: StoreDep, request: Request) -> ImportOut:
    """Import one broker export (CSV text). Re-importing is safe: the same file adds
    nothing and overlapping rows are added once. Errors come back in `error`, not as a status."""
    settings = _settings(request)
    result = service.import_bytes(
        store, settings.import_archive_dir, body.name, body.content.encode(), body.account
    )
    return _import_out(result)


@router.post("/import-folder")
def import_folder(store: StoreDep, request: Request) -> list[ImportOut]:
    """Import every CSV in the import folder (MT_BROKER_IMPORT_DIR, default ./imports)."""
    settings = _settings(request)
    results = service.import_folder(store, settings.import_archive_dir, settings.broker_import_dir)
    return [_import_out(r) for r in results]


@router.get("/imports")
def list_imports(store: StoreDep) -> list[ImportFileOut]:
    return [
        ImportFileOut(
            name=f.name,
            account=f.account,
            kind=f.kind,
            as_of=f.as_of,
            rows=f.rows,
            added=f.added,
            imported_at=f.imported_at,
        )
        for f in store.import_files()
    ]


@router.post("/accounts/{account}/dismiss-skipped", status_code=204)
def dismiss_skipped(account: AccountId, store: StoreDep) -> None:
    """Stop reporting the rows that couldn't be read so far: the user has dealt with them."""
    store.dismiss_skipped(account)


@router.put("/accounts/{account}", responses={404: {"description": "No such account"}})
def update_account(account: AccountId, body: AccountIn, store: StoreDep) -> Account:
    updated = store.update_account(account, body.name.strip(), body.type.strip())
    if updated is None:
        raise HTTPException(404, f"No account {account}")
    return _account(updated)


@router.get("/symbols")
def list_symbols(store: StoreDep) -> list[SymbolOut]:
    return [SymbolOut(**s.__dict__) for s in store.symbol_settings().values()]


@router.put("/symbols/{symbol}")
def set_symbol(symbol: Symbol, body: SymbolIn, store: StoreDep) -> SymbolOut:
    """Set which ticker prices `symbol` (e.g. ABC -> ABC.NE) and in which currency."""
    s = store.set_symbol(
        symbol.strip().upper(), body.quote_symbol.strip().upper(), body.price_currency.upper()
    )
    return SymbolOut(**s.__dict__)
