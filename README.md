<p align="center">
  <a href="https://mycad.space">
    <img src="./public/brand/kerno-wordmark-1600.png" alt="Kerno CAD" width="460" />
  </a>
</p>

<p align="center">
  <strong>Fast, browser-first parametric 3D CAD built for Fusion 360 muscle memory.</strong>
</p>

<p align="center">
  Powered by <strong>Kernos</strong> (SMLib WebAssembly), <strong>PlaneGCS</strong> 2D constraint solving, and <strong>Three.js</strong> — running 100% locally in your browser.
</p>

<p align="center">
  <a href="https://mycad.space"><strong>Launch instantly at mycad.space →</strong></a><br />
  <sub>No install and no account required on mycad.space — or clone this repo to self-host locally.</sub>
</p>

---

## Why Kerno?

Kerno was built by a longtime Fusion 360 user who wanted to model parts **just as fast — or faster — in the browser**, without giving up exact B-Rep solid modeling or re-learning years of CAD muscle memory. Every click, drag arrow, timeline edit, navigation gesture, and keystroke combination is designed to feel immediately natural if you've spent years in Fusion 360 — and even quicker where it counts.

---

## Flagship Workflows

### 1. Fusion 360 Workflow, Controls & Muscle Memory
- **The `S` Menu Search** — press `S` anywhere to fuzzy-search every sketch tool, solid feature, primitive, constraint, construction plane, and inspection command, then hit `Enter` to launch it without touching the toolbar.
- **Familiar Shortcuts Out of the Box** — `L` Line, `R` Rectangle, `C` Circle, `A` Arc, `D` Dimension, `X` Construction toggle, `T` Trim, `O` Offset, `E` / `Q` Extrude & Press-Pull, `F` Fillet, `H` Hole, `M` Move, `I` Measure — plus full custom keybinding overrides.
- **Fusion-Native Viewport Navigation** — `Shift + Middle-Click` mouse orbit and **MacBook trackpad `Shift + 2-finger scroll` orbit** right out of the box.
- **Click-and-Hold Select Through** — click and hold anywhere on the model to pick faces and geometry buried underneath other faces.
- **Extrude Snap to Surfaces & Drag-to-Type** — snap extrusions directly to target faces/surfaces, and drag any 3D arrow handle to automatically focus and select its numeric input so typing immediately replaces the value.
- **Combine → Cut with Clearance** — subtract one body from another with a built-in parametric tolerance/clearance (e.g. `0.2 mm` for 3D-printed snap fits, inlays, and mating parts) across all cut pocket faces or only the specific faces you pick — something Fusion 360 doesn't offer natively without manual post-cut face offsets.
- **Sketch Extension Guides** — live inference and extension guides while sketching for fast, clean alignment.
- **Fully Customizable Toolbars** — choose between a **Fusion-style toolbar** laid out like Fusion 360 or a **Compact toolbar** tuned for keyboard-shortcut and `S`-menu workflows, and customize which tools appear where.
- **Exact B-Rep Modeling** — constraint-driven 2D sketching (PlaneGCS), extrude/press-pull, revolve, loft, sweep, fillet, chamfer, shell, holes, rectangular/circular patterns, mirror, combine, split body, draft, offset/angled/midplane construction planes, primitives (box, cylinder, sphere, torus, coil), and section analysis.

