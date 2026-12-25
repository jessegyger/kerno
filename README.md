<p align="center">
  <a href="https://mycad.space">
    <img src="./public/brand/kerno-wordmark-1600.png" alt="Kerno CAD" width="460" />
  </a>
</p>

<p align="center">
  <strong>Fast, open-source, browser-first parametric 3D CAD built for Fusion 360 muscle memory.</strong>
</p>

<p align="center">
  Powered by <strong>Kernos</strong> (NVIDIA SMLib WebAssembly), <strong>PlaneGCS</strong> 2D constraint solving, <strong>Rapier3D</strong> physics, and <strong>Three.js</strong> — running 100% locally in your browser.
</p>

<p align="center">
  <a href="https://mycad.space"><img src="https://img.shields.io/badge/Launch-mycad.space-f3dca2?style=for-the-badge&labelColor=101114" alt="Launch at mycad.space" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-blue?style=for-the-badge&labelColor=101114" alt="Apache-2.0 License" /></a>
  <a href="https://github.com/jessegyger/kerno/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/jessegyger/kerno/ci.yml?branch=main&style=for-the-badge&labelColor=101114&label=CI" alt="CI Status" /></a>
</p>

<p align="center">
  <a href="https://mycad.space"><strong>Try it instantly at mycad.space →</strong></a><br />
  <sub>No install and no account required — your designs stay locally in your browser, or clone this repo to self-host.</sub>
</p>

---

## Why Kerno?

Kerno was built by a longtime Fusion 360 user who wanted to model exact B-Rep parts **just as fast — or faster — in the browser**, without paying for a seat, fighting cloud lock-in, or re-learning years of CAD muscle memory. Every click, drag arrow, timeline rollback, navigation gesture, and keystroke is designed to feel immediately natural if you've spent years in Fusion 360 — and even quicker where it counts.

> **Project Status:** Kerno is under active development and already used daily for real multi-body 3D-printed and mechanical designs (backed by 300+ automated test suites / 1,800+ tests, including full parametric replays of real-world Fusion 360 timelines). Multi-document assemblies and 2D technical drawings are not built yet; see [TODO.md](./TODO.md) for the roadmap.

---

## Flagship Workflows

### 1. Fusion 360 Workflow, Controls & Muscle Memory
- **The `S` Menu Search** — press `S` anywhere to fuzzy-search every sketch tool, solid feature, primitive, constraint, construction plane, and inspection command, then hit `Enter` to launch without touching the toolbar.
- **Familiar Shortcuts & Multi-Binding Controls** — `L` Line, `R` Rectangle, `C` Circle, `A` Arc, `D` Dimension, `X` Construction toggle, `T` Trim, `O` Offset, `E` / `Q` Extrude & Press-Pull, `F` Fillet, `H` Hole, `M` Move, `I` Measure — plus **multi-binding keybindings** (assign multiple keyboard chords, extra mouse buttons like Back/Forward, or your **S Pen side button** to Orbit, Pan, Zoom, Undo/Redo, or any tool) and `Space` repeat-last-command / visibility toggle.
- **Fusion-Native Viewport Navigation** — `Shift + Middle-Click` mouse orbit and **MacBook trackpad `Shift + 2-finger scroll` orbit** right out of the box, plus customizable navigation presets.
- **Click-and-Hold Select Through & Swipe-to-Select** — click and hold anywhere on the model to pick buried faces underneath other geometry, or swipe across edges in Fillet/Chamfer for fast multi-selection.
- **Sketch Extension Guides** — hover over any existing point or midpoint while sketching to wake up Fusion-style dashed tracking guides, letting you align new geometry horizontally, vertically, or along extensions without drawing construction lines.
- **Extrude Snap to Surfaces & Drag-to-Type** — snap extrusions directly to target faces/surfaces, and drag any 3D arrow handle to automatically focus and select its numeric input so typing immediately replaces the value.
- **Combine → Cut with Clearance** — subtract one body from another with a built-in parametric tolerance/clearance (e.g. `0.2 mm` for 3D-printed snap fits, inlays, and mating parts — with one-click **Snug / Standard / Loose** presets from your active filament profile) across all cut pocket faces or only the specific faces you pick — without manual post-cut face offsets.
- **Exact B-Rep Modeling** — constraint-driven 2D sketching (PlaneGCS), extrude/press-pull, revolve, loft, sweep, pipe, coil, fillet, chamfer, shell, draft, scale, holes, modeled **threads**, rectangular/circular patterns, mirror, combine, split body, move/move-wall, offset/angled/midplane construction planes, primitives (box, cylinder, sphere, torus), and section analysis.
- **Fusion-Style Top Ribbon or Compact Toolbar (+ Mobile, Tablet & Stylus Ergonomics)** — keep the viewport ultra-minimal with the **Compact toolbar** for `S`-menu and shortcut workflows, or switch on the classic **Fusion 360-style top ribbon toolbar** in Settings whenever you want every tool up top, and customize which tools appear where. Built for phones and tablets too: **Apple Pencil / Samsung S Pen** (remappable S Pen side button, palm rejection), precision touch crosshair Shift aim, contextual face/edge **Quick Actions**, on-screen touch keypad, and resizable ViewCube.

