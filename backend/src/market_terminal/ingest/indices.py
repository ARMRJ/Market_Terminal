"""`python -m market_terminal.ingest.indices [sp500] [tsx] [etfs] [--dry-run] [--limit N]`: add
every member of the indices, and the sector ETFs, to the database with full price history.

Run it while the app is closed. Yahoo publishes no rate limit, so this goes slowly, waits when
refused, and gives up if that keeps happening. Stocks already loaded are skipped: run it again
to continue.
"""

from __future__ import annotations

import argparse
import sys
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

from market_terminal.adapters import default_providers
from market_terminal.adapters.index_members import INDICES, SECTOR_ETFS, fetch_members
from market_terminal.catalog import CATALOG
from market_terminal.config import Settings
from market_terminal.domain.ports import RateLimitedError
from market_terminal.ingest.service import IngestService
from market_terminal.store import SeriesStore, StoreLockedError

PROVIDER = "yfinance"
#: Between stocks, on top of the adapter's own spacing of requests.
PAUSE_S = 1.5
#: What can be named on the command line.
LISTS = (*INDICES, "etfs")
#: Waits after consecutive refusals; one more refusal ends the run.
BACKOFF_S = (300.0, 900.0, 1800.0)
#: This many other failures in a row means something general is wrong (e.g. no network).
MAX_FAILURES_IN_A_ROW = 10


@dataclass
class LoadResult:
    loaded: list[str] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)
    failed: dict[str, str] = field(default_factory=dict)
    #: Why the run ended early, if it did.
    stopped: str = ""


def _is_loaded(store: SeriesStore, symbol: str) -> bool:
    series = store.find_by_source(PROVIDER, symbol)
    return series is not None and store.history_state(series.series_id)[0] is not None


def _load_one(store: SeriesStore, service: IngestService, symbol: str) -> str | None:
    """Register `symbol` and download its history. The reason if that failed; raises
    RateLimitedError if the provider refused."""
    series = store.find_by_source(PROVIDER, symbol)
    if series is not None:  # registered earlier, but its download failed
        service.ingest(series.series_id)
    else:
        series = service.register(symbol)
    if series is None:
        return "Yahoo Finance doesn't know this ticker"
    if series.provider_code != symbol:
        return f"matched {series.series_id} ({series.provider_code}) instead"
    if _is_loaded(store, symbol):
        return None
    wait = service.limited_for(PROVIDER)
    if wait:
        raise RateLimitedError(wait)
    run = store.last_run(series.series_id)
    return (run.error if run else None) or "no history downloaded"


def load(
    store: SeriesStore,
    service: IngestService,
    symbols: Iterable[str],
    sleep: Callable[[float], None] = time.sleep,
    say: Callable[[str], None] = print,
) -> LoadResult:
    result = LoadResult()
    todo: list[str] = []
    for symbol in dict.fromkeys(symbols):
        (result.skipped if _is_loaded(store, symbol) else todo).append(symbol)
    say(f"{len(result.skipped)} already loaded, {len(todo)} to load")
    refusals = failures = 0
    for i, symbol in enumerate(todo, 1):
        while True:
            try:
                error = _load_one(store, service, symbol)
            except RateLimitedError:
                if refusals == len(BACKOFF_S):
                    result.stopped = "Yahoo Finance keeps refusing requests; try again tomorrow"
                    return result
                say(f"rate limited at {symbol}: waiting {BACKOFF_S[refusals] / 60:.0f} minutes")
                sleep(BACKOFF_S[refusals])
                refusals += 1
                continue
            except Exception as exc:  # one bad ticker must not end the run
                error = f"{type(exc).__name__}: {exc}"
            break
        if error is None:
            refusals = failures = 0
            result.loaded.append(symbol)
        else:
            failures += 1
            result.failed[symbol] = error
        say(f"[{i}/{len(todo)}] {symbol:<10} {error or 'ok'}")
        if failures == MAX_FAILURES_IN_A_ROW:
            result.stopped = f"{failures} failures in a row"
            return result
        sleep(PAUSE_S)
    return result


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="market_terminal.ingest.indices")
    parser.add_argument("index", nargs="*", help=f"{', '.join(LISTS)} (default: all)")
    parser.add_argument("--dry-run", action="store_true", help="show the lists, load nothing")
    parser.add_argument("--limit", type=int, help="load only the first N not loaded yet")
    args = parser.parse_args(argv)
    unknown = set(args.index) - set(LISTS)
    if unknown:
        parser.error(f"unknown list: {', '.join(sorted(unknown))}")

    symbols: list[str] = []
    for key in args.index or LISTS:
        if key == "etfs":
            print(f"Sector ETFs: {len(SECTOR_ETFS)}")
            symbols += SECTOR_ETFS
            continue
        try:
            members = fetch_members(INDICES[key])
        except Exception as exc:
            print(f"cannot get the {INDICES[key].title} list: {exc}", file=sys.stderr)
            return 1
        print(f"{INDICES[key].title}: {len(members)} stocks")
        symbols += members
    if args.dry_run:
        print(" ".join(symbols))
        return 0

    try:
        store = SeriesStore(Settings().db_path)
    except StoreLockedError as exc:
        print(exc, file=sys.stderr)
        return 1
    try:
        providers = default_providers()
        store.seed(CATALOG, {name: p.source_label for name, p in providers.items()})
        if args.limit is not None:
            symbols = [s for s in symbols if not _is_loaded(store, s)][: args.limit]
        result = load(store, IngestService(store, providers), symbols)
    except KeyboardInterrupt:
        print("\nStopped. Run it again to continue.")
        return 130
    finally:
        store.close()
    print(
        f"{len(result.loaded)} loaded, {len(result.skipped)} skipped, {len(result.failed)} failed"
    )
    for symbol, error in result.failed.items():
        print(f"  {symbol:<10} {error}")
    if result.stopped:
        print(f"Stopped early: {result.stopped}. Run it again to continue.")
    return 1 if result.failed or result.stopped else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
