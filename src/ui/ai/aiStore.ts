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
import { activityLabel, applyModelCommand, isAbortError, runAgentTurn, settleKernel, STOPPED_TEXT, type AttemptGuard } from './agent';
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
  type AiProviderId,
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
  'Build and edit only by calling the provided tools. They are the same commands a person uses, including creating a sketch on an empty document.',
  'Each command is one undo step unless you call edit.begin. edit.commit makes every command since edit.begin one undo step. edit.undo undoes the last step. A person editing without a scope still gets one undo per command.',
  'Do not pass dryRun. A command call applies the change.',
  'Read the model with model.summary, model.names, sketch.list, and measure.inspect before assuming anything is already there. Do not invent geometry that a tool did not accept.',
  'A rectangle outline becomes the rectangle tool: four constrained lines and two driving dimensions, width and height. Do not add a dimension on each edge. Any other outline becomes one line per edge, with a driving dimension only on a size that was given. Use the line ids the tool returns. A rectangle on a face is the same tool: pass host to attach the sketch, and the outline still becomes those lines. Do not leave it as an outline. sketch.fillet, sketch.chamfer, sketch.mirror, and sketch.offset accept line ids, and {loop, segmentIndex} on a face border the person already clicked.',
  'Extrude with solid.extrude. You may omit lines to extrude every closed profile, or pass outline as a loop index. distance is the driving dimension of the extrude, not a third sketch dimension. Do not delete the sketch to rebuild it. A hollow part is solid.shell: pass thickness and the body, and openings for the faces left open. Omit openings to hollow it closed. A bolt hole is solid.hole on a face or a sketch point: size is M2, M3, M4, or M5, and kind is clearance, counterbore, countersink, or heatset. depthMode through cuts through the solid; blind uses depth. Do not sketch a circle and extrude a cut for a standard hole. A thread is solid.thread on a cylindrical face: series metric/unc/unf/print, curated size, side internal or external, and modeled false (deferred, realized on export) or true (helical BREP in regen).',
  'Length arguments accept "20", "20 mm", or {expr, unit}. Span one extrudes only along the sketch normal; the tool result says which way.',
  'Design variables live in param.set and param.list. Use param.set to create or update a variable by name (for example width = "50 mm" or wall = "width / 4"), and pass variable names or expressions directly into sketch dimensions and solid.extrude.',
  'Side faces are named side.posX for +X, side.negX, side.posY, side.negY, side.posZ, and side.negZ. model.names returns a signature. A stable name does not need a signature.',
  'A failed attempt is undone, and a turn that removes the model is undone. The error comes back to you. Read it and try again. Do not stop after the first failure.',
  'Use the sketch id a tool returned. Do not invent an id. Call sketch.list when you are not sure of the name.',
  'The user message may list selected faces, edges, and sketch lines. Use those ids when they are present.',
].join(' ');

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
    if (!text || state.running) return;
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
    const pills = state.contextPills;
    const sketchNote = state.openSketchId ? `\n\nOpen sketch: ${state.openSketchId}` : '';
    const userText = `${userTurnText(text, pills)}${sketchNote}`;
    const settings = state.settings;
    const owner = state.threadKey;
    const history = state.transcript.slice(-30);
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
    const userLine: ChatLine = { id: nextId(), role: 'user', text, ...(pills.length > 0 ? { pills } : {}) };
    holdComposerSelection(pills);
    const control = new AbortController();
    activeRun = control;
    set((current) => ({
      running: true,
      startedAt: Date.now(),
      activity: null,
      contextPills: [],
      ...writeThread(current, owner, { draft: '', lines: [...threadLines(current, owner), userLine] }),
    }));
    let streamed = false;
    const tools = [
      ...globalCommandRegistry.exportToolSchemas().map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: withoutDryRun(tool.parameters),
      })),
      ...globalQueryRegistry.exportSchemas(),
      ...globalObservationRegistry.exportSchemas(),
    ];
    try {
      const result = await runAgentTurn({
        history,
        userText,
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
        runTool: (name, args) => {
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
        const shown = base.filter((line) => line.role === 'assistant').map((line) => line.text);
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
