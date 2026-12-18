"""KML and KMZ parser for lot polygons, placemarks, and automatic geodesic acreage."""

from __future__ import annotations

import os
import uuid
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

from .enu_projection import compute_geodesic_area_acres


@dataclass
class ParsedLotPolygon:
    id: str
    name: str
    folder: str
    vertices_lon_lat: List[Tuple[float, float]]
    acreage: float
    fill_color_hex: str = "#E01B1B"
    fill_opacity: float = 0.55
    visible: bool = True


@dataclass
class ParsedPlacemarkPoint:
    id: str
    name: str
    folder: str
    lon: float
    lat: float
    alt_m: float = 0.0
    visible: bool = True


@dataclass
class ParsedKmlDocument:
    source_path: str
    lots: List[ParsedLotPolygon] = field(default_factory=list)
    points: List[ParsedPlacemarkPoint] = field(default_factory=list)


def _strip_ns(tag: str) -> str:
    if "}" in tag:
        return tag.split("}", 1)[1]
    return tag


def _parse_kml_color_aabbggrr(kml_color: Optional[str]) -> Tuple[str, float]:
    """Convert KML aabbggrr hex string to (#RRGGBB, opacity)."""
    if not kml_color:
        return "#E01B1B", 0.55
    s = kml_color.strip().lstrip("#")
    if len(s) != 8:
        return "#E01B1B", 0.55
    try:
        aa = int(s[0:2], 16)
        bb = int(s[2:4], 16)
        gg = int(s[4:6], 16)
        rr = int(s[6:8], 16)
        opacity = round(max(0.15, min(0.95, aa / 255.0)), 2)
        return f"#{rr:02X}{gg:02X}{bb:02X}", opacity
    except ValueError:
        return "#E01B1B", 0.55


def _parse_coordinates(text: str) -> List[Tuple[float, float, float]]:
    coords: List[Tuple[float, float, float]] = []
    for token in text.strip().split():
        parts = token.split(",")
        if len(parts) >= 2:
            try:
                lon = float(parts[0])
                lat = float(parts[1])
                alt = float(parts[2]) if len(parts) >= 3 else 0.0
                coords.append((lon, lat, alt))
            except ValueError:
                continue
    return coords


def _extract_kml_bytes(path: str) -> bytes:
    ext = os.path.splitext(path)[1].lower()
    if ext == ".kmz":
        with zipfile.ZipFile(path, "r") as zf:
            kml_names = [n for n in zf.namelist() if n.lower().endswith(".kml")]
            if not kml_names:
                raise ValueError(f"No .kml entry found inside KMZ archive: {path}")
            # Prefer doc.kml if present
            chosen = "doc.kml" if "doc.kml" in kml_names else kml_names[0]
            return zf.read(chosen)
    with open(path, "rb") as f:
        return f.read()