### 2. Kernos Forge: Direct 3D Vertex Fillet, Chamfer & Smart Push / Pull
- **3D Vertex Fillet & Vertex Chamfer** — pick any outer tip or inner corner vertex inside Fillet (`F`) or Chamfer to round or bevel it cleanly, with a 3D steering ball, color-coded per-edge setback handles, and magnetic corner snapping.
- **Swap `Fillet ↔ Chamfer` On the Fly** — toggle between Fillet and Chamfer mid-operation (or while re-editing a timeline feature) without losing your selections or custom values.
- **Unified `Push / Pull ↔ Extrude`** — switch mid-drag between **Push / Pull** (`Auto`, `Constrained`, `Move Wall`, or `New Offset` along slanted walls) and straight **Extrude** (`Join`, `Cut`, or `New body`), or branch straight from an existing extrude's cap face into a new offset or extrude in one click.

### 3. Interactive Physics Fit-Test & 3D Comparator
- **Real-Time Physics / Fit-Test Simulator (`Simulate`)** — powered by Rapier3D: drop your multi-body parts into a live rigid-body simulation to test clearances, hinges, snap fits, and stability. Grab and wiggle parts with your pointer, drive moving mechanisms with **live RPM motors**, test **Rubber / TPU** flexibility, view **red load-stress & binding** feedback, slice through live moving parts with **dynamic section caps**, pin stationary bases, weld multi-body sub-assemblies, pick any face as the floor plane, and hear real-time contact audio.
- **Floating 3D Comparator Window** — open any saved Kerno design or external CAD file (**STEP, IGES, BREP, USD, STL**) in a movable, resizable side-by-side 3D inspection window with full Measure picking and dimension callouts.

### 4. Everything Editable Right from the Browser & Timeline
- **Unified Browser Tree (Everything Nested Where It Belongs)** — inside each **sketch**, your **rectangular/circular patterns, offsets, mirrors, sketch text, reference images, and imported SVGs** are stored directly under that sketch for instant hover-highlighting and re-editing. Inside each **body**, your **colors/appearances (and selection sets)**, **Print Profile / Print Orientation**, and **solid 3D text** live right under the body so you never have to hunt through a flat timeline just to tweak a color, offset, or pattern.
- **Built-In SVG Vector Editor & Asset Library** — import reference images or SVGs once, clean up or edit SVG vector paths directly inside Kerno, and keep them packaged with your design for easy placement, calibration, and re-editing.
- **Advanced Parametric Sketch Patterns** — edit rectangular and circular sketch patterns anytime straight from the sketch in the browser. Rectangular patterns support **extent between two points**, **distance to the first copy (spacing)**, and standard offset modes.
- **Editable 2D Text & 3D Wrapped Text** — add parametric sketch text or wrap solid 3D text onto planar and curved surfaces (such as cylinders), and jump back in anytime from the browser or timeline to update the wording, font, size, or depth.
- **Variables & Math Inside Any Input** — define named parametric variables with live sliders and type math expressions directly into any dimension or feature input (e.g. `width / 2 + 1.5`, `360 / 6`, `1in + 5mm`).

