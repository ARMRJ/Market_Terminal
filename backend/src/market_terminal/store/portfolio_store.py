"""Broker tables: imported files, transactions, holdings snapshots, accounts and per-symbol
pricing settings. Mixed into SeriesStore to share its single DuckDB connection and lock."""

from __future__ import annotations

import json
import threading
from dataclasses import dataclass
from datetime import UTC, date, datetime

import duckdb

from market_terminal.portfolio.benchmark import Benchmark, Component
from market_terminal.portfolio.models import Holding, Transaction


@dataclass(frozen=True)
class ImportFile:
    file_id: str
    account: str
    kind: str
    name: str
    as_of: date | None
    rows: int
    added: int
    imported_at: datetime
    #: Rows that couldn't be read. None: imported before this was recorded.
    skipped: list[str] | None = None
    #: The user has dealt with those rows.
    dismissed: bool = False


@dataclass(frozen=True)
class Account:
    account: str
    name: str
    type: str
    currency: str


@dataclass(frozen=True)
class SymbolSetting:
    symbol: str
    quote_symbol: str
    price_currency: str
    edited: bool


_TXN_COLUMNS = (
    "txn_id, account, trade_date, settle_date, kind, symbol, description, quantity, price, "
    "price_currency, amount, currency, activity"
)


def _import_file(r: tuple) -> ImportFile:
    skipped = json.loads(r[8]) if r[8] is not None else None
    imported_at = r[7].replace(tzinfo=UTC)
    return ImportFile(r[0], r[1], r[2], r[3], r[4], r[5], r[6], imported_at, skipped, bool(r[9]))


