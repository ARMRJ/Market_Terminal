"""Performance: hand-worked cases with made-up data."""

from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.models import (
    Bar,
    CorporateAction,
    FetchedSeries,
    Observation,
    SeriesDef,
)
from market_terminal.portfolio.benchmark import Component, Prices, benchmark_levels, check
from market_terminal.portfolio.csv_export import record_units
from market_terminal.portfolio.history import ACCOUNT, History, Quotes, build_history
from market_terminal.portfolio.ledger import build_ledger
from market_terminal.portfolio.market import Rates, market
from market_terminal.portfolio.models import Holding, Transaction, TxnKind
from market_terminal.portfolio.performance import (
    Level,
    annualize,
    contributions,
    growth,
    money_weighted,
    monthly,
    months_before,
    period_result,
    same_deposits,
    worst_drawdown,
    yearly,
)
from market_terminal.portfolio.price_checks import price_problems, trade_problems
from market_terminal.portfolio.splits import factor, on_todays_basis
from market_terminal.store import SeriesStore
from tests.conftest import FakeProvider


def d(day: int, month: int = 6) -> date:
    return date(2026, month, day)


def txn(
    day: date,
    kind: TxnKind,
    amount: float,
    symbol: str | None = None,
    quantity: float = 0,
    price: float | None = None,
    currency: str = "CAD",
    description: str = "",
) -> Transaction:
    return Transaction(
        account="9999",
        trade_date=day,
        settle_date=None,
        kind=kind,
        symbol=symbol,
        description=description,
        quantity=quantity,
        price=price,
        price_currency=currency,
        amount=amount,
        currency="CAD",
        activity=kind,
        txn_id=f"{day}-{kind}-{symbol}-{amount}-{quantity}",
    )


def points(*rows: tuple[date, float]) -> list[Observation]:
    return [Observation(day, value) for day, value in rows]


def total(history: History) -> float:
    return growth(history.days)[-1].value / 100 - 1


def assert_adds_up(history: History) -> None:
    """Every day: value = previous value + deposits - withdrawals + gains. And over the whole
    period the contributions add up to the return."""
    previous = 0.0
    for day in history.days:
        gained = sum(g.total for g in day.gains.values())
        assert day.value == pytest.approx(previous + day.deposits - day.withdrawals + gained)
        previous = day.value
    parts = contributions(history.days, history.days[0].date - timedelta(days=1))
    assert sum(p.contribution for p in parts) == pytest.approx(total(history))


# -- daily history ---------------------------------------------------------------------


def test_without_deposits_the_return_is_end_over_start() -> None:
    history = build_history(
        [txn(d(1), "deposit", 1000), txn(d(1), "buy", -1000, "AAA", 10, 100)],
        {"AAA": Quotes(points((d(1), 100), (d(2), 110), (d(3), 99)))},
        d(3),
    )
    assert [x.value for x in history.days] == [1000, 1100, 990]
    assert total(history) == pytest.approx(-0.01)
    assert_adds_up(history)


def test_a_deposit_does_not_look_like_a_gain() -> None:
    """The case the plan's first formula got wrong: the account doubles by a deposit on a day
    the market gains 2%. The return is 2%, not 4%."""
    history = build_history(
        [
            txn(d(1), "deposit", 10_000),
            txn(d(1), "buy", -10_000, "AAA", 100, 100),
            txn(d(2), "deposit", 10_000),
            txn(d(2), "buy", -10_000, "AAA", 100, 100),
        ],
        {"AAA": Quotes(points((d(1), 100), (d(2), 102)))},
        d(2),
    )
    assert history.days[-1].value == 20_400
    assert total(history) == pytest.approx(0.02)
    assert_adds_up(history)


def test_withdrawals_are_not_losses() -> None:
    history = build_history([txn(d(1), "deposit", 1000), txn(d(2), "withdrawal", -400)], {}, d(2))
    assert history.days[-1].value == 600 and total(history) == 0


def test_a_dividend_counts_from_its_ex_date() -> None:
    """The price drops by the dividend on the ex-date and the cash comes later: no dip."""
    history = build_history(
        [
            txn(d(1), "deposit", 1000),
            txn(d(1), "buy", -1000, "AAA", 10, 100),
            txn(d(4), "distribution", 20, "AAA"),
        ],
        {
            "AAA": Quotes(
                points((d(1), 100), (d(2), 98), (d(3), 98), (d(4), 98)), payouts={d(2): 2.0}
            )
        },
        d(4),
    )
    assert [x.value for x in history.days] == [1000, 1000, 1000, 1000]
    assert [x.cash for x in history.days] == [0, 0, 0, 20]
    gain = contributions(history.days, d(1))[0].gain
    assert gain.price == -20 and gain.income == 20
    assert_adds_up(history)


def test_the_paid_amount_replaces_the_announced_one() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 1000),
            txn(d(1), "buy", -1000, "AAA", 10, 100),
            txn(d(3), "distribution", 17, "AAA"),
        ],
        {"AAA": Quotes(points((d(1), 100), (d(2), 98), (d(3), 98)), payouts={d(2): 2.0})},
        d(3),
    )
    assert history.days[-1].value == 997
    assert_adds_up(history)


def test_a_dividend_that_is_never_paid_is_taken_back() -> None:
    late = d(20, 9)
    history = build_history(
        [
            txn(d(1), "deposit", 1000),
            txn(d(1), "buy", -1000, "AAA", 10, 100),
            txn(late, "fee", -1),
        ],
        {"AAA": Quotes(points((d(1), 100), (d(2), 100), (late, 100)), payouts={d(2): 2.0})},
        late,
    )
    assert history.unpaid == [("AAA", d(2))]
    assert history.days[1].value == 1020 and history.days[-1].value == 999
    assert_adds_up(history)


def test_a_reinvested_dividend_adds_units_and_no_outside_money() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 5000),
            txn(d(1), "buy", -5000, "MMF", 100, 50),
            txn(d(2), "distribution", 50, "MMF"),
            txn(d(2), "reinvest", -50, "MMF", 1, 50),
        ],
        {"MMF": Quotes(points((d(1), 50), (d(2), 50)))},
        d(2),
    )
    assert history.days[-1].value == 5050 and history.days[-1].cash == 0
    assert history.units_on("MMF", d(2)) == 101
    assert total(history) == pytest.approx(0.01)
    assert_adds_up(history)


