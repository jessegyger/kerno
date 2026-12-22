import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { type ExpressionInput, asExprString, parameterContext, toLengthExpression, userLengthMm } from '../core/expressions/parameters';
import { bodyIdsOf, curvesOf, edgePickOf, pickedFacesOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { DocumentModel, FeatureNode } from '../core/document/types';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import './chamfer';
import { type ChamferCornerFlavor, type ChamferEdgeRef, type ChamferMode } from './chamfer';
import { type ConcentricWallRef, type VertexTargetRef } from './fillet';
import { alignedWallCornerSwaps, detectConcentricWallPairs } from './filletGizmo';
import { cutAxisFromEdgeDistances, edgeDistancesFromAxis, sameVertexTarget } from './vertexPick';
import { formatSketchMm } from '../sketch/snaps';
import { chamferBodyEdgeRefs, chamferChainRefs, chamferFaceBoundaryEdgeRefs, edgeWireMidpoint, projectPointToEdgeWire } from './chamferGizmo';
import { chamferPreviewDocument } from './chamferPreview';
import * as THREE from 'three';

const TYPE_SETTLE_MS = 120;

let selectionVersion = 0;
let settlePreviewTimer: ReturnType<typeof setTimeout> | null = null;
let requestedChamferPreview: { ver: number; key: string } | null = null;
let lastChamferSource: 'drag' | 'type' | 'snap' = 'drag';
let lastChamferField: 'd1' | 'd2' = 'd1';
let lastGoodD1Mm: number | null = null;
let lastGoodD2Mm: number | null = null;
/** Snapshot of the already-rendered solid held across rollback when entering Edit mode (zero flash, zero recompute). */
let heldEditSolids: ReturnType<typeof useKernelStore.getState>['solids'] | null = null;

function parseDistanceMm(raw: string): number {
  try {
    const val = userLengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch {
    return 0;
  }
}

function chamferPreviewKey(
  mode: ChamferMode,
  d1Mm: number,
  d2Mm: number,
  swapped: boolean[],
  vertices: readonly VertexTargetRef[] = [],
  cornerFlavor: ChamferCornerFlavor = 'patch',
  concentricWall = false,
  concentricWallRef: ConcentricWallRef = 'outer',
): string {
  const sw = mode === 'twoDistance' ? swapped.map((s) => (s ? '1' : '0')).join('') : '';
  const vx = vertices
    .map((v) => {
      const ax = v.cutAxis ? `${v.cutAxis[0].toFixed(3)},${v.cutAxis[1].toFixed(3)},${v.cutAxis[2].toFixed(3)}` : 'd';
      const ed = v.edgeDistances ? v.edgeDistances.map((d) => d.toFixed(3)).join(',') : '';
      return `${ax}:${ed}`;
    })
    .join('|');
  const cw = concentricWall ? (concentricWallRef === 'inner' ? 'ci' : 'co') : 'n';
  return `${mode}:${cornerFlavor}:${cw}:${d1Mm.toFixed(4)}:${d2Mm.toFixed(4)}:${sw}:${vx}`;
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
    if (!latest.active || (latest.edges.length === 0 && latest.vertices.length === 0)) return;
    const d1Mm = parseDistanceMm(latest.distance1);
    const d2Mm = latest.mode === 'twoDistance' ? parseDistanceMm(latest.distance2) : d1Mm;
    if (!(d1Mm > 0 && d2Mm > 0)) return;
    const key = chamferPreviewKey(
      latest.mode,
      d1Mm,
      d2Mm,
      latest.swapped,
      latest.vertices,
      latest.cornerFlavor,
      latest.concentricWall,
      latest.concentricWallRef,
    );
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
          latest.vertices.length > 0 ? latest.vertices : undefined,
          latest.cornerFlavor,
          latest.concentricWall,
          latest.concentricWallRef,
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
  if (!state.active || (state.edges.length === 0 && state.vertices.length === 0)) {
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

  // Always stream real B-Rep kernel previews (never fall back to a fake procedural mesh).
  // Keep the last valid B-Rep preview solid steady on screen while the next frame streams in.
  const kernel = useKernelStore.getState();
  if (kernel.previewError !== null) {
    useKernelStore.setState({ previewError: null });
  }
  useChamferStore.setState({ settledKey: null });
  const delay = source === 'type' ? TYPE_SETTLE_MS : 0;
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

function verticesOf(feature: FeatureNode): VertexTargetRef[] {
  const raw = feature.params.vertices;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (v): v is VertexTargetRef =>
      !!v &&
      typeof v === 'object' &&
      typeof (v as VertexTargetRef).body === 'string' &&
      Array.isArray((v as VertexTargetRef).point) &&
      (v as VertexTargetRef).point.length === 3 &&
      Array.isArray((v as VertexTargetRef).tipAxis) &&
      (v as VertexTargetRef).tipAxis.length === 3,
  );
}

function chamferTargetsBody(feat: FeatureNode, bodyId: string): boolean {
  const bodies = new Set<string>();
  const rawEdges = feat.refs?.edges;
  if (Array.isArray(rawEdges)) {
    for (const ref of rawEdges) {
      if (ref && ref.kind === 'topo' && typeof ref.body === 'string' && ref.body) bodies.add(ref.body);
    }
  }
  const rawVerts = feat.params?.vertices;
  if (Array.isArray(rawVerts)) {
    for (const v of rawVerts) {
      if (v && typeof v === 'object' && typeof (v as { body?: unknown }).body === 'string') {
        bodies.add((v as { body: string }).body);
      }
    }
  }
  if (typeof feat.params?.body === 'string' && feat.params.body) bodies.add(feat.params.body);
  return bodies.size === 0 || bodies.has(bodyId);
}

/**
 * Find the non-suppressed `solid.chamfer` feature that owns `faceName`, if any.
 * When `bodyId` is provided, faces imprinted onto a different body (e.g. via Combine cut) are ignored.
 */
export function findOwningChamferFeature(
  faceName: string | undefined,
  doc: DocumentModel,
  bodyId?: string,
): FeatureNode | null {
  if (!faceName) return null;
  const slash = faceName.indexOf('/');
  if (slash <= 0) return null;
  const ownerId = faceName.slice(0, slash);
  const feat = doc.features.find((f) => f.id === ownerId && f.type === 'solid.chamfer' && !f.suppressed) ?? null;
  if (!feat) return null;
  if (bodyId && !chamferTargetsBody(feat, bodyId)) return null;
  return feat;
}

interface ChamferSession {
  active: boolean;
  editingId: string | null;
  mode: ChamferMode;
  cornerFlavor: ChamferCornerFlavor;
  concentricWall: boolean;
  concentricWallRef: ConcentricWallRef;
  /** Millimetres, as typed. Starts at 0. A chamfer is drawn only after a drag or typed distance. */
  distance1: string;
  distance2: string;
  d1Typed: boolean;
  d2Typed: boolean;
  edges: ChamferEdgeRef[];
  vertices: VertexTargetRef[];
  /** When true, clicking an edge selects its smooth tangent chain; when false, selects only that single edge. */
  tangentChain: boolean;
  /** The exact edges clicked/seeded by the user before tangent-chain expansion. */
  seedEdges: ChamferEdgeRef[];
  hoveredVertex: VertexTargetRef | null;
  vertexSnapEnabled: boolean;
  snappedVertexDot: { point: [number, number, number]; kind: 'endpoint' | 'midpoint' } | null;
  swapped: boolean[];
  anchor: [number, number, number] | null;
  anchorEdge: ChamferEdgeRef | null;
  error: string | null;
  dragging: boolean;
  settledKey: string | null;

  open: () => void;
  openWithHandoff: (handoff: {
    edges: ChamferEdgeRef[];
    vertices?: VertexTargetRef[];
    anchor: [number, number, number] | null;
    anchorEdge: ChamferEdgeRef | null;
    distance: string;
    cornerFlavor?: ChamferCornerFlavor;
    concentricWall?: boolean;
    concentricWallRef?: ConcentricWallRef;
    editingId?: string | null;
  }) => void;
  edit: (feature: FeatureNode) => void;
  close: (options?: { keepRollback?: boolean }) => void;
  beginDrag: () => void;
  endDrag: () => void;
  setMode: (mode: ChamferMode) => void;
  setCornerFlavor: (cornerFlavor: ChamferCornerFlavor) => void;
  setConcentricWall: (on: boolean) => void;
  swapConcentricWallRef: () => void;
  setTangentChain: (on: boolean) => void;
  setDistance1: (distance: string, source?: 'drag' | 'type' | 'snap') => void;
  setDistance2: (distance: string, source?: 'drag' | 'type' | 'snap') => void;
  armDistances: () => void;
  swapDistances: () => void;
  toggleEdgeSwap: (index: number) => void;
  clearEdges: () => void;
  toggleEdge: (edge: ChamferEdgeRef, anchor?: [number, number, number]) => void;
  toggleEdgeChain: (chain: ChamferEdgeRef[], anchor?: [number, number, number]) => void;
  setEdges: (edges: ChamferEdgeRef[]) => void;
  toggleVertex: (vertex: VertexTargetRef) => void;
  setVertexCutAxis: (index: number, cutAxis: [number, number, number] | undefined) => void;
  setVertexEdgeDistances: (index: number, distances: number[] | undefined) => void;
  setHoveredVertex: (vertex: VertexTargetRef | null) => void;
  toggleVertexSnap: () => void;
  setSnappedVertexDot: (dot: { point: [number, number, number]; kind: 'endpoint' | 'midpoint' } | null) => void;
  clearVertices: () => void;
  commit: () => void;
}

export const useChamferStore = create<ChamferSession>((set, get) => ({
  active: false,
  editingId: null,
  mode: 'equal',
  cornerFlavor: 'patch',
  concentricWall: false,
  concentricWallRef: 'outer',
  distance1: '0',
  distance2: '0',
  d1Typed: false,
  d2Typed: false,
  edges: [],
  vertices: [],
  tangentChain: true,
  seedEdges: [],
  hoveredVertex: null,
  vertexSnapEnabled: true,
  snappedVertexDot: null,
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

    let initial = refsFromSelection();
    let pickedFacesConverted = false;
    let pickedBodiesConverted = false;
    if (initial.edges.length === 0) {
      const selItems = useSelectionStore.getState().items;
      const pickedFaces = pickedFacesOf(selItems);
      if (pickedFaces.length > 0) {
        const solids = useKernelStore.getState().solids;
        const collected: ChamferEdgeRef[] = [];
        const seen = new Set<string>();
        let anchor: [number, number, number] | null = null;
        for (const pf of pickedFaces) {
          const solid = solids.find((s) => s.bodyId === pf.bodyId);
          if (!solid) continue;
          for (const ref of chamferFaceBoundaryEdgeRefs(pf.bodyId, pf.faceName, solid)) {
            const key = `${ref.body}:${ref.name}`;
            if (seen.has(key)) continue;
            seen.add(key);
            collected.push(ref);
            if (!anchor) {
              const wire = solid.edges.find((w) => w.edgeName === ref.name);
              if (wire) {
                const mid = edgeWireMidpoint(wire.points);
                anchor = [mid.x, mid.y, mid.z];
              }
            }
          }
        }
        if (collected.length > 0) {
          initial = { edges: collected, anchor, anchorEdge: collected[0] ?? null };
          pickedFacesConverted = true;
        }
      } else {
        // Double-clicking a body and opening Chamfer grabs all sharp edges of that body.
        const bodyIds = bodyIdsOf(selItems);
        if (bodyIds.length > 0) {
          const solids = useKernelStore.getState().solids;
          const collected: ChamferEdgeRef[] = [];
          const seen = new Set<string>();
          let anchor: [number, number, number] | null = null;
          for (const bodyId of bodyIds) {
            const solid = solids.find((s) => s.bodyId === bodyId);
            if (!solid) continue;
            for (const ref of chamferBodyEdgeRefs(bodyId, solid)) {
              const key = `${ref.body}:${ref.name}`;
              if (seen.has(key)) continue;
              seen.add(key);
              collected.push(ref);
              if (!anchor) {
                const wire = solid.edges.find((w) => w.edgeName === ref.name);
                if (wire) {
                  const mid = edgeWireMidpoint(wire.points);
                  anchor = [mid.x, mid.y, mid.z];
                }
              }
            }
          }
          if (collected.length > 0) {
            initial = { edges: collected, anchor, anchorEdge: collected[0] ?? null };
            pickedBodiesConverted = true;
          }
        }
      }
    }

    activateTool('chamfer3d', 'Solid');
    resetPreviewTracking(true);
    set({
      active: true,
      editingId: null,
      mode: 'equal',
      cornerFlavor: 'patch',
      concentricWall: false,
      concentricWallRef: 'outer',
      distance1: '0',
      distance2: '0',
      d1Typed: false,
      d2Typed: false,
      edges: initial.edges,
      seedEdges: initial.edges,
      tangentChain: true,
      vertices: [],
      hoveredVertex: null,
      swapped: initial.edges.map(() => false),
      anchor: initial.anchor,
      anchorEdge: initial.anchorEdge,
      error: null,
      dragging: false,
      settledKey: null,
    });
    if (initial.edges.length > 0) {
      if (pickedFacesConverted) {
        useSelectionStore.getState().setFace(null);
      }
      if (pickedBodiesConverted) {
        useSelectionStore.getState().clearBodies();
      }
      showEdges(initial.edges);
    }
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
  },

  openWithHandoff: ({ edges, vertices = [], anchor, anchorEdge, distance, cornerFlavor = 'patch', concentricWall = false, concentricWallRef = 'outer', editingId = null }) => {
    if (get().editingId) {
      get().close();
    } else if (get().active) return;
    activateTool('chamfer3d', 'Solid');
    resetPreviewTracking(true);
    const distStr = distance && distance.trim() ? distance : '0';
    set({
      active: true,
      editingId,
      mode: 'equal',
      cornerFlavor,
      concentricWall,
      concentricWallRef,
      distance1: distStr,
      distance2: distStr,
      d1Typed: false,
      d2Typed: false,
      edges,
      vertices,
      hoveredVertex: null,
      swapped: edges.map(() => false),
      anchor,
      anchorEdge,
      error: null,
      dragging: false,
      settledKey: null,
    });
    if (edges.length > 0) showEdges(edges);
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    if ((edges.length > 0 || vertices.length > 0) && parseDistanceMm(distStr) > 0) {
      refreshChamferPreview('type');
    }
  },

  edit: (feature) => {
    const edges = edgesOf(feature);
    const vertices = verticesOf(feature);
    if (edges.length === 0 && vertices.length === 0) return;
    // Keep the currently rendered solid on screen while rolling back so editing never flashes
    // back to the un-chamfered corner or wastes compute re-solving the unchanged vertex chamfer.
    const existingSolids = useKernelStore.getState().solids;
    activateTool('chamfer3d', 'Solid');
    resetPreviewTracking(false);
    const mode: ChamferMode = feature.params.mode === 'twoDistance' ? 'twoDistance' : 'equal';
    const cornerFlavor: ChamferCornerFlavor =
      feature.params.cornerFlavor === 'mitre' || feature.params.cornerFlavor === 'setback'
        ? feature.params.cornerFlavor
        : 'patch';
    const concentricWall = feature.params.concentricWall === true;
    const concentricWallRef: ConcentricWallRef =
      feature.params.concentricWallRef === 'inner' ? 'inner' : 'outer';
    const distance1 = asExprString((feature.params.distance1 as ExpressionInput | undefined) ?? '0');
    const distance2 = mode === 'twoDistance'
      ? asExprString((feature.params.distance2 as ExpressionInput | undefined) ?? (feature.params.distance1 as ExpressionInput | undefined) ?? '0')
      : distance1;
    const rawSwapped = Array.isArray(feature.params.swapped) ? feature.params.swapped : [];
    const swapped = edges.map((_, i) => Boolean(rawSwapped[i]));
    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    heldEditSolids = held && atTip ? existingSolids : null;
    if (!rollBeforeFeature(feature.id)) {
      heldEditSolids = null;
      useKernelStore.getState().clearPreview();
      deactivateTool('chamfer3d');
      set({ active: false, editingId: null, edges: [], vertices: [], hoveredVertex: null, swapped: [], anchor: null, anchorEdge: null, error: null, dragging: false, settledKey: null });
      resumeFeatureTip();
      return;
    }
    const d1Mm = parseDistanceMm(distance1);
    const d2Mm = mode === 'twoDistance' ? parseDistanceMm(distance2) : d1Mm;
    const initialKey =
      heldEditSolids && d1Mm > 0 && d2Mm > 0
        ? chamferPreviewKey(mode, d1Mm, d2Mm, swapped, vertices, cornerFlavor, concentricWall, concentricWallRef)
        : null;
    set({
      active: true,
      editingId: feature.id,
      mode,
      cornerFlavor,
      concentricWall,
      concentricWallRef,
      distance1,
      distance2,
      d1Typed: false,
      d2Typed: false,
      edges,
      vertices,
      hoveredVertex: null,
      swapped,
      anchor: vertices.length > 0 ? vertices[vertices.length - 1].point : null,
      anchorEdge: edges[0] ?? null,
      error: null,
      dragging: false,
      settledKey: initialKey,
    });
    if (edges.length > 0) {
      showEdges(edges);
      if (!heldEditSolids) refreshChamferPreview('type');
    } else if (!heldEditSolids) {
      refreshChamferPreview('type');
    }
  },

  close: (options) => {
    const editing = get().editingId;
    const willResume = Boolean(editing && !options?.keepRollback);
    heldEditSolids = null;
    deactivateTool('chamfer3d');
    if (willResume) {
      // Hold the current preview solid on screen while resumeFeatureTip() restores the tip,
      // preventing a flash back to the un-chamfered rolled-back solid on Escape/Cancel.
      resetPreviewTracking(false);
      useKernelStore.getState().holdPreview();
    } else {
      resetPreviewTracking(true);
    }
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      active: false,
      editingId: null,
      edges: [],
      vertices: [],
      hoveredVertex: null,
      snappedVertexDot: null,
      swapped: [],
      anchor: null,
      anchorEdge: null,
      error: null,
      dragging: false,
      settledKey: null,
    });
    if (willResume) resumeFeatureTip();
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
    if (!state.active || (state.edges.length === 0 && state.vertices.length === 0)) return;
    const d1Mm = parseDistanceMm(state.distance1);
    const d2Mm = state.mode === 'twoDistance' ? parseDistanceMm(state.distance2) : d1Mm;
    if (!(d1Mm > 0 && d2Mm > 0)) return;
    const key = chamferPreviewKey(
      state.mode,
      d1Mm,
      d2Mm,
      state.swapped,
      state.vertices,
      state.cornerFlavor,
      state.concentricWall,
      state.concentricWallRef,
    );
    if (state.settledKey === key) return;
    scheduleChamferPreview(0);
  },

  setTangentChain: (tangentChain) => {
    if (get().tangentChain === tangentChain) return;
    const { edges, seedEdges } = get();
    const baseSeeds = seedEdges.length > 0 ? seedEdges : edges.length > 0 ? [edges[0]!] : [];
    let nextEdges: ChamferEdgeRef[] = edges;
    if (baseSeeds.length > 0) {
      if (!tangentChain) {
        nextEdges = baseSeeds;
      } else {
        const solids = useKernelStore.getState().solids;
        const expanded: ChamferEdgeRef[] = [];
        const seen = new Set<string>();
        for (const seed of baseSeeds) {
          const solid = solids.find((s) => s.bodyId === seed.body);
          const chain = solid ? chamferChainRefs(seed.body, seed.name, solid, true) : [seed];
          for (const ref of chain.length > 0 ? chain : [seed]) {
            const key = `${ref.body}:${ref.name}`;
            if (seen.has(key)) continue;
            seen.add(key);
            expanded.push(ref);
          }
        }
        nextEdges = expanded;
      }
    }
    resetPreviewTracking(false);
    set({
      tangentChain,
      edges: nextEdges,
      seedEdges: baseSeeds,
      swapped: nextEdges.map(() => false),
      anchorEdge: nextEdges[0] ?? null,
      error: null,
      settledKey: null,
    });
    useSelectionStore.getState().replaceEdges(nextEdges);
    if (nextEdges.length > 0 && parseDistanceMm(get().distance1) > 0) {
      refreshChamferPreview('drag');
    }
  },

  setMode: (mode) => {
    const state = get();
    if (state.mode === mode) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    if (mode === 'twoDistance') {
      const d2 = state.distance2 === '0' && state.distance1 !== '0' ? state.distance1 : state.distance2;
      const nextCorner = state.cornerFlavor === 'setback' ? 'patch' : state.cornerFlavor;
      const alignedSwapped = alignedWallCornerSwaps(state.edges, state.swapped, useKernelStore.getState().solids);
      set({
        mode,
        cornerFlavor: nextCorner,
        distance2: d2,
        swapped: alignedSwapped,
        d1Typed: false,
        d2Typed: false,
        error: null,
        settledKey: null,
      });
    } else {
      set({ mode, d1Typed: false, d2Typed: false, error: null, settledKey: null });
    }
    refreshChamferPreview('type');
  },

  setCornerFlavor: (cornerFlavor) => {
    const state = get();
    if (state.cornerFlavor === cornerFlavor) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ cornerFlavor, error: null, settledKey: null });
    refreshChamferPreview('type');
  },

  setConcentricWall: (concentricWall) => {
    const state = get();
    if (state.concentricWall === concentricWall) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ concentricWall, error: null, settledKey: null });
    refreshChamferPreview('type');
  },

  swapConcentricWallRef: () => {
    const state = get();
    const nextRef: ConcentricWallRef = state.concentricWallRef === 'outer' ? 'inner' : 'outer';
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ concentricWallRef: nextRef, error: null, settledKey: null });
    refreshChamferPreview('type');
  },

  armDistances: () => set({ d1Typed: false, d2Typed: false }),

  setDistance1: (distance, source = 'drag') => {
    if (source === 'drag' && get().d1Typed) return;
    lastChamferSource = source;
    lastChamferField = 'd1';
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const prev = get();
    const prevD = parseDistanceMm(prev.distance1);
    const nextD = parseDistanceMm(distance);
    const scaledVertices =
      nextD > 0 && prev.vertices.some((v) => v.edgeDistances && v.edgeDistances.length > 0)
        ? prev.vertices.map((v) => {
            if (!v.edgeDistances || v.edgeDistances.length === 0) return v;
            const avg = v.edgeDistances.reduce((a, b) => a + b, 0) / v.edgeDistances.length;
            const factor = prevD > 1e-4 ? nextD / prevD : avg > 1e-4 ? nextD / avg : 1;
            return {
              ...v,
              edgeDistances: v.edgeDistances.map((d) => Math.max(0.1, Number((d * factor).toFixed(3)))),
            };
          })
        : prev.vertices;
    set({ distance1: distance, vertices: scaledVertices, error: null, d1Typed: source === 'type' });
    refreshChamferPreview(source);
  },

  setDistance2: (distance, source = 'drag') => {
    if (source === 'drag' && get().d2Typed) return;
    lastChamferSource = source;
    lastChamferField = 'd2';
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
    const toggleIndices = new Set<number>([index]);
    const wallInfo = detectConcentricWallPairs(edges, useKernelStore.getState().solids);
    for (const pair of wallInfo.pairs ?? []) {
      if (pair.outIndex === index || pair.inIndex === index) {
        toggleIndices.add(pair.outIndex);
        toggleIndices.add(pair.inIndex);
      }
    }
    const next = edges.map((_, i) => (toggleIndices.has(i) ? !swapped[i] : Boolean(swapped[i])));
    set({ swapped: next, error: null });
    refreshChamferPreview('snap');
  },

  clearEdges: () => {
    resetPreviewTracking(true);
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ edges: [], seedEdges: [], swapped: [], anchor: null, anchorEdge: null, error: null, settledKey: null });
    useSelectionStore.getState().replaceEdges([]);
  },

  toggleEdgeChain: (chain, anchor) => {
    if (chain.length === 0) return;
    const { edges, seedEdges, swapped } = get();
    const allExist = chain.every((item) => edges.some((edge) => sameEdge(edge, item)));

    let next: ChamferEdgeRef[];
    let nextSeeds: ChamferEdgeRef[];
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
      nextSeeds = seedEdges.filter((seed) => !chain.some((item) => sameEdge(seed, item)));
      anchorEdge = next[next.length - 1] ?? null;
    } else {
      const toAdd = chain.filter((item) => !edges.some((edge) => sameEdge(edge, item)));
      next = [...edges, ...toAdd];
      nextSwapped = [...edges.map((_, i) => Boolean(swapped[i])), ...toAdd.map(() => false)];
      if (get().mode === 'twoDistance' && toAdd.length > 0) {
        nextSwapped = alignedWallCornerSwaps(next, nextSwapped, useKernelStore.getState().solids);
      }
      const seed = chain[0]!;
      nextSeeds = seedEdges.some((s) => sameEdge(s, seed)) ? seedEdges : [...seedEdges, seed];
      anchorEdge = chain[0] ?? next[next.length - 1] ?? null;
    }

    const keepPreview = next.length > 0 && parseDistanceMm(get().distance1) > 0;
    resetPreviewTracking(!keepPreview);
    set({
      edges: next,
      seedEdges: nextSeeds,
      swapped: nextSwapped,
      anchor: anchor ?? get().anchor,
      anchorEdge,
      error: null,
      settledKey: null,
    });

    useSelectionStore.getState().replaceEdges(next);
    if (next.length > 0) refreshChamferPreview('drag');
  },

  toggleEdge: (edge, anchor) => {
    get().toggleEdgeChain([edge], anchor);
  },

  setEdges: (edges) => {
    const keepPreview = edges.length > 0 && parseDistanceMm(get().distance1) > 0;
    resetPreviewTracking(!keepPreview);
    set({
      edges,
      swapped: edges.map(() => false),
      anchorEdge: edges[edges.length - 1] ?? null,
      error: null,
      settledKey: null,
    });
    useSelectionStore.getState().replaceEdges(edges);
    if (edges.length > 0) refreshChamferPreview('drag');
  },

  toggleVertex: (vertex) => {
    const { vertices } = get();
    const exists = vertices.some((v) => sameVertexTarget(v, vertex));
    const next = exists
      ? vertices.filter((v) => !sameVertexTarget(v, vertex))
      : [...vertices, vertex];
    const keepPreview = parseDistanceMm(get().distance1) > 0 && (next.length > 0 || get().edges.length > 0);
    resetPreviewTracking(!keepPreview);
    set({
      vertices: next,
      anchor: next.length > 0 ? next[next.length - 1].point : get().anchor,
      error: null,
      settledKey: null,
    });
    if (next.length > 0 || get().edges.length > 0) refreshChamferPreview('drag');
  },

  setVertexCutAxis: (index, cutAxis) => {
    const { vertices, distance1 } = get();
    if (index < 0 || index >= vertices.length) return;
    const d1Mm = parseDistanceMm(distance1);
    const next = vertices.map((v, i) => {
      if (i !== index) return v;
      const edgeDistances = cutAxis && d1Mm > 0 ? edgeDistancesFromAxis(v, d1Mm, cutAxis) : undefined;
      return { ...v, cutAxis, edgeDistances };
    });
    requestedChamferPreview = null;
    set({
      vertices: next,
      error: null,
      settledKey: null,
    });
    if (d1Mm > 0) {
      scheduleChamferPreview(0);
    }
  },

  setVertexEdgeDistances: (index, distances) => {
    const { vertices, distance1 } = get();
    if (index < 0 || index >= vertices.length) return;
    const next = vertices.map((v, i) => {
      if (i !== index) return v;
      if (!distances) return { ...v, cutAxis: undefined, edgeDistances: undefined };
      const cutAxis = cutAxisFromEdgeDistances(v, distances);
      return { ...v, cutAxis, edgeDistances: distances };
    });
    const curD = parseDistanceMm(distance1);
    const avg =
      distances && distances.length > 0 && distances.every((d) => d > 0)
        ? distances.reduce((a, b) => a + b, 0) / distances.length
        : curD;
    const nextD1 = curD <= 0 && avg > 0 ? formatSketchMm(avg) : distance1;
    requestedChamferPreview = null;
    set({
      vertices: next,
      distance1: nextD1,
      error: null,
      settledKey: null,
    });
    if (parseDistanceMm(nextD1) > 0) {
      scheduleChamferPreview(0);
    }
  },

  setHoveredVertex: (hoveredVertex) => {
    const cur = get().hoveredVertex;
    if (cur === hoveredVertex) return;
    if (cur && hoveredVertex && sameVertexTarget(cur, hoveredVertex)) return;
    set({ hoveredVertex });
  },

  toggleVertexSnap: () => set((s) => ({ vertexSnapEnabled: !s.vertexSnapEnabled, snappedVertexDot: null })),

  setSnappedVertexDot: (snappedVertexDot) => {
    const cur = get().snappedVertexDot;
    if (cur === snappedVertexDot) return;
    if (
      cur &&
      snappedVertexDot &&
      cur.kind === snappedVertexDot.kind &&
      Math.hypot(
        cur.point[0] - snappedVertexDot.point[0],
        cur.point[1] - snappedVertexDot.point[1],
        cur.point[2] - snappedVertexDot.point[2],
      ) < 1e-4
    ) {
      return;
    }
    set({ snappedVertexDot });
  },

  clearVertices: () => {
    resetPreviewTracking(true);
    set({ vertices: [], hoveredVertex: null, error: null, settledKey: null });
  },

  commit: () => {
    const state = get();
    if (state.edges.length === 0 && state.vertices.length === 0) {
      set({ error: 'Select at least one edge or corner to chamfer.' });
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
    const vertices = state.vertices;
    const swapped = state.swapped;
    const editingId = state.editingId;
    const nextParams: Record<string, unknown> = {
      mode,
      distance1: distance1Expr,
      cornerFlavor: state.cornerFlavor !== 'patch' ? state.cornerFlavor : undefined,
      concentricWall: state.concentricWall ? true : undefined,
      concentricWallRef: state.concentricWall && state.concentricWallRef === 'inner' ? 'inner' : undefined,
      // Clear fillet-only params if converting a fillet feature into a chamfer in-place
      radius: undefined,
      vertexStyle: undefined,
    };
    if (mode === 'twoDistance') {
      nextParams.distance2 = distance2Expr;
      nextParams.swapped = swapped.some(Boolean) ? edges.map((_, i) => Boolean(swapped[i])) : undefined;
    } else {
      nextParams.distance2 = undefined;
      nextParams.swapped = undefined;
    }
    nextParams.vertices = vertices.length > 0 ? vertices : undefined;
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: { id: editingId, type: 'solid.chamfer', params: nextParams, refs: { edges } },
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
            ...(vertices.length > 0 ? { vertices } : {}),
            ...(state.cornerFlavor !== 'patch' ? { cornerFlavor: state.cornerFlavor } : {}),
            ...(state.concentricWall
              ? { concentricWall: true, ...(state.concentricWallRef === 'inner' ? { concentricWallRef: 'inner' as const } : {}) }
              : {}),
          },
          meta: { source: 'ui' as const, label: vertices.length > 0 && edges.length === 0 ? 'Vertex Chamfer' : 'Chamfer' },
        };

    runAcceptedCommand(cmd, () => {
      resetPreviewTracking(false);
      useKernelStore.getState().holdPreview();
      deactivateTool('chamfer3d');
      set({ active: false, editingId: null, edges: [], vertices: [], hoveredVertex: null, swapped: [], anchor: null, anchorEdge: null, error: null, dragging: false, settledKey: null });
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
          vertices: state.vertices,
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
  if (!chamfer.active) return;

  // When an edited feature's rolled-back rebuild completes, client.ts clears previewSolids to null
  // inside set({ status: 'ready', solids, previewSolids: null }) without bumping generation.
  // Re-pin our already-rendered snapshot synchronously in the same tick (zero flash, zero recompute!).
  if (
    heldEditSolids &&
    state.previewSolids === null &&
    chamfer.vertices.length > 0 &&
    !chamfer.dragging &&
    chamfer.settledKey !== null
  ) {
    const snap = heldEditSolids;
    heldEditSolids = null;
    useKernelStore.setState({ previewSolids: snap, previewError: null, previewCommitHeld: false });
    return;
  }

  if (!requestedChamferPreview || requestedChamferPreview.ver !== selectionVersion) return;
  if (state.previewBusy) return;
  const changed =
    state.previewError !== prev.previewError ||
    state.previewSolids !== prev.previewSolids ||
    prev.previewBusy !== state.previewBusy;
  if (!changed) return;

  const req = requestedChamferPreview;
  const d1Mm = parseDistanceMm(chamfer.distance1);
  const d2Mm = chamfer.mode === 'twoDistance' ? parseDistanceMm(chamfer.distance2) : d1Mm;
  const curKey =
    d1Mm > 0 && d2Mm > 0
      ? chamferPreviewKey(
          chamfer.mode,
          d1Mm,
          d2Mm,
          chamfer.swapped,
          chamfer.vertices,
          chamfer.cornerFlavor,
          chamfer.concentricWall,
          chamfer.concentricWallRef,
        )
      : '';

  if (state.previewError) {
    const errText = state.previewError;
    requestedChamferPreview = null;
    const isDragOvershoot =
      chamfer.dragging ||
      (lastChamferSource === 'drag' && (lastChamferField === 'd1' ? !chamfer.d1Typed : !chamfer.d2Typed));
    if (isDragOvershoot && chamfer.edges.length > 0) {
      const setbackMatch = errText.match(/largest possible setback here:\s*([0-9.eE+-]+)/i);
      const setbackHint =
        setbackMatch && Number.isFinite(Number(setbackMatch[1])) && Number(setbackMatch[1]) > 0.02
          ? Number(setbackMatch[1])
          : null;
      const curFieldMm = lastChamferField === 'd2' && chamfer.mode === 'twoDistance' ? d2Mm : d1Mm;
      const lastGoodMm = lastChamferField === 'd2' && chamfer.mode === 'twoDistance' ? lastGoodD2Mm : lastGoodD1Mm;
      const hintTarget = setbackHint !== null ? Math.max(0.01, Math.floor((setbackHint - 0.01) * 100) / 100) : null;
      const snapTarget =
        hintTarget !== null && hintTarget < curFieldMm - 1e-4
          ? hintTarget
          : lastGoodMm !== null && lastGoodMm > 0 && lastGoodMm < curFieldMm - 1e-4
            ? lastGoodMm
            : null;
      if (snapTarget !== null) {
        useKernelStore.setState({ previewError: null });
        const formatted = formatSketchMm(snapTarget);
        if (lastChamferField === 'd2' && chamfer.mode === 'twoDistance') {
          useChamferStore.setState({ distance2: formatted, error: null, settledKey: null });
        } else {
          useChamferStore.setState({ distance1: formatted, error: null, settledKey: null });
        }
        scheduleChamferPreview(0);
        return;
      }
    }
    if (curKey === req.key) {
      useChamferStore.setState({ error: errText, settledKey: null });
    }
    return;
  }

  if (state.previewSolids && state.previewSolids.length > 0) {
    requestedChamferPreview = null;
    if (d1Mm > 0) lastGoodD1Mm = d1Mm;
    if (d2Mm > 0) lastGoodD2Mm = d2Mm;
    if (curKey === req.key) {
      useChamferStore.setState({ error: null, settledKey: req.key });
    } else if (d1Mm > 0 && d2Mm > 0 && (chamfer.edges.length > 0 || chamfer.vertices.length > 0)) {
      scheduleChamferPreview(0);
    } else if (!useKernelStore.getState().previewCommitHeld) {
      useKernelStore.getState().clearPreview();
    }
  }
});

registerToolSession({
  id: 'chamfer3d',
  section: 'Solid',
  isActive: () => useChamferStore.getState().active || !!useChamferStore.getState().editingId,
  close: () => useChamferStore.getState().close(),
});
