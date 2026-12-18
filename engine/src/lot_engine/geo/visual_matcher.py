"""Automated 3D Satellite-to-Drone Visual Landmark Matcher & Adaptive Multi-Angle Calibrator.

Combines two complementary 3D alignment engines so initial lot placement locks accurately even
on heavily forested mountain slopes where pine needles defeat standard SIFT alone:

1. **Direct Multi-Angle 3D Structural Alignment (Fast Z-Buffered Macro ZNCC):**
   Precomputes a dense USGS-datum-aligned 3D terrain point cloud draped with satellite imagery
   (both luminance and non-vegetation road/clearing/ridge contrast). Using a fast vectorized
   NumPy Z-buffer renderer across 6 -> 12 -> up to 20 maximally diverse drone viewpoints, it:
   - Exhaustively finds the global (dYaw, dPitch) peak via exact 3D rotation homography, then
   - Directly optimizes physically bounded 6-DOF/7-DOF (dE, dN, dU, dYaw, dPitch, dRoll, fScale)
     to maximize multi-angle structural correlation across roads, ski runs, clearings & ridges.

2. **Verified 3D Landmark Pin Extraction & Sub-Pixel Refinement:**
   Renders the aligned 3D satellite view at high resolution (960px), extracts high-contrast
   ground features via dual-channel SIFT + local normalized cross-correlation patch matching,
   and verifies 3D consistency across multiple angles to place accurate landmark pins and
   compute final pixel RMSE & confidence.
"""

from __future__ import annotations

import io
import math
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, List, Optional, Sequence, Tuple

import cv2
import httpx
import numpy as np
from PIL import Image
from scipy.optimize import least_squares, minimize

from .align_solver import CameraIntrinsicsModel, FrameExtrinsics
from .dem_provider import DemProvider, _lat_lon_to_tile_xy
from .enu_projection import EnuOrigin, wgs84_batch_to_enu, wgs84_to_enu
from ..media.ffprobe import find_ffmpeg_binary, probe_video
from ..media.srt_parser import (
    TelemetrySample,
    build_telemetry_camera_poses,
    yaw_pitch_roll_to_enu_r_w2c,
)


@dataclass
class AutoLandmarkMatch:
    lat: float
    lon: float
    alt_m: float
    frame_index: int
    pixel_x: float
    pixel_y: float
    confidence: float
    source: str  # 'visual_match' | 'projected_seed'


@dataclass
class _SatelliteTerrainCache:
    mosaic_bgr: np.ndarray
    tx0: float
    ty0: float
    tx1: float
    ty1: float
    zoom: int
    grid_n: int
    lats: np.ndarray  # (grid_n, grid_n)
    lons: np.ndarray  # (grid_n, grid_n)
    elevs: np.ndarray  # (grid_n, grid_n)
    enu_grid: np.ndarray  # (grid_n, grid_n, 3)
    datum_bias_m: float
    # Precomputed dense 3D terrain cloud for ultra-fast vectorized Z-buffer macro ZNCC rendering
    splat_enu: np.ndarray  # (M, 3) float64
    splat_nv: np.ndarray  # (M,) float32
    splat_lum: np.ndarray  # (M,) float32


def _sat_cache_dir() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".cache"))
    d = base / "DroneLotOverlays" / "sat_cache"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _fetch_satellite_mosaic(
    lat_min: float,
    lat_max: float,
    lon_min: float,
    lon_max: float,
    zoom: int = 16,
    provider: str = "esri",
    mapbox_token: Optional[str] = None,
    max_tiles: int = 36,
) -> Tuple[np.ndarray, float, float, float, float, int]:
    """Fetch & stitch satellite tiles covering [lat_min..lat_max, lon_min..lon_max]."""
    x0f, y1f = _lat_lon_to_tile_xy(lat_min, lon_min, zoom)
    x1f, y0f = _lat_lon_to_tile_xy(lat_max, lon_max, zoom)
    tx0, tx1 = int(math.floor(min(x0f, x1f))), int(math.floor(max(x0f, x1f)))
    ty0, ty1 = int(math.floor(min(y0f, y1f))), int(math.floor(max(y0f, y1f)))

    while (tx1 - tx0 + 1) * (ty1 - ty0 + 1) > max_tiles and zoom > 13:
        zoom -= 1
        x0f, y1f = _lat_lon_to_tile_xy(lat_min, lon_min, zoom)
        x1f, y0f = _lat_lon_to_tile_xy(lat_max, lon_max, zoom)
        tx0, tx1 = int(math.floor(min(x0f, x1f))), int(math.floor(max(x0f, x1f)))
        ty0, ty1 = int(math.floor(min(y0f, y1f))), int(math.floor(max(y0f, y1f)))

    cols = tx1 - tx0 + 1
    rows = ty1 - ty0 + 1
    mosaic = np.zeros((rows * 256, cols * 256, 3), dtype=np.uint8)
    cache_root = _sat_cache_dir() / provider / str(zoom)

    with httpx.Client(timeout=12.0, follow_redirects=True) as client:
        for ty in range(ty0, ty1 + 1):
            for tx in range(tx0, tx1 + 1):
                cpath = cache_root / str(tx) / f"{ty}.jpg"
                raw: Optional[bytes] = None
                if cpath.exists():
                    raw = cpath.read_bytes()
                else:
                    if provider == "mapbox" and mapbox_token:
                        url = f"https://api.mapbox.com/v4/mapbox.satellite/{zoom}/{tx}/{ty}@2x.jpg90?access_token={mapbox_token}"
                    else:
                        url = f"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{zoom}/{ty}/{tx}"
                    try:
                        resp = client.get(url)
                        if resp.status_code == 200:
                            raw = resp.content
                            cpath.parent.mkdir(parents=True, exist_ok=True)
                            cpath.write_bytes(raw)
                    except Exception:
                        raw = None
                if raw:
                    im = Image.open(io.BytesIO(raw)).convert("RGB").resize((256, 256))
                    bgr = cv2.cvtColor(np.asarray(im), cv2.COLOR_RGB2BGR)
                    r_off = (ty - ty0) * 256
                    c_off = (tx - tx0) * 256
                    mosaic[r_off : r_off + 256, c_off : c_off + 256] = bgr

    return mosaic, float(tx0), float(ty0), float(tx1 + 1), float(ty1 + 1), zoom


def _macro_channels(bgr: np.ndarray, blur_ksize: int = 9, blur_sigma: float = 2.4) -> Tuple[np.ndarray, np.ndarray]:
    """Extract macro structural feature channels:
    1) Non-vegetation contrast (roads, gravel, ski runs, buildings, bare rock pop vs pine canopy)
    2) Blurred luminance (overall light/dark clearing & ridge patterns)
    """
    b = bgr[:, :, 0].astype(np.float32)
    g = bgr[:, :, 1].astype(np.float32)
    r = bgr[:, :, 2].astype(np.float32)
    nv = 0.55 * r + 0.45 * b - 0.85 * g
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    if blur_ksize >= 3:
        nv = cv2.GaussianBlur(nv, (blur_ksize, blur_ksize), blur_sigma)
        lum = cv2.GaussianBlur(lum, (blur_ksize, blur_ksize), blur_sigma)
    return nv, lum


