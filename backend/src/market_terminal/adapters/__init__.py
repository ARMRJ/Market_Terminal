"""Provider adapters. Each maps one vendor's API onto domain models and nothing else."""

from market_terminal.adapters.boc import BankOfCanada
from market_terminal.domain.ports import SeriesProvider


def default_providers() -> dict[str, SeriesProvider]:
    providers: list[SeriesProvider] = [BankOfCanada()]
    return {p.name: p for p in providers}
