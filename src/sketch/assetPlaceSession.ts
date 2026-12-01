/**
 * Interactive workspace placement session for SVG and Raster Image assets.
 * Step 1 ('pick-plane'): click a planar face, origin plane, or construction plane (skipped if already inside a sketch).
 * Step 2 ('adjust'): move, rotate, corner uniform scale, edge non-uniform stretch, or Reset Aspect Ratio.
 * Commit ('Apply'):
 * - SVG -> creates/updates sketch with real editable SketchLine entities (deletable, trimmable, extrudable).
 * - Image -> places a persistent SketchImageCanvas underlay onto the sketch plane for tracing.
 */
import { create } from 'zustand';
import { mintId, nextDisplayName } from '../core/document/edit';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, angleDeg, parameterContext } from '../core/expressions/parameters';
import { simplifySvgDocument, type SvgPolyline } from '../core/io/svgImport';
import { useKernelStore } from '../kernel/client';
import { useAssetStore, type PendingAssetPlacement } from '../session/assetStore';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import {
  lineUv,
  readSketch,
  type SketchHost,
  type SketchImageCanvas,
  type SketchSvgGroup,
} from './model';
import { placementOnFace, type SketchPlacement } from './placement';
import { useSketchStore, type PlaneId } from './store';

export type AssetPlaceStep = 'pick-plane' | 'adjust';

export interface AssetTransformSnapshot {
  center: [number, number];
  widthMm: number;
  heightMm: number;
  angleDeg: number;
  opacity: number;
  flipX: boolean;
  flipY: boolean;
}

export interface AssetPlaceState {
  active: boolean;
  step: AssetPlaceStep;
  showOrigin: boolean;
  kind: 'svg' | 'image';
  assetId: string | null;
  name: string;
  editingGroupId: string | null;
  editingCanvasId: string | null;
  svgPaths: SvgPolyline[];
  imageDataUrl: string | null;
  pixelWidth: number;
  pixelHeight: number;
  naturalWidthMm: number;
  naturalHeightMm: number;
  naturalAspect: number;

  sketchId: string | null;
  plane: PlaneId;
  placement: SketchPlacement | null;
  host: SketchHost | null;
  planeDatumId: string | null;

  center: [number, number];
  widthMm: number;
  heightMm: number;
  angleDeg: number;
  opacity: number;
  flipX: boolean;
  flipY: boolean;

  widthText: string;
  heightText: string;
  scaleText: string;
  xText: string;
  yText: string;
  angleText: string;
  error: string | null;

  undoStack: AssetTransformSnapshot[];
  redoStack: AssetTransformSnapshot[];
  canUndo: boolean;
  canRedo: boolean;
  undoSeq: number;

  captureSnapshot: () => AssetTransformSnapshot;
  pushUndoSnapshot: (before: AssetTransformSnapshot) => void;
  undo: () => void;
  redo: () => void;

  startFromPending: (pending: PendingAssetPlacement) => void;
  editExistingSvgGroup: (sketchId: string, group: SketchSvgGroup) => void;
  editExistingCanvas: (sketchId: string, canvas: SketchImageCanvas) => void;
  unlinkGroup: () => void;
  toggleShowOrigin: () => void;
  lockTargetPlane: (opts: {
    plane: PlaneId;
    placement?: SketchPlacement | null;
    host?: SketchHost | null;
    planeDatumId?: string | null;
    center?: [number, number];
  }) => void;
  setBoxLive: (next: { center?: [number, number]; widthMm?: number; heightMm?: number; angleDeg?: number }) => void;
  setWidthText: (text: string) => void;
  setHeightText: (text: string) => void;
  setScaleText: (text: string) => void;
  setXText: (text: string) => void;
  setYText: (text: string) => void;
  setAngleText: (text: string) => void;
  setOpacity: (opacity: number) => void;
  toggleFlipX: () => void;
  toggleFlipY: () => void;
  resetAspectRatio: () => void;
  transformedPolylines: () => SvgPolyline[];
  commit: () => void;
  close: () => void;
}

const MAX_PLACE_UNDO = 100;

