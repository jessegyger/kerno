# System Architecture & Design Specification

> **Mission:** An ultra-lightweight, high-performance, browser-first parametric CAD application powered by the **NVIDIA SMLib** B-Rep kernel (WASM) and Three.js. Built with a clean Fusion 360-style parametric timeline, a zero-clutter full-screen viewport, **100% mobile/tablet/stylus ergonomics**, **completely isolated self-contained tool workflows**, a **first-class AI API where every command is a programmatic endpoint**, and a **rock-solid parametric core that solves the Topological Naming Problem by design**.

**Companion specifications (part of this architecture):**

| Document | Scope |
| :--- | :--- |
| [docs/TOPOLOGICAL_NAMING.md](./docs/TOPOLOGICAL_NAMING.md) | Persistent naming of faces/edges/vertices, reference resolution, repair UX, TNP test corpus |
| [docs/PARAMETERS_AND_EXPRESSIONS.md](./docs/PARAMETERS_AND_EXPRESSIONS.md) | Variables, math in every input field, units, dependency & cycle rules |
| [docs/DEPENDENCIES_AND_LICENSES.md](./docs/DEPENDENCIES_AND_LICENSES.md) | License policy (open + free for commercial use), approved dependency list, compliance process |

---

## 0. Design Principles (Non-Negotiable)

These rules decide every architectural trade-off. When in doubt, re-read this section.

1. **The document is the truth; geometry is a cache.** The persisted model is a small, human-readable description of *intent* (parameters, sketches, features, references). B-Rep solids and meshes are always re-derivable and are never the source of truth.
2. **Every mutation is a command.** Humans, AI agents, macros, tests, and file migrations all change the document through the same validated, serializable command pipeline. Nothing else can write to the document.
3. **Regeneration is deterministic.** The same document produces the same topology, the same persistent names, and the same reference resolutions on every machine, every browser, every run.
4. **Never silently wrong.** If a reference cannot be resolved with certainty, the feature is flagged (warning or error) and the user/AI is asked. The system never guesses quietly. A visible error beats an invisible wrong fillet.
5. **Name things by how they were made, never by where they sit in an array.** No index-based identity anywhere in the persisted model (see [TOPOLOGICAL_NAMING.md](./docs/TOPOLOGICAL_NAMING.md)).
6. **Headless first.** The entire core (document, expressions, sketch solver, regen, naming, kernel) runs without a UI, in a Web Worker *and* in Node.js. The UI is a client of the core, just like the AI.
7. **One schema, many consumers.** Each command/feature/tool is declared once (Zod schema); TypeScript types, runtime validation, JSON Schema for AI tools, dialog UI, and docs are all generated from it.
8. **Fail locally.** A failing feature turns red and keeps its last good result; it never takes the whole model down.
9. **Open, commercially-free licenses only.** Every dependency must be open source and free for commercial use, under the policy in [DEPENDENCIES_AND_LICENSES.md](./docs/DEPENDENCIES_AND_LICENSES.md).
10. **Measure, then optimize.** Performance budgets (§19) are tracked in CI; no premature cleverness in the core.

---

## 1. Core Architectural Pillars

### 1.1 "Everything is an API Endpoint" (AI & Programmatic Core)
Built from the ground up to be equally controllable by a human (mouse, keyboard, touch, stylus) and an **AI agent** (via Tool Calling, Model Context Protocol [MCP], or WebSocket/PostMessage bridges).

```
                      ┌─────────────────────────────────────────┐
                      │            Human User (UI)              │
                      │   (Mouse, Stylus, Multi-Touch, 'S' Key) │
                      └────────────────────┬────────────────────┘
                                           │
┌─────────────────────────────────┐        │ Dispatch
│         AI Agent / LLM          │        │
│  (MCP Server, Chat, Tool Calls) ├────────┼────────────────────┐
└────────────────┬────────────────┘        │                    │
                 │ Commands / Queries      ▼                    │
                 │               ┌───────────────────┐          │
                 └──────────────►│  Command Registry │◄─────────┘
                                 │  & API Gateway    │  (Replay / Macros / Tests)
                                 └─────────┬─────────┘
                                           │ validated, typed
                        ┌──────────────────┼──────────────────┐
                        ▼                  ▼                  ▼
               ┌─────────────────┐ ┌───────────────┐ ┌────────────────┐
               │ Document Store  │ │ Session Store │ │ Query Service  │
               │ (undoable)      │ │ (camera, sel, │ │ (read-only:    │
               │                 │ │  prefs; not   │ │  model, faces, │
               │                 │ │  undoable)    │ │  measure)      │
               └────────┬────────┘ └───────────────┘ └────────────────┘
                        │ document diff
                        ▼ (Web Worker)
               ┌─────────────────────────────────────────┐
               │ Regen Engine → Naming Layer → Kernel     │
               │ Adapter → SMLib WASM                     │
               └─────────────────────────────────────────┘
```

* **Decoupled Architecture:** The UI is purely a presentation layer. It never directly mutates geometry; it dispatches commands through the central **Command Registry**.
* **Three kinds of endpoints** (an AI cannot act on what it cannot see):
  1. **Commands** mutate the document (undoable): `sketch.addLine`, `feature.extrude`, `param.set`.
  2. **Queries** read the model (no side effects): `model.features()`, `model.faces({ planar: true, facing: "+Z", createdBy: "Extrude1" })`, `sketch.dof()`, `param.list()`.
  3. **Observations** describe the result: `view.snapshot()`, `measure.distance()`, `body.massProperties()`, `regen.diagnostics()`.
* **References, not raw IDs:** Command schemas accept `Ref` objects (see §4.3): a persistent topological name, a sketch entity ID, a datum, or a **semantic selector** such as `{ "select": "edges", "of": { "face": "Extrude1/cap.end" } }`. This keeps AI calls stable across regenerations.
* **Transactions & dry-run:** Any sequence of commands can be grouped into one transaction (one undo step). Every command supports `dryRun: true`, which returns the preview result and diagnostics without committing.
* **Auto-generated Tool Schemas:** Every command's Zod schema is exported as JSON Schema compliant with OpenAI/Anthropic tool-use specs and MCP:
  ```json
  {
    "name": "feature_push_pull",
    "description": "Pushes or pulls one or more planar faces or sketch regions along their normals",
    "parameters": {
      "type": "object",
      "properties": {
        "targets": { "type": "array", "items": { "$ref": "#/$defs/Ref" }, "description": "Faces or sketch regions" },
        "distance": { "$ref": "#/$defs/Expression", "description": "Length expression, e.g. \"20 mm\" or \"wall * 2\"" },
        "snapTo": { "$ref": "#/$defs/Ref", "description": "Optional face/vertex to extrude up to" },
        "operation": { "type": "string", "enum": ["new_body", "join", "cut", "intersect"] },
        "dryRun": { "type": "boolean" }
      },
      "required": ["targets", "distance"]
    }
  }
  ```
* **Same core, everywhere:** The headless core can be driven from the browser, from a Node.js CLI, or from a server-side MCP host using identical commands. Documents created by an AI are ordinary documents.

---

### 1.2 Self-Contained Isolated Tool Architecture (Sandboxed Tool Sequences)

To ensure that **editing or enhancing one tool never breaks other tools**, every tool encapsulates its own workflow sequence, state machine, multi-selection logic, and manipulators. Cross-cutting behaviour (snapping, picking, previews) is provided by **shared, stateless services** so that every tool behaves consistently.

