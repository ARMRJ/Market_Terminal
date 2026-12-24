"""Our adjusted close against hand-worked cases."""

from datetime import UTC, date, datetime

import pytest

from market_terminal.domain.adjust import adjusted_closes, payouts, worst_difference
from market_terminal.domain.models import ActionKind, Bar, CorporateAction, FetchedSeries, SeriesDef
from market_terminal.store import SeriesStore

DAYS = [date(2026, 11, d) for d in (2, 3, 4, 5, 6, 9, 10, 11)]  # Mon-Fri, then Mon


def bars(*closes: float, provider: list[float] | None = None, first: int = 0) -> list[Bar]:
    """Bars from DAYS[first]; `provider` is the provider's own adjusted close."""
    adj = provider or list(closes)
    return [Bar(d, c, c, c, c, a) for d, c, a in zip(DAYS[first:], closes, adj, strict=False)]


def event(day: int, value: float, kind: ActionKind = "dividend") -> CorporateAction:
    return CorporateAction(date(2026, 11, day), kind, value)


def test_no_events_leaves_the_close() -> None:
    assert adjusted_closes(bars(10, 11, 12), []) == [10, 11, 12]
    assert adjusted_closes([], []) == []


def test_one_dividend_scales_everything_before_it() -> None:
    # $1 on Nov 4 against a previous close of 50: factor 0.98
    result = adjusted_closes(bars(40, 50, 49, 51), [event(4, 1)])
    assert result == pytest.approx([39.2, 49, 49, 51])


def test_dividends_accumulate() -> None:
    # Nov 3: 1 - 2/40 = 0.95. Nov 5: 1 - 5/50 = 0.9.
    result = adjusted_closes(bars(40, 38, 50, 45), [event(3, 2), event(5, 5)])
    assert result == pytest.approx([40 * 0.95 * 0.9, 38 * 0.9, 50 * 0.9, 45])


def test_splits_are_not_applied_again() -> None:
    result = adjusted_closes(bars(40, 50, 49), [event(3, 4.0, "split"), event(4, 1)])
    assert result == pytest.approx([39.2, 49, 49])


def test_ex_date_on_a_non_trading_day_uses_the_close_before_it() -> None:
    # Sunday Nov 8: Friday's close is 100, so everything up to Friday is scaled by 0.99.
    result = adjusted_closes(bars(100, 100, 100, 100, 100, 99), [event(8, 1)])
    assert result == pytest.approx([99, 99, 99, 99, 99, 99])


def test_payouts_outside_the_history_or_impossible_are_ignored() -> None:
    history = bars(10, 10, 10)
    assert adjusted_closes(history, [event(2, 1), event(30, 1), event(3, 10)]) == [10, 10, 10]


def test_capital_gain_is_added_unless_the_dividend_includes_it() -> None:
    day = date(2026, 11, 4)
    actions = [event(4, 5), event(4, 4, "capital_gain")]
    assert payouts(bars(100, 100, 91), actions) == {day: 9}  # price fell by both
    assert payouts(bars(100, 100, 95), actions) == {day: 5}  # price fell by the dividend only
    # A gain larger than the dividend can't be inside it.
    larger = [event(4, 1), event(4, 4, "capital_gain")]
    assert payouts(bars(100, 100, 95), larger) == {day: 5}


def test_worst_difference_finds_a_bad_dividend() -> None:
    history = bars(40, 50, 49, provider=[39.2, 49, 49])
    good = worst_difference(history, [event(4, 1)])
    assert good is not None and good[1] < 1e-9
    bad = worst_difference(history, [event(4, 2)])
    assert bad is not None and bad[1] == pytest.approx(0.02 / 0.98)


def test_store_adjusts_on_read() -> None:
    store = SeriesStore(":memory:")
    store.add_series(SeriesDef("EQ:X", "p", "X", "X", kind="bars"))
    now = datetime(2026, 11, 6, tzinfo=UTC)
    store.save("EQ:X", FetchedSeries(bars=bars(40, 50, 49), actions=[event(4, 1)]), "p", now)
    # A dividend after the requested range still counts.
    [first] = store.bars("EQ:X", end=date(2026, 11, 2))
    assert first.close == 40 and first.adj_close == pytest.approx(39.2)

    # A new dividend adjusts old bars without fetching them again.
    recent = bars(49, 50, first=2)
    actions = [event(4, 1), event(5, 4.9)]
    store.save("EQ:X", FetchedSeries(bars=recent, actions=actions), "p", now)
    assert store.bars("EQ:X")[0].adj_close == pytest.approx(39.2 * 0.9)

    # If the provider withdraws them, they don't linger.
    store.save("EQ:X", FetchedSeries(bars=recent), "p", now)
    assert store.actions("EQ:X") == []
    assert store.bars("EQ:X")[0].adj_close == 40
