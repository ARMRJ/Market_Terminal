# 0008: Weather from Environment Canada, with Open-Meteo filling the gaps

Status: accepted (2026-12-24)

## Context
The user wants weather in the terminal: radar on the flight map (FLY) and a forecast screen (WX, which also shows radar around the place). Environment and Climate Change Canada (ECCC) is the preferred source, but it covers Canada only and leaves out some fields. Use is personal.

## Decision
- **Sources**, both free and without a key:
  - ECCC (MSC GeoMet), `adapters/eccc.py`: radar composite over WMS, city observations and forecasts (`citypageweather-realtime`), alerts (`weather-alerts`).
  - Open-Meteo, `adapters/open_meteo.py`: global model forecasts and place search (GeoNames). Its free API is for **non-commercial use only**, under 10,000 calls a day. If the app is ever used commercially, buy their plan or drop this adapter.
- **Joining rules** (`weather/merge.py`, pure):
  - In Canada, ECCC's nearest city site within 50 km wins for every field it reports. Open-Meteo fills missing fields and continues past the end of ECCC's forecast (24 hours, about 7 days) to 48 hours and 14 days. Values are never averaged.
  - Elsewhere, Open-Meteo alone. ECCC is not asked, even near the border.
  - ECCC observations over 3 hours old and forecasts over 24 hours old are left out, with a note on the screen. The collection is marked experimental, and a site was seen that hadn't updated in two weeks.
  - Every row names its source, and lists the fields filled from the other one. Open-Meteo's "current" values are model estimates and labelled so.
- **Alerts:** only those in force whose polygon contains the place. If they can't be read, the screen says "Alerts unavailable", never "none". Outside Canada it says they aren't covered.
- **Fetched on request and cached, not stored**, the same exception as flights (0005): forecasts 10 min, alerts 2 min, radar times 2 min, place searches a day. After a failure the last answer is served with its error, and the source is asked again after a minute (radar: 30 s).
- **Radar tiles are proxied** through `/api/weather/radar/...`, so the page only talks to our API. The proxy serves only times the source lists and zooms up to 8 (1 km pixels), keeps 600 tiles in memory and sends at most 6 requests at once. MapLibre adds the session token to our own origin's requests only.

## Consequences
- ECCC's day and night periods are joined into days, so its low is the coming night's; Open-Meteo's is the calendar day's minimum. A filled low can differ slightly in meaning.
- "Feels like" is humidex or wind chill from ECCC, apparent temperature from Open-Meteo.
- ECCC's usage policy page could not be read when this was written. The service lists no fees or access constraints, but check for request limits.
- Test fixtures follow the real responses' structure but are written by hand. `make check-weather` tests the live sources.
- Not covered: alerts outside Canada, radar outside North America, weather history as series for G.
