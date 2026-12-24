"""Decides whether a stored series could be missing data, so providers are only asked when
there may be something new. Pure functions: everything they need is passed in."""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from market_terminal.domain.models import IngestRun, SeriesDef

TORONTO = ZoneInfo("America/Toronto")
#: Daily official values are out by then (Bank of Canada FX: about 16:30 Eastern).
PUBLISHED_BY = time(17, 0)

#: Wait this long after a failed fetch.
RETRY_AFTER_ERROR = timedelta(minutes=5)
#: While an expected daily value is late, look again this often.
RETRY_LATE_DAILY = timedelta(hours=1)
#: The same for weekly and slower series, whose release dates vary.
RETRY_LATE_PERIOD = timedelta(hours=24)
#: Look for revisions of weekly and slower series this often.
REVISION_CHECK = timedelta(days=7)

#: Months covered by one value.
_PERIOD_MONTHS = {"Monthly": 1, "Quarterly": 3, "Annual": 12}
#: Frequencies slower than daily.
SLOW = {"Weekly", *_PERIOD_MONTHS}


def _add_months(day: date, months: int) -> date:
    index = day.year * 12 + day.month - 1 + months
    return date(index // 12, index % 12 + 1, 1)


def next_period_end(last: date, frequency: str) -> date:
    """The day after the period following `last`'s: the earliest its value can be published.
    Periods are stored on their first day."""
    if frequency == "Weekly":
        return last + timedelta(days=14)
    return _add_months(last, 2 * _PERIOD_MONTHS[frequency])


def last_publication(now: datetime) -> datetime:
    """The latest weekday 17:00 in Toronto that has passed (UTC)."""
    local = now.astimezone(TORONTO)
    day = local.date()
    if local.time() < PUBLISHED_BY:
        day -= timedelta(days=1)
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    return datetime.combine(day, PUBLISHED_BY, TORONTO).astimezone(UTC)


def _weekend_start(now: datetime) -> datetime:
    """The Saturday 00:00 UTC that began the current weekend."""
    day = now.astimezone(UTC).date()
    return datetime.combine(day - timedelta(days=day.weekday() - 5), time(), UTC)


def is_due(
    series: SeriesDef,
    last_date: date | None,
    last_ok: IngestRun | None,
    last_run: IngestRun | None,
    now: datetime,
    bar_max_age: timedelta,
) -> bool:
    """Whether to ask the provider for more. `last_ok` and `last_run` are the last
    successful fetch and the last one of any kind."""
    if (
        last_run is not None
        and last_run.status == "error"
        and now - last_run.finished_at < RETRY_AFTER_ERROR
    ):
        return False
    if last_ok is None or last_run is None:
        return True
    since_ok = now - last_ok.finished_at
    since_try = now - last_run.finished_at

    if series.kind == "bars":
        weekend = now.astimezone(UTC).weekday() >= 5
        if weekend and series.asset_class != "CRYPTO":  # markets are closed
            return last_ok.finished_at < _weekend_start(now)
        return since_ok >= bar_max_age

    if series.frequency in SLOW:
        if since_ok >= REVISION_CHECK:
            return True
        late = last_date is None or now.astimezone(TORONTO).date() >= next_period_end(
            last_date, series.frequency
        )
        return late and since_try >= RETRY_LATE_PERIOD

    published = last_publication(now)
    if last_ok.finished_at < published:
        return True
    late = last_date is None or last_date < published.astimezone(TORONTO).date()
    return late and since_try >= RETRY_LATE_DAILY
