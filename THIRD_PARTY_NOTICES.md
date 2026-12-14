# Third-Party Notices & Licenses

Kerno CAD is licensed under the **Apache License, Version 2.0** (see [LICENSE](./LICENSE) and [NOTICE](./NOTICE)).

Kerno incorporates or loads the following open-source libraries. All licenses are open source and free for commercial use under [docs/DEPENDENCIES_AND_LICENSES.md](./docs/DEPENDENCIES_AND_LICENSES.md).

## Direct Runtime Dependencies

| Package | Version | License | Upstream | Role in Kerno |
| :--- | :--- | :--- | :--- | :--- |
| `@classcad/smlibwasm` (Kernos) | `0.6.56` | MIT + Apache-2.0 (SMLib) + OFL-1.1 (Lato) | [jessegyger/kernos](https://github.com/jessegyger/kernos) · [awv-informatik/smlibpy](https://github.com/awv-informatik/smlibpy) · [NVIDIA-Omniverse/usd-brep](https://github.com/NVIDIA-Omniverse/usd-brep) | Exact NURBS B-Rep solid modeling kernel (WebAssembly) & Forge analytic operations |
| `@salusoft89/planegcs` | `1.3.0` | LGPL-2.1-or-later | [Salusoft89/planegcs](https://github.com/Salusoft89/planegcs) · [FreeCAD](https://github.com/FreeCAD/FreeCAD) | 2D parametric sketch constraint solver (WASM, loaded as a separate module) |
| `@dimforge/rapier3d-compat` | `0.21.0` | Apache-2.0 | [dimforge/rapier](https://github.com/dimforge/rapier) | Rigid-body physics & fit-test simulation |
| `manifold-3d` | `3.5.5` | Apache-2.0 | [elalish/manifold](https://github.com/elalish/manifold) | Watertight mesh booleans & 3D print mesh operations |
| `three` | `0.187.0` | MIT | [mrdoob/three.js](https://github.com/mrdoob/three.js) | Z-up WebGL 3D viewport & procedural materials |
| `three-mesh-bvh` | `0.9.18` | MIT | [gkjohnson/three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | Accelerated raycast picking & spatial queries |
| `clipper-lib` | `6.4.2` | BSL-1.0 (Boost) | [junmer/clipper-lib](https://github.com/junmer/clipper-lib) | 2D polygon offsetting & clipping |
| `opentype.js` | `2.0.0` | MIT | [opentypejs/opentype.js](https://github.com/opentypejs/opentype.js) | TrueType/OpenType glyph contour parsing for 2D & 3D wrapped text |
| `comlink` | `4.4.2` | Apache-2.0 | [GoogleChromeLabs/comlink](https://github.com/GoogleChromeLabs/comlink) | Typed Web Worker RPC |
| `react` / `react-dom` | `19.3.1` | MIT | [facebook/react](https://github.com/facebook/react) | Application UI |
| `zustand` | `5.1.0` | MIT | [pmndrs/zustand](https://github.com/pmndrs/zustand) | Reactive document & session state |
| `immer` | `11.2.9` | MIT | [immerjs/immer](https://github.com/immerjs/immer) | Immutable state updates & undo/redo patches |
| `zod` | `3.25.x` | MIT | [colinhacks/zod](https://github.com/colinhacks/zod) | Command & document schema validation |
| `lucide-react` | `1.71.0` | ISC | [lucide-icons/lucide](https://github.com/lucide-icons/lucide) | UI icons |

## LGPL-2.1 Notice — PlaneGCS (`@salusoft89/planegcs`)

Kerno uses `@salusoft89/planegcs` (FreeCAD's PlaneGCS compiled to WebAssembly) **unmodified** as a separate, dynamically loaded module:

- In production builds, Vite/Rollup isolates `@salusoft89/planegcs` into its own `planegcs` chunk and separate `.wasm` asset (`vite.config.ts`).
- All sketch solver calls pass through Kerno's isolated solver adapter (`src/sketch/solver.ts`), allowing users to inspect, rebuild, or replace the PlaneGCS module with their own compatible build.
- Complete source code for `@salusoft89/planegcs` is available at <https://github.com/Salusoft89/planegcs> (upstream FreeCAD PlaneGCS: <https://github.com/FreeCAD/FreeCAD>).
- Full text of the GNU Lesser General Public License v2.1 is available at <https://www.gnu.org/licenses/old-licenses/lgpl-2.1.txt> and bundled in `node_modules/@salusoft89/planegcs/LICENSE`.

## SMLib / USD BRep & Kernos Attribution

The WebAssembly B-Rep kernel in `vendor/kernos-0.6.56.tgz` is built from [jessegyger/kernos](https://github.com/jessegyger/kernos), which forks [awv-informatik/smlibpy](https://github.com/awv-informatik/smlibpy) (MIT) and compiles NVIDIA's open-source [usd-brep](https://github.com/NVIDIA-Omniverse/usd-brep) / SMLib (Apache-2.0) to WebAssembly, including the unmodified Lato font (SIL OFL-1.1) and Brotli static dictionary (MIT). See [NOTICE](./NOTICE) for full copyright statements.
