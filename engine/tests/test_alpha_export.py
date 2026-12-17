"""Tests verifying straight-alpha ProRes 4444 and QuickTime Animation (.mov) export."""

import subprocess
from pathlib import Path

import numpy as np
from PIL import Image

from lot_engine.media.exporter import AlphaVideoPipeExporter, ExportConfig
from lot_engine.media.ffprobe import find_ffmpeg_binary, probe_video


def _make_test_rgba_frame(w: int, h: int, shift: int) -> bytes:
    arr = np.zeros((h, w, 4), dtype=np.uint8)
    # Semi-transparent red lot polygon rectangle with crisp opaque white border
    x0, y0, x1, y1 = 200 + shift * 4, 200, 600 + shift * 4, 500
    arr[y0:y1, x0:x1] = [224, 27, 27, 140]  # straight RGBA semi-transparent red
    # Crisp white 4px border (alpha = 255)
    arr[y0 : y0 + 4, x0:x1] = [255, 255, 255, 255]
    arr[y1 - 4 : y1, x0:x1] = [255, 255, 255, 255]
    arr[y0:y1, x0 : x0 + 4] = [255, 255, 255, 255]
    arr[y0:y1, x1 - 4 : x1] = [255, 255, 255, 255]
    return arr.tobytes()


def test_prores_4444_and_qtrle_straight_alpha_export(tmp_path: Path):
    w, h = 1280, 720
    num_frames = 24

    for codec, fname in [
        ("prores_4444", "test_prores4444.mov"),
        ("qtrle_animation", "test_qtrle.mov"),
    ]:
        out_file = tmp_path / fname
        cfg = ExportConfig(
            codec=codec,
            output_path=str(out_file),
            width=w,
            height=h,
            fps_num=60000,
            fps_den=1001,
            timecode_start="00:00:00:00",
        )
        exp = AlphaVideoPipeExporter(cfg)
        exp.start()
        for i in range(num_frames):
            exp.write_frame(_make_test_rgba_frame(w, h, i))
        result_path = exp.finish()
        assert Path(result_path).exists()
        assert Path(result_path).stat().st_size > 10_000

        meta = probe_video(result_path)
        assert meta.width == w and meta.height == h
        assert meta.fps_num == 60000 and meta.fps_den == 1001

        # Decode frame 5 back to RGBA PNG to verify true alpha transparency & color
        ff = find_ffmpeg_binary()
        check_png = tmp_path / f"{codec}_check.png"
        subprocess.run(
            [
                ff,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                result_path,
                "-vf",
                "select=eq(n\\,5)",
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgba",
                str(check_png),
            ],
            check=True,
        )
        img = np.asarray(Image.open(check_png).convert("RGBA"))
        # Outside polygon must be completely transparent (alpha == 0)
        assert int(img[20, 20, 3]) == 0, f"{codec}: background alpha should be 0, got {img[20,20]}"
        # Inside polygon must be semi-transparent red (alpha ~140)
        inside = img[350, 350]
        assert 115 <= int(inside[3]) <= 165, f"{codec}: unexpected interior alpha {inside}"
        assert int(inside[0]) > 180 and int(inside[1]) < 60, f"{codec}: unexpected interior RGB {inside}"
