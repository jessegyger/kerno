# Kerno CAD

An open-source, browser-first parametric 3D CAD application powered by **Kernos** (SMLib WebAssembly), **PlaneGCS** 2D constraint solving, and **Three.js**.

**Hosted live demo:** [mycad.space](https://mycad.space)

---

## Highlights

- **100% local-first in the browser** — designs, thumbnails, and cached B-Rep checkpoints live in local browser storage (OPFS) with no account required.
- **Exact B-Rep solid modeling** — constraint-driven 2D sketching, extrude / face pull, revolve, loft, sweep, fillet, chamfer, shell, holes, patterns, mirror, combine, split, draft, and section analysis.
- **Native `.krno` file format** — clean, diff-friendly canonical JSON preserving your full parametric feature timeline, sketches, and expressions (also opens legacy `.gcad` files).
- **Rich CAD I/O** — import & export STEP, IGES, BREP, SMB, STL, 3MF, OBJ, glTF/GLB, USD, DXF, and SVG.
- **Fusion 360 Bridge** — optional local add-in (`fusion/FusionGcadBridge/`) for importing parametric timelines and local libraries directly from Fusion 360.
- **BYOK AI modeling assistant** — connect your own OpenAI, Anthropic, Google, DeepSeek, or xAI API key directly from the browser.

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

---

## Architecture & Credits

- **3D B-Rep Kernel:** [Kernos](https://github.com/jessegyger/kernos) (WebAssembly build of NVIDIA `usd-brep` / SMLib)
- **2D Sketch Solver:** `@salusoft89/planegcs` (FreeCAD's PlaneGCS compiled to WASM)
- **3D Viewport:** Three.js + `three-mesh-bvh`
- See [ARCHITECTURE.md](./ARCHITECTURE.md) and [docs/DEPENDENCIES_AND_LICENSES.md](./docs/DEPENDENCIES_AND_LICENSES.md) for technical and license details.

## License

Apache-2.0 — see [LICENSE](./LICENSE).
