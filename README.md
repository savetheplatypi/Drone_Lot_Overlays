# Drone Lot Overlays

Local desktop application for fast, GPU-accelerated 3D drone camera tracking, 3D elevation-draped KML/KMZ lot overlays, animated typography labels, and straight-alpha `.mov` export (**Apple ProRes 4444** & **QuickTime Animation**) for DaVinci Resolve, Premiere Pro, and After Effects.

## Architecture

- **`apps/desktop/`**: Cross-platform Electron + React + TypeScript + **Three.js** + MapLibre GL desktop editor (Windows `.exe` first, macOS `.dmg` ready).
- **`engine/`**: Local Python sidecar engine providing:
  - Embedded DJI `djmd` protobuf & `.SRT` telemetry auto-assist
  - Commercial-safe GPU 3D visual camera tracking (OpenCV + XFeat ONNX / RootSIFT + `pycolmap` bundle adjustment + optical-flow per-frame refinement)
  - `.kml`/`.kmz` polygon parsing, geodesic acreage calculation, and 3D DEM terrain draping (**USGS 3DEP** + **AWS Terrarium**)
  - Multi-frame 3D landmark Sim(3)/PnP geo-alignment solver
  - Frame-accurate straight-alpha **LGPL FFmpeg** export (`prores_ks` ProRes 4444, `qtrle` QuickTime Animation, Baked Preview MP4, PNG sequence)
- **`shared/`**: Unified `.lotproj` JSON scene schema shared between v1 (Tracked Drone Video Overlays) and future v2 (3D Satellite KML Flythroughs).

## Licensing

Every core dependency uses a commercial-safe license (MIT, Apache-2.0, BSD-3-Clause, or LGPL). See [docs/THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md).

## Development

```powershell
# Run Python engine tests
npm run test:engine

# Start local engine & desktop editor in dev mode
npm run dev:engine
npm run dev:desktop
```
