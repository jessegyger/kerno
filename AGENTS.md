# Contributor & Agent Guidelines

- Keep all `@classcad/smlibwasm` imports inside `src/kernel/`. UI, sketch, and viewport code must never import the kernel directly.
- Route all document mutations through the command pipeline (`useDocumentStore.getState().dispatch(...)`) so undo/redo and validation stay consistent.
- Tools register how to edit their feature and which geometry the timeline highlights in the same place they register their command; `Timeline.tsx` uses that registration rather than per-tool special cases.
- Dragging a 3D arrow handle focuses and selects its numeric input so typing immediately replaces the value.
- Always style numeric steppers (never unstyled native `<input type="number">` spinners): use `type="text" inputMode="decimal"` with Kerno's custom styled `▲` / `▼` stepper buttons (matching `CoilHud.tsx` / `FilletHud.tsx`) and explicit decimal rounding so OS hover arrows never overlap text and HTML `min + k * step` arithmetic never skips values (like `0.20`).
- Always style scrollbars: every scrollable panel, modal, list, or popover must apply thin themed scrollbars (`scrollbar-width: thin`, `scrollbar-color: var(--gcad-border-strong) transparent`, plus matching `::-webkit-scrollbar` rounded thumb styling) rather than raw OS scrollbars.
- **Unified Tool HUDs & Registration:** Prefer building new parametric solid/sketch tools as declarative built-in plugins (`src/plugins/builtins/`) so they automatically get unified HUD layouts, `?hud-gallery` coverage, and user customization. For custom native HUDs (`src/ui/*Hud.tsx`), always use `<ToolHudShell verticalWidth={256}>`, read `useHudLayout()` inside a child body component, use `<HudSteps>` + `<HudStepLabelValue>` (never hardcode `isVertical = true`), use `hudFieldBoxStyle(category, hot)` + `hudCommitBtnStyle(category, disabled)` with `OK` (not `Apply`), register valid toolbar `section` names (`'Solid'`, `'Draw'`, `'Constraints'`, `'Primitives'`, `'Construction'` — never `'Modify'`), and add the HUD + its mutations to `src/ui/HudGallery.tsx` (`?hud-gallery`).
- Run `pnpm test` and `npx tsc --noEmit` before committing changes.
- Every geometry-affecting release gets one `GEOMETRY_CHANGES` entry in `src/kernel/geometryVersion.ts` naming the feature types it can change (`features: 'all'` for something every design goes through, `[]` for none). Designs that use those features show a pulsing rebuild button in the timeline; others are left alone.
  - Kernos tarball bump: add `{ kernos: '<ver>', features: [...], note }` (a test fails until the installed version has an entry).
  - Kerno-side evaluator change (`src/solid/`, `src/sketch/`, `src/kernel/`) that changes the geometry existing designs rebuild to: bump `GEOMETRY_EPOCH` and add `{ epoch: <n>, features: [...], note }`.
- No attribution lines in git commits (no `Co-Authored-By` or `Generated with ...`).
- **Bug report privacy (`allowPublicTest`):** Never commit a user's bug-report `.krno` file, screenshot, video, email, or identifying details into public `Kerno` (or any public test fixture) unless the report explicitly has `allowPublicTest: true` — and even when opted in, strip user metadata/names before adding it. When `allowPublicTest` is `false` (the default), inspect the file only in temporary/scratch space outside git repos and write minimal **synthetic** regression tests instead.

## Multi-Agent Git Hygiene (Local & Cloud)

