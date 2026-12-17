"""Integration tests for the FastAPI local sidecar server endpoints."""

import os
import pytest
from fastapi.testclient import TestClient

from lot_engine.server import app

client = TestClient(app)

LOT901_CLIP = r"C:\Dave\2026\YC - Pioneer Landing\Footy\LOT 901\DJI_20261003083906_0197_D.MP4"
YC_KMZ = r"C:\Users\ryan\Insync\ryan@robcob.com\Google Drive\RobCob Industries\Clients\Dave Pecunies\2026\YC - Pioneer Landing\Google Earth\YC - Pioneer Landing.kmz"


def test_health_endpoint():
    r = client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True
    assert body["ffmpeg"] is not None


@pytest.mark.skipif(not os.path.exists(LOT901_CLIP), reason="Real Lot 901 clip not present")
def test_probe_endpoint_on_real_dji_clip():
    r = client.post("/probe", json={"videoPath": LOT901_CLIP})
    assert r.status_code == 200
    data = r.json()
    assert data["width"] == 3840
    assert data["height"] == 2160
    assert data["fpsNum"] == 60000
    assert data["fpsDen"] == 1001
    assert data["hasEmbeddedDjiTelemetry"] is True


@pytest.mark.skipif(not os.path.exists(YC_KMZ), reason="Reference YC KMZ not present")
def test_kml_parse_endpoint_on_real_kmz():
    r = client.post("/kml/parse", json={"kmlPath": YC_KMZ})
    assert r.status_code == 200
    data = r.json()
    assert "originWgs84" in data
    assert len(data["lots"]) >= 3
    assert len(data["lots"][0]["drapedVerticesEnu"]) >= 20


@pytest.mark.skipif(
    not (os.path.exists(LOT901_CLIP) and os.path.exists(YC_KMZ)),
    reason="Real Lot 901 clip or KMZ not present",
)
def test_instant_telemetry_preview_and_auto_match_on_lot901():
    kml = client.post("/kml/parse", json={"kmlPath": YC_KMZ}).json()
    origin = kml["originWgs84"]
    lot = kml["lots"][0]

    # 1. Instant (<1s) zero-click telemetry preview track
    tp = client.post(
        "/track/telemetry-preview",
        json={"videoPath": LOT901_CLIP, "originWgs84": origin},
    )
    assert tp.status_code == 200
    tdata = tp.json()
    assert tdata["available"] is True
    assert len(tdata["frames"]) > 2000

    # 2. Verify HTTP 206 byte-range streaming endpoint works cleanly
    st = client.get(
        "/media/stream",
        params={"path": LOT901_CLIP},
        headers={"Range": "bytes=0-1023"},
    )
    assert st.status_code == 206
    assert st.headers.get("accept-ranges") == "bytes"
    assert len(st.content) == 1024

    # 3. Auto-Match 3D Satellite <-> Video on Frame 134
    f134 = tdata["frames"][134]
    am = client.post(
        "/align/auto-match",
        json={
            "videoPath": LOT901_CLIP,
            "frameIndex": 134,
            "originWgs84": origin,
            "intrinsics": tdata["intrinsics"],
            "framePose": f134,
            "lotVerticesWgs84": lot["verticesWgs84"],
        },
    )
    assert am.status_code == 200
    lms = am.json()["landmarks"]
    assert len(lms) >= 4
    print("Auto-matched landmarks on F134:", [(l["name"], l["source"], round(l["pixelX"]), round(l["pixelY"])) for l in lms])

    # 4. Generate 3D DEM topographic elevation contours around Lot 901
    tc = client.post(
        "/topo/contours",
        json={"originWgs84": origin, "radiusMeters": 420.0, "intervalMeters": 10.0},
    )
    assert tc.status_code == 200
    tc_body = tc.json()
    contours = tc_body["contours"]
    tgrid = tc_body["terrainGrid"]
    assert len(contours) >= 15
    assert tgrid["rows"] == 96 and tgrid["cols"] == 96 and len(tgrid["zValues"]) == 9216
    print(f"Generated {len(contours)} 3D DEM topo contour polylines + 64x64 terrain depth grid")

    # 5. Multi-frame 3-frame DJI + Satellite auto-calibration across F0..F1400
    cal = client.post(
        "/align/auto-calibrate",
        json={
            "videoPath": LOT901_CLIP,
            "originWgs84": origin,
            "lotVerticesWgs84": lot["verticesWgs84"],
            "startFrame": 0,
            "endFrame": 1400,
            "numSampleFrames": 3,
        },
    )
    assert cal.status_code == 200
    cdata = cal.json()
    assert cdata["available"] is True
    assert len(cdata["frames"]) > 2000
    print(
        f"3-Frame Auto-Calibrate: frames={cdata['sampledFrames']} | "
        f"visualMatches={cdata['visualMatchCount']} | "
        f"posOffset={cdata['posOffsetEnu']}m | yprOffset={cdata['yprOffsetDeg']}deg | "
        f"rmse={cdata['reprojectionErrorPx']}px"
    )
