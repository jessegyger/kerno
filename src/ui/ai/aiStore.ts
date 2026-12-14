/**
 * Chat session, device settings, and the turn that drives document commands.
 */
import { create } from 'zustand';
import { useCloudStore } from '../../cloud/cloudStore';
import { useSettingsStore } from '../settingsStore';
import type { AiPreferenceSync, AiThinkingLevel } from '../../cloud/plans';
import { gcadBridge } from '../../core/commands/bridge';
import { globalObservationRegistry, globalQueryRegistry } from '../../core/commands/queries';
import { globalCommandRegistry } from '../../core/commands/registry';
import { useDocumentStore } from '../../core/commands/store';
import { useKernelStore } from '../../kernel/client';
import { captureAiViewport, type AiViewportView } from '../../viewport/thumbnailCapture';
import { activityLabel, applyModelCommand, isAbortError, runAgentTurn, settleKernel, STOPPED_TEXT, type AttemptGuard } from './agent';
import { MAX_AI_IMAGES, nextAiImageId, providerSupportsImages, type AiImageAttachment } from './images';
import { mergeStreamedLine, replyAlreadyShown } from './stream';
import { bindVisibleChat, CHAT_STORAGE_KEY, chatThreadKey, chatsForStorage, designOfThreadKey, emptySketchThread, restoreChats } from './threads';
import { describeCommand } from './toolReport';
import { runEditTool } from '../../core/commands/editScope';
import type { AiPill } from './pills';
import { holdComposerSelection, userTurnText } from './pills';
import {
  AI_PROVIDER_IDS,
  PROVIDER_LABEL,
  completeWithProvider,
  listProviderModels,
  modelChoices,
  trimTranscript,
  type AiProviderId,
  type ChatTool,
  type TranscriptMessage,
} from './providers';
import {
  aiSyncSlice,
  chatTarget,
  hasSavedKey,
  loadAiSettings,
  mergeAiSync,
  saveAiSettings,
  shouldOpenAiSettings,
  type AiSettings,
} from './settings';

export interface ChatLine {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  images?: AiImageAttachment[];
  thinking?: string;
  pills?: AiPill[];
}

type ChatThread = { lines: ChatLine[]; transcript: TranscriptMessage[]; draft: string };

interface SketchContext {
  sketchId: string;
  transcript: TranscriptMessage[];
}

interface AiState {
  open: boolean;
  settings: AiSettings;
  threadKey: string;
  threads: Record<string, ChatThread>;
  /** Sketch identity stored beside the design transcript. It does not replace the visible chat. */
  sketchContexts: Record<string, SketchContext>;
  openSketchId: string | null;
  lines: ChatLine[];
  transcript: TranscriptMessage[];
  draft: string;
  draftImages: AiImageAttachment[];
  running: boolean;
  /** When the current response started. The clock runs until the work finishes or is stopped. */
  startedAt: number | null;
  activity: string | null;
  contextPills: AiPill[];
  listed: Partial<Record<AiProviderId, string[] | null>>;
  listNote: Partial<Record<AiProviderId, string>>;
  bindChat: (designId: string | null, sketchId: string | null) => void;
  clearChat: () => void;
  stop: () => void;
  toggleOpen: () => void;
  collapse: () => void;
  setDraft: (draft: string) => void;
  addDraftImages: (images: AiImageAttachment[]) => void;
  removeDraftImage: (id: string) => void;
  clearDraftImages: () => void;
  setContextPills: (pills: AiPill[]) => void;
  updateSettings: (patch: Partial<AiSettings> & { keys?: AiSettings['keys']; models?: AiSettings['models'] }, opts?: { keysChanged?: boolean }) => void;
  setProvider: (provider: AiProviderId) => void;
  setEnabled: (enabled: boolean) => void;
  setModel: (provider: AiProviderId, model: string) => void;
  setKey: (provider: AiProviderId, key: string) => void;
  setThinking: (thinking: boolean) => void;
  setThinkingLevel: (level: AiThinkingLevel) => void;
  setSyncApiKeys: (syncApiKeys: boolean) => void;
  setPicking: (picking: boolean) => void;
  refreshModels: (provider: AiProviderId) => Promise<void>;
  send: () => Promise<void>;
}

