"""Look up any stored series as an object of its asset class.

store = SeriesStore(Settings().db_path)  # with the app closed
aapl = SeriesLibrary(store).get("AAPL")
aapl.dividends
"""

from __future__ import annotations

from market_terminal.domain.instruments import Series, class_for
from market_terminal.store import SeriesStore


class UnknownSeriesError(LookupError):
    """Nothing in the database has this name."""


class SeriesLibrary:
    def __init__(self, store: SeriesStore) -> None:
        self._store = store

    def get(self, name: str) -> Series:
        """The series with this id ("EQ:AAPL") or code ("AAPL"). Raises UnknownSeriesError,
        or AmbiguousSymbolError if a code fits several series."""
        definition = self._store.resolve(name)
        if definition is None:
            raise UnknownSeriesError(f"{name} is not in the database")
        return class_for(definition.series_id)(definition, self._store)
