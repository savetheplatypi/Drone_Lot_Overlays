<div align="center">

<img src="docs/screenshots/banner.png" width="760" alt="Drone Lot Overlays — 3D Terrain-Draped KML Boundaries & ProRes 4444 Alpha">

**3D terrain-draped property boundaries & animated labels on 4K drone footage — in seconds, not hours.**

**No After Effects camera tracking. No manual masking. Drop in a drone clip + KML/KMZ and export straight-alpha ProRes 4444 directly to DaVinci Resolve.**

[![Release v1.0.0](https://img.shields.io/badge/release-v1.0.0-dc2626?style=for-the-badge)](https://github.com/savetheplatypi/Drone_Lot_Overlays/releases/latest)
[![Windows](https://img.shields.io/badge/Windows-x64_.exe-0ea5e9?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/savetheplatypi/Drone_Lot_Overlays/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Apple_Silicon_%26_Intel_.dmg-1e293b?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/savetheplatypi/Drone_Lot_Overlays/releases/latest)
[![ProRes 4444 Alpha](https://img.shields.io/badge/Export-ProRes_4444_Straight_Alpha-10b981?style=for-the-badge)](#davinci-resolve-timecode-sync)
[![Zero Install](https://img.shields.io/badge/Engine-Zero_Python_Install_Needed-6366f1?style=for-the-badge)](#download--install)

<br>

<img src="docs/screenshots/hero-viewport.jpg" width="100%" alt="Drone Lot Overlays 3D Viewport with terrain-draped KML boundaries, 3D tilted label, MapLibre satellite reference, and NLE timeline">

#### ✨ v1.0.0 Highlights

- **Instant 3D DJI Telemetry + Offline EGM96 Geoid Lock**: Decodes embedded DJI `djmd` protobuf (Mavic 4 Pro, Mavic 3, Air 3, Mini 4 Pro) and `.SRT` streams using 32-bit float 3-axis gimbal quaternions, monotonic PCHIP 60fps interpolation, and an offline worldwide **EGM96 geoid undulation model** so drone altitude matches USGS 3DEP / Terrarium terrain elevation out of the gate — with **3-frame satellite auto-calibration** and a full **GPS-constrained visual 3D SfM (`pycolmap`)** fallback for non-DJI footage.
- **True 3D Mountain Terrain Draping & Ridge Occlusion**: Drapes multi-lot KML/KMZ polygons onto a shared `96×96` 3D DEM heightfield with watertight uniform triangle subdivision, WebGL stencil fill deduplication (zero darker overlap stripes), flush `0.0m` strokes, and an invisible 3D mountain depth occluder so far-side properties naturally tuck behind mountain ridges.
- **Native 3D Animated Labels + KML Text Placemark Import**: Imports `<Point>` placemarks (`Homesite 901`, `Lone Peak`, etc.) directly from your KMZ at exact GPS/DEM coordinates. Drag labels across mountainsides with **Clamp to Ground** 3D terrain raycasting, tilt cleanly up from the ground (`0° Flat → 90° Upright`, always level to the horizon), snap to cardinal directions (`N / E / S / W / Cam`), import `.ttf/.otf` fonts, and animate with **Underline Reveal**, **Slide Up**, or **Smooth Fade**.
- **NLE Timeline & Direct Viewport Manipulation**: Drag lots or labels directly 1-to-1 in the 3D viewport, reorder mixed Lot & Label layers by pulling tracks up/down, trim Work Range with `I` / `O` and overlays with `[` / `]`, save/resume `.lotproj` projects at your exact playhead, and enjoy full `Ctrl+Z` / `Ctrl+Y` undo history.
- **DaVinci Resolve Ready — ProRes 4444 Straight Alpha + Offset Timecode**: Exports `<clipname>_overlay.mov` in 10-bit/12-bit **Apple ProRes 4444 (`yuva444p10le`)**, QuickTime Animation (`qtrle`), baked Preview `.mp4`, or PNG sequence at exact source resolution and fractional frame rate (`60000/1001`) with **frame-accurate offset SMPTE timecode** for 1-click *Auto Align Clips → Based on Timecode*.

Every release is tracked in the [Changelog](CHANGELOG.md).

</div>

---

## Why Drone Lot Overlays?

Traditional aerial real-estate boundary overlays require slow 3D camera tracking in After Effects, visually eyeballing distorted shapes from Google Earth, manually keyframing masks over hills, and waiting on massive renders.

| Workflow Step | Manual After Effects + Google Earth | **Drone Lot Overlays v1.0** |
| :--- | :--- | :--- |
| **Camera Tracking** | Slow 3D Camera Tracker (often fails on forests/mountains) | **Instant 3-axis DJI gimbal telemetry + EGM96 geoid lock** (+ `pycolmap` visual 3D fallback) |
| **Lot Proportions** | Visually eyeballing masks from desktop Google Earth | **Exact surveyor KML/KMZ polygons** draped onto real 3D USGS 3DEP / Terrarium elevation |
| **Ridge Occlusion** | Manual rotoscoping / animated matte masks | **Automatic 3D DEM terrain holdout** hides far-side boundaries behind ridges |
| **3D Labels & Landmarks** | Manual 3D null placement per shot | **Direct KML `<Point>` import + Clamp-to-Ground 3D dragging** & level horizon tilt |
| **NLE Sync** | Manual frame-by-frame alignment on Track 2 | **Auto-named `<clip>_overlay.mov` with offset SMPTE timecode** (1-click sync in Resolve) |

---

## Interface & Key Features

### 1. Side-by-Side 3D Viewport & Resizable MapLibre Satellite Reference
Compare your live 3D drone shot directly against high-resolution Esri / USGS / Mapbox satellite imagery. Drag the vertical splitter to resize the right inspector, drag below the map to enlarge the satellite view, toggle live **3D Topographic Elevation Contours (`Topo`)**, or drag the lot directly in the viewport to fine-tune.

<img src="docs/screenshots/satellite-align.jpg" width="100%" alt="Resizable MapLibre 3D Satellite Reference next to the 3D Drone Viewport">

---

### 2. Multi-Lot Styling, Unified Layer Stacking & NLE Timeline
Style each parcel independently (fill color, opacity, border width, solid/dashed outlines, fade or border draw-on animations). Pull tracks vertically to mix and reorder Lots & Labels freely, drag horizontally to shift timing, drag edges to trim In/Out, or use After Effects-style `[` / `]` and `I` / `O` hotkeys.

<img src="docs/screenshots/multi-lot-timeline.jpg" width="100%" alt="Multi-lot styling inspector and full-width NLE timeline">

---

### 3. Direct-to-DaVinci Resolve Studio Sync (`ProRes 4444` Straight Alpha)
Export either your trimmed **Work Range** (fastest render, with exact offset SMPTE timecode embedded) or the **Full Clip Length** (drop flush at Frame 0 with ultra-fast transparent frame skipping). In DaVinci Resolve, select the raw drone clip on Track 1 and `<clipname>_overlay.mov` on Track 2 → right-click → **Auto Align Clips → Based on Timecode**.

<img src="docs/screenshots/davinci-resolve-sync.jpg" width="100%" alt="Exported 4K ProRes 4444 alpha overlay synced on Track 2 in DaVinci Resolve Studio 21">

---

## Download & Install

Standalone desktop installers bundle the **Electron UI**, the **compiled 3D Python engine**, the **offline EGM96 geoid model**, and **commercial-safe LGPL FFmpeg** — **no Python, CUDA toolkit, or FFmpeg installation required.**

### Windows (Windows 10 / 11 x64)
1. Download **`Drone Lot Overlays Setup 1.0.0.exe`** (installer) or **`Drone Lot Overlays 1.0.0.exe`** (zero-install portable) from the **[v1.0.0 Release](https://github.com/savetheplatypi/Drone_Lot_Overlays/releases/latest)**.
2. Run the installer *(if Windows SmartScreen prompts on an unsigned build, click **More info → Run anyway**)*.
3. Launch **Drone Lot Overlays** from your Desktop or Start Menu.

### macOS (Apple Silicon `arm64` & Intel `x64`)
1. Download **`Drone Lot Overlays-1.0.0-arm64.dmg`** (M1/M2/M3/M4) or **`Drone Lot Overlays-1.0.0.dmg`** (Intel) from the **[v1.0.0 Release](https://github.com/savetheplatypi/Drone_Lot_Overlays/releases/latest)**.
2. Open the `.dmg` and drag **Drone Lot Overlays** to **Applications**.
3. On first launch (unsigned build), right-click the app → **Open** (or allow in *System Settings → Privacy & Security*).

---

## Quick 4-Step Workflow

1. **Load Video (`1. Load Video`)** — Import any raw 4K/10-bit HEVC or H.264 drone clip (`.mp4` / `.mov`). Native 8-bit H.264 plays instantly; 10-bit HEVC generates a GPU-accelerated cached preview proxy.
2. **Load KML/KMZ (`2. Load KML/KMZ`)** — Imports all property polygons and `<Point>` text placemarks, automatically draping them onto 3D elevation data and locking DJI 3-axis telemetry + 3-frame calibration.
3. **Style, Label & Fine-Tune** — Drag the lot directly in the viewport if needed, add/duplicate 3D labels (or import KML placemarks like `Homesite 901` / `Lone Peak`), and trim your Work Range with `I` / `O`.
4. **Export Alpha `.mov` (`4. Export Alpha .mov`)** — Export straight-alpha **Apple ProRes 4444** as `<clipname>_overlay.mov` and drop straight onto Track 2 in DaVinci Resolve, Premiere Pro, or After Effects.

---

<details>
<summary><b>⌨️ Keyboard Shortcuts & Viewport Controls (press <code>?</code> or <code>F1</code> in-app)</b></summary>

| Action | Shortcut / Gesture |
| :--- | :--- |
| Play / Pause from playhead | `Space` |
| Step 1 frame / Jump 10 frames | `←` `→` / `Shift + ←` `→` |
| Set Work Range In / Out | `I` / `O` |
| Trim selected Lot or Label In / Out | `[` / `]` |
| Shift overlay timing / Reorder stacking layer | `Drag Clip ← →` / `Pull Clip ↑ ↓` |
| Move 3D Lot or Label (Clamp to Ground) | `Click & Drag` in viewport |
| Raise / lower Label hover height | `Ctrl + Drag` |
| Scale active Lot or Label | `Shift + Drag` |
| Rotate Lot Yaw / Label Cardinal Facing | `Alt + Drag` |
| Save Project (preserves playhead & Work Range) | `Ctrl + S` |
| Undo / Redo | `Ctrl + Z` / `Ctrl + Y` |
| Open Help & Shortcuts | `?` or `F1` |

</details>

---

## Build From Source (Developers)

```bash
# 1. Python 3.12 local 3D engine
cd engine
python -m venv .venv
# Windows: .\.venv\Scripts\pip install -e ".[dev]" pyinstaller
# macOS:   ./.venv/bin/pip install -e ".[dev]" pyinstaller

# 2. Desktop Electron + React + Three.js app
cd ../apps/desktop
npm install
npm run build

# 3. Package standalone installer
python ../../engine/build_sidecar.py
npm run package:win   # Windows .exe (NSIS + Portable)
npm run package:mac   # macOS .dmg (run on macOS)
```

## Commercial-Safe Open-Source Architecture

Built exclusively on permissive / commercial-safe libraries (**MIT / Apache-2.0 / BSD-3-Clause / LGPL** — no GPL encoders, no non-commercial ML weights): Electron, React, Three.js, MapLibre GL JS, FastAPI, OpenCV, `pycolmap`, `egm96`, SciPy, and LGPL FFmpeg. See [docs/THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md) for full attributions.
