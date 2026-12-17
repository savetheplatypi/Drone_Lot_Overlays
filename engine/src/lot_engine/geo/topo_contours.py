"""3D Topographic Elevation Contour Generator from cached DEM tiles.

Generates crisp 3D ENU elevation contour lines (minor 10m + major 50m index contours)
covering the mountainside around the KML lots so users can toggle a live 3D topo wireframe
in the viewport to visually verify terrain height & canopy offset against the drone footage.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Tuple

import cv2
import numpy as np

from .dem_provider import DemProvider
from .enu_projection import EnuOrigin, wgs84_batch_to_enu


def generate_topo_and_terrain_enu(
    origin: EnuOrigin,
    dem: DemProvider,
    radius_meters: float = 420.0,
    grid_size: int = 96,
    interval_m: float = 10.0,
    major_interval_m: float = 50.0,
    datum_bias_m: float = 0.0,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Sample a DEM grid around `origin` and return BOTH:
    1. Smooth 3D ENU elevation contour polylines (minor 10m + major 50m)
    2. Compact 3D ENU terrain heightfield grid for Three.js depth occlusion & exact interior lot draping.
    """
    dlat = radius_meters / 111320.0
    dlon = radius_meters / (111320.0 * max(0.2, math.cos(math.radians(origin.lat_deg))))

    lats = np.linspace(origin.lat_deg - dlat, origin.lat_deg + dlat, grid_size)
    lons = np.linspace(origin.lon_deg - dlon, origin.lon_deg + dlon, grid_size)
    lon_grid, lat_grid = np.meshgrid(lons, lats)  # shape (grid_size, grid_size)

    flat_pts = list(zip(lat_grid.ravel().tolist(), lon_grid.ravel().tolist()))
    elevs = np.asarray(
        dem.sample_elevations(flat_pts, refine_us_anchor=False, datum_bias_m=datum_bias_m),
        dtype=np.float64,
    ).reshape(grid_size, grid_size)

    # Light Gaussian smooth (sigma=0.8) so 30m DEM stairs become smooth natural mountain contours
    elevs_smooth = cv2.GaussianBlur(elevs.astype(np.float32), (5, 5), 0.8).astype(np.float64)

    # Precompute ENU E, N, U coordinates for the grid
    enu_grid = wgs84_batch_to_enu(
        [(la, lo, float(al)) for (la, lo), al in zip(flat_pts, elevs_smooth.ravel().tolist())],
        origin,
    ).reshape(grid_size, grid_size, 3)

    e_min, e_max = float(elevs_smooth.min()), float(elevs_smooth.max())
    start_level = math.ceil(e_min / interval_m) * interval_m
    end_level = math.floor(e_max / interval_m) * interval_m

    e_axis = enu_grid[0, :, 0]  # East across columns (x)
    n_axis = enu_grid[:, 0, 1]  # North across rows (y)

    # Export full 96x96 heightfield (~8.8m spacing) for sharper close-to-ground lot draping & occlusion
    mesh_n = grid_size
    z_rel_full = (enu_grid[:, :, 2]).astype(np.float32)
    z_rel_mesh = z_rel_full if mesh_n == grid_size else cv2.resize(z_rel_full, (mesh_n, mesh_n), interpolation=cv2.INTER_LINEAR)
    terrain_grid = {
        "rows": mesh_n,
        "cols": mesh_n,
        "eMin": round(float(e_axis[0]), 2),
        "eMax": round(float(e_axis[-1]), 2),
        "nMin": round(float(n_axis[0]), 2),
        "nMax": round(float(n_axis[-1]), 2),
        "zValues": [round(float(z), 2) for z in z_rel_mesh.ravel().tolist()],
    }

    if end_level < start_level:
        return [], terrain_grid

    levels = np.arange(start_level, end_level + 0.1, interval_m)
    if len(levels) > 65:
        interval_m *= 2.0
        levels = np.arange(
            math.ceil(e_min / interval_m) * interval_m,
            math.floor(e_max / interval_m) * interval_m + 0.1,
            interval_m,
        )

    contours_out: List[Dict[str, Any]] = []
    for lvl in levels:
        mask = (elevs_smooth >= lvl).astype(np.uint8) * 255
        found, _ = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        u_rel = float(lvl - origin.alt_m)
        is_major = bool(
            abs(round(float(lvl) / major_interval_m) * major_interval_m - float(lvl)) < 0.01
        )

        for cnt in found:
            if len(cnt) < 4:
                continue
            pts_px = cnt.reshape(-1, 2)
            segment: List[List[float]] = []
            for cx_i, cy_i in pts_px:
                on_border = (
                    cx_i <= 0
                    or cx_i >= grid_size - 1
                    or cy_i <= 0
                    or cy_i >= grid_size - 1
                )
                if on_border:
                    if len(segment) >= 3:
                        contours_out.append(
                            {
                                "elevationM": round(float(lvl), 1),
                                "isMajor": is_major,
                                "pointsEnu": segment,
                            }
                        )
                    segment = []
                else:
                    e_val = float(e_axis[cx_i])
                    n_val = float(n_axis[cy_i])
                    segment.append([round(e_val, 2), round(n_val, 2), round(u_rel, 2)])

            if len(segment) >= 3:
                contours_out.append(
                    {
                        "elevationM": round(float(lvl), 1),
                        "isMajor": is_major,
                        "pointsEnu": segment,
                    }
                )

    return contours_out, terrain_grid


def generate_topo_contours_enu(
    origin: EnuOrigin,
    dem: DemProvider,
    radius_meters: float = 420.0,
    grid_size: int = 96,
    interval_m: float = 10.0,
    major_interval_m: float = 50.0,
    datum_bias_m: float = 0.0,
) -> List[Dict[str, Any]]:
    """Backwards-compatible wrapper returning only the contour polylines."""
    contours, _ = generate_topo_and_terrain_enu(
        origin=origin,
        dem=dem,
        radius_meters=radius_meters,
        grid_size=grid_size,
        interval_m=interval_m,
        major_interval_m=major_interval_m,
        datum_bias_m=datum_bias_m,
    )
    return contours
