# Changelog

## v1.0.0 — Initial Public Release

### 3D Tracking, Geodesy & Alignment
- **Embedded DJI `djmd` + `.SRT` 3-Axis Gimbal Telemetry**: Decodes 32-bit float gimbal quaternions (`3.4.4.1..4`) calibrated to True North with monotonic PCHIP 60fps interpolation and real-time zero-phase Gaussian track smoothing (default 75%).
- **Offline Worldwide EGM96 Geoid Correction**: Converts DJI WGS84 ellipsoidal `abs_alt` to exact orthometric sea-level height matching USGS 3DEP and AWS Terrarium DEMs (eliminates 9m–50m vertical drift worldwide).
- **3-Frame DJI + Satellite Auto-Calibration**: Automatically validates and calibrates 6-DOF offsets across the full clip on import or via 1-click **Auto-Track & Align**, with a GPS-constrained `pycolmap` visual 3D SfM fallback for non-DJI clips.
- **3D Topographic Contours (`Topo`) & Lens Focal Length Control**: Live 3D elevation contours and 35mm-equivalent focal length presets (`24mm`, `28mm`, `35mm`, `70mm`).

### 3D Terrain Draping, Labels & Timeline
- **Shared `96×96` 3D DEM Heightfield & Ridge Occlusion**: Watertight uniform triangle subdivision, flush `0.0m` borders, WebGL stencil fill deduplication (zero overlap stripes), and post-fill backside border occlusion.
- **Native 3D Animated Labels & KML `<Point>` Placemarks**: Automatic import of KML text placemarks, **Clamp to Ground** 3D terrain raycast dragging, level-to-horizon **Tilt Up From Ground (`0°→90°`)**, cardinal `N / E / S / W / Cam` presets, Duplicate Label, `.ttf/.otf` font import, and 4 animation presets (`Underline Reveal`, `Slide Up + Fade`, `Smooth Fade`, `Static Cut`) with duration slider.
- **Full-Width NLE Timeline & Shortcuts**: Unified mixed Lot + Label stacking with axis-locked drag-to-reorder, draggable timeline height, resizable/collapsible right inspector & MapLibre map, `I`/`O` Work Range & `[`/`]` overlay trim hotkeys, `Ctrl+S` playhead-preserving save/load, `Ctrl+Z`/`Ctrl+Y` undo/redo, and `?`/`F1` Help modal.

### Export & Packaging
- **DaVinci Resolve Ready Exports**: Straight-alpha **Apple ProRes 4444 (`.mov`, `yuva444p10le`)**, QuickTime Animation (`qtrle`), baked preview `.mp4`, and PNG sequence with `<clipname>_overlay.mov` naming, proportional 4K stroke width scaling, fast blank-frame skipping, Work Range vs Full Clip toggle, and exact offset SMPTE timecode embedding.
- **Standalone Windows `.exe` & macOS `.dmg`**: Self-contained PyInstaller `lot-engine` sidecar + commercial-safe LGPL FFmpeg + automated GitHub Actions release workflow.
