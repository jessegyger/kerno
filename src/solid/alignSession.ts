/**
 * Interactive session store for Modify -> Align (Fusion 360 style).
 */
import * as THREE from 'three';
import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import type { FeatureNode } from '../core/document/types';
import { angleDeg as evalAngleDeg, type ExpressionInput, lengthMm, parameterContext } from '../core/expressions/parameters';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { useSelectionStore } from '../session/selection';
import {
  buildMoveMatrix,
  computeAlignTransform,
  type AlignPick,
  type AlignTransform,
  type Vec3,
} from './alignMath';

export interface AlignSessionState {
  active: boolean;
  editingId: string | null;
  pickSlot: 'from' | 'to';
  from: AlignPick | null;
  to: AlignPick | null;
  hoveredPick: AlignPick | null;
  flip: boolean;
  angleDeg: number;
  capturePosition: boolean;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setPickSlot: (slot: 'from' | 'to') => void;
  setPick: (pick: AlignPick) => void;
  clearFrom: () => void;
  clearTo: () => void;
  setHoveredPick: (pick: AlignPick | null) => void;
  toggleFlip: () => void;
  rotate90: () => void;
  setAngleDeg: (deg: number) => void;
  setCapturePosition: (capture: boolean) => void;
  currentTransform: () => AlignTransform | null;
  commit: () => void;
}

const RAD_TO_DEG = 180 / Math.PI;

function cleanZero(n: number): number {
  return Math.abs(n) < 1e-6 ? 0 : Math.round(n * 1e6) / 1e6;
}

function fmtMm(v: number): string {
  return `${cleanZero(v)} mm`;
}

function fmtDeg(v: number): string {
  return `${cleanZero(v)} deg`;
}

