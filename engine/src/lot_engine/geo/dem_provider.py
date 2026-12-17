"""Pluggable 3D Elevation (DEM) provider with disk tile cache.

Supports:
- AWS Open Data Terrarium Terrain RGB tiles (global, free, fast tile-based bilinear interpolation)
- USGS 3DEP Elevation Point Query / National Map (US high-res 1m-10m refinement)
- Mapbox Terrain-RGB (when user supplies a Mapbox token)
"""

from __future__ import annotations

import io
import math
import os
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import httpx
import numpy as np
from PIL import Image


def _default_cache_dir() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".cache"))
    d = base / "DroneLotOverlays" / "dem_cache"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _lat_lon_to_tile_xy(lat_deg: float, lon_deg: float, zoom: int) -> Tuple[float, float]:
    lat_rad = math.radians(max(-85.05112878, min(85.05112878, lat_deg)))
    n = 2.0 ** zoom
    xtile = (lon_deg + 180.0) / 360.0 * n
    ytile = (1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n
    return xtile, ytile


class DemProvider:
    """Fetches and caches DEM tiles, returning smooth bilinear-interpolated elevations in meters."""

    def __init__(
        self,
        provider: str = "usgs_3dep_and_terrarium",
        mapbox_token: Optional[str] = None,
        cache_dir: Optional[Path] = None,
        zoom: int = 14,
    ) -> None:
        self.provider = provider
        self.mapbox_token = mapbox_token
        self.cache_dir = cache_dir or _default_cache_dir()
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.zoom = zoom
        self._mem_cache: Dict[Tuple[str, int, int, int], np.ndarray] = {}

    def _tile_url(self, mode: str, z: int, x: int, y: int) -> str:
        if mode == "mapbox_terrain" and self.mapbox_token:
            return (
                f"https://api.mapbox.com/v4/mapbox.terrain-rgb/{z}/{x}/{y}.pngraw"
                f"?access_token={self.mapbox_token}"
            )
        # AWS Open Data Mapzen/Terrarium Terrain RGB (public, free, commercial-friendly)
        return f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"

    def _decode_tile(self, mode: str, img_bytes: bytes) -> np.ndarray:
        img = Image.open(io.BytesIO(img_bytes)).convert("RGB")
        rgb = np.asarray(img, dtype=np.float64)
        r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
        if mode == "mapbox_terrain":
            return -10000.0 + ((r * 65536.0 + g * 256.0 + b) * 0.1)
        # Terrarium encoding: (R * 256 + G + B / 256) - 32768
        return (r * 256.0 + g + b / 256.0) - 32768.0

    def _fetch_tile(self, mode: str, z: int, x: int, y: int) -> np.ndarray:
        key = (mode, z, x, y)
        if key in self._mem_cache:
            return self._mem_cache[key]

        tile_path = self.cache_dir / mode / str(z) / str(x) / f"{y}.png"
        if tile_path.exists():
            arr = self._decode_tile(mode, tile_path.read_bytes())
            self._mem_cache[key] = arr
            return arr

        url = self._tile_url(mode, z, x, y)
        with httpx.Client(timeout=15.0, follow_redirects=True) as client:
            resp = client.get(url)
            resp.raise_for_status()
            raw = resp.content

        tile_path.parent.mkdir(parents=True, exist_ok=True)
        tile_path.write_bytes(raw)
        arr = self._decode_tile(mode, raw)
        self._mem_cache[key] = arr
        return arr

    def _sample_tile_bilinear(self, tile: np.ndarray, fx: float, fy: float) -> float:
        h, w = tile.shape
        px = np.clip(fx * (w - 1), 0.0, w - 1.0001)
        py = np.clip(fy * (h - 1), 0.0, h - 1.0001)
        x0 = int(math.floor(px))
        y0 = int(math.floor(py))
        x1 = min(x0 + 1, w - 1)
        y1 = min(y0 + 1, h - 1)
        dx = px - x0
        dy = py - y0
        v00 = tile[y0, x0]
        v10 = tile[y0, x1]
        v01 = tile[y1, x0]
        v11 = tile[y1, x1]
        return float(
            v00 * (1 - dx) * (1 - dy)
            + v10 * dx * (1 - dy)
            + v01 * (1 - dx) * dy
            + v11 * dx * dy
        )

    def _query_usgs_3dep_point(self, lat_deg: float, lon_deg: float) -> Optional[float]:
        """Optional single-point USGS 3DEP high-res US elevation query (meters)."""
        url = (
            "https://epqs.nationalmap.gov/v1/json"
            f"?x={lon_deg:.8f}&y={lat_deg:.8f}&wkid=4326&units=Meters&includeDate=false"
        )
        try:
            with httpx.Client(timeout=6.0) as client:
                r = client.get(url)
                if r.status_code == 200:
                    val = r.json().get("value")
                    if val is not None and float(val) > -10000:
                        return float(val)
        except Exception:
            return None
        return None

    def compute_us_datum_bias(self, lat_deg: float, lon_deg: float) -> float:
        """Compute local USGS 3DEP minus Terrarium elevation datum bias (meters) once per area."""
        if self.provider != "usgs_3dep_and_terrarium":
            return 0.0
        if not (24.0 <= lat_deg <= 50.0 and -125.0 <= lon_deg <= -66.0):
            return 0.0
        usgs_val = self._query_usgs_3dep_point(lat_deg, lon_deg)
        if usgs_val is None:
            return 0.0
        xt, yt = _lat_lon_to_tile_xy(lat_deg, lon_deg, self.zoom)
        tx, ty = int(math.floor(xt)), int(math.floor(yt))
        try:
            tile = self._fetch_tile("aws_terrarium", self.zoom, tx, ty)
            tile_center = self._sample_tile_bilinear(tile, xt - tx, yt - ty)
            bias = usgs_val - tile_center
            return bias if abs(bias) < 80.0 else 0.0
        except Exception:
            return 0.0

    def sample_elevations(
        self,
        lat_lon_points: Sequence[Tuple[float, float]],
        refine_us_anchor: bool = False,
        datum_bias_m: Optional[float] = None,
    ) -> List[float]:
        """Return elevation in meters above sea level (WGS84/EGM approx) for each (lat, lon).

        Uses fast cached Terrain-RGB tiles for all points (hundreds of polygon vertices in ms)
        and applies a consistent USGS 3DEP vertical datum bias when requested.
        """
        if not lat_lon_points:
            return []

        tile_mode = (
            "mapbox_terrain"
            if (self.provider == "mapbox_terrain" and self.mapbox_token)
            else "aws_terrarium"
        )
        elevs: List[float] = []
        for lat, lon in lat_lon_points:
            xt, yt = _lat_lon_to_tile_xy(lat, lon, self.zoom)
            tx, ty = int(math.floor(xt)), int(math.floor(yt))
            fx, fy = xt - tx, yt - ty
            try:
                tile = self._fetch_tile(tile_mode, self.zoom, tx, ty)
                elevs.append(self._sample_tile_bilinear(tile, fx, fy))
            except Exception:
                elevs.append(0.0)

        bias = datum_bias_m
        if bias is None and refine_us_anchor and elevs:
            mean_lat = float(np.mean([p[0] for p in lat_lon_points]))
            mean_lon = float(np.mean([p[1] for p in lat_lon_points]))
            bias = self.compute_us_datum_bias(mean_lat, mean_lon)

        if bias:
            elevs = [e + bias for e in elevs]
        return elevs
