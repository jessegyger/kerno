# Topological Naming Specification

> **Goal:** References to faces, edges, and vertices survive upstream edits (dimension changes, added/removed sketch geometry, feature reordering, suppression) and resolve to the entity the user *meant*. When that cannot be determined with certainty, the system says so and never guesses silently.

Part of [ARCHITECTURE.md](../ARCHITECTURE.md). Related: §4 Document Model, §9 Kernel Adapter, §10 Sketch Engine.

---

## 1. The Problem

### 1.1 A concrete failure
1. Sketch a rectangle and extrude it. The kernel returns a box: 6 faces, 12 edges, stored as arrays.
2. Fillet "edge #7". A naive system saves `edge #7` (or `Extrude1:Edge:7`).
3. Edit the sketch: add a notch. The kernel rebuilds the solid **from scratch**: now 8 faces and 18 edges, numbered in whatever order its algorithms produce.
4. On regen, the fillet asks for edge #7, which is now a *different edge*. The fillet lands somewhere else or fails.

The kernel has **no memory between regenerations**. Its faces and edges have no persistent identity, only a position in a list. Every feature that references B-Rep geometry is exposed: fillet, chamfer, shell (removed faces), draft, offset/push-pull face, sketch-on-face, projected edges, up-to-face extrudes, mirror planes on faces, and later assembly mates.

### 1.2 Why it's genuinely hard
| Situation | What happens | Why naive fixes fail |
| :--- | :--- | :--- |
| **Renumbering** | Same faces, different order | Index-based names break |
| **Split** | One referenced face becomes two (a cut runs through it) | Which piece did the user mean? Maybe both |
| **Merge** | Two faces become one (coplanar union) | Two old names → one face |
| **Vanish** | The entity no longer exists (feature suppressed, geometry removed) | Must report, not invent |
| **Reappear** | Entity comes back (unsuppress, undo) | Must get the *same* name back |
| **Symmetry** | Two candidates are geometrically identical (mirror halves) | Geometry-only matching can't choose |
| **Movement** | The face moves/resizes because a dimension changed | Geometry-only matching with fixed tolerances breaks |

### 1.3 Approaches that are rejected
* **Kernel indices** (`Edge7`): break on any rebuild.
* **Feature + local index** (`Extrude1:Face:3`): break when the feature's input changes (adding a sketch line changes the index of every later side face).
* **Geometry-only matching** (closest centroid/normal): breaks on large edits and symmetric parts, and silently picks wrong.

**Adopted approach:** *generative (history-based) names* as the primary identity, *geometric signatures* only as a tie-breaker and repair fallback, and *explicit policies* for splits and merges. This is the same family of approach used by mature systems (element maps in FreeCAD 1.0, generative naming in commercial modellers), designed here from day one rather than retrofitted.

---

## 2. Principles

1. **Name by origin, not position.** A name says *which feature created it, in what role, from which input*.
2. **Roots we own.** Names bottom out in IDs we control and keep stable: sketch entity IDs, feature IDs, datum IDs, pattern instance numbers. Never kernel data.
3. **Faces are primary.** Faces get generative names; edges and vertices are named *from their faces*. Faces are the most stable entities and the kernel reliably reports their history.
4. **Every operation propagates names.** Each feature's naming rule maps input names → output names using kernel history.
5. **Canonical and deterministic.** A name has exactly one string form; ordering inside names is sorted canonically; no floats inside names (only in signatures, quantized).
6. **Explicit about uncertainty.** Each name is *strong* or *weak* (§4.5); each resolution is *exact*, *repaired*, or *failed*.
7. **Never silent.** Repaired resolutions produce a visible warning that requires confirmation; failures produce errors with a ghost and re-pick.

---

## 3. Naming Roots

| Root | Example | Stability source |
| :--- | :--- | :--- |
| Feature ID | `feat_8K2…` | Document identity rules (never reused) |
| Sketch entity ID | `ent_ab12` | Sketch ID rules + lineage (ARCHITECTURE §10.4) |
| Sketch segment | `ent_ab12[ent_c3→ent_d4]` | Entity ID + the entities that bound the segment (§5) |
| Datum ID | `dat_XY` | Built-in or datum feature ID |
| Pattern instance | `inst[3]` | User-meaningful pattern index |
| Imported face | `import(sha256:…)/face{sig}` | File hash + quantized geometric signature (no history available) |

