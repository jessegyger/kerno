# Dependencies & Licenses Policy

> **Requirement:** every library, font, icon set, asset, and tool shipped with Kerno must be **open source and free for commercial use**, with obligations we can satisfy automatically.

Part of [ARCHITECTURE.md](../ARCHITECTURE.md) §22. *This is an engineering policy, not legal advice; have a lawyer review it before a commercial launch.*

---

## 1. Project License
Kerno itself is licensed under **Apache-2.0** (permissive, explicit patent grant, compatible with all "Allowed" licenses below).

---

## 2. License Tiers

### ✅ Allowed (use freely, keep notices)
| License | Obligations |
| :--- | :--- |
| MIT, ISC, 0BSD, Unlicense, CC0-1.0 | Keep copyright/license notice |
| BSD-2-Clause, BSD-3-Clause | Keep notice; no endorsement use of names (BSD-3) |
| Apache-2.0 | Keep notice + `NOTICE` file contents; state changes in modified files |
| Zlib, BSL-1.0 (Boost) | Keep notice in source distributions |
| MPL-2.0 | File-level copyleft: if we **modify** an MPL file, we publish that file. Unmodified use is free. |
| OFL-1.1 (fonts only) | Keep license with font; don't sell the font by itself |
| CC-BY-4.0 (assets/docs only) | Attribution |

### ⚠️ Conditional (allowed only with isolation + review)
| License | Conditions |
| :--- | :--- |
| LGPL-2.1 / LGPL-3.0 | Shipped as a **separate, dynamically loaded module** (its own `.wasm`/`.js` file, not bundled/inlined into our code); source of the exact version (and any modifications) published; license text and notice in the About screen and `THIRD_PARTY_NOTICES`; users must be able to replace the module with their own build. Requires a written entry in §4 with justification. |

### ❌ Forbidden
GPL (any version), AGPL, SSPL, BUSL / Business Source, Elastic License, Commons Clause, PolyForm Noncommercial, any CC-NC or CC-ND license, "source-available", "free for non-commercial use", JSON License ("Good, not Evil"), and any code without a license. Also forbidden: copying code from Stack Overflow/blogs without a compatible license, and AI-generated code that reproduces identifiable copyrighted code.

---

## 3. Approved Dependencies (Current & Planned)

*Status: ✅ verified against installed package metadata/notices · 🔍 planned (not yet added).*

| Component | Package | License | Tier | Status | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| B-Rep kernel | NVIDIA SMLib (`NVIDIA-Omniverse/usd-brep`) | Apache-2.0 | ✅ | ✅ | Open-sourced Apache-2.0; compiled inside Kernos WASM |
| Kernel WASM wrapper | `@classcad/smlibwasm` (Kernos `0.6.57`) | MIT + Apache-2.0 (SMLib) + OFL-1.1 (Lato) + MIT (Brotli dict) | ✅ | ✅ | Audited `NOTICE`: SMLib native, no OpenCASCADE bundled |
| Bundled font in wrapper | Lato | OFL-1.1 | ✅ | ✅ | Included unmodified in `smlibwasm` |
| Font outline parser | `opentype.js` | MIT | ✅ | ✅ | Sketch & solid wrapped 3D text glyph contours |
| 2D constraint solver | `@salusoft89/planegcs` (FreeCAD PlaneGCS) | LGPL-2.1-or-later | ⚠️ | ✅ | See §4.1; isolated into separate `planegcs` chunk in `vite.config.ts` |
| 2D polygon offset/clipping | `clipper-lib` | BSL-1.0 (Boost) | ✅ | ✅ | 2D sketch offset & profile operations |
| Watertight mesh booleans | `manifold-3d` | Apache-2.0 | ✅ | ✅ | Mesh boolean & 3D print operations |
| Rigid-body physics | `@dimforge/rapier3d-compat` | Apache-2.0 | ✅ | ✅ | Interactive Physics / Fit-Test Simulator (`Simulate` tool) |
| 3D rendering | `three` | MIT | ✅ | ✅ | Z-up WebGL viewport & procedural materials |
| Picking acceleration | `three-mesh-bvh` | MIT | ✅ | ✅ | BVH raycast picking |
| UI | `react`, `react-dom` | MIT | ✅ | ✅ | |
| State | `zustand`, `immer` | MIT | ✅ | ✅ | Reactive stores + Immer patch undo/redo |
| Schemas | `zod` | MIT | ✅ | ✅ | Runtime validation & command schemas |
| Worker RPC | `comlink` | Apache-2.0 | ✅ | ✅ | Typed Web Worker communication |
| Icons | `lucide-react` | ISC | ✅ | ✅ | UI icons |
| Bug report screenshots | `html2canvas-pro` | MIT | ✅ | ✅ | Lazy-loaded DOM-to-canvas compositor for full-screen bug screenshots (supports `color-mix()`) |
| Build | `vite`, `typescript`, `vite-plugin-wasm`, `vite-plugin-top-level-await` | MIT, Apache-2.0 | ✅ | ✅ | Dev/build tooling |
| Testing | `vitest` | MIT | ✅ | ✅ | Dev-only test runner (300+ test suites / 1,800+ tests) |
| AI bridge (planned) | `@modelcontextprotocol/sdk` | MIT | ✅ | 🔍 | Future MCP server bridge |
| Desktop shell (planned) | Tauri | MIT / Apache-2.0 | ✅ | 🔍 | Optional future native shell |
| Expression engine | In-house | Apache-2.0 (ours) | ✅ | ✅ | Safe Pratt parser/evaluator (no `eval`) |
| IDs | `crypto.randomUUID` / `crypto.getRandomValues` | Web platform | ✅ | ✅ | No dependency |