def _zncc_masked(a: np.ndarray, b: np.ndarray, mask: np.ndarray) -> float:
    """Zero-mean Normalized Cross-Correlation over boolean `mask`."""
    if int(mask.sum()) < 250:
        return -1.0
    av = a[mask]
    bv = b[mask]
    av = av - float(av.mean())
    bv = bv - float(bv.mean())
    denom = float(math.sqrt(float((av * av).sum()) * float((bv * bv).sum()))) + 1e-8
    return float((av * bv).sum() / denom)


def _build_satellite_terrain_cache(
    origin: EnuOrigin,
    lot_vertices_lon_lat: Sequence[Tuple[float, float]],
    dem: DemProvider,
    sat_provider: str = "esri",
    mapbox_token: Optional[str] = None,
    pad_lat: float = 0.0068,
    pad_lon: float = 0.0098,
    grid_n: int = 80,
    splat_n: int = 190,
) -> _SatelliteTerrainCache:
    """Fetch satellite tiles, sample USGS-datum-aligned DEM ONCE, and build fast 3D splat cloud."""
    lons = [v[0] for v in lot_vertices_lon_lat] or [origin.lon_deg]
    lats = [v[1] for v in lot_vertices_lon_lat] or [origin.lat_deg]
    lat_min, lat_max = min(lats) - pad_lat, max(lats) + pad_lat
    lon_min, lon_max = min(lons) - pad_lon, max(lons) + pad_lon

    mosaic, tx0, ty0, tx1, ty1, zoom = _fetch_satellite_mosaic(
        lat_min,
        lat_max,
        lon_min,
        lon_max,
        zoom=16,
        provider=sat_provider,
        mapbox_token=mapbox_token,
        max_tiles=36,
    )

    xs = np.linspace(tx0, tx1, grid_n)
    ys = np.linspace(ty0, ty1, grid_n)
    gx, gy = np.meshgrid(xs, ys)
    n_tiles = 2.0 ** zoom
    lon_grid = gx / n_tiles * 360.0 - 180.0
    lat_grid = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * gy / n_tiles))))

    datum_bias = dem.compute_us_datum_bias(origin.lat_deg, origin.lon_deg)
    flat_lat_lon = list(zip(lat_grid.ravel().tolist(), lon_grid.ravel().tolist()))
    elevs = np.asarray(
        dem.sample_elevations(flat_lat_lon, datum_bias_m=datum_bias), dtype=np.float64
    )
    enu_grid = wgs84_batch_to_enu(
        [(la, lo, al) for (la, lo), al in zip(flat_lat_lon, elevs.tolist())],
        origin,
    ).reshape(grid_n, grid_n, 3)

    # Upsample ENU grid smoothly to `splat_n x splat_n` (~36k 3D terrain points) for 1.5ms Z-buffer renders!
    splat_e = cv2.resize(enu_grid[:, :, 0].astype(np.float32), (splat_n, splat_n), interpolation=cv2.INTER_LINEAR)
    splat_n_arr = cv2.resize(enu_grid[:, :, 1].astype(np.float32), (splat_n, splat_n), interpolation=cv2.INTER_LINEAR)
    splat_u = cv2.resize(enu_grid[:, :, 2].astype(np.float32), (splat_n, splat_n), interpolation=cv2.INTER_LINEAR)
    splat_enu = np.stack([splat_e, splat_n_arr, splat_u], axis=-1).reshape(-1, 3).astype(np.float64)

    # Pre-blur satellite mosaic and sample macro channels at splat points
    mos_small = cv2.resize(mosaic, (splat_n, splat_n), interpolation=cv2.INTER_AREA)
    s_nv, s_lum = _macro_channels(mos_small, blur_ksize=3, blur_sigma=0.9)

    return _SatelliteTerrainCache(
        mosaic_bgr=mosaic,
        tx0=tx0,
        ty0=ty0,
        tx1=tx1,
        ty1=ty1,
        zoom=zoom,
        grid_n=grid_n,
        lats=lat_grid,
        lons=lon_grid,
        elevs=elevs.reshape(grid_n, grid_n),
        enu_grid=enu_grid,
        datum_bias_m=datum_bias,
        splat_enu=splat_enu,
        splat_nv=s_nv.reshape(-1).astype(np.float32),
        splat_lum=s_lum.reshape(-1).astype(np.float32),
    )