---

## 4. Name Structure

### 4.1 Face names
A face name is a structured value with a canonical string form:

```
FaceName  := Origin "/" Role [ "(" Source ")" ] { Tag }
Origin    := FeatureId
Role      := "side" | "cap.start" | "cap.end" | "blend" | "corner" | "offset" | "inner" | "mirror" | ...
Source    := SegmentName | EntityId | FaceName | EdgeName | VertexName
Tag       := "#split(" SplitKey ")" | "+merge(" FaceName { "," FaceName } ")" | "@" FeatureId
```

* `@FeatureId` marks that a later feature **modified** the face without changing its identity (e.g. a Boolean trimmed it). Modification tags are **not** part of identity matching; they are kept for diagnostics and are stripped before comparison ("modified faces keep their name").
* `#split(...)` and `+merge(...)` **are** part of identity (they change which entity it is).

**Examples** (`e1` = Extrude1, `s1` = Sketch1):
```
e1/side(ent_L1[ent_L4→ent_L2])       side face generated by sketch line L1 between its neighbours L4 and L2
e1/cap.end                           end cap of Extrude1
f1/blend(E{e1/side(ent_L1[…]) | e1/cap.end})   fillet face that replaced that edge
e1/side(ent_L1[…])#split(c1/side(ent_C9))[a]   the piece of that side face bounded by Cut1's cylinder, side "a"
```

### 4.2 Edge names
An edge is named by the **sorted pair of faces** it separates:
```
EdgeName := "E{" FaceName " | " FaceName "}" [ "~" Disambiguator ]
```
* If exactly one edge exists between those two faces (the common case), no disambiguator is needed.
* If several edges share the same face pair (e.g. a face wraps around and touches another face twice), the disambiguator is the **sorted pair of face names at the edge's two end vertices** (the "third faces"). This is topological, not geometric.
* Seam edges on periodic faces (cylinder side from a full circle) are named `E{F | F}~seam`.
* If still ambiguous after topological disambiguation, a geometric ordering key is used and the name is marked **weak** (§4.5).

### 4.3 Vertex names
```
VertexName := "V{" FaceName { "," FaceName } "}" [ "~" Disambiguator ]
```
The sorted set of faces incident at the vertex. Disambiguation (rare) uses incident edge names, then a weak geometric key.

### 4.4 Body names
Bodies have stable `BodyId`s (ARCHITECTURE §4.4). A face name is always scoped to a body when referenced: `body_7/…`. A Boolean `join/cut/intersect` keeps the target body's ID. Split-body results are named `split(feat)/side.positive` / `side.negative`.

### 4.5 Strong vs weak names
* **Strong:** derived entirely from roots and topology. Guaranteed stable under any edit that does not remove the root.
* **Weak:** needed a geometric ordering key to disambiguate (symmetric splits, multiple identical edges). Weak names are still deterministic, but may swap under large edits.
* The UI shows a subtle indicator when the user picks a weak-named entity and suggests a stable alternative (a datum, a sketch entity, or a semantic selector). AI queries return the `strength` field.

### 4.6 Canonical form
* Structured names are serialized with sorted sets, fixed field order, and no whitespace variance.
* Long names are interned: the document stores full names; runtime uses 32-bit name IDs via a per-regen name table. Hash collisions are impossible because the table maps from the full canonical string.

---

## 5. Sketch Segments & Regions

Extrudes consume *regions*, and side faces come from *segments*, so these must be named stably first.

### 5.1 Segment naming
The sketch's non-construction curves are intersected into a planar arrangement. Each piece of entity `ent_A` between two split points is a segment named by the entities that create its endpoints:
```
SegmentName := EntityId "[" StartBound "→" EndBound "]"
StartBound/EndBound := EntityId | "start" | "end"       // "start"/"end" = the entity's own endpoint
```
Direction follows the entity's own parameterization. A closed circle with no intersections is `ent_C[]`.

If two segments of the same entity have identical bounds (an entity crossed twice by the same curve), an occurrence index along the entity's parameter (`#0`, `#1`) is appended. This is deterministic because the entity's parameterization is ours, but it is marked weak.

