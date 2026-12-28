"""Our own broker data model. Broker column names never get past a parser."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Literal

#: buy/sell: trades. reinvest: units bought with a distribution (DRIP).
#: distribution: cash paid by a holding. stock_dividend: units paid by a holding.
#: fee: charges (negative) and rebates (positive). tax: sales taxes on fees.
#: deposit/withdrawal: cash in and out of the account (RRSP contributions are deposits).
TxnKind = Literal[
    "buy",
    "sell",
    "reinvest",
    "distribution",
    "stock_dividend",
    "fee",
    "tax",
    "deposit",
    "withdrawal",
    "interest",
    "other",
]

#: Kinds that change how many units are held.
UNIT_KINDS: frozenset[str] = frozenset({"buy", "sell", "reinvest", "stock_dividend"})


@dataclass(frozen=True)
class Transaction:
    account: str
    trade_date: date
    settle_date: date | None
    kind: TxnKind
    #: None for cash-only rows (fees, deposits).
    symbol: str | None
    description: str
    #: Signed: + units in, - units out. 0 for cash-only rows.
    quantity: float
    price: float | None
    price_currency: str
    #: Signed settlement amount in the account currency: + cash in, - cash out.
    amount: float
    currency: str
    #: The broker's own label, kept for audits.
    activity: str
    #: Stable id: hash of the contents plus the count of identical earlier rows in the file.
    txn_id: str = ""


@dataclass(frozen=True)
class Holding:
    symbol: str
    name: str
    asset_class: str
    currency: str
    quantity: float
    avg_cost: float | None
    #: Account currency.
    book_value: float
    #: In the security's own price currency (which the export may label wrongly).
    market_price: float | None
    #: Account currency.
    market_value: float | None


@dataclass
class ParsedExport:
    kind: Literal["transactions", "holdings"]
    account: str
    as_of: date | None
    transactions: list[Transaction] = field(default_factory=list)
    holdings: list[Holding] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    #: Rows that couldn't be read, each with the file and line.
    skipped: list[str] = field(default_factory=list)
