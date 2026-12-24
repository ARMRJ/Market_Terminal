"""The series we know about. Seeded into the registry at startup.

To add a series: add a SeriesDef here. To switch its provider: change provider/provider_code;
nothing else in the app changes.
"""

from market_terminal.domain.models import SeriesDef


def _boc(
    series_id: str,
    code: str,
    title: str,
    unit: str,
    frequency: str,
    desc: str,
    **attributes: str,
) -> SeriesDef:
    return SeriesDef(series_id, "boc", code, title, unit, frequency, desc, attributes=attributes)


# Bank of Canada Valet, ECB SDMX and Statistics Canada vector codes below were entered from
# the providers' documentation and have not been checked against the live APIs yet: run
# `make ingest` and look for failed runs.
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
        country="Canada",
        tenor="Overnight",
    ),
    _boc(
        "RATE:CA.CORRA",
        "AVG.INTWO",
        "CORRA",
        "Percent",
        "Business daily",
        "Canadian Overnight Repo Rate Average.",
        country="Canada",
        tenor="Overnight",
    ),
    _boc(
        "RATE:CA.GOV2Y",
        "BD.CDN.2YR.DQ.YLD",
        "Canada 2Y yield",
        "Percent",
        "Business daily",
        "Government of Canada benchmark bond yield, 2 year.",
        country="Canada",
        tenor="2Y",
    ),
    _boc(
        "RATE:CA.GOV5Y",
        "BD.CDN.5YR.DQ.YLD",
        "Canada 5Y yield",
        "Percent",
        "Business daily",
        "Government of Canada benchmark bond yield, 5 year.",
        country="Canada",
        tenor="5Y",
    ),
    _boc(
        "RATE:CA.GOV10Y",
        "BD.CDN.10YR.DQ.YLD",
        "Canada 10Y yield",
        "Percent",
        "Business daily",
        "Government of Canada benchmark bond yield, 10 year.",
        country="Canada",
        tenor="10Y",
    ),
    SeriesDef(
        "FX:EURUSD",
        "ecb",
        "EXR/D.USD.EUR.SP00.A",
        "EUR/USD",
        "US dollars per euro",
        "Business daily",
        "ECB euro foreign exchange reference rate, US dollar.",
    ),
    SeriesDef(
        "RATE:EU.MRO",
        "ecb",
        "FM/B.U2.EUR.4F.KR.MRR_FR.LEV",
        "ECB main refinancing rate",
        "Percent",
        "Daily",
        "ECB main refinancing operations fixed rate.",
        attributes={"country": "Euro area", "tenor": "1W"},
    ),
    SeriesDef(
        "MACRO:EU.HICP",
        "ecb",
        "ICP/M.U2.N.000000.4.ANR",
        "Euro area HICP inflation",
        "Percent",
        "Monthly",
        "Euro area headline HICP, annual rate of change.",
        attributes={"country": "Euro area", "seasonal_adjustment": "Not adjusted"},
    ),
    # Statistics Canada: provider_code is the vector id; the table is in the description.
    SeriesDef(
        "MACRO:CA.CPI",
        "statcan",
        "v41690973",
        "Canada CPI, all-items",
        "Index, 2002=100",
        "Monthly",
        "Consumer Price Index, all-items, Canada, not seasonally adjusted (table 18-10-0004).",
        attributes={"country": "Canada", "seasonal_adjustment": "Not adjusted"},
    ),
    SeriesDef(
        "MACRO:CA.UNEMP",
        "statcan",
        "v2062815",
        "Canada unemployment rate",
        "Percent",
        "Monthly",
        "Labour Force Survey, unemployment rate, 15 years and over, seasonally adjusted "
        "(table 14-10-0287).",
        attributes={"country": "Canada", "seasonal_adjustment": "Seasonally adjusted"},
    ),
    SeriesDef(
        "MACRO:CA.GDP",
        "statcan",
        "v65201210",
        "Canada real GDP (monthly)",
        "Millions of chained 2017 dollars",
        "Monthly",
        "GDP at basic prices, all industries, seasonally adjusted at annual rates "
        "(table 36-10-0434).",
        attributes={
            "country": "Canada",
            "seasonal_adjustment": "Seasonally adjusted at annual rates",
        },
    ),
]