```
┌────────────────────────────────────────────────────────────────────────┐
│                   CAD Tool Sandbox Interface (CADTool)                 │
├────────────────────────────────────────────────────────────────────────┤
│  ┌──────────────────────┐  ┌─────────────────────┐  ┌───────────────┐  │
│  │   Push/Pull Tool     │  │     Fillet Tool     │  │   Line Tool   │  │
│  │      ('Q' Key)       │  │      ('F' Key)      │  │   ('L' Key)   │  │
│  │                      │  │                     │  │               │  │
│  │ • Step Sequence      │  │ • Step Sequence     │  │ • Continuous  │  │
│  │ • Multi-Face Rules   │  │ • Tangent Edge Chain│  │ • Auto-Constr.│  │
│  │ • Opp-Normal Logic   │  │ • Radius Gizmo      │  │ • Guide Lines │  │
│  └──────────┬───────────┘  └──────────┬──────────┘  └───────┬───────┘  │
└─────────────┼─────────────────────────┼─────────────────────┼──────────┘
              ▼                         ▼                     ▼
┌────────────────────────────────────────────────────────────────────────┐
│               Strict ToolContext Facade (Engine Boundary)              │
│  Services (shared, stateless):                                         │
│  • pick(filter)        • snap(point, rules)    • infer.constraints()   │
│  • selection.get()     • preview.set(cmd)      • numericInput(expr)    │
│  • gizmo.showArrow()   • commit(cmd | txn)     • cancel()              │
└────────────────────────────────────────────────────────────────────────┘
```

#### The Push/Pull (`Q`) Tool Sequence Example:
Each tool manages an internal, editable step sequence:
1. **`AWAITING_SELECTION`:**
   - Filters picking to planar faces and sketch regions.
   - Highlights faces on pointer hover (mouse hover or stylus proximity).
   - Supports single-face selection or multi-selection (`Shift` click, stylus multi-tap, or box select).
2. **`OPPOSITE_NORMAL_INFERENCE`:**
   - When multiple faces are selected, the tool computes each face's outward normal.
   - If opposite faces of a body are selected (e.g. $+Z$ and $-Z$, or opposite sides of a cube), dragging positive distance extrudes both faces outward away from each other along their respective normals.
3. **`MANIPULATOR_ACTIVE`:**
   - Spawns a directional pull arrow gizmo at the centroid of the active selection, aligned to the primary face normal.
4. **`DRAGGING_WITH_DYNAMIC_SNAP`:**
   - Pointer drag on the arrow updates the offset distance. Typing at any time opens the expression input (`=` or any digit), e.g. `wall*2 + 1mm`.
   - **Snap-to-geometry:** If the user drags and hovers/taps another solid face, edge, or vertex in the scene, the extrusion distance snaps flush to that target and is stored as an *up-to reference*, not a frozen number.
5. **`DYNAMIC_PREVIEW`:**
   - The regen worker computes a preview on a throw-away branch of the feature cache; the result is shown as a draft mesh without touching the document.
6. **`COMMIT_COMMAND`:**
   - Emits an immutable, serializable command upon pointer release or `Enter`:
     - Push/pull on a **sketch region** → stored as an `Extrude` feature (references stable sketch IDs).
     - Push/pull on a **solid face** → stored as an `OffsetFaces` feature (references persistent face names).
   - Cleanly resets internal state or returns to selection mode.

#### The Mirror Tool Step Sequence Example:
A multi-step modal tool (like Mirror, Revolve, Combine, Split) defines its workflow as an ordered sequence of declarative steps:
1. **Step 1: `select_objects`**
   - Active Pill in Dialog: `Objects (2) ×`
   - Prompt: `"Select bodies, faces, or features to mirror"`
   - Pick Filter: Restricts picking to valid 3D bodies, faces, or timeline features.
   - Multi-selection: Clicking bodies toggles them in the list.
2. **Step 2: `select_plane`**
   - Active Pill in Dialog: `Mirror Plane: Select` → `Mirror Plane: XY Plane ×`
   - Prompt: `"Select a datum plane (XY/XZ/YZ) or planar face"`
   - Pick Filter: Restricts picking exclusively to datum planes and flat faces.
   - Live Preview: Immediately computes and displays a semi-transparent ghost of the reflected geometry.
3. **Step 3: `commit`**
   - Pressing `Enter` or clicking `OK` commits `feature.mirror({ targets, plane, mode })` to the timeline.
   - Pressing `Escape` or clicking `Cancel` discards the preview and exits cleanly.

#### Declarative Tool Step Schema (How Tools Configure Steps):
Instead of scattered imperative code across UI components, every tool exports a structured configuration, with parameters defined by the same Zod schema as its command:
```typescript
export interface ToolStep<TParams> {
  id: string;                      // e.g. "objects", "mirror_plane", "radius"
  label: string;                   // Display title: "Objects", "Mirror Plane"
  prompt: string;                  // Instruction text: "Select bodies to mirror"
  kind: "selection" | "parameter" | "direction" | "confirmation";
  bind: keyof TParams;             // Which command parameter this step fills
  selectionFilter?: SelectionFilter; // "body" | "face" | "edge" | "vertex" | "plane" | "sketchRegion" | ...
  allowMultiple?: boolean;         // Enables "Objects (2) ×" multi-select
  optional?: boolean;
  autoAdvance?: boolean;           // Advance to next step once target is picked
  gizmo?: (params: Partial<TParams>) => GizmoConfig | null;
}

export interface CADToolDefinition<TParams> {
  id: string;                      // e.g. "mirror", "push_pull", "fillet"
  name: string;
  shortcut: string;
  command: CommandDefinition<TParams>; // Zod schema + handler (single source of truth)
  steps: ToolStep<TParams>[];      // Ordered step sequence
  initialParams: Partial<TParams>;
  toCommand: (params: TParams) => Command | Transaction; // Pure function, no side effects
}
```
**Why this is revolutionary for CAD velocity:**
* **Automated Dialog UI:** The floating pill badges, clear `×` buttons, step highlights, status bar instructions, expression inputs, and `Enter`/`Esc` handling are **100% generated by the Tool Runner** from the schema.
* **Easy to Configure & Modify:** Changing a tool from single-select to multi-select or adding an optional step requires editing one property in the tool file.
* **Zero Cross-Tool Leakage:** Modifying the steps of `mirrorTool.ts` cannot break `filletTool.ts` or `moveGizmo.ts`.
* **First-Class AI/MCP Interoperability:** Because steps and parameter types are declared as schemas, an AI agent can query any tool's step pipeline and drive it step-by-step, or skip the tool entirely and call the command in one shot.

#### Isolation Rules:
* **No Cross-Tool Imports:** Tools never import code or state from other tools. Shared behaviour lives in `ToolContext` services.
* **No Shared Mutable State:** Services are stateless or own their state privately; tools cannot reach into each other.
* **No Direct Document Mutation:** Tools only change the model by emitting pure `Command`/`Transaction` objects through `ToolContext.commit`.
* **Zero Global Variables:** All state (e.g., active face refs, drag start offsets, snap targets) is scoped to the tool instance.
* **Consistent Feel:** Snapping, inference, and picking behave identically in every tool because they come from the same services.

#### Sketch tools share one runner

A sketch draw tool is a short definition: the command it emits, and an ordered list of steps. The runner collects one point per step into `draft`. The step on screen is `steps[draft.length]`. Snapping, the sketch plane, endpoint nodes, and curve color come from the shared services (`src/sketch/snaps.ts`, `src/sketch/style.ts`, `src/viewport/EndpointNodes.ts`). A tool file does not own those, and it does not get its own viewport.

Line is two steps, start then end. A 3-point arc is three: start, end, then height. The arc's first two picks use the same length and angle fields as the line. The third pick shows height. The arc file is that step list plus the curve through the three points.

When `draft` is as long as `steps`, the runner emits one command and clears the draft. The mouse and a machine send the same object. `end` may stand in for `length` and `angle`. Every number is an expression. Color, thickness, and the endpoint dots stay in `style.ts`. They are the sketch look, not fields on the call.

```typescript
{
  type: "sketch.addLine",
  version: 1,
  params: {
    sketch: "Sketch1",
    plane: "xy",
    start: [0, 0],
    length: "40 mm",
    angle: "90 deg",
  },
  meta: { source: "ui" }, // or "ai"
}
```

Picking a plane runs `sketch.create` and puts Sketch1 on the timeline. Each finished segment runs `sketch.addLine`. The blue line is that record, solved from its start, length, and angle. Ctrl+Z undoes the last of those commands. The step list and the generated bar are still ahead: the Line bar on screen is still written by hand.

