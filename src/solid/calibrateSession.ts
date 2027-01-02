import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import {
  bodyIdsOf,
  featureIdOf,
  selectedCanvasOf,
  selectedSvgGroupOf,
  useSelectionStore,
} from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { readSketch } from '../sketch/model';
import {
  computeCalibrationFactor,
  formatCalibrateMm,
  scaleCanvasAroundPoint,
  scaleSvgGroupAroundPoint,
  type Vec2,
  type Vec3,
} from './calibrateMath';

export type CalibrateTarget =
  | { kind: 'canvas'; sketchId: string; canvasId: string; label: string }
  | { kind: 'svgGroup'; sketchId: string; groupId: string; label: string }
  | { kind: 'sketch'; sketchId: string; label: string }
  | { kind: 'body'; bodyId: string; label: string };

export interface CalibratePoint {
  world: Vec3;
  uv?: Vec2;
  snapped?: string;
}

interface CalibrateState {
  active: boolean;
  target: CalibrateTarget | null;
  point1: CalibratePoint | null;
  point2: CalibratePoint | null;
  hoverPoint: CalibratePoint | null;
  distanceText: string;
  error: string | null;
  open: (initialTarget?: CalibrateTarget | null) => void;
  setTarget: (target: CalibrateTarget | null) => void;
  pickPoint: (pt: CalibratePoint) => void;
  clearPoint: (which: 1 | 2) => void;
  setHoverPoint: (pt: CalibratePoint | null) => void;
  setDistanceText: (text: string) => void;
  commit: () => boolean;
  close: () => void;
}

function inferTargetFromSelection(): CalibrateTarget | null {
  const doc = useDocumentStore.getState().document;
  const items = useSelectionStore.getState().items;

  const canvasSel = selectedCanvasOf(items);
  if (canvasSel) {
    const feat = doc.features.find((f) => f.id === canvasSel.sketchId && f.type === 'sketch');
    const sk = feat ? readSketch(feat) : null;
    const canvas = sk?.canvases?.find((c) => c.id === canvasSel.canvasId);
    if (canvas) {
      return { kind: 'canvas', sketchId: canvasSel.sketchId, canvasId: canvas.id, label: canvas.name };
    }
  }

  const svgSel = selectedSvgGroupOf(items);
  if (svgSel) {
    const feat = doc.features.find((f) => f.id === svgSel.sketchId && f.type === 'sketch');
    const sk = feat ? readSketch(feat) : null;
    const group = sk?.svgs?.find((g) => g.id === svgSel.groupId);
    if (group) {
      return { kind: 'svgGroup', sketchId: svgSel.sketchId, groupId: group.id, label: group.name };
    }
  }

  const bodyIds = bodyIdsOf(items);
  if (bodyIds.length > 0) {
    const bodyId = bodyIds[0]!;
    const label = doc.bodies[bodyId]?.name || bodyId;
    return { kind: 'body', bodyId, label };
  }

  const featId = featureIdOf(items);
  if (featId) {
    const feat = doc.features.find((f) => f.id === featId && f.type === 'sketch');
    if (feat) {
      return { kind: 'sketch', sketchId: feat.id, label: feat.name };
    }
  }

  return null;
}

