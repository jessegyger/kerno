import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import type { SectionAnalysis } from '../core/document/types';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import { pickedFaceOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { formatSketchMm } from '../sketch/snaps';
import { PLANE_FRAME } from '../viewport/planes';
import { isPlanarFace } from '../viewport/facePullMesh';

export interface SectionHoveredFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  origin: [number, number, number];
  normal: [number, number, number];
}

export function parseSectionOffsetMm(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || trimmed === '+' || trimmed === '.') return 0;
  try {
    const doc = useDocumentStore.getState().document;
    const val = lengthMm(trimmed, parameterContext(doc));
    if (Number.isFinite(val)) return val;
  } catch {
    // Fallback to raw float parsing while typing
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : 0;
}

interface SectionAnalysisSession {
  active: boolean;
  editingId: string | null;
  origin: [number, number, number] | null;
  normal: [number, number, number] | null;
  offset: string;
  offsetTyped: boolean;
  flipped: boolean;
  /** True when the plane origin is the point the user clicked, so the drag arrow stays there. */
  arrowAtClick: boolean;
  hoveredFace: SectionHoveredFace | null;
  hoveredConstructionId: string | null;
  hoveredDatum: 'xy' | 'xz' | 'yz' | null;
  error: string | null;

  open: () => void;
  edit: (analysis: SectionAnalysis) => void;
  close: () => void;
  setPlane: (
    origin: [number, number, number],
    normal: [number, number, number],
    options?: { atClick?: boolean },
  ) => void;
  setWorldPlane: (plane: 'xy' | 'xz' | 'yz') => void;
  moveArrowAnchor: (pointOnCutPlane: [number, number, number]) => void;
  setOffset: (offset: string, source?: 'drag' | 'type' | 'snap') => void;
  armOffset: () => void;
  flip: () => void;
  setHoveredFace: (face: SectionHoveredFace | null) => void;
  setHoveredConstructionId: (id: string | null) => void;
  setHoveredDatum: (plane: 'xy' | 'xz' | 'yz' | null) => void;
  commit: () => void;
}

function resetState() {
  return {
    active: false,
    editingId: null as string | null,
    origin: null as [number, number, number] | null,
    normal: null as [number, number, number] | null,
    offset: '0',
    offsetTyped: false,
    flipped: false,
    arrowAtClick: false,
    hoveredFace: null as SectionHoveredFace | null,
    hoveredConstructionId: null as string | null,
    hoveredDatum: null as 'xy' | 'xz' | 'yz' | null,
    error: null as string | null,
  };
}

function initialFaceFromSelection(): {
  origin: [number, number, number];
  normal: [number, number, number];
} | null {
  const picked = pickedFaceOf(useSelectionStore.getState().items);
  if (!picked) return null;
  const solids = useKernelStore.getState().solids;
  const solid = solids.find((s) => s.bodyId === picked.bodyId);
  const face = solid?.faces.find((f) =>
    picked.pickToken && f.pickToken
      ? f.pickToken === picked.pickToken
      : f.faceName === picked.faceName,
  );
  if (face && !isPlanarFace(face)) return null;
  return {
    origin: [...picked.origin] as [number, number, number],
    normal: [...picked.normal] as [number, number, number],
  };
}