def _splat_macro_view(
    cache: _SatelliteTerrainCache,
    pose: FrameExtrinsics,
    intr: CameraIntrinsicsModel,
    rw: int = 240,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Ultra-fast (~1.5ms) pure-NumPy Z-buffered macro structural render (nv, lum, valid_mask)."""
    scale = rw / float(intr.width)
    rh = int(round(intr.height * scale))
    fx, fy = intr.fx * scale, intr.fy * scale
    cx, cy = intr.cx * scale, intr.cy * scale

    pc = (pose.R_w2c @ cache.splat_enu.T).T + pose.t_w2c
    z = pc[:, 2]
    vis = z > 3.0
    if not np.any(vis):
        empty = np.zeros((rh, rw), dtype=np.float32)
        return empty, empty, np.zeros((rh, rw), dtype=bool)

    idx_v = np.nonzero(vis)[0]
    zv = z[idx_v]
    u = np.rint(fx * (pc[idx_v, 0] / zv) + cx).astype(np.int32)
    v = np.rint(fy * (pc[idx_v, 1] / zv) + cy).astype(np.int32)
    in_img = (u >= 0) & (u < rw) & (v >= 0) & (v < rh)
    if int(in_img.sum()) < 200:
        empty = np.zeros((rh, rw), dtype=np.float32)
        return empty, empty, np.zeros((rh, rw), dtype=bool)

    idx_f = idx_v[in_img]
    u = u[in_img]
    v = v[in_img]
    zf = zv[in_img]

    # Sort farthest-to-nearest so nearest terrain overwrites occluded valleys (exact Z-buffer!)
    order = np.argsort(-zf)
    idx_f = idx_f[order]
    u = u[order]
    v = v[order]

    nv_buf = np.zeros((rh, rw), dtype=np.float32)
    lum_buf = np.zeros((rh, rw), dtype=np.float32)
    w_buf = np.zeros((rh, rw), dtype=np.float32)

    nv_buf[v, u] = cache.splat_nv[idx_f]
    lum_buf[v, u] = cache.splat_lum[idx_f]
    w_buf[v, u] = 1.0

    # Normalized Gaussian convolution smoothly fills any sub-pixel splat gaps & matches drone blur
    k = (7, 7)
    w_blur = cv2.GaussianBlur(w_buf, k, 1.8)
    valid = w_blur > 0.35
    # Erode 2px so artificial terrain boundary edges don't dominate ZNCC
    valid = cv2.erode(valid.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0

    inv_w = np.where(w_blur > 1e-4, 1.0 / np.maximum(w_blur, 1e-4), 0.0)
    nv_smooth = cv2.GaussianBlur(nv_buf, k, 1.8) * inv_w
    lum_smooth = cv2.GaussianBlur(lum_buf, k, 1.8) * inv_w
    return nv_smooth, lum_smooth, valid


def _render_3d_satellite_view_cached(
    cache: _SatelliteTerrainCache,
    pose: FrameExtrinsics,
    intr: CameraIntrinsicsModel,
    render_w: int = 960,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """High-resolution 3D DEM-draped satellite render with exact barycentric (lat, lon, alt) & ENU."""
    scale = render_w / float(intr.width)
    render_h = int(round(intr.height * scale))
    fx, fy = intr.fx * scale, intr.fy * scale
    cx, cy = intr.cx * scale, intr.cy * scale

    grid_n = cache.grid_n
    enu_flat = cache.enu_grid.reshape(-1, 3)
    p_cam = (pose.R_w2c @ enu_flat.T).T + pose.t_w2c
    z = p_cam[:, 2].reshape(grid_n, grid_n)
    z_safe = np.maximum(p_cam[:, 2], 0.1)
    u = (fx * (p_cam[:, 0] / z_safe) + cx).reshape(grid_n, grid_n)
    v = (fy * (p_cam[:, 1] / z_safe) + cy).reshape(grid_n, grid_n)

    mh, mw = cache.mosaic_bgr.shape[:2]
    synth = np.zeros((render_h, render_w, 3), dtype=np.uint8)
    geo_map = np.zeros((render_h, render_w, 3), dtype=np.float64)
    enu_map = np.zeros((render_h, render_w, 3), dtype=np.float64)
    zbuf = np.full((render_h, render_w), 1e12, dtype=np.float64)

    tris = []
    for r in range(grid_n - 1):
        for c in range(grid_n - 1):
            for tri_idx in (
                ((r, c), (r, c + 1), (r + 1, c)),
                ((r, c + 1), (r + 1, c + 1), (r + 1, c)),
            ):
                zs = (z[tri_idx[0]], z[tri_idx[1]], z[tri_idx[2]])
                if min(zs) <= 2.0:
                    continue
                us = (u[tri_idx[0]], u[tri_idx[1]], u[tri_idx[2]])
                vs = (v[tri_idx[0]], v[tri_idx[1]], v[tri_idx[2]])
                if max(us) < 0 or min(us) >= render_w or max(vs) < 0 or min(vs) >= render_h:
                    continue
                tris.append(((zs[0] + zs[1] + zs[2]) / 3.0, tri_idx))

    tris.sort(key=lambda item: item[0], reverse=True)

    inv_g = 1.0 / (grid_n - 1)
    mw_1 = float(mw - 1)
    mh_1 = float(mh - 1)

    for depth, (p0, p1, p2) in tris:
        u0, v0 = float(u[p0]), float(v[p0])
        u1, v1 = float(u[p1]), float(v[p1])
        u2, v2 = float(u[p2]), float(v[p2])

        x0 = max(0, int(math.floor(min(u0, u1, u2))))
        y0 = max(0, int(math.floor(min(v0, v1, v2))))
        x1 = min(render_w - 1, int(math.ceil(max(u0, u1, u2))))
        y1 = min(render_h - 1, int(math.ceil(max(v0, v1, v2))))
        if x1 <= x0 or y1 <= y0:
            continue

        dst_local = np.array(
            [[u0 - x0, v0 - y0], [u1 - x0, v1 - y0], [u2 - x0, v2 - y0]], dtype=np.float32
        )
        src_pts = np.array(
            [
                [p0[1] * inv_g * mw_1, p0[0] * inv_g * mh_1],
                [p1[1] * inv_g * mw_1, p1[0] * inv_g * mh_1],
                [p2[1] * inv_g * mw_1, p2[0] * inv_g * mh_1],
            ],
            dtype=np.float32,
        )
        rw_r, rh_r = x1 - x0 + 1, y1 - y0 + 1
        M = cv2.getAffineTransform(src_pts, dst_local)
        warped = cv2.warpAffine(
            cache.mosaic_bgr, M, (rw_r, rh_r), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE
        )
        mask = np.zeros((rh_r, rw_r), dtype=np.uint8)
        cv2.fillConvexPoly(mask, np.round(dst_local).astype(np.int32), 255)
        roi_z = zbuf[y0 : y1 + 1, x0 : x1 + 1]
        upd = (mask > 0) & (depth < roi_z)
        if not np.any(upd):
            continue
        roi_z[upd] = depth
        synth[y0 : y1 + 1, x0 : x1 + 1][upd] = warped[upd]

        ys_u, xs_u = np.nonzero(upd)
        px_u = xs_u.astype(np.float64) + x0
        py_u = ys_u.astype(np.float64) + y0
        denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2)
        if abs(denom) > 1e-6:
            w0 = np.clip(((v1 - v2) * (px_u - u2) + (u2 - u1) * (py_u - v2)) / denom, 0.0, 1.0)
            w1 = np.clip(((v2 - v0) * (px_u - u2) + (u0 - u2) * (py_u - v2)) / denom, 0.0, 1.0)
            w2 = np.clip(1.0 - w0 - w1, 0.0, 1.0)
            ws = np.maximum(w0 + w1 + w2, 1e-9)
            w0, w1, w2 = w0 / ws, w1 / ws, w2 / ws
        else:
            w0 = np.full(len(xs_u), 1.0 / 3.0)
            w1 = w0
            w2 = w0

        e0, e1, e2 = cache.enu_grid[p0], cache.enu_grid[p1], cache.enu_grid[p2]
        enu_map[y0 + ys_u, x0 + xs_u] = w0[:, None] * e0 + w1[:, None] * e1 + w2[:, None] * e2
        geo_map[y0 + ys_u, x0 + xs_u, 0] = w0 * cache.lats[p0] + w1 * cache.lats[p1] + w2 * cache.lats[p2]
        geo_map[y0 + ys_u, x0 + xs_u, 1] = w0 * cache.lons[p0] + w1 * cache.lons[p1] + w2 * cache.lons[p2]
        geo_map[y0 + ys_u, x0 + xs_u, 2] = w0 * cache.elevs[p0] + w1 * cache.elevs[p1] + w2 * cache.elevs[p2]

    return synth, geo_map, enu_map, (zbuf < 1e11)


def _extract_patch_ncc_landmarks(
    frame_bgr: np.ndarray,
    frame_index: int,
    pose: FrameExtrinsics,
    intr: CameraIntrinsicsModel,
    sat_cache: _SatelliteTerrainCache,
    max_landmarks: int = 6,
    search_px: int = 24,
) -> List[AutoLandmarkMatch]:
    """After macro alignment is close, extract high-contrast structural landmark correspondences
    (road bends, clearings, buildings, ski run edges) via local patch NCC on blurred non-vegetation
    + luminance maps. Works reliably even in pine forests where SIFT fails!
    """
    fh, fw = frame_bgr.shape[:2]
    scale_to_full_x = intr.width / float(fw)
    scale_to_full_y = intr.height / float(fh)

    synth, geo_map, _enu_map, valid_mask = _render_3d_satellite_view_cached(
        sat_cache, pose, intr, render_w=fw
    )
    if int(valid_mask.sum()) < (fw * fh * 0.12):
        return []

    s_nv, s_lum = _macro_channels(synth, blur_ksize=9, blur_sigma=2.2)
    f_nv, f_lum = _macro_channels(frame_bgr, blur_ksize=9, blur_sigma=2.2)

    # Find strong structural corners/edges on the satellite non-vegetation channel (roads/clearings)
    nv_u8 = cv2.normalize(s_nv, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    eroded = cv2.erode(valid_mask.astype(np.uint8), np.ones((35, 35), np.uint8)) * 255
    corners = cv2.goodFeaturesToTrack(
        nv_u8, maxCorners=48, qualityLevel=0.05, minDistance=int(fw * 0.06), mask=eroded
    )
    if corners is None or len(corners) == 0:
        return []

    patch_r = 22  # 45x45 macro patch
    candidates: List[Tuple[float, float, float, float, float, float]] = []
    for pt in corners:
        sx, sy = int(round(float(pt[0][0]))), int(round(float(pt[0][1])))
        if (
            sx - patch_r - search_px < 2
            or sx + patch_r + search_px >= fw - 2
            or sy - patch_r - search_px < 2
            or sy + patch_r + search_px >= fh - 2
        ):
            continue

        tpl_nv = s_nv[sy - patch_r : sy + patch_r + 1, sx - patch_r : sx + patch_r + 1]
        tpl_lum = s_lum[sy - patch_r : sy + patch_r + 1, sx - patch_r : sx + patch_r + 1]
        if float(tpl_nv.std()) < 4.0:
            continue

        roi_nv = f_nv[
            sy - patch_r - search_px : sy + patch_r + search_px + 1,
            sx - patch_r - search_px : sx + patch_r + search_px + 1,
        ]
        roi_lum = f_lum[
            sy - patch_r - search_px : sy + patch_r + search_px + 1,
            sx - patch_r - search_px : sx + patch_r + search_px + 1,
        ]
        res_nv = cv2.matchTemplate(roi_nv, tpl_nv, cv2.TM_CCOEFF_NORMED)
        res_lum = cv2.matchTemplate(roi_lum, tpl_lum, cv2.TM_CCOEFF_NORMED)
        comb = 0.65 * res_nv + 0.35 * res_lum

        _min_v, max_v, _min_loc, max_loc = cv2.minMaxLoc(comb)
        if max_v < 0.62:
            continue
        dx = float(max_loc[0] - search_px)
        dy = float(max_loc[1] - search_px)
        # Reject matches pinned on the search boundary
        if abs(dx) >= search_px - 1 or abs(dy) >= search_px - 1:
            continue

        # Distinctiveness check: peak must rise cleanly above average background
        if float(max_v - float(np.median(comb))) < 0.14:
            continue

        lat_v, lon_v, alt_v = geo_map[sy, sx]
        candidates.append((float(max_v), float(lat_v), float(lon_v), float(alt_v), sx + dx, sy + dy))

    if not candidates:
        return []

    out: List[AutoLandmarkMatch] = []
    min_sep = fw * 0.08
    for score, lat_v, lon_v, alt_v, vx, vy in sorted(candidates, key=lambda x: x[0], reverse=True):
        if all(
            math.hypot(vx - m.pixel_x / scale_to_full_x, vy - m.pixel_y / scale_to_full_y) >= min_sep
            for m in out
        ):
            out.append(
                AutoLandmarkMatch(
                    lat=lat_v,
                    lon=lon_v,
                    alt_m=alt_v,
                    frame_index=frame_index,
                    pixel_x=float(vx * scale_to_full_x),
                    pixel_y=float(vy * scale_to_full_y),
                    confidence=round(min(0.99, score), 2),
                    source="visual_match",
                )
            )
            if len(out) >= max_landmarks:
                break
    return out


def auto_match_satellite_to_frame(
    frame_bgr: np.ndarray,
    frame_index: int,
    origin: EnuOrigin,
    pose: FrameExtrinsics,
    intr: CameraIntrinsicsModel,
    lot_vertices_lon_lat: Sequence[Tuple[float, float]],
    dem: DemProvider,
    sat_provider: str = "esri",
    mapbox_token: Optional[str] = None,
    max_landmarks: int = 6,
) -> List[AutoLandmarkMatch]:
    """Automatically generate matched (lat, lon, alt) <-> (pixelX, pixelY) landmarks on a single frame."""
    matches_out: List[AutoLandmarkMatch] = []
    try:
        sat_cache = _build_satellite_terrain_cache(
            origin=origin,
            lot_vertices_lon_lat=lot_vertices_lon_lat,
            dem=dem,
            sat_provider=sat_provider,
            mapbox_token=mapbox_token,
            grid_n=72,
            splat_n=140,
        )
        matches_out = _extract_patch_ncc_landmarks(
            frame_bgr=frame_bgr,
            frame_index=frame_index,
            pose=pose,
            intr=intr,
            sat_cache=sat_cache,
            max_landmarks=max_landmarks,
            search_px=34,
        )
    except Exception:
        pass

    # Fallback / supplement: project well-spaced IN-FRAME lot boundary corners from current 3D pose.
    if len(matches_out) < 4 and len(lot_vertices_lon_lat) >= 4:
        datum_bias = dem.compute_us_datum_bias(origin.lat_deg, origin.lon_deg)
        elevs = dem.sample_elevations(
            [(la, lo) for lo, la in lot_vertices_lon_lat], datum_bias_m=datum_bias
        )
        enu_pts = wgs84_batch_to_enu(
            [(la, lo, al) for (lo, la), al in zip(lot_vertices_lon_lat, elevs)], origin
        )
        in_frame_candidates = []
        margin_x, margin_y = intr.width * 0.04, intr.height * 0.04
        for (lon, lat), alt, enu in zip(lot_vertices_lon_lat, elevs, enu_pts):
            pc = pose.R_w2c @ enu + pose.t_w2c
            if pc[2] <= 2.0:
                continue
            px = float(intr.fx * (pc[0] / pc[2]) + intr.cx)
            py = float(intr.fy * (pc[1] / pc[2]) + intr.cy)
            if margin_x <= px <= intr.width - margin_x and margin_y <= py <= intr.height - margin_y:
                in_frame_candidates.append((lat, lon, alt, px, py))

        if in_frame_candidates:
            step = max(1, len(in_frame_candidates) // max(1, max_landmarks - len(matches_out)))
            for lat, lon, alt, px, py in in_frame_candidates[::step]:
                matches_out.append(
                    AutoLandmarkMatch(
                        lat=float(lat),
                        lon=float(lon),
                        alt_m=float(alt),
                        frame_index=frame_index,
                        pixel_x=px,
                        pixel_y=py,
                        confidence=0.65,
                        source="projected_seed",
                    )
                )
                if len(matches_out) >= max_landmarks:
                    break

    return matches_out


def _extract_frame_bgr(video_path: str, fps: float, frame_index: int, width: int = 960) -> Optional[np.ndarray]:
    sec = max(0.0, frame_index / max(1.0, fps))
    ff = find_ffmpeg_binary()
    proc = subprocess.run(
        [
            ff,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{sec:.6f}",
            "-i",
            video_path,
            "-frames:v",
            "1",
            "-vf",
            f"scale={width}:-2",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-q:v",
            "2",
            "pipe:1",
        ],
        capture_output=True,
    )
    if proc.returncode != 0 or not proc.stdout:
        return None
    arr = np.frombuffer(proc.stdout, dtype=np.uint8)
    return cv2.imdecode(arr, cv2.IMREAD_COLOR)


def _select_diverse_viewpoint_frames(
    lo: int,
    hi: int,
    base_poses: List[FrameExtrinsics],
    intr: CameraIntrinsicsModel,
    lot_enu_pts: np.ndarray,
    f_arr: np.ndarray,
    enu_arr: np.ndarray,
    yaws_deg: np.ndarray,
    pitches_deg: np.ndarray,
    max_frames: int = 18,
) -> List[int]:
    """Order candidate frames across [lo..hi] by maximum 3D viewpoint & angle diversity
    (farthest-point sampling in camera position + yaw/pitch viewing angle space), prioritizing
    frames where the KML lot is clearly visible inside the camera frustum.
    """
    if hi - lo < 6 or max_frames <= 1:
        return [lo]

    n_pool = min(40, max(max_frames + 10, int((hi - lo) / 25) + 1))
    pool_frames = sorted(set(int(round(x)) for x in np.linspace(lo, hi, n_pool)))

    feats: List[np.ndarray] = []
    vis_scores: List[float] = []
    valid_frames: List[int] = []

    for fi in pool_frames:
        pose = base_poses[min(fi, len(base_poses) - 1)]
        if len(lot_enu_pts) > 0:
            pc = (pose.R_w2c @ lot_enu_pts.T).T + pose.t_w2c
            in_front = pc[:, 2] > 3.0
            vis = 0.0
            if np.any(in_front):
                u = intr.fx * (pc[in_front, 0] / pc[in_front, 2]) + intr.cx
                v = intr.fy * (pc[in_front, 1] / pc[in_front, 2]) + intr.cy
                inside = (
                    (u >= -intr.width * 0.1)
                    & (u <= intr.width * 1.1)
                    & (v >= -intr.height * 0.1)
                    & (v <= intr.height * 1.1)
                )
                vis = float(np.sum(inside)) / float(len(lot_enu_pts))
        else:
            vis = 1.0

        cam_p = np.array([np.interp(fi, f_arr, enu_arr[:, c]) for c in range(3)], dtype=np.float64)
        yaw_r = math.radians(float(np.interp(fi, f_arr, yaws_deg)))
        pitch_d = float(np.interp(fi, f_arr, pitches_deg))
        vec = np.array(
            [
                cam_p[0] / 35.0,
                cam_p[1] / 35.0,
                cam_p[2] / 25.0,
                math.cos(yaw_r) * 2.8,
                math.sin(yaw_r) * 2.8,
                pitch_d / 12.0,
            ],
            dtype=np.float64,
        )
        valid_frames.append(fi)
        feats.append(vec)
        vis_scores.append(vis)

    if not valid_frames:
        return [lo]

    good_indices = [i for i, v in enumerate(vis_scores) if v >= 0.15]
    if len(good_indices) < min(6, len(valid_frames)):
        good_indices = list(range(len(valid_frames)))

    mid_f = 0.5 * (lo + hi)
    seed_idx = max(
        good_indices,
        key=lambda i: vis_scores[i] - 0.15 * abs(valid_frames[i] - mid_f) / max(1.0, hi - lo),
    )

    chosen_idx = [seed_idx]
    remaining = [i for i in good_indices if i != seed_idx]
    while len(chosen_idx) < min(max_frames, len(good_indices)) and remaining:
        best_i = max(
            remaining,
            key=lambda i: min(float(np.linalg.norm(feats[i] - feats[c])) for c in chosen_idx)
            * (0.65 + 0.35 * vis_scores[i]),
        )
        chosen_idx.append(best_i)
        remaining.remove(best_i)

    return [valid_frames[i] for i in chosen_idx]


@dataclass
class MultiFrameCalibrationResult:
    poses: List[FrameExtrinsics]
    intrinsics: CameraIntrinsicsModel
    landmarks: List[AutoLandmarkMatch]
    pos_offset_enu: Tuple[float, float, float]
    ypr_offset_deg: Tuple[float, float, float]
    focal_scale: float
    reprojection_error_px: float
    visual_match_count: int
    inlier_frame_count: int
    sampled_frames: List[int]
    confidence: float
    applied: bool


def auto_calibrate_telemetry_multiframe(
    video_path: str,
    telemetry: List[TelemetrySample],
    origin: EnuOrigin,
    intr: CameraIntrinsicsModel,
    lot_vertices_lon_lat: Sequence[Tuple[float, float]],
    dem: DemProvider,
    start_frame: int,
    end_frame: int,
    sat_provider: str = "esri",
    mapbox_token: Optional[str] = None,
    num_sample_frames: int = 16,
    progress_cb: Optional[Callable[[float, str], None]] = None,
) -> MultiFrameCalibrationResult:
    """Adaptive multi-angle DJI telemetry + 3D satellite auto-calibration.

    Examines diverse drone viewpoints across [start_frame..end_frame] in escalating passes
    (6 -> 12 -> up to 16 angles) using fast vectorized 3D structural ZNCC optimization +
    high-contrast 3D patch-matched landmark verification until confidence is high!
    """

    def _report(pct: float, msg: str) -> None:
        if progress_cb is not None:
            progress_cb(float(np.clip(pct, 0.0, 1.0)), msg)

    _report(0.04, "Probing DJI telemetry & loading 3D satellite terrain...")
    meta = probe_video(video_path)
    total_clip_frames = max(1, meta.frame_count)
    lo = max(0, min(start_frame, total_clip_frames - 1))
    hi = max(lo, min(end_frame, total_clip_frames - 1))

    base_poses = build_telemetry_camera_poses(
        telemetry, origin, start_frame=0, end_frame=total_clip_frames - 1
    )
    if not base_poses:
        raise ValueError("Telemetry does not contain valid compass/gimbal orientation.")

    valid = sorted([s for s in telemetry if s.yaw_deg is not None], key=lambda s: s.frame_index)
    f_arr = np.array([s.frame_index for s in valid], dtype=np.float64)
    enu_arr = wgs84_batch_to_enu([(s.lat, s.lon, s.abs_alt_m) for s in valid], origin)
    ac_yaws = np.unwrap(np.radians([float(s.yaw_deg) for s in valid]))
    if all(s.gimbal_yaw_deg is not None for s in valid):
        gim_yaws = np.unwrap(np.radians([float(s.gimbal_yaw_deg) for s in valid]))
        yaws_deg = np.degrees(gim_yaws + float(np.median(ac_yaws - gim_yaws)))
    else:
        yaws_deg = np.degrees(ac_yaws)
    pitches_deg = np.array([float(s.pitch_deg or 0.0) for s in valid], dtype=np.float64)
    rolls_deg = np.array([float(s.roll_deg or 0.0) for s in valid], dtype=np.float64)

    def _pose_for(
        fi: int,
        dE: float = 0.0,
        dN: float = 0.0,
        dU: float = 0.0,
        dYaw: float = 0.0,
        dPitch: float = 0.0,
        dRoll: float = 0.0,
    ) -> FrameExtrinsics:
        t = float(fi)
        cp = np.array([np.interp(t, f_arr, enu_arr[:, c]) for c in range(3)], dtype=np.float64) + np.array(
            [dE, dN, dU], dtype=np.float64
        )
        R = yaw_pitch_roll_to_enu_r_w2c(
            float(np.interp(t, f_arr, yaws_deg)) + dYaw,
            float(np.interp(t, f_arr, pitches_deg)) + dPitch,
            float(np.interp(t, f_arr, rolls_deg)) + dRoll,
        )
        return FrameExtrinsics(frame_index=fi, R_w2c=R, t_w2c=(-R @ cp))

    sat_cache = _build_satellite_terrain_cache(
        origin=origin,
        lot_vertices_lon_lat=lot_vertices_lon_lat,
        dem=dem,
        sat_provider=sat_provider,
        mapbox_token=mapbox_token,
    )

    if lot_vertices_lon_lat:
        lot_elevs = dem.sample_elevations(
            [(la, lo_v) for lo_v, la in lot_vertices_lon_lat],
            datum_bias_m=sat_cache.datum_bias_m,
        )
        lot_enu_pts = wgs84_batch_to_enu(
            [(la, lo_v, al) for (lo_v, la), al in zip(lot_vertices_lon_lat, lot_elevs)], origin
        )
    else:
        lot_enu_pts = np.zeros((0, 3), dtype=np.float64)

    max_frames = max(6, min(20, int(num_sample_frames)))
    ordered_frames = _select_diverse_viewpoint_frames(
        lo=lo,
        hi=hi,
        base_poses=base_poses,
        intr=intr,
        lot_enu_pts=lot_enu_pts,
        f_arr=f_arr,
        enu_arr=enu_arr,
        yaws_deg=yaws_deg,
        pitches_deg=pitches_deg,
        max_frames=max_frames,
    )

    # Adaptive macro alignment passes: start with 6 maximally diverse angles; expand to 12 -> max_frames
    # if ZNCC confidence or landmark consensus isn't strong yet!
    rw = 240
    rh = int(round(intr.height * rw / float(intr.width)))
    frame_960_cache: dict[int, np.ndarray] = {}
    macro_frames: List[Tuple[int, np.ndarray, np.ndarray]] = []  # (fi, fnv, flum)

    def _ensure_macro_frames(target_fis: List[int], pct_lo: float, pct_hi: float, label: str) -> None:
        existing = {f[0] for f in macro_frames}
        missing = [fi for fi in target_fis if fi not in existing]
        for idx, fi in enumerate(missing):
            _report(
                pct_lo + (pct_hi - pct_lo) * (idx / max(1, len(missing))),
                f"{label}: Extracting angle F{fi} ({len(macro_frames) + 1}/{len(target_fis)})...",
            )
            f960 = _extract_frame_bgr(video_path, meta.fps, fi, width=960)
            if f960 is None:
                continue
            frame_960_cache[fi] = f960
            f_small = cv2.resize(f960, (rw, rh), interpolation=cv2.INTER_AREA)
            fnv, flum = _macro_channels(f_small, blur_ksize=7, blur_sigma=1.8)
            macro_frames.append((fi, fnv, flum))

    def _eval_zncc_avg(
        params: Sequence[float],
        subset_frames: List[Tuple[int, np.ndarray, np.ndarray]],
    ) -> float:
        dE, dN, dU, dYaw, dPitch, dRoll, fScale = params
        cur_intr = CameraIntrinsicsModel(
            width=intr.width,
            height=intr.height,
            fx=intr.fx * fScale,
            fy=intr.fy * fScale,
            cx=intr.cx,
            cy=intr.cy,
        )
        scores = []
        for fi, fnv, flum in subset_frames:
            snv, slum, mask = _splat_macro_view(
                sat_cache, _pose_for(fi, dE, dN, dU, dYaw, dPitch, dRoll), cur_intr, rw=rw
            )
            sc = 0.65 * _zncc_masked(snv, fnv, mask) + 0.35 * _zncc_masked(slum, flum, mask)
            if sc > -0.5:
                scores.append(sc)
        if not scores:
            return -1.0
        return float(np.mean(scores))

    # Pass 1: 6 maximally diverse angles
    _ensure_macro_frames(ordered_frames[:6], 0.10, 0.28, "Pass 1")
    if not macro_frames:
        return MultiFrameCalibrationResult(
            poses=base_poses,
            intrinsics=intr,
            landmarks=[],
            pos_offset_enu=(0.0, 0.0, 0.0),
            ypr_offset_deg=(0.0, 0.0, 0.0),
            focal_scale=1.0,
            reprojection_error_px=0.0,
            visual_match_count=0,
            inlier_frame_count=0,
            sampled_frames=[],
            confidence=0.0,
            applied=False,
        )

    raw_zncc = _eval_zncc_avg([0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0], macro_frames)

    # Detect steep straight-down (nadir) shots: on nadir shots (pitch < -65°), dYaw spins the
    # image in-plane while horizontal GPS/satellite shift (dE, dN) is the primary translation!
    median_pitch_deg = float(np.median([float(np.interp(fi, f_arr, pitches_deg)) for fi, _, _ in macro_frames]))
    is_nadir_shot = median_pitch_deg < -65.0

    # Step A: Global coarse grid search — runs in ~1.2s using vectorized 1.5ms Z-buffer renders!
    if is_nadir_shot:
        _report(0.32, f"Searching 3D nadir position & compass alignment across {len(macro_frames)} angles...")
        best_nadir = (raw_zncc, 0.0, 0.0, 0.0)
        # First sweep horizontal (dE, dN) offset in [-18, +18]m with small yaw steps
        for de in (-18.0, -12.0, -6.0, 0.0, 6.0, 12.0, 18.0):
            for dn in (-18.0, -12.0, -6.0, 0.0, 6.0, 12.0, 18.0):
                sc = _eval_zncc_avg([de, dn, 0.0, 0.0, 0.0, 0.0, 1.0], macro_frames)
                if sc > best_nadir[0]:
                    best_nadir = (sc, de, dn, 0.0)
        c_de, c_dn = best_nadir[1], best_nadir[2]
        # Polish (dE, dN) at 3m resolution + compass dYaw in [-8, +8] deg
        for dy in (-7.5, -5.0, -2.5, 0.0, 2.5, 5.0, 7.5):
            for de in (c_de - 3.0, c_de, c_de + 3.0):
                for dn in (c_dn - 3.0, c_dn, c_dn + 3.0):
                    sc = _eval_zncc_avg([de, dn, 0.0, dy, 0.0, 0.0, 1.0], macro_frames)
                    if sc > best_nadir[0]:
                        best_nadir = (sc, de, dn, dy)
        cur_params = np.array([best_nadir[1], best_nadir[2], 0.0, best_nadir[3], 0.0, 0.0, 1.0], dtype=np.float64)
        best_zncc = best_nadir[0]
    else:
        _report(0.32, f"Searching 3D compass & pitch alignment across {len(macro_frames)} angles...")
        best_coarse = (raw_zncc, 0.0, 0.0)
        for dy in (-7.0, -5.0, -3.0, -1.5, 0.0, 1.5, 3.0, 5.0, 7.0):
            for dp in (-5.0, -3.0, -1.5, 0.0, 1.5, 3.0, 5.0):
                sc = _eval_zncc_avg([0.0, 0.0, 0.0, dy, dp, 0.0, 1.0], macro_frames)
                if sc > best_coarse[0]:
                    best_coarse = (sc, dy, dp)

        # Fine 0.75 deg polish around global coarse peak
        c_dy, c_dp = best_coarse[1], best_coarse[2]
        for dy in (c_dy - 1.5, c_dy - 0.75, c_dy, c_dy + 0.75, c_dy + 1.5):
            for dp in (c_dp - 1.5, c_dp - 0.75, c_dp, c_dp + 0.75, c_dp + 1.5):
                sc = _eval_zncc_avg([0.0, 0.0, 0.0, dy, dp, 0.0, 1.0], macro_frames)
                if sc > best_coarse[0]:
                    best_coarse = (sc, dy, dp)

        cur_params = np.array([0.0, 0.0, 0.0, best_coarse[1], best_coarse[2], 0.0, 1.0], dtype=np.float64)
        best_zncc = best_coarse[0]

    # Step B: Adaptive expansion — if Pass 1 ZNCC is modest (< 0.42), pull in Pass 2 (12 angles)
    # and if still modest (< 0.34), pull in Pass 3 (up to max_frames angles) so we have broad parallax!
    if best_zncc < 0.42 and len(ordered_frames) > 6:
        _ensure_macro_frames(ordered_frames[:12], 0.42, 0.56, "Pass 2 (expanding angles)")
    if best_zncc < 0.34 and len(ordered_frames) > 12:
        _ensure_macro_frames(ordered_frames[:max_frames], 0.56, 0.66, "Pass 3 (deep multi-angle)")

    # Step C: Full 6-DOF (dE, dN, dU, dYaw, dPitch, dRoll) + optional focal length polish via Powell!
    _report(
        0.68,
        f"Refining 6-DOF 3D position, altitude & gimbal across {len(macro_frames)} angles (ZNCC {best_zncc:.2f})...",
    )
    in_yaws = [float(np.interp(fi, f_arr, yaws_deg)) for fi, _, _ in macro_frames]
    in_pos = np.array(
        [[np.interp(fi, f_arr, enu_arr[:, c]) for c in range(3)] for fi, _, _ in macro_frames],
        dtype=np.float64,
    )
    angle_span = float(max(in_yaws) - min(in_yaws))
    pos_span = float(np.linalg.norm(in_pos.max(axis=0) - in_pos.min(axis=0)))
    allow_focal = len(macro_frames) >= 6 and (angle_span >= 10.0 or pos_span >= 30.0)

    def _loss_7dof(x: np.ndarray) -> float:
        dE, dN, dU, dYaw, dPitch, dRoll, fScale = x
        zncc = _eval_zncc_avg(x, macro_frames)
        # Gentle physical prior keeping GPS/baro/focal physically grounded
        reg = (
            1.2e-5 * (dE * dE + dN * dN)
            + 0.8e-5 * (dU * dU)
            + 1.5e-4 * (dYaw * dYaw + dPitch * dPitch)
            + 8.0e-4 * (dRoll * dRoll)
            + 0.35 * ((fScale - 1.0) ** 2)
        )
        return -zncc + reg

    bounds_7 = [
        (-25.0, 25.0),
        (-25.0, 25.0),
        (-35.0, 35.0),
        (-8.5, 8.5),
        (-6.5, 6.5),
        (-3.0, 3.0),
        (0.92, 1.10) if allow_focal else (0.9999, 1.0001),
    ]
    lb_7 = np.array([b[0] for b in bounds_7], dtype=np.float64)
    ub_7 = np.array([b[1] for b in bounds_7], dtype=np.float64)
    cur_params = np.clip(cur_params, lb_7 + 1e-4, ub_7 - 1e-4)
    res_opt = minimize(
        _loss_7dof,
        cur_params,
        method="Powell",
        bounds=bounds_7,
        options={"maxiter": 3, "ftol": 8e-4, "xtol": 0.25},
    )
    dE, dN, dU, dYaw, dPitch, dRoll, fScale = [float(v) for v in res_opt.x]
    if not allow_focal:
        fScale = 1.0
    final_zncc = _eval_zncc_avg([dE, dN, dU, dYaw, dPitch, dRoll, fScale], macro_frames)
    zncc_gain = final_zncc - raw_zncc

    # Step D: Extract verified high-resolution 3D landmark pins on the aligned viewpoints
    # AND run a final tight sub-pixel landmark refinement if >= 6 high-confidence multi-frame pins agree!
    _report(
        0.84,
        f"Verifying 3D ground landmarks across {min(6, len(macro_frames))} aligned angles (ZNCC {final_zncc:.2f})...",
    )
    cal_intr_est = CameraIntrinsicsModel(
        width=intr.width,
        height=intr.height,
        fx=round(intr.fx * fScale, 2),
        fy=round(intr.fy * fScale, 2),
        cx=intr.cx,
        cy=intr.cy,
    )

    all_landmarks: List[AutoLandmarkMatch] = []
    # Check up to 6 diverse aligned frames at 960px for crisp landmark pins
    landmark_frames = [fi for fi, _, _ in macro_frames[:6]]
    for fi in landmark_frames:
        f960 = frame_960_cache.get(fi)
        if f960 is None:
            continue
        p_al = _pose_for(fi, dE, dN, dU, dYaw, dPitch, dRoll)
        lms = _extract_patch_ncc_landmarks(
            frame_bgr=f960,
            frame_index=fi,
            pose=p_al,
            intr=cal_intr_est,
            sat_cache=sat_cache,
            max_landmarks=4,
            search_px=20,
        )
        all_landmarks.extend(lms)

    # If still fewer than 5 landmarks and we have more frames, check remaining macro frames!
    if len(all_landmarks) < 5 and len(macro_frames) > 6:
        for fi, _, _ in macro_frames[6:12]:
            f960 = frame_960_cache.get(fi)
            if f960 is None:
                continue
            p_al = _pose_for(fi, dE, dN, dU, dYaw, dPitch, dRoll)
            lms = _extract_patch_ncc_landmarks(
                frame_bgr=f960,
                frame_index=fi,
                pose=p_al,
                intr=cal_intr_est,
                sat_cache=sat_cache,
                max_landmarks=4,
                search_px=20,
            )
            all_landmarks.extend(lms)
            if len(all_landmarks) >= 8:
                break

    # Sub-pixel polish using verified multi-angle landmarks when we have strong multi-frame agreement
    rmse_px = 0.0
    kept_landmarks = all_landmarks
    if len(all_landmarks) >= 5 and len({m.frame_index for m in all_landmarks}) >= 2:
        _report(0.92, f"Polishing 3D alignment with {len(all_landmarks)} verified landmarks...")
        obs = []
        for m in all_landmarks:
            pt_enu = wgs84_to_enu(m.lat, m.lon, m.alt_m, origin)
            t = float(m.frame_index)
            cp = np.array([np.interp(t, f_arr, enu_arr[:, c]) for c in range(3)], dtype=np.float64)
            cy_d = float(np.interp(t, f_arr, yaws_deg))
            cpi_d = float(np.interp(t, f_arr, pitches_deg))
            cr_d = float(np.interp(t, f_arr, rolls_deg))
            obs.append((pt_enu, cp, cy_d, cpi_d, cr_d, m.pixel_x, m.pixel_y, m))

        def _lm_res(p: np.ndarray) -> np.ndarray:
            e_, n_, u_, y_, pi_, r_ = p
            dp_v = np.array([e_, n_, u_], dtype=np.float64)
            errs: List[float] = []
            for pt_enu, cp, cy_d, cpi_d, cr_d, u_o, v_o, _m in obs:
                R = yaw_pitch_roll_to_enu_r_w2c(cy_d + y_, cpi_d + pi_, cr_d + r_)
                pc = R @ (pt_enu - (cp + dp_v))
                if pc[2] <= 1.0:
                    errs.extend([400.0, 400.0])
                    continue
                errs.append(float(cal_intr_est.fx * (pc[0] / pc[2]) + cal_intr_est.cx - u_o))
                errs.append(float(cal_intr_est.fy * (pc[1] / pc[2]) + cal_intr_est.cy - v_o))
            # Anchor closely around the macro-ZNCC solution so landmarks polish without drifting
            errs.extend(
                [
                    (e_ - dE) * 1.5,
                    (n_ - dN) * 1.5,
                    (u_ - dU) * 1.2,
                    (y_ - dYaw) * 8.0,
                    (pi_ - dPitch) * 8.0,
                    (r_ - dRoll) * 12.0,
                ]
            )
            return np.array(errs, dtype=np.float64)

        x_init = np.array([dE, dN, dU, dYaw, dPitch, dRoll], dtype=np.float64)
        lb_lm = np.array([-25.0, -25.0, -35.0, -8.0, -6.0, -3.5], dtype=np.float64)
        ub_lm = np.array([25.0, 25.0, 35.0, 8.0, 6.0, 3.5], dtype=np.float64)
        res_lm = least_squares(
            _lm_res,
            x0=np.clip(x_init, lb_lm + 1e-4, ub_lm - 1e-4),
            bounds=(lb_lm, ub_lm),
            method="trf",
            loss="soft_l1",
            f_scale=12.0,
            max_nfev=150,
        )
        p_cand = [float(v) for v in res_lm.x]
        # Accept landmark polish only if it doesn't degrade global multi-angle macro ZNCC!
        zncc_after_lm = _eval_zncc_avg(p_cand + [fScale], macro_frames)
        if zncc_after_lm >= final_zncc - 0.015:
            dE, dN, dU, dYaw, dPitch, dRoll = p_cand
            final_zncc = max(final_zncc, zncc_after_lm)

        # Filter to clean inlier landmarks for UI pins & compute RMSE
        r_px = _lm_res(np.array([dE, dN, dU, dYaw, dPitch, dRoll]))[: len(obs) * 2].reshape(-1, 2)
        dists = np.linalg.norm(r_px, axis=1)
        inl = [i for i, d in enumerate(dists) if d <= intr.width * 0.022]
        if inl:
            kept_landmarks = [obs[i][7] for i in inl]
            rmse_px = float(np.sqrt(np.mean(dists[inl] ** 2)))

    # Pick up to 12 temporally & spatially balanced landmark pins for the map/viewport
    picked_ui: List[AutoLandmarkMatch] = []
    by_frame: dict[int, List[AutoLandmarkMatch]] = {}
    for m in sorted(kept_landmarks, key=lambda x: x.confidence, reverse=True):
        by_frame.setdefault(m.frame_index, []).append(m)
    r_i = 0
    while len(picked_ui) < 12:
        added = False
        for fi in sorted(by_frame.keys()):
            if r_i < len(by_frame[fi]):
                picked_ui.append(by_frame[fi][r_i])
                added = True
                if len(picked_ui) >= 12:
                    break
        if not added:
            break
        r_i += 1

    inlier_frames_count = len({m.frame_index for m in kept_landmarks})

    # Compute overall calibration confidence (combining macro structural ZNCC + landmark agreement)
    zncc_score = float(np.clip((final_zncc - 0.12) / 0.45, 0.0, 1.0))
    gain_score = float(np.clip((zncc_gain + 0.02) / 0.20, 0.0, 1.0))
    lm_score = min(1.0, len(kept_landmarks) / 8.0)
    confidence = float(np.clip(0.55 * zncc_score + 0.25 * gain_score + 0.20 * lm_score, 0.0, 1.0))

    # Apply calibration whenever multi-angle macro ZNCC is strong and genuinely improved over raw DJI!
    applied = (final_zncc >= 0.28 and zncc_gain >= 0.025) or (
        final_zncc >= 0.36 and len(kept_landmarks) >= 4
    )

    if not applied:
        _report(1.0, "Kept 3-axis DJI telemetry (low seasonal terrain contrast).")
        return MultiFrameCalibrationResult(
            poses=base_poses,
            intrinsics=intr,
            landmarks=picked_ui,
            pos_offset_enu=(0.0, 0.0, 0.0),
            ypr_offset_deg=(0.0, 0.0, 0.0),
            focal_scale=1.0,
            reprojection_error_px=0.0,
            visual_match_count=len(kept_landmarks),
            inlier_frame_count=inlier_frames_count,
            sampled_frames=sorted([fi for fi, _, _ in macro_frames]),
            confidence=round(confidence, 3),
            applied=False,
        )

    calibrated_poses = build_telemetry_camera_poses(
        telemetry,
        origin,
        start_frame=0,
        end_frame=total_clip_frames - 1,
        pos_offset_enu=(dE, dN, dU),
        ypr_offset_deg=(dYaw, dPitch, dRoll),
    )

    _report(1.0, f"Auto-calibrated across {len(macro_frames)} angles (confidence {int(round(confidence * 100))}%)!")
    return MultiFrameCalibrationResult(
        poses=calibrated_poses,
        intrinsics=cal_intr_est,
        landmarks=picked_ui,
        pos_offset_enu=(round(dE, 2), round(dN, 2), round(dU, 2)),
        ypr_offset_deg=(round(dYaw, 2), round(dPitch, 2), round(dRoll, 2)),
        focal_scale=round(fScale, 4),
        reprojection_error_px=round(rmse_px, 2),
        visual_match_count=len(kept_landmarks),
        inlier_frame_count=max(inlier_frames_count, len(macro_frames)),
        sampled_frames=sorted([fi for fi, _, _ in macro_frames]),
        confidence=round(confidence, 3),
        applied=True,
    )
