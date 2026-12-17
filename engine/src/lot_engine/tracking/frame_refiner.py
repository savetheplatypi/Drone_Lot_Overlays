"""Dense per-frame pose interpolation & optical-flow PnP refinement between SfM keyframes."""

from __future__ import annotations

from typing import Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np
from scipy.interpolate import CubicSpline
from scipy.spatial.transform import Rotation, Slerp

from ..geo.align_solver import CameraIntrinsicsModel, FrameExtrinsics


def interpolate_keyframes_smooth(
    keyframes: Sequence[FrameExtrinsics],
    start_frame: int,
    end_frame: int,
) -> List[FrameExtrinsics]:
    """Generate smooth C2-continuous per-frame camera poses for [start_frame, end_frame].

    Uses natural/not-a-knot CubicSpline on camera centers and SLERP on camera rotations,
    with linear tangent extrapolation for any boundary frames slightly outside the first/last
    solved keyframe.
    """
    if not keyframes:
        raise ValueError("Cannot interpolate an empty keyframe list.")
    kfs = sorted(keyframes, key=lambda f: f.frame_index)
    if len(kfs) == 1:
        only = kfs[0]
        return [
            FrameExtrinsics(
                frame_index=fi, R_w2c=only.R_w2c.copy(), t_w2c=only.t_w2c.copy()
            )
            for fi in range(start_frame, end_frame + 1)
        ]

    kf_times = np.array([f.frame_index for f in kfs], dtype=np.float64)
    kf_centers = np.array([f.camera_center for f in kfs], dtype=np.float64)
    kf_rots = Rotation.from_matrix([f.R_w2c for f in kfs])

    # Cubic spline for camera center (falls back to linear if < 4 keyframes)
    if len(kfs) >= 4:
        pos_spline = CubicSpline(kf_times, kf_centers, axis=0, bc_type="not-a-knot")
    else:
        pos_spline = None

    slerp = Slerp(kf_times, kf_rots)

    t_min, t_max = float(kf_times[0]), float(kf_times[-1])
    # Precompute boundary velocities for clean clamping/extrapolation outside [t_min, t_max]
    vel_start = (kf_centers[1] - kf_centers[0]) / max(1.0, kf_times[1] - kf_times[0])
    vel_end = (kf_centers[-1] - kf_centers[-2]) / max(1.0, kf_times[-1] - kf_times[-2])

    out: List[FrameExtrinsics] = []
    for fi in range(start_frame, end_frame + 1):
        t = float(fi)
        if t < t_min:
            center = kf_centers[0] + vel_start * (t - t_min)
            rot_m = kfs[0].R_w2c.copy()
        elif t > t_max:
            center = kf_centers[-1] + vel_end * (t - t_max)
            rot_m = kfs[-1].R_w2c.copy()
        else:
            if pos_spline is not None:
                center = pos_spline(t)
            else:
                center = np.array(
                    [np.interp(t, kf_times, kf_centers[:, ax]) for ax in range(3)],
                    dtype=np.float64,
                )
            rot_m = slerp([t]).as_matrix()[0]

        t_w2c = -rot_m @ center
        out.append(FrameExtrinsics(frame_index=fi, R_w2c=rot_m, t_w2c=t_w2c))
    return out


def refine_segment_optical_flow_pnp(
    frames_gray: Sequence[Tuple[int, np.ndarray]],
    kf_frame_index: int,
    kf_pose: FrameExtrinsics,
    kf_pts2d: np.ndarray,
    kf_pts3d: np.ndarray,
    intrinsics_analysis: CameraIntrinsicsModel,
    initial_poses: Dict[int, FrameExtrinsics],
) -> Dict[int, FrameExtrinsics]:
    """Refine per-frame camera poses between keyframes using KLT optical flow + iterative PnP.

    Tracks visible 3D SfM map points forward with forward-backward LK consistency checking.
    Only accepts refined poses that stay geometrically consistent with the smooth spline prior.
    """
    refined: Dict[int, FrameExtrinsics] = {}
    if len(frames_gray) < 2 or len(kf_pts3d) < 12:
        return refined

    lk_params = dict(
        winSize=(21, 21),
        maxLevel=3,
        criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01),
    )

    prev_gray = frames_gray[0][1]
    curr_2d = kf_pts2d.astype(np.float32).reshape(-1, 1, 2)
    curr_3d = kf_pts3d.astype(np.float64).reshape(-1, 3)

    for fidx, gray in frames_gray[1:]:
        if len(curr_3d) < 12:
            break
        nxt, st_fwd, _ = cv2.calcOpticalFlowPyrLK(prev_gray, gray, curr_2d, None, **lk_params)
        if nxt is None or st_fwd is None:
            break
        back, st_bwd, _ = cv2.calcOpticalFlowPyrLK(gray, prev_gray, nxt, None, **lk_params)
        if back is None or st_bwd is None:
            break

        fb_err = np.linalg.norm(curr_2d.reshape(-1, 2) - back.reshape(-1, 2), axis=1)
        valid = (st_fwd.reshape(-1) == 1) & (st_bwd.reshape(-1) == 1) & (fb_err < 1.2)
        if int(np.sum(valid)) < 12:
            break

        pts2d_v = nxt.reshape(-1, 2)[valid]
        pts3d_v = curr_3d[valid]

        prior = initial_poses.get(fidx, kf_pose)
        rvec_init, _ = cv2.Rodrigues(prior.R_w2c)
        tvec_init = prior.t_w2c.reshape(3, 1).copy()

        ok, rvec, tvec, inliers = cv2.solvePnPRansac(
            pts3d_v,
            pts2d_v,
            intrinsics_analysis.K,
            intrinsics_analysis.dist_coeffs,
            rvec=rvec_init,
            tvec=tvec_init,
            useExtrinsicGuess=True,
            iterationsCount=60,
            reprojectionError=2.5,
            confidence=0.99,
            flags=cv2.SOLVEPNP_ITERATIVE,
        )
        if ok and inliers is not None and len(inliers) >= 12:
            R_new, _ = cv2.Rodrigues(rvec)
            t_new = tvec.reshape(3)
            # Blend gently with spline prior only if deviation is sane (guard against outliers)
            cand = FrameExtrinsics(frame_index=fidx, R_w2c=R_new, t_w2c=t_new)
            prior_c = prior.camera_center
            cand_c = cand.camera_center
            step_scale = max(1e-3, float(np.linalg.norm(kf_pose.camera_center - prior_c)))
            if np.linalg.norm(cand_c - prior_c) < max(0.25 * step_scale, 0.5):
                refined[fidx] = cand

        prev_gray = gray
        curr_2d = pts2d_v.astype(np.float32).reshape(-1, 1, 2)
        curr_3d = pts3d_v

    return refined