def test_a_foreign_holding_splits_price_from_currency() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 1400),
            txn(d(1), "buy", -1400, "QQQX", 10, 100, "USD"),
        ],
        {"QQQX": Quotes(points((d(1), 100), (d(2), 110)), fx=points((d(1), 1.40), (d(2), 1.50)))},
        d(2),
    )
    gain = contributions(history.days, d(1))[0].gain
    assert gain.price == pytest.approx(10 * 10 * 1.4)
    assert gain.currency == pytest.approx(10 * 110 * 0.1)
    assert history.days[-1].value == pytest.approx(1650)
    assert_adds_up(history)


def test_commission_fees_and_a_holding_sold_completely() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 1100),
            txn(d(1), "buy", -1010, "AAA", 10, 100),
            txn(d(2), "sell", 1190, "AAA", -10, 120),
            txn(d(3), "fee", -5),
        ],
        {"AAA": Quotes(points((d(1), 100), (d(2), 118), (d(3), 500)))},
        d(3),
    )
    assert [x.value for x in history.days] == [1090, 1280, 1275]
    rows = {c.symbol: c.gain.total for c in contributions(history.days, d(31, 5))}
    assert rows == {"AAA": pytest.approx(180), ACCOUNT: pytest.approx(-5)}
    assert_adds_up(history)


def test_holidays_carry_the_last_price() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 2000),
            txn(d(1), "buy", -1000, "AAA", 10, 100),
            txn(d(1), "buy", -1000, "BBB", 10, 100),
        ],
        {
            "AAA": Quotes(points((d(1), 100), (d(3), 110))),
            "BBB": Quotes(points((d(1), 100), (d(2), 120), (d(3), 120))),
        },
        d(3),
    )
    assert [x.value for x in history.days] == [2000, 2200, 2300]


def test_without_market_prices_trades_set_the_value() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 1000),
            txn(d(1), "buy", -1000, "GONE", 10, 100),
            txn(d(9), "sell", 1200, "GONE", -10, 120),
        ],
        {},
        d(9),
    )
    assert history.estimated == ["GONE"]
    assert [x.value for x in history.days] == [1000, 1200]
    assert_adds_up(history)


def test_market_prices_that_start_late_take_over_from_the_trade_price() -> None:
    history = build_history(
        [txn(d(1), "deposit", 1000), txn(d(1), "buy", -1000, "AAA", 10, 100)],
        {
            "AAA": Quotes(points((d(5), 104), (d(6), 105))),
            "BBB": Quotes(points((d(2), 1))),
        },
        d(6),
    )
    # The gap between the two lands on the first market day, once.
    assert [x.value for x in history.days] == [1000, 1040, 1050]
    assert history.estimated == ["AAA"]
    assert_adds_up(history)


def test_a_sale_listed_before_the_buy_of_the_same_day() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 2000),
            txn(d(2), "sell", 1010, "AAA", -10, 101),
            txn(d(2), "buy", -1000, "AAA", 10, 100),
        ],
        {},
        d(2),
    )
    assert history.oversold == {} and history.days[-1].value == 2010


def test_a_deposit_that_arrives_after_the_purchase_it_pays_for() -> None:
    history = build_history(
        [txn(d(1), "buy", -1000, "AAA", 10, 100), txn(d(3), "deposit", 1500)],
        {"AAA": Quotes(points((d(1), 100.5), (d(2), 102), (d(3), 102)))},
        d(3),
    )
    # Only the part that paid for it is moved back.
    assert [x.deposits for x in history.days] == [1000, 0, 500]
    assert [x.value for x in history.days] == [1005, 1020, 1520]
    assert total(history) == pytest.approx(0.02)
    assert_adds_up(history)


def test_a_fee_just_before_the_first_deposit_is_not_a_total_loss() -> None:
    history = build_history([txn(d(1), "fee", -5), txn(d(3), "deposit", 1000)], {}, d(3))
    assert total(history) == 0 and history.days[-1].value == 995
    assert_adds_up(history)


def test_a_deposit_only_moves_back_for_what_it_pays() -> None:
    def moved(*rows: Transaction) -> list[float]:
        return [x.deposits for x in build_history(rows, {}, d(8)).days]

    opening = [txn(d(1), "deposit", 1000), txn(d(1), "buy", -1000, "AAA", 10, 100)]
    fee = txn(d(2), "fee", -5)
    # A small fee takes 5 of a large deposit, not all of it.
    assert moved(*opening, fee, txn(d(5), "deposit", 90000)) == [1000, 5, 89995]
    # A sale paid for the purchase first: the deposit is unrelated.
    assert moved(
        *opening,
        txn(d(2), "buy", -500, "BBB", 5, 100),
        txn(d(3), "sell", 500, "AAA", -5, 100),
        txn(d(5), "deposit", 90000),
    ) == [1000, 0, 0, 90000]
    # An old small shortfall doesn't stop a deposit from reaching a recent purchase.
    assert moved(
        *opening, fee, txn(d(5), "buy", -5000, "BBB", 50, 100), txn(d(8), "deposit", 5005)
    ) == [1000, 0, 5000, 5]


def test_a_correction_does_not_settle_another_dividend() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 1000),
            txn(d(1), "buy", -1000, "AAA", 10, 100),
            txn(d(3), "distribution", -20, "AAA"),
        ],
        {"AAA": Quotes(points((d(1), 100), (d(2), 98), (d(3), 98)), payouts={d(2): 2.0})},
        d(3),
    )
    assert history.days[-1].value == 980


def test_a_shortfall_too_old_for_settling_is_left_visible() -> None:
    history = build_history(
        [txn(d(1), "buy", -1000, "AAA", 10, 100), txn(d(9), "deposit", 1000)], {}, d(9)
    )
    assert history.days[0].cash == -1000 and history.days[-1].deposits == 1000