def parse_kml_or_kmz(path: str) -> ParsedKmlDocument:
    """Parse a .kml or .kmz file into lot polygons (with acreage) and point placemarks."""
    raw = _extract_kml_bytes(path)
    root = ET.fromstring(raw)

    # Index Style -> (color, opacity) and StyleMap -> normal styleUrl
    styles: dict[str, Tuple[str, float]] = {}
    style_maps: dict[str, str] = {}

    for elem in root.iter():
        tag = _strip_ns(elem.tag)
        if tag == "Style":
            sid = elem.attrib.get("id")
            if sid:
                for child in elem.iter():
                    if _strip_ns(child.tag) == "PolyStyle":
                        for pchild in child:
                            if _strip_ns(pchild.tag) == "color" and pchild.text:
                                styles[f"#{sid}"] = _parse_kml_color_aabbggrr(pchild.text)
        elif tag == "StyleMap":
            smid = elem.attrib.get("id")
            if smid:
                for pair in elem:
                    if _strip_ns(pair.tag) == "Pair":
                        key = None
                        surl = None
                        for pc in pair:
                            t = _strip_ns(pc.tag)
                            if t == "key" and pc.text:
                                key = pc.text.strip()
                            elif t == "styleUrl" and pc.text:
                                surl = pc.text.strip()
                        if key == "normal" and surl:
                            style_maps[f"#{smid}"] = surl

    doc = ParsedKmlDocument(source_path=path)

    def resolve_style(style_url: Optional[str]) -> Tuple[str, float]:
        if not style_url:
            return "#E01B1B", 0.55
        target = style_maps.get(style_url, style_url)
        return styles.get(target, ("#E01B1B", 0.55))

    def _node_visible(node: ET.Element) -> bool:
        vis_el = next((c for c in node if _strip_ns(c.tag) == "visibility"), None)
        if vis_el is None or vis_el.text is None:
            return True
        val = vis_el.text.strip().lower()
        return val not in ("0", "false", "no")

    def walk(node: ET.Element, folder_stack: List[str], parent_visible: bool = True) -> None:
        tag = _strip_ns(node.tag)
        if tag in ("Folder", "Document"):
            name_el = next((c for c in node if _strip_ns(c.tag) == "name"), None)
            fname = name_el.text.strip() if (name_el is not None and name_el.text) else ""
            next_stack = folder_stack + ([fname] if fname else [])
            next_visible = parent_visible and _node_visible(node)
            for child in node:
                walk(child, next_stack, next_visible)
            return

        if tag == "Placemark":
            name_el = next((c for c in node if _strip_ns(c.tag) == "name"), None)
            pname = name_el.text.strip() if (name_el is not None and name_el.text) else "Lot"
            surl_el = next((c for c in node if _strip_ns(c.tag) == "styleUrl"), None)
            surl = surl_el.text.strip() if (surl_el is not None and surl_el.text) else None
            fill_hex, fill_op = resolve_style(surl)
            folder_name = " / ".join(folder_stack[-2:]) if folder_stack else ""
            pm_visible = parent_visible and _node_visible(node)

            # Check for Polygon(s) inside Placemark (including MultiGeometry)
            polygons = [el for el in node.iter() if _strip_ns(el.tag) == "Polygon"]
            if polygons:
                for idx, poly in enumerate(polygons):
                    outer = next(
                        (el for el in poly.iter() if _strip_ns(el.tag) == "outerBoundaryIs"),
                        None,
                    )
                    if outer is None:
                        continue
                    coords_el = next(
                        (el for el in outer.iter() if _strip_ns(el.tag) == "coordinates"),
                        None,
                    )
                    if coords_el is None or not coords_el.text:
                        continue
                    pts3 = _parse_coordinates(coords_el.text)
                    if len(pts3) < 3:
                        continue
                    ring = [(lon, lat) for lon, lat, _ in pts3]
                    # Strip duplicate closing point for clean vertex list
                    if (
                        len(ring) > 1
                        and abs(ring[0][0] - ring[-1][0]) < 1e-10
                        and abs(ring[0][1] - ring[-1][1]) < 1e-10
                    ):
                        ring = ring[:-1]
                    if len(ring) < 3:
                        continue
                    acreage = compute_geodesic_area_acres(ring)
                    # Use clean friendly lot name (prefer folder name if placemark is generic "Boundary")
                    display_name = pname
                    if pname.lower() in ("boundary", "polygon", "lot") and folder_stack:
                        display_name = folder_stack[-1].replace("_", " ").strip()
                    if len(polygons) > 1:
                        display_name = f"{display_name} ({idx + 1})"
                    doc.lots.append(
                        ParsedLotPolygon(
                            id=f"lot_{uuid.uuid4().hex[:8]}",
                            name=display_name,
                            folder=folder_name,
                            vertices_lon_lat=ring,
                            acreage=round(acreage, 2),
                            fill_color_hex=fill_hex,
                            fill_opacity=fill_op,
                            visible=pm_visible,
                        )
                    )

            # Check for Point placemark(s)
            for pt in (el for el in node.iter() if _strip_ns(el.tag) == "Point"):
                coords_el = next(
                    (el for el in pt.iter() if _strip_ns(el.tag) == "coordinates"),
                    None,
                )
                if coords_el is not None and coords_el.text:
                    pts3 = _parse_coordinates(coords_el.text)
                    if pts3:
                        lon, lat, alt = pts3[0]
                        doc.points.append(
                            ParsedPlacemarkPoint(
                                id=f"pt_{uuid.uuid4().hex[:8]}",
                                name=pname,
                                folder=folder_name,
                                lon=lon,
                                lat=lat,
                                alt_m=alt,
                                visible=pm_visible,
                            )
                        )
            return

        for child in node:
            walk(child, folder_stack, parent_visible)

    walk(root, [], True)
    return doc
