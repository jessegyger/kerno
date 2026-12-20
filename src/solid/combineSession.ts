import { create } from 'zustand';
import '../core/commands/coreCommands';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import { FeatureNode, Ref } from '../core/document/types';
import { parameterContext, toLengthExpression, userLengthMm } from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { bodyOwnsSolid } from '../ui/bodyHighlight';
import './combine';
import type {
  CombineClearanceFaceRef,
  CombineClearanceScope,
  CombineOperation,
} from './combine';
import { combinePreviewDocument } from './combinePreview';

export type CombinePickStep = 'target' | 'tool' | 'clearanceFaces';
export const DEFAULT_CUT_CLEARANCE = '0.1 mm';

let clearancePreviewTimer: ReturnType<typeof setTimeout> | null = null;
function clearClearancePreviewTimer() {
  if (clearancePreviewTimer !== null) {
    clearTimeout(clearancePreviewTimer);
    clearancePreviewTimer = null;
  }
}

function stringIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function readClearanceFaces(raw: unknown): CombineClearanceFaceRef[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.filter((ref): ref is CombineClearanceFaceRef => !!ref && (ref as Ref).kind === 'topo');
}

function evalClearanceMm(expr: string, doc: ReturnType<typeof useDocumentStore.getState>['document']): number {
  try {
    return userLengthMm(expr || '0', parameterContext(doc));
  } catch {
    const n = Number.parseFloat(expr);
    return Number.isFinite(n) ? n : 0;
  }
}

interface CombineSession {
  active: boolean;
  editingId: string | null;
  committing: boolean;
  pick: CombinePickStep;
  operation: CombineOperation;
  targetBodies: string[];
  toolBodies: string[];
  keepTools: boolean;
  clearanceEnabled: boolean;
  clearance: string;
  clearanceScope: CombineClearanceScope;
  clearanceFaces: CombineClearanceFaceRef[];
  hoveredBodyId: string | null;
  hoveredFace: { bodyId: string; faceName: string } | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setPick: (pick: CombinePickStep) => void;
  setOperation: (operation: CombineOperation) => void;
  setKeepTools: (keepTools: boolean) => void;
  setClearanceEnabled: (enabled: boolean) => void;
  setClearance: (clearance: string) => void;
  stepClearance: (delta: number) => void;
  setClearanceScope: (scope: CombineClearanceScope) => void;
  toggleClearanceFace: (face: CombineClearanceFaceRef) => void;
  clearClearanceFaces: () => void;
  setHoveredBody: (bodyId: string | null) => void;
  setHoveredFace: (face: { bodyId: string; faceName: string } | null) => void;
  toggleBodyPick: (bodyId: string) => void;
  clearTargets: () => void;
  clearTools: () => void;
  syncPreview: () => void;
  commit: () => void;
}

