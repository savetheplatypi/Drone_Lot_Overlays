"""End-to-end Phase 1 smoke test on real Mavic 4 Pro Lot 901 footage & KMZ."""

import os
import pytest

from lot_engine.geo.dem_provider import DemProvider
from lot_engine.geo.enu_projection import EnuOrigin, subdivide_polygon_wgs84, wgs84_batch_to_enu
from lot_engine.geo.kml_parser import parse_kml_or_kmz
from lot_engine.media.ffprobe import probe_video
from lot_engine.media.srt_parser import load_video_telemetry
from lot_engine.tracking.sfm_tracker import TrackOptions, track_drone_video

LOT901_CLIP = r"C:\Dave\2026\YC - Pioneer Landing\Footy\LOT 901\DJI_20261003083906_0197_D.MP4"
YC_KMZ = r"C:\Users\ryan\Insync\ryan@robcob.com\Google Drive\RobCob Industries\Clients\Dave Pecunies\2026\YC - Pioneer Landing\Google Earth\YC - Pioneer Landing.kmz"


@pytest.mark.skipif(
    not (os.path.exists(LOT901_CLIP) and os.path.exists(YC_KMZ)),
    reason="Real Lot 901 footage or KMZ not present",
)
def test_lot901_dji_telemetry_and_3d_track():
    meta = probe_video(LOT901_CLIP)
    assert meta.width == 3840 and meta.height == 2160
    assert meta.fps_num == 60000 and meta.fps_den == 1001
    assert meta.has_embedded_dji_telemetry is True

    telem = load_video_telemetry(LOT901_CLIP)
    assert len(telem) > 500
    print(f"\nLoaded {len(telem)} embedded DJI telemetry frames. Frame 0: {telem[0]}")

    # Parse Lot 901 KML origin
    doc = parse_kml_or_kmz(YC_KMZ)
    lot = doc.lots[0]
    sub = subdivide_polygon_wgs84(lot.vertices_lon_lat, max_segment_meters=8.0)
    dem = DemProvider()
    elevs = dem.sample_elevations([(lat, lon) for lon, lat in sub], refine_us_anchor=True)
    origin = EnuOrigin(lat_deg=sub[0][1], lon_deg=sub[0][0], alt_m=elevs[0])

    # Track a 12-second segment (frames 0..720 at 59.94 fps)
    opts = TrackOptions(
        start_frame=0,
        end_frame=720,
        analysis_width=960,
        target_keyframe_fps=2.0,
        max_keyframes=30,
        max_num_features=1600,
    )
    res = track_drone_video(LOT901_CLIP, options=opts, origin_hint=origin)
    print(
        f"Tracked 721 frames in {res.elapsed_sec:.1f}s | "
        f"KF {res.num_keyframes_registered}/{res.num_keyframes_extracted} | "
        f"3D pts: {res.num_points3d} | reproj: {res.mean_reprojection_error_px:.2f}px | "
        f"auto-aligned: {res.aligned_frames is not None} | path: {res.telemetry_scale_meters}"
    )

    assert res.num_keyframes_registered >= 20
    assert res.mean_reprojection_error_px < 1.5
    assert len(res.sfm_frames) == 721
    assert res.aligned_frames is not None, "Expected automatic DJI djmd telemetry Sim(3) alignment!"
    assert res.telemetry_scale_meters is not None and res.telemetry_scale_meters > 10.0
