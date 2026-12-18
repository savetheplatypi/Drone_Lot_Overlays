"""FastAPI local sidecar RPC server for Drone Lot Overlays desktop app."""

from __future__ import annotations

import base64
import os
import shutil
import subprocess
import threading
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from .geo.align_solver import (
    CameraIntrinsicsModel,
    FrameExtrinsics,
    LandmarkObservation,
    Sim3Transform,
    apply_sim3_to_extrinsics,
    opencv_pose_to_threejs_enu,
    solve_geo_alignment_from_landmarks,
)
from .geo.dem_provider import DemProvider
from .geo.enu_projection import (
    EnuOrigin,
    subdivide_polygon_wgs84,
    wgs84_batch_to_enu,
    wgs84_to_enu,
)
from .geo.kml_parser import parse_kml_or_kmz
from .geo.topo_contours import generate_topo_and_terrain_enu
from .geo.visual_matcher import (
    auto_calibrate_telemetry_multiframe,
    auto_match_satellite_to_frame,
)
from .media.exporter import AlphaVideoPipeExporter, ExportConfig
from .media.ffprobe import find_ffmpeg_binary, probe_video
from .media.srt_parser import build_telemetry_camera_poses, load_video_telemetry
from .tracking.sfm_tracker import TrackOptions, TrackResult, track_drone_video

app = FastAPI(title="Drone Lot Overlays Engine", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@dataclass
class TrackJobState:
    job_id: str
    status: str = "running"  # running | completed | failed
    progress: float = 0.0
    message: str = "Starting..."
    error: Optional[str] = None
    result: Optional[TrackResult] = None


@dataclass
class ProxyJobState:
    job_id: str
    status: str = "running"  # running | completed | failed
    progress: float = 0.0
    message: str = "Preparing proxy..."
    proxy_path: Optional[str] = None
    cached: bool = False
    error: Optional[str] = None


@dataclass
class CalibrateJobState:
    job_id: str
    status: str = "running"  # running | completed | failed
    progress: float = 0.0
    message: str = "Starting multi-angle auto-calibration..."
    error: Optional[str] = None
    result: Optional[Dict[str, Any]] = None


_TRACK_JOBS: Dict[str, TrackJobState] = {}
_PROXY_JOBS: Dict[str, ProxyJobState] = {}
_CALIBRATE_JOBS: Dict[str, CalibrateJobState] = {}
_EXPORTERS: Dict[str, AlphaVideoPipeExporter] = {}


def _serialize_frames(frames: List[FrameExtrinsics]) -> List[Dict[str, Any]]:
    out = []
    for f in frames:
        pos, quat = opencv_pose_to_threejs_enu(f)
        out.append(
            {
                "frameIndex": f.frame_index,
                "positionEnu": pos,
                "quaternionEnu": quat,
                "rMat": [float(v) for v in f.R_w2c.reshape(9)],
                "tVec": [float(v) for v in f.t_w2c.reshape(3)],
            }
        )
    return out


class ProbeRequest(BaseModel):
    videoPath: str


class ProxyGenerateRequest(BaseModel):
    videoPath: str
    maxWidth: int = 1280


class KmlParseRequest(BaseModel):
    kmlPath: str
    demProvider: str = "usgs_3dep_and_terrarium"
    mapboxToken: Optional[str] = None
    maxSegmentMeters: float = 6.0


class TrackStartRequest(BaseModel):
    videoPath: str
    startFrame: int = 0
    endFrame: Optional[int] = None
    analysisWidth: int = 1280
    targetKeyframeFps: float = 2.5
    maxKeyframes: int = 120
    originWgs84: Optional[Dict[str, float]] = None
    useTelemetryAutoAlign: bool = True


class LandmarkInput(BaseModel):
    lat: float
    lon: float
    altMeters: Optional[float] = None
    frameIndex: int
    pixelX: float
    pixelY: float


class AlignSolveRequest(BaseModel):
    jobId: Optional[str] = None
    originWgs84: Dict[str, float]
    intrinsics: Dict[str, float]
    sfmFrames: Optional[List[Dict[str, Any]]] = None
    landmarks: List[LandmarkInput]
    demProvider: str = "usgs_3dep_and_terrarium"
    mapboxToken: Optional[str] = None


class ExportStartRequest(BaseModel):
    codec: str = "prores_4444"
    outputPath: str
    width: int
    height: int
    fpsNum: int
    fpsDen: int
    sourceVideoPath: Optional[str] = None
    startFrame: int = 0
    timecodeStart: Optional[str] = None


class TelemetryPreviewRequest(BaseModel):
    videoPath: str
    originWgs84: Optional[Dict[str, float]] = None


class AutoMatchRequest(BaseModel):
    videoPath: str
    frameIndex: int
    originWgs84: Dict[str, float]
    intrinsics: Dict[str, float]
    framePose: Dict[str, Any]
    lotVerticesWgs84: List[List[float]]
    satelliteProvider: str = "esri"
    demProvider: str = "usgs_3dep_and_terrarium"
    mapboxToken: Optional[str] = None


class DemSampleRequest(BaseModel):
    lat: float
    lon: float
    demProvider: str = "usgs_3dep_and_terrarium"
    mapboxToken: Optional[str] = None


class TopoContoursRequest(BaseModel):
    originWgs84: Dict[str, float]
    radiusMeters: float = 420.0
    intervalMeters: float = 10.0
    demProvider: str = "usgs_3dep_and_terrarium"
    mapboxToken: Optional[str] = None


class MultiFrameCalibrateRequest(BaseModel):
    videoPath: str
    originWgs84: Optional[Dict[str, float]] = None
    lotVerticesWgs84: List[List[float]] = []
    startFrame: int = 0
    endFrame: Optional[int] = None
    numSampleFrames: int = 16
    satelliteProvider: str = "esri"
    demProvider: str = "usgs_3dep_and_terrarium"
    mapboxToken: Optional[str] = None


@app.get("/health")
def health() -> Dict[str, Any]:
    try:
        ff = find_ffmpeg_binary()
    except FileNotFoundError:
        ff = None
    return {"ok": True, "version": "1.1.0", "ffmpeg": ff}


def _get_cache_root() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".cache"))
    d = base / "DroneLotOverlays"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _dir_stats(path: Path) -> Tuple[int, int]:
    total_bytes = 0
    count = 0
    if not path.exists():
        return 0, 0
    for root, _dirs, files in os.walk(path):
        for fn in files:
            fp = Path(root) / fn
            try:
                total_bytes += fp.stat().st_size
                count += 1
            except OSError:
                pass
    return total_bytes, count


