# 0005: Live flight map (FLY) from OpenSky, drawn with MapLibre GL

Status: accepted (2026-12-22)

## Context
The user wants a page showing flights on a map in real time, as a terminal function. Aircraft positions change every few seconds and aren't time series, so they don't fit the store-then-serve path used for market data.

## Decision
- **Source:** OpenSky Network `GET /api/states/all` (free, ADS-B). Everything OpenSky-specific stays in `adapters/opensky.py` behind the `FlightSource` port, so another feed (ADS-B Exchange, a paid API) can replace it.
  - Anonymous use: about 400 credits a day, 10 s data resolution. With a free account's API client (`MT_OPENSKY_CLIENT_ID`, `MT_OPENSKY_CLIENT_SECRET`, OAuth2 client credentials): about 4000 credits, 5 s.
  - A request costs 1 to 4 credits by area: up to 25 square degrees 1, up to 100 2, up to 400 3, more (or the world) 4.
- **Proxied, not stored:** `GET /api/flights?lamin&lomin&lamax&lomax` calls the source on the request path, an exception to "no provider calls on user requests". It goes through a cache (`api/flights.py`, `FlightFeed`) that:
  - rounds the box outward to whole degrees and fetches each box at most once per `min_interval` (the source's resolution, or `MT_FLIGHTS_MIN_INTERVAL_SECONDS` if higher), however many panels poll;
  - fetches the whole world for boxes over 400 square degrees (same price) and serves any box from a fresh world answer;
  - after a 429, stops calling until the source's retry time and serves the last positions with `retry_after` and `error`;
  - reports remaining credits (`X-Rate-Limit-Remaining`) so the UI can show them.
- **Map:** MapLibre GL JS (WebGL). One GeoJSON symbol layer handles ~10k aircraft, which DOM-marker libraries (Leaflet) don't. Basemap: CARTO Dark Matter vector style (free, no key, OpenStreetMap data), matching the dark theme. If it can't load, planes show on a plain background. MapLibre code lives only in `frontend/src/charts/flightMap.ts`.
- **Motion:** between polls the front end dead-reckons each plane from its last report (speed and track), capped at 75 s, so planes move smoothly instead of jumping every 10 s.

- **Route and times (details card):** `GET /api/flights/route?callsign&icao24`, looked up only when a plane is clicked and cached per callsign (10 min; unknown flights 30 min; failures not cached), so the AeroDataBox free tier (a few hundred lookups a month) lasts. Sources in order, behind the `RouteSource` port:
  - AeroDataBox (RapidAPI, key optional): scheduled, revised and runway (actual) departure and arrival times, gates, aircraft model. Picks the leg being flown from the callsign's legs (same aircraft, airborne status first).
  - adsbdb (free, keyless): origin and destination airports only. The front end then estimates arrival from the distance left and ground speed, labelled as such.
  OpenSky's own flights endpoints were not used: they are filled by a nightly batch, so they don't have flights in progress.

## Consequences
- Anonymous credits run out fast with big views: a world view polled every 10 s uses 400 credits in about 17 minutes. The default view is regional (about 2 credits a request) and the strip shows credits left and the cost per request. Set up an API client for longer sessions.
- The map needs internet access for basemap tiles as well as flight data.
- The front-end bundle grows by about 1 MB (MapLibre); code-split screens if start-up time matters.
