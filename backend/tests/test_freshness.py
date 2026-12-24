"""When a series counts as possibly missing data. November 2026: the 18th is a Wednesday,
the 21st a Saturday; Toronto is UTC-5."""

from datetime import UTC, date, datetime, timedelta

import pytest

from market_terminal.domain.models import IngestRun, SeriesDef
from market_terminal.ingest.freshness import is_due, last_publication, next_period_end

BAR_AGE = timedelta(minutes=5)
STOCK = SeriesDef("EQ:X", "p", "X", "X", frequency="Daily", kind="bars")
COIN = SeriesDef("CRYPTO:X-USD", "p", "X-USD", "X", frequency="Daily", kind="bars")
FX = SeriesDef("FX:USDCAD", "boc", "FXUSDCAD", "USD/CAD", frequency="Business daily")
CPI = SeriesDef("MACRO:CPI", "statcan", "v1", "CPI", frequency="Monthly")


def at(day: int, hour: int = 12, minute: int = 0, month: int = 11) -> datetime:
    return datetime(2026, month, day, hour, minute, tzinfo=UTC)


def run(when: datetime, status: str = "ok") -> IngestRun:
    return IngestRun("X", when, when, status, 1, None if status == "ok" else "boom")


def due(
    series: SeriesDef,
    now: datetime,
    ok: datetime | None,
    last_date: date | None = None,
    tried: IngestRun | None = None,
) -> bool:
    last_ok = run(ok) if ok else None
    return is_due(series, last_date, last_ok, tried or last_ok, now, BAR_AGE)


def test_never_fetched_is_due() -> None:
    assert due(STOCK, at(21), None) and due(FX, at(21), None) and due(CPI, at(21), None)


def test_failed_fetch_waits_five_minutes() -> None:
    failed = run(at(18, 12, 0), "error")
    assert not due(FX, at(18, 12, 4), None, tried=failed)
    assert due(FX, at(18, 12, 5), None, tried=failed)


def test_stock_on_a_weekday_follows_the_refresh_interval() -> None:
    assert not due(STOCK, at(18, 15, 4), at(18, 15, 0))
    assert due(STOCK, at(18, 15, 5), at(18, 15, 0))


def test_stock_on_a_weekend_is_fetched_once() -> None:
    assert due(STOCK, at(21), at(20, 18))  # Friday, before the close
    assert not due(STOCK, at(21, 20), at(21, 1))
    assert not due(STOCK, at(22, 20), at(21, 1))  # Sunday
    assert due(STOCK, at(23, 14), at(21, 1))  # Monday


def test_crypto_trades_on_weekends() -> None:
    assert due(COIN, at(21, 15, 5), at(21, 15, 0))


def test_daily_value_is_due_once_after_publication() -> None:
    # Published by 17:00 Toronto = 22:00 UTC.
    before, after = at(18, 21), at(18, 22, 1)
    assert not due(FX, before, at(17, 23), date(2026, 11, 17))
    assert due(FX, after, before, date(2026, 11, 17))
    assert not due(FX, at(19, 20), after, date(2026, 11, 18))
    assert not due(FX, at(22), at(20, 23), date(2026, 11, 20))  # Sunday, Friday's value in


def test_late_daily_value_is_retried_hourly() -> None:
    checked = at(18, 22, 30)
    assert not due(FX, at(18, 23, 29), checked, date(2026, 11, 17))
    assert due(FX, at(18, 23, 30), checked, date(2026, 11, 17))


def test_unknown_frequency_counts_as_daily() -> None:
    odd = SeriesDef("FX:Y", "p", "Y", "Y")
    assert due(odd, at(18, 22, 1), at(18, 21), date(2026, 11, 17))


def test_monthly_waits_for_the_next_period_to_end() -> None:
    september = date(2026, 9, 1)
    # October's value can't exist before November.
    assert not due(CPI, at(31, month=10), at(29, month=10), september)
    assert due(CPI, at(2), at(1, 6), september)
    assert not due(CPI, at(2, 5), at(1, 6), september)  # tried under 24 hours ago
    october = date(2026, 10, 1)
    assert not due(CPI, at(24), at(18), october)
    assert due(CPI, at(25), at(18), october)  # weekly check for revisions


@pytest.mark.parametrize(
    ("last", "frequency", "expected"),
    [
        (date(2026, 11, 1), "Monthly", date(2027, 1, 1)),
        (date(2026, 7, 1), "Quarterly", date(2027, 1, 1)),
        (date(2025, 1, 1), "Annual", date(2027, 1, 1)),
        (date(2026, 11, 2), "Weekly", date(2026, 11, 16)),
    ],
)
def test_next_period_end(last: date, frequency: str, expected: date) -> None:
    assert next_period_end(last, frequency) == expected


def test_last_publication_skips_weekends_and_follows_daylight_time() -> None:
    assert last_publication(at(23, 12)) == at(20, 22)  # Monday morning -> Friday
    assert last_publication(datetime(2026, 7, 15, 21, tzinfo=UTC)) == datetime(
        2026, 7, 15, 21, tzinfo=UTC
    )
