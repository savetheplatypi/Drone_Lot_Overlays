"""FastAPI local sidecar RPC server for Drone Lot Overlays desktop app."""

from __future__ import annotations

import base64
import os
import subprocess
import threading
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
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
from .media.exporter import AlphaVideoPipeExporter, ExportConfig
from .media.ffprobe import find_ffmpeg_binary, probe_video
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


_TRACK_JOBS: Dict[str, TrackJobState] = {}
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


@app.get("/health")
def health() -> Dict[str, Any]:
    try:
        ff = find_ffmpeg_binary()
    except FileNotFoundError:
        ff = None
    return {"ok": True, "version": "0.1.0", "ffmpeg": ff}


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

    # Establish shared ENU origin at centroid of first lot
    all_lons = [v[0] for lot in doc.lots for v in lot.vertices_lon_lat]
    all_lats = [v[1] for lot in doc.lots for v in lot.vertices_lon_lat]
    mean_lat = float(np.mean(all_lats))
    mean_lon = float(np.mean(all_lons))
    origin_elev = dem.sample_elevations([(mean_lat, mean_lon)], refine_us_anchor=True)[0]
    origin = EnuOrigin(lat_deg=mean_lat, lon_deg=mean_lon, alt_m=origin_elev)

    lots_out = []
    for idx, lot in enumerate(doc.lots):
        sub = subdivide_polygon_wgs84(lot.vertices_lon_lat, max_segment_meters=req.maxSegmentMeters)
        elevs = dem.sample_elevations([(lat, lon) for lon, lat in sub], refine_us_anchor=False)
        # Apply same USGS datum anchor offset if needed
        if elevs:
            # Anchor offset is consistent across tiles; sample centroid for quick offset check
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
                "visible": idx == 0,  # Enable primary lot by default; user can toggle neighbors on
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
        alt = dem.sample_elevations([(pt.lat, pt.lon)], refine_us_anchor=False)[0]
        enu = wgs84_to_enu(pt.lat, pt.lon, alt, origin)
        points_out.append(
            {
                "id": pt.id,
                "name": pt.name,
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


@app.post("/proxy/generate")
def api_generate_proxy(req: ProxyGenerateRequest) -> Dict[str, Any]:
    """Generate a fast 8-bit H.264 1080p/720p proxy so 10-bit HEVC drone clips scrub smoothly in Chromium."""
    import hashlib
    from pathlib import Path

    if not os.path.isfile(req.videoPath):
        raise HTTPException(status_code=400, detail=f"Video not found: {req.videoPath}")

    stat = os.stat(req.videoPath)
    sig = hashlib.sha1(f"{req.videoPath}|{stat.st_size}|{stat.st_mtime}|{req.maxWidth}".encode()).hexdigest()[:16]
    cache_dir = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".cache")) / "DroneLotOverlays" / "proxy_cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    out_mp4 = cache_dir / f"proxy_{sig}.mp4"
    if out_mp4.exists() and out_mp4.stat().st_size > 10_000:
        return {"proxyPath": str(out_mp4), "cached": True}

    ffmpeg = find_ffmpeg_binary()
    # Try GPU NVENC first for ~10x faster proxy generation; fall back cleanly to OpenH264
    for enc_args in [
        ["-c:v", "h264_nvenc", "-preset", "p2", "-cq", "24", "-g", "15"],
        ["-c:v", "libopenh264", "-b:v", "6M", "-g", "15"],
    ]:
        cmd = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            req.videoPath,
            "-map",
            "0:v:0",
            "-vf",
            f"scale={req.maxWidth}:-2,format=yuv420p",
            *enc_args,
            "-an",
            "-movflags",
            "+faststart",
            str(out_mp4),
        ]
        proc = subprocess.run(cmd, capture_output=True)
        if proc.returncode == 0 and out_mp4.exists():
            return {"proxyPath": str(out_mp4), "cached": False}

    raise HTTPException(status_code=500, detail="Failed to generate preview proxy video.")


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
