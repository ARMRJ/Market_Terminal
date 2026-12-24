"""Environment and Climate Change Canada open data (MSC GeoMet). Free, no key.

Radar: WMS at geo.weather.gc.ca/geomet. The North American composite comes as two layers,
the same echoes converted to a rain rate or a snowfall rate. GetCapabilities lists the times
that have an image as an ISO 8601 interval, about 3 hours in steps of 6 minutes:
    <Dimension name="time" ... nearestValue="0">2026-12-24T14:36:00Z/2026-12-24T17:36:00Z/PT6M
With nearestValue=0 only exactly those times can be asked for. WMS reports errors as XML,
sometimes with status 200, so the content type is checked.
"""

from __future__ import annotations

import re
import threading
import xml.etree.ElementTree as ET
from datetime import UTC, datetime

import httpx

from market_terminal.domain.weather import RadarKind

WMS_URL = "https://geo.weather.gc.ca/geomet"
SOURCE_LABEL = "Environment and Climate Change Canada"
RADAR_LAYERS: dict[RadarKind, str] = {"rain": "RADAR_1KM_RRAI", "snow": "RADAR_1KM_RSNO"}
TIMEOUT_S = 20
#: Requests running at once, however many tiles the map asks for: it's a shared public service.
MAX_CONCURRENT = 6
TILE_PX = 256
#: Half the width of the Web Mercator world, metres.
MERCATOR_M = 20037508.342789244
#: Guards against a malformed interval producing an endless list.
MAX_FRAMES = 500


def _unix(iso: str) -> int:
    return int(datetime.fromisoformat(iso.strip()).timestamp())


def _step_seconds(duration: str) -> int:
    m = re.fullmatch(r"PT(?:(\d+)H)?(?:(\d+)M)?", duration.strip())
    seconds = int(m[1] or 0) * 3600 + int(m[2] or 0) * 60 if m else 0
    if seconds <= 0:
        raise ValueError(f"Unexpected radar time step {duration!r}")
    return seconds


def parse_times(dimension: str) -> list[int]:
    """Unix times in a WMS time dimension: `start/end/step` or a comma-separated list."""
    times: set[int] = set()
    for part in dimension.split(","):
        bits = part.strip().split("/")
        if len(bits) == 3:
            times.update(range(_unix(bits[0]), _unix(bits[1]) + 1, _step_seconds(bits[2])))
        elif bits != [""]:
            times.add(_unix(bits[0]))
    return sorted(times)[-MAX_FRAMES:]


def parse_radar_times(xml: bytes, layer: str) -> list[int]:
    """The times `layer` has images for, from a GetCapabilities document."""
    for node in ET.fromstring(xml).findall(".//{*}Layer"):
        if node.findtext("{*}Name") != layer:
            continue
        for dim in node.findall("{*}Dimension"):
            if dim.get("name") == "time" and dim.text:
                return parse_times(dim.text)
    raise ValueError(f"No times listed for radar layer {layer}")


def tile_bbox(z: int, x: int, y: int) -> str:
    """EPSG:3857 bounds of a map tile, as WMS wants them: minx,miny,maxx,maxy."""
    size = 2 * MERCATOR_M / 2**z
    left, top = -MERCATOR_M + x * size, MERCATOR_M - y * size
    return f"{left:.4f},{top - size:.4f},{left + size:.4f},{top:.4f}"


class EnvironmentCanada:
    source_label = SOURCE_LABEL

    def __init__(self, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(timeout=TIMEOUT_S)
        self._slots = threading.BoundedSemaphore(MAX_CONCURRENT)

    def _wms(self, request: str, params: dict[str, str | int]) -> httpx.Response:
        with self._slots:
            response = self._client.get(
                WMS_URL,
                params={"SERVICE": "WMS", "VERSION": "1.3.0", "REQUEST": request, **params},
            )
        response.raise_for_status()
        return response

    def _image(self, request: str, params: dict[str, str | int]) -> bytes:
        response = self._wms(request, {**params, "FORMAT": "image/png"})
        if not response.headers.get("content-type", "").startswith("image/png"):
            raise ValueError("The radar service answered with an error instead of an image")
        return response.content

    def frames(self, kind: RadarKind) -> list[int]:
        layer = RADAR_LAYERS[kind]
        return parse_radar_times(self._wms("GetCapabilities", {"LAYER": layer}).content, layer)

    def tile(self, kind: RadarKind, time: int, z: int, x: int, y: int) -> bytes:
        return self._image(
            "GetMap",
            {
                "LAYERS": RADAR_LAYERS[kind],
                "STYLES": "",
                "CRS": "EPSG:3857",
                "BBOX": tile_bbox(z, x, y),
                "WIDTH": TILE_PX,
                "HEIGHT": TILE_PX,
                "TRANSPARENT": "TRUE",
                "TIME": datetime.fromtimestamp(time, UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            },
        )

    def legend(self, kind: RadarKind) -> bytes:
        return self._image(
            "GetLegendGraphic", {"LAYER": RADAR_LAYERS[kind], "SLD_VERSION": "1.1.0"}
        )