function takeSnapshot(s: Pick<AssetPlaceState, 'center' | 'widthMm' | 'heightMm' | 'angleDeg' | 'opacity' | 'flipX' | 'flipY'>): AssetTransformSnapshot {
  return {
    center: [s.center[0], s.center[1]],
    widthMm: s.widthMm,
    heightMm: s.heightMm,
    angleDeg: s.angleDeg,
    opacity: s.opacity,
    flipX: s.flipX,
    flipY: s.flipY,
  };
}

function sameSnapshot(a: AssetTransformSnapshot, b: AssetTransformSnapshot): boolean {
  return (
    Math.abs(a.center[0] - b.center[0]) <= 1e-6 &&
    Math.abs(a.center[1] - b.center[1]) <= 1e-6 &&
    Math.abs(a.widthMm - b.widthMm) <= 1e-6 &&
    Math.abs(a.heightMm - b.heightMm) <= 1e-6 &&
    Math.abs(a.angleDeg - b.angleDeg) <= 1e-6 &&
    Math.abs(a.opacity - b.opacity) <= 1e-6 &&
    a.flipX === b.flipX &&
    a.flipY === b.flipY
  );
}

function snapshotPatch(s: Pick<AssetPlaceState, 'naturalWidthMm'>, snap: AssetTransformSnapshot) {
  const scalePct = (snap.widthMm / Math.max(s.naturalWidthMm, 1e-4)) * 100;
  return {
    center: [snap.center[0], snap.center[1]] as [number, number],
    widthMm: snap.widthMm,
    heightMm: snap.heightMm,
    angleDeg: snap.angleDeg,
    opacity: snap.opacity,
    flipX: snap.flipX,
    flipY: snap.flipY,
    widthText: fmt(snap.widthMm),
    heightText: fmt(snap.heightMm),
    scaleText: fmt(scalePct, 1),
    xText: fmt(snap.center[0]),
    yText: fmt(snap.center[1]),
    angleText: fmt(snap.angleDeg, 1),
    error: null,
  };
}

function fmt(n: number, decimals = 2): string {
  const f = 10 ** decimals;
  const r = Math.round(n * f) / f;
  return String(Object.is(r, -0) ? 0 : r);
}

