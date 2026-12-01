import { create } from 'zustand';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import type { FeatureNode } from '../core/document/types';
import { useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { requestDragFocus } from '../ui/dragInput';
import type { PipePathSpec } from './pipe';
import { clearHeldPrimitivePreview, holdPrimitivePreview } from './primitivePreviewHold';
import type { PrimitiveOperation } from './sphere';
import type { SweepProfileSpec } from './sweep';
import './sweep';

export type SweepPick = 'profile' | 'path';

export interface SweepState {
  active: boolean;
  editingId: string | null;
  pick: SweepPick;
  profile: SweepProfileSpec | null;
  path: PipePathSpec | null;
  hoverPath: PipePathSpec | null;
  distance: string;
  twist: string;
  taperAngle: string;
  operation: PrimitiveOperation;
  bodyId: string | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setPick: (pick: SweepPick) => void;
  setProfile: (profile: SweepProfileSpec | null) => void;
  setPath: (path: PipePathSpec | null) => void;
  setHoverPath: (hover: PipePathSpec | null) => void;
  setDistance: (value: string, source?: 'type' | 'drag') => void;
  setTwist: (value: string) => void;
  setTaperAngle: (value: string) => void;
  setOperation: (op: PrimitiveOperation) => void;
  commit: () => boolean;
}

export function parseSweepDistance(text: string): number {
  const n = Number.parseFloat(text.trim());
  if (!Number.isFinite(n)) return 1;
  return Math.max(0.01, Math.min(1, n));
}

export function parseSweepTwistDeg(text: string): number {
  const n = Number.parseFloat(text.trim().replace(/°$/, ''));
  return Number.isFinite(n) ? n : 0;
}

export function parseSweepTaperDeg(text: string): number {
  const n = Number.parseFloat(text.trim().replace(/°$/, ''));
  return Number.isFinite(n) ? Math.max(-60, Math.min(60, n)) : 0;
}

export const useSweepStore = create<SweepState>((set, get) => ({
  active: false,
  editingId: null,
  pick: 'profile',
  profile: null,
  path: null,
  hoverPath: null,
  distance: '1',
  twist: '0',
  taperAngle: '0',
  operation: 'new_body',
  bodyId: null,
  error: null,

  open: () => {
    clearHeldPrimitivePreview();
    activateTool('sweep');
    set({
      active: true,
      editingId: null,
      pick: 'profile',
      profile: null,
      path: null,
      hoverPath: null,
      distance: '1',
      twist: '0',
      taperAngle: '0',
      operation: 'new_body',
      bodyId: null,
      error: null,
    });
  },

  edit: (feature) => {
    activateTool('sweep');
    rollBeforeFeature(feature.id);
    const params = feature.params as {
      profile?: SweepProfileSpec;
      path?: PipePathSpec;
      distance?: number;
      twist?: number;
      taperAngle?: number;
      operation?: PrimitiveOperation;
      body?: string;
    };
    set({
      active: true,
      editingId: feature.id,
      pick: params.profile ? 'path' : 'profile',
      profile: params.profile ?? null,
      path: params.path ?? null,
      hoverPath: null,
      distance: String(params.distance ?? 1),
      twist: String(params.twist ?? 0),
      taperAngle: String(params.taperAngle ?? 0),
      operation: params.operation ?? 'new_body',
      bodyId: typeof params.body === 'string' ? params.body : params.profile?.bodyId ?? null,
      error: null,
    });
  },

  close: () => {
    const wasActive = get().active;
    if (get().editingId) resumeFeatureTip();
    useSelectionStore.getState().hoverRegion(null);
    useSelectionStore.getState().clear();
    set({
      active: false,
      editingId: null,
      pick: 'profile',
      profile: null,
      path: null,
      hoverPath: null,
      distance: '1',
      twist: '0',
      taperAngle: '0',
      operation: 'new_body',
      bodyId: null,
      error: null,
    });
    if (wasActive) deactivateTool('sweep');
  },

  setPick: (pick) => set({ pick, hoverPath: null, error: null }),

  setProfile: (profile) => {
    const s = get();
    set({
      profile,
      pick: profile && !s.path ? 'path' : s.pick,
      bodyId: profile?.bodyId ?? s.bodyId,
      error: null,
    });
  },

  setPath: (path) => {
    const s = get();
    set({
      path,
      hoverPath: null,
      bodyId: s.bodyId ?? path?.bodyId ?? null,
      error: null,
    });
    if (path && s.profile) {
      queueMicrotask(() => requestDragFocus('sweep-distance'));
    }
  },

  setHoverPath: (hoverPath) => {
    const cur = get().hoverPath;
    if (cur === hoverPath) return;
    if (
      cur &&
      hoverPath &&
      cur.kind === hoverPath.kind &&
      cur.sketchId === hoverPath.sketchId &&
      cur.edgeName === hoverPath.edgeName &&
      cur.bodyId === hoverPath.bodyId &&
      cur.points.length === hoverPath.points.length
    ) {
      return;
    }
    set({ hoverPath });
  },

  setDistance: (distance) => set({ distance, error: null }),
  setTwist: (twist) => set({ twist, error: null }),
  setTaperAngle: (taperAngle) => set({ taperAngle, error: null }),
  setOperation: (operation) => set({ operation, error: null }),

  commit: () => {
    const s = get();
    if (!s.active) return false;
    if (!s.profile || s.profile.uv.length < 3) {
      set({ error: 'Select a closed sketch profile or planar face first.' });
      return false;
    }
    if (!s.path || s.path.segments.length === 0) {
      set({ error: 'Select a sketch curve or solid edge as the sweep path.' });
      return false;
    }
    const distance = parseSweepDistance(s.distance);
    const twist = parseSweepTwistDeg(s.twist);
    const taperAngle = parseSweepTaperDeg(s.taperAngle);
    const docStore = useDocumentStore.getState();

    if (s.editingId) {
      docStore.dispatch({
        type: 'feature.update',
        version: 1,
        params: {
          id: s.editingId,
          params: {
            profile: s.profile,
            path: s.path,
            distance,
            twist,
            taperAngle,
            operation: s.operation,
            ...(s.bodyId ? { body: s.bodyId } : {}),
          },
        },
        meta: { source: 'ui', label: 'Edit Sweep' },
      });
      resumeFeatureTip();
    } else {
      docStore.dispatch({
        type: 'solid.sweep',
        version: 1,
        params: {
          profile: s.profile,
          path: s.path,
          distance,
          twist,
          taperAngle,
          operation: s.operation,
          ...(s.bodyId ? { body: s.bodyId } : {}),
        },
        meta: { source: 'ui', label: 'Sweep' },
      });
    }

    holdPrimitivePreview('sweep');
    s.close();
    return true;
  },
}));

registerToolSession({
  id: 'sweep',
  section: 'Create',
  isActive: () => useSweepStore.getState().active,
  close: () => useSweepStore.getState().close(),
});