@app.get("/cache/info")
def api_cache_info() -> Dict[str, Any]:
    root = _get_cache_root()
    proxy_bytes = 0
    proxy_count = 0
    for item in root.iterdir():
        if item.is_file() and item.name.startswith("proxy_"):
            try:
                proxy_bytes += item.stat().st_size
                proxy_count += 1
            except OSError:
                pass
    sat_bytes, sat_count = _dir_stats(root / "sat_cache")
    dem_bytes, dem_count = _dir_stats(root / "dem_cache")
    return {
        "cacheDir": str(root),
        "totalBytes": proxy_bytes + sat_bytes + dem_bytes,
        "proxyBytes": proxy_bytes,
        "proxyCount": proxy_count,
        "satBytes": sat_bytes,
        "satCount": sat_count,
        "demBytes": dem_bytes,
        "demCount": dem_count,
    }


@app.post("/cache/clear")
def api_cache_clear() -> Dict[str, Any]:
    root = _get_cache_root()
    cleared_bytes = 0
    files_removed = 0
    skipped_files = 0

    for item in list(root.iterdir()):
        if item.is_file() and item.name.startswith("proxy_"):
            try:
                sz = item.stat().st_size
                item.unlink()
                cleared_bytes += sz
                files_removed += 1
            except OSError:
                skipped_files += 1
        elif item.is_dir() and item.name in ("sat_cache", "dem_cache"):
            for walk_root, _dirs, files in os.walk(item, topdown=False):
                for fn in files:
                    fp = Path(walk_root) / fn
                    try:
                        sz = fp.stat().st_size
                        fp.unlink()
                        cleared_bytes += sz
                        files_removed += 1
                    except OSError:
                        skipped_files += 1
                try:
                    shutil.rmtree(walk_root, ignore_errors=True)
                except OSError:
                    pass

    info = api_cache_info()
    return {
        "cacheDir": info["cacheDir"],
        "clearedBytes": cleared_bytes,
        "filesRemoved": files_removed,
        "skippedFiles": skipped_files,
        "remainingBytes": info["totalBytes"],
    }


@app.post("/probe")
def api_probe(req: ProbeRequest) -> Dict[str, Any]:
    try:
        meta = probe_video(req.videoPath)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {
        "path": meta.path,
        "width": meta.width,
        "height": meta.height,
        "fpsNum": meta.fps_num,
        "fpsDen": meta.fps_den,
        "fps": meta.fps,
        "frameCount": meta.frame_count,
        "durationSec": meta.duration_sec,
        "timecodeStart": meta.timecode_start,
        "encoder": meta.encoder,
        "hasEmbeddedDjiTelemetry": meta.has_embedded_dji_telemetry,
        "srtTelemetryPath": meta.srt_telemetry_path,
        "isBrowserPlayable": meta.is_browser_playable,
    }


