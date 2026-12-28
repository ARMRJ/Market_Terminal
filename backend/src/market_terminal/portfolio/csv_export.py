"""Parser for the broker's CSV exports (the user's RRSP account).

Two files, told apart by their header row:

- holdings ("account_details_NNNN_DDMMYYYY.csv"): one row per position, no date column;
  the export date is in the file name.
- transactions ("transaction_history_NNNN_DDMMYYYY.csv"): one row per cash or security
  movement, newest first, no transaction id.

Quirks handled here so nothing downstream sees them:

- Sells have negative quantities; cash-only rows have a blank symbol.
- "Stock dividend" with quantity 0 is really a cash distribution. With units, it may also be
  the record of a split (see splits.py).
- A dividend reinvestment is "Buy" with price 0; its price is only in the description
  ("REINV @C$ 49.84").
- "Fee" rows are charges when negative and rebates when positive.
- Negative numbers may be in accounting notation: (500.00) is -500.
- Descriptions are padded with runs of spaces, and may contain account and confirmation
  numbers: long digit runs are masked to their last four digits before storing.
- In holdings, a US-listed security's average cost and market price are in USD although
  the currency column says CAD; book and market values are in CAD.
"""

from __future__ import annotations

import csv
import hashlib
import io
import re
from collections import Counter
from datetime import date, datetime

from market_terminal.portfolio.models import Holding, ParsedExport, Transaction, TxnKind

TRANSACTION_COLUMNS = {
    "Description",
    "Symbol",
    "Transaction date",
    "Settlement date",
    "Account Currency",
    "Activity",
    "Quantity",
    "Currency of Price",
    "Price",
    "Settlement amount",
}
HOLDING_COLUMNS = {
    "Security name",
    "Symbol",
    "Asset class",
    "Currency",
    "Quantity",
    "Average cost ($)",
    "Market price ($)",
    "Book value ($)",
    "Market value ($)",
}

_FILE_NAME = re.compile(r"_(\d{3,})_(\d{2})(\d{2})(\d{4})")
_LONG_DIGITS = re.compile(r"\d{6,}")
_SPACES = re.compile(r"\s+")
_REINVEST_PRICE = re.compile(r"REINV\s*@\s*[A-Z]{0,2}\$\s*([\d,]+(?:\.\d+)?)", re.IGNORECASE)

_RECORD_UNITS = re.compile(r"\bON ([\d,]+(?:\.\d+)?) SHS REC (\d{2}/\d{2}/\d{2})\b", re.IGNORECASE)


class ExportFormatError(ValueError):
    """The file is not one of the formats this parser reads."""


def account_and_date(file_name: str) -> tuple[str | None, date | None]:
    """Last four digits of the account and the export date, from a name like
    "transaction_history_1234_31122026.csv". (None, None) if the name doesn't match."""
    m = _FILE_NAME.search(file_name)
    if not m:
        return None, None
    digits, day, month, year = m.groups()
    try:
        when = date(int(year), int(month), int(day))
    except ValueError:
        when = None
    return digits[-4:], when


def clean_description(text: str) -> str:
    """Collapse padding and mask long digit runs (account, bank, confirmation numbers)."""
    text = _LONG_DIGITS.sub(lambda m: "*" * 4 + m.group()[-4:], text)
    return _SPACES.sub(" ", text).strip()


def record_units(description: str) -> tuple[float, date] | None:
    """Units held on a distribution's record date, which the broker writes in the row:
    "DIST ON 30 SHS REC 11/25/26 PAY 11/30/26"."""
    m = _RECORD_UNITS.search(description)
    if not m:
        return None
    try:
        return float(m[1].replace(",", "")), datetime.strptime(m[2], "%m/%d/%y").date()
    except ValueError:
        return None


def _num(value: str) -> float | None:
    value = value.strip().replace(",", "").replace("$", "")
    if not value:
        return None
    try:
        if value.startswith("(") and value.endswith(")"):  # accounting notation
            return -abs(float(value[1:-1]))
        return float(value)
    except ValueError:
        raise ValueError(f"unreadable number {value!r}") from None


def _date(value: str) -> date | None:
    value = value.strip()
    if not value:
        return None
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%d-%b-%Y"):
        try:
            return datetime.strptime(value, fmt).date()
        except ValueError:
            continue
    raise ValueError(f"unrecognised date {value!r}")


def _kind(activity: str, quantity: float, description: str) -> TxnKind:
    a = activity.strip().lower()
    if a == "buy":
        return "reinvest" if "REINV" in description.upper() else "buy"
    if a == "sell":
        return "sell"
    if a in {"stock dividend", "dividend", "distribution", "cash dividend"}:
        return "stock_dividend" if quantity else "distribution"
    if a == "fee":
        return "fee"
    if a in {"gst", "hst", "qst", "pst", "tax", "withholding tax"}:
        return "tax"
    if a in {"deposit", "contribution"}:
        return "deposit"
    if a in {"withdrawal", "withdraw"}:
        return "withdrawal"
    if a == "interest":
        return "interest"
    return "other"