function evalLen(raw: string, fallback: number): number {
  try {
    const v = lengthMm(raw, parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function evalAng(raw: string, fallback: number): number {
  try {
    const v = angleDeg(raw, parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function initialBoxSize(w: number, h: number): { widthMm: number; heightMm: number } {
  const safeW = Math.max(w, 1e-3);
  const safeH = Math.max(h, 1e-3);
  const maxDim = Math.max(safeW, safeH);
  // Keep initial workspace placement comfortable (between 20 mm and 120 mm)
  let scale = 1;
  if (maxDim > 120) scale = 80 / maxDim;
  else if (maxDim < 15) scale = 40 / maxDim;
  return {
    widthMm: Math.max(1, safeW * scale),
    heightMm: Math.max(1, safeH * scale),
  };
}

export const useAssetPlaceStore = create<AssetPlaceState>((set, get) => ({
  active: false,
  step: 'pick-plane',
  showOrigin: true,
  kind: 'svg',
  assetId: null,
  name: '',
  editingGroupId: null,
  editingCanvasId: null,
  svgPaths: [],
  imageDataUrl: null,
  pixelWidth: 0,
  pixelHeight: 0,
  naturalWidthMm: 40,
  naturalHeightMm: 40,
  naturalAspect: 1,

  sketchId: null,
  plane: 'xy',
  placement: null,
  host: null,
  planeDatumId: null,

  center: [0, 0],
  widthMm: 40,
  heightMm: 40,
  angleDeg: 0,
  opacity: 0.65,
  flipX: false,
  flipY: false,

  widthText: '40',
  heightText: '40',
  scaleText: '100',
  xText: '0',
  yText: '0',
  angleText: '0',
  error: null,

  undoStack: [],
  redoStack: [],
  canUndo: false,
  canRedo: false,
  undoSeq: 0,

  captureSnapshot: () => takeSnapshot(get()),

  pushUndoSnapshot: (before) => {
    const s = get();
    const current = takeSnapshot(s);
    if (sameSnapshot(before, current)) return;
    const prevTop = s.undoStack[s.undoStack.length - 1];
    if (prevTop && sameSnapshot(prevTop, before)) return;
    const nextStack =
      s.undoStack.length >= MAX_PLACE_UNDO
        ? [...s.undoStack.slice(s.undoStack.length - MAX_PLACE_UNDO + 1), before]
        : [...s.undoStack, before];
    set({
      undoStack: nextStack,
      redoStack: [],
      canUndo: true,
      canRedo: false,
    });
  },

  undo: () => {
    const s = get();
    if (!s.active || s.step !== 'adjust' || s.undoStack.length === 0) return;
    const prev = s.undoStack[s.undoStack.length - 1]!;
    const nextUndo = s.undoStack.slice(0, -1);
    const nextRedo = [...s.redoStack, takeSnapshot(s)];
    set({
      ...snapshotPatch(s, prev),
      undoStack: nextUndo,
      redoStack: nextRedo,
      canUndo: nextUndo.length > 0,
      canRedo: true,
      undoSeq: s.undoSeq + 1,
    });
  },

  redo: () => {
    const s = get();
    if (!s.active || s.step !== 'adjust' || s.redoStack.length === 0) return;
    const next = s.redoStack[s.redoStack.length - 1]!;
    const nextRedo = s.redoStack.slice(0, -1);
    const nextUndo = [...s.undoStack, takeSnapshot(s)];
    set({
      ...snapshotPatch(s, next),
      undoStack: nextUndo,
      redoStack: nextRedo,
      canUndo: true,
      canRedo: nextRedo.length > 0,
      undoSeq: s.undoSeq + 1,
    });
  },

  startFromPending: (pending) => {
    if (pending.kind !== 'svg' && pending.kind !== 'image') return;
    const kind = pending.kind;
    activateTool('assetPlace', 'Sketch');

    let naturalW = 60;
    let naturalH = 60;
    let svgPaths: SvgPolyline[] = [];
    if (kind === 'svg' && pending.svgResult) {
      svgPaths = pending.svgResult.paths;
      naturalW = Math.max(pending.svgResult.widthMm, 1);
      naturalH = Math.max(pending.svgResult.heightMm, 1);
    } else if (kind === 'image') {
      const pw = pending.pixelWidth && pending.pixelWidth > 0 ? pending.pixelWidth : 100;
      const ph = pending.pixelHeight && pending.pixelHeight > 0 ? pending.pixelHeight : 100;
      naturalW = 60;
      naturalH = 60 * (ph / pw);
    }
    const aspect = naturalW / Math.max(naturalH, 1e-6);
    const { widthMm, heightMm } = initialBoxSize(naturalW, naturalH);
    const scalePct = (widthMm / naturalW) * 100;

    // If user is already inside an open sketch, place directly on that sketch plane!
    const sk = useSketchStore.getState();
    const activeSketchId =
      (sk.mode === 'sketch' || sk.mode === 'draw') && sk.sketchId ? sk.sketchId : null;
    const doc = useDocumentStore.getState().document;
    const activeFeat = activeSketchId ? doc.features.find((f) => f.id === activeSketchId) : undefined;
    const activeRec = activeFeat ? readSketch(activeFeat) : null;
    const hasBody =
      Object.keys(doc.bodies).length > 0 ||
      useKernelStore.getState().solids.length > 0;

    set((s) => ({
      active: true,
      step: activeRec ? 'adjust' : 'pick-plane',
      showOrigin: !hasBody,
      kind,
      assetId: pending.assetId ?? null,
      name: pending.name,
      editingGroupId: null,
      editingCanvasId: null,
      svgPaths,
      imageDataUrl: pending.imageDataUrl ?? null,
      pixelWidth: pending.pixelWidth ?? 0,
      pixelHeight: pending.pixelHeight ?? 0,
      naturalWidthMm: naturalW,
      naturalHeightMm: naturalH,
      naturalAspect: aspect,

      sketchId: activeRec ? activeRec.id : null,
      plane: activeRec ? activeRec.plane : 'xy',
      placement: activeRec ? activeRec.placement : null,
      host: activeRec ? activeRec.host : null,
      planeDatumId: null,

      center: [0, 0],
      widthMm,
      heightMm,
      angleDeg: 0,
      opacity: 0.65,
      flipX: false,
      flipY: false,

      widthText: fmt(widthMm),
      heightText: fmt(heightMm),
      scaleText: fmt(scalePct, 1),
      xText: '0',
      yText: '0',
      angleText: '0',
      error: null,
      undoStack: [],
      redoStack: [],
      canUndo: false,
      canRedo: false,
      undoSeq: s.undoSeq + 1,
    }));
  },

  editExistingSvgGroup: (sketchId, group) => {
    const doc = useDocumentStore.getState().document;
    const feat = doc.features.find((f) => f.id === sketchId);
    const sk = feat ? readSketch(feat) : null;
    if (!sk) return;

    const ctx = parameterContext(doc);
    const targetIds = new Set(group.lineIds);
    const rad = (group.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const sx = group.widthMm / Math.max(group.naturalWidthMm, 1e-4);
    const sy = group.heightMm / Math.max(group.naturalHeightMm, 1e-4);
    const hw = group.naturalWidthMm * 0.5;
    const hh = group.naturalHeightMm * 0.5;

    const worldToLocalPreview = ([ux, uy]: [number, number]): [number, number] => {
      const dx = ux - group.center[0];
      const dy = uy - group.center[1];
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;
      return [lx / Math.max(sx, 1e-6) + hw, ly / Math.max(sy, 1e-6) + hh];
    };

    const survivingPaths: SvgPolyline[] = [];
    for (const line of sk.lines) {
      if (!targetIds.has(line.id)) continue;
      const uv = lineUv(line, ctx);
      survivingPaths.push({
        closed: false,
        points: [worldToLocalPreview(uv.start), worldToLocalPreview(uv.end)],
      });
    }
    if (survivingPaths.length === 0) return;

    const skStore = useSketchStore.getState();
    if (skStore.sketchId !== sk.id || (skStore.mode !== 'sketch' && skStore.mode !== 'draw')) {
      skStore.openSketch(sk.id, true);
    }
    activateTool('assetPlace', 'Sketch');
    const scalePct = (group.widthMm / Math.max(group.naturalWidthMm, 1e-4)) * 100;
    set((s) => ({
      active: true,
      step: 'adjust',
      showOrigin: false,
      kind: 'svg',
      assetId: group.assetId ?? null,
      name: group.name,
      editingGroupId: group.id,
      editingCanvasId: null,
      svgPaths: survivingPaths,
      imageDataUrl: null,
      pixelWidth: 0,
      pixelHeight: 0,
      naturalWidthMm: group.naturalWidthMm,
      naturalHeightMm: group.naturalHeightMm,
      naturalAspect: group.naturalWidthMm / Math.max(group.naturalHeightMm, 1e-6),
      sketchId: sk.id,
      plane: sk.plane,
      placement: sk.placement,
      host: sk.host,
      planeDatumId: null,
      center: [group.center[0], group.center[1]],
      widthMm: group.widthMm,
      heightMm: group.heightMm,
      angleDeg: group.angleDeg,
      opacity: 0.65,
      flipX: false,
      flipY: false,
      widthText: fmt(group.widthMm),
      heightText: fmt(group.heightMm),
      scaleText: fmt(scalePct, 1),
      xText: fmt(group.center[0]),
      yText: fmt(group.center[1]),
      angleText: fmt(group.angleDeg, 1),
      error: null,
      undoStack: [],
      redoStack: [],
      canUndo: false,
      canRedo: false,
      undoSeq: s.undoSeq + 1,
    }));
  },

  editExistingCanvas: (sketchId, canvas) => {
    const doc = useDocumentStore.getState().document;
    const feat = doc.features.find((f) => f.id === sketchId);
    const sk = feat ? readSketch(feat) : null;
    if (!sk) return;

    const skStore = useSketchStore.getState();
    if (skStore.sketchId !== sk.id || (skStore.mode !== 'sketch' && skStore.mode !== 'draw')) {
      skStore.openSketch(sk.id, true);
    }
    activateTool('assetPlace', 'Sketch');
    const pw = canvas.pixelWidth > 0 ? canvas.pixelWidth : canvas.widthMm;
    const ph = canvas.pixelHeight > 0 ? canvas.pixelHeight : canvas.heightMm;
    const naturalW = 60;
    const naturalH = 60 * (ph / Math.max(pw, 1e-6));
    const scalePct = (canvas.widthMm / naturalW) * 100;

    set((s) => ({
      active: true,
      step: 'adjust',
      showOrigin: false,
      kind: 'image',
      assetId: null,
      name: canvas.name,
      editingGroupId: null,
      editingCanvasId: canvas.id,
      svgPaths: [],
      imageDataUrl: canvas.dataUrl,
      pixelWidth: canvas.pixelWidth,
      pixelHeight: canvas.pixelHeight,
      naturalWidthMm: naturalW,
      naturalHeightMm: naturalH,
      naturalAspect: naturalW / Math.max(naturalH, 1e-6),
      sketchId: sk.id,
      plane: sk.plane,
      placement: sk.placement,
      host: sk.host,
      planeDatumId: null,
      center: [canvas.center[0], canvas.center[1]],
      widthMm: canvas.widthMm,
      heightMm: canvas.heightMm,
      angleDeg: canvas.angleDeg,
      opacity: canvas.opacity,
      flipX: Boolean(canvas.flipX),
      flipY: Boolean(canvas.flipY),
      widthText: fmt(canvas.widthMm),
      heightText: fmt(canvas.heightMm),
      scaleText: fmt(scalePct, 1),
      xText: fmt(canvas.center[0]),
      yText: fmt(canvas.center[1]),
      angleText: fmt(canvas.angleDeg, 1),
      error: null,
      undoStack: [],
      redoStack: [],
      canUndo: false,
      canRedo: false,
      undoSeq: s.undoSeq + 1,
    }));
  },

  unlinkGroup: () => {
    const s = get();
    if (!s.active || !s.sketchId || !s.editingGroupId) return;
    useDocumentStore.getState().dispatch({
      type: 'sketch.unlinkSvgGroup',
      version: 1,
      params: { sketch: s.sketchId, groupId: s.editingGroupId },
    });
    set({ active: false, editingGroupId: null });
    deactivateTool('assetPlace');
  },

  toggleShowOrigin: () => set((s) => ({ showOrigin: !s.showOrigin })),

  lockTargetPlane: ({ plane, placement = null, host = null, planeDatumId = null, center = [0, 0] }) => {
    set((s) => ({
      step: 'adjust',
      plane,
      placement,
      host,
      planeDatumId,
      center,
      xText: fmt(center[0]),
      yText: fmt(center[1]),
      error: null,
      undoStack: [],
      redoStack: [],
      canUndo: false,
      canRedo: false,
      undoSeq: s.undoSeq + 1,
    }));
  },

  setBoxLive: (next) => {
    const s = get();
    const widthMm = next.widthMm !== undefined ? Math.max(0.5, next.widthMm) : s.widthMm;
    const heightMm = next.heightMm !== undefined ? Math.max(0.5, next.heightMm) : s.heightMm;
    const center = next.center ?? s.center;
    const angleDegVal = next.angleDeg ?? s.angleDeg;
    const scalePct = (widthMm / Math.max(s.naturalWidthMm, 1e-4)) * 100;
    set({
      widthMm,
      heightMm,
      center,
      angleDeg: angleDegVal,
      widthText: fmt(widthMm),
      heightText: fmt(heightMm),
      scaleText: fmt(scalePct, 1),
      xText: fmt(center[0]),
      yText: fmt(center[1]),
      angleText: fmt(angleDegVal, 1),
      error: null,
    });
  },

  setWidthText: (text) => {
    const s = get();
    const parsed = evalLen(text, s.widthMm);
    const widthMm = parsed > 0.1 ? parsed : s.widthMm;
    const scalePct = (widthMm / Math.max(s.naturalWidthMm, 1e-4)) * 100;
    set({ widthText: text, widthMm, scaleText: fmt(scalePct, 1), error: null });
  },

  setHeightText: (text) => {
    const s = get();
    const parsed = evalLen(text, s.heightMm);
    const heightMm = parsed > 0.1 ? parsed : s.heightMm;
    set({ heightText: text, heightMm, error: null });
  },

  setScaleText: (text) => {
    const s = get();
    const pct = Number.parseFloat(text);
    if (Number.isFinite(pct) && pct > 0.1) {
      const factor = pct / 100;
      const widthMm = Math.max(0.5, s.naturalWidthMm * factor);
      const heightMm = Math.max(0.5, s.naturalHeightMm * factor);
      set({
        scaleText: text,
        widthMm,
        heightMm,
        widthText: fmt(widthMm),
        heightText: fmt(heightMm),
        error: null,
      });
    } else {
      set({ scaleText: text });
    }
  },

  setXText: (text) => {
    const s = get();
    const x = evalLen(text, s.center[0]);
    set({ xText: text, center: [x, s.center[1]], error: null });
  },

  setYText: (text) => {
    const s = get();
    const y = evalLen(text, s.center[1]);
    set({ yText: text, center: [s.center[0], y], error: null });
  },

  setAngleText: (text) => {
    const s = get();
    const ang = evalAng(text, s.angleDeg);
    set({ angleText: text, angleDeg: ang, error: null });
  },

  setOpacity: (opacity) => set({ opacity: Math.max(0.05, Math.min(1, opacity)) }),
  toggleFlipX: () => {
    const s = get();
    const before = takeSnapshot(s);
    set({ flipX: !s.flipX });
    get().pushUndoSnapshot(before);
  },
  toggleFlipY: () => {
    const s = get();
    const before = takeSnapshot(s);
    set({ flipY: !s.flipY });
    get().pushUndoSnapshot(before);
  },

  resetAspectRatio: () => {
    const s = get();
    const before = takeSnapshot(s);
    const heightMm = Math.max(0.5, s.widthMm / Math.max(s.naturalAspect, 1e-4));
    const scalePct = (s.widthMm / Math.max(s.naturalWidthMm, 1e-4)) * 100;
    set({
      heightMm,
      heightText: fmt(heightMm),
      scaleText: fmt(scalePct, 1),
    });
    get().pushUndoSnapshot(before);
  },

  transformedPolylines: () => {
    const s = get();
    const sx = s.widthMm / Math.max(s.naturalWidthMm, 1e-6);
    const sy = s.heightMm / Math.max(s.naturalHeightMm, 1e-6);
    const hw = s.naturalWidthMm * 0.5;
    const hh = s.naturalHeightMm * 0.5;
    const rad = (s.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const [cx, cy] = s.center;
    return s.svgPaths.map((poly) => ({
      closed: poly.closed,
      points: poly.points.map(([px, py]) => {
        const lx = (px - hw) * sx;
        const ly = (py - hh) * sy;
        return [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos] as [number, number];
      }),
    }));
  },

  commit: () => {
    const s = get();
    if (!s.active || s.step !== 'adjust') return;
    const docStore = useDocumentStore.getState();
    const doc = docStore.document;
    const targetSketchId = s.sketchId || mintId('feat_');
    const commands: { type: string; version: number; params: Record<string, unknown>; meta: { source: 'ui'; label: string } }[] = [];

    if (!s.sketchId) {
      const sketchName = nextDisplayName(doc, 'sketch', 'Sketch');
      commands.push({
        type: 'sketch.create',
        version: 1,
        params: {
          id: targetSketchId,
          name: sketchName,
          plane: s.plane,
          ...(s.placement ? { placement: s.placement } : {}),
          ...(s.host ? { host: s.host } : {}),
          ...(s.planeDatumId ? { planeDatumId: s.planeDatumId } : {}),
        },
        meta: { source: 'ui', label: `Place ${s.name}` },
      });
    }

    if (s.kind === 'svg') {
      if (s.editingGroupId && s.sketchId) {
        commands.push({
          type: 'sketch.updateSvgGroup',
          version: 1,
          params: {
            sketch: s.sketchId,
            groupId: s.editingGroupId,
            patch: {
              center: s.center,
              widthMm: s.widthMm,
              heightMm: s.heightMm,
              angleDeg: s.angleDeg,
            },
          },
          meta: { source: 'ui', label: `Update SVG ${s.name}` },
        });
      } else {
        const polylines = get().transformedPolylines();
        if (polylines.length === 0) {
          set({ error: 'No SVG paths to place.' });
          return;
        }
        commands.push({
          type: 'sketch.addPolylines',
          version: 1,
          params: {
            sketch: targetSketchId,
            plane: s.plane,
            polylines,
            group: {
              id: mintId('svg_'),
              name: s.name,
              ...(s.assetId ? { assetId: s.assetId } : {}),
              center: s.center,
              widthMm: s.widthMm,
              heightMm: s.heightMm,
              angleDeg: s.angleDeg,
              naturalWidthMm: s.naturalWidthMm,
              naturalHeightMm: s.naturalHeightMm,
              initialPolylines: s.svgPaths,
            },
          },
          meta: { source: 'ui', label: `Place SVG ${s.name}` },
        });
      }
    } else if (s.editingCanvasId && s.sketchId) {
      commands.push({
        type: 'sketch.updateCanvas',
        version: 1,
        params: {
          sketch: s.sketchId,
          canvasId: s.editingCanvasId,
          patch: {
            center: s.center,
            widthMm: s.widthMm,
            heightMm: s.heightMm,
            angleDeg: s.angleDeg,
            opacity: s.opacity,
            flipX: s.flipX,
            flipY: s.flipY,
          },
        },
        meta: { source: 'ui', label: `Update Image ${s.name}` },
      });
    } else {
      if (!s.imageDataUrl) {
        set({ error: 'Missing image data.' });
        return;
      }
      commands.push({
        type: 'sketch.addCanvas',
        version: 1,
        params: {
          sketch: targetSketchId,
          canvas: {
            id: mintId('cnv_'),
            name: s.name,
            dataUrl: s.imageDataUrl,
            pixelWidth: s.pixelWidth,
            pixelHeight: s.pixelHeight,
            center: s.center,
            widthMm: s.widthMm,
            heightMm: s.heightMm,
            angleDeg: s.angleDeg,
            opacity: s.opacity,
            ...(s.flipX ? { flipX: true } : {}),
            ...(s.flipY ? { flipY: true } : {}),
          },
        },
        meta: { source: 'ui', label: `Place Image ${s.name}` },
      });
    }

    try {
      if (commands.length === 1) {
        docStore.dispatch(commands[0]);
      } else {
        docStore.dispatchTransaction({
          label: `Place ${s.name}`,
          commands,
        });
      }
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }

    set({ active: false });
    deactivateTool('assetPlace');
    useSketchStore.getState().openSketch(targetSketchId, true);
  },

  close: () => {
    set({ active: false, error: null });
    deactivateTool('assetPlace');
  },
}));

registerToolSession({
  id: 'assetPlace',
  section: 'Sketch',
  isActive: () => useAssetPlaceStore.getState().active,
  close: () => useAssetPlaceStore.getState().close(),
});

/** Helper to derive a deterministic SketchPlacement from a construction datum. */
export function placementFromDatum(origin: [number, number, number], normal: [number, number, number]) {
  return placementOnFace(origin, normal);
}

/** Restores a placed SVG group back to its original geometry and natural aspect ratio. */
export async function resetSvgGroupFromAsset(sketchId: string, group: SketchSvgGroup): Promise<void> {
  let polylines: SvgPolyline[] | undefined;
  let widthMm: number | undefined;
  let heightMm: number | undefined;
  if ((!group.initialPolylines || group.initialPolylines.length === 0) && group.assetId) {
    const assetStore = useAssetStore.getState();
    const asset = assetStore.index.assets.find((a) => a.id === group.assetId);
    if (asset && asset.kind === 'svg') {
      try {
        const { activeText } = await assetStore.loadAssetSvgText(asset);
        const parsed = simplifySvgDocument(activeText, { detail: 100 });
        if (parsed.paths.length > 0) {
          polylines = parsed.paths;
          widthMm = parsed.widthMm;
          heightMm = parsed.heightMm;
        }
      } catch {
        // Ignore storage read errors; command will surface a clear error if initialPolylines is empty
      }
    }
  }
  useDocumentStore.getState().dispatch({
    type: 'sketch.resetSvgGroup',
    version: 1,
    params: {
      sketch: sketchId,
      groupId: group.id,
      ...(polylines ? { polylines, widthMm, heightMm } : {}),
    },
    meta: { source: 'ui', label: `Reset SVG ${group.name}` },
  });
}

// Automatically start placement whenever AssetsPage hands off a pendingPlacement
useAssetStore.subscribe((state, prev) => {
  if (state.pendingPlacement && state.pendingPlacement !== prev.pendingPlacement) {
    const pending = state.pendingPlacement;
    useAssetStore.getState().clearPendingPlacement();
    useAssetPlaceStore.getState().startFromPending(pending);
  }
});