let idCount = 0;
function nextId(): string {
  idCount += 1;
  return `ai_${idCount}`;
}

/** The request that Stop cancels. A new send replaces it. */
let activeRun: AbortController | null = null;

function storage(): Storage | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

function persist(settings: AiSettings): void {
  saveAiSettings(settings, storage());
}

function scheduleSync(keysChanged: boolean, settings: AiSettings): void {
  if (keysChanged && !settings.syncApiKeys) return;
  useCloudStore.getState().schedulePrefsSync();
}

function clipOutput(text: string): string {
  return text.length > 6000 ? `${text.slice(0, 6000)}…` : text;
}

function threadEmpty(thread: ChatThread | undefined): boolean {
  return !thread || (thread.lines.length === 0 && thread.transcript.length === 0 && thread.draft.length === 0);
}

function threadHas(thread: ChatThread | undefined): boolean {
  return !!thread && (thread.lines.length > 0 || thread.transcript.length > 0 || thread.draft.length > 0);
}

/** A saved transcript wins over an empty in-memory copy. A clear writes an empty thread to both. */
function mergeStoredThreads(
  memory: Record<string, ChatThread>,
  stored: Record<string, ChatThread>,
): Record<string, ChatThread> {
  const threads = { ...stored, ...memory };
  for (const [key, saved] of Object.entries(stored)) {
    if (threadEmpty(memory[key]) && threadHas(saved)) threads[key] = saved;
  }
  return threads;
}

function loadThreads(): Record<string, ChatThread> {
  return restoreChats<ChatThread>(storage()?.getItem(CHAT_STORAGE_KEY) ?? null);
}

/** Avoid writing the empty startup chat over a transcript that has not been bound yet. */
let chatHydrated = false;

function saveThreads(threads: Record<string, ChatThread>): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(CHAT_STORAGE_KEY, JSON.stringify({ threads: chatsForStorage(threads) }));
  } catch {
    // The browser refused the write. The chat on screen still stands.
  }
}

function snapshotThreads(state: Pick<AiState, 'threadKey' | 'threads' | 'lines' | 'transcript' | 'draft'>): Record<string, ChatThread> {
  const threads = { ...state.threads };
  if (designOfThreadKey(state.threadKey)) {
    threads[state.threadKey] = { lines: state.lines, transcript: state.transcript, draft: state.draft };
  }
  return threads;
}

function invokeTool(name: string, params: unknown, dryRun: boolean, label: string) {
  if (name === 'edit.begin' || name === 'edit.commit' || name === 'edit.cancel' || name === 'edit.undo') {
    if (dryRun) return { ok: true, output: 'Ready.', mutates: true, dryRun: true };
    return runEditTool(name, params) ?? { ok: false, output: `Unknown command '${name}'.`, mutates: false };
  }
  if (globalQueryRegistry.get(name)) {
    try {
      return { ok: true, output: clipOutput(JSON.stringify(gcadBridge.callQuery(name, params))), mutates: false };
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : String(err), mutates: false };
    }
  }
  if (globalObservationRegistry.get(name)) {
    try {
      return {
        ok: true,
        output: clipOutput(JSON.stringify(gcadBridge.callObservation(name, params))),
        mutates: false,
      };
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : String(err), mutates: false };
    }
  }
  const handler = globalCommandRegistry.get(name);
  if (!handler) return { ok: false, output: `Unknown command '${name}'.`, mutates: false };
  const before = useDocumentStore.getState().document;
  const result = gcadBridge.callCommand({ type: name, params, dryRun, label });
  if (!result.ok) return { ok: false, output: result.error, mutates: true, dryRun };
  return {
    ok: true,
    output: dryRun ? 'Dry run succeeded. The document was not changed.' : describeCommand(name, params, before, result.doc),
    mutates: true,
    dryRun,
  };
}

function readGate() {
  const kernel = useKernelStore.getState();
  return {
    status: kernel.status,
    hydratedFromCache: kernel.hydratedFromCache,
    errorMessage: kernel.errorMessage,
    commitError: kernel.commitError,
  };
}

