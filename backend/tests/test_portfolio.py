"""Broker import: parser, ledger and the PORT API. Fixtures are synthetic files in the
broker's export format; no real account data is used."""

from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, date, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.models import Bar, FetchedSeries, Observation, SeriesDef
from market_terminal.portfolio.csv_export import (
    ExportFormatError,
    account_and_date,
    clean_description,
    parse_export,
)
from market_terminal.portfolio.ledger import build_ledger
from market_terminal.portfolio.models import Transaction
from market_terminal.portfolio.service import guess_quote_symbol
from tests.conftest import FIXTURES, FakeProvider

BROKER = FIXTURES / "broker"
TXN_FILE = BROKER / "transaction_history_9999_31122026.csv"
HOLD_FILE = BROKER / "account_details_9999_31122026.csv"
SNAPSHOT = date(2026, 12, 31)


def _txns() -> list[Transaction]:
    return parse_export(TXN_FILE.read_text(), TXN_FILE.name).transactions


def _holdings():
    return parse_export(HOLD_FILE.read_text(), HOLD_FILE.name).holdings


# -- parser ----------------------------------------------------------------------------


def test_account_and_date_come_from_the_file_name() -> None:
    assert account_and_date("transaction_history_12345678_31012026 (1).csv") == (
        "5678",
        date(2026, 1, 31),
    )
    assert account_and_date("export.csv") == (None, None)


def test_long_digit_runs_are_masked() -> None:
    assert clean_description("FEE 12345678   ") == "FEE ****5678"
    assert clean_description("conf#555  SAV 123456789012") == "conf#555 SAV ****9012"


def test_transactions_are_classified() -> None:
    by_kind: dict[str, list[Transaction]] = {}
    for t in _txns():
        by_kind.setdefault(t.kind, []).append(t)
    assert {k: len(v) for k, v in by_kind.items()} == {
        "sell": 1,
        "buy": 4,
        "distribution": 2,
        "reinvest": 1,
        "fee": 3,
        "tax": 1,
        "deposit": 1,
    }
    (sell,) = by_kind["sell"]
    assert sell.quantity == -10 and sell.amount == 248.01
    (drip,) = by_kind["reinvest"]
    assert drip.symbol == "MMF" and drip.quantity == 1 and drip.price == 50.0
    usd = [t for t in by_kind["buy"] if t.symbol == "QQQX"]
    assert {t.price_currency for t in usd} == {"USD"} and {t.currency for t in usd} == {"CAD"}
    assert all(t.symbol is None for t in by_kind["fee"] + by_kind["deposit"])
    assert all(t.account == "9999" for t in _txns())


def test_identical_rows_get_different_ids_and_ids_are_stable() -> None:
    txns = _txns()
    rebates = [t for t in txns if t.kind == "fee" and t.amount == 9.99]
    assert len(rebates) == 2 and rebates[0].txn_id != rebates[1].txn_id
    assert len({t.txn_id for t in txns}) == len(txns)
    assert [t.txn_id for t in _txns()] == [t.txn_id for t in txns]


def test_holdings_are_parsed() -> None:
    parsed = parse_export(HOLD_FILE.read_text(), HOLD_FILE.name)
    assert parsed.kind == "holdings" and parsed.as_of == SNAPSHOT
    assert [h.symbol for h in parsed.holdings] == ["AAA", "MMF", "QQQX"]
    assert parsed.holdings[0].name == "ACME ENERGY INDEX ETF"


def test_unknown_format_and_missing_account_are_errors() -> None:
    with pytest.raises(ExportFormatError, match="not a holdings"):
        parse_export("a,b\n1,2\n", "export_1234_01012026.csv")
    with pytest.raises(ExportFormatError, match="account"):
        parse_export(TXN_FILE.read_text(), "export.csv")
    assert parse_export(TXN_FILE.read_text(), "export.csv", account="12345678").account == "5678"


def test_quote_symbol_guess() -> None:
    assert guess_quote_symbol("XIU", "CAD") == "XIU.TO"
    assert guess_quote_symbol("RCI.B", "CAD") == "RCI-B.TO"
    assert guess_quote_symbol("SPY", "USD") == "SPY"


# -- ledger ----------------------------------------------------------------------------


