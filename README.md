<div align="center">

<img src="docs/screenshots/banner.png" width="760" alt="Drone Lot Overlays — 3D Terrain-Draped KML Boundaries & ProRes 4444 Alpha">

**3D terrain-draped property boundaries & animated labels on 4K drone footage — in seconds, not hours.**

**No After Effects camera tracking. No manual masking. Drop in multiple drone clips + KML/KMZ files and batch-export straight-alpha ProRes 4444 + `.xml` timelines straight into DaVinci Resolve or Premiere Pro.**

[![Release v1.1.0](https://img.shields.io/badge/release-v1.1.0-dc2626?style=for-the-badge)](https://github.com/savetheplatypi/Drone_Lot_Overlays/releases/latest)
[![Windows](https://img.shields.io/badge/Windows-x64_.exe-0ea5e9?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/savetheplatypi/Drone_Lot_Overlays/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Apple_Silicon_%26_Intel_.dmg-1e293b?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/savetheplatypi/Drone_Lot_Overlays/releases/latest)
[![ProRes 4444 + NLE XML](https://img.shields.io/badge/Export-ProRes_4444_%2B_NLE_.xml-10b981?style=for-the-badge)](#2-batch-export-queue--drag-and-drop-nle-xml-sync)
[![License: GPL v3](https://img.shields.io/badge/License-GPL--3.0-blue?style=for-the-badge)](LICENSE)
[![Zero Install](https://img.shields.io/badge/Engine-Zero_Python_Install_Needed-6366f1?style=for-the-badge)](#download--install)

<br>

<img src="docs/screenshots/hero-viewport.jpg" width="100%" alt="Drone Lot Overlays 3D Viewport with terrain-draped KML boundaries, 3D tilted label, MapLibre satellite reference, and NLE timeline">

#### ✨ What's New in v1.1.0

- **Multi-File KML Media Bins & Drag-and-Drop**: Group multiple drone shots under shared KML/KMZ bins (and combine multiple KMLs in one `.lotproj`). Drag clips and `.kmz/.kml` files directly from Explorer/Finder with a prioritized background proxy + auto-tracking queue, live progress badges, click-to-rename bins, and right-click **Reveal in Explorer / Finder**.
- **Batch Export Queue + Drag-and-Drop FCP7 `.xml` Sync**: `Shift`/`Ctrl`-select clips across bins and batch-render with shared codec settings while honoring each clip's own Work Range (`In–Out`). Check **Export `.xml`** to generate a linked DaVinci Resolve / Premiere Pro timeline (one named sequence per clip, Track 1 = original drone video, Track 2 = frame-synced straight-alpha overlay).
- **Smart Shared Styles vs. Per-Clip Controls**: Lot & label styling stays synced across every shot in a KML bin (with cross-KML style matching and `Copy/Paste Style`), while camera tracking, Work Range, layer visibility, **lot animations**, and **label scale/orientation/placement** remain independent per clip—plus automatic camera-distance scaling so distant peaks stay crisp at `100%`.
- **Upgraded NLE Timeline & Nadir (`-90°`) 3D Accuracy**: Slim draggable top gold Work Area bar, After Effects-style **Trim / Release** comp view, `Shift`/`Ctrl`-click & `Ctrl+A` timeline multi-select for batch `[` / `]` In/Out trimming, `Delete` key removal, singularity-free straight-down nadir alignment, denser DEM subdivision (`subLevels = 3`), unsaved-changes close protection, and Local Cache controls in Settings.

Every release is tracked in the [Changelog](CHANGELOG.md).

</div>

---

## Why Drone Lot Overlays?

Traditional aerial real-estate boundary overlays require slow 3D camera tracking in After Effects, visually eyeballing distorted shapes from Google Earth, manually keyframing masks over hills, and waiting on massive renders.

| Workflow Step | Manual After Effects + Google Earth | **Drone Lot Overlays v1.1** |
| :--- | :--- | :--- |
| **Camera Tracking** | Slow 3D Camera Tracker (often fails on forests/mountains) | **Instant 3-axis DJI gimbal telemetry + EGM96 geoid lock + multi-angle 3D satellite calibration** (nadir & oblique, plus `pycolmap` visual 3D fallback) |
| **Multi-Shot Projects** | Rebuild comps & styles separately for every drone clip | **KML-grouped Media Bins** — share styles across all shots while keeping per-clip tracking, Work Range, animations & label orientation |
| **Lot Proportions & Occlusion** | Visually eyeballing masks & manual mountain rotoscoping | **Exact surveyor KML/KMZ polygons** draped onto `96×96` 3D USGS 3DEP / Terrarium elevation with automatic ridge occlusion |
| **3D Labels & Landmarks** | Manual 3D null placement per shot | **Direct KML `<Point>` import**, Clamp-to-Ground 3D dragging, level horizon tilt & automatic camera-distance scaling |
| **NLE Sync & Batch Delivery** | Manual frame-by-frame alignment on Track 2 per clip | **Multi-select Batch Export Queue + drag-and-drop `.xml`** (Track 1 source + Track 2 straight-alpha ProRes 4444 synced per sequence) |

---

## Interface & Key Features

### 1. 3D Animated Labels, Clamp-to-Ground & NLE Timeline
Auto-import `<Point>` placemarks from your KML/KMZ or add custom **3D Callout Underlines** and **3D Ground Text** with `.ttf`/`.otf` fonts, **Clamp to Ground** 3D terrain raycasting, **Auto-Scale by Camera Distance**, and per-clip scale/orientation. Pull tracks vertically to mix and reorder Lots & Labels, slide the slim gold Work Area bar, focus with **Trim / Release**, or hit `Ctrl+A` and `[` / `]` to batch-trim all tracks in one click.

<img src="docs/screenshots/labels-timeline.jpg" width="100%" alt="3D Animated Labels inspector, Clamp-to-Ground controls, and NLE Work Range timeline">

---

### 2. Batch Export Queue & Drag-and-Drop NLE `.xml` Sync
`Shift`/`Ctrl`-select clips in your KML Media Bins and queue them all at once with shared codec settings (**Apple ProRes 4444 Straight Alpha**, QuickTime Animation, Baked `.mp4` Preview, or PNG Sequence). Each clip honors its own trimmed Work Range (`In–Out`) and exports as `<clipname>_overlay.mov`. Enable **Export DaVinci Resolve / Premiere Pro Timeline (`.xml`)** to generate a single drag-and-drop FCP7 `.xml` with a separate named sequence per clip—Track 1 linked to the original drone clip and Track 2 frame-synced to the overlay.

<img src="docs/screenshots/batch-export.jpg" width="100%" alt="Batch Export Queue exporting multiple selected clips with per-clip Work Ranges and live progress">

---

### 3. Direct-to-DaVinci Resolve Studio Sync (`ProRes 4444` Straight Alpha)
Drop the generated `.xml` straight into DaVinci Resolve or Premiere Pro—or drop `<clipname>_overlay.mov` onto Track 2 and use **Auto Align Clips → Based on Timecode** using the embedded offset SMPTE timecode.

<img src="docs/screenshots/davinci-resolve-sync.jpg" width="100%" alt="Exported 4K ProRes 4444 alpha overlay synced on Track 2 in DaVinci Resolve Studio">

---

## Download & Install

Standalone desktop installers bundle the **Electron UI**, the **compiled 3D Python engine**, the **offline EGM96 geoid model**, and **commercial-safe LGPL FFmpeg** — **no Python, CUDA toolkit, or FFmpeg installation required.**

### Windows (Windows 10 / 11 x64)
1. Download **`Drone.Lot.Overlays.Setup.1.1.0.exe`** (installer) or **`Drone.Lot.Overlays.1.1.0.exe`** (zero-install portable) from the **[Latest Release](https://github.com/savetheplatypi/Drone_Lot_Overlays/releases/latest)**.
2. Run the installer *(if Windows SmartScreen prompts on an unsigned build, click **More info → Run anyway**)*.
3. Launch **Drone Lot Overlays** from your Desktop or Start Menu.

### macOS (Apple Silicon `arm64` & Intel `x64`)
1. Download **`Drone.Lot.Overlays-1.1.0-arm64.dmg`** (M1/M2/M3/M4) or **`Drone.Lot.Overlays-1.1.0.dmg`** (Intel) from the **[Latest Release](https://github.com/savetheplatypi/Drone_Lot_Overlays/releases/latest)**.
2. Open the `.dmg` and drag **Drone Lot Overlays** to **Applications**.
3. On first launch (unsigned build), right-click the app → **Open** (or allow in *System Settings → Privacy & Security*).

---

## Quick 4-Step Workflow

1. **Load Videos & KML/KMZ (`1. Load Videos` / `2. Add KML/KMZ` or Drag & Drop)** — Drop one or more drone clips and `.kmz`/`.kml` boundary files straight from Explorer/Finder into the Left Media Bins. The active clip builds its proxy, auto-tracks, and auto-plays while remaining clips process quietly in the background queue.
2. **Auto-Track & Fine-Tune (`3. Auto-Track & Align`)** — DJI telemetry + multi-angle 3D satellite calibration locks automatically (both oblique and straight-down nadir angles); drag lots or labels directly in the 3D viewport to fine-tune.
3. **Style, Animate & Trim** — Customize shared lot/label colors and typography across the KML bin while setting per-clip lot animations, label angles/scales, Work Range (`I` / `O` + **Trim / Release**), and batch In/Out (`Ctrl+A` + `[` / `]`).
4. **Export (`4. Export`)** — Export a single clip or `Shift`/`Ctrl`-selected batch as straight-alpha **Apple ProRes 4444 (`.mov`)**, baked `.mp4`, or PNG sequence—with optional drag-and-drop **`.xml`** timelines for DaVinci Resolve and Premiere Pro.

---

<details>
<summary><b>⌨️ Keyboard Shortcuts & Viewport Controls (press <code>?</code> or <code>F1</code> in-app)</b></summary>

| Action | Shortcut / Gesture |
| :--- | :--- |
| Play / Pause from playhead | `Space` |
| Step 1 frame / Jump 10 frames | `←` `→` / `Shift + ←` `→` |
| Set Work Range In / Out | `I` / `O` |
| Slide Work Range horizontally | `Drag Top Gold Bar ← →` |
| Trim selected Lot(s) / Label(s) In / Out | `[` / `]` |
| Select all visible timeline tracks | `Ctrl + A` |
| Multi-select timeline tracks or Media Bin clips | `Shift + Click` / `Ctrl + Click` |
| Delete selected Lot(s) or Label(s) | `Delete` / `Backspace` |
| Shift overlay timing / Reorder stacking layer | `Drag Clip ← →` / `Pull Clip ↑ ↓` |
| Move 3D Lot or Label (Clamp to Ground) | `Click & Drag` in viewport |
| Raise / lower Label hover height | `Ctrl + Drag` |
| Scale active Lot or Label | `Shift + Drag` |
| Rotate Lot Yaw / Label Cardinal Facing | `Alt + Drag` |
| Rename KML bin inline | `Click Bin Name` |
| Reveal in Explorer / Finder or Batch Export | `Right-Click Clip / Bin` |
| Save Project / New Project | `Ctrl + S` / `Ctrl + N` |
| Undo / Redo | `Ctrl + Z` / `Ctrl + Y` |
| Open Help, Disclaimers & Licenses | `?` or `F1` |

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

## License & Disclaimer

- **License**: **Drone Lot Overlays** is open-source software licensed under the **[GNU General Public License v3.0 (GPL-3.0)](LICENSE)**.
- **Illustration Purposes Only**: All lot boundaries, terrain overlays, and labels produced by Drone Lot Overlays are approximate visual representations for illustration and marketing only and are **not a legal land survey or replacement for a licensed surveyor**. Always remind clients to include an appropriate disclaimer on finished videos.
- **Third-Party Libraries**: Built on Electron, React, Three.js, MapLibre GL JS, FastAPI, OpenCV, `pycolmap`, `egm96`, SciPy, and LGPL FFmpeg. See [docs/THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md) for full attributions.
