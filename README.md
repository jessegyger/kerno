# Kerno CAD

**Fast, browser-first parametric 3D CAD built for Fusion 360 muscle memory.**

Powered by **Kernos** (SMLib WebAssembly), **PlaneGCS** 2D constraint solving, and **Three.js** — running 100% locally in your browser with no install and no account required.

**Try it live:** [mycad.space](https://mycad.space)

---

## Why Kerno?

Kerno was built by a longtime Fusion 360 user who wanted to model parts **just as fast — or faster — in the browser**, without giving up exact B-Rep solid modeling or re-learning years of CAD muscle memory. Every click, drag arrow, timeline edit, and keystroke combination is designed to feel immediately natural if you've spent years in Fusion 360 — and even quicker where it counts.

---

## Flagship Workflows

### 1. Fusion 360 Workflow & Muscle Memory
- **The `S` Menu Search** — press `S` anywhere to fuzzy-search every sketch tool, solid feature, primitive, constraint, construction plane, and inspection command, then hit `Enter` to launch it without touching the toolbar.
- **Familiar Shortcuts Out of the Box** — `L` Line, `R` Rectangle, `C` Circle, `A` Arc, `D` Dimension, `X` Construction toggle, `T` Trim, `O` Offset, `E` / `Q` Extrude & Press-Pull, `F` Fillet, `H` Hole, `M` Move, `I` Measure — plus full custom keybinding overrides.
- **Drag-to-Type Precision** — dragging any 3D arrow handle automatically focuses and selects its numeric input, so you can drag for direction and immediately type the exact millimeter value.
- **Parametric Feature Timeline & Browser** — roll back, inspect, hover-highlight, and double-click any feature or sketch on the timeline to edit it in place with live 3D preview.
- **Exact B-Rep Modeling** — constraint-driven 2D sketching (PlaneGCS), extrude/press-pull, revolve, loft, sweep, fillet, chamfer, shell, holes, rectangular/circular patterns, mirror, combine, split body, draft, offset/angled/midplane construction planes, primitives (box, cylinder, sphere, torus, coil), and section analysis.

### 2. Fusion 360 Bridge & My Fusion Library
Bring your existing Fusion 360 history with you instead of starting from scratch.
- **Local Fusion 360 Add-In** (`fusion/FusionGcadBridge/`) — connects securely over `127.0.0.1` with a local token to scan all of your Fusion hubs, projects, and folders.
- **Batch Archive & Multi-Format Export** — export designs in **STEP, F3D, STL, IGES, SAT, and SMT** locally (cached on disk and mirrored to browser OPFS for instant offline browsing).
- **Parametric Timeline Replay** — walk a Fusion design's timeline step-by-step directly into Kerno features, or insert individual bodies from any archived STEP right into your active design.
- **Rich Library Browser** — list & thumbnail grid views, interactive 3D preview with per-body visibility toggles, search/project filters, **Date Created** on every design (plus your earliest design & Fusion tenure at a glance), and one-click sorting by creation date, size, or body count.

### 3. 3D Printing & Multi-Color 3MF Workflow
Go from parametric CAD straight to a multi-color print plate without fighting your slicer.
- **Dedicated 3D Print Workspace** — arrange bodies across one or more virtual build plates with preset bed sizes, lay-on-face orientation, 90° rotation, move/duplicate/mirror controls, and selectable mesh tessellation quality.
- **Built-In Multi-Color Surface Painting** — paint directly on your print meshes with **Flood Fill** (crease-angle aware), **Planar Fill**, **Whole Body**, **Freehand Brush** (with automatic triangle refinement), **Erase**, and **Eyedropper** tools.
- **Native Multi-Color 3MF Export** — exports ready-to-slice **3MF** files with Bambu Studio / OrcaSlicer / PrusaSlicer `paint_color` extruder slot encoding (as well as single-body binary **STL**).
- **Automatic Appearance-to-Filament Mapping** — colors and materials applied in CAD automatically map to the closest printable filament slots when you enter 3D Print mode.

### 4. Appearances & Materials
- **Per-Body & Per-Face Styling** — apply colors and realistic procedural materials to whole bodies or individual faces (including crease-angle face selection for fast multi-face grabs).
- **Material Presets** — 3D Printed (PLA), 3D Printed (Silk), Matte / Satin / Glossy Paint, Brushed Metal, Chrome Mirror, Clear Glass, Wood Grain, Concrete, and Woven Fabric, plus 20 common PLA/PETG/Silk filament swatches and custom saved colors.
- **Non-Destructive Appearance Groups** — edit, hover-highlight, or toggle visibility of individual appearance groups (or hide all appearances at once) without touching your geometry.

### 5. Local-First Architecture, Rich I/O & Optional AI
- **100% Local-First in the Browser** — designs, thumbnails, and cached B-Rep checkpoints live in browser OPFS with zero server dependency.
- **Native `.krno` File Format** — clean, diff-friendly canonical JSON preserving your full parametric feature timeline, sketches, appearances, and expressions (also opens legacy `.gcad` files).
- **Broad CAD Import & Export** — STEP, IGES, BREP, SMB, STL, 3MF, OBJ, glTF/GLB, USD, DXF, and SVG.
- **BYOK AI Modeling Assistant** — optionally connect your own OpenAI, Anthropic, Google, DeepSeek, or xAI API key directly from the browser.

---

## Quick Start

Requires **Node.js 22+** and **pnpm** (`corepack enable`).

```bash
git clone https://github.com/jessegyger/Kerno.git
cd Kerno
pnpm install
pnpm dev
```

Open the local URL printed by Vite (usually `http://localhost:5173`).

### Build & Test

```bash
pnpm build      # TypeScript check + production bundle in dist/
pnpm preview    # Preview the production build locally
pnpm test       # Run the Vitest suite
```

### Installing the Fusion 360 Bridge (Optional)

1. Copy `fusion/FusionGcadBridge/` into your Fusion 360 Add-Ins folder:
   - **Windows:** `%APPDATA%\Autodesk\Autodesk Fusion 360\API\AddIns\FusionGcadBridge`
   - **macOS:** `~/Library/Application Support/Autodesk/Autodesk Fusion 360/API/AddIns/FusionGcadBridge`
2. Restart Fusion 360 and run **Scripts and Add-Ins → Add-Ins → GCAD Bridge → Run**.
3. Open **My Fusion Library** (or press `S` → `My Fusion Library`) in Kerno and paste the generated `token.txt` value.

---

## Architecture & Credits

- **3D B-Rep Kernel:** [Kernos](https://github.com/jessegyger/kernos) (WebAssembly build of NVIDIA `usd-brep` / SMLib)
- **2D Sketch Solver:** `@salusoft89/planegcs` (FreeCAD's PlaneGCS compiled to WASM)
- **3D Viewport:** Three.js + `three-mesh-bvh`
- See [ARCHITECTURE.md](./ARCHITECTURE.md) and [docs/DEPENDENCIES_AND_LICENSES.md](./docs/DEPENDENCIES_AND_LICENSES.md) for technical and license details.

## License

Apache-2.0 — see [LICENSE](./LICENSE).
