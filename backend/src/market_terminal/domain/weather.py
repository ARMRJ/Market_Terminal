"""Weather models and the interfaces weather sources implement (docs/adr/0007)."""

from __future__ import annotations

from typing import Literal, Protocol

#: The radar composite converted to a rain rate (mm/h) or a snowfall rate (cm/h).
RadarKind = Literal["rain", "snow"]


class RadarSource(Protocol):
    """Radar images by time (Environment Canada, ...)."""

    #: Shown to the user, e.g. "Environment and Climate Change Canada".
    source_label: str

    def frames(self, kind: RadarKind) -> list[int]:
        """Times with an image, unix seconds, oldest first."""
        ...

    def tile(self, kind: RadarKind, time: int, z: int, x: int, y: int) -> bytes:
        """A 256 px Web Mercator PNG tile of the frame at `time`."""
        ...

    def legend(self, kind: RadarKind) -> bytes:
        """The colour scale, PNG."""
        ...
