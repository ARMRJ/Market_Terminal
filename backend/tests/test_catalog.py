from market_terminal.adapters import default_providers
from market_terminal.catalog import CATALOG


def test_every_catalog_series_has_a_provider() -> None:
    providers = default_providers()
    assert {s.provider for s in CATALOG} <= providers.keys()


def test_catalog_ids_are_unique() -> None:
    ids = [s.series_id for s in CATALOG]
    assert len(ids) == len(set(ids))