@app.post("/kml/parse")
def api_parse_kml(req: KmlParseRequest) -> Dict[str, Any]:
    try:
        doc = parse_kml_or_kmz(req.kmlPath)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

    if not doc.lots:
        raise HTTPException(status_code=400, detail="No polygon lot boundaries found in KML/KMZ.")

    dem = DemProvider(provider=req.demProvider, mapbox_token=req.mapboxToken)

    # Establish shared ENU origin & consistent USGS 3DEP vertical datum bias across origin, lots & topo!
    all_lons = [v[0] for lot in doc.lots for v in lot.vertices_lon_lat]
    all_lats = [v[1] for lot in doc.lots for v in lot.vertices_lon_lat]
    mean_lat = float(np.mean(all_lats))
    mean_lon = float(np.mean(all_lons))
    datum_bias = dem.compute_us_datum_bias(mean_lat, mean_lon)
    origin_elev = dem.sample_elevations([(mean_lat, mean_lon)], datum_bias_m=datum_bias)[0]
    origin = EnuOrigin(lat_deg=mean_lat, lon_deg=mean_lon, alt_m=origin_elev)

    lots_out = []
    for idx, lot in enumerate(doc.lots):
        sub = subdivide_polygon_wgs84(lot.vertices_lon_lat, max_segment_meters=req.maxSegmentMeters)
        elevs = dem.sample_elevations([(lat, lon) for lon, lat in sub], datum_bias_m=datum_bias)
        if elevs:
            enu_pts = wgs84_batch_to_enu(
                [(lat, lon, alt) for (lon, lat), alt in zip(sub, elevs)], origin
            )
        else:
            enu_pts = np.zeros((0, 3), dtype=np.float64)

        centroid = enu_pts.mean(axis=0).tolist() if len(enu_pts) else [0.0, 0.0, 0.0]
        lots_out.append(
            {
                "id": lot.id,
                "name": lot.name,
                "visible": lot.visible,
                "acreage": lot.acreage,
                "verticesWgs84": [[lon, lat] for lon, lat in lot.vertices_lon_lat],
                "drapedVerticesEnu": [[float(p[0]), float(p[1]), float(p[2])] for p in enu_pts],
                "centroidEnu": [float(c) for c in centroid],
                "style": {
                    "fillColor": lot.fill_color_hex,
                    "fillOpacity": lot.fill_opacity,
                    "strokeColor": "#FFFFFF",
                    "strokeWidthPx": 3.0,
                    "strokeOpacity": 0.95,
                    "dashed": False,
                },
            }
        )

    points_out = []
    for pt in doc.points:
        alt = dem.sample_elevations([(pt.lat, pt.lon)], datum_bias_m=datum_bias)[0]
        enu = wgs84_to_enu(pt.lat, pt.lon, alt, origin)
        points_out.append(
            {
                "id": pt.id,
                "name": pt.name,
                "visible": pt.visible,
                "lat": pt.lat,
                "lon": pt.lon,
                "altMeters": alt,
                "enu": [float(enu[0]), float(enu[1]), float(enu[2])],
            }
        )

    return {
        "originWgs84": {
            "lat": origin.lat_deg,
            "lon": origin.lon_deg,
            "altMeters": origin.alt_m,
        },
        "lots": lots_out,
        "points": points_out,
    }


@app.post("/track/start")
def api_track_start(req: TrackStartRequest) -> Dict[str, Any]:
    job_id = f"trk_{uuid.uuid4().hex[:10]}"
    state = TrackJobState(job_id=job_id)
    _TRACK_JOBS[job_id] = state

    origin_hint = None
    if req.originWgs84:
        origin_hint = EnuOrigin(
            lat_deg=req.originWgs84["lat"],
            lon_deg=req.originWgs84["lon"],
            alt_m=req.originWgs84.get("altMeters", 0.0),
        )

    opts = TrackOptions(
        start_frame=req.startFrame,
        end_frame=req.endFrame,
        analysis_width=req.analysisWidth,
        target_keyframe_fps=req.targetKeyframeFps,
        max_keyframes=req.maxKeyframes,
        use_telemetry_auto_align=req.useTelemetryAutoAlign,
    )

    def _run() -> None:
        try:
            def _cb(pct: float, msg: str) -> None:
                state.progress = pct
                state.message = msg

            res = track_drone_video(
                req.videoPath, options=opts, origin_hint=origin_hint, progress_cb=_cb
            )
            state.result = res
            state.status = "completed"
            state.progress = 1.0
        except Exception as exc:
            state.status = "failed"
            state.error = str(exc)
            state.message = f"Tracking failed: {exc}"

    threading.Thread(target=_run, daemon=True).start()
    return {"jobId": job_id}


