import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { type ExpressionInput, asExprString, parameterContext, toLengthExpression, userLengthMm } from '../core/expressions/parameters';
import { curvesOf, edgePickOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { DocumentModel, FeatureNode } from '../core/document/types';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { chamferMeshSafeDistance } from '../viewport/filletMesh';
import './chamfer';
import { type ChamferEdgeRef, type ChamferMode } from './chamfer';
import { chamferChainRefs, edgeWireMidpoint, projectPointToEdgeWire } from './chamferGizmo';
import { chamferPreviewDocument } from './chamferPreview';
import * as THREE from 'three';

const DRAG_PAUSE_SETTLE_MS = 180;
const TYPE_SETTLE_MS = 120;

let selectionVersion = 0;
let settlePreviewTimer: ReturnType<typeof setTimeout> | null = null;
let requestedChamferPreview: { ver: number; key: string } | null = null;

function parseDistanceMm(raw: string): number {
  try {
    const val = userLengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch {
    return 0;
  }
}

function chamferPreviewKey(mode: ChamferMode, d1Mm: number, d2Mm: number, swapped: boolean[]): string {
  const sw = mode === 'twoDistance' ? swapped.map((s) => (s ? '1' : '0')).join('') : '';
  return `${mode}:${d1Mm.toFixed(4)}:${d2Mm.toFixed(4)}:${sw}`;
}

function clearSettleTimer(): void {
  if (settlePreviewTimer !== null) {
    clearTimeout(settlePreviewTimer);
    settlePreviewTimer = null;
  }
}

function resetPreviewTracking(clearKernelPreview = true): void {
  selectionVersion += 1;
  clearSettleTimer();
  requestedChamferPreview = null;
  if (clearKernelPreview && !useKernelStore.getState().previewCommitHeld) {
    useKernelStore.getState().clearPreview();
  }
}

function scheduleChamferPreview(delayMs: number): void {
  clearSettleTimer();
  if (typeof Worker === 'undefined') return;
  const ver = selectionVersion;
  const fire = () => {
    settlePreviewTimer = null;
    if (ver !== selectionVersion) return;
    const latest = useChamferStore.getState();
    if (!latest.active || latest.edges.length === 0) return;
    const d1Mm = parseDistanceMm(latest.distance1);
    const d2Mm = latest.mode === 'twoDistance' ? parseDistanceMm(latest.distance2) : d1Mm;
    if (!(d1Mm > 0 && d2Mm > 0)) return;
    const key = chamferPreviewKey(latest.mode, d1Mm, d2Mm, latest.swapped);
    if (latest.settledKey === key) return;

    requestedChamferPreview = { ver, key };
    useKernelStore
      .getState()
      .regeneratePreview(
        chamferPreviewDocument(
          useDocumentStore.getState().document,
          latest.mode,
          d1Mm,
          d2Mm,
          latest.edges,
          latest.swapped,
        ),
      );
  };

  if (delayMs <= 0) {
    fire();
  } else {
    settlePreviewTimer = setTimeout(fire, delayMs);
  }
}

function refreshChamferPreview(source: 'drag' | 'type' | 'snap'): void {
  const state = useChamferStore.getState();
  if (!state.active || state.edges.length === 0) {
    clearSettleTimer();
    return;
  }
  const d1Mm = parseDistanceMm(state.distance1);
  const d2Mm = state.mode === 'twoDistance' ? parseDistanceMm(state.distance2) : d1Mm;
  requestedChamferPreview = null;

  if (!(d1Mm > 0 && d2Mm > 0)) {
    clearSettleTimer();
    const kernel = useKernelStore.getState();
    if ((kernel.previewSolids !== null || kernel.previewError !== null) && !kernel.previewCommitHeld) {
      kernel.clearPreview();
    }
    useChamferStore.setState({ settledKey: null });
    return;
  }

  const safeMeshD = chamferMeshSafeDistance(state.edges, useKernelStore.getState().solids);
  const needsBrepPreview = Math.max(d1Mm, d2Mm) > safeMeshD + 1e-4;
  const kernel = useKernelStore.getState();
  if (!needsBrepPreview) {
    if ((kernel.previewSolids !== null || kernel.previewError !== null) && !kernel.previewCommitHeld) {
      kernel.clearPreview();
    }
  } else if (kernel.previewError !== null) {
    useKernelStore.setState({ previewError: null });
  }
  useChamferStore.setState({ settledKey: null });
  const delay = needsBrepPreview || source === 'snap' ? 0 : source === 'drag' ? DRAG_PAUSE_SETTLE_MS : TYPE_SETTLE_MS;
  scheduleChamferPreview(delay);
}

function sameEdge(a: ChamferEdgeRef, b: ChamferEdgeRef): boolean {
  return a.body === b.body && a.name === b.name;
}

function refsFromSelection(): { edges: ChamferEdgeRef[]; anchor: [number, number, number] | null; anchorEdge: ChamferEdgeRef | null } {
  const solids = useKernelStore.getState().solids;
  const items = useSelectionStore.getState().items;
  const edges: ChamferEdgeRef[] = [];
  let anchor: [number, number, number] | null = null;
  let anchorEdge: ChamferEdgeRef | null = null;
  for (const curve of curvesOf(items)) {
    if (curve.kind !== 'edge') continue;
    const solid = solids.find((item) => item.bodyId === curve.bodyId);
    if (!solid) continue;
    const chain = chamferChainRefs(curve.bodyId, curve.edgeName, solid);
    if (chain.length === 0) continue;
    const wire = solid.edges.find((item) => item.edgeName === curve.edgeName);
    const pick = edgePickOf(items, curve.bodyId, curve.edgeName);
    if (pick) {
      if (wire) {
        const onEdge = projectPointToEdgeWire(new THREE.Vector3(...pick), wire.points);
        anchor = [onEdge.x, onEdge.y, onEdge.z];
      } else {
        anchor = pick;
      }
    } else if (wire) {
      const mid = edgeWireMidpoint(wire.points);
      anchor = [mid.x, mid.y, mid.z];
    }
    for (const ref of chain) {
      if (!edges.some((edge) => sameEdge(edge, ref))) edges.push(ref);
    }
    anchorEdge = chain.find((ref) => ref.name === curve.edgeName) ?? chain[0] ?? anchorEdge;
  }
  return { edges, anchor, anchorEdge };
}

function showEdges(edges: ChamferEdgeRef[]) {
  useSelectionStore.getState().replaceEdges(edges);
}

function edgesOf(feature: FeatureNode): ChamferEdgeRef[] {
  const raw = feature.refs.edges;
  if (!Array.isArray(raw)) return [];
  return raw.filter((edge): edge is ChamferEdgeRef => !!edge && edge.kind === 'topo' && typeof edge.name === 'string' && typeof edge.body === 'string');
}

/** Find the non-suppressed `solid.chamfer` feature that owns `faceName`, if any. */
export function findOwningChamferFeature(faceName: string | undefined, doc: DocumentModel): FeatureNode | null {
  if (!faceName) return null;
  const slash = faceName.indexOf('/');
  if (slash <= 0) return null;
  const ownerId = faceName.slice(0, slash);
  return doc.features.find((f) => f.id === ownerId && f.type === 'solid.chamfer' && !f.suppressed) ?? null;
}

interface ChamferSession {
  active: boolean;
  editingId: string | null;
  mode: ChamferMode;
  /** Millimetres, as typed. Starts at 0. A chamfer is drawn only after a drag or typed distance. */
  distance1: string;
  distance2: string;
  d1Typed: boolean;
  d2Typed: boolean;
  edges: ChamferEdgeRef[];
  swapped: boolean[];
  anchor: [number, number, number] | null;
  anchorEdge: ChamferEdgeRef | null;
  error: string | null;
  dragging: boolean;
  settledKey: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  beginDrag: () => void;
  endDrag: () => void;
  setMode: (mode: ChamferMode) => void;
  setDistance1: (distance: string, source?: 'drag' | 'type' | 'snap') => void;
  setDistance2: (distance: string, source?: 'drag' | 'type' | 'snap') => void;
  armDistances: () => void;
  swapDistances: () => void;
  toggleEdgeSwap: (index: number) => void;
  clearEdges: () => void;
  toggleEdge: (edge: ChamferEdgeRef, anchor?: [number, number, number]) => void;
  toggleEdgeChain: (chain: ChamferEdgeRef[], anchor?: [number, number, number]) => void;
  setEdges: (edges: ChamferEdgeRef[]) => void;
  commit: () => void;
}

export const useChamferStore = create<ChamferSession>((set, get) => ({
  active: false,
  editingId: null,
  mode: 'equal',
  distance1: '0',
  distance2: '0',
  d1Typed: false,
  d2Typed: false,
  edges: [],
  swapped: [],
  anchor: null,
  anchorEdge: null,
  error: null,
  dragging: false,
  settledKey: null,

  open: () => {
    if (get().editingId) {
      get().close();
    } else if (get().active) return;
    activateTool('chamfer3d', 'Solid');
    resetPreviewTracking(true);

    const initial = refsFromSelection();
    set({
      active: true,
      editingId: null,
      mode: 'equal',
      distance1: '0',
      distance2: '0',
      d1Typed: false,
      d2Typed: false,
      edges: initial.edges,
      swapped: initial.edges.map(() => false),
      anchor: initial.anchor,
      anchorEdge: initial.anchorEdge,
      error: null,
      dragging: false,
      settledKey: null,
    });
    if (initial.edges.length > 0) showEdges(initial.edges);
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
  },

  edit: (feature) => {
    const edges = edgesOf(feature);
    if (edges.length === 0) return;
    activateTool('chamfer3d', 'Solid');
    resetPreviewTracking(true);
    const mode: ChamferMode = feature.params.mode === 'twoDistance' ? 'twoDistance' : 'equal';
    const distance1 = asExprString((feature.params.distance1 as ExpressionInput | undefined) ?? '0');
    const distance2 = mode === 'twoDistance'
      ? asExprString((feature.params.distance2 as ExpressionInput | undefined) ?? (feature.params.distance1 as ExpressionInput | undefined) ?? '0')
      : distance1;
    const rawSwapped = Array.isArray(feature.params.swapped) ? feature.params.swapped : [];
    const swapped = edges.map((_, i) => Boolean(rawSwapped[i]));
    set({ active: false, editingId: feature.id });
    if (!rollBeforeFeature(feature.id)) {
      deactivateTool('chamfer3d');
      set({ active: false, editingId: null, edges: [], swapped: [], anchor: null, anchorEdge: null, error: null, dragging: false, settledKey: null });
      resumeFeatureTip();
      return;
    }
    set({
      active: true,
      editingId: feature.id,
      mode,
      distance1,
      distance2,
      d1Typed: false,
      d2Typed: false,
      edges,
      swapped,
      anchor: null,
      anchorEdge: edges[0] ?? null,
      error: null,
      dragging: false,
      settledKey: null,
    });
    showEdges(edges);
    refreshChamferPreview('type');
  },

  close: () => {
    const editing = get().editingId;
    deactivateTool('chamfer3d');
    resetPreviewTracking(true);
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      active: false,
      editingId: null,
      edges: [],
      swapped: [],
      anchor: null,
      anchorEdge: null,
      error: null,
      dragging: false,
      settledKey: null,
    });
    if (editing) resumeFeatureTip();
  },

  beginDrag: () => {
    if (!get().active) return;
    clearSettleTimer();
    set({ dragging: true });
  },

  endDrag: () => {
    const state = get();
    if (!state.dragging) return;
    set({ dragging: false });
    if (!state.active || state.edges.length === 0) return;
    const d1Mm = parseDistanceMm(state.distance1);
    const d2Mm = state.mode === 'twoDistance' ? parseDistanceMm(state.distance2) : d1Mm;
    if (!(d1Mm > 0 && d2Mm > 0)) return;
    const key = chamferPreviewKey(state.mode, d1Mm, d2Mm, state.swapped);
    if (state.settledKey === key) return;
    scheduleChamferPreview(0);
  },

  setMode: (mode) => {
    const state = get();
    if (state.mode === mode) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    if (mode === 'twoDistance') {
      const d2 = state.distance2 === '0' && state.distance1 !== '0' ? state.distance1 : state.distance2;
      set({ mode, distance2: d2, d1Typed: false, d2Typed: false, error: null });
    } else {
      set({ mode, d1Typed: false, d2Typed: false, error: null });
    }
    refreshChamferPreview('type');
  },

  armDistances: () => set({ d1Typed: false, d2Typed: false }),

  setDistance1: (distance, source = 'drag') => {
    if (source === 'drag' && get().d1Typed) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ distance1: distance, error: null, d1Typed: source === 'type' });
    refreshChamferPreview(source);
  },

  setDistance2: (distance, source = 'drag') => {
    if (source === 'drag' && get().d2Typed) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ distance2: distance, error: null, d2Typed: source === 'type' });
    refreshChamferPreview(source);
  },

  swapDistances: () => {
    const { distance1, distance2 } = get();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      distance1: distance2,
      distance2: distance1,
      d1Typed: true,
      d2Typed: true,
      error: null,
    });
    refreshChamferPreview('type');
  },

  toggleEdgeSwap: (index) => {
    const { swapped, edges } = get();
    if (index < 0 || index >= edges.length) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = edges.map((_, i) => (i === index ? !swapped[i] : Boolean(swapped[i])));
    set({ swapped: next, error: null });
    refreshChamferPreview('snap');
  },

  clearEdges: () => {
    resetPreviewTracking(true);
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ edges: [], swapped: [], anchor: null, anchorEdge: null, error: null, settledKey: null });
    useSelectionStore.getState().replaceEdges([]);
  },

  toggleEdgeChain: (chain, anchor) => {
    if (chain.length === 0) return;
    const { edges, swapped } = get();
    const allExist = chain.every((item) => edges.some((edge) => sameEdge(edge, item)));

    let next: ChamferEdgeRef[];
    let nextSwapped: boolean[];
    let anchorEdge: ChamferEdgeRef | null;
    if (allExist) {
      next = [];
      nextSwapped = [];
      for (let i = 0; i < edges.length; i++) {
        if (!chain.some((item) => sameEdge(edges[i], item))) {
          next.push(edges[i]);
          nextSwapped.push(Boolean(swapped[i]));
        }
      }
      anchorEdge = next[next.length - 1] ?? null;
    } else {
      const toAdd = chain.filter((item) => !edges.some((edge) => sameEdge(edge, item)));
      next = [...edges, ...toAdd];
      nextSwapped = [...edges.map((_, i) => Boolean(swapped[i])), ...toAdd.map(() => false)];
      anchorEdge = chain[0] ?? next[next.length - 1] ?? null;
    }

    resetPreviewTracking(true);
    set({
      edges: next,
      swapped: nextSwapped,
      anchor: anchor ?? get().anchor,
      anchorEdge,
      error: null,
      settledKey: null,
    });

    useSelectionStore.getState().replaceEdges(next);
    if (next.length > 0) refreshChamferPreview('type');
  },

  toggleEdge: (edge, anchor) => {
    get().toggleEdgeChain([edge], anchor);
  },

  setEdges: (edges) => {
    resetPreviewTracking(true);
    set({
      edges,
      swapped: edges.map(() => false),
      anchorEdge: edges[edges.length - 1] ?? null,
      error: null,
      settledKey: null,
    });
    useSelectionStore.getState().replaceEdges(edges);
    if (edges.length > 0) refreshChamferPreview('type');
  },

  commit: () => {
    const state = get();
    if (state.edges.length === 0) {
      set({ error: 'Select at least one edge to chamfer.' });
      return;
    }
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    let d1Mm = 0;
    let d2Mm = 0;
    try {
      d1Mm = userLengthMm(state.distance1 || '0', ctx);
      d2Mm = state.mode === 'twoDistance' ? userLengthMm(state.distance2 || '0', ctx) : d1Mm;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (d1Mm <= 0 || (state.mode === 'twoDistance' && d2Mm <= 0)) {
      set({ error: 'Chamfer distance must be greater than zero.' });
      return;
    }

    const d1Raw = toLengthExpression(state.distance1, ctx).expr;
    const d2Raw = toLengthExpression(state.distance2, ctx).expr;
    const distance1 = /^[+-]?\d+(?:\.\d+)?$/.test(d1Raw) ? `${d1Raw}mm` : d1Raw;
    const distance2 = /^[+-]?\d+(?:\.\d+)?$/.test(d2Raw) ? `${d2Raw}mm` : d2Raw;
    const distance1Expr = { expr: distance1, unit: 'length' as const };
    const distance2Expr = { expr: distance2, unit: 'length' as const };
    const mode = state.mode;
    const edges = state.edges;
    const swapped = state.swapped;
    const editingId = state.editingId;
    const nextParams: Record<string, unknown> = {
      mode,
      distance1: distance1Expr,
    };
    if (mode === 'twoDistance') {
      nextParams.distance2 = distance2Expr;
      nextParams.swapped = swapped.some(Boolean) ? edges.map((_, i) => Boolean(swapped[i])) : undefined;
    } else {
      nextParams.distance2 = undefined;
      nextParams.swapped = undefined;
    }
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: { id: editingId, params: nextParams, refs: { edges } },
          meta: { source: 'ui' as const, label: 'Edit Chamfer' },
        }
      : {
          type: 'solid.chamfer' as const,
          version: 1,
          params: {
            mode,
            distance1,
            ...(mode === 'twoDistance' ? { distance2 } : {}),
            ...(mode === 'twoDistance' && swapped.some(Boolean) ? { swapped } : {}),
            edges,
          },
          meta: { source: 'ui' as const, label: 'Chamfer' },
        };

    runAcceptedCommand(cmd, () => {
      resetPreviewTracking(false);
      useKernelStore.getState().holdPreview();
      deactivateTool('chamfer3d');
      set({ active: false, editingId: null, edges: [], swapped: [], anchor: null, anchorEdge: null, error: null, dragging: false, settledKey: null });
      useSelectionStore.getState().clearCurves();

      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        showEdges(state.edges);
        useSelectionStore.getState().replaceEdges(state.edges);
        activateTool('chamfer3d', 'Solid');
        set({
          active: true,
          editingId,
          mode: state.mode,
          distance1: state.distance1,
          distance2: state.distance2,
          edges: state.edges,
          swapped: state.swapped,
          anchor: state.anchor,
          anchorEdge: state.anchorEdge,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, (message) => set({ error: message, settledKey: null }));
  },
}));