### 5. 3D-Printing-Native CAD: Print Profiles, Overhangs, Teardrop Holes & Multi-Bed 3MF
Design directly for your printer and filament — then go straight to a multi-color print plate without fighting your slicer.
- **Print Profiles (Printers & Filaments Library)** — built-in searchable FDM and Resin printer presets (bed X/Y/Z, nozzle size, layer height, outer-wall line width, max overhang angle, XY tolerance) paired with filament profiles (**PLA, PETG, ABS, ASA, TPU, Nylon, PC, Resin**) storing **Snug / Standard / Loose** clearances, thread offsets, elephant-foot compensation, minimum wall thickness, and optional auto-applied filament color. Assign profiles per design or per body — saved inside `.krno` files and synced across devices.
- **Per-Body Print Orientation (`Print Up`)** — pick any face on a body to define how it sits on the build plate, automatically driving overhang detection, teardrop hole orientation, and print-bed placement.
- **Live Max-Bed Warnings & One-Click `Set Max`** — while creating or editing **Extrude, Box, Cylinder, Sphere, or Scale**, Kerno checks your geometry against your active printer's build volume in real time, flags bed overflows immediately, and offers a one-click **`Set Max`** button to clamp directly to your printer's maximum fit.
- **Live Overhang Analysis (`Overhang Analysis`)** — real-time 3D viewport heatmap highlighting marginal and critical overhangs relative to each body's `Print Up` orientation and your printer's overhang threshold, with an interactive degree-limit control and exact overhang area / max-angle readout.
- **Support-Free 3D-Print Hybrid Fillet** — inside **Fillet (`F`)**, switch to the 3D-print hybrid profile (a **45° chamfer base transitioning tangently into a circular fillet**) so bottom-edge rounds print cleanly with **zero overhangs over 45°**.
- **Support-Free Teardrop Holes** — inside **Hole (`H`)**, toggle a smooth curved **Teardrop** roof aligned automatically to `Print Up` (with adjustable arch peak height) so horizontal bores print cleanly without sagging or supports.
- **Layer-Height Snapping & Print-Aware Clearances** — type exact layer counts or snap **Extrude** drags to multiples of your active layer height (e.g. `0.2 mm`), and apply one-click **Snug / Standard / Loose** clearance presets from your filament profile in **Combine → Cut** and **Threads**.
- **Appearance Selection Sets & Per-Face Materials** — select faces or bodies (such as raised letters on a nameplate) and save them as a dedicated **Appearance selection set** to recolor, swap realistic procedural materials (PLA, PLA Silk, Brushed Metal, Glass, Wood, etc.), or toggle visibility independently.
- **Responsive Multi-Bed 3D Print Workspace & Multi-Color 3MF** — arrange parts across **multiple build plates** (desktop 3-column workspace, plus viewport-first collapsible drawers for phones & tablets) with **smart auto-orient**, **0° / 90° / 45° polygon bed packing**, lay-on-face, 90° rotation, move/duplicate/mirror, adjustable mesh quality, and one-click **Color in Appearance**. Plate layouts persist inside your design and export as ready-to-slice multi-color **3MF** (with Bambu Studio / OrcaSlicer / PrusaSlicer `paint_color` slots), **All Plates ZIP**, or binary **STL**.

### 6. Fusion 360 Bridge & My Fusion Library
Bring your existing Fusion 360 history with you instead of starting from scratch.
- **Local Fusion 360 Add-In** (`fusion/FusionKernoBridge/`) — connects locally over `127.0.0.1` with 1-click install from Settings (local Kerno) or copy-paste setup, and scans all of your Fusion hubs, projects, and folders.
- **Batch Archive & Multi-Format Export** — export designs in **STEP, F3D, STL, IGES, SAT, and SMT** locally (cached on disk and mirrored to browser OPFS for instant offline browsing).
- **Parametric Timeline Replay** — walk a Fusion design's timeline step-by-step directly into Kerno features, or insert individual bodies from any archived STEP right into your active design.
- **Rich Library Browser** — list & thumbnail grid views, interactive 3D preview with per-body visibility toggles, search/project filters, **Date Created** on every design (plus your earliest design & Fusion tenure at a glance), and one-click sorting by creation date, size, or body count.

### 7. Local-First Architecture, Live MCP Server, LAN Compute & AI
- **100% Local-First in the Browser** — designs, assets, thumbnails, and cached B-Rep checkpoints live in browser OPFS with zero server dependency (loads in ~1 second).
- **Native `.krno` File Format** — clean, diff-friendly canonical JSON preserving your full parametric feature timeline, sketches, assets, appearances, print beds, variables, and expressions (also opens legacy `.gcad` files).
- **Broad CAD Import & Export** — STEP, IGES, BREP, SMB, STL, 3MF, OBJ, glTF/GLB, USD, DXF, and SVG.
- **Built-In Live MCP Server** — connect external AI coding/CAD agents directly to your live Kerno viewport over MCP with two-way chat, design tab tools, smooth live camera control, section analysis, and automated viewport screenshot self-checks for fast parametric AI modeling.
- **Multimodal BYOK AI Assistant** — optionally connect your own OpenAI, Anthropic, Google, DeepSeek, or xAI API key directly from the browser, with image input and live viewport feedback.
- **LAN Broadcasting & Remote Kernel Compute** — broadcast your local Kerno server over LAN (with optional self-signed HTTPS and Host Wake Lock) so you can design from an iPad or MacBook while optionally offloading heavy B-Rep WASM rebuilds to your host desktop PC over WebSocket.
- **Performance Monitor** — built-in performance window with per-feature timing breakdowns for inspecting rebuild times, tessellation, and kernel timings.

---

## Getting Started