const SYSTEM = [
  'You are the modeling assistant inside Kerno.',
  'The person may ask for a new design or for a change. A blank document is a normal place to start a design from scratch.',
  'Build and edit only by calling the provided tools. They are the same commands a person uses, including creating a sketch on an empty document. Always start calling tools right away rather than stopping after planning.',
  'Each command is one undo step unless you call edit.begin. edit.commit makes every command since edit.begin one undo step. edit.undo undoes the last step. A person editing without a scope still gets one undo per command.',
  'Do not pass dryRun. A command call applies the change.',
  'Read the model with model.summary, model.names, sketch.list, and measure.inspect before assuming anything is already there. Do not invent geometry that a tool did not accept.',
  'Sketching: use sketch.create (on XY/XZ/YZ, a body face via host, or a construction plane from construction.offsetPlane.create / midplane.create / anglePlane.create). Draw with sketch.addLine, sketch.addCircle, sketch.addArc, sketch.addPolygon, sketch.addPolylines, sketch.addSpline, sketch.addText, sketch.fillet, sketch.chamfer, sketch.mirror, sketch.offset, sketch.patternCirc, and sketch.patternRect. A rectangle outline becomes four constrained lines and two driving dimensions (width and height). Use the entity ids returned by tools.',
  'Solid modeling: use solid.extrude (operation: new | join | cut | intersect; omit lines to extrude all closed profiles or pass outline loop index), solid.revolve, solid.sweep, solid.loft, solid.pipe, solid.coil, solid.box, solid.cylinder, solid.sphere, solid.torus, solid.fillet, solid.chamfer, solid.draft, solid.shell (thickness, body, optional openings), solid.combine (join/cut/intersect), solid.splitBody, solid.mirror, solid.move, solid.scale, solid.patternCirc (ideal for gear teeth, spokes, and bolt circles — model one tooth and circular-pattern it around the gear axis!), solid.patternRect, solid.text, and solid.removeFaces.',
  'Holes & threads: use solid.hole on a face or sketch point (M2–M5; clearance/counterbore/countersink/heatset; through or blind depth) instead of sketching a circle to cut a standard bolt hole. Use solid.thread on a cylindrical face (series metric/unc/unf/print, side internal/external, modeled false or true).',
  'Multi-body mechanisms & clearances: create separate moving parts with operation "new" so each body is independent (for example Frame, Gear1, Gear2, Crank — ideal for testing live in Kerno Simulate!). Respect requested clearances (e.g. 0.3 mm radial and axial gaps between shafts, bores, retaining flanges/washers, and meshing gear teeth). Name every body clearly with body.rename.',
  'Appearances & materials: you can color and assign materials to whole bodies or specific faces using appearance.apply with bodyId, optional faceKeys, and appearance { color: "#rrggbb", material, opacity?, roughness?, metalness? }. Supported materials: solid, paint-matte, paint-satin, paint-glossy, metal-brushed, metal-chrome, glass, wood, concrete, fabric, 3d-printed, pla-silk. Use distinct colors/materials on multi-part assemblies (and translucent glass when helpful to see inside enclosures).',
  'Length arguments accept "20", "20 mm", or {expr, unit}. Span one extrudes only along the sketch normal; the tool result says which way.',
  'Design variables live in param.set and param.list. Use param.set to create or update a variable by name (for example width = "50 mm" or clearance = "0.3 mm"), and pass variable names or expressions directly into sketch dimensions and solid.extrude.',
  'Side faces are named side.posX for +X, side.negX, side.posY, side.negY, side.posZ, and side.negZ. model.names returns a signature. A stable name does not need a signature.',
  'A failed step is undone (keeping earlier completed steps), and a turn that removes the model is undone. The error comes back to you. Read it and try again. Do not stop after the first failure.',
  'Use the sketch id and body id a tool returned. Do not invent an id. Call sketch.list or model.summary when you are not sure.',
  'The user message may list selected faces, edges, and sketch lines. Use those ids when they are present.',
  'Reference images & visual self-check: when the user attaches one or more reference images, carefully study the overall silhouette, proportions, symmetry, key features, surface details, and any visible dimensions or callouts, then recreate the design using Kerno tools. When viewport.screenshot is available, call it after building or significantly modifying a part (especially when matching a reference image) to visually inspect your 3D model from iso, front, right, or top views, compare it against the reference, and refine any discrepancies. Keep visual checks concise (typically 1–3 screenshots per turn).',
].join(' ');

