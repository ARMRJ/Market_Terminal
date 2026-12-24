from market_terminal.adapters import default_providers
from market_terminal.catalog import CATALOG
from market_terminal.domain.instruments import check_details, class_for
from market_terminal.domain.models import FREQUENCIES


def test_every_catalog_series_has_a_provider() -> None:
    providers = default_providers()
    assert {s.provider for s in CATALOG} <= providers.keys()


def test_catalog_ids_are_unique() -> None:
    ids = [s.series_id for s in CATALOG]
    assert len(ids) == len(set(ids))


def test_catalog_details_fit_their_class() -> None:
    for s in CATALOG:
        check_details(s)
        if s.asset_class in {"RATE", "MACRO"}:
            assert s.attributes.keys() == class_for(s.series_id).detail_names, s.series_id


def test_catalog_sources_are_unique() -> None:
    sources = [(s.provider, s.provider_code) for s in CATALOG]
    assert len(sources) == len(set(sources))


def test_every_catalog_series_has_a_unit_and_a_known_frequency() -> None:
    for s in CATALOG:
        assert s.unit, s.series_id
        assert s.frequency in FREQUENCIES, s.series_id
