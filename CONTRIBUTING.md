# Contributing to Kerno

Thank you for your interest in contributing to **Kerno**! Whether you are fixing a geometry edge case, improving sketch ergonomics, adding a CAD feature, or reporting a bug with a `.krno` repro file, contributions are welcome.

## Prerequisites

- **Node.js** `22+` (see `.node-version`)
- **pnpm** `12.18.0` (`corepack enable` will pick up `packageManager` automatically)

## Local Development Setup

```bash
git clone https://github.com/jessegyger/kerno.git
cd kerno
pnpm install
pnpm dev
```

Open the local URL printed by Vite (default `http://localhost:5173`).

### Useful Commands

```bash
npx tsc --noEmit   # TypeScript type-checking
pnpm test          # Full Vitest test suite (runs against the real WASM kernel)
pnpm test:watch    # Watch mode for fast iteration
pnpm build         # TypeScript check + production Vite bundle
```

> **Tip (Web Worker changes):** Vite HMR does not reload `src/kernel/worker.ts` or updated WASM packages. After editing files under `src/kernel/`, hard-refresh your browser tab to reload the Web Worker.

## Architecture Guidelines

Before making larger changes, please skim [ARCHITECTURE.md](./ARCHITECTURE.md) and keep these core boundaries intact:

1. **Keep kernel imports isolated:** Only code under `src/kernel/` may import `@classcad/smlibwasm`. UI, sketch, solid tool sessions, and viewport code must never import the kernel directly.
2. **All document edits go through the command pipeline:** Route every model mutation through `useDocumentStore.getState().dispatch(...)` so undo/redo, validation, and serialization stay consistent.
3. **Register tool metadata with the tool:** Tools register how to edit their feature and which geometry the timeline highlights in the same place they register their command. `src/ui/Timeline.tsx` reads that registry instead of special-casing individual tools.
4. **Drag-to-type ergonomics:** Dragging any 3D arrow handle should focus and select its numeric input so typing immediately replaces the value.
5. **General fixes over one-off hacks:** When fixing a bug from a specific part or Fusion 360 replay, fix the general geometric, solver, or translation rule and add a focused regression test.
6. **License policy:** Every new dependency must be open source and free for commercial use under [docs/DEPENDENCIES_AND_LICENSES.md](./docs/DEPENDENCIES_AND_LICENSES.md). Update `THIRD_PARTY_NOTICES.md` and `docs/DEPENDENCIES_AND_LICENSES.md` if you add a runtime dependency.

## Submitting a Pull Request

1. Fork the repository and create a topic branch from `main`.
2. Keep PRs focused and include unit/kernel regression tests for bug fixes or new features.
3. Run `npx tsc --noEmit` and `pnpm test` locally before opening your PR.
4. Write a clear PR description explaining the problem, approach, and how you tested it (screenshots or short clips are hugely helpful for UI/viewport changes).

## Bug Reports

The single most helpful thing you can attach to a geometry or modeling bug report is:
- The exported `.krno` file (or minimal steps to reproduce from a fresh design),
- The exact Kerno & Kernos version from **Settings → About & Updates** (or the Performance window),
- Your browser and OS.

## License

By contributing to Kerno, you agree that your contributions will be licensed under the **Apache License, Version 2.0** (see [LICENSE](./LICENSE)).
