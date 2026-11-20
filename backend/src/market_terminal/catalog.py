"""The series we know about. Seeded into the registry at startup.

To add a series: add a SeriesDef here. To switch its provider: change provider/provider_code;
nothing else in the app changes.
"""

from market_terminal.domain.models import SeriesDef


def _boc(series_id: str, code: str, title: str, unit: str, frequency: str, desc: str) -> SeriesDef:
    return SeriesDef(series_id, "boc", code, title, unit, frequency, desc)


# Bank of Canada Valet codes below were entered from the Valet documentation and have not
# been checked against the live API yet: run `make ingest` and look for failed runs.
CATALOG: list[SeriesDef] = [
    SeriesDef(
        series_id="FX:USDCAD",
        provider="boc",
        provider_code="FXUSDCAD",
        title="USD/CAD",
        unit="Canadian dollars per US dollar",
        frequency="Business daily",
    ),
    _boc(
        "FX:EURCAD",
        "FXEURCAD",
        "EUR/CAD",
        "Canadian dollars per euro",
        "Business daily",
        "Daily exchange rate of the euro in Canadian dollars.",
    ),
    _boc(
        "FX:GBPCAD",
        "FXGBPCAD",
        "GBP/CAD",
        "Canadian dollars per pound",
        "Business daily",
        "Daily exchange rate of the British pound in Canadian dollars.",
    ),
    _boc(
        "RATE:CA.POLICY",
        "V39079",
        "BoC policy rate",
        "Percent",
        "Daily",
        "Bank of Canada target for the overnight rate.",
    ),
    _boc(
        "RATE:CA.CORRA",
        "AVG.INTWO",
        "CORRA",
        "Percent",
        "Business daily",
        "Canadian Overnight Repo Rate Average.",
    ),
    _boc(
        "RATE:CA.GOV2Y",
        "BD.CDN.2YR.DQ.YLD",
        "Canada 2Y yield",
        "Percent",
        "Business daily",
        "Government of Canada benchmark bond yield, 2 year.",
    ),
    _boc(
        "RATE:CA.GOV5Y",
        "BD.CDN.5YR.DQ.YLD",
        "Canada 5Y yield",
        "Percent",
        "Business daily",
        "Government of Canada benchmark bond yield, 5 year.",
    ),
    _boc(
        "RATE:CA.GOV10Y",
        "BD.CDN.10YR.DQ.YLD",
        "Canada 10Y yield",
        "Percent",
        "Business daily",
        "Government of Canada benchmark bond yield, 10 year.",
    ),
]
