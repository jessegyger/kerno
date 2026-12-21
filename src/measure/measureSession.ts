import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { useSelectionStore, type SelectionItem } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import {
  resolveSketchCurveToMeasure,
  resolveSolidEdgeToMeasure,
  resolveSolidFaceToMeasure,
} from './measureEntities';
import {
  measurePair,
  measureSingle,
  type MeasureEntity,
  type MeasureMetric,
  type MeasureResult,
} from './measureMath';
import {
  classifyFdmFit,
  formatCountRatio,
  isAlignedWithPrintUp,
  resolveToolPrintContext,
} from '../print/printToolMath';

interface MeasureSession {
  active: boolean;
  selections: MeasureEntity[];
  hovered: MeasureEntity | null;
  result: MeasureResult | null;
  copiedHint: string | null;

  open: () => void;
  close: () => void;
  pickEntity: (entity: MeasureEntity) => void;
  removeSelection: (index: 0 | 1) => void;
  clearSelections: () => void;
  setHovered: (entity: MeasureEntity | null) => void;
  refreshResult: () => void;
  copyValue: (value: string, label?: string) => void;
}

let copiedTimer: ReturnType<typeof setTimeout> | null = null;

function enrichMeasureResultWithPrintInfo(
  selections: MeasureEntity[],
  base: MeasureResult,
): MeasureResult {
  const doc = useDocumentStore.getState().document;
  const bodyId = selections[0]?.bodyId ?? selections[1]?.bodyId ?? null;
  const ctx = resolveToolPrintContext(doc, bodyId);
  if (!ctx) return base;

  const extra: MeasureMetric[] = [];
  const linearVis = base.visuals.find((v) => v.kind === 'linear');
  if (linearVis) {
    const dx = linearVis.p2[0] - linearVis.p1[0];
    const dy = linearVis.p2[1] - linearVis.p1[1];
    const dz = linearVis.p2[2] - linearVis.p1[2];
    const distMm = Math.hypot(dx, dy, dz);
    if (distMm > 1e-4 && isAlignedWithPrintUp([dx, dy, dz], ctx.upAxis)) {
      const countStr = formatCountRatio(distMm / ctx.layerHeightMm);
      extra.push({
        label: 'Layers',
        value: `${countStr} L`,
        copyValue: countStr,
      });
    }
    if (
      selections.length === 2 &&
      selections[0]?.bodyId &&
      selections[1]?.bodyId &&
      selections[0].bodyId !== selections[1].bodyId
    ) {
      const fit = classifyFdmFit(distMm, ctx.profile);
      if (fit) {
        extra.push({
          label: 'FDM Fit',
          value: fit,
          copyValue: fit,
        });
      }
    }
  } else if (
    selections.length === 1 &&
    selections[0]?.kind === 'face' &&
    selections[0].surfaceType === 'cylinder' &&
    typeof selections[0].height === 'number' &&
    selections[0].height > 1e-4 &&
    selections[0].axisDir &&
    isAlignedWithPrintUp(selections[0].axisDir, ctx.upAxis)
  ) {
    const countStr = formatCountRatio(selections[0].height / ctx.layerHeightMm);
    extra.push({
      label: 'Layers',
      value: `${countStr} L`,
      copyValue: countStr,
    });
  }

  if (extra.length === 0) return base;
  return {
    ...base,
    metrics: [...base.metrics, ...extra],
  };
}

function computeResult(selections: MeasureEntity[]): MeasureResult | null {
  if (selections.length === 0) return null;
  const base = selections.length === 1 ? measureSingle(selections[0]) : measurePair(selections[0], selections[1]);
  return enrichMeasureResultWithPrintInfo(selections, base);
}

function resolvePreselectedEntities(items: SelectionItem[]): MeasureEntity[] {
  const doc = useDocumentStore.getState().document;
  const solids = useKernelStore.getState().solids;
  const out: MeasureEntity[] = [];
  for (const item of items) {
    if (out.length >= 2) break;
    let resolved: MeasureEntity | null = null;
    if (item.kind === 'sketchEntity') {
      resolved = resolveSketchCurveToMeasure(doc, item.sketch, item.entity);
    } else if (item.kind === 'topo') {
      if (item.ref.signature.entity === 'edge') {
        resolved = resolveSolidEdgeToMeasure(doc, solids, item.ref.body, item.ref.name);
      } else if (item.ref.signature.entity === 'face' && item.face) {
        resolved = resolveSolidFaceToMeasure(
          doc,
          solids,
          item.ref.body,
          item.ref.name,
          item.face.pickToken,
          item.face.origin,
          item.face.normal,
        );
      }
    }
    if (resolved && !out.some((e) => e.id === resolved!.id)) {
      out.push(resolved);
    }
  }
  return out;
}

export const useMeasureStore = create<MeasureSession>((set, get) => ({
  active: false,
  selections: [],
  hovered: null,
  result: null,
  copiedHint: null,

  open: () => {
    const wasActive = get().active;
    const preselected = !wasActive
      ? resolvePreselectedEntities(useSelectionStore.getState().items)
      : [];
    activateTool('measure', 'Construction');
    if (preselected.length > 0) {
      useSelectionStore.getState().clear();
    }
    if (wasActive) return;
    set({
      active: true,
      selections: preselected,
      hovered: null,
      result: computeResult(preselected),
      copiedHint: null,
    });
  },

  close: () => {
    if (copiedTimer) {
      clearTimeout(copiedTimer);
      copiedTimer = null;
    }
    deactivateTool('measure');
    set({
      active: false,
      selections: [],
      hovered: null,
      result: null,
      copiedHint: null,
    });
  },

  pickEntity: (entity) => {
    const prev = get().selections;
    let next: MeasureEntity[];
    if (prev.length === 0) {
      next = [entity];
    } else if (prev.length === 1) {
      if (prev[0].id === entity.id) {
        next = [];
      } else {
        next = [prev[0], entity];
      }
    } else {
      if (prev[0].id === entity.id) {
        next = [prev[1]];
      } else if (prev[1].id === entity.id) {
        next = [prev[0]];
      } else {
        next = [entity];
      }
    }
    set({
      selections: next,
      result: computeResult(next),
    });
  },

  removeSelection: (index) => {
    const prev = get().selections;
    const next = prev.filter((_, idx) => idx !== index);
    set({
      selections: next,
      result: computeResult(next),
    });
  },

  clearSelections: () => {
    set({
      selections: [],
      result: null,
    });
  },

  setHovered: (hovered) => {
    const prev = get().hovered;
    if (prev?.id === hovered?.id) return;
    set({ hovered });
  },

  refreshResult: () => {
    const selections = get().selections;
    if (selections.length === 0) return;
    set({ result: computeResult(selections) });
  },

  copyValue: (value, label) => {
    try {
      void navigator.clipboard?.writeText(value);
    } catch {
      // Clipboard may be unavailable in headless tests
    }
    if (copiedTimer) clearTimeout(copiedTimer);
    set({ copiedHint: label ? `Copied ${label}: ${value}` : `Copied ${value}` });
    copiedTimer = setTimeout(() => {
      copiedTimer = null;
      set({ copiedHint: null });
    }, 1500);
  },
}));

registerToolSession({
  id: 'measure',
  section: 'Construction',
  isActive: () => useMeasureStore.getState().active,
  close: () => useMeasureStore.getState().close(),
});