#### The tool bar is generated from named rows

One bar component and one stylesheet draw every tool. A tool does not ship CSS. It names the rows, and a row stays on one line. The author adds a row when a control belongs on the next line, so a busy tool is laid out on purpose.

```typescript
rows: [
  [
    { bind: "length", unit: "mm", focus: true, enter: "commit" },
    { bind: "angle", unit: "deg", enter: "commit" },
  ],
]
```

Field kinds are `number` (with a unit), `check`, `choice`, and `button`. Each `bind` is a key on the command, so the bar writes the same params a machine call would pass.

Keyboard is declared on the cell and is the same for every tool:

* `focus: true` selects that field when the step opens, so typing replaces it. On Line, that field is distance.
* Tab walks the cells in the order they are written, left to right, then the next row. Shift-Tab reverses.
* `enter: "commit"` finishes the step. `enter: "next"` selects the following cell.
* Checks and choices are in that walk. They stay unselected until you tab to them.

A larger tool puts the numbers you type while dragging on the first row, a mode choice on its own row, and checkboxes on their own row. The Line bar in the app is that row written by hand for length and angle. It becomes the first generated row when the runner lands. The arc's height step is the next one.

#### The sketch menu is the tool registry

A sketch tool registers itself when its module loads (`registerSketchTool` in `src/sketch/registry.ts`). The top menu and the keyboard both read that registry. There is no second list to keep in step. Creating the arc tool means the arc file calls `registerSketchTool` with its label, shortcut, section, icon, and `start`. It then appears in the menu. A tool that has not been written is absent. Line is registered from `src/sketch/lineTool.tsx`. Pressing its shortcut runs the same `start` as choosing it in the menu.

The canvas does not show the kernel readout or a workbench link. It shows the design name and one button that opens the design library, above the browser. Search stays on the `S` key.

---

### 1.3 100% Mobile, Tablet & Stylus Architecture (Apple Pencil, S-Pen, Wacom)

The application is engineered from the core to run smoothly on tablets (iPad Pro, iPad Air, Galaxy Tab, Surface) and mobile devices with zero compromises compared to desktop:

#### Pointer Events & Input Disambiguation:
The input pipeline strictly separates **Stylus (`pen`)**, **Finger (`touch`)**, and **Mouse (`mouse`)** via the W3C Pointer Events API:

| Input Type | Direct Action | Camera / Viewport Interaction |
| :--- | :--- | :--- |
| **Stylus (`pen`)** | Sub-pixel drawing, face/edge picking, gizmo dragging, snap inference. | Never orbits; dedicated to CAD precision. |
| **Stylus Hover** | Pre-highlight faces, edges, and snap points before touching the glass. | — |
| **Stylus Barrel Button** | Secondary action / quick radial menu under the stylus tip. | — |
| **1-Finger Touch** | Tap selects. Hold still, then drag, and the marquee follows the finger. With a tool chosen, the finger draws, drags arrows, and marquees the way a mouse does. | An idle drag pans. |
| **2-Finger Touch** | Pinch zooms. | Drag orbits. Two fingers still orbit and pinch while a tool is active. |
| **Mouse (Desktop)** | Left-click: Select / Draw. Middle-drag / Shift+Left: Pan. Right-drag: Orbit. | FreeOrbit navigation with cursor-anchored wheel zoom. |

#### Palm Rejection & Hardware Stylus Integration:
* When a stylus tip touches the glass (`pointerType === 'pen'`), all simultaneous touch contacts (`pointerType === 'touch'`) are automatically rejected from geometry interaction to prevent accidental palm marks.
* Pressure sensitivity (`event.pressure`) and tilt angles (`tiltX`, `tiltY`) are passed to freeform sketching tools.

#### Touch Precision:
* **Input-specific pick radii:** mouse 6 px, pen 8 px, touch 16 px (configurable).
* **Ambiguity resolution:** when several entities are within the pick radius on touch, show a **magnifier loupe** or a small disambiguation picker (face / edge / vertex) rather than guessing.
* **Snap-to-nearest fallback** for edges and vertices on touch.

#### Mobile / Tablet Ergonomics:
* **Zero Wasted Screen Real-Estate:** No bulky desktop ribbons or static headers. The 3D viewport occupies 100% of the display.
* **48px Minimum Touch Targets:** All buttons, gizmos, and ViewCube controls are sized for comfortable finger and stylus tapping with generous invisible hit areas.
* **Viewport Boundary Protection:** CSS `overscroll-behavior: none` on the page, and `touch-action: none` on the viewport, prevent accidental page refresh, bounce, or swipe-back navigation on iOS Safari and Chrome Android.
* **Floating Contextual HUD & Thumb Zones:** Tools surface compact, floating circular or pill-shaped HUDs positioned near the working area or thumb zone.
* **Virtual Numeric Keypad with Expressions:** When a physical keyboard is not attached, tapping a dimension badge opens a compact floating keypad with `+ − × ÷ ( )`, unit keys (`mm`, `in`, `°`), and a parameter picker, or a drag-scrubber for quick values.

---

### 1.4 Zero-Clutter Viewport & Velocity-Driven UX

* **No Wasted Header Space:** No software title bars, no kernel readouts, and no workbench link. The top control is the sketch-tool menu. Above the browser sits the design name, with one button that opens the design library. A floating browser sits at the upper left and lists sketches and bodies. One click highlights that sketch. A double click opens it. Search stays on the `S` key.
* **Timeline:** A compact bar along the bottom. Each feature is a square icon. A playhead drags along the bar and rolls the model back, the way Fusion's timeline does. Hovering an icon highlights that feature's geometry.
* **Command-Driven Velocity (`S`-Key Spotlight / Quick-Tap Action):**
  * Pressing `S` (or tapping the quick-action button on mobile) opens an instant, fuzzy-matched command palette at the cursor/stylus tip. The palette lists the same commands exposed to AI.
* **Continuous Tool Repetition:**
  * Sketch and modeling tools run in continuous mode (auto-repeating until dismissed), eliminating repetitive toolbar trips.
* **Viewport Aesthetics:**
  * Clean matte charcoal background (`#101114`), warm cream text (`#ebe6df`), and amber focus highlights (`#f3dca2`).
  * No background grid in 3D; crisp, anti-aliased geometry with true **Z-Up** orientation. An optional sketch grid (off by default) is available inside sketch mode only.

---

## 2. System Layers

```mermaid
flowchart TB
  subgraph Main["Main Thread"]
    UI["React UI + Tool Runner"]
    Input["Input Pipeline (Pointer Events)"]
    Viewport["Three.js Viewport (Z-up)"]
    CmdBus["Command Registry + Validation (Zod)"]
    DocStore["Document Store (Zustand + Immer patches)"]
    SessStore["Session Store (camera, selection, prefs)"]
    SketchLive["Live Sketch Solver (interactive drag)"]
  end
  subgraph Worker["Geometry Worker"]
    Regen["Regen Engine (DAG, cache, statuses)"]
    Expr["Expression Evaluator"]
    SketchSolve["Sketch Solver (deterministic re-solve)"]
    Naming["Naming Layer (persistent names + resolver)"]
    Adapter["Kernel Adapter (only module that imports SMLib)"]
    SMLib["SMLib WASM (@classcad/smlibwasm)"]
    Tess["Tessellator (face/edge ID buffers)"]
  end
  Input --> UI --> CmdBus --> DocStore
  DocStore -- "document diff" --> Regen
  Regen --> Expr
  Regen --> SketchSolve
  Regen --> Naming --> Adapter --> SMLib
  Regen --> Tess -- "transferable buffers + name tables" --> Viewport
  UI --> SketchLive
```

