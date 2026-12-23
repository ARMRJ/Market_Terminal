"""Provider adapters. Each maps one vendor's API onto domain models and nothing else."""

from market_terminal.adapters.boc import BankOfCanada
from market_terminal.adapters.ecb import EuropeanCentralBank
from market_terminal.adapters.statcan import StatisticsCanada
from market_terminal.adapters.yahoo import YahooFinance
from market_terminal.domain.ports import SeriesProvider


def default_providers() -> dict[str, SeriesProvider]:
    providers: list[SeriesProvider] = [
        BankOfCanada(),
        EuropeanCentralBank(),
        StatisticsCanada(),
        YahooFinance(),
    ]
    return {p.name: p for p in providers}
