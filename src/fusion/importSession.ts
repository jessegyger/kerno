/**
 * Fusion import session: the bridge, the designs, the manifest, and the step player.
 *
 * A step is one gcad transaction, so Next is one dispatch and Previous is one undo.
 * Nothing is written to the document until the step is applied, and a step that
 * cannot be translated stops there with a sentence instead of guessing.
 */
import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import { setHeadlessWalkSkipTess, useKernelStore } from '../kernel/client';
import { useDesignStore } from '../session/designStore';
import { documentLoops, type SketchLoop } from '../sketch/loops';
import { waitUntilKernelIdle } from '../ui/ai/regenGate';
import {
  bridgeDesigns,
  bridgeExport,
  bridgeHealth,
  bridgeWaitForExport,
  DEFAULT_BRIDGE_URL,
  setBridgeToken,
  type ExportJob,
  type FusionDesignSummary,
  type LibraryBodyInfo,
} from './bridge';
import { computeSolidBounds, matchBodiesToSolidIndices } from './bodyMatch';
import {
  allowLocalBridgeAccess,
  isLocalBridgeAccessAllowed,
  onLocalBridgeAccessAllowed,
} from './localBridgeAccess';
import { readExportManifest, readManifest, type FusionManifest, type FusionMoveTarget } from './manifest';
import { computeStepFidelity } from './solidFidelity';
import { verifyWalkAgainstStep, type StepVerifyResult } from './stepVerify';
import { saveWalkResult, summarizeWalkSteps } from './walkResultsStore';
import { readLocalDiskLibraryFile, readLocalDiskLibraryIndex } from './fusionLibraryStorage';
import { forgetImport, loadImport, rememberSkips, saveImport, type SavedStepNote } from './importStore';
import {
  asOffsetFacesStep,
  offsetShrinkNudge,
  commandsFor,
  featureGcadId,
  matchBodyIdForTarget,
  parameterCommands,
  planManifest,
  sketchGcadId,
  type PlannedStep,
} from './translate';

export type StepStatus = 'planned' | 'applied' | 'warning' | 'error' | 'skipped' | 'unsupported';

export interface ImportStep extends PlannedStep {
  status: StepStatus;
  message?: string;
  /** The transaction was dispatched, so Previous has an undo step to take. */
  written?: boolean;
  /** 0..100 geometric match against Fusion's recorded resultBodies for this step. */
  matchPct?: number;
  /** Tooltip breakdown (volume, area, faces, edges) vs Fusion. */
  matchDetail?: string;
}

export type LogLevel = 'info' | 'ok' | 'warn' | 'error';

export interface ImportLogEntry {
  id: number;
  level: LogLevel;
  title: string;
  detail?: string;
}

type BridgeState = 'idle' | 'checking' | 'online' | 'offline';

interface FusionImportState {
  open: boolean;
  minimized: boolean;

  bridgeUrl: string;
  bridgeToken: string;
  bridge: BridgeState;
  bridgeMessage: string;

  designs: FusionDesignSummary[];
  designsError: string | null;
  designsTruncated: boolean;
  designsCached: boolean;
  loadingDesigns: boolean;
  selectedId: string | null;

  job: ExportJob | null;

  manifest: FusionManifest | null;
  /** Library folder key (when opened from My Fusion Library), so Start over can reload fresh dump.json. */
  sourceLibraryKey: string | null;
  /** The Kerno design id this active walk is bound to, once started or restored. */
  boundDesignId: string | null;
  steps: ImportStep[];
  cursor: number;
  /** The new design exists and the parameters are in. */
  started: boolean;
  busy: boolean;
  autoRunning: boolean;
  error: string | null;
  /** Real 3D volumetric IoU comparison against Fusion's `model.step` once the walk completes. */
  stepVerify: StepVerifyResult | null;
  /** True while the final 3D STEP comparison is running. */
  stepVerifying: boolean;
  log: ImportLogEntry[];

  openWindow: () => void;
  closeWindow: () => void;
  minimizeWindow: () => void;
  restoreWindow: () => void;
  /** Pick up the import this design was already partway through. */
  restore: () => void;
  /** Follow active design switches/closes: restore if the design has a walk, otherwise close. */
  syncWithDesign: (designId: string | null) => void;
  forget: () => void;

  setBridgeUrl: (url: string) => void;
  setBridgeTokenValue: (token: string) => void;
  checkBridge: () => Promise<void>;
  loadDesigns: (options?: { hub?: boolean; refresh?: boolean }) => Promise<void>;
  selectDesign: (id: string) => void;
  exportSelected: () => Promise<void>;
  loadManifestText: (text: string, sourceLibraryKey?: string | null) => void;

  startImport: (options?: { reuseActiveTab?: boolean }) => Promise<void>;
  /** Reset the current walked tab to step 1 (reusing the active tab when already on it). */
  startOver: () => Promise<void>;
  fastMode: boolean;
  setFastMode: (fast: boolean) => void;
  next: () => Promise<void>;
  /** Keep applying steps until one fails or the list ends. */
  runAuto: () => Promise<void>;
  stopAuto: () => void;
  prev: () => Promise<void>;
  /** Jump to any step: rewinds if earlier (in one batch) or runs forward up to targetIndex inclusive. */
  jumpTo: (targetIndex: number) => Promise<void>;
  skip: () => Promise<void>;
  clearManifest: () => void;
  addLog: (level: LogLevel, title: string, detail?: string) => void;
  saveManifestFile: () => void;
}

let nextLogId = 1;
const sessionBodyComponents = new Map<string, string>();