| Layer | Owns | Must never |
| :--- | :--- | :--- |
| UI / Tools | Interaction state, previews requests | Mutate the document directly; import SMLib |
| Command Registry | Validation, transactions, undo stack | Contain geometry logic |
| Document Store | The persisted model (intent only) | Hold B-Rep handles or meshes |
| Regen Engine | Feature evaluation order, caching, statuses | Read UI state |
| Naming Layer | Persistent names, reference resolution | Use kernel indices as identity |
| Kernel Adapter | All SMLib calls, memory ownership, history maps | Leak kernel types outside the worker |

---

## 3. Technical Stack Specification

All dependencies must comply with the license policy in [DEPENDENCIES_AND_LICENSES.md](./docs/DEPENDENCIES_AND_LICENSES.md).

| Component | Choice | License | Rationale |
| :--- | :--- | :--- | :--- |
| **B-Rep Solid Kernel** | **NVIDIA SMLib** via **Kernos (`@classcad/smlibwasm`)** | SMLib: Apache-2.0 · wrapper: MIT · Lato: OFL-1.1 | Decades-proven NURBS B-Rep kernel: exact surfaces, Booleans, G2 fillets, shell, sweeps, healing, STEP I/O, plus Kernos Forge analytic vertex/edge ops. Wrapped behind our own `KernelAdapter` (§9). |
| **Graphics Engine** | **Three.js** (configured Z-up) + **three-mesh-bvh** | MIT · MIT | Lightweight WebGL rendering with procedural PBR materials. We consume kernel tessellation directly; we do **not** use `@classcad/smlibpy-three`. |
| **2D Constraint Solver** | **PlaneGCS** (`@salusoft89/planegcs`) behind a `SketchSolver` interface | LGPL-2.1-or-later (conditional tier; isolated module) | FreeCAD's battle-tested solver. Shipped as a separate, unmodified, replaceable WASM chunk (`vite.config.ts`). |
| **2D Clipping & Mesh Ops** | **clipper-lib** · **manifold-3d** · **opentype.js** | BSL-1.0 · Apache-2.0 · MIT | 2D sketch offsets/loops, watertight 3D print mesh booleans, and glyph contours for 2D/3D wrapped text. |
| **Physics Simulation** | **Rapier3D** (`@dimforge/rapier3d-compat`) | Apache-2.0 | Interactive multi-body fit-test simulator (`Simulate` tool) with gravity, pinning, welds, contact telemetry, and audio. |
| **Schemas & Validation** | **Zod** | MIT | Single source of truth → TS types, runtime validation, and AI tool schemas. |
| **Expressions & Units** | **In-house** parser/evaluator | Apache-2.0 (ours) | Deterministic, safe (no `eval`), unit-aware, ID-based references. See [PARAMETERS_AND_EXPRESSIONS.md](./docs/PARAMETERS_AND_EXPRESSIONS.md). |
| **Worker RPC** | **Comlink** | Apache-2.0 | Typed, minimal RPC over `postMessage` with transferables, plus optional LAN Remote Compute over WebSocket. |
| **Build & Tooling** | **Vite + TypeScript** | MIT · Apache-2.0 | Sub-second dev server, native WASM and Worker support. |
| **UI Framework** | **React 19 + `cssVar()` design-token theming** | MIT | Zero-runtime-overhead themed floating HUDs, light/dark modes, and customizable toolbars (`src/ui/theme.ts`). |
| **State Management** | **Zustand + Immer** | MIT · MIT | Lightweight reactive store; Immer patches power undo/redo and document diffs. |
| **Input Pipeline** | **W3C Pointer Events (Level 3)** | Web standard | Unified stylus (Apple Pencil / S-Pen barrel button), multi-touch, and mouse. |
| **Threading** | **Dedicated Geometry Worker + Optional LAN Host Compute** | — | Kernel, regen, naming, and tessellation off the main thread for 60/120 FPS UI. |
| **Testing** | **Vitest** (300+ test suites / 1,800+ tests) | MIT | Unit, kernel conformance, sketch solver, and real-world Fusion 360 timeline regression tests. |
| **Platform Target** | **Browser-First + Local Self-Hosted Launchers** | Apache-2.0 | 100% client-side in OPFS; instant web launch (`mycad.space`) or one-click local launchers with LAN broadcast. |

---

## 4. Document Model

### 4.1 Identity Rules
* Every persisted object has a **stable ID**: a type prefix plus a 128-bit random value, e.g. `feat_01HZ…`, `skt_…`, `ent_…`, `con_…`, `prm_…`, `body_…`, `dat_…`.
* IDs are **never reused**, **never derived from array position**, and **never change** when an object is edited, renamed, or reordered.
* Display names (`Extrude1`, `width`) are separate from IDs and freely renamable. Renaming never breaks references because references point at IDs.
* Deleting and recreating something produces a **new** ID. That is correct behaviour; the naming layer offers a signature-based rebind with a warning (see TNP spec).

### 4.2 Schema (abridged)
```typescript
interface DocumentModel {
  formatVersion: number;                 // Schema version; see §16 migrations
  id: string;
  name: string;
  units: { length: "mm" | "cm" | "m" | "in" | "ft"; angle: "deg" | "rad" }; // display/default input units
  tolerances: ToleranceSettings;          // §5
  parameters: Record<ParamId, Parameter>; // §6
  datums: Record<DatumId, DatumFeature>;  // Origin planes/axes/point are built-in datums
  features: FeatureNode[];                // Timeline order (a valid topological order of the DAG)
  rollbackIndex: number | null;           // Timeline marker
  bodies: Record<BodyId, BodyMeta>;       // Names, colors, visibility, material
  appearance?: AppearanceSettings;
  metadata: { createdWith: string; created: string; modified: string };
}

interface FeatureNode<P = unknown> {
  id: FeatureId;
  type: FeatureType;                      // "sketch" | "extrude" | "revolve" | "fillet" | ...
  typeVersion: number;                    // Per-feature schema version (independent migrations)
  name: string;
  suppressed: boolean;
  params: P;                              // Typed per feature; numbers are Expressions
  refs: Record<string, Ref | Ref[]>;      // Explicit dependencies → DAG is computable
  outputs?: { bodies: BodyId[] };         // Declared body outputs (stable body identity)
  lastResolved?: ResolvedRefSnapshot;     // What refs matched last time (for repair UX); derived, optional
}

type Ref =
  | { kind: "datum"; id: DatumId }                                    // XY, XZ, YZ, Origin, user datums
  | { kind: "feature"; id: FeatureId }                                // Whole feature output
  | { kind: "body"; id: BodyId }
  | { kind: "sketchEntity"; sketch: FeatureId; entity: EntityId }     // Stable, owned by us
  | { kind: "sketchRegion"; sketch: FeatureId; region: RegionName }   // Named by its boundary (TNP spec §5)
  | { kind: "topo"; name: TopoName; signature: GeomSignature; policy: SplitPolicy } // B-Rep face/edge/vertex
  | { kind: "query"; selector: SemanticSelector };                    // Re-evaluated each regen

interface Expression { expr: string; unit: UnitKind }                 // e.g. { expr: "{prm_a1}*2 + 3mm", unit: "length" }
```

### 4.3 The Dependency Graph (DAG)
* The DAG is **computed**, not stored: edges come from `refs` (feature → feature) and from parameter references inside `Expression`s (feature → parameter → parameter).
* **Timeline order** is the user-visible order and must always be a valid topological order of the DAG.
* **Reorder validation:** moving a feature above something it depends on is rejected with an explanation ("Fillet1 uses an edge created by Extrude2").
* **Rollback:** features after `rollbackIndex` are not evaluated; new features insert at the marker.
* **Suppression:** a suppressed feature passes its input through unchanged; dependents that reference *its* outputs get an error status (not a crash).

### 4.4 Bodies, Parts & Assemblies
* A document is a **multi-body part** in v1. Each body has a stable `BodyId` created by the feature that first produces it; Booleans with `join/cut/intersect` keep the **target** body's ID.
* **Assemblies (post-v1)** will reference `{ documentId, version, bodyId }` from other documents. Body IDs and persistent names are designed to be globally addressable now, so assemblies need no redesign later.