def test_average_cost_and_realized_from_history_alone() -> None:
    ledger = build_ledger("9999", _txns())
    books = {b.symbol: b for b in ledger.positions}
    aaa = books["AAA"]
    assert aaa.quantity == 20
    assert aaa.book_value == pytest.approx(406.66)  # 609.99 less a third
    assert aaa.realized == pytest.approx(248.01 - 203.33)
    assert aaa.income == 6
    assert books["MMF"].quantity == 101 and books["MMF"].book_value == pytest.approx(5040)
    assert books["QQQX"].quantity == 20 and books["QQQX"].book_value == pytest.approx(2650)
    assert ledger.gaps == [] and ledger.snapshot_date is None


def test_totals() -> None:
    t = build_ledger("9999", _txns()).totals
    assert t.deposits == 10000
    assert t.fees == pytest.approx(9.99 * 2 - 50)
    assert t.taxes == -2.5
    assert t.income == 56
    assert t.realized == pytest.approx(44.68)


def test_snapshot_anchors_positions_and_reports_gaps() -> None:
    ledger = build_ledger("9999", _txns(), SNAPSHOT, _holdings())
    books = {b.symbol: b for b in ledger.positions}
    assert books["QQQX"].quantity == 30 and books["QQQX"].book_value == 4000
    assert books["AAA"].realized == pytest.approx(44.68)  # history kept
    (gap,) = ledger.gaps
    assert gap.symbol == "QQQX" and gap.missing_quantity == 10


def test_transactions_after_the_snapshot_roll_it_forward() -> None:
    later = Transaction(
        account="9999",
        trade_date=date(2027, 1, 5),
        settle_date=None,
        kind="sell",
        symbol="QQQX",
        description="QUANTUM SAMPLE ETF",
        quantity=-15,
        price=120,
        price_currency="USD",
        amount=2500,
        currency="CAD",
        activity="SELL",
        txn_id="later",
    )
    ledger = build_ledger("9999", [*_txns(), later], SNAPSHOT, _holdings())
    qqqx = next(b for b in ledger.positions if b.symbol == "QQQX")
    assert qqqx.quantity == 15 and qqqx.book_value == pytest.approx(2000)
    assert qqqx.realized == pytest.approx(500)


def test_selling_more_than_the_history_shows_is_flagged() -> None:
    sells = [t for t in _txns() if t.symbol == "AAA" and t.kind == "sell"]
    ledger = build_ledger("9999", [replace(sells[0], quantity=-50)])
    (closed,) = ledger.closed
    assert closed.symbol == "AAA" and closed.short


# -- API -------------------------------------------------------------------------------


@pytest.fixture
def client(tmp_path: Path, fake_provider: FakeProvider) -> Iterator[TestClient]:
    settings = Settings(
        data_dir=tmp_path / "data", broker_import_dir=tmp_path / "in", scheduler_enabled=False
    )
    with TestClient(create_app(settings, providers={"boc": fake_provider})) as test_client:
        yield test_client


def _upload(client: TestClient, path: Path) -> dict:
    response = client.post(
        "/api/portfolio/import", json={"name": path.name, "content": path.read_text()}
    )
    assert response.status_code == 200
    return response.json()


def test_empty_portfolio(client: TestClient) -> None:
    body = client.get("/api/portfolio").json()
    assert body["account"] is None and body["positions"] == []


def test_import_is_idempotent(client: TestClient) -> None:
    first = _upload(client, TXN_FILE)
    assert first["kind"] == "transactions" and first["rows"] == 13 and first["added"] == 13
    assert _upload(client, TXN_FILE)["duplicate"] is True
    # An overlapping export (same rows, different bytes) adds nothing new.
    overlap = client.post(
        "/api/portfolio/import",
        json={"name": TXN_FILE.name, "content": TXN_FILE.read_text() + "\n"},
    ).json()
    assert overlap["duplicate"] is False and overlap["rows"] == 13 and overlap["added"] == 0
    assert len(client.get("/api/portfolio/transactions").json()) == 13
    assert len(client.get("/api/portfolio/imports").json()) == 2


def test_import_archives_the_original(client: TestClient, tmp_path: Path) -> None:
    _upload(client, TXN_FILE)
    archived = list((tmp_path / "data" / "imports").iterdir())
    assert len(archived) == 1 and archived[0].read_text() == TXN_FILE.read_text()


