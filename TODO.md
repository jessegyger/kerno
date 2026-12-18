# Kerno CAD — TODO & Roadmap

## Feature Roadmap

- [x] **Swipe-to-Select for edges (Fillet / Chamfer)** — plane-locked stroke-crossing edge selection (`Shift` for through-all) implemented in `src/viewport/swipeSelect.ts`.
- [ ] **Swipe-to-Select for faces & repetitive surface selection** — extend `swipeSelect` to face painting (Appearance & multi-face Extrude / Push-Pull), plus smart repetitive-surface detection (matching coplanar, equal-area, or pattern-repeated small faces) so selecting 50+ repetitive faces takes seconds.
- [ ] **Vertex Fillet & Vertex Chamfer for 4+ edge vertices and curved edges/faces** — extend Kernos Forge vertex fillet/chamfer beyond 3-edge planar corners (including concave rim clipping) to support custom per-edge setbacks on 4+ edge vertices (pyramid apexes, multi-face junctions) and vertices where one or more converging edges or faces are curved (cylinders, fillets, arcs, revolved/lofted surfaces).
- [x] **Optional LAN Remote Kernel Compute (Settings toggle)** — offload `src/kernel/client.ts` `WorkerRequest`/`WorkerResponse` messages over a local WebSocket to a lightweight Kernos compute endpoint running on the host PC (`SMLibKernelAdapter` in Node), streaming binary tessellated meshes back to thin clients (iPad / laptop) while keeping Three.js rendering local.
- [x] **Live parallel & perpendicular angle-inference snapping while drawing sketch lines** — live parallel & armed free-space perpendicular snapping in `src/sketch/snaps.ts`, matching icon-only reference highlight badges in `src/viewport/Viewport.tsx` & `SnapGlyph.ts`, and automatic `parallel` / `perpendicular` constraint creation in `src/sketch/store.ts`.
- [x] **Live MCP Server & Multimodal AI Assistant** — built-in Live MCP Bridge (`src/ui/ai/mcpBridge.ts`, `mcpProtocol.ts`) with two-way MCP chat, viewport screenshot self-check, smooth live camera control, design tab tools, and section analysis.
- [ ] **Custom Minimal Breakaway Support Designer (3D Print)** — CAD-level tools to place targeted, minimal breakaway support pillars, fins, or sacrificial bridges right under critical overhangs with tuned snap-off gaps — letting makers use far less material and get cleaner undersides than auto-generated slicer supports.
- [ ] **Layer-Strength Print Orientation Analyzer (3D Print)** — interactive tool to test, visualize, and refine part orientation on the print bed for maximum layer-line strength (highlighting weak Z-axis tension/shear cross-sections alongside overhang trade-offs before exporting).
- [x] **Right-click face → Create Sketch & Browser body Duplicate** — add "Create Sketch" to the 3D face context menu and "Duplicate / Copy & Paste" to body right-click menus in the Browser tree.
- [x] **ViewCube Home button & custom Home view** — hover-only Home button on the ViewCube + right-click menu to go Home, set/reset the current camera view as Home, or toggle the hover icon (zero clutter when not hovered).
- [x] **Perspective with Ortho Faces** — Fusion-style projection mode that uses perspective while orbiting and automatically switches to orthographic when snapped face-on to a ViewCube face.
- [x] **Undo / Redo history dropdown** — compact history list on Undo/Redo to jump back or forward multiple steps in one click.
- [x] **Docked full-width top ribbon option** — optional fixed edge-to-edge top ribbon + draggable section dividers to expand/collapse visible tools per section.
- [x] **Align tool** — Fusion-style face/edge/point alignment tool to snap bodies cleanly into position.
- [x] **Design Library folders & subfolders** — organize saved designs into nested folders.
- [x] **Extrude / Offset snapping to corners & edges** — allow picking vertices and edges (in addition to faces) as snap/extent targets during Extrude and Push/Pull.
- [x] **Separate Extrude & Push-Pull buttons** — distinct toolbar buttons (`E` = Extrude, `Q` = Push / Pull) backed by the shared extrude/offset session.
- [ ] **Optional Shapr3D-style direct quick-action handles** — optional setting to show quick Fillet/Chamfer or Offset/Extrude arrows directly when left-clicking an edge or face.
- [x] **Freeform / Window selection modes** — right-click empty space to toggle between Window Selection (box) and Freeform Selection (lasso) with L→R enclose / R→L crossing, plus **Repeat `<Last Command>`** at the top of the viewport right-click menu.
- [ ] **Movable XYZ pivot gizmo** — unlock and snap the Move/Rotate pivot gizmo onto any vertex, edge midpoint, or face center before transforming a body.
- [x] **Contextual tangent snap for Circle → Line** — placing a circle and snapping/clicking onto an existing sketch line should offer a `tangent` constraint (not `perpendicular`).
- [x] **Right-click sketch entities → apply Constraint** — selecting two sketch curves/shapes and right-clicking should offer contextual constraints (tangent, parallel, perpendicular, concentric, equal, coincident) directly in the context menu.
- [x] **Fix coupled sketch drag locking (arc + circle constraints)** — when two sketch curves (e.g. an arc and a circle, or a circle and a tangent line) share a constraint, dragging one solves both fluidly instead of treating the other as artificially fixed.
- [x] **Active sketch tool cursor badge** — display a subtle mini tool icon next to the mouse cursor while sketching (matching the existing constraint cursor indicator).
- [x] **Insert existing Kerno design into current workspace** — allow inserting another saved Kerno design directly into the active design as a body/component.
- [x] **Large STEP import progress, cancellation & Asset Library freeze fix** — show live parsing/tessellation progress, elapsed timer, and Cancel button with instant worker termination so large (50MB+) STEP files never freeze the UI or Asset Library.
- [x] **Additional Construction Plane builders** — add Fusion-style plane creation modes beyond Offset / Angle / Midplane, starting with **Plane Through Two Edges** (plus Three Points, Tangent to Face, etc.).
- [x] **Surface Sweep (plus Pipe & Coil) under CREATE in Fusion Ribbon** — move `sweep`, `pipe`, and `coil` into `SOLID_CREATE_ALL` so Fusion-ribbon users find Sweep right under **CREATE** instead of buried in Modify.
- [x] **Multi-component Fusion Sketch Walker support** — export and walk sketches/features across sub-components (scoping sketch IDs by component and applying occurrence 3D transforms) instead of only `rootComponent`.
- [x] **STL / OBJ / 3MF Mesh Body import & `manifold-3d` mesh booleans** — import triangle meshes as first-class Mesh Bodies (view, move/align, scale, measure, sketch on flat faces, and Join/Cut/Intersect with B-Rep solids via `manifold-3d` for watertight STL/3MF export), plus optional Prismatic coplanar-merge conversion to B-Rep.
- [ ] **AI STL-to-Parametric Reverse Engineering (MCP / API)** — expose an MCP mesh-analyzer tool that extracts bounding box, coplanar face planes/contours, fitted cylinder holes/bosses, and multi-view renders from an STL, paired with the Comparator overlay/deviation loop so AI can iteratively reconstruct an accurate parametric Kerno model.
- [ ] **Pattern Along Path tool** — repeat bodies or faces along a sketch curve, 3D edge chain, or spline path (with extent/spacing modes, path-tangent vs identical orientation, and start-point / symmetric controls).
- [ ] **Push / Pull Anchor Planes (Level 1 + Level 2)** — allow picking fixed "Anchor Faces / Planes" that must stay pinned during a Push / Pull while the rest of the geometry adapts around them:
  - *Level 1 (Hard-pin + Sketch-Constrained Anchors):* in `Constrained` mode, map anchor faces to their originating sketch curves and apply temporary `fix` constraints in the 2D solver (e.g. pulling one side of a symmetric/centered sketch without dragging the anchored side); in B-Rep `New Offset` mode, forbid `pullFaceWithBlends` / `moveBoundaryCap` from grabbing or shifting anchored faces so the pulled face trims/extends strictly against them.
  - *Level 2 (Partitioned Direct Move + Planar Hinges):* partition the body's face graph into an anchored side (frozen), a moving side (pulled face + un-anchored connected features such as holes, bosses, chamfers, and fillets translating rigidly together via `pullBoundaryCap` split → translate → bridge → fuse), and stretching/bridging walls in between; plus allow un-anchored slanted planar faces bridging an anchored edge and a pulled edge to tilt/hinge cleanly around the anchored edge via half-space plane solve.
