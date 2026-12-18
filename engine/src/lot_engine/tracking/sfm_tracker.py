"""Fast 3D Drone Camera Tracker using FFmpeg proxy extraction, pycolmap sequential SfM,
optical-flow/spline full-FPS pose generation, and optional DJI telemetry Sim(3) auto-alignment.
"""

from __future__ import annotations

import hashlib
import math
import os
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np
import pycolmap

from ..geo.align_solver import (
    CameraIntrinsicsModel,
    FrameExtrinsics,
    Sim3Transform,
    apply_sim3_to_extrinsics,
    umeyama_sim3,
)
from ..geo.enu_projection import EnuOrigin, wgs84_batch_to_enu
from ..media.ffprobe import VideoMetadata, find_ffmpeg_binary, probe_video
from ..media.srt_parser import (
    TelemetrySample,
    build_telemetry_camera_poses,
    load_video_telemetry,
    yaw_pitch_roll_to_enu_r_w2c,
)
from .frame_refiner import interpolate_keyframes_smooth


@dataclass
class TrackOptions:
    start_frame: int = 0
    end_frame: Optional[int] = None
    analysis_width: int = 960
    target_keyframe_fps: float = 2.0
    max_keyframes: int = 90
    max_num_features: int = 1600
    sequential_overlap: int = 6
    use_telemetry_auto_align: bool = True


@dataclass
class TrackResult:
    video_meta: VideoMetadata
    intrinsics: CameraIntrinsicsModel
    sfm_frames: List[FrameExtrinsics]
    aligned_frames: Optional[List[FrameExtrinsics]] = None
    telemetry_origin: Optional[EnuOrigin] = None
    telemetry_sim3: Optional[Sim3Transform] = None
    telemetry_scale_meters: Optional[float] = None
    num_keyframes_extracted: int = 0
    num_keyframes_registered: int = 0
    num_points3d: int = 0
    mean_reprojection_error_px: float = 0.0
    elapsed_sec: float = 0.0
    sparse_points_sfm: List[List[float]] = field(default_factory=list)


ProgressCallback = Callable[[float, str], None]


def _find_cached_proxy(video_path: str, max_width: int = 1280) -> Optional[str]:
    """Return already-cached seek-friendly proxy MP4 if present (~30x faster keyframe extraction)."""
    try:
        stat = os.stat(video_path)
        sig = hashlib.sha1(
            f"v2_nob|{video_path}|{stat.st_size}|{stat.st_mtime}|{max_width}".encode()
        ).hexdigest()[:16]
        cache_dir = (
            Path(os.environ.get("LOCALAPPDATA", Path.home() / ".cache"))
            / "DroneLotOverlays"
            / "proxy_cache"
        )
        cand = cache_dir / f"proxy_{sig}.mp4"
        if cand.exists() and cand.stat().st_size > 10_000:
            return str(cand)
    except Exception:
        return None
    return None


def _extract_keyframes_ffmpeg(
    video_path: str,
    meta: VideoMetadata,
    start_frame: int,
    end_frame: int,
    stride: int,
    analysis_width: int,
    out_dir: Path,
) -> List[Tuple[int, Path]]:
    """Extract keyframe JPEGs cleanly using cached proxy or CUDA-accelerated FFmpeg."""
    ffmpeg = find_ffmpeg_binary()
    out_dir.mkdir(parents=True, exist_ok=True)

    # Calculate exact timestamp for fast input seek slightly before start_frame, then trim exact frames
    start_sec = start_frame / meta.fps
    duration_sec = (end_frame - start_frame + 1) / meta.fps

    # Compute analysis height preserving aspect ratio (divisible by 2)
    scale_w = min(analysis_width, meta.width)
    scale_h = int(round(meta.height * (scale_w / meta.width)))
    scale_h -= scale_h % 2

    vf = f"select='not(mod(n\\,{stride}))',scale={scale_w}:{scale_h}"
    pattern = str(out_dir / "kf_%05d.jpg")

    source_input = _find_cached_proxy(video_path) or video_path

    # Try CUDA hardware decode first (~5x faster on NVIDIA GPUs for 4K 10-bit HEVC), fallback to CPU
    extracted = False
    for hw_args in (["-hwaccel", "cuda"], []):
        cmd = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            *hw_args,
            "-ss",
            f"{start_sec:.6f}",
            "-i",
            source_input,
            "-t",
            f"{duration_sec:.6f}",
            "-vf",
            vf,
            "-fps_mode",
            "vfr",
            "-q:v",
            "2",
            pattern,
        ]
        proc = subprocess.run(cmd, capture_output=True)
        if proc.returncode == 0 and any(out_dir.glob("kf_*.jpg")):
            extracted = True
            break
    if not extracted:
        raise RuntimeError("FFmpeg failed to extract tracking keyframes.")

    files = sorted(out_dir.glob("kf_*.jpg"))
    result: List[Tuple[int, Path]] = []
    for idx, fpath in enumerate(files):
        fidx = start_frame + idx * stride
        if fidx <= end_frame:
            result.append((fidx, fpath))
    return result


