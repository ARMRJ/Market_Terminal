"""`python -m market_terminal.ingest [SERIES_ID ...]`: fetch the named series now, or by
default every series that may be missing data; up-to-date ones are skipped.

Run it while the app is closed: DuckDB allows one writing process at a time. Inside the
app, use the refresh button in G (POST /api/series/{id}/refresh) instead.
"""

import sys

from market_terminal.adapters import default_providers
from market_terminal.catalog import CATALOG
from market_terminal.config import Settings
from market_terminal.ingest.service import IngestService
from market_terminal.store import SeriesStore, StoreLockedError


def main(argv: list[str]) -> int:
    settings = Settings()
    try:
        store = SeriesStore(settings.db_path)
    except StoreLockedError as exc:
        print(exc, file=sys.stderr)
        return 1
    providers = default_providers()
    store.seed(CATALOG, {name: p.source_label for name, p in providers.items()})
    service = IngestService(store, providers)
    runs = [service.ingest(sid) for sid in argv] if argv else service.ingest_due()
    if not runs:
        print("Every series is up to date.")
    for run in runs:
        detail = f"{run.rows} rows" if run.status == "ok" else run.error
        print(f"{run.series_id:<16} {run.status:<6} {detail}")
    store.close()
    return 0 if all(r.status == "ok" for r in runs) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
