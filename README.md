<div align="center">
  <img src="src/assets/app-icon.jpg" alt="FocusFrame Logo" width="112" />
  <h1>FocusFrame</h1>
  <p><strong>Lightweight, GPU-Accelerated Windows Screen Recorder &amp; Spring-Physics Auto-Zoom Studio</strong></p>

  <p>
    <a href="https://github.com/mmohibali/focusframe/releases/latest">
      <img src="https://img.shields.io/badge/Download-Windows%20Installer-6366f1?style=for-the-badge&logo=windows" alt="Download for Windows" />
    </a>
    <img src="https://img.shields.io/badge/Tauri-v2-24C8DB?style=for-the-badge&logo=tauri&logoColor=white" alt="Tauri v2" />
    <img src="https://img.shields.io/badge/Rust-Backend-000000?style=for-the-badge&logo=rust&logoColor=white" alt="Rust" />
    <img src="https://img.shields.io/badge/React-TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Vitest-10%20Passing-10b981?style=for-the-badge&logo=vitest&logoColor=white" alt="Vitest" />
  </p>
</div>

---

## Interface Preview

| Recorder & Hardware Pipeline | Canvas Studio & Zoom Timeline |
| :---: | :---: |
| <img src="docs/assets/recorder-ui.png" alt="FocusFrame Recorder UI" width="420" /> | <img src="docs/assets/studio-ui.png" alt="FocusFrame Canvas Studio UI" width="420" /> |
| *Auto-detected GPU encoder, multi-monitor / DWM window picker, per-app WASAPI audio, and global hotkeys.* | *Interactive timeline blocks, spring feel presets, gradient backdrops, and off-center overlay layouts.* |

---

## Overview

**FocusFrame** is a standalone, open-source Windows screen recorder and non-destructive post-production editor built with **Tauri v2**, **Rust**, **React/TypeScript**, and a bundled **FFmpeg** sidecar.

Instead of burning zooms in permanently during capture, FocusFrame records raw 60 FPS GPU-accelerated video alongside millisecond-accurate mouse and click telemetry (`.events.json`). You can then open any clip in **Canvas Studio** to fine-tune Hooke's Law spring-physics zooms, frame exact regions, apply gradient backdrops, reposition the video window for stream/facecam overlays, and export frame-accurate MP4s or GIFs.

---

## Key Features

### Capture Engine (Rust + Win32 + FFmpeg)
* **Automatic Hardware Encoder Probing:** Detects available encoders at startup and selects the fastest hardware path — **NVIDIA NVENC**, **Intel QuickSync (`h264_qsv`)**, **AMD AMF**, **Windows Media Foundation (`h264_mf`)**, or **x264** software fallback.
* **DXGI Desktop Duplication & Window Cropping:** Uses `ddagrab` (with GDI fallback) to capture full multi-monitor displays—including negative virtual-desktop coordinates—or isolates individual open windows via Win32 `DwmGetWindowAttribute` with even-dimension alignment.
* **Native WASAPI Audio Routing:** Capture **Full System Audio**, isolate **Specific Running Apps** by process ID (record a browser or game without Discord/system notifications), and optionally mix in a **Microphone** track.
* **Creator & Gameplay Modes with Global Shortcuts:**
  * **Creator Mode:** Logs throttled (~120 Hz) mouse coordinates, clicks, and scrolls for automatic click-cluster zooming.
  * **Gameplay Mode:** Low-overhead capture that ignores routine clicks and zooms only on manual `Ctrl+Shift+Z` markers.
  * Remappable global hotkeys (`Start/Stop` and `Zoom Marker`) that work while minimized or inside games, with individual reset-to-default buttons.

