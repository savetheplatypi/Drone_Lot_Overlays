"""FFmpeg binary locator and video metadata probing (exact fractional FPS, timecode, djmd detection)."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Optional


@dataclass
class VideoMetadata:
    path: str
    width: int
    height: int
    fps_num: int
    fps_den: int
    fps: float
    frame_count: int
    duration_sec: float
    timecode_start: Optional[str] = None
    encoder: Optional[str] = None
    has_embedded_dji_telemetry: bool = False
    dji_stream_index: Optional[int] = None
    srt_telemetry_path: Optional[str] = None
    is_browser_playable: bool = False


def find_ffmpeg_binary() -> str:
    """Locate FFmpeg binary: env override -> bundled resources -> PATH -> common local dev installs."""
    env_path = os.environ.get("LOT_FFMPEG_PATH") or os.environ.get("FFMPEG_PATH")
    if env_path and os.path.isfile(env_path):
        return env_path

    # Bundled next to packaged app/engine (safe against shallow PyInstaller _internal paths)
    here = Path(__file__).resolve()
    ff_name = "ffmpeg.exe" if os.name == "nt" else "ffmpeg"
    candidates: list[Path] = []
    if len(here.parents) > 2:
        candidates.append(here.parents[2] / "ffmpeg" / ff_name)
    if len(here.parents) > 3:
        candidates.append(here.parents[3] / "bin" / ff_name)
        candidates.append(here.parents[3] / "ffmpeg" / ff_name)
    if len(here.parents) > 4:
        candidates.append(here.parents[4] / "resources" / "ffmpeg" / ff_name)
        candidates.append(here.parents[4] / "apps" / "desktop" / "resources" / "ffmpeg" / ff_name)
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)

    on_path = shutil.which("ffmpeg")
    if on_path:
        return on_path

    # Dev convenience fallback on Windows
    for fallback in [
        r"C:\Program Files\ShareX\ffmpeg.exe",
        r"C:\ffmpeg\bin\ffmpeg.exe",
    ]:
        if os.path.isfile(fallback):
            return fallback

    raise FileNotFoundError(
        "FFmpeg binary not found. Set LOT_FFMPEG_PATH or place ffmpeg.exe in PATH."
    )


def _fps_float_to_rational(fps_val: float) -> tuple[int, int]:
    """Snap common broadcast fractional frame rates (23.976, 29.97, 59.94) accurately."""
    known = [
        (24000, 1001),
        (24, 1),
        (25, 1),
        (30000, 1001),
        (30, 1),
        (50, 1),
        (60000, 1001),
        (60, 1),
        (120000, 1001),
        (120, 1),
    ]
    for num, den in known:
        if abs(fps_val - (num / den)) < 0.015:
            return num, den
    frac = Fraction(fps_val).limit_denominator(1001)
    return frac.numerator, frac.denominator


def probe_video(video_path: str) -> VideoMetadata:
    """Probe video resolution, exact fractional FPS, duration, timecode, and DJI telemetry tracks."""
    if not os.path.isfile(video_path):
        raise FileNotFoundError(f"Video file not found: {video_path}")

    ffmpeg = find_ffmpeg_binary()
    proc = subprocess.run(
        [ffmpeg, "-hide_banner", "-i", video_path],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    info = proc.stderr

    # Duration: HH:MM:SS.xx
    duration_sec = 0.0
    m_dur = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", info)
    if m_dur:
        h, m, s = int(m_dur.group(1)), int(m_dur.group(2)), float(m_dur.group(3))
        duration_sec = h * 3600.0 + m * 60.0 + s

    # Primary video stream (ignore attached pic mjpeg thumbnails)
    width, height = 1920, 1080
    fps = 29.97
    is_browser_playable = False
    for line in info.splitlines():
        if "Stream #" in line and "Video:" in line and "attached pic" not in line:
            lower_line = line.lower()
            # Chromium natively plays 8-bit H.264 (yuv420p/yuvj420p) with zero proxy needed
            if "h264" in lower_line and ("yuv420p(" in lower_line or "yuv420p," in lower_line or "yuvj420p" in lower_line):
                if "10le" not in lower_line and "10be" not in lower_line:
                    is_browser_playable = True
            m_res = re.search(r",\s*(\d{3,5})x(\d{3,5})(?:[\s,\[])", line)
            if m_res:
                width = int(m_res.group(1))
                height = int(m_res.group(2))
            m_fps = re.search(r"(\d+(?:\.\d+)?)\s*fps", line)
            if m_fps:
                fps = float(m_fps.group(1))
            break

    fps_num, fps_den = _fps_float_to_rational(fps)
    exact_fps = fps_num / fps_den
    frame_count = max(1, int(round(duration_sec * exact_fps)))

    m_enc = re.search(r"encoder\s*:\s*(.+)", info)
    encoder = m_enc.group(1).strip() if m_enc else None

    m_tc = re.search(r"timecode\s*:\s*([0-9:;]+)", info)
    timecode = m_tc.group(1).strip() if m_tc else None

    # Detect embedded DJI djmd telemetry stream
    dji_stream_idx: Optional[int] = None
    m_djmd = re.search(r"Stream #0:(\d+).*Data:.*djmd", info)
    if m_djmd:
        dji_stream_idx = int(m_djmd.group(1))

    # Check companion .SRT file next to video
    base, _ = os.path.splitext(video_path)
    srt_path: Optional[str] = None
    for ext in (".SRT", ".srt"):
        if os.path.isfile(base + ext):
            srt_path = base + ext
            break

    return VideoMetadata(
        path=video_path,
        width=width,
        height=height,
        fps_num=fps_num,
        fps_den=fps_den,
        fps=exact_fps,
        frame_count=frame_count,
        duration_sec=duration_sec,
        timecode_start=timecode,
        encoder=encoder,
        has_embedded_dji_telemetry=dji_stream_idx is not None,
        dji_stream_index=dji_stream_idx,
        srt_telemetry_path=srt_path,
        is_browser_playable=is_browser_playable,
    )