### 4.5 Construction Geometry (Datums)
Datums are features and are the **most stable references** in the system. Users (and AI) are encouraged to reference them instead of model faces.
* Built-in: Origin point, X/Y/Z axes, XY/XZ/YZ planes.
* User datums: offset plane, plane at angle, plane through 3 points, midplane, plane tangent to face, axis through 2 points / edge / cylinder axis, point at vertex / on edge / intersection.

---

## 5. Units, Tolerances & Numerical Robustness

### 5.1 Units
* **Internal units are fixed:** length in **millimetres**, angles in **radians**, stored as IEEE-754 doubles. Display units are a preference only.
* Every numeric input is a unit-aware **Expression** (§6). `1in + 5mm` is valid; a bare number takes the document's default unit for that field.
* Conversions happen only at the edges (input parsing, display, file import/export).

### 5.2 Tolerance Settings
Stored per document (with safe defaults) so results are reproducible:

| Tolerance | Default | Used for |
| :--- | :--- | :--- |
| `linear` (kernel modelling tolerance) | 1e-6 mm *(confirm against SMLib defaults in P0)* | Kernel coincidence; Booleans; validity checks |
| `angular` | 1e-10 rad *(confirm in P0)* | Parallel/perpendicular/tangent tests in kernel and naming |
| `sketchSolve` | 1e-10 (residual) | PlaneGCS convergence |
| `sketchCoincidence` | 1e-6 mm | Treating sketch points as coincident, region building |
| `signatureQuantum` | 1e-4 mm / 1e-6 rad | Quantizing geometric signatures so tiny float noise never changes resolution |
| `tessellation.chordal` | min(0.01 mm, 0.0005 × bbox diagonal) | Display meshes |
| `tessellation.angular` | 0.5° (display), configurable for export | Display/export meshes |
| `pick` (screen space) | mouse 6 px · pen 8 px · touch 16 px | Picking (session preference, not stored in doc) |

### 5.3 Robustness Rules
* **No `==` on floats** in core code: use the tolerance helpers (`eqLen`, `eqAng`, `isParallel`, …) from one module.
* **Model envelope:** supported feature size 1e-3 mm to 1e5 mm (100 m) extents. Documents outside the envelope get a warning.
* **Display vs stored precision:** values are stored at full precision; rounding happens only in display (configurable decimal places).
* **Cross-platform determinism:** JavaScript `Math.sin`/`Math.cos` etc. are not guaranteed identical across engines. Any computation that affects **naming, ordering, or reference resolution** either runs in WASM or compares quantized values (`signatureQuantum`) so engine differences cannot change results. WASM is built without relaxed-SIMD.
* **Kernel validity:** after every feature in debug/test builds (and on import always), the adapter runs the kernel's `check()`; invalid results become feature errors with the kernel's diagnostic.

---

## 6. Parameters, Variables & Expressions (Summary)

Full specification: [docs/PARAMETERS_AND_EXPRESSIONS.md](./docs/PARAMETERS_AND_EXPRESSIONS.md).

* **Every numeric input everywhere** (dialogs, gizmo badges, sketch dimensions, numpad, AI commands) accepts an expression: `50`, `50 mm`, `width/2 - 3mm`, `max(wall, 1.2mm)`, `30deg`, `2 * pi * r`.
* **User parameters** live in a parameter table (name, expression, unit, comment, favorite, "used by").
* **Sketch dimensions are parameters** too (`d1`, `d2`, …), renamable and referenceable (`height = d3 * 2`).
* **Feature parameters are referenceable** by `FeatureName.param` (e.g. `Extrude1.distance`).
* **Stored by ID, displayed by name:** expressions are persisted with stable IDs (`{prm_…}`) and rendered with current names, so renaming never breaks anything.
* **Dimensional analysis:** `length + angle` is an error; `length * length` is an area; results must match the field's unit kind.
* **Cycles are detected** in the unified parameter/feature graph and reported with the full cycle path.
* **Safe and deterministic:** in-house Pratt parser and evaluator; no `eval`, no `Function`, no access to globals.

---

## 7. Command System, Transactions & Undo

### 7.1 Command Shape
```typescript
interface Command<P = unknown> {
  type: string;          // "feature.extrude", "sketch.addLine", "param.set"
  version: number;       // Command schema version
  params: P;             // Validated by the command's Zod schema
  meta?: { source: "ui" | "ai" | "macro" | "migration" | "test"; label?: string };
}
interface Transaction { label: string; commands: Command[] } // Atomic: all or nothing
```

### 7.2 Document vs Session Commands
| Kind | Examples | Undoable | Persisted |
| :--- | :--- | :--- | :--- |
| **Document** | add/edit/delete feature, sketch edits, parameter changes, reorder, suppress | ✅ | ✅ |
| **Session** | camera, selection, visibility toggles (view-only), preferences, tool state | ❌ | Prefs only |

Orbiting the camera never creates an undo step.

### 7.3 Undo/Redo
* Implemented with **Immer patches** (forward + inverse) on the document only. Never snapshot B-Rep.
* **Nested undo scopes:** inside sketch edit mode, undo steps through individual sketch edits; exiting the sketch collapses them into one timeline transaction (with "undo into sketch" available).
* AI transactions are one undo step each and labelled ("AI: add 4 mounting holes").

### 7.4 Command Journal
* The journal class exists in OPFS (append-only JSONL) but is **not installed in v1**. The design library writes the whole document after every command (§16.1), which already provides crash recovery; one journal shared across designs would replay one design's commands onto another.
* It returns per-design when replay, debugging, or collaboration needs it.

---

## 8. Regeneration Engine (Geometry Worker)

### 8.1 Ownership
The Geometry Worker **owns the evaluated model**: kernel shapes, persistent-name tables, caches, and tessellation. The main thread sends **document diffs**; the worker returns **meshes, name tables, statuses, and diagnostics**.

### 8.2 Incremental Regeneration
* Each feature's evaluated output is cached under a **cache key** = hash(feature type + typeVersion + evaluated params + resolved input names/hashes + tolerance settings + kernel version).
* A change invalidates only the changed feature and its DAG descendants. Changing feature 12 of 40 re-evaluates 12–40 at most, and skips any descendant whose key is unchanged.
* Expressions are evaluated first (parameter graph), then features in timeline order.

### 8.3 Feature Status & Failure Model
| Status | Meaning | Display |
| :--- | :--- | :--- |
| `ok` | Evaluated, all refs resolved exactly | Normal |
| `warning` | Evaluated, but a ref was **repaired** (split/fallback) and needs confirmation, or a non-fatal kernel note | Yellow |
| `error` | Could not evaluate (unresolved ref, kernel failure, invalid expression) | Red; last good output shown as ghost |
| `suppressed` / `rolledBack` | Not evaluated by user choice | Greyed |

* A failed feature passes its **input** through, so downstream features still try to evaluate.
* Errors carry machine-readable codes + human messages + fix hints (e.g. "Fillet radius 6 mm too large; max that fits here is 4.2 mm"), suitable for both UI and AI.

### 8.4 Previews
Tool previews run the same engine on a **throw-away branch** of the cache (copy-on-write); they are discarded on cancel and promoted on commit when the inputs match.

### 8.5 Cancellation & Stale Results
* Every regen request carries a generation number; stale results are dropped.
* Kernel calls are synchronous inside WASM and cannot be interrupted mid-call. Long operations run with timeouts; on timeout the worker is terminated, restarted, and rebuilt from the document (optionally from persisted checkpoints, §16).

### 8.6 Memory Management
* WASM objects require **explicit ownership**: the adapter frees kernel handles deterministically (cache eviction, worker reset). `FinalizationRegistry` is only a safety net.
* LRU eviction of cached shapes with a memory budget (§19), tuned for iPad Safari.

### 8.7 Tessellation & Transfer
* Per-face triangle ranges and per-edge polylines, each tagged with its **persistent name ID** (via a name table), sent as transferable `ArrayBuffer`s (zero-copy).
* Picking maps triangles/segments back to persistent names, never to kernel indices.

