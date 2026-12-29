import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { type ExpressionInput, asExprString, parameterContext, toLengthExpression, userLengthMm } from '../core/expressions/parameters';
import { bodyIdsOf, curvesOf, edgePickOf, pickedFacesOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { findMaxFilletRadius, useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { DocumentModel, FeatureNode } from '../core/document/types';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { formatUserLength } from '../core/expressions/units';
import { formatSketchMm } from '../sketch/snaps';
import {
  ConcentricWallRef,
  FilletContinuity,
  FilletCornerFlavor,
  FilletEdgeRef,
  FilletType,
  VertexFilletStyle,
  VertexTargetRef,
} from './fillet';
import { cutAxisFromEdgeDistances, edgeDistancesFromAxis, sameVertexTarget } from './vertexPick';
import { bodyEdgeRefs, edgeWireMidpoint, faceBoundaryEdgeRefs, filletChainRefs, projectPointToEdgeWire } from './filletGizmo';
import { filletPreviewDocument } from './filletPreview';
import { resolveToolPrintContext } from '../print/printToolMath';
import * as THREE from 'three';

const TYPE_SETTLE_MS = 90;

export type MaxFilletFinderOptions = {
  filletType?: FilletType;
  distance2?: number;
  continuity?: FilletContinuity;
  printFlip?: boolean;
  printAngle?: number;
  printUpAxis?: readonly [number, number, number];
  fullness?: number;
  skew?: number;
  cornerFlavor?: FilletCornerFlavor;
  concentricWall?: boolean;
  concentricWallRef?: ConcentricWallRef;
  propagate?: boolean;
  loHintMm?: number;
  hiHintMm?: number;
};

export type MaxFilletFinder = (
  doc: DocumentModel,
  edges: FilletEdgeRef[],
  options?: MaxFilletFinderOptions,
) => Promise<{ maxRadiusMm: number; error?: string }>;

let maxFilletFinderOverride: MaxFilletFinder | null = null;
let selectionVersion = 0;
let settlePreviewTimer: ReturnType<typeof setTimeout> | null = null;
let maxSearchTimer: ReturnType<typeof setTimeout> | null = null;
let maxSearchLaunchedVer = -1;
let maxSearchInFlightVer = -1;
let lastGoodDragRadiusMm: number | null = null;
let highestGoodRadiusMm: number | null = null;
let overshotDragRadiusMm: number | null = null;
let lastRadiusSource: 'drag' | 'type' | 'snap' = 'drag';
let requestedPreview: { ver: number; radiusMm: number; dispatchedAt: number } | null = null;
/** Snapshot of the already-rendered solid held across rollback when entering Edit mode (zero flash, zero recompute). */
let heldEditSolids: ReturnType<typeof useKernelStore.getState>['solids'] | null = null;

/** Test hook to inject a deterministic max-radius solver for fillet detent tests. */
export function setMaxFilletFinder(finder: MaxFilletFinder | null): void {
  maxFilletFinderOverride = finder;
}

function syncEdgeSwapped(
  prevEdges: readonly FilletEdgeRef[],
  prevSwapped: readonly boolean[],
  nextEdges: readonly FilletEdgeRef[],
  defaultFlag: boolean,
): boolean[] {
  return nextEdges.map((edge) => {
    const idx = prevEdges.findIndex((p) => sameEdge(p, edge));
    return idx >= 0 ? Boolean(prevSwapped[idx]) : defaultFlag;
  });
}

function serializeFilletSwapped(edgeSwapped: readonly boolean[]): boolean | boolean[] | undefined {
  if (!edgeSwapped.some(Boolean)) return undefined;
  if (edgeSwapped.every(Boolean)) return true;
  return edgeSwapped.map(Boolean);
}

function sameEdge(a: FilletEdgeRef, b: FilletEdgeRef): boolean {
  return a.body === b.body && a.name === b.name;
}

function parseRadiusMm(radius: string): number {
  try {
    const val = userLengthMm(radius || '0', parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch {
    return 0;
  }
}

function baseDocumentForFillet(doc: DocumentModel): DocumentModel {
  const baseFeatures = doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  return {
    ...doc,
    rollbackIndex: null,
    features: baseFeatures.map((f) => {
      if (f.status === undefined && f.statusMessage === undefined) return f;
      const copy = { ...f };
      delete copy.status;
      delete copy.statusMessage;
      return copy;
    }),
  };
}

function clearSettleTimer(): void {
  if (settlePreviewTimer !== null) {
    clearTimeout(settlePreviewTimer);
    settlePreviewTimer = null;
  }
}

function clearMaxSearchTimer(): void {
  if (maxSearchTimer !== null) {
    clearTimeout(maxSearchTimer);
    maxSearchTimer = null;
  }
}

function resetPreviewTracking(clearKernelPreview = true): void {
  selectionVersion += 1;
  clearSettleTimer();
  clearMaxSearchTimer();
  maxSearchInFlightVer = -1;
  requestedPreview = null;
  lastGoodDragRadiusMm = null;
  highestGoodRadiusMm = null;
  overshotDragRadiusMm = null;
  if (clearKernelPreview && !useKernelStore.getState().previewCommitHeld) {
    useKernelStore.getState().clearPreview();
  }
}

function activeMaxFinder(): MaxFilletFinder | null {
  if (maxFilletFinderOverride) return maxFilletFinderOverride;
  return typeof Worker !== 'undefined' ? findMaxFilletRadius : null;
}

function startMaxRadiusSearch(
  edges: FilletEdgeRef[],
  force = false,
  bracket?: { loHintMm?: number; hiHintMm?: number },
): void {
  clearMaxSearchTimer();
  if (edges.length === 0) return;
  // Never fire an eager 8-probe binary search onto the single Web Worker on every edge click —
  // clicking 5-7 edges clogs the worker queue for seconds before the first live drag preview can run.
  // Instead, run lazily on-demand (`force = true`) only when the user actually pushes past a failing
  // radius (or when a unit test injects `maxFilletFinderOverride`).
  if (!force && !maxFilletFinderOverride) return;
  if (maxSearchInFlightVer === selectionVersion) return;
  if (force && maxSearchLaunchedVer === selectionVersion && useFilletStore.getState().maxRadiusMm !== null) return;
  const finder = activeMaxFinder();
  if (!finder) return;
  const ver = selectionVersion;
  maxSearchLaunchedVer = ver;
  maxSearchInFlightVer = ver;

  const launch = () => {
    maxSearchTimer = null;
    if (ver !== selectionVersion) return;
    const current = useFilletStore.getState();
    if (!current.active || (!force && current.dragging)) return;
    const baseDoc = baseDocumentForFillet(useDocumentStore.getState().document);
    const maxOpts: MaxFilletFinderOptions = {
      filletType: current.filletType,
      distance2:
        current.filletType === 'twoDistances' && parseRadiusMm(current.distance2) > 0
          ? parseRadiusMm(current.distance2)
          : undefined,
      continuity: current.continuity,
      printFlip: current.continuity === 'print' ? current.printFlip : undefined,
      printAngle: current.continuity === 'print' ? current.printAngle : undefined,
      fullness: current.continuity === 'custom' ? current.fullness : undefined,
      skew: current.continuity === 'custom' && Math.abs(current.skew) > 1e-3 ? current.skew : undefined,
      cornerFlavor: current.cornerFlavor,
      concentricWall: current.concentricWall,
      concentricWallRef: current.concentricWallRef,
      propagate: current.tangentChain,
      ...(bracket?.loHintMm && bracket.loHintMm > 0 ? { loHintMm: bracket.loHintMm } : {}),
      ...(bracket?.hiHintMm && bracket.hiHintMm > 0 ? { hiHintMm: bracket.hiHintMm } : {}),
    };
    void finder(baseDoc, edges, maxOpts)
      .then((res) => {
      if (maxSearchInFlightVer === ver) maxSearchInFlightVer = -1;
      if (ver !== selectionVersion) return;
      const state = useFilletStore.getState();
      if (!state.active) return;

      const maxR = Number.isFinite(res.maxRadiusMm) && res.maxRadiusMm > 0 ? res.maxRadiusMm : 0;
      if (maxR <= 0) {
        const hadOvershoot = overshotDragRadiusMm !== null;
        overshotDragRadiusMm = null;
        if (res.error) {
          useFilletStore.setState({
            maxRadiusMm: 0,
            atMaxLimit: false,
            previewSuppressed: true,
            limitWarning: res.error,
            settledRadiusMm: null,
          });
        } else if (hadOvershoot && !state.radiusTyped && lastGoodDragRadiusMm !== null && lastGoodDragRadiusMm > 0) {
          const fallbackR = lastGoodDragRadiusMm;
          useFilletStore.setState({
            radius: formatUserLength(fallbackR),
            atMaxLimit: false,
            previewSuppressed: false,
            limitWarning: null,
            settledRadiusMm: null,
          });
          scheduleSettlePreview(fallbackR, 0);
        } else if (hadOvershoot && !state.radiusTyped) {
          useFilletStore.setState({
            atMaxLimit: false,
            previewSuppressed: true,
            limitWarning: 'Fillet radius is too large for the selected edge(s).',
            settledRadiusMm: null,
          });
        } else if (state.atMaxLimit) {
          useFilletStore.setState({ atMaxLimit: false });
        }
        return;
      }

      const curR = parseRadiusMm(state.radius);
      const overshot = overshotDragRadiusMm;
      const shouldRefineOvershoot =
        !state.radiusTyped &&
        overshot !== null &&
        overshot >= maxR - 1e-4 &&
        Math.abs(curR - maxR) > 1e-3;
      const shouldClampToMax =
        curR > maxR + 1e-4 ||
        shouldRefineOvershoot ||
        (state.atMaxLimit &&
          state.dragging &&
          !state.radiusTyped &&
          Math.abs(curR - maxR) > 1e-3 &&
          maxR <= curR + 1.5);
      if (shouldClampToMax) {
        if (!state.radiusTyped) {
          // User dragged past the true limit before the background max finished:
          // snap cleanly onto the exact refined max detent so fast drags never stop early.
          const targetR = overshot !== null && curR <= maxR + 1e-4 ? Math.min(maxR, overshot) : maxR;
          overshotDragRadiusMm = null;
          const clamped = formatUserLength(targetR);
          useFilletStore.setState({
            maxRadiusMm: maxR,
            radius: clamped,
            atMaxLimit: targetR >= maxR - 1e-4,
            previewSuppressed: false,
            limitWarning: null,
            settledRadiusMm: null,
          });
          scheduleSettlePreview(targetR, 0);
        } else {
          overshotDragRadiusMm = null;
          useFilletStore.setState({
            maxRadiusMm: maxR,
            atMaxLimit: false,
            previewSuppressed: true,
            limitWarning: `Radius too large (max ${formatSketchMm(maxR)} mm).`,
            settledRadiusMm: null,
          });
        }
      } else {
        overshotDragRadiusMm = null;
        useFilletStore.setState({
          maxRadiusMm: maxR,
          atMaxLimit: curR > 0 && curR >= maxR - 1e-4,
          previewSuppressed: false,
          limitWarning: null,
        });
      }
    })
    .catch(() => {
      if (maxSearchInFlightVer === ver) maxSearchInFlightVer = -1;
      overshotDragRadiusMm = null;
      // Non-fatal: dragging and settle previews still function normally.
    });
  };

  launch();
}

function scheduleSettlePreview(radiusMm: number, delayMs: number): void {
  clearSettleTimer();
  if (!(radiusMm > 0)) return;
  const state = useFilletStore.getState();
  if (!state.active || (state.edges.length === 0 && state.vertices.length === 0)) return;
  if (state.edges.length > 0 && state.maxRadiusMm !== null && state.maxRadiusMm > 0) {
    const limit = state.radiusTyped ? state.maxRadiusMm * 1.05 + 0.25 : state.maxRadiusMm + 1e-4;
    if (radiusMm > limit) return;
  }
  if (typeof Worker === 'undefined' && !maxFilletFinderOverride) return;

  const ver = selectionVersion;
  const fire = () => {
    settlePreviewTimer = null;
    if (ver !== selectionVersion) return;
    const latest = useFilletStore.getState();
    if (!latest.active || (latest.edges.length === 0 && latest.vertices.length === 0)) return;
    const curR = parseRadiusMm(latest.radius);
    if (!(curR > 0)) return;
    if (latest.edges.length > 0 && latest.maxRadiusMm !== null && latest.maxRadiusMm > 0) {
      const limit = latest.radiusTyped ? latest.maxRadiusMm * 1.05 + 0.25 : latest.maxRadiusMm + 1e-4;
      if (curR > limit) return;
    }
    if (latest.settledRadiusMm !== null && Math.abs(latest.settledRadiusMm - curR) < 1e-4) return;

    const radiusEndMm = latest.filletType === 'variable' ? parseRadiusMm(latest.radiusEnd) : undefined;
    const distance2Mm = latest.filletType === 'twoDistances' ? parseRadiusMm(latest.distance2) : undefined;
    requestedPreview = { ver, radiusMm: curR, dispatchedAt: performance.now() };
    useKernelStore
      .getState()
      .regeneratePreview(
        filletPreviewDocument(
          useDocumentStore.getState().document,
          curR,
          latest.edges,
          latest.vertices.length > 0 ? latest.vertices : undefined,
          latest.vertexStyle,
          {
            filletType: latest.filletType,
            distance2Mm,
            swapped: latest.filletType === 'twoDistances' ? serializeFilletSwapped(latest.edgeSwapped) : undefined,
            radiusEndMm,
            continuity: latest.continuity,
            printFlip: latest.continuity === 'print' ? latest.printFlip : undefined,
            printAngle: latest.continuity === 'print' ? latest.printAngle : undefined,
            fullness: latest.continuity === 'custom' ? latest.fullness : undefined,
            skew: latest.continuity === 'custom' && Math.abs(latest.skew) > 1e-3 ? latest.skew : undefined,
            cornerFlavor: latest.cornerFlavor,
            concentricWall: latest.concentricWall,
            concentricWallRef: latest.concentricWallRef,
            tangentChain: latest.tangentChain,
            exactPreview: !latest.dragging && lastRadiusSource === 'snap',
          },
        ),
      );
  };

  if (delayMs <= 0) {
    fire();
  } else {
    settlePreviewTimer = setTimeout(fire, delayMs);
  }
}

/** The selected edges, each widened to the tangent run the fillet will round. */
function refsFromSelection(): {
  edges: FilletEdgeRef[];
  seedEdges: FilletEdgeRef[];
  anchor: [number, number, number] | null;
  anchorEdge: FilletEdgeRef | null;
} {
  const solids = useKernelStore.getState().solids;
  const items = useSelectionStore.getState().items;
  const edges: FilletEdgeRef[] = [];
  const seedEdges: FilletEdgeRef[] = [];
  let anchor: [number, number, number] | null = null;
  let anchorEdge: FilletEdgeRef | null = null;
  for (const curve of curvesOf(items)) {
    if (curve.kind !== 'edge') continue;
    const solid = solids.find((item) => item.bodyId === curve.bodyId);
    if (!solid) continue;
    const chain = filletChainRefs(curve.bodyId, curve.edgeName, solid);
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
    const seed = chain.find((ref) => ref.name === curve.edgeName) ?? chain[0]!;
    if (!seedEdges.some((edge) => sameEdge(edge, seed))) seedEdges.push(seed);
    anchorEdge = seed ?? anchorEdge;
  }
  return { edges, seedEdges, anchor, anchorEdge };
}

function showEdges(edges: FilletEdgeRef[]) {
  useSelectionStore.getState().replaceEdges(edges);
}

function edgesOf(feature: FeatureNode): FilletEdgeRef[] {
  const raw = feature.refs.edges;
  if (!Array.isArray(raw)) return [];
  return raw.filter((edge): edge is FilletEdgeRef => !!edge && edge.kind === 'topo' && typeof edge.name === 'string' && typeof edge.body === 'string');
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

function vertexStyleOf(feature: FeatureNode): VertexFilletStyle {
  return feature.params.vertexStyle === 'smooth' ? 'smooth' : 'dome';
}

/**
 * Find the non-suppressed `solid.fillet` feature that owns `faceName`, if any.
 * Planar faces are never fillet blends (a fillet can occasionally split or rebuild an
 * adjacent flat face under its feature id), so pressing Q on a flat face stays
 * Press/Pull rather than opening Edit Fillet.
 */
function filletTargetsBody(feat: FeatureNode, bodyId: string): boolean {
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
 * Find the non-suppressed `solid.fillet` feature that actually created this rounded fillet face.
 * Planar faces whose name merely inherits the fillet's feature prefix (e.g. side/cap faces split by
 * the fillet) are NOT fillet rounds — clicking them must not hijack `F`/`Q` into editing the fillet.
 * When `bodyId` is provided, faces imprinted onto a different body (e.g. via Combine cut) are ignored.
 */
export function findOwningFilletFeature(
  faceName: string | undefined,
  doc: DocumentModel,
  geomType?: string,
  bodyId?: string,
): FeatureNode | null {
  if (!faceName) return null;
  if (geomType === 'plane') return null;
  const slash = faceName.indexOf('/');
  if (slash <= 0) return null;
  const ownerId = faceName.slice(0, slash);
  const feat = doc.features.find((f) => f.id === ownerId && f.type === 'solid.fillet' && !f.suppressed) ?? null;
  if (!feat) return null;
  if (bodyId && !filletTargetsBody(feat, bodyId)) return null;
  if (!geomType) {
    const solids = useKernelStore.getState().solids;
    for (const solid of solids) {
      const match = solid.faces.find((f) => f.faceName === faceName);
      if (match) {
        if (match.geomType === 'plane') return null;
        break;
      }
    }
  }
  return feat;
}

/**
 * Find the non-suppressed `solid.fillet` feature that owns a smooth/tangent boundary edge
 * of an existing fillet. Sharp cross-section end edges (where a fillet meets a flat end wall)
 * are intentionally excluded so users can still fillet/chamfer those sharp corners.
 */
export function findOwningFilletForEdge(
  edgeName: string | undefined,
  doc: DocumentModel,
  solids?: readonly { bodyId?: string; edges: readonly { edgeName: string; isSmooth?: boolean; isFilletTangent?: boolean }[] }[],
  bodyId?: string,
): FeatureNode | null {
  if (!edgeName) return null;
  const list = solids ?? useKernelStore.getState().solids;
  let wire: { edgeName: string; isSmooth?: boolean; isFilletTangent?: boolean } | undefined;
  for (const solid of list) {
    if (bodyId && solid.bodyId && solid.bodyId !== bodyId) continue;
    const hit = solid.edges.find((e) => e.edgeName === edgeName);
    if (hit) {
      wire = hit;
      break;
    }
  }
  if (!wire || (!wire.isFilletTangent && !wire.isSmooth)) return null;
  for (let i = doc.features.length - 1; i >= 0; i -= 1) {
    const feat = doc.features[i];
    if (!feat || feat.type !== 'solid.fillet' || feat.suppressed) continue;
    if (!edgeName.includes(`${feat.id}/`)) continue;
    if (bodyId && !filletTargetsBody(feat, bodyId)) continue;
    return feat;
  }
  return null;
}

interface FilletSession {
  active: boolean;
  /** Set while Edit Feature has rolled the playhead back to this fillet. */
  editingId: string | null;
  /** Millimetres, as typed. Starts at 0. A fillet is drawn only after a drag or a typed radius. */
  radius: string;
  radiusTyped: boolean;
  distance2Typed: boolean;
  radiusEndTyped: boolean;
  filletType: FilletType;
  distance2: string;
  swapped: boolean;
  edgeSwapped: boolean[];
  radiusEnd: string;
  continuity: FilletContinuity;
  /** When `continuity === 'print'`, flips which adjacent face gets the 45° chamfer. */
  printFlip: boolean;
  /** When `continuity === 'print'`, chamfer angle from the bed face in degrees (15–75, default 45). */
  printAngle: number;
  /** Custom profile tangency weight / fullness (0.25 = flatter, 1.0 = standard, 2.0 = fuller). */
  fullness: number;
  /** Custom profile crown skew in [-0.85, 0.85] (0 = symmetric; shifts the arc peak left/right with fixed edge setbacks). */
  skew: number;
  cornerFlavor: FilletCornerFlavor;
  concentricWall: boolean;
  concentricWallRef: ConcentricWallRef;
  /** When true, clicking an edge selects its smooth tangent chain; when false, selects only that single edge. */
  tangentChain: boolean;
  /** The exact edges clicked/seeded by the user before tangent-chain expansion. */
  seedEdges: FilletEdgeRef[];
  edges: FilletEdgeRef[];
  vertices: VertexTargetRef[];
  vertexStyle: VertexFilletStyle;
  hoveredVertex: VertexTargetRef | null;
  vertexSnapEnabled: boolean;
  snappedVertexDot: { point: [number, number, number]; kind: 'endpoint' | 'midpoint' } | null;
  anchor: [number, number, number] | null;
  anchorEdge: FilletEdgeRef | null;
  error: string | null;
  /** True while the user is actively dragging the fillet gizmo arrow. */
  dragging: boolean;
  /** Exact largest solvable fillet radius for the current edge selection (null while still computing). */
  maxRadiusMm: number | null;
  /** True when the drag arrow is resting on the hard stop at `maxRadiusMm`. */
  atMaxLimit: boolean;
  /** Live warning when a typed radius exceeds `maxRadiusMm` or the selected edges cannot be filleted. */
  limitWarning: string | null;
  /** True when the 60fps fake mesh preview should be hidden (e.g. typed radius past limit or un-filletable edge). */
  previewSuppressed: boolean;
  /** Radius for which `useKernelStore.previewSolids` currently holds the exact settled B-Rep preview. */
  settledRadiusMm: number | null;

  open: () => void;
  openWithHandoff: (handoff: {
    edges: FilletEdgeRef[];
    vertices?: VertexTargetRef[];
    anchor: [number, number, number] | null;
    anchorEdge: FilletEdgeRef | null;
    radius: string;
    cornerFlavor?: FilletCornerFlavor;
    concentricWall?: boolean;
    concentricWallRef?: ConcentricWallRef;
    editingId?: string | null;
  }) => void;
  /** Roll back to this fillet and show its arrow again. */
  edit: (feature: FeatureNode) => void;
  close: (options?: { keepRollback?: boolean }) => void;
  beginDrag: () => void;
  endDrag: () => void;
  setRadius: (radius: string, source?: 'drag' | 'type' | 'snap') => void;
  setFilletType: (filletType: FilletType) => void;
  setDistance2: (distance2: string, source?: 'drag' | 'type') => void;
  swapDistances: () => void;
  toggleEdgeSwap: (index: number) => void;
  setRadiusEnd: (radiusEnd: string, source?: 'drag' | 'type') => void;
  setContinuity: (continuity: FilletContinuity) => void;
  togglePrintFlip: () => void;
  setPrintAngle: (angleDeg: number) => void;
  setFullness: (fullness: number) => void;
  setSkew: (skew: number) => void;
  setCornerFlavor: (cornerFlavor: FilletCornerFlavor) => void;
  setConcentricWall: (on: boolean) => void;
  swapConcentricWallRef: () => void;
  setTangentChain: (on: boolean) => void;
  clearEdges: () => void;
  armRadius: () => void;
  armDistance2: () => void;
  armRadiusEnd: () => void;
  toggleEdge: (edge: FilletEdgeRef, anchor?: [number, number, number]) => void;
  toggleEdgeChain: (chain: FilletEdgeRef[], anchor?: [number, number, number]) => void;
  setEdges: (edges: FilletEdgeRef[]) => void;
  toggleVertex: (vertex: VertexTargetRef) => void;
  setVertexCutAxis: (index: number, cutAxis: [number, number, number] | undefined) => void;
  setVertexEdgeDistances: (index: number, distances: number[] | undefined) => void;
  setVertexStyle: (style: VertexFilletStyle) => void;
  setHoveredVertex: (vertex: VertexTargetRef | null) => void;
  toggleVertexSnap: () => void;
  setSnappedVertexDot: (dot: { point: [number, number, number]; kind: 'endpoint' | 'midpoint' } | null) => void;
  clearVertices: () => void;
  commit: () => void;
}

export const useFilletStore = create<FilletSession>((set, get) => ({
  active: false,
  editingId: null,
  radius: '0',
  radiusTyped: false,
  distance2Typed: false,
  radiusEndTyped: false,
  filletType: 'constant',
  distance2: '2',
  swapped: false,
  edgeSwapped: [],
  radiusEnd: '2',
  continuity: 'circular',
  printFlip: false,
  printAngle: 45,
  fullness: 1.0,
  skew: 0,
  cornerFlavor: 'patch',
  concentricWall: false,
  concentricWallRef: 'outer',
  tangentChain: true,
  seedEdges: [],
  edges: [],
  vertices: [],
  vertexStyle: 'dome',
  hoveredVertex: null,
  vertexSnapEnabled: true,
  snappedVertexDot: null,
  anchor: null,
  anchorEdge: null,
  error: null,
  dragging: false,
  maxRadiusMm: null,
  atMaxLimit: false,
  limitWarning: null,
  previewSuppressed: false,
  settledRadiusMm: null,

  open: () => {
    if (get().editingId) {
      get().close();
    } else if (get().active) return;

    {
      const selItems = useSelectionStore.getState().items;
      const selEdges = curvesOf(selItems).filter((c) => c.kind === 'edge');
      if (selEdges.length > 0) {
        const doc = useDocumentStore.getState().document;
        const solids = useKernelStore.getState().solids;
        const firstOwner = findOwningFilletForEdge(selEdges[0].edgeName, doc, solids, selEdges[0].bodyId);
        if (
          firstOwner &&
          selEdges.every(
            (e) => findOwningFilletForEdge(e.edgeName, doc, solids, e.bodyId)?.id === firstOwner.id,
          )
        ) {
          get().edit(firstOwner);
          return;
        }
      }
    }

    let initial = refsFromSelection();
    let pickedFacesConverted = false;
    let pickedBodiesConverted = false;
    if (initial.edges.length === 0) {
      const selItems = useSelectionStore.getState().items;
      const pickedFaces = pickedFacesOf(selItems);
      if (pickedFaces.length > 0) {
        const doc = useDocumentStore.getState().document;
        const owningFillet = findOwningFilletFeature(pickedFaces[0].faceName, doc, undefined, pickedFaces[0].bodyId);
        if (
          owningFillet &&
          pickedFaces.every((pf) => findOwningFilletFeature(pf.faceName, doc, undefined, pf.bodyId)?.id === owningFillet.id)
        ) {
          get().edit(owningFillet);
          return;
        }
        // Selecting a regular face and hitting F grabs all sharp boundary edges of that face.
        const solids = useKernelStore.getState().solids;
        const collected: FilletEdgeRef[] = [];
        const seen = new Set<string>();
        let anchor: [number, number, number] | null = null;
        for (const pf of pickedFaces) {
          const solid = solids.find((s) => s.bodyId === pf.bodyId);
          if (!solid) continue;
          for (const ref of faceBoundaryEdgeRefs(pf.bodyId, pf.faceName, solid)) {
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
          initial = { edges: collected, seedEdges: collected, anchor, anchorEdge: collected[0] ?? null };
          pickedFacesConverted = true;
        }
      } else {
        // Double-clicking a body and hitting F grabs all sharp filletable edges of that body.
        const bodyIds = bodyIdsOf(selItems);
        if (bodyIds.length > 0) {
          const solids = useKernelStore.getState().solids;
          const collected: FilletEdgeRef[] = [];
          const seen = new Set<string>();
          let anchor: [number, number, number] | null = null;
          for (const bodyId of bodyIds) {
            const solid = solids.find((s) => s.bodyId === bodyId);
            if (!solid) continue;
            for (const ref of bodyEdgeRefs(bodyId, solid)) {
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
            initial = { edges: collected, seedEdges: collected, anchor, anchorEdge: collected[0] ?? null };
            pickedBodiesConverted = true;
          }
        }
      }
    }

    activateTool('fillet', 'Solid');
    resetPreviewTracking(true);
    set({
      active: true,
      editingId: null,
      radius: '0',
      radiusTyped: false,
      distance2Typed: false,
      radiusEndTyped: false,
      filletType: 'constant',
      distance2: '2',
      swapped: false,
      edgeSwapped: initial.edges.map(() => false),
      radiusEnd: '2',
      continuity: 'circular',
      printFlip: false,
      printAngle: 45,
      fullness: 1.0,
      skew: 0,
      cornerFlavor: 'patch',
      concentricWall: false,
      concentricWallRef: 'outer',
      tangentChain: true,
      seedEdges: initial.seedEdges,
      edges: initial.edges,
      vertices: [],
      vertexStyle: 'dome',
      hoveredVertex: null,
      anchor: initial.anchor,
      anchorEdge: initial.anchorEdge,
      error: null,
      dragging: false,
      maxRadiusMm: null,
      atMaxLimit: false,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    if (initial.edges.length > 0) {
      if (pickedFacesConverted) {
        useSelectionStore.getState().setFace(null);
      }
      if (pickedBodiesConverted) {
        useSelectionStore.getState().clearBodies();
      }
      showEdges(initial.edges);
      startMaxRadiusSearch(initial.edges);
    }
  },

  openWithHandoff: ({ edges, vertices = [], anchor, anchorEdge, radius, cornerFlavor = 'patch', concentricWall = false, concentricWallRef = 'outer', editingId = null }) => {
    if (get().editingId) {
      get().close();
    } else if (get().active) return;

    activateTool('fillet', 'Solid');
    resetPreviewTracking(true);
    const radiusStr = radius && radius.trim() ? radius : '0';
    set({
      active: true,
      editingId,
      radius: radiusStr,
      radiusTyped: false,
      distance2Typed: false,
      filletType: 'constant',
      distance2: radiusStr !== '0' ? radiusStr : '2',
      swapped: false,
      edgeSwapped: edges.map(() => false),
      radiusEnd: '2',
      continuity: 'circular',
      printFlip: false,
      printAngle: 45,
      fullness: 1.0,
      skew: 0,
      cornerFlavor,
      concentricWall,
      concentricWallRef,
      edges,
      vertices,
      vertexStyle: 'dome',
      hoveredVertex: null,
      anchor,
      anchorEdge,
      error: null,
      dragging: false,
      maxRadiusMm: null,
      atMaxLimit: false,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    if (edges.length > 0) {
      showEdges(edges);
      startMaxRadiusSearch(edges);
    }
    const radiusMm = parseRadiusMm(radiusStr);
    if (radiusMm > 0 && (edges.length > 0 || vertices.length > 0)) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  edit: (feature) => {
    const edges = edgesOf(feature);
    const vertices = verticesOf(feature);
    const vertexStyle = vertexStyleOf(feature);
    if (edges.length === 0 && vertices.length === 0) return;
    // Keep the currently rendered solid on screen while rolling back so editing never flashes
    // back to the un-filleted corner or wastes compute re-solving the unchanged vertex fillet.
    const existingSolids = useKernelStore.getState().solids;
    activateTool('fillet', 'Solid');
    resetPreviewTracking(false);
    const radius = asExprString((feature.params.radius as ExpressionInput | undefined) ?? '0');
    const filletType: FilletType =
      feature.params.filletType === 'twoDistances' ||
      feature.params.filletType === 'chordLength' ||
      feature.params.filletType === 'variable'
        ? feature.params.filletType
        : 'constant';
    const distance2 = asExprString((feature.params.distance2 as ExpressionInput | undefined) ?? radius);
    const rawSwappedParam = feature.params.swapped;
    const edgeSwapped = Array.isArray(rawSwappedParam)
      ? edges.map((_, i) => rawSwappedParam[i] === true)
      : rawSwappedParam === true
        ? edges.map(() => true)
        : edges.map(() => false);
    const swapped = edgeSwapped.length > 0 && edgeSwapped.every(Boolean);
    const radiusEnd = asExprString((feature.params.radiusEnd as ExpressionInput | undefined) ?? '2');
    const continuity: FilletContinuity =
      feature.params.continuity === 'G2' ||
      feature.params.continuity === 'G3' ||
      feature.params.continuity === 'custom' ||
      feature.params.continuity === 'print'
        ? feature.params.continuity
        : 'circular';
    const printFlip = feature.params.printFlip === true;
    const printAngle =
      typeof feature.params.printAngle === 'number' && Number.isFinite(feature.params.printAngle)
        ? Math.max(15, Math.min(75, feature.params.printAngle))
        : 45;
    const cornerFlavor: FilletCornerFlavor =
      feature.params.cornerFlavor === 'mitre' || feature.params.cornerFlavor === 'setback'
        ? feature.params.cornerFlavor
        : 'patch';
    const concentricWall = feature.params.concentricWall === true;
    const concentricWallRef: ConcentricWallRef =
      feature.params.concentricWallRef === 'inner' ? 'inner' : 'outer';
    const radiusMm = parseRadiusMm(radius);
    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    heldEditSolids = held && atTip ? existingSolids : null;
    if (!rollBeforeFeature(feature.id)) {
      heldEditSolids = null;
      useKernelStore.getState().clearPreview();
      deactivateTool('fillet');
      set({
        active: false,
        editingId: null,
        concentricWall: false,
        concentricWallRef: 'outer',
        edges: [],
        vertices: [],
        hoveredVertex: null,
        anchor: null,
        anchorEdge: null,
        error: null,
        dragging: false,
        maxRadiusMm: null,
        atMaxLimit: false,
        limitWarning: null,
        previewSuppressed: false,
        settledRadiusMm: null,
      });
      resumeFeatureTip();
      return;
    }
    const fullness =
      typeof feature.params.fullness === 'number' && Number.isFinite(feature.params.fullness)
        ? feature.params.fullness
        : 1.0;
    const skew =
      typeof feature.params.skew === 'number' && Number.isFinite(feature.params.skew)
        ? Math.max(-0.85, Math.min(0.85, feature.params.skew))
        : 0;
    set({
      active: true,
      editingId: feature.id,
      radius,
      radiusTyped: false,
      distance2Typed: false,
      filletType,
      distance2,
      swapped,
      edgeSwapped,
      radiusEnd,
      continuity,
      printFlip,
      printAngle,
      fullness,
      skew,
      cornerFlavor,
      concentricWall,
      concentricWallRef,
      edges,
      vertices,
      vertexStyle,
      hoveredVertex: null,
      anchor: vertices.length > 0 ? vertices[vertices.length - 1].point : null,
      anchorEdge: edges[0] ?? null,
      error: null,
      dragging: false,
      maxRadiusMm: null,
      atMaxLimit: false,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: heldEditSolids && radiusMm > 0 ? radiusMm : null,
    });
    if (edges.length > 0) {
      showEdges(edges);
      startMaxRadiusSearch(edges);
      if (!heldEditSolids && radiusMm > 0) scheduleSettlePreview(radiusMm, 0);
    } else if (!heldEditSolids && radiusMm > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  close: (options) => {
    const editing = get().editingId;
    const willResume = Boolean(editing && !options?.keepRollback);
    heldEditSolids = null;
    deactivateTool('fillet');
    if (willResume) {
      // Hold the current preview solid on screen while resumeFeatureTip() restores the tip,
      // preventing a flash back to the un-filleted rolled-back solid on Escape/Cancel.
      resetPreviewTracking(false);
      useKernelStore.getState().holdPreview();
    } else {
      resetPreviewTracking(true);
    }
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      active: false,
      editingId: null,
      concentricWall: false,
      concentricWallRef: 'outer',
      edges: [],
      vertices: [],
      hoveredVertex: null,
      snappedVertexDot: null,
      anchor: null,
      anchorEdge: null,
      error: null,
      dragging: false,
      maxRadiusMm: null,
      atMaxLimit: false,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    if (willResume) resumeFeatureTip();
  },

  beginDrag: () => {
    if (!get().active) return;
    clearSettleTimer();
    clearMaxSearchTimer();
    set({ dragging: true });
  },

  endDrag: () => {
    const state = get();
    if (!state.dragging) return;
    set({ dragging: false });
    if (!state.active || (state.edges.length === 0 && state.vertices.length === 0)) return;
    const radiusMm = parseRadiusMm(state.radius);
    if (!(radiusMm > 0)) return;
    if (maxSearchInFlightVer === selectionVersion && overshotDragRadiusMm !== null) return;
    if (state.edges.length > 0 && state.maxRadiusMm !== null && state.maxRadiusMm > 0) {
    const limit = state.radiusTyped ? state.maxRadiusMm * 1.05 + 0.25 : state.maxRadiusMm + 1e-4;
    if (radiusMm > limit) return;
  }
    if (state.settledRadiusMm !== null && Math.abs(state.settledRadiusMm - radiusMm) < 1e-4) return;
    scheduleSettlePreview(radiusMm, 0);
  },

  armRadius: () => set({ radiusTyped: false }),
  armDistance2: () => set({ distance2Typed: false }),
  armRadiusEnd: () => set({ radiusEndTyped: false }),

  setRadius: (radius, source = 'drag') => {
    if (source === 'drag' && get().radiusTyped) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });

    const prev = get();
    lastRadiusSource = source;
    let effectiveRadiusStr = radius;
    let radiusMm = parseRadiusMm(radius);
    const maxR = prev.maxRadiusMm;

    if (source !== 'drag') {
      overshotDragRadiusMm = null;
    } else if (maxR === null && maxSearchInFlightVer === selectionVersion && overshotDragRadiusMm !== null) {
      // While the worker is bisecting [lastGoodDragRadiusMm, failedRadius], don't flood the worker
      // queue with doomed previews at even larger radii; if the user drags back inward, cancel the
      // overshoot hold and resume live streaming immediately.
      if (lastGoodDragRadiusMm !== null && radiusMm >= lastGoodDragRadiusMm + 1e-4) {
        overshotDragRadiusMm = Math.max(overshotDragRadiusMm, radiusMm);
        return;
      }
      overshotDragRadiusMm = null;
    }

    // Hard-stop detent while dragging: clamp at maxRadiusMm so the fillet stays visible at the farthest valid size.
    let atMaxLimit = false;
    if (source === 'drag' && maxR !== null && maxR > 0 && radiusMm >= maxR - 1e-4) {
      radiusMm = maxR;
      effectiveRadiusStr = formatUserLength(maxR);
      atMaxLimit = true;
    }

    // If the drag is pinned at the exact same settled max radius, keep the real B-Rep preview steady!
    if (
      source === 'drag' &&
      atMaxLimit &&
      prev.settledRadiusMm !== null &&
      Math.abs(prev.settledRadiusMm - radiusMm) < 1e-4
    ) {
      if (!prev.atMaxLimit || prev.radius !== effectiveRadiusStr) {
        set({ radius: effectiveRadiusStr, atMaxLimit: true, error: null });
      }
      return;
    }

    const hasTargets = prev.edges.length > 0 || prev.vertices.length > 0;

    // Always stream real B-Rep kernel previews (never fall back to a fake procedural mesh).
    // Keep the last valid B-Rep preview solid steady on screen while the next frame streams in
    // so there is zero tearing and zero flicker.
    requestedPreview = null;
    const kernel = useKernelStore.getState();
    if (kernel.previewError !== null) {
      useKernelStore.setState({ previewError: null });
    }

    if (!(radiusMm > 0) || !hasTargets) {
      clearSettleTimer();
      set({
        radius: effectiveRadiusStr,
        error: null,
        radiusTyped: source === 'type',
        atMaxLimit: false,
        limitWarning: maxR === 0 ? prev.limitWarning : null,
        previewSuppressed: maxR === 0,
        settledRadiusMm: null,
      });
      return;
    }

    // Edge cannot be filleted at any radius.
    if (maxR === 0) {
      clearSettleTimer();
      set({
        radius: effectiveRadiusStr,
        error: null,
        radiusTyped: source === 'type',
        atMaxLimit: false,
        limitWarning: prev.limitWarning ?? 'Selected edge(s) cannot be filleted.',
        previewSuppressed: true,
        settledRadiusMm: null,
      });
      return;
    }

    // Explicit typed/snapped value far past the known max: warn immediately without wasting a kernel call.
    // Values within ~5% + 0.25mm of maxR still try the real kernel so rounding/bisection slack never blocks valid inputs.
    if (source !== 'drag' && maxR !== null && radiusMm > maxR * 1.05 + 0.25) {
      clearSettleTimer();
      set({
        radius: effectiveRadiusStr,
        error: null,
        radiusTyped: source === 'type',
        atMaxLimit: false,
        limitWarning: `Radius too large (max ${formatSketchMm(maxR)} mm).`,
        previewSuppressed: true,
        settledRadiusMm: null,
      });
      return;
    }

    // Scale any custom per-edge setbacks proportionally when the user drags the arrow or types a new radius.
    const prevR = parseRadiusMm(prev.radius);
    const scaledVertices =
      radiusMm > 0 && prev.vertices.some((v) => v.edgeDistances && v.edgeDistances.length > 0)
        ? prev.vertices.map((v) => {
            if (!v.edgeDistances || v.edgeDistances.length === 0) return v;
            const scale = prevR > 1e-4 ? radiusMm / prevR : 1;
            const avg = v.edgeDistances.reduce((a, b) => a + b, 0) / v.edgeDistances.length;
            const factor = prevR > 1e-4 ? scale : avg > 1e-4 ? radiusMm / avg : 1;
            return {
              ...v,
              edgeDistances: v.edgeDistances.map((d) => Math.max(0.1, Number((d * factor).toFixed(3)))),
            };
          })
        : prev.vertices;

    set({
      radius: effectiveRadiusStr,
      vertices: scaledVertices,
      error: null,
      radiusTyped: source === 'type',
      atMaxLimit,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });

    if (source === 'type') {
      scheduleSettlePreview(radiusMm, TYPE_SETTLE_MS);
    } else {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  toggleEdgeChain: (chain, anchor) => {
    if (chain.length === 0) return;
    const { edges, seedEdges, radius } = get();
    const allExist = chain.every((item) => edges.some((edge) => sameEdge(edge, item)));

    let next: FilletEdgeRef[];
    let nextSeeds: FilletEdgeRef[];
    let anchorEdge: FilletEdgeRef | null;
    if (allExist) {
      next = edges.filter((edge) => !chain.some((item) => sameEdge(edge, item)));
      nextSeeds = seedEdges.filter((seed) => !chain.some((item) => sameEdge(seed, item)));
      anchorEdge = next[next.length - 1] ?? null;
    } else {
      const toAdd = chain.filter((item) => !edges.some((edge) => sameEdge(edge, item)));
      next = [...edges, ...toAdd];
      const seed = chain[0]!;
      nextSeeds = seedEdges.some((s) => sameEdge(s, seed)) ? seedEdges : [...seedEdges, seed];
      anchorEdge = chain[0] ?? next[next.length - 1] ?? null;
    }

    const radiusMm = parseRadiusMm(radius);
    const keepPreview = next.length > 0 && radiusMm > 0;
    resetPreviewTracking(!keepPreview);
    set((prev) => ({
      edges: next,
      edgeSwapped: syncEdgeSwapped(prev.edges, prev.edgeSwapped, next, prev.swapped),
      seedEdges: nextSeeds,
      anchor: anchor ?? prev.anchor,
      anchorEdge,
      error: null,
      maxRadiusMm: null,
      atMaxLimit: false,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    }));

    useSelectionStore.getState().replaceEdges(next);
    if (next.length > 0) {
      startMaxRadiusSearch(next);
      if (radiusMm > 0) scheduleSettlePreview(radiusMm, 0);
    }
  },

  toggleEdge: (edge, anchor) => {
    get().toggleEdgeChain([edge], anchor);
  },

  setEdges: (edges) => {
    const radiusMm = parseRadiusMm(get().radius);
    const keepPreview = edges.length > 0 && radiusMm > 0;
    resetPreviewTracking(!keepPreview);
    set((prev) => ({
      edges,
      edgeSwapped: syncEdgeSwapped(prev.edges, prev.edgeSwapped, edges, prev.swapped),
      anchorEdge: edges[edges.length - 1] ?? null,
      error: null,
      maxRadiusMm: null,
      atMaxLimit: false,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    }));
    useSelectionStore.getState().replaceEdges(edges);
    if (edges.length > 0) {
      startMaxRadiusSearch(edges);
      if (radiusMm > 0) scheduleSettlePreview(radiusMm, 0);
    }
  },

  toggleVertex: (vertex) => {
    const { vertices, radius } = get();
    const exists = vertices.some((v) => sameVertexTarget(v, vertex));
    const next = exists
      ? vertices.filter((v) => !sameVertexTarget(v, vertex))
      : [...vertices, vertex];
    const radiusMm = parseRadiusMm(radius);
    const keepPreview = radiusMm > 0 && (next.length > 0 || get().edges.length > 0);
    resetPreviewTracking(!keepPreview);
    set({
      vertices: next,
      anchor: next.length > 0 ? next[next.length - 1].point : get().anchor,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    if (keepPreview) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  setVertexCutAxis: (index, cutAxis) => {
    const { vertices, radius } = get();
    if (index < 0 || index >= vertices.length) return;
    const radiusMm = parseRadiusMm(radius);
    const next = vertices.map((v, i) => {
      if (i !== index) return v;
      const edgeDistances = cutAxis && radiusMm > 0 ? edgeDistancesFromAxis(v, radiusMm, cutAxis) : undefined;
      return { ...v, cutAxis, edgeDistances };
    });
    requestedPreview = null;
    set({
      vertices: next,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    if (radiusMm > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  setVertexEdgeDistances: (index, distances) => {
    const { vertices, radius } = get();
    if (index < 0 || index >= vertices.length) return;
    const next = vertices.map((v, i) => {
      if (i !== index) return v;
      if (!distances) return { ...v, cutAxis: undefined, edgeDistances: undefined };
      const cutAxis = cutAxisFromEdgeDistances(v, distances);
      return { ...v, cutAxis, edgeDistances: distances };
    });
    const curR = parseRadiusMm(radius);
    const avg =
      distances && distances.length > 0 && distances.every((d) => d > 0)
        ? distances.reduce((a, b) => a + b, 0) / distances.length
        : curR;
    const nextRadiusStr = curR <= 0 && avg > 0 ? formatUserLength(avg) : radius;
    requestedPreview = null;
    set({
      vertices: next,
      radius: nextRadiusStr,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const effectiveR = parseRadiusMm(nextRadiusStr);
    if (effectiveR > 0) {
      scheduleSettlePreview(effectiveR, 0);
    }
  },

  setVertexStyle: (vertexStyle) => {
    if (get().vertexStyle === vertexStyle) return;
    resetPreviewTracking(false);
    set({ vertexStyle, error: null, limitWarning: null, settledRadiusMm: null });
    const radiusMm = parseRadiusMm(get().radius);
    if (radiusMm > 0 && get().vertices.length > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  setFilletType: (filletType) => {
    if (get().filletType === filletType) return;
    resetPreviewTracking(false);
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    const nextContinuity = filletType === 'variable' ? 'circular' : get().continuity;
    const nextCorner = filletType === 'variable' && get().cornerFlavor === 'setback' ? 'patch' : get().cornerFlavor;
    const nextConcentric = filletType === 'constant' ? get().concentricWall : false;
    const curRadiusMm = parseRadiusMm(get().radius);
    const nextDistance2 =
      filletType === 'twoDistances' && parseRadiusMm(get().distance2) <= 0
        ? curRadiusMm > 0
          ? get().radius
          : '2'
        : filletType === 'twoDistances' && curRadiusMm > 0 && !get().distance2Typed
          ? get().radius
          : get().distance2;
    set({
      filletType,
      distance2: nextDistance2,
      continuity: nextContinuity,
      cornerFlavor: nextCorner,
      concentricWall: nextConcentric,
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const radiusMm = parseRadiusMm(get().radius);
    if (radiusMm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  setDistance2: (distance2, source = 'type') => {
    if (source === 'drag' && get().distance2Typed) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    resetPreviewTracking(false);
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    set({
      distance2,
      distance2Typed: source === 'type',
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const radiusMm = parseRadiusMm(get().radius);
    const d2Mm = parseRadiusMm(distance2);
    if (radiusMm > 0 && d2Mm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, source === 'drag' ? 0 : TYPE_SETTLE_MS);
    }
  },

  swapDistances: () => {
    if (get().filletType !== 'twoDistances') return;
    resetPreviewTracking(false);
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    set((prev) => ({
      swapped: !prev.swapped,
      edgeSwapped: prev.edges.map((_, i) => !(prev.edgeSwapped[i] ?? prev.swapped)),
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    }));
    const radiusMm = parseRadiusMm(get().radius);
    if (radiusMm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  toggleEdgeSwap: (index) => {
    const s = get();
    if (s.filletType !== 'twoDistances' || index < 0 || index >= s.edges.length) return;
    resetPreviewTracking(false);
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    set((prev) => {
      const next = prev.edges.map((_, i) => Boolean(prev.edgeSwapped[i]));
      next[index] = !next[index];
      return {
        edgeSwapped: next,
        swapped: next.length > 0 && next.every(Boolean),
        maxRadiusMm: null,
        atMaxLimit: false,
        error: null,
        limitWarning: null,
        previewSuppressed: false,
        settledRadiusMm: null,
      };
    });
    const radiusMm = parseRadiusMm(get().radius);
    if (radiusMm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  setRadiusEnd: (radiusEnd, source = 'type') => {
    if (source === 'drag' && get().radiusEndTyped) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    resetPreviewTracking(false);
    set({
      radiusEnd,
      radiusEndTyped: source === 'type',
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const radiusMm = parseRadiusMm(get().radius);
    const endMm = parseRadiusMm(radiusEnd);
    if (radiusMm > 0 && endMm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, source === 'drag' ? 0 : TYPE_SETTLE_MS);
    }
  },

  setContinuity: (continuity) => {
    if (get().continuity === continuity) return;
    resetPreviewTracking(false);
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    let nextPrintAngle = get().printAngle;
    if (continuity === 'print' && nextPrintAngle === 45) {
      const doc = useDocumentStore.getState().document;
      const bodyId = get().edges[0]?.body ?? null;
      const ctx = resolveToolPrintContext(doc, bodyId);
      if (ctx && Number.isFinite(ctx.profile.printer.maxOverhangDeg)) {
        nextPrintAngle = Math.max(15, Math.min(75, Math.round(90 - ctx.profile.printer.maxOverhangDeg)));
      }
    }
    set({
      continuity,
      printAngle: nextPrintAngle,
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const radiusMm = parseRadiusMm(get().radius);
    if (radiusMm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  togglePrintFlip: () => {
    resetPreviewTracking(false);
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    set((prev) => ({
      printFlip: !prev.printFlip,
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    }));
    const radiusMm = parseRadiusMm(get().radius);
    if (radiusMm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  setPrintAngle: (angleDeg) => {
    const next = Math.max(15, Math.min(75, Math.round(angleDeg)));
    if (!Number.isFinite(next) || get().printAngle === next) return;
    resetPreviewTracking(false);
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    set({
      printAngle: next,
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const radiusMm = parseRadiusMm(get().radius);
    if (radiusMm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  setFullness: (rawFullness) => {
    const fullness = Math.round(Math.min(1.65, Math.max(0.25, rawFullness)) * 100) / 100;
    if (get().fullness === fullness) return;
    resetPreviewTracking(false);
    const ks = useKernelStore.getState();
    if (ks.previewError !== null || ks.commitError !== null) {
      useKernelStore.setState({ previewError: null, commitError: null });
    }
    set({
      fullness,
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const radiusMm = parseRadiusMm(get().radius);
    if (radiusMm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  setSkew: (rawSkew) => {
    const clamped = Math.round(Math.min(0.85, Math.max(-0.85, rawSkew)) * 100) / 100;
    const skew = Math.abs(clamped) < 0.015 ? 0 : clamped;
    if (get().skew === skew) return;
    resetPreviewTracking(false);
    const ks = useKernelStore.getState();
    if (ks.previewError !== null || ks.commitError !== null) {
      useKernelStore.setState({ previewError: null, commitError: null });
    }
    set({
      skew,
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const radiusMm = parseRadiusMm(get().radius);
    if (radiusMm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  setCornerFlavor: (cornerFlavor) => {
    if (get().cornerFlavor === cornerFlavor) return;
    resetPreviewTracking(false);
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    set({
      cornerFlavor,
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const radiusMm = parseRadiusMm(get().radius);
    if (radiusMm > 0 && get().edges.length > 0) {
      scheduleSettlePreview(radiusMm, 0);
    }
  },

  setConcentricWall: (concentricWall) => {
    if (get().concentricWall === concentricWall) return;
    resetPreviewTracking(false);
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    set({
      concentricWall,
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const edges = get().edges;
    const radiusMm = parseRadiusMm(get().radius);
    if (edges.length > 0) {
      startMaxRadiusSearch(edges, true);
      if (radiusMm > 0) {
        scheduleSettlePreview(radiusMm, 0);
      }
    }
  },

  swapConcentricWallRef: () => {
    const nextRef: ConcentricWallRef = get().concentricWallRef === 'outer' ? 'inner' : 'outer';
    resetPreviewTracking(false);
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    set({
      concentricWallRef: nextRef,
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    const edges = get().edges;
    const radiusMm = parseRadiusMm(get().radius);
    if (edges.length > 0) {
      startMaxRadiusSearch(edges, true);
      if (radiusMm > 0) {
        scheduleSettlePreview(radiusMm, 0);
      }
    }
  },

  clearEdges: () => {
    resetPreviewTracking(true);
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    set({
      edges: [],
      edgeSwapped: [],
      seedEdges: [],
      anchor: null,
      anchorEdge: null,
      error: null,
      maxRadiusMm: null,
      atMaxLimit: false,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    useSelectionStore.getState().replaceEdges([]);
  },

  setTangentChain: (tangentChain) => {
    if (get().tangentChain === tangentChain) return;
    const { edges, seedEdges, radius } = get();
    const baseSeeds = seedEdges.length > 0 ? seedEdges : edges.length > 0 ? [edges[0]!] : [];
    let nextEdges: FilletEdgeRef[] = edges;
    if (baseSeeds.length > 0) {
      if (!tangentChain) {
        // Immediately shrink back to only the seed edge(s) the user actually clicked.
        nextEdges = baseSeeds;
      } else {
        // Immediately expand each seed edge to its full smooth tangent chain.
        const solids = useKernelStore.getState().solids;
        const expanded: FilletEdgeRef[] = [];
        const seen = new Set<string>();
        for (const seed of baseSeeds) {
          const solid = solids.find((s) => s.bodyId === seed.body);
          const chain = solid ? filletChainRefs(seed.body, seed.name, solid, true) : [seed];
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
    if (useKernelStore.getState().previewError !== null) useKernelStore.setState({ previewError: null });
    set((prev) => ({
      tangentChain,
      edges: nextEdges,
      edgeSwapped: syncEdgeSwapped(prev.edges, prev.edgeSwapped, nextEdges, prev.swapped),
      seedEdges: baseSeeds,
      anchorEdge: nextEdges[0] ?? null,
      maxRadiusMm: null,
      atMaxLimit: false,
      error: null,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    }));
    useSelectionStore.getState().replaceEdges(nextEdges);
    const radiusMm = parseRadiusMm(radius);
    if (nextEdges.length > 0) {
      startMaxRadiusSearch(nextEdges, true);
      if (radiusMm > 0) {
        scheduleSettlePreview(radiusMm, 0);
      }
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
    set({ vertices: [], hoveredVertex: null, error: null, settledRadiusMm: null });
  },

  commit: () => {
    const state = get();
    if (state.edges.length === 0 && state.vertices.length === 0) {
      set({ error: 'Select at least one edge or corner to fillet.' });
      return;
    }
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    let radiusMm = 0;
    try {
      radiusMm = userLengthMm(state.radius || '0', ctx);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (radiusMm <= 0) {
      set({ error: 'Fillet radius must be greater than zero.' });
      return;
    }

    const radiusExpr = toLengthExpression(state.radius, ctx);
    const radius = radiusExpr.expr;
    const filletType = state.filletType;
    const continuity = state.continuity;
    const cornerFlavor = state.cornerFlavor;
    const concentricWall = filletType === 'constant' && state.concentricWall;
    const concentricWallRef = state.concentricWallRef;
    let distance2Expr: ReturnType<typeof toLengthExpression> | undefined;
    if (filletType === 'twoDistances') {
      let d2Mm = 0;
      try {
        d2Mm = userLengthMm(state.distance2 || '0', ctx);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      if (d2Mm <= 0) {
        set({ error: 'Second distance must be greater than zero.' });
        return;
      }
      distance2Expr = toLengthExpression(state.distance2, ctx);
    }
    let radiusEndExpr: ReturnType<typeof toLengthExpression> | undefined;
    if (filletType === 'variable') {
      let endMm = 0;
      try {
        endMm = userLengthMm(state.radiusEnd || '0', ctx);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      if (endMm <= 0) {
        set({ error: 'End radius must be greater than zero.' });
        return;
      }
      radiusEndExpr = toLengthExpression(state.radiusEnd, ctx);
    }
    const edges = state.edges;
    const vertices = state.vertices;
    const vertexStyle = state.vertexStyle;
    const editingId = state.editingId;
    const serializedSwapped =
      filletType === 'twoDistances' ? serializeFilletSwapped(state.edgeSwapped) : undefined;
    const editParams: Record<string, unknown> = {
      radius: radiusExpr,
      filletType: filletType !== 'constant' ? filletType : undefined,
      distance2: filletType === 'twoDistances' ? distance2Expr : undefined,
      swapped: serializedSwapped,
      radiusEnd: filletType === 'variable' ? radiusEndExpr : undefined,
      continuity: continuity !== 'circular' ? continuity : undefined,
      printFlip: continuity === 'print' && get().printFlip ? true : undefined,
      printAngle: continuity === 'print' && Math.abs(get().printAngle - 45) > 0.05 ? get().printAngle : undefined,
      fullness: continuity === 'custom' ? get().fullness : undefined,
      skew: continuity === 'custom' && Math.abs(get().skew) > 1e-3 ? get().skew : undefined,
      cornerFlavor: cornerFlavor !== 'patch' ? cornerFlavor : undefined,
      concentricWall: concentricWall ? true : undefined,
      concentricWallRef: concentricWall && concentricWallRef === 'inner' ? 'inner' : undefined,
      tangentChain: get().tangentChain ? undefined : false,
      // Clear chamfer-only params if converting a chamfer feature into a fillet in-place
      mode: undefined,
      distance1: undefined,
    };
    if (vertices.length > 0) {
      editParams.vertices = vertices;
      editParams.vertexStyle = vertexStyle;
    } else {
      editParams.vertices = undefined;
      editParams.vertexStyle = undefined;
    }
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: { id: editingId, type: 'solid.fillet', params: editParams, refs: { edges } },
          meta: { source: 'ui' as const, label: 'Edit Fillet' },
        }
      : {
          type: 'solid.fillet' as const,
          version: 1,
          params: {
            radius,
            ...(filletType !== 'constant' ? { filletType } : {}),
            ...(filletType === 'twoDistances' && distance2Expr ? { distance2: distance2Expr.expr } : {}),
            ...(serializedSwapped !== undefined ? { swapped: serializedSwapped } : {}),
            ...(filletType === 'variable' && radiusEndExpr ? { radiusEnd: radiusEndExpr.expr } : {}),
            ...(continuity !== 'circular' ? { continuity } : {}),
            ...(continuity === 'custom' ? { fullness: get().fullness } : {}),
            ...(continuity === 'custom' && Math.abs(get().skew) > 1e-3 ? { skew: get().skew } : {}),
            ...(cornerFlavor !== 'patch' ? { cornerFlavor } : {}),
            ...(concentricWall ? { concentricWall: true } : {}),
            ...(concentricWall && concentricWallRef === 'inner' ? { concentricWallRef: 'inner' } : {}),
            ...(!get().tangentChain ? { tangentChain: false } : {}),
            edges,
            ...(vertices.length > 0 ? { vertices, vertexStyle } : {}),
          },
          meta: { source: 'ui' as const, label: vertices.length > 0 && edges.length === 0 ? 'Vertex Fillet' : 'Fillet' },
        };

    clearSettleTimer();
    requestedPreview = null;

    runAcceptedCommand(cmd, () => {
      // Leave the preview mesh up. The committed rebuild retires it when the new solid arrives.
      useKernelStore.getState().holdPreview();
      selectionVersion += 1;
      deactivateTool('fillet');
      set({
        active: false,
        editingId: null,
        concentricWall: false,
        concentricWallRef: 'outer',
        edges: [],
        vertices: [],
        hoveredVertex: null,
        anchor: null,
        anchorEdge: null,
        error: null,
        dragging: false,
        maxRadiusMm: null,
        atMaxLimit: false,
        limitWarning: null,
        previewSuppressed: false,
        settledRadiusMm: null,
      });
      useSelectionStore.getState().clearCurves();

      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        showEdges(state.edges);
        useSelectionStore.getState().replaceEdges(state.edges);
        activateTool('fillet', 'Solid');
        set({
          active: true,
          editingId,
          edges: state.edges,
          vertices: state.vertices,
          vertexStyle: state.vertexStyle,
          anchor: state.anchor,
          anchorEdge: state.anchorEdge,
          error: err instanceof Error ? err.message : String(err),
          dragging: false,
        });
      }
    }, (message) => {
      set({ error: message, limitWarning: message, previewSuppressed: true, settledRadiusMm: null });
    });
  },
}));

useKernelStore.subscribe((state, prev) => {
  const fillet = useFilletStore.getState();
  if (!fillet.active) return;

  // When an edited feature's rolled-back rebuild completes, client.ts clears previewSolids to null
  // inside set({ status: 'ready', solids, previewSolids: null }) without bumping generation.
  // Re-pin our already-rendered snapshot synchronously in the same tick (zero flash, zero recompute!).
  if (
    heldEditSolids &&
    state.previewSolids === null &&
    fillet.vertices.length > 0 &&
    !fillet.dragging &&
    fillet.settledRadiusMm !== null
  ) {
    const snap = heldEditSolids;
    heldEditSolids = null;
    useKernelStore.setState({ previewSolids: snap, previewError: null, previewCommitHeld: false });
    return;
  }

  if (!requestedPreview || requestedPreview.ver !== selectionVersion) return;
  if (state.previewBusy) return;
  const changed =
    state.previewError !== prev.previewError ||
    state.previewSolids !== prev.previewSolids ||
    prev.previewBusy !== state.previewBusy;
  if (!changed) return;

  const req = requestedPreview;
  const curR = parseRadiusMm(fillet.radius);
  const needsBrepPreview = curR > 0 && (fillet.edges.length > 0 || fillet.vertices.length > 0);

  if (state.previewError) {
    const errText = state.previewError;
    requestedPreview = null;
    const setbackMatch = errText.match(/largest possible setback here:\s*([0-9.eE+-]+)/i);
    const setbackHint =
      setbackMatch && Number.isFinite(Number(setbackMatch[1])) && Number(setbackMatch[1]) > 0.02
        ? Number(setbackMatch[1])
        : undefined;
    const loHint =
      highestGoodRadiusMm !== null && highestGoodRadiusMm > 0 && highestGoodRadiusMm < req.radiusMm - 1e-4
        ? highestGoodRadiusMm
        : setbackHint !== undefined && setbackHint < req.radiusMm
          ? Math.max(0.05, setbackHint * 0.85)
          : undefined;
    const hiHint =
      req.radiusMm > 0
        ? setbackHint !== undefined && setbackHint < req.radiusMm && (loHint === undefined || setbackHint > loHint + 0.01)
          ? setbackHint + 0.02
          : req.radiusMm
        : undefined;
    const isDragOvershoot = fillet.dragging || (!fillet.radiusTyped && lastRadiusSource === 'drag');
    if (isDragOvershoot) {
      useKernelStore.setState({ previewError: null });
      overshotDragRadiusMm = Math.max(overshotDragRadiusMm ?? 0, curR, req.radiusMm);
      // If the true max is already known and the drag overshot it, snap straight onto max cleanly.
      if (fillet.maxRadiusMm !== null && fillet.maxRadiusMm > 0 && curR > fillet.maxRadiusMm + 1e-4) {
        const targetR = fillet.maxRadiusMm;
        overshotDragRadiusMm = null;
        useFilletStore.setState({
          radius: formatUserLength(targetR),
          atMaxLimit: true,
          previewSuppressed: false,
          limitWarning: null,
          settledRadiusMm: null,
        });
        scheduleSettlePreview(targetR, 0);
        return;
      }
      // Immediately bump the radius input back to the last valid preview so pressing Enter
      // commits cleanly instead of failing, and refine [loHint, hiHint] in the worker to land
      // on the exact true max radius instead of stopping early at lastGoodDragRadiusMm.
      if (!fillet.radiusTyped && lastGoodDragRadiusMm !== null && lastGoodDragRadiusMm > 0 && curR > lastGoodDragRadiusMm + 1e-4) {
        useFilletStore.setState({
          radius: formatUserLength(lastGoodDragRadiusMm),
          atMaxLimit: true,
          previewSuppressed: false,
          limitWarning: null,
        });
      }
      if (fillet.maxRadiusMm === null && fillet.edges.length > 0 && maxSearchTimer === null) {
        startMaxRadiusSearch(fillet.edges, true, { loHintMm: loHint, hiHintMm: hiHint });
      }
      return;
    }
    if (Math.abs(curR - req.radiusMm) < 1e-4) {
      const previewElapsedMs = performance.now() - req.dispatchedAt;
      useFilletStore.setState({
        previewSuppressed: true,
        limitWarning: state.previewError,
        settledRadiusMm: null,
      });
      if (
        fillet.maxRadiusMm === null &&
        fillet.edges.length > 0 &&
        maxSearchTimer === null &&
        (Boolean(maxFilletFinderOverride) || previewElapsedMs <= 350)
      ) {
        startMaxRadiusSearch(fillet.edges, true, { loHintMm: loHint, hiHintMm: hiHint });
      }
    }
    return;
  }

  if (state.previewSolids && state.previewSolids.length > 0) {
    requestedPreview = null;
    if (req.radiusMm > 0) {
      lastGoodDragRadiusMm = req.radiusMm;
      highestGoodRadiusMm = highestGoodRadiusMm === null ? req.radiusMm : Math.max(highestGoodRadiusMm, req.radiusMm);
    }
    if (Math.abs(curR - req.radiusMm) < 1e-4) {
      const raisedMax =
        fillet.maxRadiusMm !== null && fillet.maxRadiusMm > 0 && req.radiusMm > fillet.maxRadiusMm + 1e-4
          ? req.radiusMm
          : undefined;
      useFilletStore.setState({
        previewSuppressed: false,
        limitWarning: null,
        settledRadiusMm: req.radiusMm,
        ...(raisedMax !== undefined ? { maxRadiusMm: raisedMax } : {}),
      });
    } else if (needsBrepPreview) {
      // Keep the latest B-Rep preview steady while catching up to the current drag radius.
      scheduleSettlePreview(curR, 0);
    } else if (!useKernelStore.getState().previewCommitHeld) {
      useKernelStore.getState().clearPreview();
    }
  }
});

registerToolSession({
  id: 'fillet',
  section: 'Solid',
  isActive: () => useFilletStore.getState().active || !!useFilletStore.getState().editingId,
  close: () => useFilletStore.getState().close(),
});
