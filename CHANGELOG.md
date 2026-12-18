# Changelog

## v1.1.0 — Multi-File KML Media Bins, Batch Export Queue & NLE `.xml` Sync

### Multi-Clip & Multi-KML Workspace
- **KML-Grouped Left Media Bins**: Organize multiple drone shots under shared KML/KMZ bins (and import multiple KMLs into a single `.lotproj` v1.1 project, with automatic migration of v1.0 projects).
- **Native Drag & Drop + First-Time Onboarding**: Drag drone clips and `.kml`/`.kmz` files directly from Windows Explorer or macOS Finder into bins or the viewport, with a smart first-time assignment prompt + mini-walkthrough, inline click-to-rename bin headers, drag-between-bins reassignment, and right-click **Reveal in Explorer / Reveal in Finder**.
- **Prioritized Background Queue**: Active clip probes, proxies, auto-tracks, and auto-plays first while remaining dropped clips build proxies and calibrate sequentially in the background with live progress indicators.
- **Smart Shared vs. Per-Clip Sync**: Lot fill/border/surface styling and label fonts/colors sync across all clips in a KML bin (plus 1-click cross-KML style inheritance & Copy/Paste Style), while each clip keeps independent camera tracking, manual alignment, Work Range, Trim view, layer visibility, In/Out timing, **per-clip lot animations**, and **per-clip label scale/orientation/placement** (auto-flattening on nadir shots and standing upright on oblique shots).

### Batch Export Queue & DaVinci Resolve / Premiere Pro `.xml` Sync
- **Multi-Select Batch Export Queue**: `Shift+Click` / `Ctrl+Click` multiple clips across bins (without interrupting the active 3D viewport) and export all selected clips, an entire KML bin, or all tracked clips using shared codec & range settings while honoring each clip's individual Work Range (`In–Out`) and cached 3D DEM terrain holdout.
- **Drag-and-Drop FCP7 `.xml` (`xmeml v5`) Export**: Optional `.xml` checkbox generates a linked timeline (or multi-sequence project in batch mode, one named sequence per clip) with **Track 1 = original source clip** and **Track 2 = frame-synced straight-alpha overlay** ready to drop directly into DaVinci Resolve or Adobe Premiere Pro.
- **Output Destination & Overwrite Protection**: Remembered output folder, optional *"Save each overlay next to its original source clip"*, optional `_2` / `_3` auto-numbering, and an overwrite warning popup with a *"Don't warn me again"* toggle.

### Timeline, Nadir 3D Accuracy & Quality-of-Life
- **Slim Top Work Area Strip + `Trim` / `Release`**: Shrunk the gold Work Area bar to the top ruler edge with drag-to-slide (leaving the full ruler unobstructed for playhead scrubbing), plus After Effects-style **Trim** and **Release** buttons beside the Work Range scissor icon.
- **Timeline Multi-Select (`Shift+Click`, `Ctrl+Click`, `Ctrl+A`) & `Delete` Key**: Select multiple mixed Lot & Label tracks to batch-trim In/Out points with `[` / `]` in one undoable step, or remove selected lots/labels with `Delete`/`Backspace`.
- **Nadir (`-90°`) Alignment & Terrain Holdout Fixes**: Eliminated Euler gimbal-lock & `cross(fwd, world_up)` singularities on straight-down shots, added nadir-aware horizontal `(dE, dN, dYaw)` coarse alignment, increased uniform DEM subdivision (`subLevels = 3`), and deepened terrain holdout clearance (`-4.0m`) to prevent local DEM bumps poking through fills.
- **Camera-Distance Label Auto-Scaling**: Distant landmarks (mountain peaks, town centers) automatically scale proportionally with live camera distance so `100%` stays crisp at any range.
- **Unsaved Changes Close Guard, Local Cache Controls & Tabbed Help**: Native `Save / Don't Save / Cancel` prompt before closing with unsaved edits, Local Cache path viewer + **Clear Cache** in Settings, hover-reveal collapse/expand arrows on both side panel splitters, and a tabbed `?` Help modal with **Shortcuts**, **Workflow**, **Survey/Illustration Disclaimer**, and **FFmpeg LGPL v2.1+ Licenses**.

---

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