def test_a_deposit_reversed_the_same_day_does_not_dilute_the_return() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 1000),
            txn(d(1), "buy", -1000, "AAA", 10, 100),
            txn(d(3), "deposit", 99000),
            txn(d(3), "deposit", -99000),
        ],
        {"AAA": Quotes(points((d(1), 100), (d(3), 110)))},
        d(3),
    )
    assert total(history) == pytest.approx(0.10)
    assert_adds_up(history)


def test_free_units_count_when_their_first_price_arrives() -> None:
    history = build_history(
        [txn(d(1), "deposit", 1000), txn(d(2), "stock_dividend", 0, "NEW", 10)],
        {"NEW": Quotes(points((d(3), 20)))},
        d(3),
    )
    assert history.days[-1].value == 1200 and history.days[-1].gains["NEW"].income == 200
    assert_adds_up(history)


def _monthly_payer(describe: bool) -> History:
    """10 units, 0.50 a unit every 30 days, paid 7 days later. The third is never paid."""
    first = date(2025, 1, 10)
    ex_dates = [first + timedelta(days=30 * n) for n in range(12)]
    rows = [txn(first, "deposit", 1000), txn(first, "buy", -1000, "AAA", 10, 100)]
    for n, ex in enumerate(ex_dates[1:], start=1):
        text = f"DIST ON 10 SHS REC {ex:%m/%d/%y} PAY" if describe else ""
        if n != 3:
            rows.append(txn(ex + timedelta(days=7), "distribution", 5, "AAA", description=text))
    end = ex_dates[-1] + timedelta(days=7)
    closes = [Observation(first + timedelta(days=n), 100) for n in range((end - first).days + 1)]
    quotes = Quotes(closes, payouts={ex: 0.5 for ex in ex_dates[1:]})
    return build_history(rows, {"AAA": quotes}, end)


@pytest.mark.parametrize("describe", [True, False])
def test_a_skipped_dividend_is_not_mistaken_for_the_next_ones(describe: bool) -> None:
    history = _monthly_payer(describe)
    assert history.unpaid == [("AAA", date(2025, 4, 10))]
    assert history.days[-1].value == 1000 + 10 * 5
    assert_adds_up(history)


def test_units_received_for_a_dividend_replace_the_announced_cash() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 1000),
            txn(d(1), "buy", -1000, "AAA", 10, 100),
            txn(d(8), "reinvest", 0, "AAA", 0.2, 98),
        ],
        {"AAA": Quotes(points((d(1), 100), (d(2), 98), (d(8), 98)), payouts={d(2): 2.0})},
        d(8),
    )
    assert history.days[-1].value == pytest.approx(10.2 * 98)
    assert_adds_up(history)


def test_selling_more_than_held_is_reported() -> None:
    history = build_history(
        [txn(d(1), "deposit", 10), txn(d(2), "sell", 100, "AAA", -1, 100)], {}, d(2)
    )
    assert history.oversold == {"AAA": d(2)}


# -- splits ----------------------------------------------------------------------------

TWO_FOR_ONE = [CorporateAction(d(3), "split", 2.0)]


def _units(raw: list[Transaction]) -> float:
    return sum(t.quantity for t in on_todays_basis(raw, {"AAA": TWO_FOR_ONE})[0])


def test_a_split_changes_units_but_not_value() -> None:
    raw = [
        txn(d(1), "deposit", 1000),
        txn(d(1), "buy", -1000, "AAA", 10, 100),
        txn(d(4), "sell", 510, "AAA", -10, 51),
    ]
    txns, _ = on_todays_basis(raw, {"AAA": TWO_FOR_ONE})
    assert [t.quantity for t in txns] == [0, 20, -10] and txns[1].price == 50
    # Stored closes are already split-adjusted: 100 before the split is stored as 50.
    history = build_history(
        txns, {"AAA": Quotes(points((d(1), 50), (d(2), 50), (d(3), 50), (d(4), 51)))}, d(4)
    )
    assert [x.value for x in history.days] == [1000, 1000, 1000, 1020]
    assert_adds_up(history)


def test_the_brokers_own_split_row_is_not_counted_twice() -> None:
    raw = [
        txn(d(1), "buy", -1000, "AAA", 10, 100),
        txn(d(5), "stock_dividend", 0, "AAA", 10),
    ]
    assert _units(raw) == 20
    # Free units that don't match the split are kept.
    bonus = [raw[0], txn(d(5), "stock_dividend", 0, "AAA", 3)]
    assert _units(bonus) == 23


def test_a_trade_between_the_split_and_the_brokers_row() -> None:
    raw = [
        txn(d(1), "buy", -1000, "AAA", 10, 100),
        txn(d(3), "buy", -250, "AAA", 5, 50),
        txn(d(5), "stock_dividend", 0, "AAA", 10),
    ]
    assert _units(raw) == 25


def test_the_broker_may_record_the_split_early() -> None:
    raw = [
        txn(d(1), "buy", -1000, "AAA", 10, 100),
        txn(d(2), "stock_dividend", 0, "AAA", 10),
        txn(d(4), "sell", 1000, "AAA", -20, 50),
    ]
    assert _units(raw) == 0


def test_a_fraction_settled_in_cash_leaves_no_units_behind() -> None:
    splits = {"AAA": [CorporateAction(d(3), "split", 1.5)]}
    raw = [
        txn(d(1), "buy", -1500, "AAA", 15, 100),
        txn(d(5), "stock_dividend", 0, "AAA", 7),
        txn(d(8), "sell", 1466, "AAA", -22, 66.67),
    ]
    txns, _ = on_todays_basis(raw, splits)
    assert sum(t.quantity for t in txns) == pytest.approx(0)
    ledger = build_ledger("9999", txns)
    assert ledger.positions == [] and not ledger.closed[0].short


def test_two_splits_each_with_a_row() -> None:
    splits = {"AAA": [CorporateAction(d(20), "split", 3.0), *TWO_FOR_ONE]}
    raw = [
        txn(d(1), "buy", -1000, "AAA", 10, 100),
        txn(d(4), "stock_dividend", 0, "AAA", 10),
        txn(d(22), "stock_dividend", 0, "AAA", 40),
    ]
    txns, _ = on_todays_basis(raw, splits)
    assert sum(t.quantity for t in txns) == 60