def _try_auto_align_with_telemetry(
    sfm_frames: List[FrameExtrinsics],
    telemetry: List[TelemetrySample],
    origin_hint: Optional[EnuOrigin] = None,
) -> Tuple[Optional[Sim3Transform], Optional[EnuOrigin], Optional[float]]:
    """Align SfM camera trajectory to real-world ENU using BOTH DJI GPS positions AND
    DJI camera/gimbal orientations.

    Using orientation eliminates the 1-DOF roll ambiguity around straight-line drone paths
    so the KML lot automatically appears on the hillside with zero landmark clicks!
    """
    if not telemetry or len(sfm_frames) < 4:
        return None, None, None

    telem_by_frame: Dict[int, TelemetrySample] = {s.frame_index: s for s in telemetry}
    max_telem_frame = max(telem_by_frame.keys())

    matched_sfm: List[FrameExtrinsics] = []
    matched_samples: List[TelemetrySample] = []
    for f in sfm_frames:
        sample = telem_by_frame.get(f.frame_index)
        if sample is None:
            for delta in (1, -1, 2, -2):
                cand = telem_by_frame.get(f.frame_index + delta)
                if cand is not None:
                    sample = cand
                    break
        if sample is None and f.frame_index <= max_telem_frame:
            continue
        if sample is not None:
            matched_sfm.append(f)
            matched_samples.append(sample)

    if len(matched_sfm) < 6:
        return None, None, None

    lat_lon_alt = [(s.lat, s.lon, s.abs_alt_m) for s in matched_samples]
    origin = origin_hint or EnuOrigin(
        lat_deg=float(np.mean([p[0] for p in lat_lon_alt])),
        lon_deg=float(np.mean([p[1] for p in lat_lon_alt])),
        alt_m=float(np.mean([p[2] for p in lat_lon_alt])),
    )
    gps_enu = wgs84_batch_to_enu(lat_lon_alt, origin)
    sfm_centers = np.asarray([f.camera_center for f in matched_sfm], dtype=np.float64)

    # Deduplicate static GPS samples (10Hz GPS vs 60Hz video)
    keep_idx = [0]
    for i in range(1, len(gps_enu)):
        if np.linalg.norm(gps_enu[i] - gps_enu[keep_idx[-1]]) > 0.25:
            keep_idx.append(i)

    path_len_m = (
        float(np.sum(np.linalg.norm(np.diff(gps_enu[keep_idx], axis=0), axis=1)))
        if len(keep_idx) >= 2
        else 0.0
    )

    # Use calibrated 3-axis motorized gimbal orientations (zero wind-wobble!) when available
    rot_accum = np.zeros((3, 3), dtype=np.float64)
    rot_count = 0
    telem_poses = build_telemetry_camera_poses(
        telemetry, origin, start_frame=0, end_frame=max(max_telem_frame, sfm_frames[-1].frame_index)
    )
    telem_pose_map = {p.frame_index: p for p in telem_poses}
    for f, s in zip(matched_sfm, matched_samples):
        tp = telem_pose_map.get(f.frame_index)
        if tp is not None:
            rot_accum += tp.R_w2c.T @ f.R_w2c
            rot_count += 1
        elif s.yaw_deg is not None:
            R_enu_telem = yaw_pitch_roll_to_enu_r_w2c(
                s.yaw_deg, s.pitch_deg or 0.0, s.roll_deg or 0.0
            )
            rot_accum += R_enu_telem.T @ f.R_w2c
            rot_count += 1

    if rot_count >= 4 and len(keep_idx) >= 2:
        # Project average rotation onto SO(3) via SVD polar decomposition
        U, _, Vt = np.linalg.svd(rot_accum)
        S = np.eye(3)
        if np.linalg.det(U @ Vt) < 0:
            S[2, 2] = -1.0
        R_w = U @ S @ Vt

        # Solve optimal positive scale & translation with R_w fixed (zero roll ambiguity!)
        src = sfm_centers[keep_idx]
        dst = gps_enu[keep_idx]
        mu_s = src.mean(axis=0)
        mu_d = dst.mean(axis=0)
        src_rot = (src - mu_s) @ R_w.T
        dst_c = dst - mu_d
        denom = float(np.sum(src_rot * src_rot))
        if denom > 1e-9:
            scale = float(np.sum(src_rot * dst_c) / denom)
            if scale <= 1e-4:
                # Fallback to norm ratio if GPS noise flipped dot product
                scale = float(np.sqrt(np.sum(dst_c * dst_c) / denom))
            t_w = mu_d - scale * (R_w @ mu_s)
            return Sim3Transform(scale=max(scale, 1e-4), R=R_w, t=t_w), origin, path_len_m

    # Fallback when no yaw/pitch is present (e.g., position-only SRT)
    gps_span = float(np.linalg.norm(gps_enu.max(axis=0) - gps_enu.min(axis=0)))
    if gps_span < 5.0 or len(keep_idx) < 4:
        return None, origin, None

    sim3 = umeyama_sim3(sfm_centers[keep_idx], gps_enu[keep_idx])
    return sim3, origin, path_len_m


