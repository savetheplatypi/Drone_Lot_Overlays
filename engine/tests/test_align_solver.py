"""Synthetic verification of 7-DOF Sim(3) landmark geo-alignment solver."""

import numpy as np
from scipy.spatial.transform import Rotation

from lot_engine.geo.align_solver import (
    CameraIntrinsicsModel,
    FrameExtrinsics,
    LandmarkObservation,
    Sim3Transform,
    apply_sim3_to_extrinsics,
    opencv_pose_to_threejs_enu,
    solve_geo_alignment_from_landmarks,
)


def test_sim3_landmark_alignment_recovers_sloped_terrain_subpixel():
    rng = np.random.default_rng(42)
    intr = CameraIntrinsicsModel(
        width=3840, height=2160, fx=2800.0, fy=2800.0, cx=1920.0, cy=1080.0
    )

    # True ENU camera orbit looking down at a sloped hillside lot centered near (0,0,0)
    true_enu_frames = []
    for fidx in range(0, 120, 10):
        angle = np.radians(fidx * 0.4)
        cam_pos = np.array([180.0 * np.cos(angle), -220.0 + 100.0 * np.sin(angle), 130.0])
        target = np.array([0.0, 0.0, 10.0])
        forward = target - cam_pos
        forward /= np.linalg.norm(forward)
        world_up = np.array([0.0, 0.0, 1.0])
        right = np.cross(forward, world_up)
        right /= np.linalg.norm(right)
        down = np.cross(forward, right)
        R_w2c = np.vstack([right, down, forward])
        t_w2c = -R_w2c @ cam_pos
        true_enu_frames.append(FrameExtrinsics(frame_index=fidx, R_w2c=R_w2c, t_w2c=t_w2c))

    # Create an arbitrary unknown SfM coordinate frame via inverse Sim(3)
    true_scale = 37.5
    true_R = Rotation.from_euler("xyz", [25.0, -40.0, 110.0], degrees=True).as_matrix()
    true_t = np.array([15.0, -28.0, 42.0])
    inv_sim3 = Sim3Transform(
        scale=1.0 / true_scale,
        R=true_R.T,
        t=-(1.0 / true_scale) * (true_R.T @ true_t),
    )
    sfm_frames = apply_sim3_to_extrinsics(true_enu_frames, inv_sim3)

    # Sloped mountain terrain landmarks (5 points with varying elevation)
    landmarks_enu = [
        np.array([-60.0, -40.0, -12.0]),
        np.array([70.0, -30.0, 8.0]),
        np.array([50.0, 65.0, 26.0]),
        np.array([-55.0, 55.0, 15.0]),
        np.array([5.0, 10.0, 4.0]),
    ]

    # Observe landmarks on frame 0 (4 clicks) and frame 80 (2 clicks) with 0.4px human click noise
    obs = []
    for fidx, pt_indices in [(0, [0, 1, 2, 3]), (80, [1, 4])]:
        true_f = next(f for f in true_enu_frames if f.frame_index == fidx)
        for pi in pt_indices:
            p_cam = true_f.R_w2c @ landmarks_enu[pi] + true_f.t_w2c
            u = intr.fx * (p_cam[0] / p_cam[2]) + intr.cx + rng.normal(0.0, 0.4)
            v = intr.fy * (p_cam[1] / p_cam[2]) + intr.cy + rng.normal(0.0, 0.4)
            obs.append(
                LandmarkObservation(
                    enu_xyz=landmarks_enu[pi],
                    frame_index=fidx,
                    pixel_xy=np.array([u, v]),
                )
            )

    solved = solve_geo_alignment_from_landmarks(sfm_frames, intr, obs)
    assert solved.reprojection_error_px < 1.5, f"High reprojection error: {solved.reprojection_error_px}"
    assert abs(solved.scale - true_scale) / true_scale < 0.02

    aligned = apply_sim3_to_extrinsics(sfm_frames, solved)
    pos, quat = opencv_pose_to_threejs_enu(aligned[0])
    assert len(pos) == 3 and len(quat) == 4
    assert np.linalg.norm(np.array(pos) - true_enu_frames[0].camera_center) < 3.0