- [ ] **Thread Tool Revamp (Intuitive & 3D-Printing-Focused)** — redesign the Thread tool UX and geometry presets specifically for makers and FDM/resin 3D printing: clearer interactive preview and defaults, built-in 3D-print radial clearance/fit presets (Snug / Standard / Loose) that work out of the box without manual face-offsetting, printable flank angles (e.g. 45°–50° overhang-friendly profiles alongside standard ISO/UNC), truncated crests/roots, automatic lead-in/lead-out chamfers for easy thread engagement, and 1-click mating internal/external thread pairing.

## Rebuild & Solid-Loading Performance

- [x] **Per-feature timing breakdown in Performance Benchmark** — `stepTimings` (`FeatureTiming`) and `PerfBreakdownItem` breakdowns are logged and displayed in `PerfLogWindow.tsx`.
- [x] **Skip re-tessellating unchanged bodies** — per-part `tessCache` and `bodyIncrementalTessCache` in `src/kernel/adapter.ts` avoid re-meshing untouched bodies.
- [x] **Batch multi-tool Combine & focus-box coplanar merging** — `src/kernel/combine.ts` batches multi-tool fuses/cuts (3+ disjoint tools) and scopes coplanar merges with `focusBox`; Kernos Forge `0.6.57` handles fast curved/straight fillets, chamfers, and sharp clearance offsets.
- [x] **Fast drag-preview tessellation** — `adapter.tessellateDragPreview` is wired into interactive regen previews.
- [ ] **Defer heavy cosmetic fillets/chamfers during live variable/sketch drags** — skip or defer expensive downstream cosmetic blends while dragging sliders, then finish full-quality rebuild on pointer release.
- [x] **Per-body dependency caching** — content-addressed per-feature/per-body step cache (`src/kernel/stepCache.ts`) with parameter-scoped invalidation, resolved sketch hashing, and pure-JS spatial cut probes (`extractSpatialProbe` / `bodyMayOverlapProbe`), verified with differential parity tests and `tools/bench-regen.mjs`.
- [ ] **Lazy / lighter topological indexing (`adapter.index`)** — avoid computing full face/edge signatures, centroids, bboxes, and neighbor graphs for intermediate bodies whose faces/edges are not referenced downstream.
- [ ] **Native C++ / parallel multi-worker compute** — go beyond single-worker LAN Host PC offload with native C++ compute or parallel Web Workers for independent bodies.

