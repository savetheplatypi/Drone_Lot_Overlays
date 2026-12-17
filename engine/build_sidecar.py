"""Builds the standalone sidecar executable (lot-engine.exe on Windows, lot-engine on macOS) using PyInstaller."""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path


def main() -> None:
    engine_dir = Path(__file__).resolve().parent
    repo_root = engine_dir.parent
    out_dir = repo_root / "apps" / "desktop" / "resources" / "engine"
    out_dir.mkdir(parents=True, exist_ok=True)

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--name",
        "lot-engine",
        "--distpath",
        str(engine_dir / "dist"),
        "--workpath",
        str(engine_dir / "build"),
        "--paths",
        str(engine_dir / "src"),
        "--hidden-import",
        "uvicorn.logging",
        "--hidden-import",
        "uvicorn.loops.auto",
        "--hidden-import",
        "uvicorn.protocols.http.auto",
        "--hidden-import",
        "uvicorn.protocols.websockets.auto",
        "--hidden-import",
        "uvicorn.lifespan.on",
        "--hidden-import",
        "scipy.interpolate",
        "--hidden-import",
        "scipy.optimize",
        "--collect-all",
        "pycolmap",
        "--collect-all",
        "egm96",
        str(engine_dir / "src" / "lot_engine" / "cli.py"),
    ]
    print("Running:", " ".join(cmd))
    subprocess.run(cmd, check=True)

    built_dir = engine_dir / "dist" / "lot-engine"
    if out_dir.exists():
        shutil.rmtree(out_dir)
    shutil.copytree(built_dir, out_dir)
    print(f"Sidecar staged to: {out_dir}")


if __name__ == "__main__":
    main()
