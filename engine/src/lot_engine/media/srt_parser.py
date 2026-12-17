"""DJI Telemetry parser supporting BOTH:
1. Embedded MP4 `djmd` protobuf track (DJI Mavic 4 Pro, Mavic 3, Air 3, Mini 4 Pro — zero sidecar needed!)
2. Companion `.SRT` subtitle telemetry files (DJI classic & modern SRT formats).
"""

from __future__ import annotations

import math
import os
import re
import struct
import subprocess
import tempfile
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from .ffprobe import find_ffmpeg_binary, probe_video


@dataclass
class TelemetrySample:
    frame_index: int
    lat: float
    lon: float
    abs_alt_m: float
    rel_alt_m: Optional[float] = None
    focal_len_mm: Optional[float] = None
    quat_xyzw: Optional[Tuple[float, float, float, float]] = None


def _read_varint(buf: bytes, idx: int) -> Tuple[int, int]:
    shift = 0
    val = 0
    n = len(buf)
    while idx < n:
        b = buf[idx]
        idx += 1
        val |= (b & 0x7F) << shift
        if not (b & 0x80):
            return val, idx
        shift += 7
        if shift > 70:
            raise ValueError("Malformed varint")
    raise ValueError("Unexpected EOF in varint")


def _extract_proto_leaves(
    buf: bytes, prefix: str = "", depth: int = 0
) -> Dict[str, float]:
    """Lightweight generic protobuf wire decoder for DJI DVTM frame packets."""
    out: Dict[str, float] = {}
    i = 0
    n = len(buf)
    while i < n:
        try:
            tag, i = _read_varint(buf, i)
        except ValueError:
            break
        fnum = tag >> 3
        wire = tag & 7
        if fnum == 0 or fnum > 1000:
            break
        key = f"{prefix}.{fnum}" if prefix else str(fnum)
        if wire == 0:
            try:
                val, i = _read_varint(buf, i)
            except ValueError:
                break
            out[key] = float(val)
        elif wire == 1:
            if i + 8 > n:
                break
            out[key] = struct.unpack("<d", buf[i : i + 8])[0]
            i += 8
        elif wire == 5:
            if i + 4 > n:
                break
            out[key] = float(struct.unpack("<f", buf[i : i + 4])[0])
            i += 4
        elif wire == 2:
            try:
                ln, i = _read_varint(buf, i)
            except ValueError:
                break
            if ln > n - i:
                break
            sub = buf[i : i + ln]
            i += ln
            if depth < 4 and ln >= 4:
                # Skip plain ASCII strings
                if not all(32 <= b < 127 for b in sub):
                    out.update(_extract_proto_leaves(sub, key, depth + 1))
        else:
            break
    return out


