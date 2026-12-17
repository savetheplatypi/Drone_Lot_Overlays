"""Frame-accurate straight-alpha FFmpeg export pipe.

Supports commercial-safe LGPL FFmpeg codecs:
- prores_4444: Apple ProRes 4444 (.mov, yuva444p10le, straight alpha — DaVinci Resolve default)
- qtrle_animation: QuickTime Animation (.mov, argb, straight alpha)
- preview_mp4: Baked composite over source drone clip (h264_nvenc / libopenh264)
- png_sequence: Lossless RGBA PNG image sequence
"""

from __future__ import annotations

import os
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional

from .ffprobe import find_ffmpeg_binary


def compute_offset_timecode(
    timecode_start: Optional[str], start_frame: int, fps_num: int, fps_den: int
) -> str:
    """Advance a SMPTE timecode string (or 00:00:00:00 if absent) by `start_frame` frames.

    Ensures trimmed Work Range exports carry the EXACT source frame timecode so DaVinci
    Resolve's 'Auto Align Clips -> Based on Timecode' locks shorter overlays frame-accurately!
    """
    fps_int = max(1, int(round(fps_num / max(1, fps_den))))
    sep = ":"
    base_frames = 0
    if timecode_start:
        if ";" in timecode_start:
            sep = ";"
        parts = timecode_start.replace(";", ":").strip().split(":")
        if len(parts) == 4 and all(p.isdigit() for p in parts):
            hh, mm, ss, ff = [int(p) for p in parts]
            base_frames = ((hh * 3600 + mm * 60 + ss) * fps_int) + ff

    total = max(0, base_frames + max(0, int(start_frame)))
    ff = total % fps_int
    total_sec = total // fps_int
    ss = total_sec % 60
    total_min = total_sec // 60
    mm = total_min % 60
    hh = (total_min // 60) % 24
    return f"{hh:02d}:{mm:02d}:{ss:02d}{sep}{ff:02d}"


@dataclass
class ExportConfig:
    codec: str  # 'prores_4444' | 'qtrle_animation' | 'preview_mp4' | 'png_sequence'
    output_path: str
    width: int
    height: int
    fps_num: int
    fps_den: int
    source_video_path: Optional[str] = None
    start_frame: int = 0
    timecode_start: Optional[str] = None


class AlphaVideoPipeExporter:
    """Streams raw straight-alpha RGBA8 frames over stdin into FFmpeg (zero temp disk bloat)."""

    def __init__(self, config: ExportConfig) -> None:
        self.config = config
        self._proc: Optional[subprocess.Popen] = None
        self.frames_written = 0

    def _build_ffmpeg_command(self) -> list[str]:
        ff = find_ffmpeg_binary()
        cfg = self.config
        fps_str = f"{cfg.fps_num}/{cfg.fps_den}"
        out_path = Path(cfg.output_path)
        out_path.parent.mkdir(parents=True, exist_ok=True)

        base_in = [
            ff,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "rawvideo",
            "-vcodec",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s",
            f"{cfg.width}x{cfg.height}",
            "-r",
            fps_str,
            "-i",
            "pipe:0",
        ]

        # Always embed frame-accurate SMPTE timecode offset by start_frame for DaVinci Resolve auto-sync
        offset_tc = compute_offset_timecode(
            cfg.timecode_start, cfg.start_frame, cfg.fps_num, cfg.fps_den
        )
        tc_args = ["-timecode", offset_tc]

        if cfg.codec == "prores_4444":
            return (
                base_in
                + [
                    "-c:v",
                    "prores_ks",
                    "-profile:v",
                    "4444",
                    "-vendor",
                    "apl0",
                    "-bits_per_mb",
                    "8000",
                    "-pix_fmt",
                    "yuva444p10le",
                    "-alpha_bits",
                    "16",
                    "-movflags",
                    "+faststart",
                ]
                + tc_args
                + [str(out_path)]
            )

        if cfg.codec == "qtrle_animation":
            return (
                base_in
                + [
                    "-c:v",
                    "qtrle",
                    "-pix_fmt",
                    "argb",
                ]
                + tc_args
                + [str(out_path)]
            )

        if cfg.codec == "png_sequence":
            # Ensure output_path is a directory or printf pattern
            if "%" not in str(out_path):
                seq_dir = out_path if out_path.suffix == "" else out_path.with_suffix("")
                seq_dir.mkdir(parents=True, exist_ok=True)
                pattern = str(seq_dir / "overlay_%05d.png")
            else:
                pattern = str(out_path)
            return base_in + ["-c:v", "png", "-pix_fmt", "rgba", pattern]

        if cfg.codec == "preview_mp4":
            if not cfg.source_video_path or not os.path.isfile(cfg.source_video_path):
                raise ValueError("preview_mp4 requires a valid source_video_path.")
            start_sec = cfg.start_frame * (cfg.fps_den / cfg.fps_num)
            # Composite straight-alpha overlay on top of source video using NVENC (fallback libopenh264)
            return [
                ff,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-ss",
                f"{start_sec:.6f}",
                "-i",
                cfg.source_video_path,
                "-f",
                "rawvideo",
                "-vcodec",
                "rawvideo",
                "-pix_fmt",
                "rgba",
                "-s",
                f"{cfg.width}x{cfg.height}",
                "-r",
                fps_str,
                "-i",
                "pipe:0",
                "-filter_complex",
                "[0:v]format=rgba[bg];[bg][1:v]overlay=shortest=1:format=auto,format=yuv420p[out]",
                "-map",
                "[out]",
                "-c:v",
                "h264_nvenc",
                "-preset",
                "p4",
                "-cq",
                "20",
                "-r",
                fps_str,
                "-movflags",
                "+faststart",
                str(out_path),
            ]

        raise ValueError(f"Unsupported export codec preset: {cfg.codec}")

    def start(self) -> None:
        cmd = self._build_ffmpeg_command()
        self._proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        self.frames_written = 0

    def write_frame(self, rgba_bytes: bytes) -> None:
        if self._proc is None or self._proc.stdin is None:
            raise RuntimeError("Exporter not started.")
        expected = self.config.width * self.config.height * 4
        if len(rgba_bytes) != expected:
            raise ValueError(
                f"Frame byte size mismatch: expected {expected}, got {len(rgba_bytes)}"
            )
        self._proc.stdin.write(rgba_bytes)
        self.frames_written += 1

    def finish(self) -> str:
        if self._proc is None:
            raise RuntimeError("Exporter not started.")
        assert self._proc.stdin is not None
        self._proc.stdin.close()
        stderr = self._proc.stderr.read().decode("utf-8", errors="replace") if self._proc.stderr else ""
        ret = self._proc.wait()
        self._proc = None
        if ret != 0:
            raise RuntimeError(f"FFmpeg export failed (exit {ret}): {stderr}")
        return self.config.output_path

    def abort(self) -> None:
        if self._proc is not None:
            try:
                if self._proc.stdin:
                    self._proc.stdin.close()
                self._proc.terminate()
                self._proc.wait(timeout=3)
            except Exception:
                self._proc.kill()
            self._proc = None