@app.get("/track/status/{job_id}")
def api_track_status(job_id: str) -> Dict[str, Any]:
    state = _TRACK_JOBS.get(job_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Track job not found")

    payload: Dict[str, Any] = {
        "jobId": state.job_id,
        "status": state.status,
        "progress": state.progress,
        "message": state.message,
        "error": state.error,
    }
    if state.status == "completed" and state.result is not None:
        r = state.result
        is_aligned = r.aligned_frames is not None
        active_frames = r.aligned_frames if is_aligned else r.sfm_frames
        payload["result"] = {
            "status": "geo_aligned" if is_aligned else "tracked_sfm",
            "elapsedSec": round(r.elapsed_sec, 2),
            "numKeyframesExtracted": r.num_keyframes_extracted,
            "numKeyframesRegistered": r.num_keyframes_registered,
            "numPoints3d": r.num_points3d,
            "reprojectionErrorPx": round(r.mean_reprojection_error_px, 3),
            "telemetryScaleMeters": r.telemetry_scale_meters,
            "originWgs84": (
                {
                    "lat": r.telemetry_origin.lat_deg,
                    "lon": r.telemetry_origin.lon_deg,
                    "altMeters": r.telemetry_origin.alt_m,
                }
                if r.telemetry_origin
                else None
            ),
            "intrinsics": {
                "width": r.intrinsics.width,
                "height": r.intrinsics.height,
                "fx": r.intrinsics.fx,
                "fy": r.intrinsics.fy,
                "cx": r.intrinsics.cx,
                "cy": r.intrinsics.cy,
                "k1": r.intrinsics.k1,
                "k2": r.intrinsics.k2,
            },
            "sfmFrames": _serialize_frames(r.sfm_frames),
            "frames": _serialize_frames(active_frames),
        }
    return payload


@app.post("/align/solve")
def api_align_solve(req: AlignSolveRequest) -> Dict[str, Any]:
    origin = EnuOrigin(
        lat_deg=req.originWgs84["lat"],
        lon_deg=req.originWgs84["lon"],
        alt_m=req.originWgs84.get("altMeters", 0.0),
    )

    # Retrieve SfM frames either from in-memory job or request payload
    sfm_frames: List[FrameExtrinsics] = []
    initial_sim3: Optional[Sim3Transform] = None
    if req.jobId and req.jobId in _TRACK_JOBS and _TRACK_JOBS[req.jobId].result is not None:
        job_res = _TRACK_JOBS[req.jobId].result
        assert job_res is not None
        sfm_frames = job_res.sfm_frames
        initial_sim3 = job_res.telemetry_sim3
    elif req.sfmFrames:
        for fd in req.sfmFrames:
            R = np.asarray(fd["rMat"], dtype=np.float64).reshape(3, 3)
            t = np.asarray(fd["tVec"], dtype=np.float64).reshape(3)
            sfm_frames.append(FrameExtrinsics(frame_index=int(fd["frameIndex"]), R_w2c=R, t_w2c=t))
    else:
        raise HTTPException(status_code=400, detail="No SfM frames provided or found for jobId.")

    intr = CameraIntrinsicsModel(
        width=int(req.intrinsics["width"]),
        height=int(req.intrinsics["height"]),
        fx=float(req.intrinsics["fx"]),
        fy=float(req.intrinsics["fy"]),
        cx=float(req.intrinsics["cx"]),
        cy=float(req.intrinsics["cy"]),
        k1=float(req.intrinsics.get("k1", 0.0)),
        k2=float(req.intrinsics.get("k2", 0.0)),
    )

    dem = DemProvider(provider=req.demProvider, mapbox_token=req.mapboxToken)
    obs: List[LandmarkObservation] = []
    for lm in req.landmarks:
        alt = (
            lm.altMeters
            if lm.altMeters is not None
            else dem.sample_elevations([(lm.lat, lm.lon)], refine_us_anchor=False)[0]
        )
        enu = wgs84_to_enu(lm.lat, lm.lon, alt, origin)
        obs.append(
            LandmarkObservation(
                enu_xyz=enu,
                frame_index=lm.frameIndex,
                pixel_xy=np.array([lm.pixelX, lm.pixelY], dtype=np.float64),
            )
        )

    try:
        sim3 = solve_geo_alignment_from_landmarks(
            sfm_frames=sfm_frames,
            intrinsics=intr,
            landmarks=obs,
            initial_sim3=initial_sim3,
        )
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

    aligned = apply_sim3_to_extrinsics(sfm_frames, sim3)
    return {
        "status": "geo_aligned",
        "reprojectionErrorPx": round(sim3.reprojection_error_px, 2),
        "scale": sim3.scale,
        "frames": _serialize_frames(aligned),
    }


def _run_proxy_encode(
    video_path: str,
    max_width: int,
    progress_cb: Optional[Any] = None,
) -> Tuple[str, bool]:
    """Encode (or return cached) zero-B-frame 8-bit H.264 preview proxy with live progress."""
    import hashlib
    from pathlib import Path

    stat = os.stat(video_path)
    # v2 cache key invalidates older B-frame proxies that caused Chromium decode artifacts
    sig = hashlib.sha1(f"v2_nob|{video_path}|{stat.st_size}|{stat.st_mtime}|{max_width}".encode()).hexdigest()[:16]
    cache_dir = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".cache")) / "DroneLotOverlays" / "proxy_cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    out_mp4 = cache_dir / f"proxy_{sig}.mp4"
    if out_mp4.exists() and out_mp4.stat().st_size > 10_000:
        if progress_cb:
            progress_cb(1.0, "Loaded cached 60fps preview proxy.")
        return str(out_mp4), True

    meta = probe_video(video_path)
    dur_us = max(100_000.0, meta.duration_sec * 1_000_000.0)
    ffmpeg = find_ffmpeg_binary()
    # Try CUDA hardware decode + NVENC p1 first (~2-3x faster on NVIDIA GPUs for 10-bit 4K HEVC),
    # then standard NVENC, then commercial-safe OpenH264 CPU fallback.
    attempts = [
        (
            "GPU NVENC",
            ["-hwaccel", "cuda"],
            ["-c:v", "h264_nvenc", "-preset", "p1", "-profile:v", "main", "-bf", "0", "-cq", "24", "-g", "15"],
        ),
        (
            "GPU NVENC",
            [],
            ["-c:v", "h264_nvenc", "-preset", "p1", "-profile:v", "main", "-bf", "0", "-cq", "24", "-g", "15"],
        ),
        (
            "CPU OpenH264",
            [],
            ["-c:v", "libopenh264", "-b:v", "8M", "-g", "15"],
        ),
    ]
    tmp_mp4 = cache_dir / f"proxy_{sig}.tmp.mp4"
    for label, hw_args, enc_args in attempts:
        if tmp_mp4.exists():
            try:
                tmp_mp4.unlink()
            except OSError:
                pass
        if progress_cb:
            progress_cb(0.02, f"Building 60fps preview proxy ({label})...")
        cmd = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostats",
            "-progress",
            "pipe:1",
            "-y",
            *hw_args,
            "-i",
            video_path,
            "-map",
            "0:v:0",
            "-vf",
            f"scale={max_width}:-2,format=yuv420p",
            *enc_args,
            "-an",
            "-movflags",
            "+faststart",
            str(tmp_mp4),
        ]
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
                val_s = line.split("=", 1)[1].strip()
                if val_s.lstrip("-").isdigit():
                    us = float(val_s)
                    if us >= 0:
                        pct = min(0.98, max(0.02, us / dur_us))
                        if progress_cb:
                            progress_cb(pct, f"Building 60fps preview proxy ({label})... {int(round(pct * 100))}%")
        proc.wait()
        if proc.returncode == 0 and tmp_mp4.exists() and tmp_mp4.stat().st_size > 10_000:
            tmp_mp4.replace(out_mp4)
            if progress_cb:
                progress_cb(1.0, "60fps preview proxy ready!")
            return str(out_mp4), False

    if tmp_mp4.exists():
        try:
            tmp_mp4.unlink()
        except OSError:
            pass
    raise RuntimeError("Failed to generate preview proxy video.")


