"""Check the live weather sources: `python -m market_terminal.weather Montreal`."""

import sys
from collections.abc import Callable
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from market_terminal.adapters.eccc import EnvironmentCanada
from market_terminal.adapters.open_meteo import OpenMeteo
from market_terminal.weather.merge import merge


def check[T](what: str, fetch: Callable[[], T], describe: Callable[[T], object]) -> T | None:
    try:
        value = fetch()
        print(f"ok    {what}: {describe(value)}")
        return value
    except Exception as e:
        print(f"FAIL  {what}: {type(e).__name__}: {e}")
        return None


def main(query: str) -> int:
    canada, world = EnvironmentCanada(), OpenMeteo()
    results: list[object] = []
    for kind in ("rain", "snow"):
        frames = check(
            f"radar {kind}", lambda k=kind: canada.frames(k), lambda f: f"{len(f)} images"
        )
        results.append(frames)
        if frames:
            tile = check("  tile", lambda k=kind, t=frames[-1]: canada.tile(k, t, 4, 4, 5), len)
            results += [tile, check("  legend", lambda k=kind: canada.legend(k), len)]
    places = check(f"places {query!r}", lambda: world.places(query), len)
    results.append(places)
    if places:
        p = places[0]
        zone = ZoneInfo(p.timezone)
        print(f"      using {p.name}, {p.region}, {p.country}")
        model = check("Open-Meteo", lambda: world.report(p.lat, p.lon, zone), lambda r: r.current)
        results.append(model)
        site = None
        if p.country_code == canada.country_code:
            site = check(
                "ECCC city",
                lambda: canada.report(p.lat, p.lon, zone),
                lambda r: r and (r.site, r.issued, len(r.hours), len(r.days), r.current),
            )
            alerts = check(
                "ECCC alerts", lambda: canada.alerts(p.lat, p.lon), lambda a: [x.title for x in a]
            )
            results += [site, alerts]
        merged = merge(site, model, datetime.now(UTC), zone)
        print("notes:", merged.notes or "none")
        for item in [merged.current, *merged.days[:3]]:
            print("     ", item)
    return 1 if any(r is None for r in results) else 0


if __name__ == "__main__":
    sys.exit(main(" ".join(sys.argv[1:]) or "Montreal"))
