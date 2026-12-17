"""CLI entrypoint for launching the packaged lot-engine sidecar server."""

from __future__ import annotations

import argparse
import uvicorn

from lot_engine.server import app


def main() -> None:
    parser = argparse.ArgumentParser(description="Drone Lot Overlays Local 3D Engine")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18420)
    args = parser.parse_args()
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