@app.post("/proxy/generate")
def api_generate_proxy(req: ProxyGenerateRequest) -> Dict[str, Any]:
    """Synchronous proxy generation endpoint (kept for backwards compatibility)."""
    if not os.path.isfile(req.videoPath):
        raise HTTPException(status_code=400, detail=f"Video not found: {req.videoPath}")
    try:
        proxy_path, cached = _run_proxy_encode(req.videoPath, req.maxWidth)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    return {"proxyPath": proxy_path, "cached": cached}


@app.post("/proxy/start")
def api_proxy_start(req: ProxyGenerateRequest) -> Dict[str, Any]:
    """Start async proxy generation job with live FFmpeg progress reporting."""
    if not os.path.isfile(req.videoPath):
        raise HTTPException(status_code=400, detail=f"Video not found: {req.videoPath}")

    job_id = f"prx_{uuid.uuid4().hex[:10]}"
    state = ProxyJobState(job_id=job_id, progress=0.01, message="Preparing 60fps preview proxy...")
    _PROXY_JOBS[job_id] = state

    def _run() -> None:
        try:
            def _cb(pct: float, msg: str) -> None:
                state.progress = pct
                state.message = msg

            proxy_path, cached = _run_proxy_encode(req.videoPath, req.maxWidth, progress_cb=_cb)
            state.proxy_path = proxy_path
            state.cached = cached
            state.progress = 1.0
            state.status = "completed"
        except Exception as exc:
            state.status = "failed"
            state.error = str(exc)
            state.message = f"Proxy failed: {exc}"

    threading.Thread(target=_run, daemon=True).start()
    return {"jobId": job_id}