@pytest.mark.parametrize(
    ("as_of", "units", "row_on"),
    [
        (d(2), 100, d(5)),  # before the split
        (d(4), 100, d(5)),  # after the ex-date, but the broker hadn't recorded it yet
        (d(6), 200, d(5)),  # after both
        (d(2), 200, d(1)),  # recorded early: the snapshot has it before the ex-date
    ],
)
def test_a_snapshot_near_a_split_with_part_of_the_history_missing(
    as_of: date, units: float, row_on: date
) -> None:
    """Only 50 of the 100 units are in the history; the snapshot knows better."""
    raw = [
        txn(date(2026, 5, 1), "buy", -5000, "AAA", 50, 100),
        txn(row_on, "stock_dividend", 0, "AAA", 100),
    ]
    held = [Holding("AAA", "Acme", "Equity", "CAD", units, 100, 10000, 100, 10000)]
    txns, holdings = on_todays_basis(raw, {"AAA": TWO_FOR_ONE}, as_of, held)
    (position,) = build_ledger("9999", txns, as_of, holdings).positions
    assert position.quantity == 200


def test_a_trade_on_the_day_of_an_early_split_row() -> None:
    raw = [
        txn(d(1), "buy", -1000, "AAA", 10, 100),
        txn(d(2), "buy", -500, "AAA", 5, 100),
        txn(d(2), "stock_dividend", 0, "AAA", 15),
    ]
    assert _units(raw) == 30


def test_a_snapshot_between_the_split_and_its_row_with_a_trade_since() -> None:
    """120 = 100 old units and 20 new ones: only the old ones double."""
    raw = [
        txn(d(1), "buy", -10000, "AAA", 100, 100),
        txn(d(3), "buy", -1000, "AAA", 20, 50),
        txn(d(5), "stock_dividend", 0, "AAA", 100),
    ]
    held = [Holding("AAA", "Acme", "Equity", "CAD", 120, 91.67, 11000, 50, 6000)]
    txns, holdings = on_todays_basis(raw, {"AAA": TWO_FOR_ONE}, d(4), held)
    assert holdings[0].quantity == 220 and holdings[0].market_price == 50
    ledger = build_ledger("9999", txns, d(4), holdings)
    assert ledger.positions[0].quantity == 220 and ledger.gaps == []


@pytest.mark.parametrize(("as_of", "units", "row_on"), [(d(4), 15, d(5)), (d(2), 1, d(1))])
def test_a_reverse_split_recorded_by_the_broker(as_of: date, units: float, row_on: date) -> None:
    splits = {"AAA": [CorporateAction(d(3), "split", 0.1)]}
    raw = [
        txn(date(2026, 5, 1), "buy", -150, "AAA", 15, 10),
        txn(row_on, "stock_dividend", 0, "AAA", -14),  # 1.5, of which half a unit in cash
    ]
    held = [Holding("AAA", "Acme", "Equity", "CAD", units, 10, 150, 100, 150)]
    assert build_ledger("9999", on_todays_basis(raw, splits)[0]).positions[0].quantity == 1
    txns, holdings = on_todays_basis(raw, splits, as_of, held)
    ledger = build_ledger("9999", txns, as_of, holdings)
    assert ledger.positions[0].quantity == 1 and ledger.gaps == []


def test_selling_everything_before_the_brokers_split_row_closes_the_book() -> None:
    raw = [
        txn(d(1), "buy", -150, "AAA", 15, 10),
        txn(d(3), "sell", 220, "AAA", -22, 10),
        txn(d(5), "stock_dividend", 0, "AAA", 7),
    ]
    txns, _ = on_todays_basis(raw, {"AAA": [CorporateAction(d(3), "split", 1.5)]})
    (closed,) = build_ledger("9999", txns).closed
    assert closed.realized == pytest.approx(70) and closed.book_value == 0


def test_split_factor_counts_only_later_splits() -> None:
    assert factor(TWO_FOR_ONE, d(2)) == 2 and factor(TWO_FOR_ONE, d(3)) == 1
    h = Holding("AAA", "Acme", "Equity", "CAD", 10, 100, 1000, 110, 1100)
    _, (after,) = on_todays_basis([], {"AAA": TWO_FOR_ONE}, d(2), [h])
    assert (after.quantity, after.avg_cost, after.book_value) == (20, 50, 1000)


# -- returns ---------------------------------------------------------------------------


def test_annualizing() -> None:
    assert annualize(0.05, 200) == 0.05  # never under a year
    assert annualize(0.21, 730) == pytest.approx(0.10)


def test_months_before_keeps_to_the_calendar() -> None:
    assert months_before(date(2026, 3, 31), 1) == date(2026, 2, 28)
    assert months_before(date(2026, 1, 15), 12) == date(2025, 1, 15)


def test_money_weighted_return() -> None:
    start, end = date(2025, 1, 1), date(2026, 1, 1)
    assert money_weighted(100, [], 110, start, end) == pytest.approx(0.10)
    # 100 for a year and 100 for half a year, both growing at 10% a year. A deposit counts from
    # the start of its day.
    half = start + timedelta(days=182)
    share = ((end - half).days + 1) / 365
    assert money_weighted(100, [(half, 100)], 110 + 100 * 1.1**share, start, end) == pytest.approx(
        0.10
    )
    assert money_weighted(0, [], 5, start, end) is None


def test_money_weighted_differs_when_a_deposit_is_badly_timed() -> None:
    """Up 50% on little money, then down 20% on a lot of it."""
    history = build_history(
        [
            txn(d(1), "deposit", 100),
            txn(d(1), "buy", -100, "AAA", 1, 100),
            txn(d(11), "deposit", 1500),
            txn(d(11), "buy", -1500, "AAA", 10, 150),
        ],
        {"AAA": Quotes(points((d(1), 100), (d(10), 150), (d(11), 150), (d(21), 120)))},
        d(21),
    )
    levels = growth(history.days)
    r = period_result("START", history.days, levels, [])
    assert r and r.portfolio == pytest.approx(0.20)
    assert r.money_weighted is not None and r.money_weighted < -0.2
    assert r.net_deposits == 1600 and r.end_value == 1320