---

## 4. Conditional-Tier Register

### 4.1 PlaneGCS (LGPL-2.1-or-later)
* **Why:** best-in-class open 2D geometric constraint solver (FreeCAD's), with DOF/conflict analysis and WASM build available. No permissive solver of comparable maturity exists.
* **LGPL is open source and free for commercial use**; it only requires the isolation obligations below.
* **Compliance measures:**
  1. Loaded as its own `planegcs.wasm` + loader file, fetched at runtime; never inlined into our bundles.
  2. We use it **unmodified**. If we ever patch it, the patched source is published in a public repo before release.
  3. Accessed only through our `SketchSolver` interface (ARCHITECTURE §10.2); users can replace the module file with their own build of the same interface version.
  4. LGPL text, copyright notice, and a source link are included in `THIRD_PARTY_NOTICES` and the About screen.
* **Exit strategy:** the `SketchSolver` interface allows an in-house Apache-2.0 solver (Newton/LM on sparse Jacobians with QR-based DOF analysis) to replace PlaneGCS without touching the sketcher. Re-evaluate after v1.

### 4.2 (Reserved) STEP translation
If the Phase 0 audit finds the wrapper's STEP translation uses OpenCASCADE (LGPL-2.1 + exception), it gets the same treatment as §4.1, or we use SMLib-native STEP if available.

---

## 5. Process & Enforcement

1. **Adding a dependency** requires a PR that updates the table in §3 (package, license, tier, reason). Conditional-tier additions also update §4 and need explicit approval.
2. **CI license gate:** a license scanner (e.g. `license-checker-rseidelsohn`, BSD-3-Clause) runs on every PR with an allowlist matching §2; unknown or forbidden licenses fail the build. Transitive dependencies are included.
3. **SBOM:** a CycloneDX SBOM is generated per release (`@cyclonedx/cyclonedx-npm`, Apache-2.0).
4. **Notices:** `THIRD_PARTY_NOTICES.md` is generated from the lockfile at build time and shipped in the app (About → Licenses) and in the repository. Apache-2.0 `NOTICE` contents are aggregated.
5. **Pinning:** kernel and solver versions are pinned exactly; upgrades re-run the license audit.
6. **Assets:** fonts, icons, images, sample models, and documentation media follow the same tiers (OFL/CC-BY/CC0 allowed).
7. **Contributions:** contributors agree to license their work under Apache-2.0 (DCO sign-off).