@app.get("/proxy/status/{job_id}")
def api_proxy_status(job_id: str) -> Dict[str, Any]:
    state = _PROXY_JOBS.get(job_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Proxy job not found")
    return {
        "jobId": state.job_id,
        "status": state.status,
        "progress": state.progress,
        "message": state.message,
        "proxyPath": state.proxy_path,
        "cached": state.cached,
        "error": state.error,
    }


@app.get("/media/stream")
def api_stream_media(path: str, request: Request) -> Response:
    """Proper HTTP 206 Partial Content byte-range video streaming for Chromium <video> seeking."""
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Media file not found")

    file_size = os.path.getsize(path)
    range_header = request.headers.get("range")
    ext = os.path.splitext(path)[1].lower()
    media_type = "video/quicktime" if ext == ".mov" else "video/mp4"

    start = 0
    end = file_size - 1
    status_code = 200

    if range_header and range_header.startswith("bytes="):
        status_code = 206
        parts = range_header.replace("bytes=", "").split("-", 1)
        if parts[0].strip():
            start = int(parts[0].strip())
        if len(parts) > 1 and parts[1].strip():
            end = min(int(parts[1].strip()), file_size - 1)
        else:
            # Cap open-ended chunks to 4MB so scrubbing stays snappy
            end = min(start + 4 * 1024 * 1024 - 1, file_size - 1)
        if start >= file_size:
            raise HTTPException(status_code=416, detail="Range not satisfiable")

    content_length = end - start + 1

    def _iterfile():
        with open(path, "rb") as f:
            f.seek(start)
            remaining = content_length
            while remaining > 0:
                chunk = f.read(min(256 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    headers = {
        "Accept-Ranges": "bytes",
        "Content-Length": str(content_length),
        "Cache-Control": "no-store",
    }
    if status_code == 206:
        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"

    return StreamingResponse(
        _iterfile(), status_code=status_code, media_type=media_type, headers=headers
    )


@app.post("/track/telemetry-preview")
def api_telemetry_preview(req: TelemetryPreviewRequest) -> Dict[str, Any]:
    """Build an instant (<0.3s) 3D ENU camera track directly from embedded DJI djmd / .SRT telemetry.

    Allows immediate zero-click lot overlay preview & scrubbing before running full visual 3D tracking.
    """
    meta = probe_video(req.videoPath)
    telem = load_video_telemetry(req.videoPath)
    if not telem:
        return {"available": False, "reason": "No DJI telemetry found in clip."}

    valid_yaw = [s for s in telem if s.yaw_deg is not None]
    if not valid_yaw:
        return {"available": False, "reason": "Telemetry has GPS but no compass yaw orientation."}

    if req.originWgs84:
        origin = EnuOrigin(
            lat_deg=req.originWgs84["lat"],
            lon_deg=req.originWgs84["lon"],
            alt_m=req.originWgs84.get("altMeters", 0.0),
        )
    else:
        origin = EnuOrigin(
            lat_deg=valid_yaw[0].lat,
            lon_deg=valid_yaw[0].lon,
            alt_m=valid_yaw[0].abs_alt_m,
        )

    poses = build_telemetry_camera_poses(
        valid_yaw, origin, start_frame=0, end_frame=max(0, meta.frame_count - 1)
    )
    f_prior = round(meta.width * 0.78, 2)
    return {
        "available": True,
        "status": "geo_aligned",
        "originWgs84": {
            "lat": origin.lat_deg,
            "lon": origin.lon_deg,
            "altMeters": origin.alt_m,
        },
        "intrinsics": {
            "width": meta.width,
            "height": meta.height,
            "fx": f_prior,
            "fy": f_prior,
            "cx": meta.width / 2.0,
            "cy": meta.height / 2.0,
            "k1": 0.0,
            "k2": 0.0,
        },
        "frames": _serialize_frames(poses),
    }


@app.post("/align/auto-match")
def api_align_auto_match(req: AutoMatchRequest) -> Dict[str, Any]:
    """Automatically generate Satellite <-> Video landmarks using 3D perspective satellite matching."""
    import cv2

    meta = probe_video(req.videoPath)
    sec = max(0.0, req.frameIndex / meta.fps)
    ffmpeg = find_ffmpeg_binary()
    proc = subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{sec:.6f}",
            "-i",
            req.videoPath,
            "-frames:v",
            "1",
            "-vf",
            "scale=960:-2",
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
        raise HTTPException(status_code=500, detail="Could not extract video frame for auto-matching.")

    arr = np.frombuffer(proc.stdout, dtype=np.uint8)
    frame_bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if frame_bgr is None:
        raise HTTPException(status_code=500, detail="Failed to decode extracted video frame.")

    origin = EnuOrigin(
        lat_deg=req.originWgs84["lat"],
        lon_deg=req.originWgs84["lon"],
        alt_m=req.originWgs84.get("altMeters", 0.0),
    )
    intr = CameraIntrinsicsModel(
        width=int(req.intrinsics["width"]),
        height=int(req.intrinsics["height"]),
        fx=float(req.intrinsics["fx"]),
        fy=float(req.intrinsics["fy"]),
        cx=float(req.intrinsics["cx"]),
        cy=float(req.intrinsics["cy"]),
    )
    R = np.asarray(req.framePose["rMat"], dtype=np.float64).reshape(3, 3)
    t = np.asarray(req.framePose["tVec"], dtype=np.float64).reshape(3)
    pose = FrameExtrinsics(frame_index=req.frameIndex, R_w2c=R, t_w2c=t)

    dem = DemProvider(provider=req.demProvider, mapbox_token=req.mapboxToken)
    verts = [(float(v[0]), float(v[1])) for v in req.lotVerticesWgs84]
    matched = auto_match_satellite_to_frame(
        frame_bgr=frame_bgr,
        frame_index=req.frameIndex,
        origin=origin,
        pose=pose,
        intr=intr,
        lot_vertices_lon_lat=verts,
        dem=dem,
        sat_provider=req.satelliteProvider,
        mapbox_token=req.mapboxToken,
    )

    return {
        "landmarks": [
            {
                "id": f"auto_{uuid.uuid4().hex[:6]}",
                "name": f"{'Auto' if m.source == 'visual_match' else 'Seed'} {idx + 1}",
                "lat": m.lat,
                "lon": m.lon,
                "altMeters": m.alt_m,
                "frameIndex": m.frame_index,
                "pixelX": m.pixel_x,
                "pixelY": m.pixel_y,
                "source": m.source,
                "confidence": m.confidence,
            }
            for idx, m in enumerate(matched)
        ]
    }


@app.post("/dem/sample")
def api_dem_sample(req: DemSampleRequest) -> Dict[str, Any]:
    dem = DemProvider(provider=req.demProvider, mapbox_token=req.mapboxToken)
    alt = dem.sample_elevations([(req.lat, req.lon)], refine_us_anchor=True)[0]
    return {"altMeters": alt}


@app.post("/topo/contours")
def api_topo_contours(req: TopoContoursRequest) -> Dict[str, Any]:
    """Generate 3D ENU topographic contour polylines AND the shared 3D DEM terrain heightfield grid."""
    origin = EnuOrigin(
        lat_deg=req.originWgs84["lat"],
        lon_deg=req.originWgs84["lon"],
        alt_m=req.originWgs84.get("altMeters", 0.0),
    )
    dem = DemProvider(provider=req.demProvider, mapbox_token=req.mapboxToken)
    bias = dem.compute_us_datum_bias(origin.lat_deg, origin.lon_deg)
    contours, terrain_grid = generate_topo_and_terrain_enu(
        origin=origin,
        dem=dem,
        radius_meters=req.radiusMeters,
        interval_m=req.intervalMeters,
        datum_bias_m=bias,
    )
    return {"contours": contours, "terrainGrid": terrain_grid}


def _run_auto_calibrate_payload(
    req: MultiFrameCalibrateRequest,
    progress_cb: Optional[Any] = None,
) -> Dict[str, Any]:
    meta = probe_video(req.videoPath)
    telem = load_video_telemetry(req.videoPath)
    valid_yaw = [s for s in telem if s.yaw_deg is not None]
    if not valid_yaw:
        return {"available": False, "reason": "No DJI telemetry with compass/gimbal orientation found."}

    if req.originWgs84:
        origin = EnuOrigin(
            lat_deg=req.originWgs84["lat"],
            lon_deg=req.originWgs84["lon"],
            alt_m=req.originWgs84.get("altMeters", 0.0),
        )
    else:
        origin = EnuOrigin(
            lat_deg=valid_yaw[0].lat,
            lon_deg=valid_yaw[0].lon,
            alt_m=valid_yaw[0].abs_alt_m,
        )

    f_prior = round(meta.width * 0.78, 2)
    intr = CameraIntrinsicsModel(
        width=meta.width,
        height=meta.height,
        fx=f_prior,
        fy=f_prior,
        cx=meta.width / 2.0,
        cy=meta.height / 2.0,
    )
    dem = DemProvider(provider=req.demProvider, mapbox_token=req.mapboxToken)
    verts = [(float(v[0]), float(v[1])) for v in req.lotVerticesWgs84]
    end_f = req.endFrame if req.endFrame is not None else max(0, meta.frame_count - 1)

    cal = auto_calibrate_telemetry_multiframe(
        video_path=req.videoPath,
        telemetry=valid_yaw,
        origin=origin,
        intr=intr,
        lot_vertices_lon_lat=verts,
        dem=dem,
        start_frame=req.startFrame,
        end_frame=end_f,
        sat_provider=req.satelliteProvider,
        mapbox_token=req.mapboxToken,
        num_sample_frames=req.numSampleFrames,
        progress_cb=progress_cb,
    )
    return {
        "available": True,
        "applied": cal.applied,
        "confidence": cal.confidence,
        "focalScale": cal.focal_scale,
        "inlierFrameCount": cal.inlier_frame_count,
        "status": "geo_aligned",
        "originWgs84": {
            "lat": origin.lat_deg,
            "lon": origin.lon_deg,
            "altMeters": origin.alt_m,
        },
        "intrinsics": {
            "width": cal.intrinsics.width,
            "height": cal.intrinsics.height,
            "fx": cal.intrinsics.fx,
            "fy": cal.intrinsics.fy,
            "cx": cal.intrinsics.cx,
            "cy": cal.intrinsics.cy,
            "k1": 0.0,
            "k2": 0.0,
        },
        "reprojectionErrorPx": cal.reprojection_error_px,
        "visualMatchCount": cal.visual_match_count,
        "sampledFrames": cal.sampled_frames,
        "posOffsetEnu": list(cal.pos_offset_enu),
        "yprOffsetDeg": list(cal.ypr_offset_deg),
        "landmarks": [
            {
                "id": f"cal_{uuid.uuid4().hex[:6]}",
                "name": f"Cal {idx + 1}",
                "lat": m.lat,
                "lon": m.lon,
                "altMeters": m.alt_m,
                "frameIndex": m.frame_index,
                "pixelX": m.pixel_x,
                "pixelY": m.pixel_y,
            }
            for idx, m in enumerate(cal.landmarks)
        ],
        "frames": _serialize_frames(cal.poses),
    }


@app.post("/align/auto-calibrate")
def api_align_auto_calibrate(req: MultiFrameCalibrateRequest) -> Dict[str, Any]:
    """Synchronous adaptive multi-angle DJI telemetry + 3D satellite auto-calibration."""
    return _run_auto_calibrate_payload(req)


@app.post("/align/auto-calibrate/start")
def api_align_auto_calibrate_start(req: MultiFrameCalibrateRequest) -> Dict[str, Any]:
    """Start async adaptive multi-angle auto-calibration job with live progress reporting."""
    job_id = f"cal_{uuid.uuid4().hex[:10]}"
    state = CalibrateJobState(job_id=job_id, progress=0.02, message="Starting multi-angle calibration...")
    _CALIBRATE_JOBS[job_id] = state

    def _run() -> None:
        try:
            def _cb(pct: float, msg: str) -> None:
                state.progress = pct
                state.message = msg

            payload = _run_auto_calibrate_payload(req, progress_cb=_cb)
            state.result = payload
            state.progress = 1.0
            state.status = "completed"
        except Exception as exc:
            state.status = "failed"
            state.error = str(exc)
            state.message = f"Auto-calibration failed: {exc}"

    threading.Thread(target=_run, daemon=True).start()
    return {"jobId": job_id}


@app.get("/align/auto-calibrate/status/{job_id}")
def api_align_auto_calibrate_status(job_id: str) -> Dict[str, Any]:
    state = _CALIBRATE_JOBS.get(job_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Calibration job not found")
    return {
        "jobId": state.job_id,
        "status": state.status,
        "progress": state.progress,
        "message": state.message,
        "error": state.error,
        "result": state.result if state.status == "completed" else None,
    }


@app.get("/frame/extract")
def api_extract_frame(videoPath: str, frameIndex: int, width: int = 1280) -> Response:
    """Extract a single frame as JPEG (handles 10-bit HEVC clips that Chromium <video> may not decode)."""
    meta = probe_video(videoPath)
    sec = max(0.0, frameIndex / meta.fps)
    ffmpeg = find_ffmpeg_binary()
    proc = subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{sec:.6f}",
            "-i",
            videoPath,
            "-frames:v",
            "1",
            "-vf",
            f"scale={width}:-2",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-q:v",
            "4",
            "pipe:1",
        ],
        capture_output=True,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise HTTPException(status_code=500, detail="Failed to extract video frame.")
    return Response(content=proc.stdout, media_type="image/jpeg")


@app.post("/export/start")
def api_export_start(req: ExportStartRequest) -> Dict[str, Any]:
    exp_id = f"exp_{uuid.uuid4().hex[:10]}"
    cfg = ExportConfig(
        codec=req.codec,
        output_path=req.outputPath,
        width=req.width,
        height=req.height,
        fps_num=req.fpsNum,
        fps_den=req.fpsDen,
        source_video_path=req.sourceVideoPath,
        start_frame=req.startFrame,
        timecode_start=req.timecodeStart,
    )
    exporter = AlphaVideoPipeExporter(cfg)
    try:
        exporter.start()
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    _EXPORTERS[exp_id] = exporter
    return {"exportId": exp_id}


@app.post("/export/frame/{export_id}")
async def api_export_frame(export_id: str, request: Request) -> Dict[str, Any]:
    exporter = _EXPORTERS.get(export_id)
    if exporter is None:
        raise HTTPException(status_code=404, detail="Export session not found")
    raw = await request.body()
    try:
        exporter.write_frame(raw)
    except Exception as e:
        exporter.abort()
        del _EXPORTERS[export_id]
        raise HTTPException(status_code=400, detail=str(e))
    return {"framesWritten": exporter.frames_written}


@app.post("/export/finish/{export_id}")
def api_export_finish(export_id: str) -> Dict[str, Any]:
    exporter = _EXPORTERS.pop(export_id, None)
    if exporter is None:
        raise HTTPException(status_code=404, detail="Export session not found")
    try:
        out_path = exporter.finish()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    return {"outputPath": out_path, "framesWritten": exporter.frames_written}


@app.post("/export/abort/{export_id}")
def api_export_abort(export_id: str) -> Dict[str, Any]:
    exporter = _EXPORTERS.pop(export_id, None)
    if exporter is not None:
        exporter.abort()
    return {"aborted": True}
