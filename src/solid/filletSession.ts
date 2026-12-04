import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { type ExpressionInput, asExprString, parameterContext, toLengthExpression, userLengthMm } from '../core/expressions/parameters';
import { curvesOf, edgePickOf, pickedFacesOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { findMaxFilletRadius, useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { DocumentModel, FeatureNode } from '../core/document/types';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { formatSketchMm } from '../sketch/snaps';
import { FilletEdgeRef } from './fillet';
import { edgeWireMidpoint, filletChainRefs, projectPointToEdgeWire } from './filletGizmo';
import { filletPreviewDocument } from './filletPreview';
import { filletMeshSafeRadius } from '../viewport/filletMesh';
import * as THREE from 'three';

const DRAG_PAUSE_SETTLE_MS = 160;
const TYPE_SETTLE_MS = 90;

export type MaxFilletFinder = (
  doc: DocumentModel,
  edges: FilletEdgeRef[],
) => Promise<{ maxRadiusMm: number; error?: string }>;

let maxFilletFinderOverride: MaxFilletFinder | null = null;
let selectionVersion = 0;
let settlePreviewTimer: ReturnType<typeof setTimeout> | null = null;
let maxSearchTimer: ReturnType<typeof setTimeout> | null = null;
let requestedPreview: { ver: number; radiusMm: number } | null = null;

/** Test hook to inject a deterministic max-radius solver for fillet detent tests. */
export function setMaxFilletFinder(finder: MaxFilletFinder | null): void {
  maxFilletFinderOverride = finder;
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
  requestedPreview = null;
  if (clearKernelPreview && !useKernelStore.getState().previewCommitHeld) {
    useKernelStore.getState().clearPreview();
  }
}

function activeMaxFinder(): MaxFilletFinder | null {
  if (maxFilletFinderOverride) return maxFilletFinderOverride;
  return typeof Worker !== 'undefined' ? findMaxFilletRadius : null;
}

function startMaxRadiusSearch(edges: FilletEdgeRef[]): void {
  clearMaxSearchTimer();
  if (edges.length === 0) return;
  const finder = activeMaxFinder();
  if (!finder) return;
  const ver = selectionVersion;

  const launch = () => {
    maxSearchTimer = null;
    if (ver !== selectionVersion) return;
    const current = useFilletStore.getState();
    if (!current.active || current.dragging) return;
    const baseDoc = baseDocumentForFillet(useDocumentStore.getState().document);
    void finder(baseDoc, edges)
      .then((res) => {
      if (ver !== selectionVersion) return;
      const state = useFilletStore.getState();
      if (!state.active) return;

      const maxR = Number.isFinite(res.maxRadiusMm) && res.maxRadiusMm > 0 ? res.maxRadiusMm : 0;
      if (maxR <= 0) {
        if (res.error) {
          useFilletStore.setState({
            maxRadiusMm: 0,
            atMaxLimit: false,
            previewSuppressed: true,
            limitWarning: res.error,
            settledRadiusMm: null,
          });
        }
        return;
      }

      const curR = parseRadiusMm(state.radius);
      if (curR > maxR + 1e-4) {
        if (!state.radiusTyped) {
          // User dragged past the true limit before the background max finished:
          // snap cleanly onto the exact max detent so the fillet never disappears.
          const clamped = formatSketchMm(maxR);
          useFilletStore.setState({
            maxRadiusMm: maxR,
            radius: clamped,
            atMaxLimit: true,
            previewSuppressed: false,
            limitWarning: null,
            settledRadiusMm: null,
          });
          if (!state.dragging) {
            scheduleSettlePreview(maxR, 0);
          }
        } else {
          useFilletStore.setState({
            maxRadiusMm: maxR,
            atMaxLimit: false,
            previewSuppressed: true,
            limitWarning: `Radius too large (max ${formatSketchMm(maxR)} mm).`,
            settledRadiusMm: null,
          });
        }
      } else {
        useFilletStore.setState({
          maxRadiusMm: maxR,
          atMaxLimit: curR > 0 && curR >= maxR - 1e-4,
          previewSuppressed: false,
          limitWarning: null,
        });
      }
    })
    .catch(() => {
      // Non-fatal: dragging and settle previews still function normally.
    });
  };

  if (maxFilletFinderOverride) {
    launch();
  } else {
    // Debounce so multi-edge clicking doesn't queue back-to-back max searches ahead of live previews.
    maxSearchTimer = setTimeout(launch, 250);
  }
}

function scheduleSettlePreview(radiusMm: number, delayMs: number): void {
  clearSettleTimer();
  if (!(radiusMm > 0)) return;
  const state = useFilletStore.getState();
  if (!state.active || state.edges.length === 0) return;
  if (state.maxRadiusMm !== null && radiusMm > state.maxRadiusMm + 1e-4) return;
  if (typeof Worker === 'undefined' && !maxFilletFinderOverride) return;

  const ver = selectionVersion;
  const fire = () => {
    settlePreviewTimer = null;
    if (ver !== selectionVersion) return;
    const latest = useFilletStore.getState();
    if (!latest.active || latest.edges.length === 0) return;
    const curR = parseRadiusMm(latest.radius);
    if (!(curR > 0)) return;
    if (latest.maxRadiusMm !== null && curR > latest.maxRadiusMm + 1e-4) return;
    if (latest.settledRadiusMm !== null && Math.abs(latest.settledRadiusMm - curR) < 1e-4) return;

    requestedPreview = { ver, radiusMm: curR };
    useKernelStore
      .getState()
      .regeneratePreview(filletPreviewDocument(useDocumentStore.getState().document, curR, latest.edges));
  };

  if (delayMs <= 0) {
    fire();
  } else {
    settlePreviewTimer = setTimeout(fire, delayMs);
  }
}

/** The selected edges, each widened to the tangent run the fillet will round. */
function refsFromSelection(): { edges: FilletEdgeRef[]; anchor: [number, number, number] | null; anchorEdge: FilletEdgeRef | null } {
  const solids = useKernelStore.getState().solids;
  const items = useSelectionStore.getState().items;
  const edges: FilletEdgeRef[] = [];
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
    anchorEdge = chain.find((ref) => ref.name === curve.edgeName) ?? chain[0] ?? anchorEdge;
  }
  return { edges, anchor, anchorEdge };
}

function showEdges(edges: FilletEdgeRef[]) {
  useSelectionStore.getState().replaceEdges(edges);
}

function edgesOf(feature: FeatureNode): FilletEdgeRef[] {
  const raw = feature.refs.edges;
  if (!Array.isArray(raw)) return [];
  return raw.filter((edge): edge is FilletEdgeRef => !!edge && edge.kind === 'topo' && typeof edge.name === 'string' && typeof edge.body === 'string');
}

/** Find the non-suppressed `solid.fillet` feature that owns `faceName`, if any. */
export function findOwningFilletFeature(faceName: string | undefined, doc: DocumentModel): FeatureNode | null {
  if (!faceName) return null;
  const slash = faceName.indexOf('/');
  if (slash <= 0) return null;
  const ownerId = faceName.slice(0, slash);
  return doc.features.find((f) => f.id === ownerId && f.type === 'solid.fillet' && !f.suppressed) ?? null;
}

interface FilletSession {
  active: boolean;
  /** Set while Edit Feature has rolled the playhead back to this fillet. */
  editingId: string | null;
  /** Millimetres, as typed. Starts at 0. A fillet is drawn only after a drag or a typed radius. */
  radius: string;
  radiusTyped: boolean;
  edges: FilletEdgeRef[];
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
  /** Roll back to this fillet and show its arrow again. */
  edit: (feature: FeatureNode) => void;
  close: () => void;
  beginDrag: () => void;
  endDrag: () => void;
  setRadius: (radius: string, source?: 'drag' | 'type' | 'snap') => void;
  armRadius: () => void;
  toggleEdge: (edge: FilletEdgeRef, anchor?: [number, number, number]) => void;
  toggleEdgeChain: (chain: FilletEdgeRef[], anchor?: [number, number, number]) => void;
  setEdges: (edges: FilletEdgeRef[]) => void;
  commit: () => void;
}

export const useFilletStore = create<FilletSession>((set, get) => ({
  active: false,
  editingId: null,
  radius: '0',
  radiusTyped: false,
  edges: [],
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

    const initial = refsFromSelection();
    if (initial.edges.length === 0) {
      const pickedFaces = pickedFacesOf(useSelectionStore.getState().items);
      if (pickedFaces.length > 0) {
        const doc = useDocumentStore.getState().document;
        const owning = findOwningFilletFeature(pickedFaces[0].faceName, doc);
        if (owning && pickedFaces.every((pf) => pf.faceName.startsWith(`${owning.id}/`))) {
          get().edit(owning);
          return;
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
      edges: initial.edges,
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
      showEdges(initial.edges);
      startMaxRadiusSearch(initial.edges);
    }
  },

  edit: (feature) => {
    const edges = edgesOf(feature);
    if (edges.length === 0) return;
    activateTool('fillet', 'Solid');
    resetPreviewTracking(true);
    const radius = asExprString((feature.params.radius as ExpressionInput | undefined) ?? '0');
    set({ active: false, editingId: feature.id });
    if (!rollBeforeFeature(feature.id)) {
      deactivateTool('fillet');
      set({
        active: false,
        editingId: null,
        edges: [],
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
    set({
      active: true,
      editingId: feature.id,
      radius,
      radiusTyped: false,
      edges,
      anchor: null,
      anchorEdge: edges[0] ?? null,
      error: null,
      dragging: false,
      maxRadiusMm: null,
      atMaxLimit: false,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    showEdges(edges);
    startMaxRadiusSearch(edges);
    const radiusMm = parseRadiusMm(radius);
    if (radiusMm > 0) scheduleSettlePreview(radiusMm, TYPE_SETTLE_MS);
  },

  close: () => {
    const editing = get().editingId;
    deactivateTool('fillet');
    resetPreviewTracking(true);
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      active: false,
      editingId: null,
      edges: [],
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
    if (editing) resumeFeatureTip();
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
    if (!state.active || state.edges.length === 0) return;
    const radiusMm = parseRadiusMm(state.radius);
    if (!(radiusMm > 0)) return;
    if (state.maxRadiusMm !== null && radiusMm > state.maxRadiusMm + 1e-4) return;
    if (state.settledRadiusMm !== null && Math.abs(state.settledRadiusMm - radiusMm) < 1e-4) return;
    scheduleSettlePreview(radiusMm, 0);
  },

  armRadius: () => set({ radiusTyped: false }),

  setRadius: (radius, source = 'drag') => {
    if (source === 'drag' && get().radiusTyped) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });

    const prev = get();
    let effectiveRadiusStr = radius;
    let radiusMm = parseRadiusMm(radius);
    const maxR = prev.maxRadiusMm;

    // Hard-stop detent while dragging: clamp at maxRadiusMm so the fillet stays visible at the farthest valid size.
    let atMaxLimit = false;
    if (source === 'drag' && maxR !== null && maxR > 0 && radiusMm >= maxR - 1e-4) {
      radiusMm = maxR;
      effectiveRadiusStr = formatSketchMm(maxR);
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

    const safeMeshR =
      radiusMm > 0 && prev.edges.length > 0
        ? filletMeshSafeRadius(prev.edges, useKernelStore.getState().solids)
        : Infinity;
    const needsBrepPreview = radiusMm > safeMeshR + 1e-4;

    // Entering a new radius invalidates any previously settled B-Rep preview when staying on
    // the 60fps mesh preview. When past safeMeshR, keep the last B-Rep preview steady on screen
    // while the next B-Rep frame streams in so there is zero tearing and zero flicker.
    requestedPreview = null;
    const kernel = useKernelStore.getState();
    if (!needsBrepPreview) {
      if (kernel.previewSolids !== null || kernel.previewError !== null) {
        kernel.clearPreview();
      }
    } else if (kernel.previewError !== null) {
      // Keep the last valid B-Rep preview solid on screen while clearing a stale error.
      useKernelStore.setState({ previewError: null });
    }

    if (!(radiusMm > 0) || prev.edges.length === 0) {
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

    // Explicit typed/snapped value past the known max: don't overwrite the user's text, just warn immediately.
    if (source !== 'drag' && maxR !== null && radiusMm > maxR + 1e-4) {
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

    set({
      radius: effectiveRadiusStr,
      error: null,
      radiusTyped: source === 'type',
      atMaxLimit,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });

    if (needsBrepPreview) {
      scheduleSettlePreview(radiusMm, 0);
    } else if (source === 'drag') {
      scheduleSettlePreview(radiusMm, DRAG_PAUSE_SETTLE_MS);
    } else if (source === 'snap') {
      scheduleSettlePreview(radiusMm, 0);
    } else {
      scheduleSettlePreview(radiusMm, TYPE_SETTLE_MS);
    }
  },

  toggleEdgeChain: (chain, anchor) => {
    if (chain.length === 0) return;
    const { edges, radius } = get();
    const allExist = chain.every((item) => edges.some((edge) => sameEdge(edge, item)));

    let next: FilletEdgeRef[];
    let anchorEdge: FilletEdgeRef | null;
    if (allExist) {
      next = edges.filter((edge) => !chain.some((item) => sameEdge(edge, item)));
      anchorEdge = next[next.length - 1] ?? null;
    } else {
      const toAdd = chain.filter((item) => !edges.some((edge) => sameEdge(edge, item)));
      next = [...edges, ...toAdd];
      anchorEdge = chain[0] ?? next[next.length - 1] ?? null;
    }

    resetPreviewTracking(true);
    set({
      edges: next,
      anchor: anchor ?? get().anchor,
      anchorEdge,
      error: null,
      maxRadiusMm: null,
      atMaxLimit: false,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });

    useSelectionStore.getState().replaceEdges(next);
    if (next.length > 0) {
      startMaxRadiusSearch(next);
      const radiusMm = parseRadiusMm(radius);
      if (radiusMm > 0) scheduleSettlePreview(radiusMm, TYPE_SETTLE_MS);
    }
  },

  toggleEdge: (edge, anchor) => {
    get().toggleEdgeChain([edge], anchor);
  },

  setEdges: (edges) => {
    resetPreviewTracking(true);
    set({
      edges,
      anchorEdge: edges[edges.length - 1] ?? null,
      error: null,
      maxRadiusMm: null,
      atMaxLimit: false,
      limitWarning: null,
      previewSuppressed: false,
      settledRadiusMm: null,
    });
    useSelectionStore.getState().replaceEdges(edges);
    if (edges.length > 0) {
      startMaxRadiusSearch(edges);
      const radiusMm = parseRadiusMm(get().radius);
      if (radiusMm > 0) scheduleSettlePreview(radiusMm, TYPE_SETTLE_MS);
    }
  },

  commit: () => {
    const state = get();
    if (state.edges.length === 0) {
      set({ error: 'Select at least one edge to fillet.' });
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
    const edges = state.edges;
    const editingId = state.editingId;
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: { id: editingId, params: { radius: radiusExpr }, refs: { edges } },
          meta: { source: 'ui' as const, label: 'Edit Fillet' },
        }
      : {
          type: 'solid.fillet' as const,
          version: 1,
          params: { radius, edges },
          meta: { source: 'ui' as const, label: 'Fillet' },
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
        edges: [],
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
  if (!fillet.active || !requestedPreview || requestedPreview.ver !== selectionVersion) return;
  if (state.previewBusy) return;
  const changed =
    state.previewError !== prev.previewError ||
    state.previewSolids !== prev.previewSolids ||
    prev.previewBusy !== state.previewBusy;
  if (!changed) return;

  const req = requestedPreview;
  const curR = parseRadiusMm(fillet.radius);
  const safeMeshR =
    curR > 0 && fillet.edges.length > 0
      ? filletMeshSafeRadius(fillet.edges, useKernelStore.getState().solids)
      : Infinity;
  const needsBrepPreview = curR > safeMeshR + 1e-4;

  if (state.previewError) {
    requestedPreview = null;
    if (fillet.dragging) {
      useKernelStore.setState({ previewError: null });
      return;
    }
    if (Math.abs(curR - req.radiusMm) < 1e-4) {
      useFilletStore.setState({
        previewSuppressed: true,
        limitWarning: state.previewError,
        settledRadiusMm: null,
      });
    }
    return;
  }

  if (state.previewSolids && state.previewSolids.length > 0) {
    requestedPreview = null;
    if (Math.abs(curR - req.radiusMm) < 1e-4) {
      useFilletStore.setState({
        previewSuppressed: false,
        limitWarning: null,
        settledRadiusMm: req.radiusMm,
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