def parse_embedded_djmd(video_path: str, stream_index: int = 1) -> List[TelemetrySample]:
    """Extract per-frame GPS & gimbal telemetry from an MP4's embedded DJI `djmd` stream."""
    ffmpeg = find_ffmpeg_binary()
    with tempfile.NamedTemporaryFile(suffix=".bin", delete=False) as tf:
        tmp_path = tf.name
    try:
        subprocess.run(
            [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                video_path,
                "-map",
                f"0:{stream_index}",
                "-c",
                "copy",
                "-f",
                "data",
                tmp_path,
            ],
            check=True,
            capture_output=True,
        )
        raw = open(tmp_path, "rb").read()
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)

    # Top-level DVTM protobuf stream contains repeated field 3 (frame packets)
    samples: List[TelemetrySample] = []
    i = 0
    n = len(raw)
    fallback_idx = 0
    while i < n:
        try:
            tag, next_i = _read_varint(raw, i)
        except ValueError:
            break
        fnum = tag >> 3
        wire = tag & 7
        if wire == 2:
            try:
                ln, data_i = _read_varint(raw, next_i)
            except ValueError:
                break
            if data_i + ln > n:
                break
            payload = raw[data_i : data_i + ln]
            i = data_i + ln
            if fnum == 3:
                leaves = _extract_proto_leaves(payload, "3", depth=1)
                lat = leaves.get("3.3.4.1.2")
                lon = leaves.get("3.3.4.1.3")
                if lat is not None and lon is not None:
                    # Some older DJI proto versions store radians; Mavic 4 stores degrees
                    if abs(lat) <= math.pi / 2.0 + 0.01 and abs(lon) <= math.pi + 0.01 and abs(lat) < 3.2 and abs(lon) < 3.2:
                        # Heuristic: valid degrees rarely have both |lat|<3.2 & |lon|<3.2 unless near Gulf of Guinea
                        if abs(lat) > 0.001 or abs(lon) > 0.001:
                            pass
                    if -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0 and (abs(lat) > 1e-4 or abs(lon) > 1e-4):
                        fidx = int(leaves.get("3.1.1", fallback_idx))
                        alt_mm = leaves.get("3.3.4.2", 0.0)
                        alt_m = alt_mm / 1000.0 if alt_mm > 20000.0 else alt_mm
                        q1 = leaves.get("3.4.4.1")
                        q2 = leaves.get("3.4.4.2")
                        q3 = leaves.get("3.4.4.3")
                        q4 = leaves.get("3.4.4.4")
                        quat = (
                            (q1, q2, q3, q4)
                            if None not in (q1, q2, q3, q4)
                            else None
                        )
                        samples.append(
                            TelemetrySample(
                                frame_index=fidx,
                                lat=float(lat),
                                lon=float(lon),
                                abs_alt_m=float(alt_m),
                                quat_xyzw=quat,
                            )
                        )
                        fallback_idx += 1
        elif wire == 0:
            _, i = _read_varint(raw, next_i)
        elif wire == 1:
            i = next_i + 8
        elif wire == 5:
            i = next_i + 4
        else:
            break
    return samples


def parse_dji_srt(srt_path: str) -> List[TelemetrySample]:
    """Parse standard DJI companion .SRT telemetry captions."""
    if not os.path.isfile(srt_path):
        return []
    text = open(srt_path, "r", encoding="utf-8", errors="replace").read()
    blocks = re.split(r"\r?\n\r?\n+", text.strip())
    samples: List[TelemetrySample] = []

    lat_re = re.compile(r"\[latitude\s*:\s*([+-]?\d+(?:\.\d+)?)\]", re.I)
    lon_re = re.compile(r"\[longitude\s*:\s*([+-]?\d+(?:\.\d+)?)\]", re.I)
    alt_re = re.compile(r"abs_alt\s*:\s*([+-]?\d+(?:\.\d+)?)", re.I)
    rel_re = re.compile(r"rel_alt\s*:\s*([+-]?\d+(?:\.\d+)?)", re.I)
    f_re = re.compile(r"focal_len\s*:\s*([+-]?\d+(?:\.\d+)?)", re.I)
    frame_re = re.compile(r"FrameCnt\s*:\s*(\d+)", re.I)

    for idx, blk in enumerate(blocks):
        m_lat = lat_re.search(blk)
        m_lon = lon_re.search(blk)
        if not (m_lat and m_lon):
            continue
        m_fc = frame_re.search(blk)
        fidx = int(m_fc.group(1)) - 1 if m_fc else idx
        m_alt = alt_re.search(blk)
        m_rel = rel_re.search(blk)
        m_foc = f_re.search(blk)
        samples.append(
            TelemetrySample(
                frame_index=max(0, fidx),
                lat=float(m_lat.group(1)),
                lon=float(m_lon.group(1)),
                abs_alt_m=float(m_alt.group(1)) if m_alt else 0.0,
                rel_alt_m=float(m_rel.group(1)) if m_rel else None,
                focal_len_mm=float(m_foc.group(1)) if m_foc else None,
            )
        )
    return samples


def load_video_telemetry(video_path: str) -> List[TelemetrySample]:
    """Auto-load DJI telemetry from companion .SRT or embedded MP4 `djmd` track."""
    meta = probe_video(video_path)
    if meta.srt_telemetry_path:
        samples = parse_dji_srt(meta.srt_telemetry_path)
        if samples:
            return samples
    if meta.has_embedded_dji_telemetry and meta.dji_stream_index is not None:
        try:
            return parse_embedded_djmd(video_path, meta.dji_stream_index)
        except Exception:
            return []
    return []