---

## 9. Kernel Adapter (SMLib)

### 9.1 Contract
The adapter is the **only** module that imports `@classcad/smlibwasm`. Everything above it uses our own types.

```typescript
interface KernelAdapter {
  version(): string;
  // Every modelling operation returns geometry AND history
  extrude(input: ExtrudeInput): OpResult;
  revolve(input: RevolveInput): OpResult;
  boolean(input: BooleanInput): OpResult;
  fillet(input: FilletInput): OpResult;
  // ... chamfer, shell, draft, sweep, loft, offsetFaces, mirror, pattern, split
  tessellate(shape: ShapeHandle, tol: TessTolerance): MeshData;
  check(shape: ShapeHandle): ValidityReport;
  release(handle: ShapeHandle): void;
}

interface OpResult {
  shape: ShapeHandle;
  history: {
    generated: Map<SubShapeKey, SubShapeKey[]>; // input entity → new faces/edges it created
    modified:  Map<SubShapeKey, SubShapeKey[]>; // input face → resulting face(s) (1 = kept, >1 = split)
    deleted:   Set<SubShapeKey>;
  };
  diagnostics: Diagnostic[];
}
```

### 9.2 History Acquisition Strategy
The naming layer **requires** history for every operation. The adapter obtains it from (in order of preference):
1. **Kernel attribute propagation:** SMLib/smlibwasm support named faces; we attach our persistent name to each face as a kernel attribute and read it back after the operation (if attributes survive the op).
2. **Explicit kernel history** (e.g. `derived_from()` / `new()` selectors exposed by smlibwasm).
3. **Geometric correspondence** (our own, kernel-independent): match output faces to input faces by underlying surface identity + overlap. Always computed in test builds as a cross-check of 1 and 2.

If the wrapper does not expose enough, we **build our own Emscripten bindings** directly from NVIDIA's `usd-brep` SMLib source (Apache-2.0). That is the documented fallback, decided in Phase 0.

### 9.3 Conventions
* **Z-up, millimetres, radians** at the adapter boundary. Three.js is configured Z-up (`Object3D.DEFAULT_UP = (0,0,1)`) so no axis conversion exists anywhere.
* Kernel versions are **pinned**; upgrading requires the kernel conformance suite (§20) to pass.

---

## 10. 2D Sketch Engine

The sketcher is the foundation of both usability *and* topological naming: its stable entity IDs are the root of most persistent names.

### 10.1 Data Model
```typescript
interface SketchFeature {
  id: FeatureId;
  placement: { plane: Ref; xAxis?: Ref; origin?: Ref; flip?: boolean }; // Deterministic frame (see TNP spec §7)
  entities: Record<EntityId, SketchEntity>;     // point, line, arc, circle, ellipse, elliptical arc, bspline, text
  constraints: Record<ConstraintId, SketchConstraint>;
  dimensions: Record<ConstraintId, SketchDimension>; // { expr: Expression, driving: boolean, paramName: "d1" }
  external: Record<EntityId, { source: Ref; mode: "project" | "intersect" }>; // projected 3D geometry
  solved: Record<EntityId, Float64Array>;       // Last solved coordinates (warm start; deterministic re-solve)
  lineage: Record<EntityId, { parent: EntityId; op: LineageOp; part: string }>; // split/trim history
}
```
* Each entity has `construction: boolean`. Construction geometry never forms regions.
* **Solved state is persisted.** Re-solves start from the last solved coordinates, which prevents "solution flipping" (an arc suddenly bending the other way) and makes regen deterministic.
* Orientation-sensitive constraints (tangent direction, angle sense, point-on-side) store the **chosen branch** explicitly.

### 10.2 Solver
* `SketchSolver` interface, implemented by **PlaneGCS** (DogLeg / LM / BFGS / SQP). PlaneGCS is a separately loaded, unmodified, replaceable module (license tier "conditional", see licenses doc).
* **Two call sites, same module:** the main thread runs the solver live during drags (sub-millisecond, 120 Hz); the worker re-solves deterministically during regen from the persisted warm start.
* **DOF & diagnostics:** rank/QR analysis colours entities: under-constrained (blue), fully constrained (black), over-constrained/conflicting (red). Conflicts list the **minimal set of conflicting constraints** with one-click removal; redundant constraints are flagged separately.
* **Interactive dragging:** temporary constraints pull the dragged point toward the cursor without reducing DOF; minimal-movement solving keeps unrelated geometry still.

### 10.3 Entities, Constraints & Dimensions
* **Entities:** Points, Lines, Arcs (3 types of creation), Circles, Ellipses, Elliptical arcs, B-Splines (control-point and fit-point), Slots, Polygons, Text (exact outlines), Construction variants.
* **Geometric constraints:** Coincident, Midpoint, Point-on-Curve, Horizontal, Vertical, Parallel, Perpendicular, Tangent (line-arc, arc-arc, G2 for splines), Concentric, Collinear, Equal (length/radius), Symmetric, Fix/Lock, Block (rigid group).
* **Dimensions:** Distance (point-point, point-line, line-line, circle-circle), Horizontal/Vertical distance, Angle, Radius, Diameter, Arc length. **Driving** (`driving: true`, an expression) or **reference** (`driving: false`, measured value readable by expressions).
* **Auto-constraint inference** while drawing (horizontal/vertical, coincident, tangent, perpendicular, on-curve, equal) via the shared `infer` service, with visual hints and modifier key to suppress.

### 10.4 Editing Operations & ID Lineage Rules
Every edit op has a defined effect on IDs, so downstream references survive edits:

| Operation | ID rule |
| :--- | :--- |
| Change dimension / drag | IDs unchanged |
| Split at point | Parent `ent_A` → children `ent_A.1`, `ent_A.2` (lineage recorded; ordered along parent direction) |
| Trim | Kept portion(s) retain `ent_A` if one piece remains; otherwise split rule |
| Extend | ID unchanged |
| Sketch fillet / chamfer | Original lines keep IDs; new arc/line gets new ID with lineage `fillet(ent_A, ent_B)` |
| Offset | New entities with lineage `offset(ent_A)` |
| Mirror / pattern in sketch | New entities with lineage `mirror(ent_A)` / `pattern(ent_A, i)` |
| Toggle construction | ID unchanged |
| Copy / paste | New IDs (lineage `copy(ent_A)` for convenience, not identity) |
| Delete + redraw | New ID (naming layer may offer signature rebind with warning) |

### 10.5 Regions (Profiles)
* Profiles are computed as a **planar arrangement**: all non-construction curves are intersected and split into segments, and every bounded face of the arrangement is a selectable **region** (just like Fusion). Overlapping circles, a line across a rectangle, and nested loops all work.
* **Regions are named by their boundary**, not by index: segment names are `entityId[startNeighbor→endNeighbor]`, and a region name is the canonical cycle of its segment names (outer loop + inner loops). See [TOPOLOGICAL_NAMING.md §5](./docs/TOPOLOGICAL_NAMING.md).