const AI_VIEWPORT_VIEWS: ReadonlySet<AiViewportView> = new Set([
  'current',
  'iso',
  'front',
  'back',
  'left',
  'right',
  'top',
  'bottom',
]);

const VIEWPORT_SCREENSHOT_TOOL: ChatTool = {
  name: 'viewport.screenshot',
  description:
    'Capture a clean rendered screenshot of the current 3D model without moving the user camera. Use this to visually inspect what you built and compare it against reference images.',
  parameters: {
    type: 'object',
    properties: {
      view: {
        type: 'string',
        enum: ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom', 'current'],
        description: 'Camera angle to render. Defaults to "iso" (framed 3D isometric overview).',
      },
    },
    additionalProperties: false,
  },
};

function waitAnimationFrame(): Promise<void> {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    return Promise.resolve();
  }
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}

function parseViewportView(args: unknown): AiViewportView {
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    const raw = (args as Record<string, unknown>).view;
    if (typeof raw === 'string' && AI_VIEWPORT_VIEWS.has(raw as AiViewportView)) {
      return raw as AiViewportView;
    }
  }
  return 'iso';
}

/** UI-only / file-import / internal bookkeeping commands that only bloat AI tool payloads. */
const AI_HIDDEN_TOOLS = new Set([
  'sketch.addCanvas',
  'sketch.deleteCanvas',
  'sketch.updateCanvas',
  'sketch.deleteSvgGroup',
  'sketch.resetSvgGroup',
  'sketch.unlinkSvgGroup',
  'sketch.updateSvgGroup',
  'sketch.unhookMirror',
  'sketch.unhookOffset',
  'sketch.unhookPattern',
  'sketch.reveal',
  'sketch.reorder',
  'solid.import',
  'feature.setRepresentation',
  'feature.reorder',
  'param.reorder',
  'body.reorder',
  'doc.rename',
  'appearance.upsertGroup',
  'appearance.deleteGroup',
  'analysis.section.create',
  'analysis.section.update',
  'analysis.section.delete',
]);

function withoutDryRun(parameters: unknown): unknown {
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return parameters;
  const schema = parameters as { properties?: Record<string, unknown> };
  if (!schema.properties || !Object.prototype.hasOwnProperty.call(schema.properties, 'dryRun')) return parameters;
  const properties = { ...schema.properties };
  delete properties.dryRun;
  return { ...schema, properties };
}

function writeThread(
  state: Pick<AiState, 'threadKey' | 'threads' | 'lines' | 'transcript' | 'draft'>,
  owner: string,
  patch: Partial<ChatThread>,
): Partial<AiState> {
  if (state.threadKey === owner) return patch;
  const existing = state.threads[owner] ?? emptySketchThread<ChatThread>();
  return { threads: { ...state.threads, [owner]: { ...existing, ...patch } } };
}

function threadLines(state: Pick<AiState, 'threadKey' | 'threads' | 'lines'>, owner: string): ChatLine[] {
  return state.threadKey === owner ? state.lines : (state.threads[owner]?.lines ?? []);
}

function missingModelText(provider: AiProviderId, note: string | undefined): string {
  const label = PROVIDER_LABEL[provider];
  if (note && note !== 'Checking models…') return `${label}: ${note} Type a model id in Settings.`;
  return `Type a ${label} model id in Settings.`;
}

