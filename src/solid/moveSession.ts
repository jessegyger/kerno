import { create } from 'zustand';
import '../core/commands/coreCommands';
import './move';
import { useDocumentStore } from '../core/commands/store';
import { mintId } from '../core/document/edit';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { asExprString, type ExpressionInput, angleDeg, lengthMm, parameterContext, toExpression } from '../core/expressions/parameters';
import { expressionOnAxis } from '../core/expressions/variables';
import { FeatureNode } from '../core/document/types';
import type { TessellatedSolid } from '../kernel/adapter';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import type { SnapKind } from '../sketch/snaps';
import { isParametricExpr } from '../sketch/model';
import { formatSketchMm } from '../sketch/snaps';
import { movePreviewDocument } from './movePreview';
import { cleanNumber, type EdgeLineInfo, type FacePlaneInfo } from './moveSnap';
import { browserBodyRows } from '../ui/browserBodies';
import { bodyIdsOf, useSelectionStore } from '../session/selection';

export function bodyCenterOf(solid: TessellatedSolid): [number, number, number] {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const face of solid.faces) {
    const pos = face.positions;
    if (!pos) continue;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX)) return [0, 0, 0];
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
}

export type MoveTargetMode = 'body' | 'faces';
export type MoveTypeMode = 'free' | 'pointToPoint';
export type MoveAxisKey = 'tx' | 'ty' | 'tz' | 'rx' | 'ry' | 'rz';
export type MoveDragKind = 'axis' | 'free' | 'rotate';

export interface MoveFaceSelection {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  at: [number, number, number];
  normal: [number, number, number];
}

export interface MoveActiveEdit {
  kind: 'translate' | 'rotate';
  axis: 0 | 1 | 2 | null;
  value: number;
  dragging: boolean;
  direction?: [number, number, number];
}

export interface MoveSourcePlant {
  face?: FacePlaneInfo | null;
  edge?: EdgeLineInfo | null;
  hit?: [number, number, number] | null;
  snapKind?: 'endpoint' | 'midpoint' | 'center' | 'free';
}

export interface MoveSnapIndicator {
  kind: SnapKind;
  point: [number, number, number];
  label?: string;
  edge?: Float32Array;
}

export interface MoveDragBadge {
  label: string;
  value: string;
  x: number;
  y: number;
}

export type MoveDeltaPatch = Partial<{
  tx: string;
  ty: string;
  tz: string;
  rx: string;
  ry: string;
  rz: string;
}>;

export interface MoveHoldingTransform {
  target?: MoveTargetMode;
  bodyIds: string[];
  faces?: MoveFaceSelection[];
  copy?: boolean;
  pivot: [number, number, number];
  tx: string;
  ty: string;
  tz: string;
  rx: string;
  ry: string;
  rz: string;
}

const WORLD_AXES: readonly [number, number, number][] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