def _txn_id(t: Transaction, occurrence: int) -> str:
    key = "|".join(
        str(v)
        for v in (
            t.account,
            t.trade_date,
            t.settle_date,
            t.activity.lower(),
            t.symbol,
            t.description,
            round(t.quantity, 6),
            None if t.price is None else round(t.price, 6),
            t.price_currency,
            round(t.amount, 2),
            t.currency,
            occurrence,
        )
    )
    return hashlib.sha256(key.encode()).hexdigest()[:32]


#: A row and the line of the file it is on.
_Row = tuple[int, dict[str, str]]


def _rows(text: str) -> tuple[list[str], list[_Row]]:
    reader = csv.DictReader(io.StringIO(text.lstrip("﻿")))
    header = [h.strip() for h in (reader.fieldnames or [])]
    rows = [
        (reader.line_num, {(k or "").strip(): (v or "") for k, v in row.items()})
        for row in reader
        if any((v or "").strip() for v in row.values())
    ]
    return header, rows


def parse_export(text: str, file_name: str, account: str | None = None) -> ParsedExport:
    """Parse one export. `account` overrides the account taken from the file name."""
    header, rows = _rows(text)
    named_account, as_of = account_and_date(file_name)
    account = (account or named_account or "").strip()[-4:]
    if not account:
        raise ExportFormatError(
            f"{file_name}: can't tell the account (expected a name like "
            "transaction_history_1234_31122026.csv); pass the account explicitly"
        )
    columns = set(header)
    if columns >= TRANSACTION_COLUMNS:
        out = _transactions(rows, account, as_of)
    elif columns >= HOLDING_COLUMNS:
        out = _holdings(rows, account, as_of)
    else:
        raise ExportFormatError(f"{file_name}: not a holdings or transactions export")
    out.skipped = [f"{file_name}, {row}" for row in out.skipped]
    return out


def _unreadable(line: int, reason: Exception) -> str:
    """Kept in the store, so what it quotes from the row is masked like a description."""
    return f"line {line}: {clean_description(str(reason))}"


def _transactions(rows: list[_Row], account: str, as_of: date | None) -> ParsedExport:
    out = ParsedExport(kind="transactions", account=account, as_of=as_of)
    seen: Counter[tuple[object, ...]] = Counter()
    for line, row in rows:
        try:
            trade_date = _date(row["Transaction date"])
            if trade_date is None:
                raise ValueError("no transaction date")
            description = clean_description(row["Description"])
            activity = _SPACES.sub(" ", row["Activity"]).strip()
            quantity = _num(row["Quantity"]) or 0.0
            price = _num(row["Price"])
            amount = _num(row["Settlement amount"]) or 0.0
            kind = _kind(activity, quantity, description)
            if kind == "sell" and quantity > 0:
                quantity = -quantity  # some exports sign sells, some don't
            if kind in {"buy", "reinvest"} and quantity < 0:
                quantity = -quantity
            if kind == "reinvest" and not price:
                m = _REINVEST_PRICE.search(description)
                price = float(m.group(1).replace(",", "")) if m else None
                if price is None and quantity:
                    price = abs(amount) / quantity
            currency = row["Account Currency"].strip().upper() or "CAD"
            txn = Transaction(
                account=account,
                trade_date=trade_date,
                settle_date=_date(row["Settlement date"]),
                kind=kind,
                symbol=row["Symbol"].strip().upper() or None,
                description=description,
                quantity=quantity,
                price=price if price else None,
                price_currency=row["Currency of Price"].strip().upper() or currency,
                amount=amount,
                currency=currency,
                activity=activity,
            )
        except (KeyError, ValueError) as exc:
            out.skipped.append(_unreadable(line, exc))
            continue
        if kind == "other":
            out.warnings.append(f"line {line}: unknown activity {activity!r}, kept as 'other'")
        content = tuple(txn.__dict__.values())
        occurrence = seen[content]
        seen[content] += 1
        out.transactions.append(_with_id(txn, occurrence))
    return out


def _with_id(t: Transaction, occurrence: int) -> Transaction:
    return Transaction(**{**t.__dict__, "txn_id": _txn_id(t, occurrence)})


def _holdings(rows: list[_Row], account: str, as_of: date | None) -> ParsedExport:
    out = ParsedExport(kind="holdings", account=account, as_of=as_of)
    for line, row in rows:
        symbol = row["Symbol"].strip().upper()
        if not symbol:
            out.warnings.append(f"line {line}: no symbol, skipped")
            continue
        try:
            quantity = _num(row["Quantity"])
            book = _num(row["Book value ($)"])
            if quantity is None or book is None:
                raise ValueError("no quantity or book value")
            out.holdings.append(
                Holding(
                    symbol=symbol,
                    name=_SPACES.sub(" ", row["Security name"]).strip(),
                    asset_class=row["Asset class"].strip(),
                    currency=row["Currency"].strip().upper(),
                    quantity=quantity,
                    avg_cost=_num(row["Average cost ($)"]),
                    book_value=book,
                    market_price=_num(row["Market price ($)"]),
                    market_value=_num(row["Market value ($)"]),
                )
            )
        except ValueError as exc:
            out.skipped.append(_unreadable(line, exc))
    return out