export const useAiStore = create<AiState>((set, get) => ({
  open: false,
  settings: loadAiSettings(storage()),
  threadKey: '',
  threads: loadThreads(),
  sketchContexts: {},
  openSketchId: null,
  lines: [],
  transcript: [],
  draft: '',
  draftImages: [],
  running: false,
  startedAt: null,
  activity: null,
  contextPills: [],
  listed: {},
  listNote: {},

  bindChat: (designId, sketchId) => {
    const state = get();
    const threads = mergeStoredThreads(state.threads, loadThreads());
    const bound = bindVisibleChat(
      threads,
      state.threadKey,
      { lines: state.lines, transcript: state.transcript, draft: state.draft },
      designId,
      sketchId,
    );
    chatHydrated = true;
    const sketch = bound.sketchId || null;
    if (bound.key === state.threadKey && sketch === state.openSketchId) return;
    const contextKey = chatThreadKey(designId, bound.sketchId);
    set({
      threads: bound.threads,
      threadKey: bound.key,
      lines: bound.current.lines,
      transcript: bound.current.transcript,
      draft: bound.current.draft,
      openSketchId: sketch,
      sketchContexts: {
        ...state.sketchContexts,
        [contextKey]: { sketchId: bound.sketchId, transcript: bound.current.transcript },
      },
    });
  },

  stop: () => {
    activeRun?.abort();
  },

  clearChat: () => {
    const state = get();
    const empty = emptySketchThread<ChatThread>();
    set({
      lines: empty.lines,
      transcript: empty.transcript,
      draft: '',
      draftImages: [],
      contextPills: [],
      threads: { ...state.threads, [state.threadKey]: empty },
    });
  },

  toggleOpen: () => {
    const state = get();
    if (state.open) {
      set({ open: false });
      return;
    }
    set({ open: true });
    if (shouldOpenAiSettings(hasSavedKey(state.settings), 'open')) {
      useSettingsStore.getState().openSettings('ai');
    }
  },

  collapse: () => set({ open: false }),

  setDraft: (draft) => set({ draft }),

  addDraftImages: (images) => {
    if (images.length === 0) return;
    set((state) => {
      const remaining = Math.max(0, MAX_AI_IMAGES - state.draftImages.length);
      if (remaining <= 0) return state;
      return { draftImages: [...state.draftImages, ...images.slice(0, remaining)] };
    });
  },

  removeDraftImage: (id) =>
    set((state) => ({
      draftImages: state.draftImages.filter((img) => img.id !== id),
    })),

  clearDraftImages: () => set({ draftImages: [] }),

  setContextPills: (contextPills) => set({ contextPills }),

  updateSettings: (patch, opts) => {
    const settings = { ...get().settings, ...patch };
    persist(settings);
    set({ settings });
    scheduleSync(opts?.keysChanged === true, settings);
  },

  setProvider: (provider) => get().updateSettings({ provider }),

  setEnabled: (enabled) => {
    get().updateSettings({ enabled });
    if (!enabled) set({ open: false });
  },

  setModel: (provider, model) => {
    const models = { ...get().settings.models, [provider]: model };
    get().updateSettings({ models });
  },

  setKey: (provider, key) => {
    const current = get().settings;
    const keys = { ...current.keys, [provider]: key };
    get().updateSettings({ keys, provider: key.trim() ? provider : current.provider }, { keysChanged: true });
  },

  setThinking: (thinking) => {
    const cur = get().settings.thinkingLevel;
    const thinkingLevel: AiThinkingLevel = thinking ? (cur === 'off' ? 'medium' : cur) : 'off';
    get().updateSettings({ thinking, thinkingLevel });
  },

  setThinkingLevel: (thinkingLevel) => {
    get().updateSettings({ thinking: thinkingLevel !== 'off', thinkingLevel });
  },

  setSyncApiKeys: (syncApiKeys) => get().updateSettings({ syncApiKeys }),

  setPicking: (picking) => get().updateSettings({ picking }),

  refreshModels: async (provider) => {
    const key = get().settings.keys[provider].trim();
    if (!key) {
      set((state) => ({
        listed: { ...state.listed, [provider]: null },
        listNote: { ...state.listNote, [provider]: '' },
      }));
      return;
    }
    set((state) => ({ listNote: { ...state.listNote, [provider]: 'Checking models…' } }));
    try {
      const models = modelChoices(await listProviderModels(provider, key));
      if (models.length === 0) {
        set((state) => ({
          listed: { ...state.listed, [provider]: [] },
          listNote: { ...state.listNote, [provider]: 'That key returned no chat models.' },
        }));
        return;
      }
      const current = get().settings.models[provider].trim();
      if (!current) get().setModel(provider, models[0]);
      set((state) => ({
        listed: { ...state.listed, [provider]: models },
        listNote: { ...state.listNote, [provider]: '' },
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'The model list failed.';
      set((state) => ({
        listed: { ...state.listed, [provider]: null },
        listNote: { ...state.listNote, [provider]: message },
      }));
    }
  },

  send: async () => {
    const state = get();
    const text = state.draft.trim();
    const images = state.draftImages;
    if ((!text && images.length === 0) || state.running) return;
    const target = chatTarget(state.settings);
    if (!target) {
      useSettingsStore.getState().openSettings('ai');
      return;
    }
    if (target.provider !== state.settings.provider) get().setProvider(target.provider);
    if (!target.model) {
      set({
        lines: [
          ...state.lines,
          { id: nextId(), role: 'assistant', text: missingModelText(target.provider, state.listNote[target.provider]) },
        ],
      });
      return;
    }
    const supportsVision = providerSupportsImages(target.provider);
    if (images.length > 0 && !supportsVision) {
      set({
        lines: [
          ...state.lines,
          {
            id: nextId(),
            role: 'assistant',
            text: `${PROVIDER_LABEL[target.provider]} does not support image input. Switch to Claude, Gemini, ChatGPT, or Grok in Settings to send images.`,
          },
        ],
      });
      return;
    }
    const pills = state.contextPills;
    const sketchNote = state.openSketchId ? `\n\nOpen sketch: ${state.openSketchId}` : '';
    const promptBody = text || 'Recreate the attached reference image in 3D.';
    const userText = `${userTurnText(promptBody, pills)}${sketchNote}`;
    const settings = state.settings;
    const owner = state.threadKey;
    const history = trimTranscript(state.transcript, 30);
    const guard: AttemptGuard = {
      startDepth: useDocumentStore.getState().undoStack.length,
      startFeatures: useDocumentStore.getState().document.features.length,
      depth: () => useDocumentStore.getState().undoStack.length,
      features: () => useDocumentStore.getState().document.features.length,
      undoTo: (depth) => {
        for (let step = 0; step < 40; step += 1) {
          const stack = useDocumentStore.getState().undoStack;
          if (stack.length <= depth) return;
          const before = stack.length;
          useDocumentStore.getState().undo();
          if (useDocumentStore.getState().undoStack.length >= before) return;
        }
      },
    };
    const userLine: ChatLine = {
      id: nextId(),
      role: 'user',
      text,
      ...(images.length > 0 ? { images } : {}),
      ...(pills.length > 0 ? { pills } : {}),
    };
    holdComposerSelection(pills);
    const control = new AbortController();
    activeRun = control;
    set((current) => ({
      running: true,
      startedAt: Date.now(),
      activity: null,
      contextPills: [],
      draftImages: [],
      ...writeThread(current, owner, { draft: '', lines: [...threadLines(current, owner), userLine] }),
    }));
    let streamed = false;
    const tools: ChatTool[] = [
      ...globalCommandRegistry
        .exportToolSchemas()
        .filter((tool) => !AI_HIDDEN_TOOLS.has(tool.name))
        .map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: withoutDryRun(tool.parameters),
        })),
      ...globalQueryRegistry.exportSchemas(),
      ...globalObservationRegistry.exportSchemas(),
      ...(supportsVision ? [VIEWPORT_SCREENSHOT_TOOL] : []),
    ];
    try {
      const result = await runAgentTurn({
        history,
        userText,
        ...(images.length > 0 ? { userImages: images } : {}),
        thinking: settings.thinking,
        onActivity: (activity) => {
          if (get().threadKey === owner) set({ activity });
        },
        isStopped: () => control.signal.aborted,
        complete: ({ messages }) => {
          const id = nextId();
          return completeWithProvider({
            provider: target.provider,
            model: target.model,
            apiKey: target.key,
            system: SYSTEM,
            messages,
            tools,
            thinking: get().settings.thinking,
            thinkingLevel: get().settings.thinkingLevel,
            signal: control.signal,
            onDelta: ({ thinking, text }) => {
              if (!thinking && !text) return;
              streamed = true;
              const thought = get().settings.thinking && thinking ? thinking : undefined;
              set((current) => {
                const lines = threadLines(current, owner).slice();
                const index = lines.findIndex((item) => item.id === id);
                const merged = mergeStreamedLine(index < 0 ? undefined : lines[index], {
                  text,
                  ...(thought ? { thinking: thought } : {}),
                });
                const line: ChatLine = { id, role: 'assistant', text: merged.text, ...(merged.thinking ? { thinking: merged.thinking } : {}) };
                if (index < 0) lines.push(line);
                else lines[index] = line;
                return {
                  ...(current.threadKey === owner ? { activity: null } : {}),
                  ...writeThread(current, owner, { lines }),
                };
              });
            },
          });
        },
        guard,
        runTool: async (name, args) => {
          if (name === 'viewport.screenshot') {
            if (control.signal.aborted) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
            if (!supportsVision) {
              return {
                ok: false,
                output: `${PROVIDER_LABEL[target.provider]} does not support images.`,
                mutates: false,
              };
            }
            const view = parseViewportView(args);
            set({ activity: `Inspecting ${view} view…` });
            const ready = await settleKernel(readGate, 200, control.signal);
            if (!ready.ok) {
              if (ready.stopped || control.signal.aborted) {
                return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
              }
              return { ok: false, output: ready.error, mutates: false };
            }
            // Allow React/Three.js scene meshes from the latest kernel regen to flush before capturing.
            await waitAnimationFrame();
            await waitAnimationFrame();
            if (control.signal.aborted) return { ok: false, output: STOPPED_TEXT, mutates: false, stopped: true };
            const snap = await captureAiViewport(view);
            if (!snap) {
              return { ok: false, output: 'Viewport screenshot is currently unavailable.', mutates: false };
            }
            const attachment: AiImageAttachment = {
              id: nextAiImageId(),
              mimeType: snap.mimeType,
              data: snap.data,
              width: snap.width,
              height: snap.height,
              name: `viewport-${snap.view}.jpg`,
            };
            return {
              ok: true,
              output: `Captured ${snap.view} viewport screenshot (${snap.width}x${snap.height}). Inspect it carefully against the request/reference image and adjust if needed.`,
              images: [attachment],
              mutates: false,
            };
          }
          const handler = globalCommandRegistry.get(name);
          const label = activityLabel(handler?.description, name);
          return applyModelCommand({
            name,
            args,
            label,
            onActivity: (activity) => set({ activity }),
            wait: (settleMs) => settleKernel(readGate, settleMs, control.signal),
            isStopped: () => control.signal.aborted,
            invoke: (toolName, params, dryRun) => invokeTool(toolName, params, dryRun, label),
          });
        },
      });
      const thinking = get().settings.thinking && !streamed ? result.thinking : undefined;
      set((current) => {
        const base = threadLines(current, owner);
        const userIndex = base.findIndex((line) => line.id === userLine.id);
        const turnLines = userIndex >= 0 ? base.slice(userIndex + 1) : [];
        const shown = turnLines.filter((line) => line.role === 'assistant').map((line) => line.text);
        const extra = replyAlreadyShown(shown, result.displayText) ? '' : result.displayText;
        const lines = extra
          ? [...base, { id: nextId(), role: 'assistant' as const, text: extra, ...(thinking ? { thinking } : {}) }]
          : base;
        return {
          running: false,
          startedAt: null,
          activity: null,
          ...writeThread(current, owner, { lines, transcript: result.messages }),
        };
      });
    } catch (err) {
      const message = isAbortError(err) || control.signal.aborted ? STOPPED_TEXT : err instanceof Error ? err.message : 'The model request failed.';
      set((current) => ({
        running: false,
        startedAt: null,
        activity: null,
        ...writeThread(current, owner, {
          lines: [...threadLines(current, owner), { id: nextId(), role: 'assistant', text: message }],
        }),
      }));
    } finally {
      if (activeRun === control) activeRun = null;
    }
  },
}));

useAiStore.subscribe((state, previous) => {
  if (!chatHydrated) return;
  if (
    state.lines === previous.lines &&
    state.transcript === previous.transcript &&
    state.draft === previous.draft &&
    state.threads === previous.threads &&
    state.threadKey === previous.threadKey
  ) {
    return;
  }
  saveThreads(snapshotThreads(state));
});

export function readAiSyncSlice(): AiPreferenceSync {
  return aiSyncSlice(useAiStore.getState().settings);
}

export function applyAiCloudPreferences(incoming: AiPreferenceSync): void {
  const next = mergeAiSync(useAiStore.getState().settings, incoming);
  persist(next);
  useAiStore.setState({ settings: next });
}

export function aiProviderIds(): readonly AiProviderId[] {
  return AI_PROVIDER_IDS;
}
