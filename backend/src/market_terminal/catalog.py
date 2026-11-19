"""The series we know about. Seeded into the registry at startup.

To add a series: add a SeriesDef here. To switch its provider: change provider/provider_code;
nothing else in the app changes.
"""

from market_terminal.domain.models import SeriesDef

CATALOG: list[SeriesDef] = [
    SeriesDef(
        series_id="FX:USDCAD",
        provider="boc",
        provider_code="FXUSDCAD",
        title="USD/CAD",
        unit="Canadian dollars per US dollar",
        frequency="Business daily",
    ),
]