### Option 1: Use in Your Browser (No Install)
Open **[mycad.space](https://mycad.space)** — no download, no install, and no account required. Your designs stay in your browser's local storage.

### Option 2: Run Locally / Self-Host from Source

The double-click installer downloads and configures Node.js 22 and the project-pinned pnpm if they are missing or incompatible. It keeps these runtimes inside the Kerno folder and does not require administrator access. An internet connection is required for the initial runtime and dependency downloads.

#### Double-Click Launchers (macOS & Windows)
After cloning or downloading the repo, you can manage Kerno without typing commands:

| Action | macOS (Finder) | Windows (Explorer) | What it does |
|---|---|---|---|
| **Install** | `Install Kerno.command` | `Install Kerno.bat` | Sets up Node.js and pinned `pnpm` if needed, then installs dependencies |
| **Start** | `Start Kerno.command` | `Start Kerno.bat` | Sets up missing runtimes if needed, starts Kerno, and opens it in your browser |
| **Stop** | `Stop Kerno.command` | `Stop Kerno.bat` | Cleanly stops the local Kerno server |
| **Uninstall** | `Uninstall Kerno.command` | `Uninstall Kerno.bat` | Stops Kerno and removes `node_modules` and local caches (leaves your CAD files untouched) |

- **Automatic Updates:** Open **Settings → About & Updates** to check for updates, pull the latest commits, and restart Kerno in one click. Background update checking is enabled by default and pops up an **Update Available** button whenever a new update is ready.

#### Or Run from the Terminal

For terminal installs, use Node.js 22+ and pnpm 12.18.0.

```bash
git clone https://github.com/jessegyger/kerno.git
cd kerno
pnpm install
pnpm start
```

`pnpm start` launches Kerno locally and opens it in your browser automatically.

### For Contributors (Build & Test)

```bash
npx tsc --noEmit  # TypeScript check
pnpm test         # Run the Vitest test suite (runs against the real WASM kernel)
pnpm build        # TypeScript check + production bundle in dist/
pnpm preview      # Preview the production bundle locally
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for architecture rules, PR guidelines, and how to report geometry bugs with `.krno` files.

### Installing the Fusion 360 Bridge (Optional)

1. **Install the add-in:**
   - **Local Kerno (1-click):** Open **Settings → Fusion bridge** and click **Install in Fusion 360**.
   - **Or manual (mycad.space / manual copy):** Copy `FusionKernoBridge.py` and `FusionKernoBridge.manifest` from `fusion/FusionKernoBridge/` (or download them from **Settings → Fusion bridge**) into your Fusion 360 Add-Ins folder:
     - **Windows:** `%APPDATA%\Autodesk\Autodesk Fusion 360\API\AddIns\FusionKernoBridge`
     - **macOS:** `~/Library/Application Support/Autodesk/Autodesk Fusion 360/API/AddIns/FusionKernoBridge`
2. Restart Fusion 360 once, then open **Utilities → Add-Ins → Scripts and Add-Ins → Add-Ins**, select **Kerno Bridge**, click **Run**, and check **Run on Startup**.
3. In Kerno, open **My Fusion Library → Import from Fusion** (or press `S` → `My Fusion Library`) and click **Connect**. Future Bridge updates hot-reload automatically in ~2 seconds with no Fusion restart.

---

## Architecture, Credits & Security

- **3D B-Rep Kernel:** [Kernos](https://github.com/jessegyger/kernos) — WebAssembly build of NVIDIA's open-source [usd-brep](https://github.com/NVIDIA-Omniverse/usd-brep) / SMLib (fork of [smlibpy](https://github.com/awv-informatik/smlibpy))
- **2D Sketch Solver:** [`@salusoft89/planegcs`](https://github.com/Salusoft89/planegcs) (FreeCAD's PlaneGCS compiled to WASM, loaded as a separate unmodified module)
- **3D Viewport & Physics:** [Three.js](https://threejs.org/), [`three-mesh-bvh`](https://github.com/gkjohnson/three-mesh-bvh), [Rapier3D](https://rapier.rs/), and [Manifold](https://github.com/elalish/manifold)
- **Docs:** [ARCHITECTURE.md](./ARCHITECTURE.md) · [CONTRIBUTING.md](./CONTRIBUTING.md) · [SECURITY.md](./SECURITY.md) · [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) · [TODO.md](./TODO.md)

## License

Licensed under the **Apache License, Version 2.0** — see [LICENSE](./LICENSE), [NOTICE](./NOTICE), [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md), and [docs/DEPENDENCIES_AND_LICENSES.md](./docs/DEPENDENCIES_AND_LICENSES.md).

<p align="center">
  <a href="https://mycad.space">
    <img src="./public/brand/kerno-icon-128.png" alt="Kerno CAD Icon" width="44" />
  </a>
</p>