### 2. Kernos Forge: Direct 3D Vertex Fillet, Vertex Chamfer & On-the-Fly Switching
Things that take construction planes, extra sketches, or surface workarounds in Fusion 360 are one-click solid operations in Kerno, powered by **Kernos Forge**:
- **3D Vertex Fillet & Vertex Chamfer (Outer Tips & Inner Corners)** — inside Fillet (`F`) or Chamfer, click any 3-, 4-, or N-plane 3D corner vertex (sharp outer tips, acute wedges, pyramid points, or inner concave pocket corners) to round it into a single seamless spherical cap or bevel/fill it cleanly without touching nearby walls or arms.
- **Interactive 3D Steering Ball & Color-Coded Edge Dots** — drag the arrow handle to size the cut, grab the 3D steering ball to tilt the cut angle live, or slide the 3 color-coded edge dots (Red / Green / Blue) — or type exact millimeter setbacks into `Edge 1 / Edge 2 / Edge 3` — with toggleable magnetic snapping straight to exact edge endpoints.
- **Swap `Fillet ↔ Chamfer` On the Fly** — switch between **Fillet** and **Chamfer** right at the top of the HUD mid-operation (and even while re-editing an existing timeline feature via `Q`, `F`, or the timeline) while keeping every selected edge, vertex, custom angle, and distance intact with zero re-selecting.
- **Smart `Push / Pull ↔ Extrude` & Constraint-Aware Direct Editing** — press `Q` on any solid face to switch mid-drag between **`Push / Pull`** (extends slanted/angled walls cleanly along their planes via Kernos B-Rep) and **`Extrude`** (pulls straight along the face normal with **Join / Cut / New body**, no new sketch required). Inside `Push / Pull`, pick **`Auto`** (follows sketch constraints when free and automatically breaks away to a tip-level Offset Face when locked by a dimension), **`Constrained`** (strictly drives the originating sketch and updates dimensions), or **`New Offset`** (always leaves the sketch untouched). Pressing `Q` on an existing extrude's cap face opens full **`Edit Extrude`** by default with 1-click **`[ Edit Extrude | New Offset | New Extrude ]`** switching right in the HUD.
- **Rock-Solid Constraint Dragging** — interactive 2D sketch and 3D constrained face drags use Levenberg-Marquardt minimum-motion solving with fixed-grid continuation so free-floating constrained sketches (collinear, parallel, angle-locked) glide smoothly without jumping, wiggling, or snapping back on drop.

### 3. Everything Editable Right from the Browser & Timeline
- **Unified Browser Tree** — reference **images**, imported **SVGs**, and **rectangular/circular sketch patterns** are stored directly inside their sketch in the browser tree for instant re-editing. **Appearances** and **solid 3D text** also live right in the browser alongside your bodies and sketches.
- **Advanced Parametric Sketch Patterns** — edit rectangular and circular sketch patterns anytime straight from the sketch in the browser. Rectangular patterns support **extent between two points**, **distance to the first copy (spacing)**, and standard offset modes.
- **Editable 2D Text & 3D Wrapped Text** — add parametric sketch text or wrap solid 3D text onto planar and curved surfaces (such as cylinders), and jump back in anytime from the browser or timeline to update the wording, font, size, or depth.
- **Built-In Asset Library** — import reference images or SVGs once and they stay packaged with your design, easy to place, scale, reposition, or re-edit later.
- **Variables & Math Inside Any Input** — define named parametric variables and type live math expressions directly into any dimension or feature input (e.g. `width / 2 + 1.5`, `360 / 6`).

### 4. Appearances, Selection Sets & 3D Printing (3MF)
Go from parametric CAD straight to a multi-color print plate without fighting your slicer.
- **Appearance Selection Sets** — select faces or bodies (for example, raised letters on a 3D-printed nameplate) and save them as a dedicated **Appearance group / selection set**, so you can recolor, swap materials, hover-highlight, or toggle visibility of that set independently of every other color in one click.
- **Per-Body & Per-Face Materials** — apply colors and realistic procedural materials (3D Printed PLA, PLA Silk, Matte/Satin/Glossy Paint, Brushed Metal, Chrome Mirror, Clear Glass, Wood Grain, Concrete, Woven Fabric) with crease-angle face selection, 20 filament swatches, and custom saved colors.
- **Multi-Bed 3D Print Workspace That Stays With Your Design** — arrange parts across **multiple print beds** (add, rename, and organize plates with preset bed sizes), orient parts with lay-on-face, 90° rotation, move/duplicate/mirror controls, adjust mesh tessellation quality, and jump straight to **Color in Appearance** in one click. Every plate layout, placement, and orientation **persists with your design**, so when you edit your CAD model and come back to print, your bed layouts are still ready to export.
- **Native Multi-Color 3MF & STL Export** — colors and appearance groups map automatically to printable filament slots and export as ready-to-slice multi-color **3MF** files (with Bambu Studio / OrcaSlicer / PrusaSlicer `paint_color` extruder slot encoding) or binary **STL**.

### 5. Fusion 360 Bridge & My Fusion Library
Bring your existing Fusion 360 history with you instead of starting from scratch.
- **Local Fusion 360 Add-In** (`fusion/FusionKernoBridge/`) — connects securely over `127.0.0.1` with a local token to scan all of your Fusion hubs, projects, and folders.
- **Batch Archive & Multi-Format Export** — export designs in **STEP, F3D, STL, IGES, SAT, and SMT** locally (cached on disk and mirrored to browser OPFS for instant offline browsing).
- **Parametric Timeline Replay** — walk a Fusion design's timeline step-by-step directly into Kerno features, or insert individual bodies from any archived STEP right into your active design.
- **Rich Library Browser** — list & thumbnail grid views, interactive 3D preview with per-body visibility toggles, search/project filters, **Date Created** on every design (plus your earliest design & Fusion tenure at a glance), and one-click sorting by creation date, size, or body count.