export const useSectionAnalysisStore = create<SectionAnalysisSession>((set, get) => ({
  ...resetState(),

  open: () => {
    if (get().editingId) {
      get().close();
    } else if (get().active) {
      return;
    }
    activateTool('sectionAnalysis', 'Construction');
    const prePicked = initialFaceFromSelection();
    set({
      ...resetState(),
      active: true,
      origin: prePicked?.origin ?? null,
      normal: prePicked?.normal ?? null,
      arrowAtClick: prePicked != null,
    });
  },

  edit: (analysis) => {
    activateTool('sectionAnalysis', 'Construction');
    set({
      ...resetState(),
      active: true,
      editingId: analysis.id,
      origin: [...analysis.origin] as [number, number, number],
      normal: [...analysis.normal] as [number, number, number],
      offset: formatSketchMm(analysis.offset),
      offsetTyped: false,
      flipped: analysis.flipped,
      arrowAtClick: true,
    });
  },

  close: () => {
    deactivateTool('sectionAnalysis');
    set(resetState());
  },

  setPlane: (origin, normal, options) => {
    const len = Math.hypot(normal[0], normal[1], normal[2]) || 1;
    set({
      origin: [...origin] as [number, number, number],
      normal: [normal[0] / len, normal[1] / len, normal[2] / len],
      offset: '0',
      offsetTyped: false,
      flipped: false,
      arrowAtClick: options?.atClick === true,
      hoveredDatum: null,
      error: null,
    });
  },

  setWorldPlane: (plane) => {
    const n = PLANE_FRAME[plane].normal;
    set({
      origin: [0, 0, 0],
      normal: [n.x, n.y, n.z],
      offset: '0',
      offsetTyped: false,
      flipped: false,
      arrowAtClick: false,
      hoveredDatum: null,
      error: null,
    });
  },

  moveArrowAnchor: (pointOnCutPlane) => {
    const state = get();
    if (!state.normal) return;
    const len = Math.hypot(state.normal[0], state.normal[1], state.normal[2]) || 1;
    const nx = state.normal[0] / len;
    const ny = state.normal[1] / len;
    const nz = state.normal[2] / len;
    const offsetMm = parseSectionOffsetMm(state.offset);
    set({
      origin: [
        pointOnCutPlane[0] - nx * offsetMm,
        pointOnCutPlane[1] - ny * offsetMm,
        pointOnCutPlane[2] - nz * offsetMm,
      ],
      arrowAtClick: true,
      error: null,
    });
  },

  setOffset: (offset, source = 'drag') => {
    if (source === 'drag' && get().offsetTyped) return;
    set({ offset, offsetTyped: source === 'type', error: null });
  },

  armOffset: () => set({ offsetTyped: false }),

  flip: () => set((state) => ({ flipped: !state.flipped, error: null })),

  setHoveredFace: (hoveredFace) => {
    const prev = get().hoveredFace;
    if (
      prev?.bodyId === hoveredFace?.bodyId &&
      prev?.faceName === hoveredFace?.faceName &&
      prev?.pickToken === hoveredFace?.pickToken
    ) {
      return;
    }
    set({ hoveredFace });
  },

  setHoveredConstructionId: (hoveredConstructionId) => {
    if (get().hoveredConstructionId === hoveredConstructionId) return;
    set({ hoveredConstructionId });
  },

  setHoveredDatum: (hoveredDatum) => {
    if (get().hoveredDatum === hoveredDatum) return;
    set({ hoveredDatum });
  },

  commit: () => {
    const state = get();
    if (!state.origin || !state.normal) {
      set({ error: 'Select a planar face or plane to cut.' });
      return;
    }
    let offsetMm = 0;
    try {
      const doc = useDocumentStore.getState().document;
      offsetMm = lengthMm(state.offset.trim() || '0', parameterContext(doc));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (!Number.isFinite(offsetMm)) {
      set({ error: 'Invalid offset distance.' });
      return;
    }

    const { editingId, origin, normal, flipped } = state;
    deactivateTool('sectionAnalysis');
    set(resetState());
    useSelectionStore.getState().clear();

    if (editingId) {
      useDocumentStore.getState().dispatch({
        type: 'analysis.section.update',
        version: 1,
        params: {
          id: editingId,
          origin,
          normal,
          offset: offsetMm,
          flipped,
          visible: true,
        },
        meta: { source: 'ui', label: 'Edit Section Analysis' },
      });
    } else {
      useDocumentStore.getState().dispatch({
        type: 'analysis.section.create',
        version: 1,
        params: {
          origin,
          normal,
          offset: offsetMm,
          flipped,
          visible: true,
        },
        meta: { source: 'ui', label: 'Section Analysis' },
      });
    }
  },
}));

registerToolSession({
  id: 'sectionAnalysis',
  section: 'Construction',
  isActive: () =>
    useSectionAnalysisStore.getState().active || !!useSectionAnalysisStore.getState().editingId,
  close: () => useSectionAnalysisStore.getState().close(),
});