### Canvas Studio (Post-Production Editor)
* **Hooke's Law Damped Spring Camera:** Simulates a second-order spring-damper system at 120 Hz sub-steps (`Snappy`, `Balanced`, `Cinematic`) and pre-bakes the camera path for $O(1)$ timeline scrubbing and consistent export motion.
* **Interactive Timeline & 1.0× Viewfinder Framing:** Drag zoom block edges to adjust duration, slide blocks across the timeline, or open the full `1.0×` viewfinder to drag and corner-resize the exact target region.
* **Backdrops, Aspect Ratios & Overlay Layouts:**
  * 8 gradient and solid backdrop presets with adjustable padding (`0%–35%`), rounded corners, and drop shadows.
  * Canvas aspect ratio presets (`Auto`, `16:9`, `9:16`, `1:1`) plus free **Video Window Positioning** (3×3 snap grid, X/Y sliders, or direct canvas drag) to leave room for facecams or stream graphics.
  * Spring-smoothed vector cursor replacement and expanding click-ripple rings projected accurately into zoomed viewports.

### Deterministic Export Pipeline
* **Raw RGBA Binary IPC Pipe:** Streams canvas frames via Tauri v2 raw binary IPC (`InvokeBody::Raw`) directly into FFmpeg's `pipe:0` stdin with flat memory overhead.
* **MP4 & Palette-Optimized GIF Export:** Exports 30/60 FPS H.264 MP4s (stream-copying original audio via `-c:a copy`) or Lanczos `palettegen`/`paletteuse` GIFs.
* **Safe Save Modes:** Export to a separate `*_studio.mp4` file (preserving raw video and telemetry) or atomically overwrite the original file with automatic stale-telemetry cleanup.

---

## System Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│                     React + TypeScript Frontend                      │
│  ┌────────────────────┐      ┌────────────────────────────────────┐  │
│  │  Recorder View     │      │  Canvas Studio (60 FPS Preview)    │  │
│  │  • Target Picker   │      │  • Click-Cluster Detector          │  │
│  │  • WASAPI Selector │      │  • 120 Hz Spring Camera Solver     │  │
│  │  • Global Hotkeys  │      │  • Backdrop / Cursor / Ripples     │  │
│  └─────────┬──────────┘      └──────────────────┬─────────────────┘  │
└────────────┼────────────────────────────────────┼────────────────────┘
             │ Tauri Commands                     │ Raw RGBA IPC Pipe
┌────────────▼────────────────────────────────────▼────────────────────┐
│                        Rust Backend (Tauri v2)                       │
│  • Win32 Display & DWM Window Enumerator                             │
│  • WASAPI System / Per-App Loopback + Mic Recorder                   │
│  • Global rdev Input Tracker -> .events.json (Monotonic Clock)       │
│  • Hardware Encoder Prober & FFmpeg Sidecar Orchestrator             │
│  • Storage: %USERPROFILE%\Videos\FocusFrame                          │
└──────────────────────────────────────────────────────────────────────┘
```

---

## Installation

### Standalone Windows Installer (Recommended)
1. Open the [**Latest Release**](https://github.com/mmohibali/focusframe/releases/latest).
2. Download and run **`FocusFrame_1.0.0_x64-setup.exe`** (or **`FocusFrame_1.0.0_x64_en-US.msi`**).
3. Launch **FocusFrame** from the Start Menu or Desktop shortcut — FFmpeg is bundled inside the installer.

### Build from Source

**Prerequisites:** Node.js 20+, Rust (`rustup`), and a Windows x64 `ffmpeg.exe` binary placed at `src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe`.

```cmd
git clone https://github.com/mmohibali/focusframe.git
cd focusframe
npm install

# Run unit tests
npm test

# Start in development mode
npm run tauri dev

# Build standalone Windows installers (.exe & .msi)
npm run tauri build
```

---

## Automated Testing

Camera physics, click clustering, and viewport projection math are verified with **Vitest**:

```cmd
npm test
```

* **`src/engine/zoomEngine.test.ts`** — Click-cluster merging, Gameplay manual-zoom filtering, edge clamping, spring convergence/settling, and cursor interpolation.
* **`src/engine/visualEffects.test.ts`** — Spring cursor smoothing, mouse press-state tracking, click-ripple timing windows, zoomed padded-frame projection, off-center overlay alignment, and even-dimension aspect ratios.

---

## License

MIT