### 6. Local-First Architecture, Diagnostics, Network & AI
- **100% Local-First in the Browser** — designs, assets, thumbnails, and cached B-Rep checkpoints live in browser OPFS with zero server dependency.
- **Native `.krno` File Format** — clean, diff-friendly canonical JSON preserving your full parametric feature timeline, sketches, assets, appearances, variables, and expressions (also opens legacy `.gcad` files).
- **Broad CAD Import & Export** — STEP, IGES, BREP, SMB, STL, 3MF, OBJ, glTF/GLB, USD, DXF, and SVG.
- **Performance Monitoring** — built-in performance monitor for inspecting rebuild times, tessellation, and kernel timings.
- **Network Broadcasting** — local network broadcasting options for sharing and syncing across devices.
- **BYOK AI Modeling Assistant** — optionally connect your own OpenAI, Anthropic, Google, DeepSeek, or xAI API key directly from the browser.

---

## Getting Started

### Option 1: Use in Your Browser (No Install)
Open **[mycad.space](https://mycad.space)** — no download, no install, and no account required. Your designs stay in your browser's local storage.

### Option 2: Run Locally / Self-Host from Source

Requires **Node.js 22+** (install from [nodejs.org](https://nodejs.org)).

#### Double-Click Launchers (macOS & Windows)
After cloning or downloading the repo, you can manage Kerno without typing commands:

| Action | macOS (Finder) | Windows (Explorer) | What it does |
|---|---|---|---|
| **Install** | `Install Kerno.command` | `Install Kerno.bat` | Checks Node.js, enables `pnpm`, and installs dependencies |
| **Start** | `Start Kerno.command` | `Start Kerno.bat` | Starts Kerno locally and opens it in your browser |
| **Stop** | `Stop Kerno.command` | `Stop Kerno.bat` | Cleanly stops the local Kerno server |
| **Uninstall** | `Uninstall Kerno.command` | `Uninstall Kerno.bat` | Stops Kerno and removes `node_modules` and local caches (leaves your CAD files untouched) |

- **Automatic Updates:** Open **Settings → About & Updates** to check for updates, pull the latest commits, and restart Kerno in one click. Background update checking is enabled by default and pops up an **Update Available** button whenever a new update is ready.

#### Or Run from the Terminal

```bash
git clone https://github.com/jessegyger/kerno.git
cd kerno
pnpm install
pnpm start
```

`pnpm start` launches Kerno locally and opens it in your browser automatically.

### For Contributors (Build & Test)

You don't need these to use Kerno — they're only for building a production bundle or running the automated test suite while developing:

```bash
pnpm build      # TypeScript check + production bundle in dist/
pnpm preview    # Preview the production bundle locally
pnpm test       # Run the Vitest test suite
```

### Installing the Fusion 360 Bridge (Optional)

1. Copy `fusion/FusionKernoBridge/` into your Fusion 360 Add-Ins folder:
   - **Windows:** `%APPDATA%\Autodesk\Autodesk Fusion 360\API\AddIns\FusionKernoBridge`
   - **macOS:** `~/Library/Application Support/Autodesk/Autodesk Fusion 360/API/AddIns/FusionKernoBridge`
2. Restart Fusion 360 and run **Scripts and Add-Ins → Add-Ins → Kerno Bridge → Run**.
3. Open **My Fusion Library** (or press `S` → `My Fusion Library`) in Kerno and paste the generated `token.txt` value.

---

## Architecture & Credits

- **3D B-Rep Kernel:** [Kernos](https://github.com/jessegyger/kernos) (WebAssembly build of NVIDIA `usd-brep` / SMLib)
- **2D Sketch Solver:** `@salusoft89/planegcs` (FreeCAD's PlaneGCS compiled to WASM)
- **3D Viewport:** Three.js + `three-mesh-bvh`
- See [ARCHITECTURE.md](./ARCHITECTURE.md) and [docs/DEPENDENCIES_AND_LICENSES.md](./docs/DEPENDENCIES_AND_LICENSES.md) for technical and license details.

## License

Apache-2.0 — see [LICENSE](./LICENSE).

<p align="center">
  <a href="https://mycad.space">
    <img src="./public/brand/kerno-icon-128.png" alt="Kerno CAD Icon" width="44" />
  </a>
</p>
