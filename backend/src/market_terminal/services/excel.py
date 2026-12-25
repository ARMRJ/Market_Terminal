"""Export stored series to an Excel workbook.

Sheets: "Series" (one row of details per series), "Combined" (dates down, one column per
series; only for several series), then one sheet per series with everything stored for it.
Reads the store only. Text is written as text, never as a formula, because names and
descriptions come from outside.
"""

from __future__ import annotations

import io
import re
from collections.abc import Sequence
from datetime import UTC, date, datetime, time

import xlsxwriter
from xlsxwriter.format import Format
from xlsxwriter.worksheet import Worksheet

from market_terminal.domain.models import SeriesDef
from market_terminal.store import SeriesStatus, SeriesStore

Cell = str | float | date | datetime | None

#: Excel can't represent earlier dates; they are written as text.
FIRST_EXCEL_DATE = date(1900, 3, 1)
MAX_SHEET_NAME = 31

_EVENT_COLUMNS = {"dividend": "Dividend", "capital_gain": "Capital gain", "split": "Split"}
_BAR_COLUMNS = ["Open", "High", "Low", "Close", "Adj close", "Volume"]
_PAYS_DIVIDENDS = {"EQ", "ETF", "FUND"}


def sheet_name(wanted: str, used: set[str]) -> str:
    """A valid sheet name not in `used` (which is updated): at most 31 characters, none of
    []:*?/\\, no quote at either end, unique ignoring case."""
    base = re.sub(r"[\[\]:*?/\\]", " ", wanted).strip(" '")[:MAX_SHEET_NAME] or "Sheet"
    name, n = base, 2
    while name.lower() in used:
        suffix = f" ({n})"
        name, n = base[: MAX_SHEET_NAME - len(suffix)] + suffix, n + 1
    used.add(name.lower())
    return name


def series_table(
    store: SeriesStore, series: SeriesDef, start: date | None, end: date | None
) -> tuple[list[str], list[list[Cell]]]:
    """Header and rows (oldest first) of everything stored for one series."""
    if series.kind != "bars":
        rows: list[list[Cell]] = [
            [o.date, o.value] for o in store.observations(series.series_id, start, end)
        ]
        return ["Date", "Value"], rows

    by_date: dict[date, list[Cell]] = {
        b.date: [b.open, b.high, b.low, b.close, b.adj_close, b.volume]
        for b in store.bars(series.series_id, start, end)
    }
    header = ["Date", *_BAR_COLUMNS]
    if series.asset_class not in _PAYS_DIVIDENDS:
        return header, [[day, *cells] for day, cells in sorted(by_date.items())]

    events: dict[tuple[date, str], float] = {}
    for a in store.actions(series.series_id):
        if (start is None or a.ex_date >= start) and (end is None or a.ex_date <= end):
            events[a.ex_date, a.kind] = a.value
            # An ex-date without trading still gets its row.
            by_date.setdefault(a.ex_date, [None] * len(_BAR_COLUMNS))
    return [*header, *_EVENT_COLUMNS.values()], [
        [day, *cells, *(events.get((day, kind)) for kind in _EVENT_COLUMNS)]
        for day, cells in sorted(by_date.items())
    ]


def _main_values(header: list[str], rows: list[list[Cell]]) -> dict[date, Cell]:
    """The series' headline number by date: the value, or the close as quoted."""
    column = header.index("Close" if "Close" in header else "Value")
    return {row[0]: row[column] for row in rows if isinstance(row[0], date)}


class _Workbook:
    def __init__(self) -> None:
        self._buffer = io.BytesIO()
        self._book = xlsxwriter.Workbook(self._buffer, {"constant_memory": True})
        self._bold: Format = self._book.add_format({"bold": True, "bottom": 1})
        self._date: Format = self._book.add_format({"num_format": "yyyy-mm-dd"})
        self._time: Format = self._book.add_format({"num_format": "yyyy-mm-dd hh:mm"})

    def add(self, name: str, header: Sequence[str], rows: Sequence[Sequence[Cell]]) -> None:
        sheet: Worksheet = self._book.add_worksheet(name)
        sheet.freeze_panes(1, 1)
        for c, title in enumerate(header):
            sheet.set_column(c, c, max(12, min(len(title) + 2, 30)))
        for c, title in enumerate(header):
            sheet.write_string(0, c, title, self._bold)
        for r, row in enumerate(rows, start=1):  # in order: constant_memory needs that
            for c, cell in enumerate(row):
                self._write(sheet, r, c, cell)

    def _write(self, sheet: Worksheet, r: int, c: int, cell: Cell) -> None:
        if cell is None:
            return
        if isinstance(cell, str):
            sheet.write_string(r, c, cell)
        elif isinstance(cell, datetime):  # Excel has no time zones: UTC, as the header says
            sheet.write_datetime(r, c, cell.astimezone(UTC).replace(tzinfo=None), self._time)
        elif isinstance(cell, date):
            if cell < FIRST_EXCEL_DATE:
                sheet.write_string(r, c, cell.isoformat())
            else:
                sheet.write_datetime(r, c, datetime.combine(cell, time()), self._date)
        else:
            sheet.write_number(r, c, cell)

    def finish(self) -> bytes:
        self._book.close()
        return self._buffer.getvalue()


def export_series(
    store: SeriesStore,
    series: Sequence[SeriesDef],
    start: date | None = None,
    end: date | None = None,
) -> bytes:
    """An .xlsx file with these series, limited to the dates given (inclusive)."""
    used = {"series", "combined", "history"}  # Excel reserves "History"
    names = {s.series_id: sheet_name(s.series_id, used) for s in series}
    tables = {s.series_id: series_table(store, s, start, end) for s in series}
    overview = store.overview()

    book = _Workbook()
    details = sorted({name for s in series for name in s.attributes})
    header = [
        *["ID", "Name", "Class", "Source", "Units", "Currency", "Frequency"],
        *["First date", "Last date", "Rows exported", "Updated (UTC)", "Sheet"],
        *[name.replace("_", " ").capitalize() for name in details],
        "Description",
    ]
    rows: list[list[Cell]] = []
    for s in series:
        status = overview.get(s.series_id, SeriesStatus())
        rows.append(
            [
                *[s.series_id, s.title, s.asset_class, s.source_name, s.unit, s.currency],
                *[s.frequency, status.first_date, status.last_date],
                *[len(tables[s.series_id][1]), status.last_ok, names[s.series_id]],
                *[s.attributes.get(name) for name in details],
                s.description,
            ]
        )
    book.add("Series", header, rows)

    if len(series) > 1:
        columns = [_main_values(*tables[s.series_id]) for s in series]
        days = sorted({day for column in columns for day in column})
        book.add(
            "Combined",
            ["Date", *(s.series_id for s in series)],
            [[day, *(column.get(day) for column in columns)] for day in days],
        )
    for s in series:
        book.add(names[s.series_id], *tables[s.series_id])
    return book.finish()
