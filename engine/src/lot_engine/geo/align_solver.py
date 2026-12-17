"""3D Geo-Alignment Solver: Locks an SfM camera track into real-world ENU meters.

Supports:
1. Landmark-based 7-DOF Sim(3) nonlinear bundle optimization from 3+ (lat, lon, alt) <-> (frame, x, y) clicks.
2. Optional DJI telemetry camera-center Umeyama Sim(3) initialization (gives exact metric scale
   even when landmarks are clicked on only a single frame!).
3. Conversion from OpenCV camera extrinsics (R_w2c, t_w2c) to Three.js ENU camera poses.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation


@dataclass
class CameraIntrinsicsModel:
    width: int
    height: int
    fx: float
    fy: float
    cx: float
    cy: float
    k1: float = 0.0
    k2: float = 0.0

    @property
    def K(self) -> np.ndarray:
        return np.array(
            [[self.fx, 0.0, self.cx], [0.0, self.fy, self.cy], [0.0, 0.0, 1.0]],
            dtype=np.float64,
        )

    @property
    def dist_coeffs(self) -> np.ndarray:
        return np.array([self.k1, self.k2, 0.0, 0.0], dtype=np.float64)


@dataclass
class FrameExtrinsics:
    frame_index: int
    R_w2c: np.ndarray  # (3, 3) world-to-camera rotation (OpenCV +X right, +Y down, +Z forward)
    t_w2c: np.ndarray  # (3,) world-to-camera translation

    @property
    def camera_center(self) -> np.ndarray:
        return -self.R_w2c.T @ self.t_w2c


@dataclass
class LandmarkObservation:
    enu_xyz: np.ndarray  # (3,) East, North, Up meters
    frame_index: int
    pixel_xy: np.ndarray  # (2,) full-res image coordinates


@dataclass
class Sim3Transform:
    """Maps SfM coordinates to real-world ENU coordinates: X_enu = scale * R @ X_sfm + t."""

    scale: float
    R: np.ndarray  # (3, 3)
    t: np.ndarray  # (3,)
    reprojection_error_px: float = 0.0


def apply_sim3_to_extrinsics(
    sfm_frames: Sequence[FrameExtrinsics],
    sim3: Sim3Transform,
) -> List[FrameExtrinsics]:
    """Transform SfM camera poses into real-world ENU coordinates via Sim(3).

    Preserves exact perspective projection for all 3D points transformed by the same Sim(3).
    """
    out: List[FrameExtrinsics] = []
    for f in sfm_frames:
        c_sfm = f.camera_center
        c_enu = sim3.scale * (sim3.R @ c_sfm) + sim3.t
        R_enu = f.R_w2c @ sim3.R.T
        t_enu = -R_enu @ c_enu
        out.append(FrameExtrinsics(frame_index=f.frame_index, R_w2c=R_enu, t_w2c=t_enu))
    return out


def opencv_pose_to_threejs_enu(
    frame: FrameExtrinsics,
) -> Tuple[List[float], List[float]]:
    """Convert OpenCV ENU world-to-camera pose into Three.js (position, quaternion [x,y,z,w]).

    OpenCV camera frame: +X right, +Y down, +Z forward.
    Three.js camera frame: +X right, +Y up, -Z forward.
    Both share our ENU world frame (+X East, +Y North, +Z Up) OR Three.js Y-up mapped cleanly;
    we keep ENU (+X East, +Y North, +Z Up) in Three.js with camera.up = (0, 0, 1) so
    coordinates match GPS/DEM directly without axis confusion.
    """
    # Flip Y and Z of camera local axes to convert OpenCV cam -> Three.js cam
    cv_to_gl = np.diag([1.0, -1.0, -1.0])
    # Camera-to-world rotation in Three.js: R_c2w_gl = R_w2c^T @ cv_to_gl
    R_c2w = frame.R_w2c.T @ cv_to_gl
    quat = Rotation.from_matrix(R_c2w).as_quat()  # [x, y, z, w]
    pos = frame.camera_center
    return [float(pos[0]), float(pos[1]), float(pos[2])], [
        float(quat[0]),
        float(quat[1]),
        float(quat[2]),
        float(quat[3]),
    ]


def umeyama_sim3(src_pts: np.ndarray, dst_pts: np.ndarray) -> Sim3Transform:
    """Closed-form Umeyama Sim(3) alignment: dst ~= scale * R @ src + t."""
    src = np.asarray(src_pts, dtype=np.float64)
    dst = np.asarray(dst_pts, dtype=np.float64)
    if src.shape[0] < 3 or src.shape != dst.shape:
        raise ValueError("Umeyama Sim(3) requires at least 3 matching 3D point pairs.")

    mu_s = src.mean(axis=0)
    mu_d = dst.mean(axis=0)
    s_c = src - mu_s
    d_c = dst - mu_d

    var_s = float(np.mean(np.sum(s_c * s_c, axis=1)))
    if var_s < 1e-12:
        raise ValueError("Degenerate source point configuration (zero variance).")

    cov = (d_c.T @ s_c) / src.shape[0]
    U, D, Vt = np.linalg.svd(cov)
    S = np.eye(3)
    if np.linalg.det(U) * np.linalg.det(Vt) < 0:
        S[2, 2] = -1.0

    R = U @ S @ Vt
    scale = float(np.trace(np.diag(D) @ S) / var_s)
    t = mu_d - scale * (R @ mu_s)
    return Sim3Transform(scale=max(scale, 1e-6), R=R, t=t)


def _project_point(
    intrinsics: CameraIntrinsicsModel,
    R_w2c: np.ndarray,
    t_w2c: np.ndarray,
    pt_world: np.ndarray,
) -> np.ndarray:
    p_cam = R_w2c @ pt_world + t_w2c
    z = p_cam[2]
    if z <= 1e-4:
        # Behind camera penalty
        return np.array([1e5, 1e5], dtype=np.float64)
    xn = p_cam[0] / z
    yn = p_cam[1] / z
    r2 = xn * xn + yn * yn
    radial = 1.0 + intrinsics.k1 * r2 + intrinsics.k2 * r2 * r2
    u = intrinsics.fx * (xn * radial) + intrinsics.cx
    v = intrinsics.fy * (yn * radial) + intrinsics.cy
    return np.array([u, v], dtype=np.float64)


def solve_geo_alignment_from_landmarks(
    sfm_frames: Sequence[FrameExtrinsics],
    intrinsics: CameraIntrinsicsModel,
    landmarks: Sequence[LandmarkObservation],
    initial_sim3: Optional[Sim3Transform] = None,
    fixed_scale: Optional[float] = None,
) -> Sim3Transform:
    """Solve the 7-DOF Sim(3) mapping SfM -> ENU from 3+ satellite<->video landmark clicks.

    - If landmarks are on >= 2 frames with camera motion, all 7 DOF (scale, R, t) are observable.
    - If landmarks are on 1 frame, provide `fixed_scale` or `initial_sim3` (e.g., from DJI GPS)
      to lock metric scale cleanly while solving exact camera pose via PnP + nonlinear refinement.
    """
    if len(landmarks) < 3:
        raise ValueError("At least 3 landmark correspondences are required for 3D geo-alignment.")

    frame_map: Dict[int, FrameExtrinsics] = {f.frame_index: f for f in sfm_frames}
    valid_obs = [obs for obs in landmarks if obs.frame_index in frame_map]
    if len(valid_obs) < 3:
        raise ValueError("Fewer than 3 landmarks reference tracked video frames.")

    # Step 1: Build initial Sim(3) guess
    if initial_sim3 is not None:
        init_scale = fixed_scale if fixed_scale is not None else initial_sim3.scale
        init_R = initial_sim3.R.copy()
        init_t = initial_sim3.t.copy()
    else:
        # Group observations by frame and pick the frame with the most landmarks for PnP init
        by_frame: Dict[int, List[LandmarkObservation]] = {}
        for obs in valid_obs:
            by_frame.setdefault(obs.frame_index, []).append(obs)
        best_fidx, best_obs = max(by_frame.items(), key=lambda kv: len(kv[1]))

        if len(best_obs) >= 4:
            obj_pts = np.array([o.enu_xyz for o in best_obs], dtype=np.float64)
            img_pts = np.array([o.pixel_xy for o in best_obs], dtype=np.float64)
            ok, rvec, tvec = cv2.solvePnP(
                obj_pts,
                img_pts,
                intrinsics.K,
                intrinsics.dist_coeffs,
                flags=cv2.SOLVEPNP_SQPNP,
            )
            if ok:
                R_enu_0, _ = cv2.Rodrigues(rvec)
                t_enu_0 = tvec.reshape(3)
                c_enu_0 = -R_enu_0.T @ t_enu_0
                sfm_0 = frame_map[best_fidx]
                # R_enu_0 = R_sfm_0 @ R_w^T  =>  R_w = R_enu_0^T @ R_sfm_0
                init_R = R_enu_0.T @ sfm_0.R_w2c
                init_scale = fixed_scale if fixed_scale is not None else 10.0
                init_t = c_enu_0 - init_scale * (init_R @ sfm_0.camera_center)
            else:
                init_scale = fixed_scale if fixed_scale is not None else 10.0
                init_R = np.eye(3)
                init_t = np.mean([o.enu_xyz for o in valid_obs], axis=0) + np.array([0.0, 0.0, 100.0])
        else:
            # 3-point P3P or multi-frame fallback
            init_scale = fixed_scale if fixed_scale is not None else 10.0
            init_R = np.eye(3)
            init_t = np.mean([o.enu_xyz for o in valid_obs], axis=0) + np.array([0.0, 0.0, 100.0])

    # Determine whether scale is observable (observations across >1 distinct frames)
    distinct_frames = {o.frame_index for o in valid_obs}
    optimize_scale = (fixed_scale is None) and (len(distinct_frames) >= 2)

    init_rotvec = Rotation.from_matrix(init_R).as_rotvec()
    if optimize_scale:
        x0 = np.concatenate([[np.log(max(init_scale, 1e-4))], init_rotvec, init_t])
    else:
        x0 = np.concatenate([init_rotvec, init_t])
        const_scale = fixed_scale if fixed_scale is not None else init_scale

    def unpack(params: np.ndarray) -> Tuple[float, np.ndarray, np.ndarray]:
        if optimize_scale:
            sc = float(np.exp(np.clip(params[0], -10.0, 10.0)))
            rv = params[1:4]
            tv = params[4:7]
        else:
            sc = float(const_scale)
            rv = params[0:3]
            tv = params[3:6]
        return sc, Rotation.from_rotvec(rv).as_matrix(), tv

    def residuals(params: np.ndarray) -> np.ndarray:
        sc, R_w, t_w = unpack(params)
        errs: List[float] = []
        for obs in valid_obs:
            sfm_f = frame_map[obs.frame_index]
            c_enu = sc * (R_w @ sfm_f.camera_center) + t_w
            R_enu = sfm_f.R_w2c @ R_w.T
            t_enu = -R_enu @ c_enu
            pred = _project_point(intrinsics, R_enu, t_enu, obs.enu_xyz)
            diff = pred - obs.pixel_xy
            errs.append(float(diff[0]))
            errs.append(float(diff[1]))
        return np.array(errs, dtype=np.float64)

    res = least_squares(
        residuals,
        x0,
        method="trf",
        loss="soft_l1",
        f_scale=5.0,
        max_nfev=800,
    )

    sc, R_w, t_w = unpack(res.x)
    final_res = residuals(res.x).reshape(-1, 2)
    rmse_px = float(np.sqrt(np.mean(np.sum(final_res * final_res, axis=1))))
    return Sim3Transform(scale=sc, R=R_w, t=t_w, reprojection_error_px=rmse_px)
