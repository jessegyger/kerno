# Kerno CAD — TODO & Roadmap

## Feature Roadmap

- [ ] **Swipe-to-Select (stroke-crossing selection) & repetitive surface selection** — draw a swipe stroke across the viewport (distinct from lasso/box selection) where every edge or face the stroke crosses is immediately added/toggled:
  - **Edges (Fillet / Chamfer):** swipe across a run of edges to select them in one continuous gesture.
  - **Faces (Appearance painting & multi-face Extrude / Push-Pull):** paint-swipe across faces to select them quickly, plus explore smart repetitive-surface detection (e.g. matching coplanar, equal-area, or pattern-repeated small faces) so selecting 50+ repetitive faces takes seconds instead of clicking one by one.
- [ ] **Vertex Fillet & Vertex Chamfer for 4+ edge vertices and curved edges/faces** — extend Kernos Forge vertex fillet/chamfer beyond 3-edge planar corners to support custom per-edge setbacks on 4+ edge vertices (pyramid apexes, multi-face junctions) and vertices where one or more converging edges or faces are curved (cylinders, fillets, arcs, revolved/lofted surfaces).
- [x] **Optional LAN Remote Kernel Compute (Settings toggle)** — offload `src/kernel/client.ts` `WorkerRequest`/`WorkerResponse` messages over a local WebSocket to a lightweight Kernos compute endpoint running on the host PC (`SMLibKernelAdapter` in Node), streaming binary tessellated meshes back to thin clients (iPad / laptop) while keeping Three.js rendering local.
- [ ] **Live parallel & perpendicular angle-inference snapping while drawing sketch lines** — Fusion 360-style live inference: while drawing a line, if its angle approaches the angle of another existing line in the sketch (or 90° to it), snap to that angle, highlight the matched reference line with a parallel/perpendicular badge, and automatically apply the `parallel` (or `perpendicular`) constraint on click.

## Rebuild & Solid-Loading Performance

Ideas to speed up sketch-edit → final-solid rebuilds:

- [ ] **Per-feature timing breakdown in Performance Benchmark** — log the slowest individual features/phases (sketch solve, extrude/boolean, fillet/chamfer, indexing, tessellation) on cold benchmark rebuilds so bottlenecks are measured rather than guessed.
- [ ] **Per-body dependency caching** — replace strictly linear timeline `prefixCache` with per-body / per-sketch dependency hashes so editing Sketch 1 on Body A does not force unrelated Body B to rebuild from scratch.
- [ ] **Skip re-tessellating unchanged bodies** — cache tessellated meshes per body handle/hash across rebuilds so untouched bodies are not re-meshed and re-uploaded to Three.js on every edit.
- [ ] **Lazy / lighter topological indexing (`adapter.index`)** — avoid computing full face/edge signatures, centroids, bboxes, and neighbor graphs for intermediate bodies whose faces/edges are not referenced downstream.
- [ ] **Two-stage interactive rebuilds during variable/sketch drags** — use fast drag tessellation (`tessellateDragPreview`) and/or defer heavy downstream cosmetic fillets/chamfers while sliding, then run full-quality finish on pointer release.
- [ ] **Wider Forge fast-path & compound hole/pattern cuts** — expand Kernos Forge analytic B-Rep fast-paths (more fillet/chamfer edge topologies, planar/cylindrical prism joins & cuts without full SMLib NURBS intersection) and batch multi-hole/patterned cuts into compound tools instead of N sequential boolean cuts.
- [ ] **Native Host PC / parallel worker compute** — run heavy rebuilds on native C++ (via LAN Host PC offload) or parallelize independent bodies across Web Workers.

## Architecture & Refactoring

Items identified during the architecture audit against [ARCHITECTURE.md](./ARCHITECTURE.md):

- [ ] **Break up `src/viewport/Viewport.tsx` (13,980 lines)** — introduce a Viewport Tool Plugin / Layer hook so tools register their own pointer, hover, preview, and gizmo handlers instead of wiring 37 tool sessions directly into `Viewport.tsx`.
- [ ] **Finish splitting `src/kernel/adapter.ts` (8,952 lines)** — continue extracting remaining solid operations into focused modules alongside `combine.ts`, `loft.ts`, `mirror.ts`, `pattern.ts`, and `splitBody.ts`.
- [ ] **Remove remaining direct `useDocumentStore.setState` calls** — replace the transient spline-handle drag `setState` calls in `src/viewport/Viewport.tsx` and sketch drag calls in `src/sketch/store.ts` with clean preview state.
- [ ] **Modularize large UI & store files** — split `src/sketch/store.ts` (6,063 lines), `src/ui/FusionLibraryPage.tsx` (5,027 lines), `src/ui/PrintDialog.tsx` (4,649 lines), and `src/ui/AssetsPage.tsx` (3,122 lines) into smaller focused modules.
- [ ] **Unify HUD pattern** — decide whether to converge the 28 hand-written `*Hud.tsx` files onto a declarative schema-driven Tool Runner or standardize on `ToolHudShell` and update `ARCHITECTURE.md` accordingly.
- [ ] **Expand AI / MCP programmatic gateway** — expose read-only queries, observations, `dryRun: true` previews, and semantic selectors across all commands.
- [ ] **Add automated test & perf guardrails** — add `fast-check` property-based fuzzing, Playwright desktop + touch regression tests, and CI performance budget tracking.
- [x] **Sync `ARCHITECTURE.md` with current reality** — updated `.gcad` → `.krno`, Tailwind → `cssVar()` theming, checked off completed roadmap phases, and documented Appearances & Selection Sets, 3D Print / 3MF, Physics Simulator, Comparator, Fusion 360 Bridge, Asset Library, 2D/3D Wrapped Text, Customizable Toolbars, Performance Monitor, and LAN Remote Kernel Compute.
