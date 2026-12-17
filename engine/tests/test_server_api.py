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