def test_with_one_first_day_deposit_both_returns_are_the_same() -> None:
    for days in (1, 2, 30):
        history = build_history(
            [txn(d(1), "deposit", 1000), txn(d(1), "buy", -1000, "AAA", 10, 100)],
            {"AAA": Quotes(points((d(1), 100 if days > 1 else 110), (d(days), 110)))},
            d(days),
        )
        r = period_result("START", history.days, growth(history.days), [])
        assert r and r.portfolio == pytest.approx(0.10)
        assert r.money_weighted == pytest.approx(0.10)


def test_a_holding_back_at_its_first_price_still_explains_the_return() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 1000),
            txn(d(1), "buy", -1000, "AAA", 10, 100),
            txn(d(3), "deposit", 9000),
        ],
        {"AAA": Quotes(points((d(1), 100), (d(2), 90), (d(3), 100)))},
        d(3),
    )
    assert total(history) == pytest.approx(0.9 * 10000 / 9900 - 1)
    assert_adds_up(history)


def test_an_emptied_account_restarts_with_the_next_deposit() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 1500),
            txn(d(5), "withdrawal", -1495),
            txn(d(6), "fee", -5),
            txn(d(10, 7), "deposit", 500),
            txn(d(20, 8), "interest", 5),
        ],
        {},
        d(20, 8),
    )
    levels = growth(history.days)
    assert levels[-1].value == pytest.approx(101)
    month = period_result("1M", history.days, levels, [])
    assert month is not None and monthly(levels, [])[-1].portfolio == pytest.approx(0.01)
    assert_adds_up(history)


def test_a_fee_larger_than_what_is_left_empties_the_account() -> None:
    history = build_history(
        [
            txn(d(1), "deposit", 20),
            txn(d(10), "fee", -25),
            txn(d(20), "deposit", 1000),
            txn(d(20), "buy", -990, "AAA", 9.9, 100),
        ],
        {"AAA": Quotes(points((d(20), 100), (d(21), 110)))},
        d(21),
    )
    levels = growth(history.days)
    assert min(x.value for x in levels) == 100
    assert levels[-1].value == pytest.approx(100 * 1094 / 995)
    assert_adds_up(history)


def test_the_same_deposits_in_the_benchmark() -> None:
    history = build_history([txn(d(1), "deposit", 100), txn(d(3), "deposit", 100)], {}, d(3))
    bench = [Level(d(31, 5), 100), Level(d(1), 110), Level(d(3), 121)]
    same = same_deposits(0, history.days, bench, d(31, 5))
    assert same and same.end_value == pytest.approx(100 * 1.21 + 100 * 1.1)
    assert same_deposits(0, history.days, bench[1:], d(31, 5)) is None


def test_drawdown_uses_growth_not_value() -> None:
    assert worst_drawdown([Level(d(1), v) for v in (100, 120, 90, 130, 117)]) == -0.25
    assert worst_drawdown([]) == 0


def test_a_period_longer_than_the_history_is_left_out() -> None:
    history = build_history([txn(d(1), "deposit", 100), txn(d(20), "fee", -1)], {}, d(20))
    levels = growth(history.days)
    assert period_result("1M", history.days, levels, []) is None
    assert period_result("START", history.days, levels, []) is not None


def test_months_link_to_the_total() -> None:
    levels = [
        Level(date(2025, 11, 14), 100),
        Level(date(2025, 11, 28), 102),
        Level(date(2025, 12, 31), 104),
        Level(date(2026, 1, 15), 110),
    ]
    months = monthly(levels, levels[1:])
    assert [(m.month, m.partial) for m in months] == [(11, True), (12, False), (1, True)]
    assert months[0].benchmark is None and months[1].benchmark == pytest.approx(104 / 102 - 1)
    years = yearly(months)
    assert (1 + years[2025][0]) * (1 + years[2026][0]) == pytest.approx(1.10)
    assert years[2025][1] is None and years[2026][1] == pytest.approx(110 / 104 - 1)


# -- benchmark -------------------------------------------------------------------------


def test_one_etf_benchmark_is_that_etf_in_account_currency() -> None:
    levels = benchmark_levels(
        [
            (
                Component("SPY", 100),
                Prices(points((d(1), 100), (d(2), 110)), points((d(1), 1.4), (d(2), 1.5))),
            )
        ],
        "monthly",
        [d(1), d(2)],
    )
    assert levels[-1].value == pytest.approx(110 * 1.5 / 140 * 100)


def test_weights_are_reset_at_the_month_end() -> None:
    rows_a = points((d(1), 100), (d(30), 200), (d(1, 7), 400))
    rows_b = points((d(1), 100), (d(30), 100), (d(1, 7), 100))
    parts = [(Component("A", 50), Prices(rows_a)), (Component("B", 50), Prices(rows_b))]
    dates = [d(1), d(30), d(1, 7)]
    # 100 -> 150; reset to 75 + 75; A doubles -> 225. Without a reset: 100 + 50 -> 250.
    assert [x.value for x in benchmark_levels(parts, "monthly", dates)] == [100, 150, 225]
    assert [x.value for x in benchmark_levels(parts, "yearly", dates)] == [100, 150, 250]


def test_a_benchmark_starts_when_all_its_parts_have_prices() -> None:
    parts = [
        (Component("A", 50), Prices(points((d(1), 1), (d(3), 1)))),
        (Component("B", 50), Prices(points((d(2), 1), (d(3), 1)))),
    ]
    assert benchmark_levels(parts, "monthly", [d(1), d(2), d(3)])[0].date == d(2)
    empty = [parts[0], (Component("C", 50), Prices([]))]
    assert benchmark_levels(empty, "monthly", [d(1)]) == []


def test_weights_that_add_to_almost_100_do_not_drift() -> None:
    parts = [Component(str(n), 14.285) for n in range(7)]
    assert check(parts) is None
    dates = [date(2023, 1, 1) + timedelta(days=30 * n) for n in range(37)]
    flat = Prices([Observation(dates[0], 10)])
    levels = benchmark_levels([(p, flat) for p in parts], "monthly", dates)
    assert levels[-1].value == pytest.approx(100)