def track_drone_video(
    video_path: str,
    options: Optional[TrackOptions] = None,
    origin_hint: Optional[EnuOrigin] = None,
    progress_cb: Optional[ProgressCallback] = None,
) -> TrackResult:
    """Run full 3D camera tracking on a drone clip segment and return calibrated per-frame poses."""
    t0 = time.perf_counter()
    opts = options or TrackOptions()

    def report(pct: float, msg: str) -> None:
        if progress_cb:
            progress_cb(pct, msg)

    report(0.02, "Probing video metadata...")
    meta = probe_video(video_path)
    start_f = max(0, opts.start_frame)
    end_f = min(meta.frame_count - 1, opts.end_frame) if opts.end_frame is not None else (meta.frame_count - 1)
    if end_f <= start_f:
        raise ValueError(f"Invalid frame range: {start_f}..{end_f}")

    total_frames = end_f - start_f + 1
    stride = max(1, int(round(meta.fps / opts.target_keyframe_fps)))
    # Cap total keyframes so even long 45s clips stay super fast
    if (total_frames / stride) > opts.max_keyframes:
        stride = max(1, int(math.ceil(total_frames / opts.max_keyframes)))

    work_dir = Path(tempfile.mkdtemp(prefix="lot_track_"))
    try:
        img_dir = work_dir / "images"
        db_path = work_dir / "database.db"
        sparse_dir = work_dir / "sparse"
        sparse_dir.mkdir(parents=True, exist_ok=True)

        report(0.08, f"Extracting analysis keyframes (every {stride} frames)...")
        kf_entries = _extract_keyframes_ffmpeg(
            video_path, meta, start_f, end_f, stride, opts.analysis_width, img_dir
        )
        if len(kf_entries) < 4:
            raise RuntimeError(
                f"Too few keyframes extracted ({len(kf_entries)}). Need at least 4 frames with motion."
            )
        fname_to_frameidx: Dict[str, int] = {p.name: fi for fi, p in kf_entries}

        # Step 1: Feature extraction (pycolmap SIFT with SINGLE SIMPLE_PINHOLE camera model).
        # Modern DJI drones undistort video in-camera; fixing k1=0 prevents focal/distortion
        # degeneracy over distant mountain slopes and dramatically improves registration rate.
        report(0.22, f"Extracting 3D features across {len(kf_entries)} keyframes...")
        reader_opts = pycolmap.ImageReaderOptions()
        reader_opts.camera_model = "SIMPLE_PINHOLE"
        # Sensible 28mm-eq drone prior: f ~= 0.78 * width (still refined by bundle adjustment)
        scale_w = min(opts.analysis_width, meta.width)
        scale_h = int(round(meta.height * (scale_w / meta.width)))
        scale_h -= scale_h % 2
        f_prior = round(scale_w * 0.78, 2)
        reader_opts.camera_params = f"{f_prior},{scale_w / 2.0:.2f},{scale_h / 2.0:.2f}"

        extract_opts = pycolmap.FeatureExtractionOptions()
        extract_opts.max_image_size = opts.analysis_width
        extract_opts.sift.max_num_features = opts.max_num_features
        extract_opts.num_threads = max(1, (os.cpu_count() or 4) - 1)

        pycolmap.extract_features(
            database_path=str(db_path),
            image_path=str(img_dir),
            camera_mode=pycolmap.CameraMode.SINGLE,
            reader_options=reader_opts,
            extraction_options=extract_opts,
            device=pycolmap.Device.auto,
        )

        # Step 2: Sequential feature matching (fast linear overlap for smooth drone trajectories)
        report(0.45, "Matching sequential drone frames...")
        pairing_opts = pycolmap.SequentialPairingOptions()
        pairing_opts.overlap = min(opts.sequential_overlap, len(kf_entries))
        pairing_opts.quadratic_overlap = False
        pairing_opts.num_threads = max(1, (os.cpu_count() or 4) - 1)

        match_opts = pycolmap.FeatureMatchingOptions()
        match_opts.num_threads = max(1, (os.cpu_count() or 4) - 1)

        pycolmap.match_sequential(
            database_path=str(db_path),
            matching_options=match_opts,
            pairing_options=pairing_opts,
            device=pycolmap.Device.auto,
        )

        # Pre-load DJI telemetry if available so we can inject exact ENU GPS PosePriors
        # directly into COLMAP bundle adjustment (prevents forward-motion pitch dive & scale drift!)
        telemetry: List[TelemetrySample] = []
        telem_origin: Optional[EnuOrigin] = origin_hint
        has_gps_priors = False
        if opts.use_telemetry_auto_align and (
            meta.has_embedded_dji_telemetry or meta.srt_telemetry_path
        ):
            telemetry = load_video_telemetry(video_path)
            if telemetry:
                if telem_origin is None:
                    telem_origin = EnuOrigin(
                        lat_deg=float(np.mean([s.lat for s in telemetry])),
                        lon_deg=float(np.mean([s.lon for s in telemetry])),
                        alt_m=float(np.mean([s.abs_alt_m for s in telemetry])),
                    )
                telem_map = {s.frame_index: s for s in telemetry}
                priors_written = 0
                with pycolmap.Database.open(str(db_path)) as db:
                    for img in db.read_all_images():
                        fidx = fname_to_frameidx.get(img.name)
                        if fidx is None:
                            continue
                        samp = telem_map.get(fidx)
                        if samp is None:
                            for d in (1, -1, 2, -2):
                                samp = telem_map.get(fidx + d)
                                if samp is not None:
                                    break
                        if samp is None:
                            continue
                        pos_enu = wgs84_batch_to_enu(
                            [(samp.lat, samp.lon, samp.abs_alt_m)], telem_origin
                        )[0]
                        prior = pycolmap.PosePrior(
                            corr_data_id=img.data_id,
                            position=pos_enu,
                            position_covariance=np.diag([4.0, 4.0, 9.0]),
                            coordinate_system=pycolmap.PosePriorCoordinateSystem.CARTESIAN,
                        )
                        db.write_pose_prior(prior)
                        priors_written += 1
                has_gps_priors = priors_written >= 6

        # Step 3: Incremental 3D SfM + Bundle Adjustment
        # Lock focal length during incremental registration AND use DJI GPS pose priors when
        # available so forward-pushing drone shots cannot suffer pitch-curve or scale drift!
        report(0.65, "Solving 3D camera trajectory & GPS-constrained bundle adjustment...")
        mapper_opts = pycolmap.IncrementalPipelineOptions()
        mapper_opts.multiple_models = False
        mapper_opts.extract_colors = False
        mapper_opts.ba_refine_focal_length = False
        mapper_opts.ba_refine_extra_params = False
        mapper_opts.ba_global_max_num_iterations = 25
        mapper_opts.ba_local_max_num_iterations = 15
        mapper_opts.ba_global_frames_ratio = 1.4
        if has_gps_priors:
            mapper_opts.use_prior_position = True
            mapper_opts.use_robust_loss_on_prior_position = True
            mapper_opts.prior_position_loss_scale = 2.0
        mapper_opts.num_threads = max(1, (os.cpu_count() or 4) - 1)

        recons = pycolmap.incremental_mapping(
            database_path=str(db_path),
            image_path=str(img_dir),
            output_path=str(sparse_dir),
            options=mapper_opts,
        )
        if not recons:
            raise RuntimeError(
                "3D camera tracking failed to reconstruct a model. Try a clip segment with more camera translation/parallax."
            )

        # Pick largest reconstruction by registered images
        best_rec = max(recons.values(), key=lambda r: r.num_reg_images())
        if best_rec.num_reg_images() < 3:
            raise RuntimeError("Too few keyframes registered in 3D reconstruction.")

        # Extract intrinsics scaled back up to FULL source video resolution
        cam = next(iter(best_rec.cameras.values()))
        scale_x = meta.width / float(cam.width)
        scale_y = meta.height / float(cam.height)
        K_an = cam.calibration_matrix()
        k1 = float(cam.params[3]) if len(cam.params) >= 4 else 0.0
        k2 = float(cam.params[4]) if len(cam.params) >= 5 else 0.0

        intrinsics_full = CameraIntrinsicsModel(
            width=meta.width,
            height=meta.height,
            fx=float(K_an[0, 0] * scale_x),
            fy=float(K_an[1, 1] * scale_y),
            cx=float(K_an[0, 2] * scale_x),
            cy=float(K_an[1, 2] * scale_y),
            k1=k1,
            k2=k2,
        )

        # Extract keyframe poses
        kf_poses: List[FrameExtrinsics] = []
        for img in best_rec.images.values():
            if not img.has_pose:
                continue
            fidx = fname_to_frameidx.get(img.name)
            if fidx is None:
                continue
            pose = img.cam_from_world()
            R = np.asarray(pose.rotation.matrix(), dtype=np.float64)
            t = np.asarray(pose.translation, dtype=np.float64).reshape(3)
            kf_poses.append(FrameExtrinsics(frame_index=fidx, R_w2c=R, t_w2c=t))

        kf_poses.sort(key=lambda f: f.frame_index)
        mean_reproj = float(best_rec.compute_mean_reprojection_error())
        num_pts = int(best_rec.num_points3D())

        # Subsample up to 2,000 sparse 3D points for optional 3D viewport visualization
        pts_list: List[List[float]] = []
        all_pts = list(best_rec.points3D.values())
        step_p = max(1, len(all_pts) // 2000)
        for p3 in all_pts[::step_p]:
            xyz = p3.xyz
            pts_list.append([float(xyz[0]), float(xyz[1]), float(xyz[2])])

        report(0.85, f"Interpolating smooth 3D camera path across {total_frames} frames...")
        full_sfm_frames = interpolate_keyframes_smooth(kf_poses, start_f, end_f)

        # Step 4: Optional DJI embedded/SRT telemetry auto-alignment & sanity guard!
        aligned_frames: Optional[List[FrameExtrinsics]] = None
        telem_sim3: Optional[Sim3Transform] = None
        telem_scale_m: Optional[float] = None

        if opts.use_telemetry_auto_align and telemetry:
            report(0.92, "Aligning & validating 3D track against DJI GPS + gimbal attitude...")
            telem_sim3, telem_origin, telem_scale_m = _try_auto_align_with_telemetry(
                full_sfm_frames, telemetry, origin_hint=telem_origin
            )
            if telem_sim3 is not None:
                cand_aligned = apply_sim3_to_extrinsics(full_sfm_frames, telem_sim3)
                # Validate that visual SfM trajectory didn't diverge wildly from physical DJI GPS
                # (e.g., pure-forward bas-relief drift > 25m RMS against GPS).
                telem_by_f = {s.frame_index: s for s in telemetry}
                errs = []
                for f in cand_aligned[:: max(1, len(cand_aligned) // 30)]:
                    s = telem_by_f.get(f.frame_index)
                    if s is not None and telem_origin is not None:
                        g_enu = wgs84_batch_to_enu([(s.lat, s.lon, s.abs_alt_m)], telem_origin)[0]
                        errs.append(float(np.linalg.norm(f.camera_center - g_enu)))
                mean_gps_err = float(np.mean(errs)) if errs else 0.0
                if mean_gps_err > 22.0 and telem_origin is not None:
                    # Fallback to smoothed DJI GPS + gimbal attitude track when monocular SfM
                    # exhibits severe forward-motion curvature drift, preserving lock across the whole clip.
                    telem_poses = build_telemetry_camera_poses(
                        telemetry, telem_origin, start_frame=start_f, end_frame=end_f
                    )
                    if len(telem_poses) == len(full_sfm_frames):
                        aligned_frames = telem_poses
                    else:
                        aligned_frames = cand_aligned
                else:
                    aligned_frames = cand_aligned

        elapsed = time.perf_counter() - t0
        report(1.0, f"3D tracking complete in {elapsed:.1f}s ({len(kf_poses)}/{len(kf_entries)} keyframes locked)")

        return TrackResult(
            video_meta=meta,
            intrinsics=intrinsics_full,
            sfm_frames=full_sfm_frames,
            aligned_frames=aligned_frames,
            telemetry_origin=telem_origin,
            telemetry_sim3=telem_sim3,
            telemetry_scale_meters=telem_scale_m,
            num_keyframes_extracted=len(kf_entries),
            num_keyframes_registered=len(kf_poses),
            num_points3d=num_pts,
            mean_reprojection_error_px=mean_reproj,
            elapsed_sec=elapsed,
            sparse_points_sfm=pts_list,
        )
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