export const useCalibrateStore = create<CalibrateState>((set, get) => ({
  active: false,
  target: null,
  point1: null,
  point2: null,
  hoverPoint: null,
  distanceText: '',
  error: null,

  open: (initialTarget) => {
    activateTool('calibrate');
    const resolved = initialTarget !== undefined ? initialTarget : inferTargetFromSelection();
    set({
      active: true,
      target: resolved,
      point1: null,
      point2: null,
      hoverPoint: null,
      distanceText: '',
      error: null,
    });
  },

  setTarget: (target) => {
    set({
      target,
      point1: null,
      point2: null,
      hoverPoint: null,
      distanceText: '',
      error: null,
    });
  },

  pickPoint: (pt) => {
    const state = get();
    if (!state.active || !state.target) return;
    if (!state.point1) {
      set({ point1: pt, error: null });
      return;
    }
    const dist = Math.hypot(
      pt.world[0] - state.point1.world[0],
      pt.world[1] - state.point1.world[1],
      pt.world[2] - state.point1.world[2],
    );
    if (dist <= 1e-4) {
      set({ error: 'Pick a second point that is distinct from Point 1.' });
      return;
    }
    set({
      point2: pt,
      distanceText: formatCalibrateMm(dist),
      error: null,
    });
  },

  clearPoint: (which) => {
    if (which === 1) {
      set({ point1: null, point2: null, distanceText: '', error: null });
    } else {
      set({ point2: null, distanceText: '', error: null });
    }
  },

  setHoverPoint: (hoverPoint) => set({ hoverPoint }),

  setDistanceText: (distanceText) => set({ distanceText, error: null }),

  commit: () => {
    const state = get();
    if (!state.active) return false;
    if (!state.target) {
      set({ error: 'Select an image, SVG, sketch, or body to calibrate.' });
      return false;
    }
    if (!state.point1 || !state.point2) {
      set({ error: 'Pick two points on the target first.' });
      return false;
    }

    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    let targetMm: number;
    try {
      const trimmed = state.distanceText.trim();
      if (!trimmed) throw new Error('Enter a target distance.');
      targetMm = lengthMm(trimmed, ctx);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Invalid distance expression.' });
      return false;
    }

    const calc = computeCalibrationFactor(state.point1.world, state.point2.world, targetMm);
    if (!calc) {
      set({ error: 'Target distance must be greater than 0.' });
      return false;
    }

    try {
      const target = state.target;
      if (target.kind === 'canvas') {
        const feat = doc.features.find((f) => f.id === target.sketchId && f.type === 'sketch');
        const sk = feat ? readSketch(feat) : null;
        const canvas = sk?.canvases?.find((c) => c.id === target.canvasId);
        if (!canvas) throw new Error('Reference image no longer exists.');
        const anchorUv = state.point1.uv ?? canvas.center;
        const patch = scaleCanvasAroundPoint(canvas, anchorUv, calc.factor);
        useDocumentStore.getState().dispatch({
          type: 'sketch.updateCanvas',
          version: 1,
          params: {
            sketch: target.sketchId,
            canvasId: canvas.id,
            patch,
          },
          meta: { source: 'ui', label: `Calibrate ${canvas.name}` },
        });
      } else if (target.kind === 'svgGroup') {
        const feat = doc.features.find((f) => f.id === target.sketchId && f.type === 'sketch');
        const sk = feat ? readSketch(feat) : null;
        const group = sk?.svgs?.find((g) => g.id === target.groupId);
        if (!group) throw new Error('SVG placement no longer exists.');
        const anchorUv = state.point1.uv ?? group.center;
        const patch = scaleSvgGroupAroundPoint(group, anchorUv, calc.factor);
        useDocumentStore.getState().dispatch({
          type: 'sketch.updateSvgGroup',
          version: 1,
          params: {
            sketch: target.sketchId,
            groupId: group.id,
            patch,
          },
          meta: { source: 'ui', label: `Calibrate ${group.name}` },
        });
      } else if (target.kind === 'sketch') {
        const anchorUv = state.point1.uv ?? ([0, 0] as Vec2);
        useDocumentStore.getState().dispatch({
          type: 'sketch.scaleSketch',
          version: 1,
          params: {
            sketch: target.sketchId,
            factor: calc.factor,
            anchor: anchorUv,
          },
          meta: { source: 'ui', label: `Calibrate ${target.label}` },
        });
      } else if (target.kind === 'body') {
        useDocumentStore.getState().dispatch({
          type: 'solid.scale',
          version: 1,
          params: {
            bodies: [target.bodyId],
            mode: 'uniform',
            factor: String(Math.round(calc.factor * 1e6) / 1e6),
            anchor: 'point',
            point: state.point1.world,
          },
          meta: { source: 'ui', label: `Calibrate ${target.label}` },
        });
      }
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return false;
    }

    deactivateTool('calibrate');
    set({
      active: false,
      target: null,
      point1: null,
      point2: null,
      hoverPoint: null,
      distanceText: '',
      error: null,
    });
    return true;
  },

  close: () => {
    deactivateTool('calibrate');
    set({
      active: false,
      target: null,
      point1: null,
      point2: null,
      hoverPoint: null,
      distanceText: '',
      error: null,
    });
  },
}));

registerToolSession({
  id: 'calibrate',
  section: 'Solid',
  isActive: () => useCalibrateStore.getState().active,
  close: () => useCalibrateStore.getState().close(),
});