def test_benchmark_weights_are_checked() -> None:
    assert check([Component(s, 33.33) for s in "ABC"]) is None
    assert check([Component("A", float("nan"))]) and check([Component("", 100)])
    assert check([Component("A", 60), Component("B", 40)]) is None
    assert "90%" in (check([Component("A", 90)]) or "")
    assert check([]) and check([Component("A", 50), Component("A", 50)])
    assert check([Component("A", 110), Component("B", -10)])


# -- price checks ----------------------------------------------------------------------


def bar(day: date, close: float) -> Bar:
    return Bar(day, close, close, close, close, close)


def test_price_problems() -> None:
    good = [bar(d(1) + timedelta(days=n), 100 + n) for n in range(20)]
    assert price_problems(good, d(1), d(20)) == []
    assert price_problems([], d(1), d(2)) == ["no market prices"]
    assert "before" in price_problems(good[12:], d(1), d(20))[0]
    assert "after" in price_problems(good[:5], d(1), d(20))[0]
    assert "between" in price_problems(good[:3] + good[13:], d(1), d(20))[0]
    spiked = [*good[:5], bar(good[5].date, 300), *good[6:]]
    assert "one-day jump" in price_problems(spiked, d(1), d(20))[0]


def test_a_trade_far_from_the_market_points_at_the_ticker() -> None:
    trade = txn(d(1), "buy", -1000, "AAA", 10, 100)
    assert trade_problems([trade], [bar(d(1), 101)], "CAD") == []
    assert "check the ticker" in trade_problems([trade], [bar(d(1), 55)], "CAD")[0]
    assert "USD" in trade_problems([trade], [bar(d(1), 100)], "USD")[0]


def test_record_units_are_read_from_the_description() -> None:
    row = "ACME ETF DIST ON 1,030 SHS REC 11/25/26 PAY 11/30/26"
    assert record_units(row) == (1030, date(2026, 11, 25))
    assert record_units("CONTRIBUTION") is None


# -- report and API --------------------------------------------------------------------

HEADER = (
    "Description,Symbol,Transaction date,Settlement date,Account Currency,Activity,Quantity,"
    "Currency of Price,Price,Settlement amount\n"
)
ROWS = (
    "ACME ETF DIST ON 10 SHS REC 06/03/26 PAY 06/05/26,AAA,2026-06-05,2026-06-05,CAD,"
    "Stock dividend,0,CAD,0,10\n"
    "ACME ETF,AAA,2026-06-01,2026-06-02,CAD,BUY,10,CAD,100,-1000\n"
    "CONTRIBUTION,,2026-06-01,2026-06-01,CAD,Deposit,0,CAD,0,1500\n"
)
HOLDINGS = (
    "Security name,Symbol,Asset class,Currency,Quantity,Average cost ($),Market price ($),"
    "Book value ($),Market value ($)\n"
)


@pytest.fixture
def client(tmp_path: Path, fake_provider: FakeProvider) -> Iterator[TestClient]:
    settings = Settings(data_dir=tmp_path / "data", scheduler_enabled=False)
    with TestClient(create_app(settings, providers={"boc": fake_provider})) as test_client:
        yield test_client


def _store(client: TestClient) -> SeriesStore:
    return client.app.state.store  # type: ignore[attr-defined]


def _import(client: TestClient, name: str, content: str) -> None:
    body = client.post("/api/portfolio/import", json={"name": name, "content": content}).json()
    assert body["error"] is None


def _prices(
    client: TestClient,
    ticker: str,
    rows: list[tuple[date, float]],
    actions: list[CorporateAction] | None = None,
) -> None:
    store = _store(client)
    sid = f"ETF:{ticker}"
    store.add_series(SeriesDef(sid, "yfinance", ticker, ticker, kind="bars", currency="CAD"))
    fetched = FetchedSeries(bars=[bar(*r) for r in rows], actions=actions or [])
    store.save(sid, fetched, "test", datetime.now(UTC))


def _ready(client: TestClient) -> None:
    _import(client, "transaction_history_9999_30062026.csv", HEADER + ROWS)
    _prices(
        client,
        "AAA.TO",
        [(d(1), 100), (d(2), 99), (d(3), 99), (d(5), 101), (d(8), 110)],
        [CorporateAction(d(2), "dividend", 1.0)],
    )
    _prices(client, "XEQT.TO", [(d(29, 5), 50), (d(1), 50), (d(8), 55)])


def test_performance_page(client: TestClient) -> None:
    _ready(client)
    body = client.get(
        "/api/portfolio/performance", params={"benchmark": "All equity (XEQT)"}
    ).json()
    assert body["blocked"] == [] and body["notes"] == []
    assert (body["checks_passed"], body["checks"]) == (1, 1)
    assert body["end"] == "2026-06-08" and body["end_reason"] is None
    (period,) = body["periods"]
    assert period["period"] == "START" and period["annualized"] is False
    assert period["portfolio"] == pytest.approx((1610 / 1500 - 1) * 100)
    assert period["benchmark"] == pytest.approx(10)
    assert period["benchmark_end_value"] == pytest.approx(1650)
    (aaa,) = period["contributions"]
    assert aaa["symbol"] == "AAA" and aaa["gain"] == pytest.approx(110)
    assert aaa["income"] == pytest.approx(10) and aaa["price"] == pytest.approx(100)
    assert aaa["contribution"] == pytest.approx(period["portfolio"])
    assert body["portfolio_growth"][0] == {"time": "2026-05-31", "value": 100}
    assert body["symbols"] == ["AAA.TO", "XEQT.TO"] and body["holding_symbols"] == ["AAA.TO"]
    assert body["years"][0]["months"][0]["partial"] is True


def test_figures_stop_where_the_holdings_export_disagrees(client: TestClient) -> None:
    _ready(client)
    # 14 units held, 10 explained: the other 4 cost 420 and there is 510 in cash.
    later = "ACME ETF,AAA,Equity,CAD,14,101,110,1420,1540\n"
    _import(client, "account_details_9999_30062026.csv", HOLDINGS + later)
    body = client.get("/api/portfolio/performance").json()
    assert body["blocked"] == [] and body["end"] == "2026-06-05"
    assert "AAA" in body["end_reason"]


