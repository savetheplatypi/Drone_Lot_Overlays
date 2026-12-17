# Third-Party Licenses (Commercial-Safe Audit)

All core dependencies in **Drone Lot Overlays** are selected to remain compatible with both free/open-source distribution and commercial closed-source licensing.

| Component | License | Notes |
| :--- | :--- | :--- |
| Electron | MIT | Desktop application container |
| React / Vite / Tailwind CSS / Zustand | MIT | Renderer UI framework & state management |
| Three.js | MIT | Unified 3D geospatial overlay & alpha viewport |
| MapLibre GL JS | BSD-3-Clause | Interactive 2D satellite map & landmark picker |
| FastAPI / Uvicorn / Pydantic / httpx | MIT / BSD-3-Clause | Local engine sidecar RPC |
| NumPy / SciPy | BSD-3-Clause | 3D math, Sim(3) alignment, temporal smoothing |
| OpenCV (`opencv-python-headless`) | Apache-2.0 | Optical flow, PnP, feature fallback |
| pycolmap / COLMAP | BSD-3-Clause | 3D Structure-from-Motion & bundle adjustment |
| ONNX Runtime (DirectML / CPU) | MIT | Hardware-accelerated GPU inference on Windows |
| XFeat ONNX model (optional) | Apache-2.0 | Learned local features (replaces non-commercial SuperPoint) |
| FFmpeg (LGPL shared build) | LGPL-2.1+ | Bundled without `--enable-gpl` (uses `prores_ks`, `qtrle`, `png`, `libopenh264`/`h264_nvenc`) |
| USGS 3DEP / AWS Terrarium DEM | Public Domain / Open Data | Free elevation tiles with local caching |