export const useCombineStore = create<CombineSession>((set, get) => ({
  active: false,
  editingId: null,
  committing: false,
  pick: 'target',
  operation: 'join',
  targetBodies: [],
  toolBodies: [],
  keepTools: false,
  clearanceEnabled: false,
  clearance: DEFAULT_CUT_CLEARANCE,
  clearanceScope: 'all',
  clearanceFaces: [],
  hoveredBodyId: null,
  hoveredFace: null,
  error: null,

  open: () => {
    if (get().editingId) {
      get().close();
    } else if (get().active) {
      return;
    }
    activateTool('combine', 'Solid');
    set({
      active: true,
      editingId: null,
      pick: 'target',
      operation: 'join',
      targetBodies: [],
      toolBodies: [],
      keepTools: false,
      clearanceEnabled: false,
      clearance: DEFAULT_CUT_CLEARANCE,
      clearanceScope: 'all',
      clearanceFaces: [],
      hoveredBodyId: null,
      hoveredFace: null,
      error: null,
    });
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
  },

  edit: (feature) => {
    activateTool('combine', 'Solid');
    const rawOp = feature.params.operation;
    const operation: CombineOperation =
      rawOp === 'cut' || rawOp === 'intersect' ? rawOp : 'join';
    const targetBodies = stringIds(feature.params.targetBodies ?? feature.params.targetBodyIds).slice(0, 1);
    const toolBodies = stringIds(feature.params.toolBodies);
    const keepTools = feature.params.keepTools === true;
    const rawClearance = feature.params.clearance;
    const doc = useDocumentStore.getState().document;
    const hasClearanceParam =
      operation === 'cut' &&
      rawClearance !== undefined &&
      Math.abs(
        evalClearanceMm(
          typeof rawClearance === 'number' ? `${rawClearance} mm` : String(rawClearance),
          doc,
        ),
      ) > 1e-6;
    const clearanceEnabled = hasClearanceParam;
    const clearance = hasClearanceParam
      ? typeof rawClearance === 'number'
        ? `${rawClearance} mm`
        : String(rawClearance)
      : DEFAULT_CUT_CLEARANCE;
    const clearanceScope: CombineClearanceScope =
      clearanceEnabled && feature.params.clearanceScope === 'faces' ? 'faces' : 'all';
    const clearanceFaces =
      clearanceEnabled && clearanceScope === 'faces'
        ? readClearanceFaces(feature.refs?.clearanceFaces).filter((ref) => toolBodies.includes(ref.body))
        : [];

    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
      deactivateTool('combine');
      set({
        active: false,
        editingId: null,
        pick: 'target',
        operation: 'join',
        targetBodies: [],
        toolBodies: [],
        keepTools: false,
        clearanceEnabled: false,
        clearance: DEFAULT_CUT_CLEARANCE,
        clearanceScope: 'all',
        clearanceFaces: [],
        hoveredBodyId: null,
        hoveredFace: null,
        error: null,
      });
      resumeFeatureTip();
      return;
    }

    set({
      active: true,
      editingId: feature.id,
      pick: targetBodies.length > 0 ? 'tool' : 'target',
      operation,
      targetBodies,
      toolBodies,
      keepTools,
      clearanceEnabled,
      clearance,
      clearanceScope,
      clearanceFaces,
      hoveredBodyId: null,
      hoveredFace: null,
      error: null,
    });
    if (!(held && atTip)) get().syncPreview();
  },

  close: () => {
    clearClearancePreviewTimer();
    const editingId = get().editingId;
    deactivateTool('combine');
    if (editingId) resumeFeatureTip();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    set({
      active: false,
      editingId: null,
      committing: false,
      pick: 'target',
      operation: 'join',
      targetBodies: [],
      toolBodies: [],
      keepTools: false,
      clearanceEnabled: false,
      clearance: DEFAULT_CUT_CLEARANCE,
      clearanceScope: 'all',
      clearanceFaces: [],
      hoveredBodyId: null,
      hoveredFace: null,
      error: null,
    });
  },

  setPick: (pick) => set({ pick, hoveredBodyId: null, hoveredFace: null, error: null }),

  setOperation: (operation) => {
    if (get().operation === operation) return;
    const nextPick =
      operation !== 'cut' && get().pick === 'clearanceFaces' ? 'tool' : get().pick;
    set({ operation, pick: nextPick, hoveredFace: null, error: null });
    get().syncPreview();
  },

  setKeepTools: (keepTools) => {
    if (get().keepTools === keepTools) return;
    set({ keepTools, error: null });
    // Cut preview already keeps tool bodies hidden under the red ghost so the pocket gap stays visible.
    if (get().operation !== 'cut') {
      get().syncPreview();
    }
  },

  setClearanceEnabled: (clearanceEnabled) => {
    if (get().clearanceEnabled === clearanceEnabled) return;
    const currentPick = get().pick;
    const nextPick: CombinePickStep =
      !clearanceEnabled && currentPick === 'clearanceFaces'
        ? 'tool'
        : clearanceEnabled && get().clearanceScope === 'faces'
          ? 'clearanceFaces'
          : currentPick;
    const doc = useDocumentStore.getState().document;
    const currentMm = evalClearanceMm(get().clearance, doc);
    const nextClearance =
      clearanceEnabled && Math.abs(currentMm) <= 1e-6 ? DEFAULT_CUT_CLEARANCE : get().clearance;
    set({
      clearanceEnabled,
      clearance: nextClearance,
      pick: nextPick,
      hoveredFace: null,
      error: null,
    });
    get().syncPreview();
  },

  setClearance: (clearance) => {
    if (get().clearance === clearance) return;
    set({ clearance, error: null });
    clearClearancePreviewTimer();
    if (get().operation === 'cut' && get().clearanceEnabled) {
      clearancePreviewTimer = setTimeout(() => {
        clearancePreviewTimer = null;
        get().syncPreview();
      }, 180);
    }
  },

  stepClearance: (delta) => {
    const doc = useDocumentStore.getState().document;
    const current = evalClearanceMm(get().clearance, doc);
    const next = Math.max(0, Math.round((current + delta) * 10000) / 10000);
    set({ clearance: `${next} mm`, error: null });
    if (get().operation === 'cut' && get().clearanceEnabled) {
      get().syncPreview();
    }
  },

  setClearanceScope: (clearanceScope) => {
    const currentPick = get().pick;
    const nextPick: CombinePickStep =
      clearanceScope === 'faces'
        ? 'clearanceFaces'
        : currentPick === 'clearanceFaces'
          ? 'tool'
          : currentPick;
    set({
      clearanceScope,
      pick: nextPick,
      hoveredBodyId: null,
      hoveredFace: null,
      error: null,
    });
    if (get().operation === 'cut' && get().clearanceEnabled) {
      get().syncPreview();
    }
  },

  toggleClearanceFace: (face) => {
    const { toolBodies, clearanceFaces } = get();
    if (!toolBodies.includes(face.body)) {
      set({ error: 'Pick faces on a selected Tool body.' });
      return;
    }
    const exists = clearanceFaces.some(
      (item) => item.body === face.body && item.name === face.name,
    );
    const next = exists
      ? clearanceFaces.filter((item) => !(item.body === face.body && item.name === face.name))
      : [...clearanceFaces, face];
    set({ clearanceFaces: next, error: null });
    if (get().operation === 'cut' && get().clearanceEnabled) {
      get().syncPreview();
    }
  },

  clearClearanceFaces: () => {
    set({ clearanceFaces: [], error: null });
    if (get().operation === 'cut' && get().clearanceEnabled) {
      get().syncPreview();
    }
  },

  setHoveredBody: (hoveredBodyId) => {
    if (get().hoveredBodyId === hoveredBodyId) return;
    set({ hoveredBodyId });
  },

  setHoveredFace: (hoveredFace) => {
    const prev = get().hoveredFace;
    if (prev?.bodyId === hoveredFace?.bodyId && prev?.faceName === hoveredFace?.faceName) return;
    set({ hoveredFace });
  },

  toggleBodyPick: (bodyId) => {
    const { pick, targetBodies, toolBodies, clearanceFaces } = get();
    if (pick === 'target') {
      if (toolBodies.includes(bodyId)) {
        set({ error: 'Body is already selected as a Tool body.' });
        return;
      }
      set({ targetBodies: [bodyId], pick: 'tool', error: null });
    } else {
      if (toolBodies.includes(bodyId)) {
        set({
          toolBodies: toolBodies.filter((id) => id !== bodyId),
          clearanceFaces: clearanceFaces.filter((face) => face.body !== bodyId),
          error: null,
        });
      } else if (targetBodies.includes(bodyId)) {
        set({ error: 'Body is already selected as the Target body.' });
        return;
      } else {
        set({ toolBodies: [...toolBodies, bodyId], error: null });
      }
    }
    get().syncPreview();
  },

  clearTargets: () => {
    set({ targetBodies: [], pick: 'target', error: null });
    get().syncPreview();
  },

  clearTools: () => {
    set({ toolBodies: [], clearanceFaces: [], error: null });
    get().syncPreview();
  },

  syncPreview: () => {
    clearClearancePreviewTimer();
    const {
      active,
      operation,
      targetBodies,
      toolBodies,
      keepTools,
      clearanceEnabled,
      clearance,
      clearanceScope,
      clearanceFaces,
    } = get();
    if (!active || targetBodies.length === 0 || toolBodies.length === 0) {
      if (!useKernelStore.getState().previewCommitHeld) {
        useKernelStore.getState().clearPreview();
      }
      return;
    }
    const doc = useDocumentStore.getState().document;
    const useClearance = operation === 'cut' && clearanceEnabled;
    let clearanceExpr: string | undefined;
    if (useClearance) {
      try {
        const mm = evalClearanceMm(clearance, doc);
        if (mm > 1e-6) {
          clearanceExpr = toLengthExpression(clearance.trim() || '0', parameterContext(doc)).expr;
        }
      } catch {
        clearanceExpr = undefined;
      }
    }
    useKernelStore.getState().regeneratePreview(
      combinePreviewDocument(doc, {
        operation,
        targetBodies,
        toolBodies,
        keepTools: operation === 'cut' ? false : keepTools,
        ...(clearanceExpr
          ? {
              clearance: clearanceExpr,
              clearanceScope,
              clearanceFaces: clearanceScope === 'faces' ? clearanceFaces : undefined,
            }
          : {}),
      }),
    );
  },

  commit: () => {
    clearClearancePreviewTimer();
    const state = get();
    if (state.committing) return;
    if (state.targetBodies.length === 0) {
      set({ error: 'Select a Target body.' });
      return;
    }
    if (state.toolBodies.length === 0) {
      set({ error: 'Select at least one Tool body.' });
      return;
    }
    const targetBodies = state.targetBodies.slice(0, 1);
    const targetSet = new Set(targetBodies);
    if (state.toolBodies.some((id) => targetSet.has(id))) {
      set({ error: 'A body cannot be both a Target and a Tool body.' });
      return;
    }

    const {
      operation,
      toolBodies,
      keepTools,
      clearanceEnabled,
      clearance,
      clearanceScope,
      clearanceFaces,
      editingId,
    } = state;
    const useClearance = operation === 'cut' && clearanceEnabled;
    const doc = useDocumentStore.getState().document;
    const clearanceExpr = useClearance ? toLengthExpression(clearance.trim() || '0', parameterContext(doc)).expr : undefined;
    const params: Record<string, unknown> = {
      operation,
      targetBodies,
      toolBodies,
      keepTools,
      ...(useClearance
        ? {
            clearance: clearanceExpr || '0 mm',
            clearanceScope,
          }
        : {}),
    };
    const refs: Record<string, Ref[]> = {
      targetBodies: targetBodies.map((id) => ({ kind: 'body' as const, id })),
      toolBodies: toolBodies.map((id) => ({ kind: 'body' as const, id })),
      ...(useClearance && clearanceScope === 'faces' && clearanceFaces.length > 0
        ? { clearanceFaces }
        : {}),
    };
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: { id: editingId, params, refs },
          meta: { source: 'ui' as const, label: 'Edit Combine' },
        }
      : {
          type: 'solid.combine' as const,
          version: 1,
          params: {
            ...params,
            ...(useClearance && clearanceScope === 'faces' && clearanceFaces.length > 0
              ? { clearanceFaces }
              : {}),
          },
          meta: { source: 'ui' as const, label: 'Combine' },
        };

    const applyCommit = () => {
      const kernel = useKernelStore.getState();
      // Only hold the preview mesh across commit if it is settled (not mid-update with a stale
      // pre-clearance mesh while a clearance preview is still computing).
      if (kernel.previewSolids?.length && !kernel.previewBusy) {
        // Ensure kept tool bodies never vanish while the final rebuild runs.
        if (keepTools) {
          const kept = kernel.solids.filter(
            (s) =>
              toolBodies.some((id) => bodyOwnsSolid(id, s.bodyId)) &&
              !kernel.previewSolids!.some((p) => p.bodyId === s.bodyId),
          );
          if (kept.length > 0) {
            useKernelStore.setState({ previewSolids: [...kernel.previewSolids, ...kept] });
          }
        }
        kernel.holdPreview();
      } else {
        kernel.clearPreview();
      }

      deactivateTool('combine');
      set({
        active: false,
        editingId: null,
        committing: false,
        pick: 'target',
        operation: 'join',
        targetBodies: [],
        toolBodies: [],
        keepTools: false,
        clearanceEnabled: false,
        clearance: DEFAULT_CUT_CLEARANCE,
        clearanceScope: 'all',
        clearanceFaces: [],
        hoveredBodyId: null,
        hoveredFace: null,
        error: null,
      });

      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        activateTool('combine', 'Solid');
        set({
          active: true,
          editingId,
          committing: false,
          pick: state.pick,
          operation,
          targetBodies,
          toolBodies,
          keepTools,
          clearanceEnabled,
          clearance,
          clearanceScope,
          clearanceFaces,
          hoveredBodyId: null,
          hoveredFace: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };

    // Dispatch directly for Cut with Clearance if a debounced clearance change might not have
    // finished previewing yet (one rebuild with KernelBusyIndicator + revert on error).
    if (useClearance) {
      const dry = useDocumentStore.getState().dryRun(cmd);
      if (!dry.ok) {
        set({ error: dry.error });
        return;
      }
      applyCommit();
      return;
    }

    const kernelState = useKernelStore.getState();
    const previewAlreadyOk =
      !kernelState.previewError &&
      Array.isArray(kernelState.previewSolids) &&
      kernelState.previewSolids.length > 0;
    if (previewAlreadyOk) {
      applyCommit();
      return;
    }

    set({ committing: true, error: null });
    runAcceptedCommand(
      cmd,
      applyCommit,
      (message) => set({ committing: false, error: message }),
    );
  },
}));

registerToolSession({
  id: 'combine',
  section: 'Solid',
  isActive: () => useCombineStore.getState().active || !!useCombineStore.getState().editingId,
  close: () => useCombineStore.getState().close(),
});

// When editing an existing Combine from the timeline, `rollBeforeFeature` triggers an async
// committed rebuild whose completion clears `previewSolids`. Re-engage the Combine preview as
// soon as the rollback rebuild finishes so the preview shows and bodies don't stay highlighted blue.
useKernelStore.subscribe((state, prev) => {
  if (state.status !== 'ready') return;
  if (state.previewSolids !== null || state.previewBusy || state.previewError) return;
  const justFinishedRegen = prev.status !== 'ready' || prev.solids !== state.solids;
  if (!justFinishedRegen) return;
  const combine = useCombineStore.getState();
  if (
    !combine.active ||
    combine.committing ||
    combine.targetBodies.length === 0 ||
    combine.toolBodies.length === 0
  ) {
    return;
  }
  combine.syncPreview();
});