def test_missing_history_blocks_the_figures(client: TestClient) -> None:
    _ready(client)
    # 100 more units than explained: cash can't have paid for them.
    more = "ACME ETF,AAA,Equity,CAD,110,100,110,11000,12100\n"
    _import(client, "account_details_9999_30062026.csv", HOLDINGS + more)
    body = client.get("/api/portfolio/performance").json()
    assert body["blocked"] == ["Transactions are missing for AAA"]
    assert body["periods"] == [] and body["portfolio_growth"] == []


def test_a_missing_deposit_blocks_the_figures(client: TestClient) -> None:
    rows = ROWS.replace("Deposit,0,CAD,0,1500", "Deposit,0,CAD,0,500")
    _import(client, "transaction_history_9999_30062026.csv", HEADER + rows)
    _prices(client, "AAA.TO", [(d(n), 100) for n in range(1, 13)])
    (reason,) = client.get("/api/portfolio/performance").json()["blocked"]
    assert "more than was deposited from 2026-06-01" in reason


def test_an_unknown_transfer_blocks_the_figures(client: TestClient) -> None:
    _ready(client)
    row = "ACME ETF,AAA,2026-06-08,2026-06-08,CAD,Transfer in kind,50,CAD,0,0\n"
    _import(client, "transaction_history_9999_09062026.csv", HEADER + row)
    (reason,) = client.get("/api/portfolio/performance").json()["blocked"]
    assert "Transfer in kind" in reason
    assert client.get("/api/portfolio").json()["unrecognised"] == 1


def test_performance_without_an_account(client: TestClient) -> None:
    assert client.get("/api/portfolio/performance").status_code == 404


def test_benchmarks_are_versioned(client: TestClient) -> None:
    url = "/api/portfolio/benchmarks"
    assert {b["name"] for b in client.get(url).json()} == {
        "All equity (XEQT)",
        "80/20 (XGRO)",
        "60/40 (XBAL)",
        "Regional mix",
    }
    mix = {
        "name": "Mine",
        "rebalance": "monthly",
        "components": [{"symbol": "aaa.to", "weight": 60}, {"symbol": "BBB", "weight": 40}],
    }
    first = client.put(url, json=mix).json()
    assert first["components"][0]["symbol"] == "AAA.TO"
    assert client.put(url, json=mix).json()["saved_at"] == first["saved_at"]  # nothing changed
    changed = client.put(url, json={**mix, "rebalance": "yearly"}).json()
    assert changed["saved_at"] > first["saved_at"]
    assert sum(b["name"] == "Mine" for b in client.get(url).json()) == 1
    renamed = client.put(url, json={**mix, "name": "MINE", "rebalance": "yearly"}).json()
    assert renamed == {**changed, "name": "MINE"}  # the same benchmark, whatever its capitals
    assert sum(b["name"].lower() == "mine" for b in client.get(url).json()) == 1
    client.put(url, json={**mix, "rebalance": "yearly"})
    bad = {**mix, "components": [{"symbol": "AAA", "weight": 60}]}
    assert client.put(url, json=bad).status_code == 422
    count = "SELECT count(*) FROM benchmarks WHERE name = 'Mine'"
    conn = _store(client)._conn
    assert conn.execute(count).fetchone() == (2,)  # the first mix is still there
    assert client.delete(url, params={"name": "Mine"}).status_code == 204
    assert conn.execute(count).fetchone() == (0,)
    assert client.delete(url, params={"name": "Mine"}).status_code == 404


def test_a_starter_benchmark_can_be_changed(client: TestClient) -> None:
    url = "/api/portfolio/benchmarks"
    now = datetime.now(UTC)
    for b in client.get(url).json():  # stored in UTC, whatever the machine's time zone
        assert abs(datetime.fromisoformat(b["saved_at"]) - now) < timedelta(minutes=5)
    mix = [{"symbol": "VEQT.TO", "weight": 100}]
    body = {"name": "All equity (XEQT)", "rebalance": "yearly", "components": mix}
    assert client.put(url, json=body).json()["components"] == mix


@pytest.mark.parametrize(
    "part", ['{"symbol": " ", "weight": 100}', '{"symbol": "A", "weight": NaN}']
)
def test_a_mix_that_cannot_be_read_back_is_refused(client: TestClient, part: str) -> None:
    url = "/api/portfolio/benchmarks"
    content = f'{{"name": "N", "rebalance": "yearly", "components": [{part}]}}'
    assert client.put(url, content=content).status_code == 422
    assert len(client.get(url).json()) == 4


def test_positions_follow_a_split_after_the_snapshot(client: TestClient) -> None:
    held = "ACME ETF,AAA,Equity,CAD,100,90,100,9000,10000\n"
    _import(client, "account_details_9999_01062026.csv", HOLDINGS + held)
    _prices(client, "AAA.TO", [(d(2), 50), (d(3), 51)], TWO_FOR_ONE)
    (position,) = client.get("/api/portfolio").json()["positions"]
    assert position["quantity"] == 200 and position["avg_cost"] == 45
    assert position["market_value"] == 200 * 51


def test_the_days_change_includes_the_currency(client: TestClient) -> None:
    store = _store(client)
    _import(
        client,
        "transaction_history_9999_30062026.csv",
        HEADER + "QUANTUM,QQQX,2026-06-01,2026-06-02,CAD,BUY,10,USD,100,-1400\n",
    )
    store.add_series(SeriesDef("EQ:QQQX", "yfinance", "QQQX", "Q", kind="bars", currency="USD"))
    now = datetime.now(UTC)
    store.save("EQ:QQQX", FetchedSeries(bars=[bar(d(1), 100), bar(d(2), 100)]), "test", now)
    rates = points((d(1), 1.4), (d(2), 1.5))
    store.save("FX:USDCAD", FetchedSeries(observations=rates), "test", now)
    (position,) = client.get("/api/portfolio").json()["positions"]
    assert position["day_change"] == pytest.approx(100)
    assert position["day_change_pct"] == pytest.approx((1.5 / 1.4 - 1) * 100)


