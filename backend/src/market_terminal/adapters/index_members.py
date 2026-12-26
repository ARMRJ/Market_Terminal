"""Which stocks are in the S&P 500 and the S&P/TSX Composite, as Yahoo Finance tickers.

S&P doesn't publish its lists for free, so these are stand-ins: the `datasets` project's CSV
(built from Wikipedia) for the S&P 500, and the holdings of XIC, the iShares ETF that tracks
the capped S&P/TSX Composite (same members, different weights).
"""

from __future__ import annotations

import csv
import re
from collections.abc import Callable
from dataclasses import dataclass

import httpx

SP500_URL = (
    "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv"
)
TSX_URL = (
    "https://www.blackrock.com/ca/investors/en/products/239837/"
    "ishares-sptsx-capped-composite-index-etf/1464253357814.ajax"
    "?fileType=csv&fileName=XIC_holdings&dataType=fund"
)

#: "RY", "BRK.B", "CAR.UN". Leaves out leftovers such as "2299955D".
_TICKER = re.compile(r"[A-Z]{1,5}(\.[A-Z]{1,2}){0,2}")


def _table(text: str, first_column: str) -> list[dict[str, str]]:
    """The CSV rows below the header line, which may follow a preamble."""
    rows = list(csv.reader(text.lstrip("\ufeff").splitlines()))
    for i, row in enumerate(rows):
        if row and row[0].strip() == first_column:
            header = [name.strip() for name in row]
            return [
                dict(zip(header, (cell.strip() for cell in r), strict=True))
                for r in rows[i + 1 :]
                if len(r) == len(header)
            ]
    raise ValueError(f"no {first_column!r} column: the list's format has changed")


def parse_sp500(text: str) -> list[str]:
    tickers = [row["Symbol"] for row in _table(text, "Symbol")]
    return sorted({t.replace(".", "-") for t in tickers if _TICKER.fullmatch(t)})


def parse_tsx(text: str) -> list[str]:
    tickers = [
        row["Ticker"]
        for row in _table(text, "Ticker")
        if row["Asset Class"] == "Equity" and row["Exchange"] == "Toronto Stock Exchange"
    ]
    return sorted({t.replace(".", "-") + ".TO" for t in tickers if _TICKER.fullmatch(t)})


@dataclass(frozen=True)
class IndexList:
    title: str
    url: str
    parse: Callable[[str], list[str]]
    #: Fewest and most members we believe; outside it the source is broken.
    expected: tuple[int, int]


INDICES = {
    "sp500": IndexList("S&P 500", SP500_URL, parse_sp500, (495, 510)),
    "tsx": IndexList("S&P/TSX Composite", TSX_URL, parse_tsx, (190, 260)),
}

#: One ETF per sector in the US and Canada, plus benchmarks, Canadian banks and gold miners.
#: XCD and XHC are global funds: no Canadian ETF covers those sectors, nor communications.
SECTOR_ETFS = [
    *("SPY", "XLF", "XLE", "XLB", "XLI", "XLK", "XLU", "XLRE", "XLP", "XLY", "XLV", "XLC"),
    *("XIU.TO", "XFN.TO", "XEG.TO", "XMA.TO", "ZIN.TO", "XIT.TO", "XUT.TO", "XRE.TO"),
    *("XST.TO", "XCD.TO", "XHC.TO", "ZEB.TO", "XGD.TO"),
]


def fetch_members(index: IndexList) -> list[str]:
    """Current members. Raises if the list can't be fetched or doesn't look right."""
    response = httpx.get(index.url, timeout=30, follow_redirects=True)
    response.raise_for_status()
    members = index.parse(response.text)
    low, high = index.expected
    if not low <= len(members) <= high:
        raise ValueError(f"{index.title}: got {len(members)} members, expected {low} to {high}")
    return members