### 10.6 Placement & External Geometry
* Sketches attach to datum planes or planar faces (`Ref`). The sketch frame is computed by a deterministic rule (explicit x-axis ref, else derived from the face's persistent origin, else global axes), **never** from the kernel's surface parameterization, which can flip between regens.
* **Project / Include** 3D edges and vertices, and **Intersect** a body with the sketch plane. These are external entities backed by topo refs and are the first consumers of the naming system.
* **Import:** DXF/SVG into a sketch; image underlay with two-point calibration.

---

## 11. Topological Naming (Summary)

Full specification: [docs/TOPOLOGICAL_NAMING.md](./docs/TOPOLOGICAL_NAMING.md). Key commitments:

1. **Generative names:** every face is named from *what generated it* (feature ID + role + source sketch segment/entity or parent face). Edges are named by their adjacent faces; vertices by their incident faces. No kernel index is ever persisted.
2. **Names propagate through every operation** using the kernel adapter's history (generated/modified/deleted).
3. **Splits and merges are explicit** in the name (`#split(...)`, `+merge(...)`), so a reference to a face that was split can be resolved deliberately according to the feature's **split policy**.
4. **References carry a name + a geometric signature + a policy.** The resolver uses exact name → lineage/split policy → scored geometric fallback (warning) → error with ghost and one-click re-pick. **Never a silent guess.**
5. **Intent references** (datums, sketch entities, semantic selectors like "edges of Extrude1's end cap") are first-class and preferred.
6. **Deterministic and tested:** a TNP torture corpus plus parameter fuzzing runs in CI on every change.

---

## 12. Feature Catalogue (v1)

| Category | Features |
| :--- | :--- |
| Construction | Datum plane / axis / point (all variants in §4.5) |
| Sketch | Sketch (with all §10 capabilities) |
| Create | Extrude (blind, symmetric, to-face, through-all, two-sided, taper), Revolve, Sweep, Loft, Push/Pull (→ Extrude or OffsetFaces) |
| Modify | Fillet (constant, variable, G2), Chamfer (distance, two-distance, angle), Shell, Draft, OffsetFaces / MoveFaces, Split body, Hole (simple, counterbore, countersink, from sketch points) |
| Combine | Boolean (join, cut, intersect), with keep-tool option |
| Pattern | Mirror, Linear pattern, Circular pattern (features, bodies, or faces) |
| Import | Imported body (STEP/IGES/STL), with signature-based naming |
| Inspect (non-feature) | Measure, mass properties, section view, draft analysis, interference |

Every feature declares: its Zod schema, its refs, its **naming rules** (in the TNP spec), its error codes, and its tests.

---

## 13. Selection & Picking

* **Selection identity is a persistent name**, never a triangle or kernel index. Selections therefore **survive regeneration** (edit a dimension and the selected face stays selected).
* Picking: BVH raycast (three-mesh-bvh) over tessellation → face/edge/vertex name via name table. Edges and vertices get screen-space priority over faces within the pick radius.
* **Selection filters** (body, face, edge, vertex, sketch entity, region, datum, feature) are set by the active tool step or by the user.
* Pre-selection highlighting on hover/stylus proximity; box/lasso selection; tangent-chain and loop expansion.
* At pick time, if the chosen entity has a **weak name** (ambiguous identity, see TNP spec), the UI hints at a more stable alternative (e.g. "reference the XY plane instead").

---

## 14. Rendering & Viewport

* Three.js, Z-up, matte theme from §1.4; per-face colours/materials; silhouette and crease edges; hidden-line and x-ray modes.
* Section view (clipping planes with capped sections), measurement overlays, dimension badges, ghosting of failed features' last good output.
* ViewCube (45° chamfered) and named views; perspective/orthographic toggle.
* Rendering never blocks on the worker: the last mesh stays on screen until the new one arrives.

---

## 15. AI & Automation API

* **Single registry** for commands, queries, and observations; each exported as JSON Schema with descriptions and examples generated from Zod.
* **Semantic selector grammar** (also usable by humans in the command palette), e.g. `faces(createdBy: Extrude1, role: cap.end)`, `edges(of: faces(planar, facing: +Z), convex)`. Selectors can be stored as `Ref.query` (re-evaluated each regen) or **frozen** into concrete topo refs at commit time.
* **Feedback loop for agents:** each command returns status, new/changed feature IDs, diagnostics, and (optionally) a snapshot, so an agent can verify its work.
* **Bridges:** in-page `postMessage` API, WebSocket bridge for desktop agents, and an MCP server (browser bridge or headless Node core).
* **Safety:** AI goes through the same validation and undo as humans; AI transactions are labelled; a per-session permission switch can make AI changes "propose only" (preview, then the user accepts).

---

## 16. Persistence, File Format & Offline

* **Native format `.krno` (also reads legacy `.gcad`):** canonical JSON (stable key order, 2-space indent, one feature per block) for clean Git diffs. Cached SMLib `.smb` checkpoints and thumbnails live alongside documents in OPFS for fast opening and are always optional and discardable.
* **Versioning:** `formatVersion` at the document level and `typeVersion` per feature/command. Migrations are pure functions `vN → vN+1`, each with fixture tests. Unknown fields are preserved on round-trip.
* **Local storage:** OPFS (Origin Private File System) for documents, assets, print beds, autosave, and B-Rep checkpoints; `localStorage`/IndexedDB for lightweight session preferences.
* **Crash recovery:** every document change writes back to OPFS automatically after a short trailing delay.

### 16.1 Design library (local-first)

Saving is the default, not an action. There is no account, no cloud sync, and no save
button to forget in open-source Kerno. Every document change is written to its design entry after a short
trailing delay; `Ctrl+S`/`Cmd+S` only skips the wait and refreshes the thumbnail.

Storage is OPFS, under `designs/`:

| Path | Contents |
| :--- | :--- |
| `index.json` | design id, display name, created/modified, camera, thumbnail flag, active id |
| `<docId>.krno` | the document — the source of truth for that design (legacy `.gcad` files are read seamlessly) |
| `<docId>.png` | 720 px viewport thumbnail, rewritten when the view settles |

* **Names are display-only and unique** in the library (`Untitled`, `Untitled 2`, …).
  Renaming is the `doc.rename` command, so it is undoable, and no reference is keyed by it.
  A design still called Untitled asks for a name on the first save.
* **The camera belongs to the design.** It is written to localStorage while orbiting and
  folded into the index on save, so a design reopens on the view it was left on.
* **The sketch belongs to the design too.** A design left inside a sketch reopens inside
  that sketch, with the sketch grid, instead of dropping back to the model.
* **Thumbnails** come from one extra render into a 720 px render target. The picture keeps
  the orbit direction but frames the visible geometry, so a 40 mm sketch does not
  photograph as a speck; the sketch grid is kept when it is showing, and tool gizmos are
  hidden. The main drawing buffer is never read, so `preserveDrawingBuffer` stays off and
  no per-frame cost is added. Line widths are pointed at the picture for that one render,
  because a screen-space line width set for the full canvas nearly vanishes at 720 px.
  The target is sRGB, because a render target defaults to linear and the same pixels
  otherwise come out far darker than the viewport.
* **Copy and delete** live on each card. A copy is named `Name (copy)` and keeps the
  source's view and picture. Deleting asks next to the card that was clicked, in a themed
  popover, not a browser dialog.
* **The browser steps aside** while the drawer is open, so both can be used side by side on
  a wide screen. Below roughly 380 px of remaining width the drawer covers it instead of
  pushing it off.
* **A failed write is visible.** The save mark next to the name turns red and stays red;
  a write never fails silently.
* **Backing the library up to disk** (a folder of `.gcad` files plus thumbnails) is
  designed for but not built. Storage stays plain files so it needs no new format and
  no dependency.

The older single-slot autosave (`gcad-autosave.gcad`, `localStorage` snapshot) is adopted
into the library on first run and then retired.

---

## 17. File Formats & Interoperability

| Format | Direction | Notes |
| :--- | :--- | :--- |
| `.krno` / `.gcad` (JSON) | Read/Write (`.krno`), Read (`.gcad`) | Native parametric format |
| STEP (AP203/AP214/AP242) | Read/Write | Exact B-Rep via SMLib; names and colours preserved. *License of the STEP translator inside the wrapper to be verified in P0.* |
| IGES | Read | Solids and trimmed surfaces, stitched |
| STL, OBJ, glTF/GLB, 3MF | Write (STL also read) | 3D printing and rendering; export tessellation tolerance configurable |
| DXF, SVG | Read (into sketches) / Write (sketches, sections, flat views) | Laser cutting, CNC, documentation |
| USD (usd-brep `BrepArray`) | Read/Write (post-v1) | Omniverse interop |

**Imported bodies** have no feature history; their faces get signature-based names (`import(fileHash)/face{signature}`) and re-importing an updated file re-binds references by signature with warnings.

---

## 18. Error Handling & Diagnostics

* Typed error codes for every failure class (expression, constraint, reference, kernel, import, IO), each with a human message, a fix hint, and structured data for AI.
* A diagnostics panel lists all warnings/errors with "jump to feature", "re-pick reference", and "show ghost".
* Debug builds can dump a **repro bundle** (document + journal + kernel version + platform) for bug reports.

---

## 19. Performance Budgets (tracked in CI)

| Metric | Budget |
| :--- | :--- |
| Sketch drag solve (typical sketch, ≤ 200 entities) | < 2 ms per frame |
| Sketch drag solve (large sketch, ≤ 1,000 entities) | < 8 ms per frame |
| Single feature regen (typical extrude/fillet) | < 100 ms |
| Full regen, 50-feature reference model | < 3 s desktop, < 6 s iPad |
| Initial download (app + kernel + solver, brotli) | < 5 MB |
| Time to interactive (cached PWA) | < 1.5 s |
| Worker memory, 50-feature model | < 1 GB (iPad Safari safety margin) |
| Viewport | 60 FPS sustained, 120 FPS on ProMotion devices during camera moves |

---

## 20. Testing & Quality Strategy

| Layer | Tests |
| :--- | :--- |
| Expressions | Parser/evaluator unit tests, unit algebra, cycle detection, property-based fuzzing (fast-check) |
| Sketch | Constraint unit tests, DOF tests, lineage rule tests, region arrangement tests, warm-start stability tests (no flips under parameter sweeps) |
| Kernel adapter | **Kernel conformance suite**: every op's geometry and history maps verified, run on every SMLib/wrapper upgrade |
| Naming | **TNP torture corpus** (see TNP spec §10), parameter fuzzing, determinism (regen twice, browser vs Node → identical names) |
| Documents | **Golden documents** replayed headlessly: volume, area, face/edge counts, and *which named entity each ref resolves to* |
| Migrations | Fixture documents for every `formatVersion` |
| UI | Playwright flows (desktop + touch emulation), visual regression snapshots |
| Performance | Benchmarks for §19 budgets, failing CI on regression |

The core is headless, so most tests run in Node without a browser.

---

## 21. Security & Privacy

* No `eval`/`Function` anywhere in expression or selector evaluation.
* All files are processed locally; nothing leaves the device unless the user enables an AI provider or sync.
* Future user scripts/plugins run in a sandboxed Worker with only the public command/query API.
* Content Security Policy that disallows remote script execution; WASM loaded from same origin.

---

## 22. Licensing Policy (Summary)

Full policy and approved list: [docs/DEPENDENCIES_AND_LICENSES.md](./docs/DEPENDENCIES_AND_LICENSES.md).

* The project is licensed **Apache-2.0**.
* **Allowed:** permissive licenses (MIT, Apache-2.0, BSD-2/3-Clause, ISC, Zlib, BSL-1.0, 0BSD, CC0) plus MPL-2.0 (unmodified files), OFL-1.1 (fonts), CC-BY-4.0 (assets).
* **Conditional:** LGPL, only as a separately loaded, replaceable module (currently: PlaneGCS).
* **Forbidden:** GPL, AGPL, SSPL, BUSL, Commons Clause, any "non-commercial" or "source-available" license, unlicensed code.
* CI enforces the allowlist and generates `THIRD_PARTY_NOTICES` and an SBOM.

---

## 23. Out of Scope for v1 (Designed For, Not Built)

* Assemblies and mates (IDs are globally addressable already, §4.4).
* Real-time collaboration (the command journal is the foundation; CRDT/OT later).
* 2D technical drawings with dimensions (section/flat exports exist in v1).
* CAM, simulation, rendering studio.
* Configurations / design tables (parameter system is ready for it).

---

## 24. Development Roadmap & Current Status

> **Current Implementation Note:** Phases 0–4 and most of Phase 5 have landed in `src/` — including the Kernos (`@classcad/smlibwasm`) worker & Forge vertex/edge ops, PlaneGCS sketcher, persistent topological naming, full solid modeling catalog (Extrude/Push-Pull, Revolve, Loft, Sweep, Pipe, Coil, Fillet/Chamfer, Shell, Draft, Scale, Hole, Thread, Combine with Clearance, Split Body, Mirror, Patterns, Section Analysis, 2D/3D Wrapped Text), Appearances & Selection Sets, Persistent Multi-Bed 3MF 3D Print Workspace, Rapier3D Physics/Fit-Test Simulator, Floating 3D Comparator, Built-in SVG Vector Editor, Fusion 360 Bridge & Parametric Timeline Walker, Customizable Toolbars, Performance Monitor, LAN Broadcast & Remote Kernel Compute, and BYOK AI chat. See [TODO.md](./TODO.md) for active refactoring, performance, and next-milestone work.

Each phase ends with explicit, testable **exit criteria**. No phase starts until the previous one's criteria pass.

- [x] **Phase 0: Spikes & Decisions**
  - SMLib (`@classcad/smlibwasm`) in a Web Worker with face/edge naming history and audited notices.
  - Confirmed SMLib default tolerances and memory management.

- [x] **Phase 1: Headless Core**
  - Document schema with stable IDs, typed `Ref`s, `formatVersion`, and migrations.
  - Expression parser/evaluator with units, variables, and cycle detection.
  - Command registry (Zod), transactions, and Immer-patch undo/redo.
  - Incremental regen engine with DAG, caching, statuses, and B-Rep checkpoints.

- [x] **Phase 2: Sketch Engine**
  - Sketch data model with stable IDs and lineage; PlaneGCS adapter; warm-start re-solve; DOF colouring.
  - Regions via planar arrangement with boundary-based region names.
  - Shared snap/infer/pick services; full sketch tool catalog (line, arc, circle, ellipse, rectangle, polygon, spline, text, trim, extend, offset, fillet, chamfer, mirror, rect/circ patterns, project, SVG/image underlay); stylus/touch input pipeline.
  - Origin datum planes and customizable 45° chamfered ViewCube.

- [x] **Phase 3: Vertical Slice + Naming System**
  - Persistent generative naming, propagation, resolver, and failure diagnostics.
  - Extrude, Fillet, Chamfer, Sketch on face, and Project edges.
  - Scrubbable timeline with rollback, edit-in-place, and feature highlight.

- [x] **Phase 4: Feature Breadth**
  - Push/Pull (`Q`) + Move Wall, Revolve, Sweep, Loft, Pipe, Coil, Shell, Draft, Scale, Thread, Booleans (with Cut Clearance), Mirror, Patterns, Hole, Split Body, Primitives, Section Analysis, 3D Vertex Fillet/Chamfer, Physics Simulator, and Comparator.
  - Direct-manipulation 3D gizmos with drag-to-type numeric inputs and expressions.

- [ ] **Phase 5: Surface Area & Polish (In Progress)**
  - [x] STEP/IGES/BREP/SMB/STL/OBJ/glTF/USD/DXF/SVG/3MF interop + Multi-Bed 3D Print Workspace + Appearances & Selection Sets.
  - [x] `S`-key command palette, OPFS local design & asset libraries, Fusion 360 Bridge & Timeline Walker, LAN Broadcast & Remote Kernel Compute, BYOK AI assistant.
  - [ ] External MCP server bridge & full semantic selector query gateway (see [TODO.md](./TODO.md)).
  - [ ] Offline PWA service worker & optional Tauri desktop packaging.

---

## 25. Glossary

| Term | Meaning |
| :--- | :--- |
| **B-Rep** | Boundary representation: a solid described by its faces, edges, and vertices with exact surfaces/curves |
| **DAG** | Directed acyclic graph of feature/parameter dependencies |
| **DOF** | Degrees of freedom remaining in a sketch |
| **Persistent name** | A stable identifier for a face/edge/vertex derived from how it was created |
| **Regen** | Re-evaluating the feature timeline to produce geometry |
| **TNP** | Topological Naming Problem: references to faces/edges breaking after upstream edits |
| **Warm start** | Starting the sketch solver from the last solved positions for stable, deterministic results |
