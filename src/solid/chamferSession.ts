import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { type ExpressionInput, asExprString, parameterContext, toLengthExpression, userLengthMm } from '../core/expressions/parameters';
import { curvesOf, edgePickOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { FeatureNode } from '../core/document/types';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import './chamfer';
import { type ChamferEdgeRef, type ChamferMode } from './chamfer';
import { chamferChainRefs, edgeWireMidpoint, projectPointToEdgeWire } from './chamferGizmo';
import * as THREE from 'three';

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

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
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

  open: () => {
    if (get().editingId) {
      get().close();
    } else if (get().active) return;
    activateTool('chamfer3d', 'Solid');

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
    });
    if (initial.edges.length > 0) showEdges(initial.edges);
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
  },

  edit: (feature) => {
    const edges = edgesOf(feature);
    if (edges.length === 0) return;
    activateTool('chamfer3d', 'Solid');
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
      set({ active: false, editingId: null, edges: [], swapped: [], anchor: null, anchorEdge: null, error: null });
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
    });
    showEdges(edges);
  },

  close: () => {
    const editing = get().editingId;
    deactivateTool('chamfer3d');
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      active: false,
      editingId: null,
      edges: [],
      swapped: [],
      anchor: null,
      anchorEdge: null,
      error: null,
    });
    if (editing) resumeFeatureTip();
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
  },

  armDistances: () => set({ d1Typed: false, d2Typed: false }),

  setDistance1: (distance, source = 'drag') => {
    if (source === 'drag' && get().d1Typed) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ distance1: distance, error: null, d1Typed: source === 'type' });
  },

  setDistance2: (distance, source = 'drag') => {
    if (source === 'drag' && get().d2Typed) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ distance2: distance, error: null, d2Typed: source === 'type' });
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
  },

  toggleEdgeSwap: (index) => {
    const { swapped, edges } = get();
    if (index < 0 || index >= edges.length) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = edges.map((_, i) => (i === index ? !swapped[i] : Boolean(swapped[i])));
    set({ swapped: next, error: null });
  },

  clearEdges: () => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ edges: [], swapped: [], anchor: null, anchorEdge: null, error: null });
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

    set({
      edges: next,
      swapped: nextSwapped,
      anchor: anchor ?? get().anchor,
      anchorEdge,
      error: null,
    });

    useSelectionStore.getState().replaceEdges(next);
  },

  toggleEdge: (edge, anchor) => {
    get().toggleEdgeChain([edge], anchor);
  },

  setEdges: (edges) => {
    set({
      edges,
      swapped: edges.map(() => false),
      anchorEdge: edges[edges.length - 1] ?? null,
      error: null,
    });
    useSelectionStore.getState().replaceEdges(edges);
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
      useKernelStore.getState().holdPreview();
      deactivateTool('chamfer3d');
      set({ active: false, editingId: null, edges: [], swapped: [], anchor: null, anchorEdge: null, error: null });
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
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'chamfer3d',
  section: 'Solid',
  isActive: () => useChamferStore.getState().active || !!useChamferStore.getState().editingId,
  close: () => useChamferStore.getState().close(),
});