### 5.2 Region naming
A region is a face of the arrangement: one outer loop plus zero or more inner loops.
```
RegionName := "R{" Loop { ";" Loop } "}"
Loop       := canonical rotation of the cyclic list of (SegmentName, orientation)
```
* Canonical rotation: start at the lexicographically smallest segment name.
* Inner loops are sorted.

### 5.3 Region reference resolution (Extrude profiles)
A `sketchRegion` ref stores the region name plus the set of **bounding entity IDs**.
1. **Exact** region name match → `ok`.
2. Otherwise compute, for each current region, the Jaccard similarity of bounding entity IDs (lineage-aware: `ent_A.1` counts as descendant of `ent_A`), plus area overlap of the old and new region polygons.
3. If one candidate is clearly best (score ≥ 0.8 and margin ≥ 0.2 over the next): use it, status `warning` ("profile changed, confirm").
4. If the original region was **split** into several regions by new geometry (all candidates are subsets of the old area): policy per feature, where the default for Extrude is **take all pieces** (user intent was "this area"), status `warning`.
5. Else `error`, with the old region drawn as a ghost outline for re-pick.

---

## 6. Naming Rules per Operation

Each feature implements `name(inputs, opResult.history) → NameTable`. Rules below are normative.

### 6.1 Extrude / Push-Pull on region
| Output | Name |
| :--- | :--- |
| Side face generated by segment `S` | `F/side(S)` |
| Start cap from region `R` | `F/cap.start` (if multiple regions: `F/cap.start(R)`) |
| End cap | `F/cap.end` (or `F/cap.end(R)`) |
| To-face/up-to extrudes | caps as above; faces of the target that get trimmed keep their names with `@F` |
| Join/cut/intersect with existing body | apply Boolean rules (§6.4) to the tool body named as above |

### 6.2 Revolve
* Side face from segment `S`: `F/side(S)`.
* Partial revolve caps: `F/cap.start`, `F/cap.end`.
* Full 360° revolve: no caps. Segments lying on the axis produce no face (recorded as `deleted`). Seam edges named `~seam`.

### 6.3 Sweep / Loft
* Sweep side face from profile segment `S`: `F/side(S)`. If the path has multiple segments and the kernel creates one face per path segment: `F/side(S)/path(P)` with `P` the path segment name.
* Loft side face between corresponding segments: `F/side(S_profile0)`, with the correspondence recorded; caps `F/cap.start` / `F/cap.end`.
* As built (`src/kernel/loft.ts`): `S_profile0` is the sketch curve id of profile 0 that the side face lies on, found by testing each profile-0 edge midpoint against the face. A side no profile-0 curve touches (later spans of a ruled loft, a face profile) is `F/side(#k)`, numbered along the loft then around it. A closed loft has no caps.

### 6.4 Boolean (join / cut / intersect)
Uses kernel history `modified` and `generated`:
| Case | Name |
| :--- | :--- |
| Face of target, unchanged or trimmed | Keeps name (adds `@F` tag, ignored for identity) |
| Face of tool, kept | Keeps the tool's name (tool faces are already named by their own feature) |
| Face split into k pieces | `Name#split(K)[piece]`: see §6.11 |
| Faces merged (coplanar union) | `+merge(A,B,…)` with members sorted; a ref to any member resolves to the merged face (`ok`, no warning) |
| Face removed | `deleted` |

### 6.5 Fillet / Chamfer
| Output | Name |
| :--- | :--- |
| Blend face replacing edge `E` | `F/blend(E)` |
| Corner (vertex blend) face at vertex `V` | `F/corner(V)` |
| Adjacent faces (trimmed) | Keep names (`@F`) |
| Chamfer face | `F/blend(E)` (same rule; chamfer is a flat blend) |
New edges are then named by their faces as usual, e.g. the tangent edge between the blend face and a neighbour: `E{F/blend(E) | e1/cap.end}`.

### 6.6 Shell
* Removed faces: `deleted`.
* Original outer faces: keep names.
* Inner offset face of face `X`: `F/offset(X)`.
* Rim faces (wall thickness at an opening) along edge `E`: `F/rim(E)`.

### 6.7 Draft / OffsetFaces / MoveFaces
The face is the same face, moved: keeps name with `@F`. Newly created faces (e.g. side faces extended to meet) are `F/side(E)` keyed by the edge they grew from.