Multiple agents (on Jesse's local Windows PC and in cloud sandboxes) may work on `Kerno` and `mycad.space` over time:

- **Before starting work:** Run `git fetch origin` and check `git status` + `git log HEAD..origin/main --oneline`.
  - If the working tree is clean and behind `origin/main`, fast-forward/rebase (`git pull --rebase origin main`) before editing.
  - If there are uncommitted local changes in the working tree, **never discard or clobber them** — inspect what's there first and work carefully around them (or ask Jesse).
- **Before pushing:** Run `git fetch origin` again. If `origin/main` moved while you were working, run `git pull --rebase origin main`, re-run `npx tsc --noEmit` and affected tests, then push.

## Local PC Agent vs. Cloud / Remote Agent

### Local PC Agent (Jesse's Windows PC — has live Vite dev server, sibling `kernos` and `mycad.space` repos, and Fusion Bridge)
- **Live testing first:** Jesse tests changes live from his MacBook over LAN (`https://<lan-ip>:5173`) against the local Vite dev server. **Do NOT commit, push, or deploy until Jesse asks you to push/deploy** (unless he explicitly requested an end-to-end deploy upfront).
- **Web Worker reloads:** Vite HMR does **not** reload `src/kernel/worker.ts` or upgraded `@classcad/smlibwasm` tarballs. Whenever you edit `src/kernel/`, `src/solid/*Eval.ts`, `src/sketch/textSimplify.ts`, or bump `vendor/kernos-*.tgz`, tell Jesse to **hard-refresh** his browser tab so the Web Worker reloads.
- **Windows shell & build note:** Local Windows PowerShell 5.1 does not support `&&`/`||` (use `;` and `$LASTEXITCODE`). Local `pnpm build` on Windows can occasionally hit a transient Defender/Temp `Access is denied` on esbuild temp files; `npx tsc --noEmit` + `pnpm test` are the reliable local gate before Cloudflare's Linux build.

### Cloud / Remote Agent (isolated sandbox — no local LAN Vite server, no sibling `kernos` checkout, no Fusion Bridge)
- Do **not** assume `127.0.0.1:5173`, `127.0.0.1:8766`, or `../kernos` exist. Verify everything headlessly using `npx tsc --noEmit`, `pnpm test`, and `pnpm build` (works cleanly on Linux).
- Always start from latest `origin/main` (`git fetch origin && git checkout -b <feat-or-fix-branch> origin/main`) unless Jesse explicitly asks you to push directly to `main`.
- Leave a clear summary with the branch name, commit SHA, and test results so Jesse (or a local agent) can review, test locally, or deploy to `mycad.space`.
- If a bug lives in `kernos` / Forge (`@classcad/smlibwasm`) and the `kernos` repo is not available in the cloud sandbox, do **not** add fragile workarounds in `Kerno` — diagnose the exact `kernos` change needed and report it clearly.

## Kernos / Forge (`@classcad/smlibwasm`) → Kerno Tarball Workflow

When fixing NURBS kernel or Forge (`js/src/forge/fillet.ts`, `chamfer.ts`, `shapes.ts`) issues in the sibling `kernos` repo (`../kernos`):

1. Edit `kernos/js/src/...` and bump `"version"` in `kernos/js/package.json` (e.g. `0.6.39` → `0.6.40`).
2. Build & pack from `kernos/js/`:
   - `npm run typecheck`
   - `npm run build`
   - `npm pack --pack-destination ../Kerno/vendor` (adjust path if your checkout directory differs)
3. In `Kerno`:
   - Rename `vendor/classcad-smlibwasm-<ver>.tgz` → `vendor/kernos-<ver>.tgz`.
   - Update `"@classcad/smlibwasm": "file:./vendor/kernos-<ver>.tgz"` in `Kerno/package.json`.
   - Run `pnpm install` in `Kerno`.
4. Verify with `npx vitest run src/kernel/__tests__/forge-fillet.test.ts` (and `kernos/js/test/forge_arcs.test.ts` via `node --test` / `npm test`) + `npx tsc --noEmit`.
5. Tell Jesse to hard-refresh his browser tab (the Performance window shows `Kernos <ver>` to confirm the new worker loaded).

## Push & Deploy Workflow (`Kerno` → `mycad.space` → Cloudflare)

Production (`https://mycad.space`) is deployed by Cloudflare Workers Builds from the `mycad.space` repo, which tracks `Kerno` as a git submodule (`kerno/`):

1. **Verify `Kerno`:** Run `npx tsc --noEmit` and `pnpm test` (or scoped suites + full suite for core kernel/solid changes).
2. **Commit & push `Kerno`:** `git fetch origin`, rebase if needed, commit, and `git push origin main`.
3. **Update `mycad.space` submodule:**
   - `git pull --ff-only origin main`
   - `git -C kerno fetch origin main`
   - `git -C kerno checkout <new-kerno-sha>`
4. **CRITICAL — sync `mycad.space/pnpm-lock.yaml` on dependency/tarball bumps:**
   - Whenever `Kerno/package.json` changed `@classcad/smlibwasm` (`vendor/kernos-<ver>.tgz`) or any other dependency, you **MUST** run `pnpm install --no-frozen-lockfile` in `mycad.space` and commit `mycad.space/pnpm-lock.yaml` alongside the `kerno` submodule pointer — otherwise Cloudflare's frozen-lockfile install fails!
5. **Commit & push `mycad.space`:** `git add kerno pnpm-lock.yaml` (if lockfile changed), commit, and `git push origin main`.
6. **Monitor Cloudflare build until live (~2–3 min):**
   - Check `https://mycad.space` (`<script src="/assets/main-*.js">`) every ~45–60s until the bundle hash flips from the previous build, verify the new feature/version string (e.g. `Kernos <ver>`) is in the live bundle, and tell Jesse it's live!

## Fusion Sketch Walker Workflow

When debugging or fixing Fusion 360 parametric timeline walks (Sketch Walker):

- **Stress-test goal (general fixes only):** Fusion walks are a stress test to find and fix general software, translator, and kernel issues that improve Kerno for all users and future designs — never add one-off hacks or per-design special cases just to make a single walk pass.
- **Always use 1-based UI step numbers:** When reporting steps to the user, always lead with the 1-based UI step number (`Step N`, where `N = 0-based CLI index + 1`), e.g. `Step 46 (Extrude16)`, not just the feature name or 0-based index.

1. **Run walks headlessly first** using `tools/fusion-walk.mjs` (reads exported `dump.json` v2 / `manifest.json` from the user's shared local library configured in `~/.kerno-fusion-library.json`):
   - `node tools/fusion-walk.mjs list` — list exported Fusion designs in the local library.
   - `node tools/fusion-walk.mjs walk "<Design Name or key>"` — replay a single design step by step against the real WASM kernel and report applied/warning/error steps.
   - `node tools/fusion-walk.mjs make-test "<Design Name>" --to <step> --name <slug>` — slice a minimal fixture and generate a Vitest regression test under `src/fusion/`.
   - In a live browser session, `window.__KERNO_FUSION_WALKER__` exposes the same walk/step/reset/report controls.
2. **Triage every failure by layer:**
   - **Translator (`src/fusion/translate.ts`, `src/fusion/bodyMatch.ts`, `src/fusion/manifest.ts`)** — most fixes belong here (coordinate frames, profile loop selection, face/edge matching, parameter expressions, Fusion feature mapping).
   - **Kerno core (`src/sketch/`, `src/solid/`, `src/kernel/adapter.ts`)** — when a Fusion walk uncovers a genuine Kerno bug or missing CAD feature option (e.g. half-circle arc extrusion), fix it in Kerno so all users benefit.
   - **Kernel / Bridge (`kernos` or `fusion/FusionKernoBridge/FusionKernoBridge.py`)** — only when the NURBS kernel refuses valid geometry or `dump.json` v2 is missing a field.
   - **Mode:** During step-by-step debugging, tell the user which layer a failure is in before editing core Kerno or `kernos`. When the user asks to work through and fix an entire design autonomously (e.g. "fix this whole design"), go ahead and fix translator and core Kerno issues without pausing for permission on each step, then summarize every layer changed at the end.
3. **Lock in every fix with a regression test & run scoped tests:**
   - Add a minimal fixture + Vitest test in `src/fusion/` (`make-test`) so fixing one design never breaks earlier designs.
   - **Translator-only changes (`src/fusion/`):** run `npx vitest run src/fusion/` + `npx tsc --noEmit` locally (golden Fusion regression suite only; GitHub CI runs the full suite on push).
   - **Core Kerno changes (`src/sketch/`, `src/solid/`, `src/kernel/`):** run the full `Kerno` test suite (`npx vitest run`) + `npx tsc --noEmit` locally before committing.
   - **Kernel (`kernos`) changes:** run `kernos` tests + full `Kerno` test suite (which includes all Fusion golden tests).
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

## Reading & Triaging Bug Reports (Cloud & Local PC)

Bug report & feature request metadata lives in Cloudflare D1 (`mycad-db`, table `bug_reports`) and attachments (`.krno` gzipped, screenshots, videos) live in Cloudflare R2 (`mycad-designs`, prefix `bugs/`).

**Pick the right path immediately (do NOT try browser OAuth login, `/api/bugs`, or Cloudflare MCP `d1_studio`/R2 which returns transport/403 errors):**

### 1. Preferred (Cloud Agents & Local PC when `$MYCAD_ADMIN_TOKEN` is set)
Use `curl` directly against `https://mycad.space/api/admin/bugs` with `Authorization: Bearer $MYCAD_ADMIN_TOKEN` (matched against Worker secret `ADMIN_API_TOKEN`). **Never print, echo, or commit** the token value.

- **List bugs:** `curl -sS -H "Authorization: Bearer $MYCAD_ADMIN_TOKEN" "https://mycad.space/api/admin/bugs"`
- **Bug counts:** `curl -sS -H "Authorization: Bearer $MYCAD_ADMIN_TOKEN" "https://mycad.space/api/admin/bugs/count"`
- **Single bug metadata:** `curl -sS -H "Authorization: Bearer $MYCAD_ADMIN_TOKEN" "https://mycad.space/api/admin/bugs/<bugId>"`
- **Download `.krno` / video / screenshot** (always save into a scratch/temp folder outside git repos and obey `allowPublicTest` above):
  - `GET /api/admin/bugs/<bugId>/krno`
  - `GET /api/admin/bugs/<bugId>/video`
  - `GET /api/admin/bugs/<bugId>/screenshot` (or `/screenshot/<index>`)
- **Update status / notes / public reply:** `PATCH /api/admin/bugs/<bugId>` with JSON body (`status`, `adminNotes`, `publicReply`). (`DELETE` is intentionally blocked for Bearer tokens.)

### 2. Local Windows PC Fallback (when `$MYCAD_ADMIN_TOKEN` is unset)
Jesse's Windows PC is already logged into Cloudflare Wrangler OAuth (`d1:write`). **Important gotchas:**
- System `node` may be `v20.x` (Wrangler v4 requires `>= 22.12.0`), so use `npx --yes wrangler@3`.
- **Run from outside `mycad.space/`** (e.g. `Set-Location c:\Users\jesse\OneDrive\Desktop\Kerno`) — running `wrangler@3` inside `mycad.space/` fails because `mycad.space/wrangler.toml` uses v4 array syntax for `run_worker_first`.
- **Read open bugs & feature requests (D1):**
  ```powershell
  Set-Location c:\Users\jesse\OneDrive\Desktop\Kerno
  npx --yes wrangler@3 d1 execute mycad-db --remote --json --command "SELECT id, COALESCE(kind,'bug') AS kind, status, created_at, description, krno_key, krno_name, COALESCE(allow_public_test,0) AS allow_public_test, screenshot_key, screenshots_json, video_key, videos_json, admin_notes, public_reply FROM bug_reports WHERE status = 'open' ORDER BY created_at DESC LIMIT 100;"
  ```
- **Download attachments (R2)** into scratch space outside git repos (note: `.krno` objects in R2 are gzipped):
  ```powershell
  npx --yes wrangler@3 r2 object get "mycad-designs/<r2_key>" --remote --file "<scratch_path>"
  ```

### 3. Cloud Agents (when `$MYCAD_ADMIN_TOKEN` is unset)
Cloud agents have no access to Jesse's local PC or Wrangler OAuth cache and can only connect over HTTPS via `$MYCAD_ADMIN_TOKEN`. If `$MYCAD_ADMIN_TOKEN` is unset in a cloud sandbox, never ask the user to paste the token in chat — prompt for a proxy-swapped HTTP secret (`env-var="MYCAD_ADMIN_TOKEN"`, `allowed-hosts="mycad.space"`), or start the chat inside the project where `$MYCAD_ADMIN_TOKEN` is saved.

