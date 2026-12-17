"""Automated 3D Satellite-to-Drone Visual Landmark Matcher.

Renders a synthetic 3D perspective view of satellite imagery draped onto the real 3D DEM
terrain from the drone's approximate camera pose (e.g., from DJI telemetry or SfM), then
matches features (SIFT + RANSAC) against the real drone video frame to produce automatic
(lat, lon, alt) <-> (pixelX, pixelY) landmark correspondences!
"""

from __future__ import annotations

import io
import math
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

import cv2
import httpx
import numpy as np
from PIL import Image

from .align_solver import CameraIntrinsicsModel, FrameExtrinsics
from .dem_provider import DemProvider, _lat_lon_to_tile_xy
from .enu_projection import EnuOrigin, wgs84_batch_to_enu, wgs84_to_enu
from ..media.ffprobe import find_ffmpeg_binary, probe_video
from ..media.srt_parser import (
    TelemetrySample,
    build_telemetry_camera_poses,
    yaw_pitch_roll_to_enu_r_w2c,
)
from scipy.optimize import least_squares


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


def _tile_xy_to_lat_lon(xt: float, yt: float, zoom: int) -> Tuple[float, float]:
    n = 2.0 ** zoom
    lon = xt / n * 360.0 - 180.0
    lat_rad = math.atan(math.sinh(math.pi * (1.0 - 2.0 * yt / n)))
    return math.degrees(lat_rad), lon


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
) -> Tuple[np.ndarray, float, float, float, float]:
    """Fetch & stitch satellite tiles covering [lat_min..lat_max, lon_min..lon_max].

    Returns (bgr_image, x_tile_min, y_tile_min, x_tile_max, y_tile_max) in tile coords at `zoom`.
    """
    x0f, y1f = _lat_lon_to_tile_xy(lat_min, lon_min, zoom)
    x1f, y0f = _lat_lon_to_tile_xy(lat_max, lon_max, zoom)
    tx0, tx1 = int(math.floor(min(x0f, x1f))), int(math.floor(max(x0f, x1f)))
    ty0, ty1 = int(math.floor(min(y0f, y1f))), int(math.floor(max(y0f, y1f)))

    # Guard against huge tile downloads (max 5x5 = 25 tiles)
    while (tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 25 and zoom > 13:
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

    return mosaic, float(tx0), float(ty0), float(tx1 + 1), float(ty1 + 1), zoom  # type: ignore[return-value]


def _render_3d_satellite_view(
    mosaic_bgr: np.ndarray,
    tx0: float,
    ty0: float,
    tx1: float,
    ty1: float,
    zoom: int,
    origin: EnuOrigin,
    pose: FrameExtrinsics,
    intr: CameraIntrinsicsModel,
    dem: DemProvider,
    render_w: int = 960,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Warp the 3D DEM-draped satellite mosaic into the drone's oblique perspective camera view.

    Returns:
      - synth_bgr (H, W, 3) rendered oblique satellite view
      - geo_lat_lon_alt (H, W, 3) float64 map giving exact ground (lat, lon, alt) per rendered pixel
      - valid_mask (H, W) bool mask of rendered terrain pixels
    """
    scale = render_w / float(intr.width)
    render_h = int(round(intr.height * scale))
    fx, fy = intr.fx * scale, intr.fy * scale
    cx, cy = intr.cx * scale, intr.cy * scale

    # Sample a regular 64x64 DEM grid over the mosaic extent and project into image space
    grid_n = 64
    xs = np.linspace(tx0, tx1, grid_n)
    ys = np.linspace(ty0, ty1, grid_n)
    gx, gy = np.meshgrid(xs, ys)

    # Convert tile grid -> (lat, lon)
    n_tiles = 2.0 ** zoom
    lons = gx / n_tiles * 360.0 - 180.0
    lats = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * gy / n_tiles))))

    flat_lat_lon = list(zip(lats.ravel().tolist(), lons.ravel().tolist()))
    elevs = np.asarray(dem.sample_elevations(flat_lat_lon, refine_us_anchor=False), dtype=np.float64)
    enu = wgs84_batch_to_enu(
        [(la, lo, al) for (la, lo), al in zip(flat_lat_lon, elevs.tolist())],
        origin,
    )

    # Project all grid vertices into camera
    p_cam = (pose.R_w2c @ enu.T).T + pose.t_w2c
    z = p_cam[:, 2].reshape(grid_n, grid_n)
    u = (fx * (p_cam[:, 0] / np.maximum(p_cam[:, 2], 0.1)) + cx).reshape(grid_n, grid_n)
    v = (fy * (p_cam[:, 1] / np.maximum(p_cam[:, 2], 0.1)) + cy).reshape(grid_n, grid_n)
    elev_grid = elevs.reshape(grid_n, grid_n)

    # Rasterize quad grid via OpenCV piecewise affine warp (fast back-to-front painter's order)
    mh, mw = mosaic_bgr.shape[:2]
    synth = np.zeros((render_h, render_w, 3), dtype=np.uint8)
    geo_map = np.zeros((render_h, render_w, 3), dtype=np.float64)
    zbuf = np.full((render_h, render_w), 1e12, dtype=np.float64)

    # Collect visible triangles sorted back-to-front (largest depth first)
    tris = []
    for r in range(grid_n - 1):
        for c in range(grid_n - 1):
            for tri_idx in (
                ((r, c), (r, c + 1), (r + 1, c)),
                ((r, c + 1), (r + 1, c + 1), (r + 1, c)),
            ):
                zs = [z[p] for p in tri_idx]
                if min(zs) <= 2.0:
                    continue
                us = [u[p] for p in tri_idx]
                vs = [v[p] for p in tri_idx]
                if max(us) < 0 or min(us) >= render_w or max(vs) < 0 or min(vs) >= render_h:
                    continue
                tris.append((float(np.mean(zs)), tri_idx))

    tris.sort(key=lambda item: item[0], reverse=True)

    for depth, (p0, p1, p2) in tris:
        dst_pts = np.array([[u[p0], v[p0]], [u[p1], v[p1]], [u[p2], v[p2]]], dtype=np.float32)
        src_pts = np.array(
            [
                [p0[1] / (grid_n - 1) * (mw - 1), p0[0] / (grid_n - 1) * (mh - 1)],
                [p1[1] / (grid_n - 1) * (mw - 1), p1[0] / (grid_n - 1) * (mh - 1)],
                [p2[1] / (grid_n - 1) * (mw - 1), p2[0] / (grid_n - 1) * (mh - 1)],
            ],
            dtype=np.float32,
        )
        x0 = max(0, int(math.floor(dst_pts[:, 0].min())))
        y0 = max(0, int(math.floor(dst_pts[:, 1].min())))
        x1 = min(render_w - 1, int(math.ceil(dst_pts[:, 0].max())))
        y1 = min(render_h - 1, int(math.ceil(dst_pts[:, 1].max())))
        if x1 <= x0 or y1 <= y0:
            continue

        # Local ROI affine warp from mosaic -> rendered camera view
        dst_local = dst_pts - np.array([x0, y0], dtype=np.float32)
        M = cv2.getAffineTransform(src_pts, dst_local)
        rw, rh = x1 - x0 + 1, y1 - y0 + 1
        warped = cv2.warpAffine(mosaic_bgr, M, (rw, rh), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        mask = np.zeros((rh, rw), dtype=np.uint8)
        cv2.fillConvexPoly(mask, np.round(dst_local).astype(np.int32), 255)
        roi_z = zbuf[y0 : y1 + 1, x0 : x1 + 1]
        upd = (mask > 0) & (depth < roi_z)
        if not np.any(upd):
            continue
        roi_z[upd] = depth
        synth[y0 : y1 + 1, x0 : x1 + 1][upd] = warped[upd]

        # Store average geo coordinate of triangle (precise within ~2-4m; fine for initial auto-match)
        lat_m = (lats[p0] + lats[p1] + lats[p2]) / 3.0
        lon_m = (lons[p0] + lons[p1] + lons[p2]) / 3.0
        alt_m = (elev_grid[p0] + elev_grid[p1] + elev_grid[p2]) / 3.0
        geo_map[y0 : y1 + 1, x0 : x1 + 1][upd] = [lat_m, lon_m, alt_m]

    return synth, geo_map, (zbuf < 1e11)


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
    """Automatically generate matched (lat, lon, alt) <-> (pixelX, pixelY) landmarks.

    1. Renders a 3D oblique satellite view from the drone's current pose.
    2. Matches visual features (SIFT + RANSAC homography) between the 3D satellite render
       and the actual drone video frame to snap shifted roads/clearings/ridges automatically!
    3. If seasonal/lighting differences prevent >=4 confident visual matches, falls back cleanly
       to 4 well-spaced projected lot-corner seed landmarks so the user can just drag-nudge them.
    """
    fh, fw = frame_bgr.shape[:2]
    scale_to_full_x = intr.width / float(fw)
    scale_to_full_y = intr.height / float(fh)

    # Bounding box around the lot with generous margin (~350m) for road bends & terrain features
    lons = [v[0] for v in lot_vertices_lon_lat] or [origin.lon_deg]
    lats = [v[1] for v in lot_vertices_lon_lat] or [origin.lat_deg]
    pad_lat = 0.0035
    pad_lon = 0.0050
    lat_min, lat_max = min(lats) - pad_lat, max(lats) + pad_lat
    lon_min, lon_max = min(lons) - pad_lon, max(lons) + pad_lon

    matches_out: List[AutoLandmarkMatch] = []
    try:
        mosaic, tx0, ty0, tx1, ty1, zoom = _fetch_satellite_mosaic(
            lat_min, lat_max, lon_min, lon_max, zoom=16, provider=sat_provider, mapbox_token=mapbox_token
        )  # type: ignore[misc]
        synth, geo_map, valid_mask = _render_3d_satellite_view(
            mosaic, tx0, ty0, tx1, ty1, zoom, origin, pose, intr, dem, render_w=fw
        )

        # Match features using SIFT (commercial-safe in OpenCV 4.4+/5.x!) with CLAHE normalization
        clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8))
        g_vid = clahe.apply(cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY))
        g_sat = clahe.apply(cv2.cvtColor(synth, cv2.COLOR_BGR2GRAY))
        sat_mask = (valid_mask.astype(np.uint8) * 255)

        sift = cv2.SIFT_create(nfeatures=2500)
        kp1, des1 = sift.detectAndCompute(g_sat, sat_mask)
        kp2, des2 = sift.detectAndCompute(g_vid, None)

        if des1 is not None and des2 is not None and len(kp1) >= 12 and len(kp2) >= 12:
            bf = cv2.BFMatcher(cv2.NORM_L2)
            knn = bf.knnMatch(des1, des2, k=2)
            good = []
            for pair in knn:
                if len(pair) == 2:
                    m, n = pair
                    if m.distance < 0.78 * n.distance:
                        p_sat = kp1[m.queryIdx].pt
                        p_vid = kp2[m.trainIdx].pt
                        # Require match to be within reasonable search radius (28% of frame width)
                        if math.hypot(p_sat[0] - p_vid[0], p_sat[1] - p_vid[1]) < fw * 0.28:
                            good.append(m)

            if len(good) >= 6:
                pts_sat = np.float32([kp1[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
                pts_vid = np.float32([kp2[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
                H_mat, inliers = cv2.findHomography(pts_sat, pts_vid, cv2.RANSAC, 12.0)
                if H_mat is not None and inliers is not None and int(inliers.sum()) >= 4:
                    inlier_pairs = [
                        (kp1[m.queryIdx].pt, kp2[m.trainIdx].pt, float(1.0 / (1.0 + m.distance / 200.0)))
                        for m, ok in zip(good, inliers.ravel())
                        if ok
                    ]
                    # Pick spatially well-distributed inliers (farthest-point sampling)
                    selected = []
                    for pt_sat, pt_vid, conf in sorted(inlier_pairs, key=lambda x: x[2], reverse=True):
                        sx, sy = int(round(pt_sat[0])), int(round(pt_sat[1]))
                        if not (0 <= sy < geo_map.shape[0] and 0 <= sx < geo_map.shape[1]):
                            continue
                        if not valid_mask[sy, sx]:
                            continue
                        if all(math.hypot(pt_vid[0] - s[1][0], pt_vid[1] - s[1][1]) > fw * 0.08 for s in selected):
                            selected.append((pt_sat, pt_vid, conf))
                            lat_v, lon_v, alt_v = geo_map[sy, sx]
                            matches_out.append(
                                AutoLandmarkMatch(
                                    lat=float(lat_v),
                                    lon=float(lon_v),
                                    alt_m=float(alt_v),
                                    frame_index=frame_index,
                                    pixel_x=float(pt_vid[0] * scale_to_full_x),
                                    pixel_y=float(pt_vid[1] * scale_to_full_y),
                                    confidence=round(conf, 2),
                                    source="visual_match",
                                )
                            )
                        if len(matches_out) >= max_landmarks:
                            break
    except Exception:
        pass

    # Fallback / supplement: project well-spaced IN-FRAME lot boundary corners from current 3D pose.
    # IMPORTANT: Never clamp off-screen vertices to the image border, as clamped coordinates corrupt PnP!
    if len(matches_out) < 4 and len(lot_vertices_lon_lat) >= 4:
        elevs = dem.sample_elevations([(la, lo) for lo, la in lot_vertices_lon_lat], refine_us_anchor=True)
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


@dataclass
class MultiFrameCalibrationResult:
    poses: List[FrameExtrinsics]
    landmarks: List[AutoLandmarkMatch]
    pos_offset_enu: Tuple[float, float, float]
    ypr_offset_deg: Tuple[float, float, float]
    reprojection_error_px: float
    visual_match_count: int
    sampled_frames: List[int]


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
    num_sample_frames: int = 3,
) -> MultiFrameCalibrationResult:
    """Sample multiple frames across [start_frame..end_frame], visually match 3D satellite
    terrain to each drone frame, and solve the physically bounded 6-DOF DJI calibration offset
    (dEast, dNorth, dAlt_baro, dYaw, dPitch, dRoll) across all sampled frames simultaneously!
    """
    meta = probe_video(video_path)
    total_clip_frames = max(1, meta.frame_count)
    lo = max(0, min(start_frame, total_clip_frames - 1))
    hi = max(lo, min(end_frame, total_clip_frames - 1))

    base_poses = build_telemetry_camera_poses(
        telemetry, origin, start_frame=0, end_frame=total_clip_frames - 1
    )
    if not base_poses:
        raise ValueError("Telemetry does not contain valid compass/gimbal orientation.")

    if hi - lo < 10 or num_sample_frames <= 1:
        sample_frames = [lo]
    else:
        fracs = np.linspace(0.15, 0.85, num_sample_frames)
        sample_frames = sorted(set(int(round(lo + f * (hi - lo))) for f in fracs))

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

    all_visual_matches: List[AutoLandmarkMatch] = []
    all_seed_matches: List[AutoLandmarkMatch] = []

    for fi in sample_frames:
        frame_bgr = _extract_frame_bgr(video_path, meta.fps, fi, width=960)
        if frame_bgr is None:
            continue
        pose = base_poses[min(fi, len(base_poses) - 1)]
        matches = auto_match_satellite_to_frame(
            frame_bgr=frame_bgr,
            frame_index=fi,
            origin=origin,
            pose=pose,
            intr=intr,
            lot_vertices_lon_lat=lot_vertices_lon_lat,
            dem=dem,
            sat_provider=sat_provider,
            mapbox_token=mapbox_token,
            max_landmarks=5,
        )
        for m in matches:
            if m.source == "visual_match":
                all_visual_matches.append(m)
            else:
                all_seed_matches.append(m)

    if len(all_visual_matches) < 4:
        return MultiFrameCalibrationResult(
            poses=base_poses,
            landmarks=(all_visual_matches + all_seed_matches)[:6],
            pos_offset_enu=(0.0, 0.0, 0.0),
            ypr_offset_deg=(0.0, 0.0, 0.0),
            reprojection_error_px=0.0,
            visual_match_count=len(all_visual_matches),
            sampled_frames=sample_frames,
        )

    obs_data = []
    for m in all_visual_matches:
        pt_enu = wgs84_to_enu(m.lat, m.lon, m.alt_m, origin)
        t = float(m.frame_index)
        cam_p = np.array([np.interp(t, f_arr, enu_arr[:, c]) for c in range(3)], dtype=np.float64)
        cam_y = float(np.interp(t, f_arr, yaws_deg))
        cam_pi = float(np.interp(t, f_arr, pitches_deg))
        cam_r = float(np.interp(t, f_arr, rolls_deg))
        obs_data.append((pt_enu, cam_p, cam_y, cam_pi, cam_r, m.pixel_x, m.pixel_y))

    def residuals(params: np.ndarray) -> np.ndarray:
        dE, dN, dU, dYaw, dPitch, dRoll = params
        dPos = np.array([dE, dN, dU], dtype=np.float64)
        errs: List[float] = []
        for pt_enu, cam_p, cam_y, cam_pi, cam_r, u_obs, v_obs in obs_data:
            R = yaw_pitch_roll_to_enu_r_w2c(cam_y + dYaw, cam_pi + dPitch, cam_r + dRoll)
            p_cam = R @ (pt_enu - (cam_p + dPos))
            if p_cam[2] <= 1.0:
                errs.extend([500.0, 500.0])
                continue
            u_pred = intr.fx * (p_cam[0] / p_cam[2]) + intr.cx
            v_pred = intr.fy * (p_cam[1] / p_cam[2]) + intr.cy
            errs.append(float(u_pred - u_obs))
            errs.append(float(v_pred - v_obs))
        errs.extend([dE * 0.4, dN * 0.4, dU * 0.25, dYaw * 2.0, dPitch * 2.0, dRoll * 4.0])
        return np.array(errs, dtype=np.float64)

    # Filter out spurious pine-forest SIFT mismatches before optimizing:
    # DJI GPS + 3-axis gimbal is already accurate within ~5-8% of frame width (~200px at 4K).
    initial_res = residuals(np.zeros(6, dtype=np.float64))[: len(obs_data) * 2].reshape(-1, 2)
    initial_dists = np.linalg.norm(initial_res, axis=1)
    max_init_px = intr.width * 0.06  # ~230px at 4K
    inlier_indices = [i for i, d in enumerate(initial_dists) if d <= max_init_px]
    inlier_frames = {all_visual_matches[i].frame_index for i in inlier_indices}

    if len(inlier_indices) < 5 or len(inlier_frames) < 2:
        # Not enough multi-frame visual consensus (e.g., seasonal pine forest differences):
        # Keep rock-solid 3-axis gimbal DJI telemetry untouched so we never pull the lot off-target!
        return MultiFrameCalibrationResult(
            poses=base_poses,
            landmarks=[all_visual_matches[i] for i in inlier_indices][:6],
            pos_offset_enu=(0.0, 0.0, 0.0),
            ypr_offset_deg=(0.0, 0.0, 0.0),
            reprojection_error_px=0.0,
            visual_match_count=len(inlier_indices),
            sampled_frames=sample_frames,
        )

    obs_data = [obs_data[i] for i in inlier_indices]
    kept_matches = [all_visual_matches[i] for i in inlier_indices]

    # Tight physical bounds: GPS/barometer offset (<=20m horiz, <=30m alt), compass/gimbal (<=5 deg)
    lb = np.array([-20.0, -20.0, -30.0, -5.0, -4.0, -2.5], dtype=np.float64)
    ub = np.array([20.0, 20.0, 30.0, 5.0, 4.0, 2.5], dtype=np.float64)

    res = least_squares(
        residuals,
        x0=np.zeros(6, dtype=np.float64),
        bounds=(lb, ub),
        method="trf",
        loss="soft_l1",
        f_scale=12.0,
        max_nfev=300,
    )
    dE, dN, dU, dYaw, dPitch, dRoll = [float(v) for v in res.x]

    pixel_res = residuals(res.x)[: len(obs_data) * 2].reshape(-1, 2)
    rmse_px = float(np.sqrt(np.mean(np.sum(pixel_res * pixel_res, axis=1))))

    # Final quality gate: only apply refinement if multi-frame inlier RMSE is genuinely tight (< 55px at 4K)
    if rmse_px > intr.width * 0.015:
        return MultiFrameCalibrationResult(
            poses=base_poses,
            landmarks=kept_matches[:6],
            pos_offset_enu=(0.0, 0.0, 0.0),
            ypr_offset_deg=(0.0, 0.0, 0.0),
            reprojection_error_px=0.0,
            visual_match_count=0,
            sampled_frames=sample_frames,
        )

    calibrated_poses = build_telemetry_camera_poses(
        telemetry,
        origin,
        start_frame=0,
        end_frame=total_clip_frames - 1,
        pos_offset_enu=(dE, dN, dU),
        ypr_offset_deg=(dYaw, dPitch, dRoll),
    )

    return MultiFrameCalibrationResult(
        poses=calibrated_poses,
        landmarks=kept_matches[:8],
        pos_offset_enu=(round(dE, 2), round(dN, 2), round(dU, 2)),
        ypr_offset_deg=(round(dYaw, 2), round(dPitch, 2), round(dRoll, 2)),
        reprojection_error_px=round(rmse_px, 2),
        visual_match_count=len(kept_matches),
        sampled_frames=sample_frames,
    )