class PortfolioQueries:
    _conn: duckdb.DuckDBPyConnection
    _lock: threading.Lock

    # -- files ------------------------------------------------------------------------

    def import_file(self, file_id: str) -> ImportFile | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM import_files WHERE file_id = ?", [file_id]
            ).fetchone()
        return _import_file(row) if row else None

    def import_files(self) -> list[ImportFile]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM import_files ORDER BY imported_at DESC"
            ).fetchall()
        return [_import_file(r) for r in rows]

    def record_import(self, f: ImportFile) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT OR REPLACE INTO import_files VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    f.file_id,
                    f.account,
                    f.kind,
                    f.name,
                    f.as_of,
                    f.rows,
                    f.added,
                    f.imported_at.astimezone(UTC).replace(tzinfo=None),
                    None if f.skipped is None else json.dumps(f.skipped),
                    f.dismissed,
                ],
            )

    def skipped_rows(self, account: str) -> list[str]:
        """Rows of the account's files that couldn't be read. Exports overlap, so a row can be
        listed once for each file it is in. Of the holdings, only the file in use counts, and
        nothing the user has dismissed."""
        files = [f for f in self.import_files() if f.account == account]  # newest first
        holdings = [f for f in files if f.kind == "holdings" and f.as_of]
        in_use = max(holdings, key=lambda f: f.as_of or date.min, default=None)
        return [
            row
            for f in files
            if not f.dismissed
            and (f.kind != "holdings" or f is in_use)  # the first of several for the same date
            for row in f.skipped or ()
        ]

    def dismiss_skipped(self, account: str) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE import_files SET dismissed = true WHERE account = ? AND skipped != '[]'",
                [account],
            )

    # -- transactions -----------------------------------------------------------------

    def add_transactions(self, txns: list[Transaction], file_id: str) -> int:
        """Insert transactions not already stored (by txn_id). Returns how many were new."""
        if not txns:
            return 0
        with self._lock:
            before = self._count_rows("transactions")
            self._conn.executemany(
                f"INSERT INTO transactions ({_TXN_COLUMNS}, file_id) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                [
                    [
                        t.txn_id,
                        t.account,
                        t.trade_date,
                        t.settle_date,
                        t.kind,
                        t.symbol,
                        t.description,
                        t.quantity,
                        t.price,
                        t.price_currency,
                        t.amount,
                        t.currency,
                        t.activity,
                        file_id,
                    ]
                    for t in txns
                ],
            )
            return self._count_rows("transactions") - before

    def transactions(self, account: str | None = None) -> list[Transaction]:
        """Newest first."""
        sql = f"SELECT {_TXN_COLUMNS} FROM transactions"
        params: list[object] = []
        if account is not None:
            sql += " WHERE account = ?"
            params.append(account)
        sql += " ORDER BY trade_date DESC, txn_id"
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
        return [
            Transaction(
                txn_id=r[0],
                account=r[1],
                trade_date=r[2],
                settle_date=r[3],
                kind=r[4],
                symbol=r[5],
                description=r[6],
                quantity=r[7],
                price=r[8],
                price_currency=r[9],
                amount=r[10],
                currency=r[11],
                activity=r[12],
            )
            for r in rows
        ]

    # -- holdings ---------------------------------------------------------------------

    def replace_holdings(
        self, account: str, as_of: date, holdings: list[Holding], file_id: str
    ) -> int:
        """Store a snapshot, replacing any earlier one for the same account and date."""
        with self._lock:
            self._conn.execute("BEGIN")
            try:
                self._conn.execute(
                    "DELETE FROM holdings WHERE account = ? AND as_of = ?", [account, as_of]
                )
                if holdings:
                    self._conn.executemany(
                        "INSERT INTO holdings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        [
                            [
                                account,
                                as_of,
                                h.symbol,
                                h.name,
                                h.asset_class,
                                h.currency,
                                h.quantity,
                                h.avg_cost,
                                h.book_value,
                                h.market_price,
                                h.market_value,
                                file_id,
                            ]
                            for h in holdings
                        ],
                    )
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise
        return len(holdings)

    def latest_holdings(self, account: str) -> tuple[date, list[Holding]] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT max(as_of) FROM holdings WHERE account = ?", [account]
            ).fetchone()
            if not row or row[0] is None:
                return None
        return row[0], self.holdings_on(account, row[0])

    def holdings_on(self, account: str, as_of: date) -> list[Holding]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT symbol, name, asset_class, currency, quantity, avg_cost, book_value,
                       market_price, market_value
                FROM holdings WHERE account = ? AND as_of = ? ORDER BY symbol
                """,
                [account, as_of],
            ).fetchall()
        return [Holding(*r) for r in rows]

    # -- accounts ---------------------------------------------------------------------

    def ensure_account(self, account: str, currency: str) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO accounts VALUES (?, ?, '', ?) ON CONFLICT DO NOTHING",
                [account, f"Account {account}", currency],
            )

    def accounts(self) -> list[Account]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM accounts ORDER BY account").fetchall()
        return [Account(*r) for r in rows]

    def update_account(self, account: str, name: str, type_: str) -> Account | None:
        with self._lock:
            row = self._conn.execute(
                "UPDATE accounts SET name = ?, type = ? WHERE account = ? RETURNING *",
                [name, type_, account],
            ).fetchone()
        return Account(*row) if row else None

    # -- symbols ----------------------------------------------------------------------

    def symbol_settings(self) -> dict[str, SymbolSetting]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM portfolio_symbols").fetchall()
        return {r[0]: SymbolSetting(*r) for r in rows}

    def guess_symbol(self, symbol: str, quote_symbol: str, price_currency: str) -> None:
        """Store a guessed setting unless the user has edited this symbol."""
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO portfolio_symbols VALUES (?, ?, ?, false)
                ON CONFLICT (symbol) DO UPDATE SET
                    quote_symbol = excluded.quote_symbol,
                    price_currency = excluded.price_currency
                WHERE NOT portfolio_symbols.edited
                """,
                [symbol, quote_symbol, price_currency],
            )

    def set_symbol(self, symbol: str, quote_symbol: str, price_currency: str) -> SymbolSetting:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO portfolio_symbols VALUES (?, ?, ?, true)
                ON CONFLICT (symbol) DO UPDATE SET
                    quote_symbol = excluded.quote_symbol,
                    price_currency = excluded.price_currency, edited = true
                """,
                [symbol, quote_symbol, price_currency],
            )
        return SymbolSetting(symbol, quote_symbol, price_currency, True)

    # -- benchmarks -------------------------------------------------------------------

    def benchmarks(self) -> list[Benchmark]:
        """The version in use of each benchmark, by name (whatever its capitals)."""
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT name, components, rebalance, saved_at FROM benchmarks
                QUALIFY row_number() OVER (PARTITION BY lower(name) ORDER BY saved_at DESC) = 1
                ORDER BY lower(name)
                """
            ).fetchall()
        return [
            Benchmark(
                name,
                tuple(Component(c["symbol"], c["weight"]) for c in json.loads(components)),
                rebalance,
                saved_at.replace(tzinfo=UTC),
            )
            for name, components, rebalance, saved_at in rows
        ]

    def save_benchmark(self, b: Benchmark) -> None:
        """Add a version, unless it is the same mix as the one in use."""
        now = next((x for x in self.benchmarks() if x.name.lower() == b.name.lower()), None)
        if now and now.name != b.name:
            with self._lock:
                self._conn.execute(
                    "UPDATE benchmarks SET name = ? WHERE name = ?", [b.name, now.name]
                )
        if now and (now.components, now.rebalance) == (b.components, b.rebalance):
            return
        components = json.dumps([{"symbol": c.symbol, "weight": c.weight} for c in b.components])
        with self._lock:
            self._conn.execute(
                "INSERT INTO benchmarks VALUES (?, ?, ?, ?)",
                [
                    b.name,
                    b.saved_at.astimezone(UTC).replace(tzinfo=None),
                    b.rebalance,
                    components,
                ],
            )

    def delete_benchmark(self, name: str) -> bool:
        with self._lock:
            rows = self._conn.execute(
                "DELETE FROM benchmarks WHERE lower(name) = lower(?) RETURNING name", [name]
            ).fetchall()
        return bool(rows)

    def _count_rows(self, table: str) -> int:
        row = self._conn.execute(f"SELECT count(*) FROM {table}").fetchone()
        return row[0] if row else 0
