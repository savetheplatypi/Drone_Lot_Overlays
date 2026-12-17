"""Tests for KML/KMZ parsing, geodesic acreage, ENU projection, and 3D DEM draping."""

import os
import pytest

from lot_engine.geo.dem_provider import DemProvider
from lot_engine.geo.enu_projection import (
    EnuOrigin,
    subdivide_polygon_wgs84,
    wgs84_batch_to_enu,
)
from lot_engine.geo.kml_parser import parse_kml_or_kmz

YC_KMZ = r"C:\Users\ryan\Insync\ryan@robcob.com\Google Drive\RobCob Industries\Clients\Dave Pecunies\2026\YC - Pioneer Landing\Google Earth\YC - Pioneer Landing.kmz"
AP_KMZ = r"C:\Users\ryan\Insync\ryan@robcob.com\Google Drive\RobCob Industries\Clients\Dave Pecunies\2026\Andesite Pointe Homesite 8\GOOGLE EARTH\Andesite Pointe Lot 8.kmz"


@pytest.mark.skipif(not os.path.exists(YC_KMZ), reason="Reference YC KMZ not present")
def test_parse_yc_pioneer_landing_kmz():
    doc = parse_kml_or_kmz(YC_KMZ)
    assert len(doc.lots) >= 1
    lot = doc.lots[0]
    assert len(lot.vertices_lon_lat) >= 4
    # Homesite 901 is ~7.16 acres in the reference video!
    assert 4.0 < lot.acreage < 12.0, f"Unexpected acreage: {lot.acreage}"
    print(f"Parsed YC KMZ lots: {[(l.name, l.acreage, len(l.vertices_lon_lat)) for l in doc.lots]}")


@pytest.mark.skipif(not os.path.exists(AP_KMZ), reason="Reference Andesite Pointe KMZ not present")
def test_parse_andesite_pointe_kmz_and_dem_drape():
    doc = parse_kml_or_kmz(AP_KMZ)
    assert len(doc.lots) >= 1
    lot = doc.lots[0]
    assert len(lot.vertices_lon_lat) >= 10  # Curved multi-vertex boundary

    subdivided = subdivide_polygon_wgs84(lot.vertices_lon_lat, max_segment_meters=8.0)
    assert len(subdivided) >= len(lot.vertices_lon_lat)

    dem = DemProvider(provider="usgs_3dep_and_terrarium")
    elevs = dem.sample_elevations([(lat, lon) for lon, lat in subdivided], refine_us_anchor=True)
    assert len(elevs) == len(subdivided)
    # Big Sky / Yellowstone Club is high mountain terrain (~2000-3000m elevation)
    assert all(1800.0 < e < 3400.0 for e in elevs), f"Unexpected Montana elevations: min={min(elevs)}, max={max(elevs)}"

    origin = EnuOrigin(lat_deg=subdivided[0][1], lon_deg=subdivided[0][0], alt_m=elevs[0])
    enu = wgs84_batch_to_enu(
        [(lat, lon, alt) for (lon, lat), alt in zip(subdivided, elevs)],
        origin,
    )
    z_span = float(enu[:, 2].max() - enu[:, 2].min())
    assert z_span > 1.0, "Expected non-flat mountain terrain elevation change across lot"
    print(f"Andesite Pointe draped: {len(subdivided)} verts, elev {min(elevs):.1f}m..{max(elevs):.1f}m (span {z_span:.1f}m)")
