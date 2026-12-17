"""Exact WGS84 <-> ECEF <-> local ENU (East-North-Up) projection & polygon subdivision."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Iterable, List, Sequence, Tuple

import numpy as np

# WGS84 ellipsoid constants
_WGS84_A = 6378137.0
_WGS84_F = 1.0 / 298.257223563
_WGS84_E2 = _WGS84_F * (2.0 - _WGS84_F)


@dataclass(frozen=True)
class EnuOrigin:
    lat_deg: float
    lon_deg: float
    alt_m: float = 0.0

    @property
    def lat_rad(self) -> float:
        return math.radians(self.lat_deg)

    @property
    def lon_rad(self) -> float:
        return math.radians(self.lon_deg)


def wgs84_to_ecef(lat_deg: float, lon_deg: float, alt_m: float) -> np.ndarray:
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    sin_lat = math.sin(lat)
    cos_lat = math.cos(lat)
    sin_lon = math.sin(lon)
    cos_lon = math.cos(lon)

    n = _WGS84_A / math.sqrt(1.0 - _WGS84_E2 * sin_lat * sin_lat)
    x = (n + alt_m) * cos_lat * cos_lon
    y = (n + alt_m) * cos_lat * sin_lon
    z = (n * (1.0 - _WGS84_E2) + alt_m) * sin_lat
    return np.array([x, y, z], dtype=np.float64)


def ecef_to_enu_matrix(origin: EnuOrigin) -> np.ndarray:
    sin_lat = math.sin(origin.lat_rad)
    cos_lat = math.cos(origin.lat_rad)
    sin_lon = math.sin(origin.lon_rad)
    cos_lon = math.cos(origin.lon_rad)
    return np.array(
        [
            [-sin_lon, cos_lon, 0.0],
            [-sin_lat * cos_lon, -sin_lat * sin_lon, cos_lat],
            [cos_lat * cos_lon, cos_lat * sin_lon, sin_lat],
        ],
        dtype=np.float64,
    )


def wgs84_to_enu(
    lat_deg: float, lon_deg: float, alt_m: float, origin: EnuOrigin
) -> np.ndarray:
    """Convert a WGS84 point (lat, lon, alt_m) to local ENU meters [East, North, Up]."""
    p_ecef = wgs84_to_ecef(lat_deg, lon_deg, alt_m)
    o_ecef = wgs84_to_ecef(origin.lat_deg, origin.lon_deg, origin.alt_m)
    rot = ecef_to_enu_matrix(origin)
    return rot @ (p_ecef - o_ecef)


def wgs84_batch_to_enu(
    points_lat_lon_alt: Sequence[Tuple[float, float, float]],
    origin: EnuOrigin,
) -> np.ndarray:
    """Vectorized conversion of N (lat, lon, alt_m) points to (N, 3) ENU meters."""
    if not points_lat_lon_alt:
        return np.zeros((0, 3), dtype=np.float64)
    arr = np.asarray(points_lat_lon_alt, dtype=np.float64)
    lat = np.radians(arr[:, 0])
    lon = np.radians(arr[:, 1])
    alt = arr[:, 2]

    sin_lat = np.sin(lat)
    cos_lat = np.cos(lat)
    sin_lon = np.sin(lon)
    cos_lon = np.cos(lon)

    n = _WGS84_A / np.sqrt(1.0 - _WGS84_E2 * sin_lat * sin_lat)
    x = (n + alt) * cos_lat * cos_lon
    y = (n + alt) * cos_lat * sin_lon
    z = (n * (1.0 - _WGS84_E2) + alt) * sin_lat
    ecef = np.stack([x, y, z], axis=1)

    o_ecef = wgs84_to_ecef(origin.lat_deg, origin.lon_deg, origin.alt_m)
    rot = ecef_to_enu_matrix(origin)
    return (ecef - o_ecef) @ rot.T


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371008.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def subdivide_polygon_wgs84(
    ring_lon_lat: Sequence[Tuple[float, float]],
    max_segment_meters: float = 5.0,
) -> List[Tuple[float, float]]:
    """Subdivide long polygon edges so borders hug sloped 3D terrain cleanly."""
    if len(ring_lon_lat) < 3:
        return list(ring_lon_lat)

    pts = list(ring_lon_lat)
    # Remove duplicate closing vertex if present; we iterate cyclically
    if (
        len(pts) > 1
        and abs(pts[0][0] - pts[-1][0]) < 1e-10
        and abs(pts[0][1] - pts[-1][1]) < 1e-10
    ):
        pts = pts[:-1]

    out: List[Tuple[float, float]] = []
    n = len(pts)
    for i in range(n):
        lon1, lat1 = pts[i]
        lon2, lat2 = pts[(i + 1) % n]
        dist = haversine_meters(lat1, lon1, lat2, lon2)
        steps = max(1, int(math.ceil(dist / max_segment_meters)))
        for s in range(steps):
            t = s / steps
            out.append((lon1 + (lon2 - lon1) * t, lat1 + (lat2 - lat1) * t))
    return out


def compute_geodesic_area_acres(ring_lon_lat: Sequence[Tuple[float, float]]) -> float:
    """Compute horizontal ground area of a WGS84 polygon in US acres via local ENU shoelace."""
    if len(ring_lon_lat) < 3:
        return 0.0
    lons = [p[0] for p in ring_lon_lat]
    lats = [p[1] for p in ring_lon_lat]
    origin = EnuOrigin(lat_deg=float(np.mean(lats)), lon_deg=float(np.mean(lons)), alt_m=0.0)
    enu = wgs84_batch_to_enu([(lat, lon, 0.0) for lon, lat in ring_lon_lat], origin)
    x = enu[:, 0]
    y = enu[:, 1]
    area_sq_m = 0.5 * abs(float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))))
    return area_sq_m / 4046.8564224