def test_units_only_received_as_a_stock_dividend_have_one_ticker(client: TestClient) -> None:
    """No setting is stored for NEW: every page must make the same guess, NEW.TO."""
    _ready(client)
    row = "NEWCO SPINOFF,NEW,2026-06-02,2026-06-02,CAD,Stock dividend,4,CAD,0,0\n"
    _import(client, "transaction_history_9999_01072026.csv", HEADER + row)
    _prices(client, "NEW", [(d(n), 900) for n in range(1, 9)])  # another company
    _prices(client, "NEW.TO", [(d(n), 5) for n in range(1, 9)], TWO_FOR_ONE)
    positions = {p["symbol"]: p for p in client.get("/api/portfolio").json()["positions"]}
    new = positions["NEW"]
    assert (new["quote_symbol"], new["price_currency"]) == ("NEW.TO", "CAD")
    assert new["quantity"] == 8 and new["market_value"] == 40  # its split counts too
    body = client.get("/api/portfolio/performance").json()
    assert body["blocked"] == [] and body["holding_symbols"] == ["AAA.TO", "NEW.TO"]
    assert body["periods"][0]["end_value"] == pytest.approx(1610 + 40)


# -- trades on the day of the holdings export

BUY_ON_THE_5TH = "ACME ETF,AAA,2026-06-05,2026-06-08,CAD,BUY,2,CAD,101,-202\n"
NEW_ON_THE_5TH = "NEWCO,NEW,2026-06-05,2026-06-08,CAD,BUY,3,CAD,20,-60\n"


@pytest.mark.parametrize("held", ["10,100,101,1000,1010", "12,100.17,101,1202,1212"])
def test_a_trade_on_the_day_of_the_export_does_not_block(client: TestClient, held: str) -> None:
    """Exported before or after the trades of that day; NEW is listed only after."""
    _ready(client)
    _import(client, "transaction_history_9999_01072026.csv", HEADER + BUY_ON_THE_5TH)
    _import(
        client,
        "account_details_9999_05062026.csv",
        f"{HOLDINGS}ACME ETF,AAA,Equity,CAD,{held}\n",
    )
    _import(client, "transaction_history_9999_02072026.csv", HEADER + NEW_ON_THE_5TH)
    body = client.get("/api/portfolio").json()
    assert body["gaps"] == []
    assert {p["symbol"]: p["quantity"] for p in body["positions"]} == {"AAA": 12, "NEW": 3}
    performance = client.get("/api/portfolio/performance").json()
    assert performance["blocked"] == [] and performance["end"] == "2026-06-08"
    assert performance["end_reason"] is None


@pytest.mark.parametrize(
    ("exported", "held", "rows", "units"),
    [
        # Bought after the split, on the day of the export and after it.
        (d(5), 20, "ACME ETF,AAA,2026-06-05,2026-06-08,CAD,BUY,2,CAD,50,-100\n", 22),
        # The broker's own row for the split came later that day...
        (d(5), 10, "ACME ETF,AAA,2026-06-05,2026-06-05,CAD,Stock dividend,10,CAD,0,0\n", 20),
        # ...or earlier.
        (d(5), 20, "ACME ETF,AAA,2026-06-05,2026-06-05,CAD,Stock dividend,10,CAD,0,0\n", 20),
        # Exported on the ex-date before the broker changed the units, then bought more.
        (d(3), 10, "ACME ETF,AAA,2026-06-03,2026-06-04,CAD,BUY,2,CAD,50,-100\n", 22),
        (d(3), 20, "ACME ETF,AAA,2026-06-03,2026-06-04,CAD,BUY,2,CAD,50,-100\n", 22),
        (d(3), 22, "ACME ETF,AAA,2026-06-03,2026-06-04,CAD,BUY,2,CAD,50,-100\n", 22),
    ],
)
def test_a_split_around_the_day_of_the_export(
    client: TestClient, exported: date, held: int, rows: str, units: int
) -> None:
    opening = "".join(ROWS.splitlines(keepends=True)[1:])
    _import(client, "transaction_history_9999_30062026.csv", HEADER + rows + opening)
    _prices(client, "AAA.TO", [(d(n), 50) for n in range(1, 9)], TWO_FOR_ONE)
    row = f"ACME ETF,AAA,Equity,CAD,{held},50,50,1000,1000\n"
    _import(client, f"account_details_9999_{exported:%d%m%Y}.csv", HOLDINGS + row)
    body = client.get("/api/portfolio").json()
    assert body["gaps"] == [] and body["positions"][0]["quantity"] == units
    assert client.get("/api/portfolio/performance").json()["blocked"] == []


# -- unusable prices


@pytest.mark.parametrize("bad", [0.0, -1.0])
def test_an_unusable_close_is_carried_over_and_reported(client: TestClient, bad: float) -> None:
    _import(client, "transaction_history_9999_30062026.csv", HEADER + ROWS)
    closes = [(d(1), 100), (d(3), 150), (d(4), bad), (d(5), 150), (d(8), 150)]
    _prices(client, "AAA.TO", closes)
    _prices(client, "XEQT.TO", [(d(29, 5), 50), (d(1), bad), (d(3), 50), (d(5), bad), (d(8), 55)])
    response = client.get("/api/portfolio/performance", params={"benchmark": "All equity (XEQT)"})
    assert response.status_code == 200
    body = response.json()
    assert body["blocked"] == []
    (period,) = body["periods"]
    assert period["drawdown"] == 0 and period["benchmark"] == pytest.approx(10)
    assert f"AAA (AAA.TO): price of {bad:g} on 2026-06-04" in body["notes"]
    assert f"Benchmark XEQT.TO: price of {bad:g} on 2026-06-05" in body["notes"]


def test_only_usable_closes_reach_the_calculations(client: TestClient) -> None:
    _prices(client, "AAA.TO", [(d(1), 100), (d(2), 0), (d(3), 99)])
    store = _store(client)
    m = market(store, "AAA.TO", Rates(store, "CAD"))
    good = points((d(1), 100), (d(3), 99))
    assert m.quotes.closes == good and m.total_return == Prices(good) and len(m.bars) == 3
