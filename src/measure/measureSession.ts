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
  type MeasureResult,
} from './measureMath';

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

function computeResult(selections: MeasureEntity[]): MeasureResult | null {
  if (selections.length === 0) return null;
  if (selections.length === 1) return measureSingle(selections[0]);
  return measurePair(selections[0], selections[1]);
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