function evalLen(expr: string): number {
  try {
    return lengthMm(expr || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    return 0;
  }
}

function evalAng(expr: string): number {
  try {
    return angleDeg(expr || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    return 0;
  }
}

function formatEditNum(kind: 'translate' | 'rotate', val: number): string {
  const n = cleanNumber(val, kind === 'translate' ? 3 : 2);
  return String(n);
}

interface MoveSession {
  active: boolean;
  editingId: string | null;
  target: MoveTargetMode;
  moveType: MoveTypeMode;
  p2pOrigin: [number, number, number] | null;
  p2pTargetLocked: boolean;
  /** Primary body id (first of `bodyIds` in Bodies mode, or first face's body in Faces mode). */
  bodyId: string | null;
  bodyIds: string[];
  faces: MoveFaceSelection[];
  pivot: [number, number, number] | null;
  hoverPivot: [number, number, number] | null;
  holdingTransform: MoveHoldingTransform | null;
  tx: string;
  ty: string;
  tz: string;
  rx: string;
  ry: string;
  rz: string;
  activeAxis: MoveAxisKey;
  lastDragKind: MoveDragKind | null;
  dragSeq: number;
  copy: boolean;
  copyBody: string | null;
  copyBodies: string[];
  activeEdit: MoveActiveEdit | null;
  editText: string;
  sourceFace: FacePlaneInfo | null;
  sourceEdge: EdgeLineInfo | null;
  sourceHit: [number, number, number] | null;
  sourceSnapKind: 'endpoint' | 'midpoint' | 'center' | 'free';
  snapIndicator: MoveSnapIndicator | null;
  dragBadge: MoveDragBadge | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  clearHoldingTransform: () => void;
  setHoverPivot: (pivot: [number, number, number] | null) => void;
  setTarget: (target: MoveTargetMode) => void;
  setMoveType: (moveType: MoveTypeMode) => void;
  setP2pOrigin: (pt: [number, number, number]) => void;
  clearP2pOrigin: () => void;
  previewP2pTarget: (targetPt: [number, number, number] | null) => void;
  commitP2pTarget: (targetPt: [number, number, number]) => void;
  clearP2pTarget: () => void;
  clearPicks: () => void;
  setBody: (bodyId: string, clickedPivot?: [number, number, number], source?: MoveSourcePlant) => void;
  toggleBodyPick: (
    bodyId: string,
    additive: boolean,
    clickedPivot?: [number, number, number],
    source?: MoveSourcePlant,
  ) => void;
  toggleFacePick: (face: MoveFaceSelection) => void;
  setCopy: (copy: boolean) => void;
  setActiveAxis: (axis: MoveAxisKey) => void;
  setLastDragKind: (kind: MoveDragKind | null) => void;
  bumpDragSeq: () => void;
  setSnapIndicator: (indicator: MoveSnapIndicator | null) => void;
  setDragBadge: (badge: MoveDragBadge | null) => void;
  setDelta: (patch: MoveDeltaPatch, source?: 'drag' | 'type') => void;
  setActiveEdit: (edit: MoveActiveEdit | null, text?: string) => void;
  setEditText: (text: string) => void;
  applyActiveEditValue: (edit: MoveActiveEdit, value: number) => void;
  syncFaceKernelPreview: () => void;
  commit: () => void;
}

function emptyTransformState() {
  return {
    tx: '0',
    ty: '0',
    tz: '0',
    rx: '0',
    ry: '0',
    rz: '0',
    activeAxis: 'tx' as MoveAxisKey,
    lastDragKind: null as MoveDragKind | null,
    activeEdit: null as MoveActiveEdit | null,
    editText: '',
    snapIndicator: null as MoveSnapIndicator | null,
    dragBadge: null as MoveDragBadge | null,
    error: null as string | null,
  };
}

function sameFacePick(a: MoveFaceSelection, b: MoveFaceSelection): boolean {
  if (a.bodyId !== b.bodyId) return false;
  if (a.pickToken && b.pickToken) return a.pickToken === b.pickToken;
  if (a.faceName && b.faceName && a.faceName !== b.faceName) return false;
  return Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) < 1e-3;
}

export const useMoveStore = create<MoveSession>((set, get) => ({
  active: false,
  editingId: null,
  target: 'body',
  moveType: 'free',
  p2pOrigin: null,
  p2pTargetLocked: false,
  bodyId: null,
  bodyIds: [],
  faces: [],
  pivot: null,
  hoverPivot: null,
  holdingTransform: null,
  ...emptyTransformState(),
  dragSeq: 0,
  copy: false,
  copyBody: null,
  copyBodies: [],
  sourceFace: null,
  sourceEdge: null,
  sourceHit: null,
  sourceSnapKind: 'free',

  open: () => {
    activateTool('move', 'Solid');
    const solids = useKernelStore.getState().solids;
    const selItems = useSelectionStore.getState().items;
    const explicitBodies = bodyIdsOf(selItems);
    const derivedBodies =
      explicitBodies.length > 0
        ? explicitBodies
        : Array.from(new Set(selItems.flatMap((item) => (item.kind === 'topo' ? [item.ref.body] : []))));
    const preselected = derivedBodies.filter((id) =>
      solids.some((solid) => solid.bodyId === id),
    );
    const lastTopo =
      explicitBodies.length === 0
        ? [...selItems]
            .reverse()
            .find((item) => item.kind === 'topo' && preselected.includes(item.ref.body))
        : undefined;
    const sourceFace: FacePlaneInfo | null =
      lastTopo?.kind === 'topo' && lastTopo.face
        ? {
            bodyId: lastTopo.ref.body,
            faceName: lastTopo.ref.name,
            ...(lastTopo.face.pickToken ? { pickToken: lastTopo.face.pickToken } : {}),
            origin: [lastTopo.face.origin[0], lastTopo.face.origin[1], lastTopo.face.origin[2]],
            normal: [lastTopo.face.normal[0], lastTopo.face.normal[1], lastTopo.face.normal[2]],
          }
        : null;
    const clickedPivot: [number, number, number] | null =
      sourceFace
        ? [sourceFace.origin[0], sourceFace.origin[1], sourceFace.origin[2]]
        : lastTopo?.kind === 'topo' && lastTopo.pick
          ? [lastTopo.pick[0], lastTopo.pick[1], lastTopo.pick[2]]
          : null;
    const centers = preselected.map((id) => {
      const solid = solids.find((item) => item.bodyId === id);
      return solid ? bodyCenterOf(solid) : ([0, 0, 0] as [number, number, number]);
    });
    const pivot: [number, number, number] | null =
      clickedPivot ??
      (centers.length > 0
        ? [
            centers.reduce((sum, c) => sum + c[0], 0) / centers.length,
            centers.reduce((sum, c) => sum + c[1], 0) / centers.length,
            centers.reduce((sum, c) => sum + c[2], 0) / centers.length,
          ]
        : null);
    set({
      active: true,
      editingId: null,
      moveType: 'free',
      p2pOrigin: null,
      p2pTargetLocked: false,
      target: 'body',
      bodyId: preselected[0] ?? null,
      bodyIds: preselected,
      faces: [],
      pivot,
      hoverPivot: null,
      copy: false,
      copyBody: null,
      copyBodies: [],
      sourceFace,
      sourceEdge: null,
      sourceHit: clickedPivot,
      sourceSnapKind: 'free',
      ...emptyTransformState(),
    });
    useKernelStore.getState().clearPreview();
  },

  edit: (feature) => {
    activateTool('move', 'Solid');
    rollBeforeFeature(feature.id);
    const solids = useKernelStore.getState().solids;
    const isFaces = feature.params.target === 'faces';

    const tx = asExprString((feature.params.tx as ExpressionInput | undefined) ?? '0').replace(/\s*mm$/i, '');
    const ty = asExprString((feature.params.ty as ExpressionInput | undefined) ?? '0').replace(/\s*mm$/i, '');
    const tz = asExprString((feature.params.tz as ExpressionInput | undefined) ?? '0').replace(/\s*mm$/i, '');
    const rx = asExprString((feature.params.rx as ExpressionInput | undefined) ?? '0').replace(/\s*deg$/i, '');
    const ry = asExprString((feature.params.ry as ExpressionInput | undefined) ?? '0').replace(/\s*deg$/i, '');
    const rz = asExprString((feature.params.rz as ExpressionInput | undefined) ?? '0').replace(/\s*deg$/i, '');

    const rawPivot = feature.params.pivot;
    let pivot: [number, number, number] | null =
      Array.isArray(rawPivot) && rawPivot.length === 3 && rawPivot.every((v) => typeof v === 'number')
        ? [rawPivot[0], rawPivot[1], rawPivot[2]]
        : null;

    let bodyIds: string[] = [];
    let faces: MoveFaceSelection[] = [];
    if (isFaces && Array.isArray(feature.params.faces)) {
      const rawFaces = feature.params.faces as { body?: string; faceName?: string; at?: [number, number, number] }[];
      for (const item of rawFaces) {
        if (!item?.body || !Array.isArray(item.at) || item.at.length !== 3) continue;
        const solid = solids.find((s) => s.bodyId === item.body);
        let bestToken: string | undefined;
        let bestDist = Infinity;
        if (solid) {
          for (const f of solid.faces) {
            if (item.faceName && f.faceName && f.faceName !== item.faceName) continue;
            const c = f.signature?.centroid;
            if (!c) continue;
            const d = Math.hypot(c[0] - item.at[0], c[1] - item.at[1], c[2] - item.at[2]);
            if (d < bestDist) {
              bestDist = d;
              bestToken = f.pickToken;
            }
          }
        }
        faces.push({
          bodyId: item.body,
          faceName: item.faceName ?? '',
          pickToken: bestToken,
          at: [item.at[0], item.at[1], item.at[2]],
          normal: [0, 0, 1],
        });
      }
      if (!pivot && faces.length > 0) {
        pivot = [
          faces.reduce((s, f) => s + f.at[0], 0) / faces.length,
          faces.reduce((s, f) => s + f.at[1], 0) / faces.length,
          faces.reduce((s, f) => s + f.at[2], 0) / faces.length,
        ];
      }
    } else {
      const rawBodies = Array.isArray(feature.params.bodies)
        ? (feature.params.bodies as unknown[]).filter((b): b is string => typeof b === 'string' && b.length > 0)
        : [];
      const single = typeof feature.params.body === 'string' && feature.params.body ? feature.params.body : null;
      bodyIds = rawBodies.length > 0 ? rawBodies : single ? [single] : [];
      if (!pivot && bodyIds[0]) {
        const solid = solids.find((s) => s.bodyId === bodyIds[0]);
        pivot = solid ? bodyCenterOf(solid) : [0, 0, 0];
      }
    }

    const copy = !isFaces && feature.params.copy === true;
    const copyBodies =
      copy && Array.isArray(feature.params.copyBodies)
        ? (feature.params.copyBodies as string[])
        : copy && feature.outputs?.bodies?.length
          ? feature.outputs.bodies
          : copy && typeof feature.params.copyBody === 'string' && feature.params.copyBody
            ? [feature.params.copyBody]
            : [];
    const copyBody = copyBodies[0] ?? null;

    // Seed single HUD field with primary non-zero offset if present
    let initialEdit: MoveActiveEdit | null = null;
    let initialText = '';
    const txVal = evalLen(tx);
    const tyVal = evalLen(ty);
    const tzVal = evalLen(tz);
    const rxVal = evalAng(rx);
    const ryVal = evalAng(ry);
    const rzVal = evalAng(rz);
    if (Math.abs(txVal) > 1e-6) {
      initialEdit = { kind: 'translate', axis: 0, value: txVal, dragging: false };
      initialText = tx;
    } else if (Math.abs(tyVal) > 1e-6) {
      initialEdit = { kind: 'translate', axis: 1, value: tyVal, dragging: false };
      initialText = ty;
    } else if (Math.abs(tzVal) > 1e-6) {
      initialEdit = { kind: 'translate', axis: 2, value: tzVal, dragging: false };
      initialText = tz;
    } else if (Math.abs(rxVal) > 1e-6) {
      initialEdit = { kind: 'rotate', axis: 0, value: rxVal, dragging: false };
      initialText = rx;
    } else if (Math.abs(ryVal) > 1e-6) {
      initialEdit = { kind: 'rotate', axis: 1, value: ryVal, dragging: false };
      initialText = ry;
    } else if (Math.abs(rzVal) > 1e-6) {
      initialEdit = { kind: 'rotate', axis: 2, value: rzVal, dragging: false };
      initialText = rz;
    }

    set({
      active: true,
      editingId: feature.id,
      target: isFaces ? 'faces' : 'body',
      bodyId: isFaces ? (faces[0]?.bodyId ?? null) : (bodyIds[0] ?? null),
      bodyIds,
      faces,
      pivot: pivot ?? [0, 0, 0],
      hoverPivot: null,
      tx,
      ty,
      tz,
      rx,
      ry,
      rz,
      activeAxis: 'tx',
      lastDragKind: null,
      copy,
      copyBody,
      copyBodies,
      activeEdit: initialEdit,
      editText: initialText,
      sourceFace: null,
      sourceEdge: null,
      sourceHit: null,
      sourceSnapKind: 'free',
      snapIndicator: null,
      dragBadge: null,
      error: null,
    });
  },

  close: () => {
    const editingId = get().editingId;
    useKernelStore.getState().clearPreview();
    set({
      active: false,
      editingId: null,
      target: 'body',
      bodyId: null,
      bodyIds: [],
      faces: [],
      pivot: null,
      hoverPivot: null,
      holdingTransform: null,
      copy: false,
      copyBody: null,
      copyBodies: [],
      sourceFace: null,
      sourceEdge: null,
      sourceHit: null,
      sourceSnapKind: 'free',
      ...emptyTransformState(),
    });
    if (editingId) resumeFeatureTip();
    deactivateTool('move');
  },

  clearHoldingTransform: () => {
    if (get().holdingTransform) set({ holdingTransform: null });
  },

  setHoverPivot: (hoverPivot) => {
    const prev = get().hoverPivot;
    if (
      prev === hoverPivot ||
      (prev &&
        hoverPivot &&
        Math.abs(prev[0] - hoverPivot[0]) < 1e-4 &&
        Math.abs(prev[1] - hoverPivot[1]) < 1e-4 &&
        Math.abs(prev[2] - hoverPivot[2]) < 1e-4)
    ) {
      return;
    }
    set({ hoverPivot });
  },

  setTarget: (target) => {
    if (get().target === target) return;
    useKernelStore.getState().clearPreview();
    set({
      target,
      moveType: 'free',
      p2pOrigin: null,
      p2pTargetLocked: false,
      bodyId: null,
      bodyIds: [],
      faces: [],
      pivot: null,
      hoverPivot: null,
      copy: target === 'faces' ? false : get().copy,
      sourceFace: null,
      sourceEdge: null,
      sourceHit: null,
      sourceSnapKind: 'free',
      ...emptyTransformState(),
    });
  },

  setMoveType: (moveType) => {
    if (get().moveType === moveType) return;
    set({
      moveType,
      p2pOrigin: null,
      p2pTargetLocked: false,
      ...emptyTransformState(),
    });
  },

  setP2pOrigin: (pt) => {
    set({
      p2pOrigin: pt,
      p2pTargetLocked: false,
      pivot: pt,
      tx: '0',
      ty: '0',
      tz: '0',
      snapIndicator: null,
      error: null,
    });
  },

  clearP2pOrigin: () => {
    set({
      p2pOrigin: null,
      p2pTargetLocked: false,
      tx: '0',
      ty: '0',
      tz: '0',
      snapIndicator: null,
      error: null,
    });
  },

  previewP2pTarget: (targetPt) => {
    const state = get();
    if (state.moveType !== 'pointToPoint' || !state.p2pOrigin || state.p2pTargetLocked) return;
    if (!targetPt) {
      if (state.tx !== '0' || state.ty !== '0' || state.tz !== '0') {
        set({ tx: '0', ty: '0', tz: '0' });
      }
      return;
    }
    const dx = cleanNumber(targetPt[0] - state.p2pOrigin[0], 3);
    const dy = cleanNumber(targetPt[1] - state.p2pOrigin[1], 3);
    const dz = cleanNumber(targetPt[2] - state.p2pOrigin[2], 3);
    const nextTx = String(dx);
    const nextTy = String(dy);
    const nextTz = String(dz);
    if (state.tx === nextTx && state.ty === nextTy && state.tz === nextTz) return;
    set({ tx: nextTx, ty: nextTy, tz: nextTz, error: null });
  },

  commitP2pTarget: (targetPt) => {
    const state = get();
    if (state.moveType !== 'pointToPoint' || !state.p2pOrigin) return;
    const dx = cleanNumber(targetPt[0] - state.p2pOrigin[0], 3);
    const dy = cleanNumber(targetPt[1] - state.p2pOrigin[1], 3);
    const dz = cleanNumber(targetPt[2] - state.p2pOrigin[2], 3);
    set({
      tx: String(dx),
      ty: String(dy),
      tz: String(dz),
      p2pTargetLocked: true,
      snapIndicator: null,
      error: null,
    });
  },

  clearP2pTarget: () => {
    set({
      p2pTargetLocked: false,
      tx: '0',
      ty: '0',
      tz: '0',
      snapIndicator: null,
      error: null,
    });
  },

  clearPicks: () => {
    useKernelStore.getState().clearPreview();
    set({
      bodyId: null,
      bodyIds: [],
      faces: [],
      pivot: null,
      hoverPivot: null,
      sourceFace: null,
      sourceEdge: null,
      sourceHit: null,
      sourceSnapKind: 'free',
      ...emptyTransformState(),
    });
  },

  setBody: (bodyId, clickedPivot, source) => {
    const solids = useKernelStore.getState().solids;
    const solid = solids.find((s) => s.bodyId === bodyId);
    const pivot = clickedPivot ?? (solid ? bodyCenterOf(solid) : ([0, 0, 0] as [number, number, number]));
    useKernelStore.getState().clearPreview();
    set({
      target: 'body',
      bodyId,
      bodyIds: [bodyId],
      pivot,
      hoverPivot: null,
      sourceFace: source?.face ?? null,
      sourceEdge: source?.edge ?? null,
      sourceHit: source?.hit ?? null,
      sourceSnapKind: source?.snapKind ?? 'free',
      ...emptyTransformState(),
    });
  },

  toggleBodyPick: (bodyId, additive, clickedPivot, source) => {
    const current = get().bodyIds;
    const already = current.includes(bodyId);
    const nextIds =
      already && (additive || current.length > 1)
        ? current.filter((id) => id !== bodyId)
        : already
          ? current
          : additive
            ? [...current, bodyId]
            : [bodyId];

    if (nextIds.length === 0) {
      get().clearPicks();
      return;
    }

    const plantPivot =
      !get().pivot ||
      current.length === 0 ||
      (!additive && !already) ||
      (!additive && already && current.length === 1 && clickedPivot != null);
    if (plantPivot) {
      const solids = useKernelStore.getState().solids;
      const solid = solids.find((s) => s.bodyId === bodyId);
      const pivot = clickedPivot ?? (solid ? bodyCenterOf(solid) : ([0, 0, 0] as [number, number, number]));
      useKernelStore.getState().clearPreview();
      set({
        bodyId: nextIds[0] ?? null,
        bodyIds: nextIds,
        pivot,
        hoverPivot: null,
        sourceFace: source?.face ?? null,
        sourceEdge: source?.edge ?? null,
        sourceHit: source?.hit ?? null,
        sourceSnapKind: source?.snapKind ?? 'free',
        ...emptyTransformState(),
      });
    } else {
      set({
        bodyId: nextIds[0] ?? null,
        bodyIds: nextIds,
        hoverPivot: null,
        error: null,
      });
    }
  },

  toggleFacePick: (face) => {
    const current = get().faces;
    const exists = current.some((f) => sameFacePick(f, face));
    const nextFaces = exists ? current.filter((f) => !sameFacePick(f, face)) : [...current, face];
    useKernelStore.getState().clearPreview();
    if (nextFaces.length === 0) {
      set({
        faces: [],
        bodyId: null,
        pivot: null,
        hoverPivot: null,
        ...emptyTransformState(),
      });
      return;
    }
    const origin: [number, number, number] = [0, 0, 0];
    for (const item of nextFaces) {
      origin[0] += item.at[0];
      origin[1] += item.at[1];
      origin[2] += item.at[2];
    }
    origin[0] /= nextFaces.length;
    origin[1] /= nextFaces.length;
    origin[2] /= nextFaces.length;
    set({
      faces: nextFaces,
      bodyId: nextFaces[0].bodyId,
      pivot: origin,
      hoverPivot: null,
      ...emptyTransformState(),
    });
  },

  setCopy: (copy) => set({ copy, error: null }),
  setActiveAxis: (activeAxis) => set({ activeAxis }),
  setLastDragKind: (lastDragKind) => set({ lastDragKind }),
  bumpDragSeq: () => set((state) => ({ dragSeq: state.dragSeq + 1 })),

  setSnapIndicator: (snapIndicator) => {
    const prev = get().snapIndicator;
    if (
      prev === snapIndicator ||
      (prev &&
        snapIndicator &&
        prev.kind === snapIndicator.kind &&
        prev.label === snapIndicator.label &&
        prev.edge === snapIndicator.edge &&
        Math.abs(prev.point[0] - snapIndicator.point[0]) < 1e-4 &&
        Math.abs(prev.point[1] - snapIndicator.point[1]) < 1e-4 &&
        Math.abs(prev.point[2] - snapIndicator.point[2]) < 1e-4)
    ) {
      return;
    }
    set({ snapIndicator });
  },

  setDragBadge: (dragBadge) => set({ dragBadge }),

  setDelta: (patch) => {
    set((state) => {
      const next: Partial<MoveSession> = { ...patch, error: null };
      if (state.activeEdit && !state.activeEdit.dragging) {
        const key =
          state.activeEdit.kind === 'translate'
            ? (state.activeEdit.axis === 0 ? 'tx' : state.activeEdit.axis === 1 ? 'ty' : state.activeEdit.axis === 2 ? 'tz' : null)
            : state.activeEdit.axis === 0
              ? 'rx'
              : state.activeEdit.axis === 1
                ? 'ry'
                : 'rz';
        if (key && key in patch) {
          const val = (patch as Record<string, string>)[key];
          next.editText = val;
        }
      }
      return next;
    });
  },

  setActiveEdit: (activeEdit, text) => {
    if (!activeEdit) {
      set({ activeEdit: null, editText: '' });
      return;
    }
    const formatted = text ?? formatEditNum(activeEdit.kind, activeEdit.value);
    set({ activeEdit, editText: formatted });
  },

  setEditText: (text) => {
    const edit = get().activeEdit;
    set({ editText: text, error: null });
    if (!edit || edit.dragging) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    const ctx = parameterContext(useDocumentStore.getState().document);
    try {
      const val = edit.kind === 'translate' ? lengthMm(trimmed, ctx) : angleDeg(trimmed, ctx);
      if (Number.isFinite(val)) {
        get().applyActiveEditValue(edit, val);
      }
    } catch {
      // Allow partial expressions (e.g. '-', '10+') while typing
    }
  },

  applyActiveEditValue: (edit, value) => {
    const state = get();
    const typed = state.editText.trim();
    if (isParametricExpr(typed) && edit.kind !== 'translate' && edit.axis !== null) {
      const key = edit.axis === 0 ? 'rx' : edit.axis === 1 ? 'ry' : 'rz';
      set({
        [key]: typed,
        activeEdit: { ...edit, value },
        error: null,
      });
      return;
    }
    if (edit.kind === 'translate') {
      const dir = edit.direction ?? (edit.axis !== null ? WORLD_AXES[edit.axis] : null);
      if (!dir) return;
      const placed = isParametricExpr(typed) ? expressionOnAxis(dir, typed) : null;
      if (placed) {
        const cx = evalLen(state.tx);
        const cy = evalLen(state.ty);
        const cz = evalLen(state.tz);
        const along = cx * dir[0] + cy * dir[1] + cz * dir[2];
        const parts = [
          formatSketchMm(cx - dir[0] * along + dir[0] * value),
          formatSketchMm(cy - dir[1] * along + dir[1] * value),
          formatSketchMm(cz - dir[2] * along + dir[2] * value),
        ];
        parts[placed.axis] = placed.expr;
        set({
          tx: parts[0],
          ty: parts[1],
          tz: parts[2],
          activeEdit: { ...edit, value },
          error: null,
        });
        return;
      }
      const cx = evalLen(state.tx);
      const cy = evalLen(state.ty);
      const cz = evalLen(state.tz);
      const along = cx * dir[0] + cy * dir[1] + cz * dir[2];
      const nx = cx - dir[0] * along + dir[0] * value;
      const ny = cy - dir[1] * along + dir[1] * value;
      const nz = cz - dir[2] * along + dir[2] * value;
      set({
        tx: formatSketchMm(nx),
        ty: formatSketchMm(ny),
        tz: formatSketchMm(nz),
        activeEdit: { ...edit, value },
        error: null,
      });
      return;
    }
    if (edit.axis !== null) {
      const key = edit.axis === 0 ? 'rx' : edit.axis === 1 ? 'ry' : 'rz';
      const rounded = cleanNumber(value, 2);
      set({
        [key]: String(rounded),
        activeEdit: { ...edit, value: rounded },
        error: null,
      });
    }
  },

  syncFaceKernelPreview: () => {
    const state = get();
    if (!state.active || state.target !== 'faces') return;
    if (state.activeEdit?.dragging) return;
    if (state.faces.length === 0 || !state.pivot) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    const moved =
      Math.hypot(evalLen(state.tx), evalLen(state.ty), evalLen(state.tz)) > 1e-6 ||
      Math.hypot(evalAng(state.rx), evalAng(state.ry), evalAng(state.rz)) > 1e-6;
    if (!moved) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    const doc = useDocumentStore.getState().document;
    useKernelStore.getState().regeneratePreview(
      movePreviewDocument(doc, state.faces[0].bodyId, {
        target: 'faces',
        faces: state.faces.map((f) => ({ body: f.bodyId, faceName: f.faceName, at: f.at })),
        tx: state.tx,
        ty: state.ty,
        tz: state.tz,
        rx: state.rx,
        ry: state.ry,
        rz: state.rz,
        pivot: state.pivot,
      }),
    );
  },

  commit: () => {
    const pre = get();
    if (pre.activeEdit && pre.editText.trim()) {
      const ctx = parameterContext(useDocumentStore.getState().document);
      try {
        const parsed =
          pre.activeEdit.kind === 'translate'
            ? lengthMm(pre.editText.trim(), ctx)
            : angleDeg(pre.editText.trim(), ctx);
        if (Number.isFinite(parsed)) {
          pre.applyActiveEditValue({ ...pre.activeEdit, dragging: false }, parsed);
        }
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    const { target, bodyIds, faces, pivot, tx, ty, tz, rx, ry, rz, copy, copyBody, copyBodies, editingId } = get();
    if (target === 'faces') {
      if (faces.length === 0) {
        set({ error: 'Click one or more faces to move.' });
        return;
      }
    } else if (bodyIds.length === 0) {
      set({ error: 'Click a body, face, or edge to move.' });
      return;
    }

    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    let txVal = 0;
    let tyVal = 0;
    let tzVal = 0;
    let rxVal = 0;
    let ryVal = 0;
    let rzVal = 0;
    try {
      txVal = lengthMm(tx || '0', ctx);
      tyVal = lengthMm(ty || '0', ctx);
      tzVal = lengthMm(tz || '0', ctx);
      rxVal = angleDeg(rx || '0', ctx);
      ryVal = angleDeg(ry || '0', ctx);
      rzVal = angleDeg(rz || '0', ctx);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }

    const isFaces = target === 'faces';
    const isCopy = !isFaces && copy;

    // A zero-delta non-copy Move (e.g. pressing Enter to accept an imported part's default
    // placement) is a no-op — close cleanly without adding an empty Move feature or rebuilding.
    const hasParametricAxis = [tx, ty, tz, rx, ry, rz].some((raw) => isParametricExpr((raw || '').trim()));
    const isZeroDelta =
      Math.abs(txVal) < 1e-6 &&
      Math.abs(tyVal) < 1e-6 &&
      Math.abs(tzVal) < 1e-6 &&
      Math.abs(rxVal) < 1e-6 &&
      Math.abs(ryVal) < 1e-6 &&
      Math.abs(rzVal) < 1e-6;
    if (!editingId && !isCopy && isZeroDelta && !hasParametricAxis) {
      get().close();
      return;
    }
    const nextCopyBodies = isCopy
      ? bodyIds.map((_, idx) => copyBodies[idx] || (idx === 0 && copyBody ? copyBody : mintId('body_')))
      : [];
    const nextCopyBody = nextCopyBodies[0];

    const faceRefs = faces.map((f) => ({ body: f.bodyId, faceName: f.faceName, at: f.at }));
    const params: Record<string, unknown> = {
      ...(isFaces ? { target: 'faces', faces: faceRefs } : { target: 'body' }),
      body: isFaces ? faces[0].bodyId : bodyIds[0],
      ...(!isFaces && bodyIds.length > 1 ? { bodies: bodyIds } : {}),
      tx: toExpression(tx || '0', 'length'),
      ty: toExpression(ty || '0', 'length'),
      tz: toExpression(tz || '0', 'length'),
      rx: toExpression(rx || '0', 'angle'),
      ry: toExpression(ry || '0', 'angle'),
      rz: toExpression(rz || '0', 'angle'),
      ...(pivot ? { pivot } : {}),
      ...(isCopy
        ? { copy: true, ...(nextCopyBody ? { copyBody: nextCopyBody } : {}), ...(nextCopyBodies.length > 1 ? { copyBodies: nextCopyBodies } : {}) }
        : { copy: false, copyBody: undefined, copyBodies: undefined }),
    };

    const copyRows = !editingId && isCopy
      ? browserBodyRows(doc.bodies, useKernelStore.getState().solids, useKernelStore.getState().generation)
      : [];
    const rowNameById = new Map(copyRows.map((row) => [row.id, row.name]));
    const copySourceNames = !editingId && isCopy ? bodyIds.map((id) => rowNameById.get(id) ?? '') : [];
    const takenBodyNames = !editingId && isCopy ? copyRows.map((row) => row.name) : [];
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: {
            id: editingId,
            params,
            outputs: { bodies: nextCopyBodies },
          },
          meta: { source: 'ui' as const, label: isFaces ? 'Edit Move Faces' : isCopy ? 'Edit Copy' : 'Edit Move' },
        }
      : {
          type: 'solid.move' as const,
          version: 1,
          params: isCopy
            ? {
                ...params,
                ...(copySourceNames.some(Boolean) ? { copySourceNames } : {}),
                ...(takenBodyNames.length > 0 ? { takenBodyNames } : {}),
              }
            : params,
          meta: { source: 'ui' as const, label: isFaces ? 'Move Faces' : isCopy ? 'Move Copy' : 'Move' },
        };

    const holdingTransform: MoveHoldingTransform | null =
      isFaces && pivot && faces.length > 0
        ? { target: 'faces', bodyIds: [faces[0].bodyId], faces, pivot, tx, ty, tz, rx, ry, rz }
        : !isFaces && pivot && bodyIds.length > 0
          ? { target: 'body', bodyIds, copy: isCopy, pivot, tx, ty, tz, rx, ry, rz }
          : null;

    runAcceptedCommand(cmd, () => {
      if (isFaces && useKernelStore.getState().previewSolids?.length) {
        useKernelStore.getState().holdPreview();
      } else {
        useKernelStore.getState().clearPreview();
      }
      try {
        useDocumentStore.getState().dispatch(cmd);
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      set({
        active: false,
        editingId: null,
        target: 'body',
        bodyId: null,
        bodyIds: [],
        faces: [],
        pivot: null,
        hoverPivot: null,
        holdingTransform,
        copy: false,
        copyBody: null,
        copyBodies: [],
        sourceFace: null,
        sourceEdge: null,
        sourceHit: null,
        sourceSnapKind: 'free',
        ...emptyTransformState(),
      });
      if (editingId) resumeFeatureTip();
      useSelectionStore.getState().clearBodies();
      deactivateTool('move');
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'move',
  section: 'Solid',
  isActive: () => useMoveStore.getState().active || !!useMoveStore.getState().editingId,
  close: () => useMoveStore.getState().close(),
});