export const useAlignStore = create<AlignSessionState>((set, get) => ({
  active: false,
  editingId: null,
  pickSlot: 'from',
  from: null,
  to: null,
  hoveredPick: null,
  flip: false,
  angleDeg: 0,
  capturePosition: true,
  error: null,

  open: () => {
    activateTool('align');
    set({
      active: true,
      editingId: null,
      pickSlot: 'from',
      from: null,
      to: null,
      hoveredPick: null,
      flip: false,
      angleDeg: 0,
      capturePosition: true,
      error: null,
    });
  },

  edit: (feature) => {
    activateTool('align');
    rollBeforeFeature(feature.id);
    const savedFrom = (feature.params.from as AlignPick | undefined) ?? null;
    const savedTo = (feature.params.to as AlignPick | undefined) ?? null;
    const savedFlip = feature.params.flip === true;
    const savedAngle = typeof feature.params.angleDeg === 'number' && Number.isFinite(feature.params.angleDeg)
      ? feature.params.angleDeg
      : 0;
    set({
      active: true,
      editingId: feature.id,
      pickSlot: savedFrom ? 'to' : 'from',
      from: savedFrom,
      to: savedTo,
      hoveredPick: null,
      flip: savedFlip,
      angleDeg: savedAngle,
      capturePosition: true,
      error: null,
    });
  },

  close: () => {
    const wasEditing = get().editingId;
    deactivateTool('align');
    set({
      active: false,
      editingId: null,
      pickSlot: 'from',
      from: null,
      to: null,
      hoveredPick: null,
      flip: false,
      angleDeg: 0,
      error: null,
    });
    if (wasEditing) resumeFeatureTip();
  },

  setPickSlot: (slot) => set({ pickSlot: slot, error: null }),

  setPick: (pick) => {
    const s = get();
    if (s.pickSlot === 'from') {
      if (s.to && s.to.bodyId === pick.bodyId && pick.bodyId !== '__origin__') {
        set({ from: pick, to: null, pickSlot: 'to', error: null });
        return;
      }
      set({ from: pick, pickSlot: 'to', error: null });
      return;
    }
    if (s.from && pick.bodyId === s.from.bodyId && pick.bodyId !== '__origin__') {
      set({ error: 'Pick a To target on a different body.' });
      return;
    }
    set({ to: pick, error: null });
  },

  clearFrom: () => set({ from: null, pickSlot: 'from', error: null }),
  clearTo: () => set({ to: null, pickSlot: 'to', error: null }),
  setHoveredPick: (pick) => set({ hoveredPick: pick }),
  toggleFlip: () => set((s) => ({ flip: !s.flip, error: null })),
  rotate90: () => set((s) => ({ angleDeg: ((Math.round(s.angleDeg) + 90) % 360 + 360) % 360, error: null })),
  setAngleDeg: (deg) => set({ angleDeg: Number.isFinite(deg) ? deg : 0, error: null }),
  setCapturePosition: (capture) => set({ capturePosition: capture }),

  currentTransform: () => {
    const { active, from, to, flip, angleDeg } = get();
    if (!active || !from || !to) return null;
    if (!from.bodyId || from.bodyId === '__origin__') return null;
    return computeAlignTransform(from, to, { flip, angleDeg });
  },

  commit: () => {
    const s = get();
    const transform = s.currentTransform();
    if (!transform) {
      set({ error: !s.from ? 'Select a From face, edge, or corner first.' : 'Select a To target.' });
      return;
    }

    const store = useDocumentStore.getState();
    const doc = store.document;

    if (s.editingId) {
      store.dispatch({
        type: 'feature.update',
        version: 1,
        params: {
          id: s.editingId,
          patch: {
            body: transform.bodyId,
            bodies: [transform.bodyId],
            tx: fmtMm(transform.tx),
            ty: fmtMm(transform.ty),
            tz: fmtMm(transform.tz),
            rx: fmtDeg(transform.rxDeg),
            ry: fmtDeg(transform.ryDeg),
            rz: fmtDeg(transform.rzDeg),
            pivot: transform.pivot,
            from: s.from,
            to: s.to,
            flip: s.flip,
            angleDeg: s.angleDeg,
          },
        },
        meta: { source: 'ui', label: 'Edit Align' },
      });
      useSelectionStore.getState().clearBodies();
      get().close();
      return;
    }

    // When Capture Position is unchecked and the immediately preceding feature is already
    // a non-copy Move/Align on the exact same body, fold the new rigid transform into it
    // instead of adding a new timeline feature.
    if (!s.capturePosition && doc.features.length > 0) {
      const tip = doc.features[doc.features.length - 1];
      const tipBodies = Array.isArray(tip.params.bodies)
        ? (tip.params.bodies as unknown[]).filter((b): b is string => typeof b === 'string' && b.length > 0)
        : typeof tip.params.body === 'string' && tip.params.body
          ? [tip.params.body]
          : [];
      if (
        (tip.type === 'solid.move' || tip.type === 'solid.align') &&
        !tip.suppressed &&
        tip.params.target !== 'faces' &&
        tip.params.copy !== true &&
        tipBodies.length === 1 &&
        tipBodies[0] === transform.bodyId
      ) {
        const ctx = parameterContext(doc);
        const prevPivot: Vec3 =
          Array.isArray(tip.params.pivot) && tip.params.pivot.length === 3
            ? [Number(tip.params.pivot[0]) || 0, Number(tip.params.pivot[1]) || 0, Number(tip.params.pivot[2]) || 0]
            : [0, 0, 0];
        const prevMat = buildMoveMatrix({
          pivot: prevPivot,
          tx: lengthMm((tip.params.tx as ExpressionInput | undefined) ?? '0 mm', ctx),
          ty: lengthMm((tip.params.ty as ExpressionInput | undefined) ?? '0 mm', ctx),
          tz: lengthMm((tip.params.tz as ExpressionInput | undefined) ?? '0 mm', ctx),
          rxDeg: evalAngleDeg((tip.params.rx as ExpressionInput | undefined) ?? '0 deg', ctx),
          ryDeg: evalAngleDeg((tip.params.ry as ExpressionInput | undefined) ?? '0 deg', ctx),
          rzDeg: evalAngleDeg((tip.params.rz as ExpressionInput | undefined) ?? '0 deg', ctx),
        });
        const combined = new THREE.Matrix4().copy(transform.matrix).multiply(prevMat);
        const rotOnly = new THREE.Matrix4().extractRotation(combined);
        const euler = new THREE.Euler().setFromRotationMatrix(rotOnly, 'ZYX');
        const pos = new THREE.Vector3().setFromMatrixPosition(combined);
        store.dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: tip.id,
            patch: {
              tx: fmtMm(pos.x),
              ty: fmtMm(pos.y),
              tz: fmtMm(pos.z),
              rx: fmtDeg(euler.x * RAD_TO_DEG),
              ry: fmtDeg(euler.y * RAD_TO_DEG),
              rz: fmtDeg(euler.z * RAD_TO_DEG),
              pivot: [0, 0, 0],
            },
          },
          meta: { source: 'ui', label: 'Align' },
        });
        useSelectionStore.getState().clearBodies();
        get().close();
        return;
      }
    }

    store.dispatch({
      type: 'solid.align',
      version: 1,
      params: {
        name: 'Align',
        body: transform.bodyId,
        bodies: [transform.bodyId],
        tx: fmtMm(transform.tx),
        ty: fmtMm(transform.ty),
        tz: fmtMm(transform.tz),
        rx: fmtDeg(transform.rxDeg),
        ry: fmtDeg(transform.ryDeg),
        rz: fmtDeg(transform.rzDeg),
        pivot: transform.pivot,
        from: s.from,
        to: s.to,
        flip: s.flip,
        angleDeg: s.angleDeg,
      },
      meta: { source: 'ui', label: 'Align' },
    });
    useSelectionStore.getState().clearBodies();
    get().close();
  },
}));

registerToolSession({
  id: 'align',
  section: 'Solid',
  isActive: () => useAlignStore.getState().active,
  close: () => useAlignStore.getState().close(),
});
