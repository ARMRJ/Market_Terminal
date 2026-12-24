"""One weather report from two sources (docs/adr/0007).

The official service wins wherever it has a fresh value. The global model fills the gaps and
continues past the end of the official forecast. Nothing is averaged. Each row names its main
source, and lists the fields that came from the other one in `filled`.
"""

from __future__ import annotations

from dataclasses import dataclass, field, fields, replace
from datetime import UTC, datetime, timedelta, tzinfo

from market_terminal.domain.weather import Conditions, Day, Hour, Report

#: Some official sites stop updating without disappearing: past these ages they don't count.
MAX_OBSERVATION_AGE = timedelta(hours=3)
MAX_FORECAST_AGE = timedelta(hours=24)
HOURS_SHOWN = 48
DAYS_SHOWN = 14


@dataclass(frozen=True)
class Sourced[T]:
    row: T
    source: str
    #: Fields of `row` taken from the other source.
    filled: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class Merged:
    current: Sourced[Conditions] | None
    hours: list[Sourced[Hour]]
    days: list[Sourced[Day]]
    #: Why official data was left out, for the user.
    notes: list[str]


def fill[T: (Conditions, Hour, Day)](
    main: T | None, main_source: str, other: T | None, other_source: str
) -> Sourced[T] | None:
    """`main` with its missing fields taken from `other`; `other` alone if there's no main."""
    if main is None:
        return None if other is None else Sourced(other, other_source)
    if other is None:
        return Sourced(main, main_source)
    gaps = {
        f.name: getattr(other, f.name)
        for f in fields(main)
        if getattr(main, f.name) is None and getattr(other, f.name) is not None
    }
    return Sourced(replace(main, **gaps), main_source, sorted(gaps))


def _hour(t: datetime) -> datetime:
    return t.astimezone(UTC).replace(minute=0, second=0, microsecond=0)


def merge(official: Report | None, model: Report | None, now: datetime, timezone: tzinfo) -> Merged:
    notes: list[str] = []
    main_name = official.source if official else ""
    other_name = model.source if model else ""

    observed = official.current if official else None
    if observed is not None and now - observed.time > MAX_OBSERVATION_AGE:
        notes.append(f"{main_name} observation is over 3 hours old and was left out")
        observed = None
    if observed is not None and observed.temperature is None:
        observed = None  # a site that reports nothing useful
    fresh = official is not None and (
        official.issued is not None and now - official.issued <= MAX_FORECAST_AGE
    )
    if official is not None and not fresh and (official.hours or official.days):
        notes.append(f"{main_name} forecast is over 24 hours old and was left out")

    first, today = _hour(now), now.astimezone(timezone).date()
    main_hours = {_hour(h.time): h for h in official.hours} if official and fresh else {}
    main_days = {d.date: d for d in official.days} if official and fresh else {}
    other_hours = {_hour(h.time): h for h in model.hours} if model else {}
    other_days = {d.date: d for d in model.days} if model else {}

    hours = [
        fill(main_hours.get(t), main_name, other_hours.get(t), other_name)
        for t in (first + timedelta(hours=i) for i in range(HOURS_SHOWN))
    ]
    days = [
        fill(main_days.get(d), main_name, other_days.get(d), other_name)
        for d in (today + timedelta(days=i) for i in range(DAYS_SHOWN))
    ]
    return Merged(
        current=fill(observed, main_name, model.current if model else None, other_name),
        hours=[h for h in hours if h],
        days=[d for d in days if d],
        notes=notes,
    )