### 6.8 Mirror
* Mirrored copy of face `X`: `F/mirror(X)`.
* If merged with the original body (join), apply Boolean rules; the mirror plane's coplanar faces typically merge (`+merge`).

### 6.9 Patterns (linear, circular)
* Instance `i` of face `X`: `F/inst[i](X)`. Instance 0 is the original and keeps its names.
* Instance indices are user-meaningful and stable: reducing the count deletes higher instances, and refs to them correctly fail.
* Skipped instances keep their index slot (no renumbering).

### 6.10 Hole
* Holes placed at sketch points: hole `i` faces are `F/hole(ent_P)/wall`, `/floor`, `/cbore.wall`, `/cbore.floor`, `/csink`, keyed by the sketch **point entity ID**, not by position in a list.

### 6.11 Splits (any operation)
When one face `X` becomes several faces:
1. **Topological split key:** each piece is identified by the set of *new neighbouring faces* that bound it and were not neighbours of `X` before (e.g. the cutting tool's faces). Piece name: `X#split(K)` where `K` is the sorted set of those neighbour names plus a side marker relative to them (`a`/`b` from the cutting face's orientation, i.e. its outward normal: `a` = the side the normal points to).
2. If two pieces still share the same key (symmetric split by the same face), a geometric ordering key (quantized centroid projected onto a deterministic axis: the cutting face's own frame, else global X, Y, Z) is used and the names are **weak**.

### 6.12 Imported bodies
No history exists. Faces are named `import(fileHash)/face{sig}` where `sig` is the quantized geometric signature (§7). On re-import of a changed file, references are re-bound by signature matching (always `warning` unless exact).

---

## 7. References

### 7.1 Ref types (from ARCHITECTURE §4.2)
```typescript
type Ref =
  | { kind: "datum"; id: DatumId }
  | { kind: "feature"; id: FeatureId }
  | { kind: "body"; id: BodyId }
  | { kind: "sketchEntity"; sketch: FeatureId; entity: EntityId }
  | { kind: "sketchRegion"; sketch: FeatureId; region: RegionName; boundary: EntityId[] }
  | { kind: "topo"; body: BodyId; name: TopoName; signature: GeomSignature; policy: SplitPolicy }
  | { kind: "query"; selector: SemanticSelector };
```

### 7.2 Geometric signature
Captured at pick time and refreshed after each successful resolution:
```typescript
interface GeomSignature {
  entity: "face" | "edge" | "vertex";
  geomType: "plane" | "cylinder" | "cone" | "sphere" | "torus" | "nurbs" | "line" | "circle" | "ellipse" | "bspline" | "point";
  frame: number[];        // plane: normal + offset; cylinder/cone: axis + radius/angle; line: direction; circle: center/axis/radius
  centroid: [number, number, number];
  size: number;           // area (face) / length (edge)
  bbox: [number, number, number, number, number, number];
  neighborNames: string[];  // names of adjacent faces at capture time (topological context)
}
```
All floats are **quantized** with `tolerances.signatureQuantum` before storage and comparison.

### 7.3 Split policy
```typescript
type SplitPolicy =
  | "all"          // resolve to every descendant (fillet/chamfer edges, shell removed faces, draft faces)
  | "best"         // resolve to the single descendant with best signature match (sketch plane, up-to face, mirror plane)
  | "ask";         // never auto-resolve a split; warn and require user choice
```
Each feature declares the default policy per ref slot. Users can override per ref.

| Feature ref slot | Default policy |
| :--- | :--- |
| Fillet/Chamfer edges | `all` |
| Shell removed faces | `all` |
| Draft faces | `all` |
| OffsetFaces faces | `all` |
| Sketch placement plane | `best` |
| Extrude up-to face | `best` |
| Mirror plane (face) | `best` |
| Projected sketch edges | `all` (each descendant becomes a projected segment with lineage) |

### 7.4 Resolved snapshot
After each successful regen, the feature stores `lastResolved`: for each ref, the names and signatures it resolved to. This drives the ghost display, the "what changed" diff, and stable re-resolution.

---

## 8. Resolution Algorithm

Run by the naming layer for every `topo` ref at regen time, against the current input body's name table.

```
resolve(ref, table):
  # 1. Exact identity (modification tags @F ignored)
  hits = table.lookup(ref.name)
  if hits.size == 1:            return OK(hits)
  if hits is a merged face:     return OK(hits)          # ref was a member of +merge(...)

  # 2. Lineage: the entity was split by a later operation
  desc = table.descendantsOf(ref.name)                   # names of form ref.name#split(...)...
  if desc not empty:
      switch ref.policy:
        "all":  return WARNING_IF_CHANGED(desc)          # warning only first time; confirmed thereafter
        "best": c = bestSignatureMatch(desc, ref.signature)
                if c.confident: return WARNING(c)
                else:           return ERROR("ambiguous split", candidates=desc)
        "ask":  return ERROR("split requires choice", candidates=desc)

  # 3. Root renamed via sketch lineage (e.g. ent_A split into ent_A.1, ent_A.2)
  remapped = table.lookupByLineage(ref.name)              # replace roots with their lineage descendants
  if remapped not empty: apply policy as in step 2 → WARNING

  # 4. Geometric fallback (repair): never silent
  cands = table.entitiesOfType(ref.signature.entity, ref.body)
  scored = score(cands, ref.signature)                   # weighted: geomType (gate), frame, neighborNames overlap, centroid, size
  if scored.best >= 0.85 and scored.margin >= 0.15:
      return WARNING("reference repaired by geometry", scored.best)
  return ERROR("reference lost", ghost = ref.lastResolved)
```

**Rules:**
* A `WARNING` result is used for evaluation (the model still builds) but the feature shows **yellow** until the user confirms. Confirmation rewrites the ref to the new name (a normal undoable command).
* A `WARNING` from step 2 with policy `all` where the user had already confirmed the same split pattern is promoted to `OK`.
* An `ERROR` result: the feature turns **red**, passes its input through, and shows the ghost of `lastResolved` so the user can re-pick with one click. A bulk "replace reference" tool handles many broken refs at once.
* `geomType` is a hard gate in step 4 (a cylinder never repairs to a plane).
* Score weights and thresholds are constants in one module, covered by tests, and versioned (changing them is a migration-relevant change).

### 8.1 Edge and vertex refs
Edge refs resolve by first resolving each of the two face names (with the steps above), then finding edges between the resolved face sets. If a face was split with policy `all`, the edge ref resolves to all edges between all descendants (typical for fillets: "fillet the whole edge, even though a notch cut it in two"). Vertex refs resolve the same way via their face set.

### 8.2 Query refs
`query` refs (semantic selectors) are **re-evaluated** on each regen against the current model (e.g. `edges(of: e1/cap.end)`). They are intent-based by design: if the end cap gains an edge, the selector includes it. Results are recorded in `lastResolved`. If the selection count changes, the feature shows a non-blocking info badge. Selectors are the preferred ref form for AI agents.

---

## 9. Special Topics

### 9.1 Sketch placement and frame stability
A sketch on a planar face resolves the face via a `topo` ref with policy `best`. Its 2D frame is computed deterministically:
1. Explicit `xAxis` ref (an edge or datum axis), if given;
2. else, if the face's name descends from a sketch (`F/cap.end` of an extrude of sketch `s`): inherit that sketch's frame transported along the extrusion;
3. else the projection of global X (or Y if nearly parallel) onto the plane.

The kernel's surface `u/v` parameterization is **never** used, because it can flip between regens.

### 9.2 Projected / included edges in sketches
External sketch entities store a `topo` ref per projected edge. If the source edge splits, each descendant becomes its own external segment with lineage (`ext_ent_X.1`, `ext_ent_X.2`) so constraints attached to the original are moved to the descendant that best matches the constrained endpoint, with a warning.

### 9.3 Suppress / unsuppress, undo / redo, reorder
Names are a pure function of the document. Suppressing a feature removes its names; unsuppressing produces **identical names again**, so downstream refs come back to `ok` automatically. Reordering re-runs naming in the new order; refs to entities that no longer exist at that point in the timeline become errors with explanation.

### 9.4 Deleted and redrawn sketch geometry
A redrawn line has a new entity ID, so names rooted in the old ID vanish. Step 3/4 of the resolver offers a signature-based rebind (`warning`). The sketcher additionally offers **"replace entity"** (draw a new entity and assign it the old one's identity) for intentional redesigns.

### 9.5 Feature type changes
Editing an Extrude into a Revolve (or changing operation type) keeps the feature ID; role names that exist in both (`side(S)`, `cap.start`, `cap.end`) map across; others become errors.

### 9.6 Determinism requirements
* Names never contain floats; geometric ordering keys use quantized values.
* Sets are sorted by canonical string; maps are iterated in sorted key order.
* Naming code is pure TypeScript with no dependence on kernel iteration order.
* Test: regenerate every corpus document twice in the same process, and once in Node vs browser; all name tables must be byte-identical.

---

## 10. Verification: the TNP Torture Corpus

A set of small documents with scripted edits and **expected resolutions**, run in CI on every change to sketch, naming, regen, or kernel adapter code.

| # | Case | Expected |
| :-- | :--- | :--- |
| 1 | Box → fillet one edge → change length | Same edge filleted, `ok` |
| 2 | Box → fillet one edge → add notch to sketch on a *different* side | Same edge, `ok` |
| 3 | Box → fillet one edge → add notch that **cuts through** the filleted edge's side | Both edge pieces filleted (`all`), `warning` once, then `ok` |
| 4 | Box → sketch on top face → change box height | Sketch stays on top face, `ok` |
| 5 | Box → sketch on top face → pocket splits top face → second sketch on "top" | `best` picks the matching piece, `warning` |
| 6 | Cylinder from circle → fillet top edge → change radius | `ok` (seam handling) |
| 7 | Revolve 360° → fillet → change profile | `ok` |
| 8 | Symmetric part split by mirror plane → ref to one half | Weak name flagged at pick; resolution deterministic |
| 9 | Fillet chain → upstream extrude distance changes | Chain preserved, `ok` |
| 10 | Shell with removed top face → upstream boss added on top | Removed face still the top (split → `all`), `warning` |
| 11 | Suppress then unsuppress a mid-timeline feature | All downstream refs return to `ok` |
| 12 | Reorder fillet before the cut that creates its edge | Rejected by reorder validation |
| 13 | Delete sketch line and redraw it | Signature rebind offered, `warning` |
| 14 | Linear pattern count 5 → 3, ref on instance 4 | `error` (correct), others `ok` |
| 15 | Coplanar union merges two referenced faces | Both refs resolve to merged face, `ok` |
| 16 | Hole from sketch points → move one point | Each hole keeps its faces, `ok` |
| 17 | Sketch split of a line used as extrude side (trim/split op) | Side face refs follow lineage, `warning` |
| 18 | Imported STEP → fillet edge → re-import slightly changed file | Signature rebind, `warning` |
| 19 | Region split by new sketch line → extrude profile | Takes all pieces, `warning` |
| 20 | Up-to-face extrude where target face splits | `best`, `warning` |

### 10.1 Parameter fuzzing
For each corpus document: randomly perturb every parameter within valid ranges (seeded, reproducible), regen, and assert:
* every ref that was `ok` stays `ok` or becomes an explained `warning`/`error`, **never** silently resolves to a different named entity;
* name tables are deterministic across two runs;
* kernel `check()` passes on every successful feature.

### 10.2 Invariants (property tests)
* Name uniqueness: no two live entities in a body share a full name.
* Edge names reference exactly the two faces the kernel reports as adjacent.
* Every live face has exactly one origin feature.
* Renaming a feature or parameter changes no persistent name (names use IDs).

---

## 11. Implementation Checklist

- [ ] Phase 0: confirm the kernel history strategy (attributes / explicit history / geometric correspondence) for extrude, boolean, fillet, shell.
- [ ] Name types, canonical serializer, name table with interning.
- [ ] Segment and region naming in the sketch arrangement.
- [ ] Naming rules for Extrude, Boolean, Fillet, Chamfer (Phase 3), then the rest (Phase 4).
- [ ] Resolver with policies, scoring, statuses, `lastResolved`.
- [ ] Repair UX: yellow/red states, ghost rendering, one-click re-pick, bulk replace, confirm.
- [ ] Weak-name indicator at pick time.
- [ ] Corpus cases 1–20, fuzzing, invariants, determinism tests in CI.
