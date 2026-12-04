# Contributor & Agent Guidelines

- Keep all `@classcad/smlibwasm` imports inside `src/kernel/`. UI, sketch, and viewport code must never import the kernel directly.
- Route all document mutations through the command pipeline (`useDocumentStore.getState().dispatch(...)`) so undo/redo and validation stay consistent.
- Tools register how to edit their feature and which geometry the timeline highlights in the same place they register their command; `Timeline.tsx` uses that registration rather than per-tool special cases.
- Dragging a 3D arrow handle focuses and selects its numeric input so typing immediately replaces the value.
- Run `pnpm test` and `npx tsc --noEmit` before committing changes.

## Fusion Sketch Walker Workflow

When debugging or fixing Fusion 360 parametric timeline walks (Sketch Walker):

- **Stress-test goal (general fixes only):** Fusion walks are a stress test to find and fix general software, translator, and kernel issues that improve Kerno for all users and future designs — never add one-off hacks or per-design special cases just to make a single walk pass.
- **Always use 1-based UI step numbers:** When reporting steps to the user, always lead with the 1-based UI step number (`Step N`, where `N = 0-based CLI index + 1`), e.g. `Step 46 (Extrude16)`, not just the feature name or 0-based index.

1. **Run walks headlessly first** using `tools/fusion-walk.mjs` (reads exported `dump.json` v2 / `manifest.json` from the user's shared local library configured in `~/.kerno-fusion-library.json`):
   - `node tools/fusion-walk.mjs list` — list exported Fusion designs in the local library.
   - `node tools/fusion-walk.mjs walk "<Design Name or key>"` — replay the design step by step against the real WASM kernel and report applied/warning/error steps.
   - `node tools/fusion-walk.mjs walk-all` — batch-check all exported designs to catch regressions.
   - `node tools/fusion-walk.mjs make-test "<Design Name>" --to <step> --name <slug>` — slice a minimal fixture and generate a Vitest regression test under `src/fusion/`.
   - In a live browser session, `window.__KERNO_FUSION_WALKER__` exposes the same walk/step/reset/report controls.
2. **Triage every failure by layer:**
   - **Translator (`src/fusion/translate.ts`, `src/fusion/bodyMatch.ts`, `src/fusion/manifest.ts`)** — most fixes belong here (coordinate frames, profile loop selection, face/edge matching, parameter expressions, Fusion feature mapping).
   - **Kerno core (`src/sketch/`, `src/solid/`, `src/kernel/adapter.ts`)** — when a Fusion walk uncovers a genuine Kerno bug or missing CAD feature option (e.g. half-circle arc extrusion), fix it in Kerno so all users benefit.
   - **Kernel / Bridge (`kernos` or `fusion/FusionKernoBridge/FusionKernoBridge.py`)** — only when the NURBS kernel refuses valid geometry or `dump.json` v2 is missing a field.
   - **Mode:** During step-by-step debugging, tell the user which layer a failure is in before editing core Kerno or `kernos`. When the user asks to work through and fix an entire design autonomously (e.g. "fix this whole design"), go ahead and fix translator and core Kerno issues without pausing for permission on each step, then summarize every layer changed at the end.
3. **Lock in every fix with a regression test & run scoped tests:**
   - Add a minimal fixture + Vitest test in `src/fusion/` (`make-test`) so fixing one design never breaks earlier designs.
   - **Translator-only changes (`src/fusion/`):** run `npx vitest run src/fusion/` + `npx tsc --noEmit` + `node tools/fusion-walk.mjs walk-all` locally (GitHub CI runs the full suite on push).
   - **Core Kerno changes (`src/sketch/`, `src/solid/`, `src/kernel/`):** run the full `Kerno` test suite (`npx vitest run`) + `npx tsc --noEmit` locally before committing.
   - **Kernel (`kernos`) changes:** run `kernos` tests + full `Kerno` test suite + `walk-all`.
4. **Inspect & drive the user's live browser Sketch Walker (works on localhost AND over LAN from another device like a MacBook):**
   - **Preferred (dev/LAN via Vite):** `GET http://127.0.0.1:5173/__kerno_fusion_lib/walker/live` and `POST http://127.0.0.1:5173/__kerno_fusion_lib/walker/cmd` (also writes `<libraryDir>/walker-live.json`). Same-origin on Vite, so it works seamlessly when the user tests from `http://<lan-ip>:5173` on a MacBook/iPad with zero CORS issues.
   - **Production / Bridge fallback:** `GET http://127.0.0.1:8766/walker/live` and `POST http://127.0.0.1:8766/walker/cmd` (for `https://mycad.space` on the Windows PC).
   - Always check `url` and `exportedAt` in `/walker/live` first to confirm which device/tab is active and that it isn't running a stale cached manifest.
   - **Remote commands (`POST .../walker/cmd`):**
     - `{"action":"ping"}` — force an immediate live state push.
     - `{"action":"reloadAndRun"}` (optional `"key":"..."`) — **one-shot Web Worker force-reload + Start over + Run** (persists pending run in `sessionStorage` across `window.location.reload()`). Always use this proactively after editing `src/kernel/`, `src/solid/`, `src/sketch/`, or upgrading `@classcad/smlibwasm`, because Vite HMR does not reload `kernel.worker.ts` (and the user never needs to re-export from Fusion after code fixes).
     - `{"action":"retryStep","stepIndex":N}` or `{"action":"reloadAndRetry","stepIndex":N}` — rewind 1 step and re-run **only** step `N` (0-based) instead of replaying the whole design!
     - `{"action":"startOverAndRun"}`, `{"action":"loadLibraryKey","key":"...","run":true}`, `{"action":"jump","stepIndex":N}`, `{"action":"next"}`, `{"action":"skip"}`, `{"action":"stop"}`.
   - **Fast headless iteration:** Use `node tools/fusion-walk.mjs walk "<Design>" --limit N --stop-on-error` to stop at step `N` instead of walking all 40+ steps.
   - **Bridge live reload:** Copying `fusion/FusionKernoBridge/FusionKernoBridge.py` to `%APPDATA%\Autodesk\Autodesk Fusion 360\API\AddIns\FusionKernoBridge\FusionKernoBridge.py` auto-reloads Fusion's Bridge in ~3s; verify via `GET /health` (`build` string), then re-export the open design with `POST /library/export` (`{"designIds":["open:<name>"],"formats":[],"walkTimeline":true,"overwrite":true}`).