function makeLazyApplyContext(doc: ReturnType<typeof useDocumentStore.getState>['document']) {
  let cachedAllLoops: SketchLoop[] | null = null;
  return {
    get loops(): SketchLoop[] {
      if (!cachedAllLoops) cachedAllLoops = documentLoops(doc, true);
      return cachedAllLoops;
    },
    loopsForSketch: (sketchId: string) =>
      documentLoops(
        {
          ...doc,
          features: doc.features.filter((f) => f.type !== 'sketch' || f.id === sketchId),
        },
        true,
      ),
    solids: useKernelStore.getState().solids,
    bodyComponents: sessionBodyComponents,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The App effect starts a rebuild after a dispatch. Give that effect a moment, then
 * wait for the worker to settle. A long import is never cut off; a hung kernel is.
 */
async function waitForRebuild(): Promise<{ ok: boolean; error?: string }> {
  await sleep(40);
  return waitUntilKernelIdle(() => useKernelStore.getState(), { settleMs: 300, timeoutMs: 120_000 });
}

function designName(manifest: FusionManifest): string {
  const name = manifest.source.designName.trim().slice(0, 80);
  return name || 'Fusion Import';
}

/** The gcad feature a step creates, if it creates one. */
export function featureIdForStep(step: PlannedStep): string {
  return step.type === 'sketch' ? sketchGcadId(step.index) : featureGcadId(step.index);
}

function withStep(steps: ImportStep[], index: number, patch: Partial<ImportStep>): ImportStep[] {
  return steps.map((step, at) => (at === index ? { ...step, ...patch } : step));
}

/** The whole import as one block, for pasting into a chat. */
export function importReport(state: {
  manifest: FusionManifest | null;
  steps: ImportStep[];
  cursor: number;
}): string {
  const { manifest, steps } = state;
  if (!manifest) return 'No Fusion design is loaded.';
  const lines: string[] = [
    `Fusion design: ${manifest.source.designName}`,
    `Design id: ${manifest.source.designId}`,
    `Exported: ${manifest.source.exportedAt || 'unknown'}`,
    `Steps: ${steps.length}, applied: ${steps.filter((step) => step.status !== 'planned').length}`,
    '',
  ];
  for (const step of steps) {
    const badge = step.status.toUpperCase();
    lines.push(`${step.index + 1}. [${badge}] ${step.type} ${step.label}`);
    if (step.message) lines.push(`   ${step.message}`);
    if (step.note) lines.push(`   note: ${step.note}`);
  }
  if (manifest.warnings.length > 0) {
    lines.push('', 'Fusion warnings:');
    for (const warning of manifest.warnings) lines.push(`- ${warning}`);
  }
  return lines.join('\n');
}

/** One step, with everything needed to reproduce and fix it. */
export function stepReport(state: { manifest: FusionManifest | null; steps: ImportStep[] }, index: number): string {
  const manifest = state.manifest;
  const step = state.steps[index];
  if (!manifest || !step) return 'That step is not loaded.';
  const source = manifest.steps[step.index];
  return [
    `Fusion import step ${index + 1} of ${state.steps.length}: ${step.label} (${step.type})`,
    `Design: ${manifest.source.designName} (${manifest.source.designId})`,
    `Status: ${step.status}`,
    step.message ? `Message: ${step.message}` : '',
    step.note ? `Note: ${step.note}` : '',
    source ? `Fusion step: ${JSON.stringify(source, null, 2)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function parseManifestText(text: string): FusionManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('That file is not JSON. Export the design again from the Fusion Import window.');
  }
  return readExportManifest(value);
}

function persistStepNotes(steps: ImportStep[], stepVerify?: StepVerifyResult | null): void {
  const skips = steps
    .filter((s) => s.status === 'skipped' || s.status === 'unsupported')
    .map((s) => s.index);
  const notes: SavedStepNote[] = steps
    .filter(
      (s): s is ImportStep & { status: SavedStepNote['status'] } =>
        s.status === 'warning' ||
        s.status === 'unsupported' ||
        s.status === 'skipped' ||
        s.status === 'error' ||
        (s.status === 'applied' && (typeof s.matchPct === 'number' || Boolean(s.matchDetail))),
    )
    .map((s) => ({
      index: s.index,
      status: s.status,
      ...(s.message ? { message: s.message } : {}),
      ...(typeof s.matchPct === 'number' ? { matchPct: s.matchPct } : {}),
      ...(s.matchDetail ? { matchDetail: s.matchDetail } : {}),
    }));
  const verifyToSave = stepVerify !== undefined ? stepVerify : useFusionImportStore.getState().stepVerify;
  rememberSkips(useDesignStore.getState().activeId, skips, notes, verifyToSave);
}

function isDefaultBodyName(bodyId: string, name?: string): boolean {
  if (!name) return true;
  const trimmed = name.trim();
  if (!trimmed || trimmed === bodyId) return true;
  if (/^Body\s*\d+$/i.test(trimmed)) return true;
  // Auto-disambiguated copies/splits like "Paracord Round Cleat Head (1)" should take Fusion's real name.
  if (/\(\d+\)$/.test(trimmed)) return true;
  return false;
}

/** Match Fusion body names from dump resultBodies / step targets onto live Kerno solids. */
function applyFusionBodyNames(step: ImportStep, manifest: FusionManifest): void {
  const source = manifest.steps[step.index];
  const fromDump = manifest.bodyHints?.[step.stepId] ?? manifest.bodyHints?.[step.label] ?? [];
  const hints: Array<{ target: FusionMoveTarget; authoritative: boolean }> = fromDump.map((target) => ({
    target,
    authoritative: true,
  }));
  if (source && source.kind === 'feature') {
    if ('targets' in source && Array.isArray(source.targets)) {
      for (const target of source.targets) hints.push({ target, authoritative: false });
    }
    if ('target' in source && source.target) {
      hints.push({ target: source.target, authoritative: false });
    }
  }
  const namedHints = hints.filter(
    (h) => typeof h.target.name === 'string' && h.target.name.trim().length > 0,
  );
  if (namedHints.length === 0) return;

  const solids = useKernelStore.getState().solids;
  if (solids.length === 0) return;

  const renamed = new Set<string>();
  for (const { target, authoritative } of namedHints) {
    const rawName = target.name!.trim();
    const comp = target.component?.trim() || step.component?.trim() || '';
    const bodyId = matchBodyIdForTarget(solids, target, 'newest', sessionBodyComponents);
    if (!bodyId || renamed.has(bodyId)) continue;
    if (comp) sessionBodyComponents.set(bodyId, comp);
    const doc = useDocumentStore.getState().document;
    const desiredName =
      comp && !rawName.startsWith(`${comp} / `) && (isDefaultBodyName(bodyId, rawName) || Object.entries(doc.bodies).some(([id, meta]) => id !== bodyId && meta.name === rawName))
        ? `${comp} / ${rawName}`
        : rawName;
    const currentName = doc.bodies[bodyId]?.name;
    if (currentName === desiredName) {
      renamed.add(bodyId);
      continue;
    }
    if (!authoritative && !isDefaultBodyName(bodyId, currentName)) continue;
    try {
      useDocumentStore.getState().dispatch({
        type: 'body.rename',
        version: 1,
        params: { id: bodyId, name: desiredName },
        meta: { source: 'ui', label: `Import: name ${desiredName}` },
      });
      renamed.add(bodyId);
    } catch {
      // Ignore if body isn't registered in doc yet.
    }
  }
}

/**
 * When a Fusion walk finishes its last step, match Kerno's resulting solids against
 * Fusion's `meta.json` final body list and hide any bodies that were hidden in Fusion
 * (e.g. leftover split halves or construction solids with `visible: false`).
 */
async function syncFinalFusionBodyVisibility(
  sourceLibraryKey: string,
  bridgeUrl: string,
  bridgeToken: string,
): Promise<void> {
  const solids = useKernelStore.getState().solids;
  if (solids.length <= 1) return;

  let metaBodies: LibraryBodyInfo[] | null = null;
  try {
    const bytes = await readLocalDiskLibraryFile(sourceLibraryKey, 'meta.json');
    if (bytes) {
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { bodies?: LibraryBodyInfo[] };
      if (Array.isArray(parsed?.bodies)) metaBodies = parsed.bodies;
    }
  } catch {
    // Fall through to Bridge lookup below.
  }

  if (!metaBodies) {
    const base = (bridgeUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
    const bases = [base];
    if (base.includes('127.0.0.1:8765')) bases.push('http://127.0.0.1:8766');
    else if (base.includes('127.0.0.1:8766')) bases.push('http://127.0.0.1:8765');
    const headers: Record<string, string> = {
      'X-Kerno-Bridge': '1',
      ...(bridgeToken ? { 'X-Kerno-Token': bridgeToken } : {}),
    };
    for (const b of bases) {
      try {
        const res = await fetch(
          `${b}/library/file?key=${encodeURIComponent(sourceLibraryKey)}&file=meta.json`,
          { headers },
        );
        if (res.ok) {
          const parsed = (await res.json()) as { bodies?: LibraryBodyInfo[] };
          if (Array.isArray(parsed?.bodies)) {
            metaBodies = parsed.bodies;
            break;
          }
        }
      } catch {
        // Try next port.
      }
    }
  }

  if (!metaBodies || metaBodies.length === 0) return;
  if (!metaBodies.some((b) => b.visible === false)) return;

  const solidBounds = computeSolidBounds(solids);
  const mapping = matchBodiesToSolidIndices(metaBodies, solidBounds, true);
  const toHide: string[] = [];
  for (let bIdx = 0; bIdx < metaBodies.length; bIdx += 1) {
    if (metaBodies[bIdx]!.visible !== false) continue;
    const sIdx = mapping[bIdx];
    if (sIdx === null || sIdx === undefined) continue;
    const solid = solids[sIdx];
    if (solid && !toHide.includes(solid.bodyId)) {
      toHide.push(solid.bodyId);
    }
  }
  // Never hide every solid in the document.
  if (toHide.length === 0 || toHide.length >= solids.length) return;
  try {
    useDocumentStore.getState().setBodiesVisible(toHide, false);
  } catch {
    // Ignore if bodies cannot be toggled.
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * After a walk finishes, load the design's exported `model.step` and compute true
 * 3D Volumetric IoU (catching swapped holes/cutouts that volume-only checks miss).
 */
async function verifyFinalWalkAgainstStep(
  sourceLibraryKey: string,
  bridgeUrl: string,
  bridgeToken: string,
): Promise<void> {
  const walkSolids = useKernelStore.getState().solids;
  if (walkSolids.length === 0) return;
  useFusionImportStore.setState({ stepVerifying: true, stepVerify: null });

  // Prefer comparing matching body sets: if Fusion exported all bodies into model.step
  // (including ones hidden in the browser tree), compare all walk bodies; if Fusion only
  // exported visible bodies into model.step, compare visible walk bodies.
  const docBodies = useDocumentStore.getState().document.bodies ?? {};
  const visibleWalk = walkSolids.filter((s) => docBodies[s.bodyId]?.visible !== false);

  let stepBytes: Uint8Array | null = null;
  try {
    stepBytes = await readLocalDiskLibraryFile(sourceLibraryKey, 'model.step');
  } catch {
    // Fall through to Bridge lookup below.
  }

  if (!stepBytes) {
    const base = (bridgeUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
    const bases = [base];
    if (base.includes('127.0.0.1:8765')) bases.push('http://127.0.0.1:8766');
    else if (base.includes('127.0.0.1:8766')) bases.push('http://127.0.0.1:8765');
    const headers: Record<string, string> = {
      'X-Kerno-Bridge': '1',
      ...(bridgeToken ? { 'X-Kerno-Token': bridgeToken } : {}),
    };
    for (const b of bases) {
      try {
        const res = await fetch(
          `${b}/library/file?key=${encodeURIComponent(sourceLibraryKey)}&file=model.step`,
          { headers },
        );
        if (res.ok) {
          stepBytes = new Uint8Array(await res.arrayBuffer());
          break;
        }
      } catch {
        // Try next port.
      }
    }
  }

  if (!stepBytes || stepBytes.byteLength === 0) return;

  try {
    const { previewImportFileViaPreviewWorker, abortActivePreview } = await import('../kernel/previewClient');
    let stepSolids: Awaited<ReturnType<typeof previewImportFileViaPreviewWorker>> | null = null;
    try {
      stepSolids = await previewImportFileViaPreviewWorker('model.step', uint8ToBase64(stepBytes));
    } finally {
      // Immediately terminate the dedicated preview worker after STEP tessellation so a second
      // full WASM heap (~400–800 MB) never lingers in the browser tab.
      abortActivePreview('STEP verification complete');
    }
    if (!stepSolids || stepSolids.length === 0) return;

    // Yield before running the 3D ray-interval check so the UI never freezes on large parts.
    await sleep(0);
    const walkTarget =
      visibleWalk.length === stepSolids.length
        ? visibleWalk
        : walkSolids.length === stepSolids.length
          ? walkSolids
          : visibleWalk.length > 0
            ? visibleWalk
            : walkSolids;
    const result = verifyWalkAgainstStep(walkTarget, stepSolids, { gridResolution: 48 });
    const cur = useFusionImportStore.getState();
    // Guard against user having reset/switched designs while STEP tessellated
    if (cur.sourceLibraryKey !== sourceLibraryKey || cur.cursor < cur.steps.length) return;

    // Keep `stepVerify` as a dedicated final summary row rather than overwriting the last
    // timeline step's badge (which makes a trailing Sketch step look like it dropped accuracy).
    useFusionImportStore.setState({ stepVerify: result, stepVerifying: false });
    persistStepNotes(cur.steps, result);
    const summary = summarizeWalkSteps(cur.steps, cur.cursor);
    if (summary) saveWalkResult(sourceLibraryKey, { ...summary, finalMatchPct: result.iouPct });
  } catch {
    // Non-fatal if preview worker or STEP parse fails.
    useFusionImportStore.setState({ stepVerifying: false });
  } finally {
    if (useFusionImportStore.getState().stepVerifying) {
      useFusionImportStore.setState({ stepVerifying: false });
    }
  }
}

const TOKEN_KEY = 'gcad.fusion.token';

/** The token lives in this browser, next to the design library. One paste, once. */
function readStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

function storeToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // A private window with no storage still works for this session.
  }
}

export const useFusionImportStore = create<FusionImportState>((set, get) => ({
  open: false,
  minimized: false,

  bridgeUrl: DEFAULT_BRIDGE_URL,
  bridgeToken: readStoredToken(),
  bridge: 'idle',
  bridgeMessage: 'Not checked yet.',

  designs: [],
  designsError: null,
  designsTruncated: false,
  designsCached: false,
  loadingDesigns: false,
  selectedId: null,

  job: null,

  manifest: null,
  sourceLibraryKey: null,
  boundDesignId: null,
  steps: [],
  cursor: 0,
  started: false,
  busy: false,
  autoRunning: false,
  fastMode: false,
  setFastMode: (fast) => set({ fastMode: fast }),
  error: null,
  stepVerify: null,
  stepVerifying: false,
  log: [],

  openWindow: () => {
    set({ open: true, minimized: false });
    // A design that was partway through an import comes back without a bridge at all,
    // unless a specific manifest (e.g. from My Fusion Library) was already loaded for this open.
    if (!get().manifest) {
      get().restore();
    }
    // Do not probe 127.0.0.1 here — public pages (mycad.space) would prompt for Local
    // Network / device access on open. Connect is an explicit user action.
  },
  closeWindow: () => set({ open: false, minimized: false }),
  minimizeWindow: () => set({ minimized: true }),
  restoreWindow: () => set({ minimized: false }),

  restore: () => {
    const designId = useDesignStore.getState().activeId;
    const saved = loadImport(designId);
    if (!saved || !designId) return;
    const current = get().manifest;
    if (current && get().boundDesignId === designId && current.source.designId === saved.manifest.source.designId) return;
    try {
      const parsed = readManifest(saved.manifest);
      const manifest: FusionManifest = {
        ...parsed,
        ...(saved.manifest.stepExpectations ? { stepExpectations: saved.manifest.stepExpectations } : {}),
        ...(saved.manifest.bodyHints ? { bodyHints: saved.manifest.bodyHints } : {}),
      };
      const planned = planManifest(manifest);
      const present = new Set(useDocumentStore.getState().document.features.map((feature) => feature.id));
      const skips = new Set(saved.skips ?? []);
      const notesByIndex = new Map((saved.notes ?? []).map((n) => [n.index, n]));
      const steps: ImportStep[] = planned.map((step) => {
        const id = step.type === 'sketch' ? sketchGcadId(step.index) : featureGcadId(step.index);
        const savedNote = notesByIndex.get(step.index);
        const fidelityPatch = savedNote
          ? {
              ...(typeof savedNote.matchPct === 'number' ? { matchPct: savedNote.matchPct } : {}),
              ...(savedNote.matchDetail ? { matchDetail: savedNote.matchDetail } : {}),
            }
          : {};
        if (present.has(id)) {
          if (savedNote?.status === 'warning') {
            return { ...step, status: 'warning', message: savedNote.message, written: true, ...fidelityPatch };
          }
          return { ...step, status: 'applied', written: true, ...fidelityPatch };
        }
        if (savedNote && (savedNote.status === 'unsupported' || savedNote.status === 'skipped')) {
          return { ...step, status: savedNote.status, message: savedNote.message, ...fidelityPatch };
        }
        if (skips.has(step.index)) {
          if (step.build.kind === 'unsupported') {
            return { ...step, status: 'unsupported', message: step.build.reason };
          }
          return { ...step, status: 'skipped', message: 'Skipped before the reload.' };
        }
        return { ...step, status: 'planned' };
      });
      const nextPlanned = steps.findIndex((step) => step.status === 'planned');
      const cursor = nextPlanned === -1 ? steps.length : nextPlanned;
      set({
        manifest,
        boundDesignId: designId,
        sourceLibraryKey: saved.sourceLibraryKey ?? get().sourceLibraryKey,
        steps,
        cursor,
        started: true,
        autoRunning: false,
        job: null,
        error: null,
        stepVerify: saved?.stepVerify ?? null,
        stepVerifying: false,
      });
      get().addLog(
        'ok',
        `Resumed ${manifest.source.designName}`,
        `${steps.filter((step) => step.written).length} step(s) already in this design`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ error: message });
      get().addLog('error', 'That saved import did not load', message);
    }
  },

  syncWithDesign: (designId) => {
    const state = get();
    // Do not interrupt startImport while it is creating the new design.
    if (state.busy) return;
    if (!designId) {
      if (state.started || state.boundDesignId) {
        set({
          open: false,
          minimized: false,
          manifest: null,
          boundDesignId: null,
          steps: [],
          cursor: 0,
          started: false,
          autoRunning: false,
          job: null,
          error: null,
        });
      }
      return;
    }
    if (state.boundDesignId === designId && state.manifest) return;
    const saved = loadImport(designId);
    if (saved) {
      get().restore();
      set({ open: true, minimized: false });
      return;
    }
    // Switched to (or fell back to after closing) a design that has no saved walk.
    if (state.started || state.boundDesignId) {
      set({
        open: false,
        minimized: false,
        manifest: null,
        boundDesignId: null,
        steps: [],
        cursor: 0,
        started: false,
        autoRunning: false,
        job: null,
        error: null,
        stepVerify: null,
        stepVerifying: false,
      });
    }
  },

  forget: () => {
    forgetImport(useDesignStore.getState().activeId);
    set({
      open: false,
      minimized: false,
      manifest: null,
      boundDesignId: null,
      steps: [],
      cursor: 0,
      started: false,
      autoRunning: false,
      job: null,
      error: null,
    });
    get().addLog('info', 'Converted to a regular Kerno design (unlinked from Sketch Walker)', undefined);
  },

  setBridgeUrl: (url) => set({ bridgeUrl: url.trim() || DEFAULT_BRIDGE_URL, bridge: 'idle', bridgeMessage: 'Not checked yet.' }),

  setBridgeTokenValue: (token) => {
    const trimmed = token.trim();
    storeToken(trimmed);
    setBridgeToken(trimmed);
    set({ bridgeToken: trimmed });
  },

  addLog: (level, title, detail) =>
    set((state) => ({
      log: [{ id: nextLogId++, level, title, ...(detail ? { detail } : {}) }, ...state.log].slice(0, 60),
    })),

  checkBridge: async () => {
    allowLocalBridgeAccess();
    const url = get().bridgeUrl;
    set({ bridge: 'checking', bridgeMessage: 'Asking Fusion…' });
    try {
      const health = await bridgeHealth(url);
      set({
        bridge: 'online',
        bridgeMessage: `Connected to ${health.product} ${health.version}.`,
      });
      get().addLog('ok', 'Bridge connected', health.product);
      await get().loadDesigns();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ bridge: 'offline', bridgeMessage: message });
      get().addLog('error', 'Bridge is not answering', message);
    }
  },

  loadDesigns: async (options) => {
    const url = get().bridgeUrl;
    const hub = options?.hub === true;
    set({ loadingDesigns: true, designsError: null });
    if (hub) get().addLog('info', 'Searching the Fusion hub', 'This walks your projects and makes Fusion busy for a few seconds.');
    try {
      const listed = await bridgeDesigns(url, options);
      const designs = listed.designs;
      set({
        designs,
        loadingDesigns: false,
        designsError: null,
        designsTruncated: listed.truncated,
        designsCached: listed.cached,
        selectedId: get().selectedId && designs.some((design) => design.id === get().selectedId)
          ? get().selectedId
          : designs[0]?.id ?? null,
      });
      const what = hub ? `${designs.length} design(s)${listed.truncated ? ' (hub walk stopped early)' : ''}` : `${designs.length} open document(s)`;
      get().addLog('info', what, undefined);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ loadingDesigns: false, designsError: message, designs: [] });
      get().addLog('error', hub ? 'The hub did not answer' : 'Could not list designs', message);
    }
  },

  selectDesign: (id) => set({ selectedId: id }),

  exportSelected: async () => {
    const { selectedId, bridgeUrl, busy } = get();
    if (busy || !selectedId) return;
    const design = get().designs.find((item) => item.id === selectedId);
    set({ busy: true, error: null, job: { id: '', state: 'queued' } });
    try {
      const started = await bridgeExport(bridgeUrl, selectedId);
      const finished = await bridgeWaitForExport(bridgeUrl, started.id, (progress) => set({ job: progress }));
      if (finished.state === 'failed') throw new Error(finished.message ?? 'Fusion could not export that design.');
      const manifest = readManifest(finished.manifest);
      const steps = planManifest(manifest).map((step): ImportStep => ({ ...step, status: 'planned' }));
      set({
        manifest,
        steps,
        cursor: 0,
        started: false,
        job: finished,
        busy: false,
        error: null,
      });
      get().addLog('ok', `Exported ${design?.name ?? manifest.source.designName}`, `${manifest.steps.length} step(s)`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ busy: false, error: message, job: null });
      get().addLog('error', 'Export failed', message);
    }
  },

  loadManifestText: (text, sourceLibraryKey = null) => {
    try {
      const manifest = parseManifestText(text);
      const steps = planManifest(manifest).map((step): ImportStep => ({ ...step, status: 'planned' }));
      set({
        manifest,
        sourceLibraryKey,
        boundDesignId: null,
        steps,
        cursor: 0,
        started: false,
        autoRunning: false,
        error: null,
        job: null,
      });
      get().addLog('ok', `Loaded ${manifest.source.designName}`, `${manifest.steps.length} step(s)`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ error: message });
      get().addLog('error', 'That manifest did not load', message);
    }
  },

  startImport: async (options) => {
    const manifest = get().manifest;
    if (!manifest || get().busy) return;
    sessionBodyComponents.clear();
    set({ busy: true, error: null });
    try {
      const importedName = designName(manifest);
      const activeId = useDesignStore.getState().activeId;
      const canReuse = Boolean(options?.reuseActiveTab) && Boolean(activeId);
      if (canReuse) {
        const curDoc = useDocumentStore.getState().document;
        const fresh = createNewDocument(curDoc.name || importedName);
        fresh.id = curDoc.id;
        useKernelStore.getState().clearForDocumentSwitch();
        useDocumentStore.getState().reset(fresh);
      } else {
        // A new ephemeral design, so the import never lands on top of the part being drawn
        // and never clutters saved designs unless the user explicitly saves it.
        await useDesignStore.getState().newDesign(importedName, { ephemeral: true });
        if (useDocumentStore.getState().document.name !== importedName) {
          useDesignStore.getState().renameActive(importedName);
        }
      }
      const idle = await waitForRebuild();
      if (!idle.ok) throw new Error(idle.error ?? 'The new design did not rebuild.');

      const parameters = parameterCommands(manifest);
      if (parameters.length > 0) {
        useDocumentStore.getState().dispatchTransaction({
          label: 'Fusion parameters',
          commands: parameters,
        });
        const settled = await waitForRebuild();
        if (!settled.ok) throw new Error(settled.error ?? 'The parameters did not rebuild.');
      }

      const designId = useDesignStore.getState().activeId;
      set({
        boundDesignId: designId,
        steps: planManifest(manifest).map((step): ImportStep => ({ ...step, status: 'planned' })),
        cursor: 0,
        started: true,
        busy: false,
        error: null,
        stepVerify: null,
        stepVerifying: false,
      });
      // The manifest is tied to this design, so reopening it resumes here.
      if (designId) {
        saveImport({
          gcadDesignId: designId,
          fusionDesignId: manifest.source.designId,
          designName: manifest.source.designName,
          sourceLibraryKey: get().sourceLibraryKey,
          skips: [],
          manifest,
        });
      }
      get().addLog('ok', `Started ${designName(manifest)}`, `${parameters.length} parameter(s), ${manifest.steps.length} step(s)`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({ busy: false, error: message });
      get().addLog('error', 'Could not start the import', message);
    }
  },

  next: async () => {
    const { steps, cursor, manifest, started, busy } = get();
    if (!manifest || !started || busy) return;
    const step = steps[cursor];
    if (!step) return;

    if (step.build.kind === 'unsupported') {
      const nextSteps = withStep(steps, cursor, { status: 'unsupported', message: step.build.reason });
      set({ steps: nextSteps, cursor: cursor + 1 });
      persistStepNotes(nextSteps);
      get().addLog('warn', `${step.label} skipped`, step.build.reason);
      return;
    }

    // A reload, or a Previous that removed the step, can leave the design already
    // holding this feature. Applying it again would mint a duplicate id.
    const featureId = featureIdForStep(step);
    if (useDocumentStore.getState().document.features.some((feature) => feature.id === featureId)) {
      set({
        steps: withStep(steps, cursor, {
          status: step.note ? 'warning' : 'applied',
          written: true,
          ...(step.note ? { message: step.note } : {}),
        }),
        cursor: cursor + 1,
      });
      get().addLog('info', `${step.label} is already in this design`, undefined);
      return;
    }

    set({ busy: true, error: null });
    try {
      const doc = useDocumentStore.getState().document;
      const prevBodyIds = new Set(useKernelStore.getState().solids.map((s) => s.bodyId));
      const commands = commandsFor(step, manifest, makeLazyApplyContext(doc));
      useDocumentStore.getState().dispatchTransaction({
        label: `Fusion: ${step.label}`,
        commands,
      });
      set({ steps: withStep(get().steps, cursor, { status: 'applied', written: true }), cursor: cursor + 1 });

      const featureId = step.type === 'sketch' ? sketchGcadId(step.index) : featureGcadId(step.index);
      const stepFeatureIds = new Set<string>([featureId]);
      for (const cmd of commands) {
        const cid = (cmd.params as { id?: unknown } | undefined)?.id;
        if (typeof cid === 'string' && cid.length > 0) stepFeatureIds.add(cid);
      }
      const idle = await waitForRebuild();
      const matchingReports = useKernelStore
        .getState()
        .features.filter((item) => stepFeatureIds.has(item.id) || item.id.startsWith(`${featureId}_b`));
      const report =
        matchingReports.find((item) => item.status === 'error') ??
        matchingReports.find((item) => item.status === 'warning') ??
        matchingReports.find((item) => item.id === featureId) ??
        matchingReports[0];

      // A kernel refusal can arrive either way: as this feature's status, or as a failed
      // rebuild when a body it left behind will not tessellate. Both are worth a retry.
      const failure = !idle.ok
        ? idle.error ?? 'The rebuild failed.'
        : report?.status === 'error'
          ? report.statusMessage || 'Kerno could not build this step.'
          : null;
      if (failure) {
        const source = manifest.steps[step.index];
        // A face cannot be pulled in past the whole thickness of the material behind it:
        // the faces around it vanish and the kernel refuses. Pull half way and say so.
        const offsets = asOffsetFacesStep(source);
        const shrink = offsets ? offsetShrinkNudge(source, failure) : null;
        if (shrink && offsets) {
          const full = offsets.distance ?? '0 mm';
          const numeric = Number(full.replace(/[^0-9.-]/g, ''));
          const unitText = full.replace(/[0-9.-]/g, '').trim() || 'mm';
          const half = `${(numeric / 2).toFixed(3)} ${unitText}`;
          try {
            const current = useDocumentStore.getState().document;
            const partial = commandsFor(
              step,
              manifest,
              makeLazyApplyContext(current),
              { distance: half },
            );
            useDocumentStore.getState().dispatchTransaction({
              label: `Import: ${step.label} pulled half way`,
              commands: [
                { type: 'feature.delete', version: 1, params: { id: featureId } },
                ...partial,
              ],
            });
            const halfIdle = await waitForRebuild();
            const halfReport = useKernelStore.getState().features.find((item) => item.id === featureId);
            if (halfIdle.ok && halfReport && halfReport.status !== 'error') {
              const note = `${source.name}: the face was pulled ${half} of ${full}. The kernel cannot take a face past the whole thickness of the material behind it, so the rest is left for you.`;
              set({ steps: withStep(get().steps, cursor, { status: 'warning', message: note }) });
              get().addLog('warn', `${step.label} pulled half way`, note);
              return;
            }
          } catch {
            // Fall through to the original failure.
          }
        }
        // A flush cut stays at the distance Fusion sent. The kernel call may offset the
        // tool and then drop that offset. It does not rewrite this step's distance.
        // A step gcad cannot express yet is a gap, not a reason to stop the whole
        // timeline: report it and carry on, so the rest of the design still builds.
        const leftOut = [
          /has no name in (?:Kerno|gcad) yet/i,
          /could not find the face Fusion used/i,
          /offset faces do not close the part again/i,
        ].some((pattern) => pattern.test(failure)) || ((source && 'type' in source && (source.type === 'offsetfaces' || source.type === 'deleteface')) && (/^(fuse|cut):/i.test(failure) || /could not close the gap/i.test(failure)));
        const roundStep = Boolean(source && 'type' in source && (source.type === 'chamfer' || source.type === 'fillet'));
        // When a multi-edge fillet chain fails because a continuation edge hits a kernel
        // corner/round limit while the primary straight edges succeed, try the valid straight
        // subset at the requested radius BEFORE clamping down to a tiny setback.
        const filletCmds = commands.filter((c) => c.type === 'solid.fillet');
        if (
          source &&
          'type' in source &&
          source.type === 'fillet' &&
          /fillet failed|could not build|would overlap|largest possible setback/i.test(failure) &&
          filletCmds.length === 1
        ) {
          const origCmd = filletCmds[0]!;
          const origParams = origCmd.params as {
            edges?: Array<{ kind?: string; body?: string; name?: string; signature?: { geomType?: string } }>;
            [k: string]: unknown;
          };
          const origEdges = Array.isArray(origParams.edges) ? origParams.edges : [];
          if (origEdges.length > 1) {
            const solidsBefore = useKernelStore.getState().solids;
            const isStraightPoints = (pts: Float32Array): boolean => {
              if (pts.length < 6) return false;
              if (pts.length === 6) return true;
              const ax = pts[0]!, ay = pts[1]!, az = pts[2]!;
              const bx = pts[pts.length - 3]!, by = pts[pts.length - 2]!, bz = pts[pts.length - 1]!;
              const dx = bx - ax, dy = by - ay, dz = bz - az;
              const len = Math.hypot(dx, dy, dz);
              if (len < 1e-6) return false;
              for (let k = 3; k < pts.length - 3; k += 3) {
                const px = pts[k]! - ax, py = pts[k + 1]! - ay, pz = pts[k + 2]! - az;
                const cx = py * dz - pz * dy, cy = pz * dx - px * dz, cz = px * dy - py * dx;
                if (Math.hypot(cx, cy, cz) / len > 1e-2) return false;
              }
              return true;
            };
            const edgeLength = (ref: (typeof origEdges)[number]): number => {
              const sig = ref.signature as { size?: number } | undefined;
              if (typeof sig?.size === 'number' && sig.size > 0) return sig.size;
              const solid = solidsBefore.find((s) => s.bodyId === ref.body);
              const edge = solid?.edges.find((e) => e.edgeName === ref.name);
              if (!edge || edge.points.length < 6) return 0;
              const pts = edge.points;
              return Math.hypot(
                pts[pts.length - 3]! - pts[0]!,
                pts[pts.length - 2]! - pts[1]!,
                pts[pts.length - 1]! - pts[2]!,
              );
            };
            const lineEdges = origEdges.filter((ref) => {
              if (ref.kind !== 'topo' || !ref.body || !ref.name) return false;
              if (ref.signature?.geomType === 'line') return true;
              const solid = solidsBefore.find((s) => s.bodyId === ref.body);
              const edge = solid?.edges.find((e) => e.edgeName === ref.name);
              return Boolean(edge && !edge.isSmooth && isStraightPoints(edge.points));
            });
            const reqRadius = Number(String(origParams.radius ?? '0').replace(/[^0-9.-]/g, '')) || 0;
            const nonBlendLineEdges = lineEdges.filter((ref) => !ref.name?.includes('/blend'));
            const longLineEdges = reqRadius > 0 ? lineEdges.filter((ref) => edgeLength(ref) >= reqRadius * 2) : [];
            const subsets = [
              ...(lineEdges.length > 0 && lineEdges.length < origEdges.length ? [lineEdges] : []),
              ...(nonBlendLineEdges.length > 0 && nonBlendLineEdges.length < lineEdges.length ? [nonBlendLineEdges] : []),
              ...(longLineEdges.length > 0 && longLineEdges.length < lineEdges.length ? [longLineEdges] : []),
            ];
            for (const subset of subsets) {
              try {
                const subCmd = { ...origCmd, params: { ...origParams, edges: subset, tangentChain: false } };
                const hasExisting = useDocumentStore.getState().document.features.some((f) => f.id === featureId);
                useDocumentStore.getState().dispatchTransaction({
                  label: `Import: ${step.label} partial edges`,
                  commands: [
                    ...(hasExisting ? [{ type: 'feature.delete' as const, version: 1 as const, params: { id: featureId } }] : []),
                    subCmd,
                  ],
                });
                const settled = await waitForRebuild();
                const again = useKernelStore.getState().features.find((item) => item.id === featureId);
                if (settled.ok && again && again.status !== 'error') {
                  const note = `${step.label}: applied ${subset.length} of ${origEdges.length} edge(s); skipped ${origEdges.length - subset.length} continuation edge(s) that could not solve at this radius.`;
                  const nextSteps = withStep(get().steps, cursor, { status: 'warning', message: note });
                  set({ steps: nextSteps });
                  persistStepNotes(nextSteps);
                  get().addLog('warn', `${step.label} applied partially`, note);
                  return;
                }
              } catch {
                // Try next subset or fall through to clamp / unsupported.
              }
            }
          }
        }
        // A round or a chamfer bigger than the material beside it is clamped to the value
        // the kernel itself reports as possible, and the row says it was clamped.
        const room = /largest possible setback here: ([\d.]+)/i.exec(failure);
        if (room && roundStep) {
          const limit = `${Math.max(0.05, Number(room[1]) * 0.98).toFixed(3)} mm`;
          try {
            const current = useDocumentStore.getState().document;
            const clampCommands = commandsFor(
              step,
              manifest,
              makeLazyApplyContext(current),
              { distance: limit },
            );
            const hasExisting = current.features.some((f) => f.id === featureId);
            useDocumentStore.getState().dispatchTransaction({
              label: `Import: ${step.label} clamped`,
              commands: [
                ...(hasExisting ? [{ type: 'feature.delete' as const, version: 1 as const, params: { id: featureId } }] : []),
                ...clampCommands,
              ],
            });
            const settled = await waitForRebuild();
            const again = useKernelStore.getState().features.find((item) => item.id === featureId);
            if (settled.ok && again && again.status !== 'error') {
              const note = `${step.label}: ${limit} is the most the edges allow, so the step was clamped to it.`;
              const nextSteps = withStep(get().steps, cursor, { status: 'warning', message: note });
              set({ steps: nextSteps });
              persistStepNotes(nextSteps);
              get().addLog('warn', `${step.label} clamped to ${limit}`, note);
              return;
            }
          } catch {
            // Fall through to unsupported / original failure.
          }
        }
        // A round or chamfer the kernel will not take even at the setback it reports is
        // left out with the reason, so the rest of the timeline still builds.
        if (leftOut || (roundStep && /largest possible setback|too large/i.test(failure))) {
          if (useDocumentStore.getState().document.features.some((f) => f.id === featureId)) {
            useDocumentStore.getState().dispatch({
              type: 'feature.delete',
              version: 1,
              params: { id: featureId },
              meta: { source: 'ui', label: `Import: leave out ${step.label}` },
            });
            await waitForRebuild();
          }
          const nextSteps = withStep(get().steps, cursor, { status: 'unsupported', message: failure });
          set({ steps: nextSteps });
          persistStepNotes(nextSteps);
          get().addLog('warn', `${step.label} left out`, failure);
          return;
        }
        set({ steps: withStep(get().steps, cursor, { status: 'error', message: failure }) });
        get().addLog('error', `${step.label} failed`, failure);
        return;
      }

      if (step.component) {
        for (const s of useKernelStore.getState().solids) {
          if (!prevBodyIds.has(s.bodyId)) sessionBodyComponents.set(s.bodyId, step.component);
        }
      }
      const stepExpectation =
        manifest.stepExpectations?.[step.stepId] ?? manifest.stepExpectations?.[step.label];
      if (!report) {
        await sleep(80);
        const retryReport = useKernelStore.getState().features.find((item) => item.id === featureId);
        if (retryReport) {
          if (retryReport.status === 'error') {
            const msg = retryReport.statusMessage || 'Kerno reported an error.';
            set({ steps: withStep(get().steps, cursor, { status: 'error', message: msg }) });
            get().addLog('error', `${step.label} failed`, msg);
            return;
          }
          const fidelity = computeStepFidelity(useKernelStore.getState().solids, stepExpectation);
          const fidelityPatch = fidelity ? { matchPct: fidelity.matchPct, matchDetail: fidelity.detail } : {};
          if (retryReport.status === 'warning') {
            const msg = retryReport.statusMessage || 'Built with a warning.';
            applyFusionBodyNames(step, manifest);
            const nextSteps = withStep(get().steps, cursor, { status: 'warning', message: msg, ...fidelityPatch });
            set({ steps: nextSteps });
            persistStepNotes(nextSteps);
            get().addLog('warn', `${step.label} built with a warning`, msg);
            return;
          }
          applyFusionBodyNames(step, manifest);
          const nextSteps = withStep(get().steps, cursor, { status: 'applied', message: undefined, ...fidelityPatch });
          set({ steps: nextSteps });
          persistStepNotes(nextSteps);
          return;
        }
        // Kernel settled with ok=true and no error status (e.g. no-op fillet on already-smooth edges).
        applyFusionBodyNames(step, manifest);
        const noopFidelity = computeStepFidelity(useKernelStore.getState().solids, stepExpectation);
        const noopPatch = noopFidelity ? { matchPct: noopFidelity.matchPct, matchDetail: noopFidelity.detail } : {};
        const nextSteps = withStep(get().steps, cursor, { status: 'applied', message: undefined, ...noopPatch });
        set({ steps: nextSteps });
        persistStepNotes(nextSteps);
        return;
      }
      const stepFidelity = computeStepFidelity(useKernelStore.getState().solids, stepExpectation);
      const fidelityPatch = stepFidelity ? { matchPct: stepFidelity.matchPct, matchDetail: stepFidelity.detail } : {};
      if (report.status === 'warning') {
        const message = report.statusMessage || 'Built with a warning.';
        applyFusionBodyNames(step, manifest);
        const nextSteps = withStep(get().steps, cursor, { status: 'warning', message, ...fidelityPatch });
        set({ steps: nextSteps });
        persistStepNotes(nextSteps);
        get().addLog('warn', `${step.label} built with a warning`, message);
      } else if (
        step.note &&
        !/symmetric distance as the whole width/i.test(step.note) &&
        !/Rotation taken from the Fusion transform about the world origin/i.test(step.note)
      ) {
        // Built, but the step itself knows something is missing (a dropped curve, say).
        applyFusionBodyNames(step, manifest);
        const nextSteps = withStep(get().steps, cursor, { status: 'warning', message: step.note, ...fidelityPatch });
        set({ steps: nextSteps });
        persistStepNotes(nextSteps);
        get().addLog('warn', `${step.label} came across with a gap`, step.note);
      } else {
        applyFusionBodyNames(step, manifest);
        const nextSteps = withStep(get().steps, cursor, { status: 'applied', message: undefined, ...fidelityPatch });
        set({ steps: nextSteps });
        persistStepNotes(nextSteps);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Nothing was written: the cursor stays so Next retries this same step.
      set({ steps: withStep(get().steps, cursor, { status: 'error', message }), error: message });
      get().addLog('error', `${step.label} did not run`, message);
    } finally {
      // Hide completed sketches so leftover construction/reference/final sketches don't clutter
      // the viewport (and heavy spline sketches don't keep re-rendering on later steps).
      const afterNow = get();
      const finishedWalk = afterNow.cursor >= afterNow.steps.length && afterNow.steps.length > 0;
      const keepSketchId = !finishedWalk && step.type === 'sketch' ? featureId : null;
      const docStore = useDocumentStore.getState();
      for (const feat of docStore.document.features) {
        if (feat.type === 'sketch' && feat.visible !== false && feat.id !== keepSketchId) {
          docStore.setFeatureVisible(feat.id, false);
        }
      }
      set({ busy: false });
      const after = get();
      if (after.sourceLibraryKey) {
        const summary = summarizeWalkSteps(after.steps, after.cursor);
        if (summary) saveWalkResult(after.sourceLibraryKey, summary);
        if (after.cursor >= after.steps.length && after.steps.length > 0) {
          void syncFinalFusionBodyVisibility(after.sourceLibraryKey, after.bridgeUrl, after.bridgeToken).then(() =>
            verifyFinalWalkAgainstStep(after.sourceLibraryKey!, after.bridgeUrl, after.bridgeToken),
          );
        }
      }
    }
  },

  prev: async () => {
    const { steps, cursor, busy } = get();
    if (busy || cursor === 0) return;
    const index = cursor - 1;
    const step = steps[index];
    if (!step) return;
    set({ busy: true });
    try {
      // Not undo(): a reopened design starts with an empty undo stack, so that would
      // move the marker and leave the geometry behind. Delete the feature by id.
      const featureId = featureIdForStep(step);
      const exists = useDocumentStore.getState().document.features.some((feature) => feature.id === featureId);
      if (exists) {
        useDocumentStore.getState().dispatch({
          type: 'feature.delete',
          version: 1,
          params: { id: featureId },
          meta: { source: 'ui', label: `Import: step back over ${step.label}` },
        });
        // If we just stepped back over an extrude (or landed back on a sketch), turn the sketch back on.
        const revealSketchIds = new Set<string>();
        const prevStep = steps[index - 1];
        if (prevStep?.type === 'sketch') revealSketchIds.add(sketchGcadId(prevStep.index));
        const source = get().manifest?.steps[step.index];
        if (source && source.kind === 'feature' && source.type === 'extrude' && 'sketchStepId' in source) {
          const skIdx = get().manifest?.steps.findIndex((s) => s.id === source.sketchStepId) ?? -1;
          if (skIdx >= 0) revealSketchIds.add(sketchGcadId(skIdx));
        }
        for (const sid of revealSketchIds) {
          if (useDocumentStore.getState().document.features.some((f) => f.id === sid && f.visible === false)) {
            useDocumentStore.getState().dispatch({
              type: 'sketch.reveal',
              version: 1,
              params: { id: sid },
              meta: { source: 'ui', label: 'Import: reveal sketch' },
            });
          }
        }
        await waitForRebuild();
      }
      set({
        steps: withStep(get().steps, index, { status: 'planned', message: undefined, written: false }),
        cursor: index,
        error: null,
      });
    } finally {
      set({ busy: false });
      const after = get();
      if (after.sourceLibraryKey) {
        const summary = summarizeWalkSteps(after.steps, after.cursor);
        if (summary) saveWalkResult(after.sourceLibraryKey, summary);
        if (after.cursor >= after.steps.length && after.steps.length > 0) {
          void syncFinalFusionBodyVisibility(after.sourceLibraryKey, after.bridgeUrl, after.bridgeToken).then(() =>
            verifyFinalWalkAgainstStep(after.sourceLibraryKey!, after.bridgeUrl, after.bridgeToken),
          );
        }
      }
    }
  },

  startOver: async () => {
    if (get().busy) return;
    sessionBodyComponents.clear();
    // Reload fresh dump.json (or manifest.json) from the local Fusion library or live Bridge
    // when available, so Start over always picks up the latest export/translator instead of
    // reusing a stale manifest persisted in localStorage from an earlier run.
    const current = get().manifest;
    let key = get().sourceLibraryKey;
    const bridgeBase = (get().bridgeUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
    const bridgeBases = [bridgeBase];
    if (bridgeBase.includes('127.0.0.1:8765')) bridgeBases.push('http://127.0.0.1:8766');
    else if (bridgeBase.includes('127.0.0.1:8766')) bridgeBases.push('http://127.0.0.1:8765');
    const tok = get().bridgeToken;
    const reqHeaders: Record<string, string> = {
      'X-Kerno-Bridge': '1',
      ...(tok ? { 'X-Kerno-Token': tok } : {}),
    };

    const matchDesignKey = (designs: Record<string, { key?: string; designId?: string; name?: string }>) => {
      if (!current) return null;
      const entries = Object.values(designs);
      const byId = current.source.designId
        ? entries.find((d) => d.designId === current.source.designId)
        : undefined;
      const byName = !byId && current.source.designName
        ? entries.find((d) => d.name === current.source.designName)
        : undefined;
      return byId?.key ?? byName?.key ?? null;
    };

    if (!key && current) {
      try {
        const index = await readLocalDiskLibraryIndex();
        if (index?.designs) key = matchDesignKey(index.designs);
      } catch {
        // Offline or no local disk library handle; try live Bridge below.
      }
    }
    if (!key && current) {
      for (const base of bridgeBases) {
        try {
          const res = await fetch(`${base}/library`, { headers: reqHeaders });
          if (res.ok) {
            const data = (await res.json()) as { library?: { designs?: Record<string, { key?: string; designId?: string; name?: string }> } };
            if (data?.library?.designs) {
              key = matchDesignKey(data.library.designs);
              if (key) break;
            }
          }
        } catch {
          // Try next port
        }
      }
    }
    if (key) {
      let freshText: string | null = null;
      try {
        const freshBytes =
          (await readLocalDiskLibraryFile(key, 'dump.json')) ??
          (await readLocalDiskLibraryFile(key, 'manifest.json'));
        if (freshBytes) freshText = new TextDecoder().decode(freshBytes);
      } catch {
        // Fall back to live Bridge
      }
      if (!freshText) {
        for (const base of bridgeBases) {
          for (const file of ['dump.json', 'manifest.json']) {
            try {
              const res = await fetch(
                `${base}/library/file?key=${encodeURIComponent(key)}&file=${encodeURIComponent(file)}`,
                { headers: reqHeaders },
              );
              if (res.ok) {
                freshText = await res.text();
                break;
              }
            } catch {
              // Try next
            }
          }
          if (freshText) break;
        }
      }
      if (freshText) {
        try {
          const freshManifest = parseManifestText(freshText);
          set({
            manifest: freshManifest,
            sourceLibraryKey: key,
            steps: planManifest(freshManifest).map((step): ImportStep => ({ ...step, status: 'planned' })),
            cursor: 0,
            error: null,
          });
        } catch {
          // Fall back to existing in-memory manifest if reload fails.
        }
      }
    }
    await get().startImport({ reuseActiveTab: true });
  },

  runAuto: async () => {
    if (get().busy || get().autoRunning) return;
    const useFast = get().fastMode;
    set({ autoRunning: true, error: null });
    if (useFast) setHeadlessWalkSkipTess(true);
    try {
      for (;;) {
        const state = get();
        if (!state.autoRunning) break;
        if (!state.manifest || !state.started) break;
        const step = state.steps[state.cursor];
        if (!step) break;
        await state.next();
        const after = get();
        const done = after.steps[step.index] ?? after.steps[after.cursor - 1];
        // A skip is expected; a refusal is where a person needs to look.
        if (!done) break;
        if (done.status === 'error') break;
        if (after.cursor === state.cursor) break;
        // Yield a frame between auto-run steps so the browser paints progress and stays responsive.
        await sleep(useFast ? 0 : 16);
      }
    } finally {
      if (useFast) {
        setHeadlessWalkSkipTess(false);
      }
      set({ autoRunning: false });
    }
  },

  stopAuto: () => set({ autoRunning: false }),

  jumpTo: async (targetIndex: number) => {
    const state = get();
    if (state.busy || state.autoRunning || !state.manifest || !state.started) return;
    const clamped = Math.max(0, Math.min(targetIndex, state.steps.length - 1));
    const desiredCursor = clamped + 1;
    if (desiredCursor === state.cursor) return;

    if (desiredCursor < state.cursor) {
      // Rewind: delete all features after `clamped` in reverse order in one transaction.
      set({ busy: true, error: null });
      try {
        const existingIds = new Set(useDocumentStore.getState().document.features.map((f) => f.id));
        const deleteCommands = [];
        for (let i = state.cursor - 1; i >= desiredCursor; i -= 1) {
          const step = state.steps[i];
          if (!step) continue;
          const fid = featureIdForStep(step);
          if (existingIds.has(fid)) {
            deleteCommands.push({
              type: 'feature.delete' as const,
              version: 1 as const,
              params: { id: fid },
            });
          }
        }
        if (deleteCommands.length > 0) {
          const tipStep = state.steps[clamped];
          const revealCommands =
            tipStep?.type === 'sketch' &&
            existingIds.has(sketchGcadId(tipStep.index))
              ? [
                  {
                    type: 'sketch.reveal' as const,
                    version: 1 as const,
                    params: { id: sketchGcadId(tipStep.index) },
                  },
                ]
              : [];
          useDocumentStore.getState().dispatchTransaction({
            label: `Import: jump back to ${state.steps[clamped]?.label ?? `step ${clamped + 1}`}`,
            commands: [...deleteCommands, ...revealCommands],
          });
          await waitForRebuild();
        }
        const nextSteps = get().steps.map((s, idx) =>
          idx >= desiredCursor ? { ...s, status: 'planned' as const, message: undefined, written: false } : s,
        );
        set({ steps: nextSteps, cursor: desiredCursor, error: null });
        persistStepNotes(nextSteps);
      } finally {
        set({ busy: false });
      }
      return;
    }

    // Jump forward: run steps until we reach `desiredCursor` or hit an error.
    set({ autoRunning: true, error: null });
    try {
      while (get().autoRunning && get().cursor < desiredCursor) {
        const cur = get();
        const step = cur.steps[cur.cursor];
        if (!step) break;
        await cur.next();
        const after = get();
        const done = after.steps[step.index] ?? after.steps[after.cursor - 1];
        if (!done || done.status === 'error' || after.cursor === cur.cursor) break;
      }
    } finally {
      set({ autoRunning: false });
    }
  },

  skip: async () => {
    const { steps, cursor, busy } = get();
    if (busy || !steps[cursor]) return;
    const nextSteps = withStep(steps, cursor, {
      status: 'skipped',
      message: steps[cursor].status === 'error' ? steps[cursor].message : 'Skipped by hand.',
    });
    set({ steps: nextSteps, cursor: cursor + 1 });
    persistStepNotes(nextSteps);
  },

  clearManifest: () => set({ manifest: null, boundDesignId: null, steps: [], cursor: 0, started: false, autoRunning: false, job: null, error: null, stepVerify: null }),

  saveManifestFile: () => {
    const manifest = get().manifest;
    if (!manifest) return;
    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${manifest.source.designName.replace(/[^\w.-]+/g, '-') || 'fusion'}.kerno-fusion.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  },
}));

// The bridge reads the token from its own module, so hand over the stored one now.
setBridgeToken(useFusionImportStore.getState().bridgeToken);

// Live Sketch Walker telemetry & remote control via same-origin Vite dev server
// (`/__kerno_fusion_lib/walker/live` + `/cmd` — works over LAN from MacBook/iPad/etc.)
// with automatic fallback to the local Kerno Bridge (`/walker/live` + `/cmd`).
if (typeof window !== 'undefined' && typeof fetch === 'function') {
  let liveTimer: ReturnType<typeof setTimeout> | null = null;
  let lastDigest = '';
  let activeEndpoint: { live: string; cmd: string; sameOrigin: boolean } | null = null;
  let cmdBusy = false;
  const PENDING_AFTER_RELOAD_KEY = 'kerno:walker:afterReload';

  const candidateEndpoints = (): { live: string; cmd: string; sameOrigin: boolean }[] => {
    const out: { live: string; cmd: string; sameOrigin: boolean }[] = [];
    if (activeEndpoint) {
      // Drop a remembered private endpoint if the session opt-in was cleared (tests) or
      // never granted on a public page.
      if (activeEndpoint.sameOrigin || isLocalBridgeAccessAllowed()) {
        out.push(activeEndpoint);
      }
    }
    // Prefer same-origin Vite middleware when running on dev/LAN (works from MacBook over LAN!)
    // Same-origin paths never trigger Local Network Access prompts.
    if (window.location.port === '5173' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
      out.push({
        live: '/__kerno_fusion_lib/walker/live',
        cmd: '/__kerno_fusion_lib/walker/cmd',
        sameOrigin: true,
      });
    }
    // Private-network Bridge fallback (127.0.0.1 / LAN) only after explicit Connect —
    // otherwise https://mycad.space cold-loads prompt for device/local-network access.
    if (!isLocalBridgeAccessAllowed()) return out;
    const state = useFusionImportStore.getState();
    const configured = (state.bridgeUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
    const bridgeBases = new Set<string>([configured]);
    if (configured.includes('127.0.0.1:8765')) bridgeBases.add('http://127.0.0.1:8766');
    else if (configured.includes('127.0.0.1:8766')) bridgeBases.add('http://127.0.0.1:8765');
    for (const base of bridgeBases) {
      out.push({ live: `${base}/walker/live`, cmd: `${base}/walker/cmd`, sameOrigin: false });
    }
    return out;
  };

  const headersFor = (sameOrigin: boolean, withJson = true): Record<string, string> => {
    if (sameOrigin) return withJson ? { 'Content-Type': 'application/json' } : {};
    const tok = useFusionImportStore.getState().bridgeToken;
    return {
      ...(withJson ? { 'Content-Type': 'application/json' } : {}),
      'X-Kerno-Bridge': '1',
      ...(tok ? { 'X-Kerno-Token': tok } : {}),
    };
  };

  const pushWalkerLive = (force = false) => {
    const state = useFusionImportStore.getState();
    const counts = { applied: 0, warning: 0, error: 0, unsupported: 0, skipped: 0, planned: 0 };
    const steps = state.steps.map((s) => {
      counts[s.status] = (counts[s.status] ?? 0) + 1;
      return {
        step: s.index + 1,
        type: s.type,
        label: s.label,
        status: s.status,
        ...(s.message ? { message: s.message } : {}),
        ...(s.note ? { note: s.note } : {}),
      };
    });
    const problems = steps.filter(
      (s) => s.status === 'error' || s.status === 'warning' || s.status === 'unsupported' || s.status === 'skipped',
    );
    const doc = useDocumentStore.getState().document;
    const kernelProblems = useKernelStore
      .getState()
      .features.filter((f) => f.status === 'error' || f.status === 'warning')
      .map((f) => ({ id: f.id, status: f.status, message: f.statusMessage }));
    const payload = {
      updatedAt: new Date().toISOString(),
      url: window.location.href,
      documentName: doc.name,
      featureCount: doc.features.length,
      designName: state.manifest?.source.designName ?? null,
      designId: state.manifest?.source.designId ?? null,
      exportedAt: state.manifest?.source.exportedAt ?? null,
      sourceLibraryKey: state.sourceLibraryKey,
      open: state.open,
      started: state.started,
      busy: state.busy,
      autoRunning: state.autoRunning,
      cursor: state.cursor,
      totalSteps: state.steps.length,
      error: state.error,
      counts,
      problems,
      kernelProblems,
      steps,
      log: state.log.slice(-15),
    };
    // Never let a completely blank tab (no manifest, no steps, no features, no kernel problems)
    // clobber an active design/walk's live telemetry — even on a forced ping!
    if (!payload.designName && payload.totalSteps === 0 && doc.features.length === 0 && kernelProblems.length === 0) {
      return;
    }
    const digest = JSON.stringify({
      d: payload.designId,
      e: payload.exportedAt,
      c: payload.cursor,
      b: payload.busy,
      err: payload.error,
      p: payload.problems,
      kp: payload.kernelProblems,
      cnt: payload.counts,
      l: payload.log.length,
    });
    if (!force && digest === lastDigest) return;
    lastDigest = digest;

    const body = JSON.stringify(payload);
    const eps = activeEndpoint ? [activeEndpoint] : candidateEndpoints();
    for (const ep of eps) {
      void fetch(ep.live, {
        method: 'POST',
        headers: headersFor(ep.sameOrigin, true),
        body,
      })
        .then((res) => {
          if (res.ok && !activeEndpoint) activeEndpoint = ep;
        })
        .catch(() => {});
    }
  };

  const schedulePush = () => {
    if (liveTimer !== null) clearTimeout(liveTimer);
    liveTimer = setTimeout(() => pushWalkerLive(false), 180);
  };
  const unsubImport = useFusionImportStore.subscribe(schedulePush);
  const unsubKernel = useKernelStore.subscribe(schedulePush);

  // Poll for remote Sketch Walker commands (same-origin Vite LAN or local Bridge).
  const executeWalkerCmd = async (cmd: Record<string, unknown>) => {
    const action = String(cmd.action ?? '');
    const st = useFusionImportStore.getState();
    if (action === 'ping') {
      pushWalkerLive(true);
      return;
    }
    if (action === 'reload') {
      window.location.reload();
      return;
    }
    if (action === 'reloadAndRun' || action === 'reloadAndRetry') {
      try {
        window.sessionStorage.setItem(
          PENDING_AFTER_RELOAD_KEY,
          JSON.stringify(
            action === 'reloadAndRetry'
              ? { action: 'retryStep', stepIndex: Number(cmd.stepIndex ?? st.cursor) }
              : { action: 'startOverAndRun', key: typeof cmd.key === 'string' ? cmd.key : undefined },
          ),
        );
      } catch {
        // ignore storage errors
      }
      window.location.reload();
      return;
    }
    if (action === 'stop') {
      st.stopAuto();
      pushWalkerLive(true);
      return;
    }
    if (action === 'retryStep') {
      // Rewind to just before `stepIndex` (0-based) and re-run only that single step.
      const idx = Math.max(0, Math.min(st.steps.length - 1, Number(cmd.stepIndex ?? Math.max(0, st.cursor - 1))));
      if (idx > 0) {
        await st.jumpTo(idx - 1);
      } else {
        await st.startOver();
      }
      await useFusionImportStore.getState().next();
      pushWalkerLive(true);
      return;
    }
    if (action === 'loadLibraryKey' && typeof cmd.key === 'string' && cmd.key) {
      const key = cmd.key;
      let text = '';
      // Try same-origin Vite fusion library first, then Bridge
      const urls = [
        `/__kerno_fusion_lib/file?key=${encodeURIComponent(key)}&file=dump.json`,
        `/__kerno_fusion_lib/file?key=${encodeURIComponent(key)}&file=manifest.json`,
      ];
      for (const u of urls) {
        try {
          const res = await fetch(u);
          if (res.ok) {
            text = await res.text();
            break;
          }
        } catch {
          // try next
        }
      }
      if (text) {
        st.openWindow();
        st.loadManifestText(text, key);
        if (cmd.run !== false) {
          await useFusionImportStore.getState().startOver();
          await useFusionImportStore.getState().runAuto();
        }
      }
      pushWalkerLive(true);
      return;
    }
    if (action === 'startOver') {
      await st.startOver();
      pushWalkerLive(true);
      return;
    }
    if (action === 'run') {
      await st.runAuto();
      pushWalkerLive(true);
      return;
    }
    if (action === 'startOverAndRun') {
      if (typeof cmd.key === 'string' && cmd.key) {
        await executeWalkerCmd({ action: 'loadLibraryKey', key: cmd.key, run: true });
        return;
      }
      await st.startOver();
      await useFusionImportStore.getState().runAuto();
      pushWalkerLive(true);
      return;
    }
    if (action === 'next') {
      await st.next();
      pushWalkerLive(true);
      return;
    }
    if (action === 'skip') {
      await st.skip();
      pushWalkerLive(true);
      return;
    }
    if (action === 'jump') {
      await st.jumpTo(Number(cmd.stepIndex ?? 0));
      pushWalkerLive(true);
    }
  };

  // On load: push initial snapshot AND run any queued post-reload action (e.g. `reloadAndRun`).
  // On public origins this only hits same-origin Vite endpoints (none on mycad.space) until Connect.
  setTimeout(() => {
    pushWalkerLive(true);
    try {
      const raw = window.sessionStorage.getItem(PENDING_AFTER_RELOAD_KEY);
      if (raw) {
        window.sessionStorage.removeItem(PENDING_AFTER_RELOAD_KEY);
        const pending = JSON.parse(raw) as Record<string, unknown>;
        setTimeout(() => {
          void executeWalkerCmd(pending);
        }, 1200);
      }
    } catch {
      // ignore
    }
  }, 600);

  // After the user clicks Connect, start (or resume) Bridge walker telemetry immediately.
  onLocalBridgeAccessAllowed(() => {
    activeEndpoint = null;
    pushWalkerLive(true);
  });

  let pollTick = 0;
  const pollInterval = window.setInterval(() => {
    pollTick += 1;
    const st = useFusionImportStore.getState();
    const docFeatures = useDocumentStore.getState().document.features.length;
    const hasActiveDesign = st.open || Boolean(st.manifest) || st.steps.length > 0 || docFeatures > 0;
    // Active tab periodically refreshes live telemetry so the server always
    // reflects the exact errors/warnings visible in the user's browser.
    if (hasActiveDesign && pollTick % 2 === 0) {
      pushWalkerLive(true);
    }
    if (cmdBusy) return;
    // Blank idle tabs (like an unused tab on another device) never poll /walker/cmd
    // so they cannot steal commands from the user's active design/walker tab.
    if (!hasActiveDesign) return;
    const eps = activeEndpoint ? [activeEndpoint] : candidateEndpoints();
    for (const ep of eps) {
      void fetch(ep.cmd, { method: 'GET', headers: headersFor(ep.sameOrigin, false) })
        .then(async (res) => {
          if (!res.ok) return;
          if (!activeEndpoint) activeEndpoint = ep;
          const data = (await res.json()) as { commands?: Record<string, unknown>[] };
          const cmds = Array.isArray(data.commands) ? data.commands : [];
          if (cmds.length === 0) return;
          cmdBusy = true;
          try {
            for (const cmd of cmds) {
              await executeWalkerCmd(cmd);
            }
          } finally {
            cmdBusy = false;
          }
        })
        .catch(() => {});
    }
  }, 1500);

  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      unsubImport();
      unsubKernel();
      window.clearInterval(pollInterval);
      if (liveTimer !== null) clearTimeout(liveTimer);
    });
  }
}