def test_bad_file_reports_an_error(client: TestClient) -> None:
    body = client.post(
        "/api/portfolio/import", json={"name": "notes_1234_01012026.csv", "content": "a,b\n"}
    ).json()
    assert body["error"] and body["added"] == 0


def test_portfolio_uses_snapshot_prices_until_quotes_exist(client: TestClient) -> None:
    _upload(client, TXN_FILE)
    _upload(client, HOLD_FILE)
    body = client.get("/api/portfolio").json()
    assert body["account"]["account"] == "9999" and body["snapshot_date"] == "2026-12-31"
    pos = {p["symbol"]: p for p in body["positions"]}
    assert pos["AAA"]["price_source"] == "snapshot" and pos["AAA"]["market_value"] == 520
    assert pos["AAA"]["quote_symbol"] == "AAA.TO"
    # The holdings file says CAD, but the transactions show QQQX trades in USD.
    qqqx = pos["QQQX"]
    assert qqqx["price_currency"] == "USD" and qqqx["quote_symbol"] == "QQQX"
    assert qqqx["fx"] == pytest.approx(1.4) and qqqx["market_value"] == pytest.approx(4620)
    assert qqqx["gap_quantity"] == 10
    assert body["gaps"][0]["symbol"] == "QQQX"
    assert body["totals"]["market_value"] == pytest.approx(520 + 5050 + 4620)
    assert body["totals"]["realized"] == pytest.approx(44.68)


def test_portfolio_prefers_stored_quotes_and_fx(client: TestClient) -> None:
    _upload(client, TXN_FILE)
    _upload(client, HOLD_FILE)
    store = client.app.state.store  # type: ignore[attr-defined]
    now = datetime.now(UTC)
    store.add_series(
        SeriesDef("EQ:QQQX", "yfinance", "QQQX", "Quantum", kind="bars", currency="USD")
    )
    store.save(
        "EQ:QQQX",
        FetchedSeries(
            bars=[
                Bar(date(2027, 1, 4), 1, 1, 1, 100, 100),
                Bar(date(2027, 1, 5), 1, 1, 1, 110, 110),
            ]
        ),
        "test",
        now,
    )
    fx = FetchedSeries(observations=[Observation(date(2027, 1, 5), 1.5)])
    store.save("FX:USDCAD", fx, "test", now)
    positions = client.get("/api/portfolio").json()["positions"]
    qqqx = next(p for p in positions if p["symbol"] == "QQQX")
    assert qqqx["price_source"] == "quote" and qqqx["price"] == 110
    assert qqqx["fx"] == 1.5 and qqqx["market_value"] == pytest.approx(30 * 110 * 1.5)
    assert qqqx["day_change"] == pytest.approx(30 * 10 * 1.5)


def test_symbol_override_survives_reimport(client: TestClient) -> None:
    _upload(client, TXN_FILE)
    put = client.put(
        "/api/portfolio/symbols/AAA", json={"quote_symbol": "aaa.ne", "price_currency": "cad"}
    ).json()
    assert put["quote_symbol"] == "AAA.NE" and put["price_currency"] == "CAD" and put["edited"]
    _upload(client, HOLD_FILE)
    symbols = {s["symbol"]: s for s in client.get("/api/portfolio/symbols").json()}
    assert symbols["AAA"]["quote_symbol"] == "AAA.NE"


def test_account_can_be_named(client: TestClient) -> None:
    _upload(client, TXN_FILE)
    account = client.put(
        "/api/portfolio/accounts/9999", json={"name": "Retirement", "type": "RRSP"}
    ).json()
    assert account == {"account": "9999", "name": "Retirement", "type": "RRSP", "currency": "CAD"}
    assert client.put("/api/portfolio/accounts/0000", json={"name": "x"}).status_code == 404


def test_import_folder(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "in"
    folder.mkdir()
    for f in (TXN_FILE, HOLD_FILE):
        (folder / f.name).write_bytes(f.read_bytes())
    results = client.post("/api/portfolio/import-folder").json()
    # Transactions first, then the holdings snapshot.
    assert [r["kind"] for r in results] == ["transactions", "holdings"]
    assert client.post("/api/portfolio/import-folder").json()[0]["duplicate"] is True
