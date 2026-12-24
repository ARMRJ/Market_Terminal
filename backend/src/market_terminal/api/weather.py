"""Weather: radar frames and tiles for FLY.

Not stored, like flights (docs/adr/0005, 0007): answers pass through short caches. Tiles are
proxied so the page only ever talks to our API.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from market_terminal.domain.weather import RadarKind, RadarSource

router = APIRouter(prefix="/weather", tags=["weather"])
log = logging.getLogger(__name__)

#: A new radar image appears every 6 minutes.
FRAMES_TTL_S = 120.0
#: After a failure, wait this long before asking again.
FRAMES_RETRY_S = 30.0
#: Tiles kept in memory: an hour of frames for a couple of views (a few KB each).
MAX_TILES = 600
#: The composite has 1 km pixels; deeper zooms would only enlarge them. The map does that.
MAX_ZOOM = 8


class RadarFrames(BaseModel):
    kind: RadarKind
    #: Unix seconds of each image, oldest first. Empty if none were ever fetched.
    frames: list[int]
    #: Deepest zoom level tiles are served for.
    max_zoom: int
    source: str
    #: Why the list is missing or older than it should be.
    error: str | None


class RadarFeed:
    """Caches the frame list, tiles and legends of a radar source."""

    def __init__(self, source: RadarSource, clock: Callable[[], float] = time.monotonic) -> None:
        self.source = source
        self._now = clock
        self._frames: dict[RadarKind, list[int]] = {}
        self._errors: dict[RadarKind, str | None] = {}
        self._next: dict[RadarKind, float] = {}
        self._tiles: OrderedDict[tuple[RadarKind, int, int, int, int], bytes] = OrderedDict()
        self._legends: dict[RadarKind, bytes] = {}
        self._frames_lock = threading.Lock()
        self._tiles_lock = threading.Lock()

    def frames(self, kind: RadarKind) -> RadarFrames:
        with self._frames_lock:
            if self._now() >= self._next.get(kind, float("-inf")):
                try:
                    self._frames[kind] = self.source.frames(kind)
                    self._errors[kind] = None
                    ttl = FRAMES_TTL_S
                except Exception as e:  # keep the frames we had
                    log.warning("Radar frames failed: %s", e)
                    self._errors[kind] = f"Could not load radar from {self.source.source_label}"
                    ttl = FRAMES_RETRY_S
                self._next[kind] = self._now() + ttl
            return RadarFrames(
                kind=kind,
                frames=self._frames.get(kind, []),
                max_zoom=MAX_ZOOM,
                source=self.source.source_label,
                error=self._errors.get(kind),
            )

    def tile(self, kind: RadarKind, frame: int, z: int, x: int, y: int) -> bytes | None:
        """A tile, or None if there's no such frame or tile."""
        if not (0 <= z <= MAX_ZOOM and 0 <= x < 2**z and 0 <= y < 2**z):
            return None
        key = (kind, frame, z, x, y)
        with self._tiles_lock:
            if key in self._tiles:
                self._tiles.move_to_end(key)
                return self._tiles[key]
        if frame not in self.frames(kind).frames:
            return None
        png = self.source.tile(kind, frame, z, x, y)  # not under the lock: tiles load in parallel
        with self._tiles_lock:
            self._tiles[key] = png
            while len(self._tiles) > MAX_TILES:
                self._tiles.popitem(last=False)
        return png

    def legend(self, kind: RadarKind) -> bytes:
        if kind not in self._legends:
            self._legends[kind] = self.source.legend(kind)
        return self._legends[kind]


def get_radar(request: Request) -> RadarFeed:
    return request.app.state.radar


RadarDep = Annotated[RadarFeed, Depends(get_radar)]


class PngResponse(Response):
    media_type = "image/png"


def _png(content: bytes) -> PngResponse:
    # An image for a given time never changes.
    return PngResponse(content, headers={"Cache-Control": "private, max-age=3600"})


@router.get("/radar/{kind}")
def get_radar_frames(radar: RadarDep, kind: RadarKind) -> RadarFrames:
    """Times with a radar image, about the last 3 hours in steps of 6 minutes."""
    return radar.frames(kind)


@router.get("/radar/{kind}/legend.png", response_class=PngResponse)
def get_radar_legend(radar: RadarDep, kind: RadarKind) -> PngResponse:
    """The radar colour scale."""
    try:
        return _png(radar.legend(kind))
    except Exception as e:
        raise HTTPException(502, "Could not load the radar legend") from e


@router.get("/radar/{kind}/{frame}/{z}/{x}/{y}.png", response_class=PngResponse)
def get_radar_tile(
    radar: RadarDep, kind: RadarKind, frame: int, z: int, x: int, y: int
) -> PngResponse:
    """A 256 px Web Mercator tile of the image at `frame` (a time from `/radar/{kind}`)."""
    try:
        png = radar.tile(kind, frame, z, x, y)
    except Exception as e:
        log.warning("Radar tile failed: %s", e)
        raise HTTPException(502, "Could not load a radar tile") from e
    if png is None:
        raise HTTPException(404, "No such radar tile")
    return _png(png)