## Architecture & Refactoring

Items identified during the architecture audit against [ARCHITECTURE.md](./ARCHITECTURE.md):

- [ ] **Break up `src/viewport/Viewport.tsx` (~15.8k lines)** — introduce a Viewport Tool Plugin / Layer hook so tools register their own pointer, hover, preview, and gizmo handlers instead of wiring tool sessions directly into `Viewport.tsx`.
- [ ] **Finish splitting `src/kernel/adapter.ts` (~16.9k lines)** — continue extracting remaining solid operations into focused modules alongside `combine.ts`, `loft.ts`, `mirror.ts`, `pattern.ts`, and `splitBody.ts`.
- [ ] **Remove remaining direct `useDocumentStore.setState` calls** — replace the 5 remaining transient drag `setState` calls in `src/viewport/Viewport.tsx` and `src/sketch/store.ts` with clean preview state.
- [ ] **Modularize large UI & store files** — split `src/sketch/store.ts` (~6.9k lines), `src/ui/FusionLibraryPage.tsx` (~5.5k lines), `src/ui/PrintDialog.tsx` (~4.7k lines), and `src/ui/AssetsPage.tsx` (~3.1k lines) into smaller focused modules.
- [ ] **Unify HUD pattern** — decide whether to converge the hand-written `*Hud.tsx` files onto a declarative schema-driven Tool Runner or standardize on `ToolHudShell` and update `ARCHITECTURE.md` accordingly.
- [ ] **Add `dryRun: true` previews & semantic selectors to the AI / MCP gateway** — build on the Live MCP Bridge to support non-mutating dry-run previews and semantic geometry queries across all commands.
- [ ] **Add automated test & perf guardrails** — add `fast-check` property-based fuzzing, Playwright desktop + touch regression tests, and CI performance budget tracking.
- [x] **Sync `ARCHITECTURE.md` with current reality** — updated `.gcad` → `.krno`, Tailwind → `cssVar()` theming, checked off completed roadmap phases, and documented Appearances & Selection Sets, 3D Print / 3MF, Physics Simulator, Comparator, Fusion 360 Bridge, Asset Library, 2D/3D Wrapped Text, Customizable Toolbars, Performance Monitor, and LAN Remote Kernel Compute.
