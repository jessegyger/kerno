/**
 * Fusion import session: the bridge, the designs, the manifest, and the step player.
 *
 * A step is one gcad transaction, so Next is one dispatch and Previous is one undo.
 * Nothing is written to the document until the step is applied, and a step that
 * cannot be translated stops there with a sentence instead of guessing.
 */
import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { useDesignStore } from '../session/designStore';
import { documentLoops } from '../sketch/loops';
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
} from './bridge';
import { readExportManifest, readManifest, type FusionManifest, type FusionMoveTarget } from './manifest';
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

  startImport: () => Promise<void>;
  /** Throw the import away and start again in a fresh design. */
  startOver: () => Promise<void>;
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

function persistStepNotes(steps: ImportStep[]): void {
  const skips = steps
    .filter((s) => s.status === 'skipped' || s.status === 'unsupported')
    .map((s) => s.index);
  const notes: SavedStepNote[] = steps
    .filter(
      (s): s is ImportStep & { status: SavedStepNote['status'] } =>
        s.status === 'warning' ||
        s.status === 'unsupported' ||
        s.status === 'skipped' ||
        s.status === 'error',
    )
    .map((s) => ({
      index: s.index,
      status: s.status,
      ...(s.message ? { message: s.message } : {}),
    }));
  rememberSkips(useDesignStore.getState().activeId, skips, notes);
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
  const fromDump = manifest.bodyHints?.[step.label] ?? manifest.bodyHints?.[step.stepId] ?? [];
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
    const desiredName = target.name!.trim();
    const bodyId = matchBodyIdForTarget(solids, target, 'newest');
    if (!bodyId || renamed.has(bodyId)) continue;
    const doc = useDocumentStore.getState().document;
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
  error: null,
  log: [],

  openWindow: () => {
    set({ open: true, minimized: false });
    // A design that was partway through an import comes back without a bridge at all,
    // unless a specific manifest (e.g. from My Fusion Library) was already loaded for this open.
    if (!get().manifest) {
      get().restore();
    }
    if (!get().manifest && get().bridge === 'idle') {
      // Nothing saved: find Fusion by itself instead of making the user press Connect.
      void get().checkBridge();
    }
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
      const manifest = readManifest(saved.manifest);
      const planned = planManifest(manifest);
      const present = new Set(useDocumentStore.getState().document.features.map((feature) => feature.id));
      const skips = new Set(saved.skips ?? []);
      const notesByIndex = new Map((saved.notes ?? []).map((n) => [n.index, n]));
      const steps: ImportStep[] = planned.map((step) => {
        const id = step.type === 'sketch' ? sketchGcadId(step.index) : featureGcadId(step.index);
        const savedNote = notesByIndex.get(step.index);
        if (present.has(id)) {
          if (savedNote?.status === 'warning') {
            return { ...step, status: 'warning', message: savedNote.message, written: true };
          }
          return { ...step, status: 'applied', written: true };
        }
        if (savedNote && (savedNote.status === 'unsupported' || savedNote.status === 'skipped')) {
          return { ...step, status: savedNote.status, message: savedNote.message };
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
        steps,
        cursor,
        started: true,
        autoRunning: false,
        job: null,
        error: null,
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
      });
    }
  },

  forget: () => {
    forgetImport(useDesignStore.getState().activeId);
    set({ manifest: null, boundDesignId: null, steps: [], cursor: 0, started: false, autoRunning: false, job: null, error: null });
    get().addLog('info', 'Forgot the saved import for this design', undefined);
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

  startImport: async () => {
    const manifest = get().manifest;
    if (!manifest || get().busy) return;
    set({ busy: true, error: null });
    try {
      // A new design, so the import never lands on top of the part being drawn.
      await useDesignStore.getState().newDesign();
      useDocumentStore.getState().dispatch({
        type: 'doc.rename',
        version: 1,
        params: { name: designName(manifest) },
        meta: { source: 'ui', label: 'Name imported design' },
      });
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
      });
      // The manifest is tied to this design, so reopening it resumes here.
      if (designId) {
        saveImport({
          gcadDesignId: designId,
          fusionDesignId: manifest.source.designId,
          designName: manifest.source.designName,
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
      const loopsForSketch = (sourceDoc: typeof doc) => (sketchId: string) =>
        documentLoops(
          {
            ...sourceDoc,
            features: sourceDoc.features.filter((f) => f.type !== 'sketch' || f.id === sketchId),
          },
          true,
        );
      const commands = commandsFor(step, manifest, {
        loops: documentLoops(doc, true),
        loopsForSketch: loopsForSketch(doc),
        solids: useKernelStore.getState().solids,
      });
      useDocumentStore.getState().dispatchTransaction({
        label: `Fusion: ${step.label}`,
        commands,
      });
      set({ steps: withStep(get().steps, cursor, { status: 'applied', written: true }), cursor: cursor + 1 });

      const featureId = step.type === 'sketch' ? sketchGcadId(step.index) : featureGcadId(step.index);
      const idle = await waitForRebuild();
      const report = useKernelStore.getState().features.find((item) => item.id === featureId);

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
              { loops: documentLoops(current, true), solids: useKernelStore.getState().solids },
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
        // A round or a chamfer bigger than the material beside it is clamped to the value
        // the kernel itself reports as possible, and the row says it was clamped.
        const room = /largest possible setback here: ([\d.]+)/i.exec(failure);
        if (room && roundStep) {
          const limit = `${Math.max(0.05, Number(room[1]) * 0.98).toFixed(3)} mm`;
          try {
            const current = useDocumentStore.getState().document;
            const commands = commandsFor(
              step,
              manifest,
              { loops: documentLoops(current, true), solids: useKernelStore.getState().solids },
              { distance: limit },
            );
            useDocumentStore.getState().dispatchTransaction({
              label: `Import: ${step.label} clamped`,
              commands: [
                { type: 'feature.delete', version: 1, params: { id: featureId } },
                ...commands,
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

      if (!report) {
        const nextSteps = withStep(get().steps, cursor, {
          status: 'warning',
          message: 'Kerno rebuilt, but reported no status for this step.',
        });
        set({ steps: nextSteps });
        persistStepNotes(nextSteps);
        return;
      }
      if (report.status === 'warning') {
        const message = report.statusMessage || 'Built with a warning.';
        applyFusionBodyNames(step, manifest);
        const nextSteps = withStep(get().steps, cursor, { status: 'warning', message });
        set({ steps: nextSteps });
        persistStepNotes(nextSteps);
        get().addLog('warn', `${step.label} built with a warning`, message);
      } else if (step.note) {
        // Built, but the step itself knows something is missing (a dropped curve, say).
        applyFusionBodyNames(step, manifest);
        const nextSteps = withStep(get().steps, cursor, { status: 'warning', message: step.note });
        set({ steps: nextSteps });
        persistStepNotes(nextSteps);
        get().addLog('warn', `${step.label} came across with a gap`, step.note);
      } else {
        applyFusionBodyNames(step, manifest);
        set({ steps: withStep(get().steps, cursor, { status: 'applied', message: undefined }) });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Nothing was written: the cursor stays so Next retries this same step.
      set({ steps: withStep(get().steps, cursor, { status: 'error', message }), error: message });
      get().addLog('error', `${step.label} did not run`, message);
    } finally {
      set({ busy: false });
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
    }
  },

  startOver: async () => {
    if (get().busy) return;
    // Reload fresh dump.json (or manifest.json) from the local Fusion library when available,
    // so Start over always picks up the latest translator / sketch cleanup instead of reusing
    // a stale manifest persisted in localStorage from an earlier run.
    const current = get().manifest;
    let key = get().sourceLibraryKey;
    if (!key && current) {
      try {
        const index = await readLocalDiskLibraryIndex();
        if (index?.designs) {
          const entries = Object.values(index.designs);
          const byId = current.source.designId
            ? entries.find((d) => d.designId === current.source.designId)
            : undefined;
          const byName = !byId && current.source.designName
            ? entries.find((d) => d.name === current.source.designName)
            : undefined;
          key = byId?.key ?? byName?.key ?? null;
        }
      } catch {
        // Offline or no local disk library; reuse in-memory manifest.
      }
    }
    if (key) {
      try {
        const freshBytes =
          (await readLocalDiskLibraryFile(key, 'dump.json')) ??
          (await readLocalDiskLibraryFile(key, 'manifest.json'));
        if (freshBytes) {
          const text = new TextDecoder().decode(freshBytes);
          const freshManifest = parseManifestText(text);
          set({
            manifest: freshManifest,
            sourceLibraryKey: key,
            steps: planManifest(freshManifest).map((step): ImportStep => ({ ...step, status: 'planned' })),
            cursor: 0,
            error: null,
          });
        }
      } catch {
        // Fall back to existing in-memory manifest if reload fails.
      }
    }
    await get().startImport();
  },

  runAuto: async () => {
    if (get().busy || get().autoRunning) return;
    set({ autoRunning: true, error: null });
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
      }
    } finally {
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

  clearManifest: () => set({ manifest: null, boundDesignId: null, steps: [], cursor: 0, started: false, autoRunning: false, job: null, error: null }),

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