useKernelStore.subscribe((state, prev) => {
  const chamfer = useChamferStore.getState();
  if (!chamfer.active || !requestedChamferPreview || requestedChamferPreview.ver !== selectionVersion) return;
  if (state.previewBusy) return;
  const changed =
    state.previewError !== prev.previewError ||
    state.previewSolids !== prev.previewSolids ||
    prev.previewBusy !== state.previewBusy;
  if (!changed) return;

  const req = requestedChamferPreview;
  const d1Mm = parseDistanceMm(chamfer.distance1);
  const d2Mm = chamfer.mode === 'twoDistance' ? parseDistanceMm(chamfer.distance2) : d1Mm;
  const curKey = d1Mm > 0 && d2Mm > 0 ? chamferPreviewKey(chamfer.mode, d1Mm, d2Mm, chamfer.swapped) : '';

  if (state.previewError) {
    requestedChamferPreview = null;
    if (curKey === req.key) {
      useChamferStore.setState({ error: state.previewError, settledKey: null });
    }
    return;
  }

  if (state.previewSolids && state.previewSolids.length > 0) {
    requestedChamferPreview = null;
    if (curKey === req.key) {
      useChamferStore.setState({ error: null, settledKey: req.key });
    } else {
      const safeMeshD =
        d1Mm > 0 && d2Mm > 0 && chamfer.edges.length > 0
          ? chamferMeshSafeDistance(chamfer.edges, useKernelStore.getState().solids)
          : Infinity;
      const needsBrepPreview = Math.max(d1Mm, d2Mm) > safeMeshD + 1e-4;
      if (needsBrepPreview) {
        scheduleChamferPreview(0);
      } else if (!useKernelStore.getState().previewCommitHeld) {
        useKernelStore.getState().clearPreview();
      }
    }
  }
});

registerToolSession({
  id: 'chamfer3d',
  section: 'Solid',
  isActive: () => useChamferStore.getState().active || !!useChamferStore.getState().editingId,
  close: () => useChamferStore.getState().close(),
});
