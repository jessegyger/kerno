/**
 * Loft tool session: an ordered list of profiles, end conditions, options, operation.
 * Clicking a sketch region or a flat body face adds it to the end of the list; clicking it
 * again takes it out. Order is the loft order and can be changed in the bar.
 * The preview is the real command on a throw-away branch, so it matches the commit.
 */
import { create } from 'zustand';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import type { FeatureNode } from '../core/document/types';
import type { TopoRef } from '../core/naming/topoRef';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { type PickedFace, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { documentLoops, interiorPoint, loopLineKey, pointInRegion, type SketchLoop } from '../sketch/loops';
import { findSketch } from '../sketch/model';
import { useSketchStore } from '../sketch/store';
import { type ExpressionInput, asExprString } from '../core/expressions/parameters';
import { isParametricExpr } from '../sketch/model';
import { lastSolidBodyId } from './extrude';
import {
  type LoftEndCondition,
  type LoftInput,
  type LoftOperation,
  type LoftSectionInput,
  type LoftTransition,
  loftFeatureParams,
  loftInputProblem,
  loftSectionRefKey,
  storedLoftSections,
} from './loft';
import { loftPreviewDocument } from './loftPreview';

export type LoftPick =
  | {
      kind: 'profile';
      /** Region key in the viewport. Used to highlight and to toggle. */
      key: string;
      label: string;
      section: Extract<LoftSectionInput, { kind: 'profile' }>;
      twist: string;
      twistTyped: boolean;
    }
  | { kind: 'face'; label: string; face: PickedFace; twist: string; twistTyped: boolean };

interface LoftSession {
  active: boolean;
  editingId: string | null;
  sections: LoftPick[];
  activeSectionIndex: number | null;
  start: LoftEndCondition;
  end: LoftEndCondition;
  closed: boolean;
  transition: LoftTransition;
  operation: LoftOperation;
  operationLocked: boolean;
  error: string | null;

  open: () => void;
  close: () => void;
  edit: (feature: FeatureNode) => void;
  toggleProfile: (loop: SketchLoop) => void;
  toggleFace: (face: PickedFace) => void;
  removeSection: (index: number) => void;
  moveSection: (index: number, delta: -1 | 1) => void;
  clearSections: () => void;
  setActiveSection: (index: number | null) => void;
  armTwist: (index: number) => void;
  setTwist: (index: number, value: string, source?: 'drag' | 'type' | 'snap') => void;
  setStart: (value: LoftEndCondition) => void;
  setEnd: (value: LoftEndCondition) => void;
  setClosed: (value: boolean) => void;
  setTransition: (value: LoftTransition) => void;
  setOperation: (value: LoftOperation) => void;
  /** The command params the bar describes right now. */
  input: () => LoftInput;
  syncPreview: () => void;
  commit: () => void;
}

const idle = {
  active: false,
  editingId: null,
  sections: [] as LoftPick[],
  activeSectionIndex: null as number | null,
  start: 'free' as LoftEndCondition,
  end: 'free' as LoftEndCondition,
  closed: false,
  transition: 'smooth' as LoftTransition,
  operation: 'new' as LoftOperation,
  operationLocked: false,
  error: null,
};

function cleanTwist(raw: ExpressionInput | undefined): string {
  if (raw === undefined) return '0';
  const text = asExprString(raw).replace(/\s*deg\s*$/i, '').trim();
  return text || '0';
}

function storedTwist(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed || trimmed === '0' || trimmed === '-0') return undefined;
  if (isParametricExpr(trimmed) || /\b(deg|rad|turn|grad)\b/i.test(trimmed)) return trimmed;
  return `${trimmed} deg`;
}

function profileLabel(loop: Pick<SketchLoop, 'sketchId'>): string {
  const doc = useDocumentStore.getState().document;
  return findSketch(doc, loop.sketchId)?.sketch.name ?? 'Profile';
}

function profilePick(loop: SketchLoop, twist = '0'): LoftPick {
  return {
    kind: 'profile',
    key: loop.key,
    label: profileLabel(loop),
    section: {
      kind: 'profile',
      sketch: loop.sketchId,
      ...(loop.sketchIds.length > 1 ? { sketches: [...loop.sketchIds] } : {}),
      lines: [...loop.lineIds],
      plane: loop.plane,
      ...(loop.placement ? { placement: loop.placement } : {}),
      at: interiorPoint(loop),
    },
    twist,
    twistTyped: false,
  };
}

function sameFace(a: PickedFace, b: PickedFace): boolean {
  if (a.bodyId !== b.bodyId) return false;
  if (a.pickToken && b.pickToken) return a.pickToken === b.pickToken;
  if (a.faceName && b.faceName) return a.faceName === b.faceName;
  return Math.hypot(a.origin[0] - b.origin[0], a.origin[1] - b.origin[1], a.origin[2] - b.origin[2]) < 1e-4;
}

/** Ends that the current list cannot have go back to Free, so the bar never offers a dead option. */
function normalized(state: Pick<LoftSession, 'sections' | 'start' | 'end' | 'closed' | 'transition'>) {
  const first = state.sections[0];
  const last = state.sections[state.sections.length - 1];
  const closed = state.closed && state.sections.length >= 3;
  const ruled = state.transition === 'ruled';
  const fixEnd = (value: LoftEndCondition, pick: LoftPick | undefined): LoftEndCondition => {
    if (closed || ruled) return 'free';
    if (value === 'tangent' && pick?.kind !== 'face') return 'free';
    return value;
  };
  return { closed, start: fixEnd(state.start, first), end: fixEnd(state.end, last) };
}

/** Which end conditions an end can have. The bar shows exactly these. */
export function loftEndChoices(
  pick: Pick<LoftPick, 'kind'> | undefined,
  closed: boolean,
  transition: LoftTransition,
): LoftEndCondition[] {
  if (closed || transition === 'ruled') return ['free'];
  return pick?.kind === 'face' ? ['free', 'direction', 'tangent'] : ['free', 'direction'];
}

function highlight(sections: LoftPick[]) {
  const selection = useSelectionStore.getState();
  selection.setRegions(sections.flatMap((item) => (item.kind === 'profile' ? [item.key] : [])));
  selection.setFace(null);
  for (const item of sections) if (item.kind === 'face') selection.clickFace(item.face, true);
}

function inferOperation(sections: LoftPick[]): LoftOperation {
  const hasBody = !!lastSolidBodyId(useDocumentStore.getState().document);
  return hasBody && sections.some((item) => item.kind === 'face') ? 'join' : 'new';
}

function faceFromSection(feature: FeatureNode, index: number, section: { body: string; face: string; origin?: [number, number, number]; normal?: [number, number, number] }): PickedFace {
  const stored = feature.refs[loftSectionRefKey(index)];
  const ref = stored && !Array.isArray(stored) && stored.kind === 'topo' ? (stored as TopoRef) : undefined;
  const frame = ref?.signature.frame;
  return {
    bodyId: section.body,
    faceName: section.face,
    origin: section.origin ?? ref?.signature.centroid ?? [0, 0, 0],
    normal: section.normal ?? (frame && frame.length >= 9 ? [frame[6], frame[7], frame[8]] : [0, 0, 1]),
    ...(ref ? { ref } : {}),
  };
}

export const useLoftStore = create<LoftSession>((set, get) => {
  const update = (patch: Partial<LoftSession>) => {
    const merged = { ...get(), ...patch };
    const fixed = normalized(merged);
    const activeSectionIndex =
      merged.sections.length === 0
        ? null
        : merged.activeSectionIndex !== null &&
            merged.activeSectionIndex >= 0 &&
            merged.activeSectionIndex < merged.sections.length
          ? merged.activeSectionIndex
          : merged.sections.length - 1;
    set({
      ...patch,
      ...fixed,
      activeSectionIndex,
      operation: merged.operationLocked ? merged.operation : inferOperation(merged.sections),
      error: null,
    });
    if (patch.sections) highlight(get().sections);
    get().syncPreview();
  };

  return {
    ...idle,

    open: () => {
      if (get().editingId) get().close();
      else if (get().active) return;
      activateTool('loft', 'Solid');
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      // Regions already selected become the first profiles, in the order they were picked.
      const doc = useDocumentStore.getState().document;
      const loops = documentLoops(doc);
      const keys = useSelectionStore
        .getState()
        .items.flatMap((item) => (item.kind === 'region' ? [item.key] : []));
      const sections = keys.flatMap((key) => {
        const loop = loops.find((item) => item.key === key);
        return loop ? [profilePick(loop)] : [];
      });
      set({
        ...idle,
        active: true,
        sections,
        activeSectionIndex: sections.length > 0 ? sections.length - 1 : null,
        operation: inferOperation(sections),
      });
      highlight(sections);
      get().syncPreview();
    },

    close: () => {
      const editing = get().editingId;
      deactivateTool('loft');
      if (editing) resumeFeatureTip();
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      set({ ...idle });
      useSelectionStore.getState().clearRegions();
      useSelectionStore.getState().setFace(null);
    },

    edit: (feature) => {
      activateTool('loft', 'Solid');
      set({ ...idle, editingId: feature.id });
      const { atTip, held } = beginFeatureEditHold(feature.id);
      if (!rollBeforeFeature(feature.id)) {
        useKernelStore.getState().clearPreview();
        deactivateTool('loft');
        set({ ...idle });
        resumeFeatureTip();
        return;
      }
      const doc = useDocumentStore.getState().document;
      const loops = documentLoops(doc, true);
      const sections: LoftPick[] = [];
      storedLoftSections(feature).forEach((section, index) => {
        const twist = cleanTwist(section.twist);
        if (section.kind === 'face') {
          sections.push({
            kind: 'face',
            label: 'Face',
            face: faceFromSection(feature, index, section),
            twist,
            twistTyped: false,
          });
          return;
        }
        const want = loopLineKey(section.lines);
        const matches = loops.filter(
          (loop) =>
            (loop.sketchId === section.sketch || loop.sketchIds.includes(section.sketch)) &&
            loopLineKey(loop.lineIds) === want,
        );
        const inside = section.at ? matches.filter((loop) => pointInRegion(section.at!, loop)) : [];
        const loop = inside[0] ?? matches[0];
        if (loop) sections.push(profilePick(loop, twist));
      });
      const start = (feature.params.start as LoftEndCondition) ?? 'free';
      const end = (feature.params.end as LoftEndCondition) ?? 'free';
      const raw = feature.params.operation;
      set({
        ...idle,
        active: true,
        editingId: feature.id,
        sections,
        activeSectionIndex: sections.length > 0 ? sections.length - 1 : null,
        start: start === 'direction' || start === 'tangent' ? start : 'free',
        end: end === 'direction' || end === 'tangent' ? end : 'free',
        closed: feature.params.closed === true,
        transition: feature.params.transition === 'ruled' ? 'ruled' : 'smooth',
        operation: raw === 'join' || raw === 'cut' || raw === 'intersect' ? raw : 'new',
        operationLocked: true,
      });
      highlight(sections);
      if (!(held && atTip)) get().syncPreview();
    },

    toggleProfile: (loop) => {
      const sections = get().sections;
      const at = sections.findIndex((item) => item.kind === 'profile' && item.key === loop.key);
      if (at >= 0) {
        update({ sections: sections.filter((_, i) => i !== at) });
      } else {
        const next = [...sections, profilePick(loop)];
        update({ sections: next, activeSectionIndex: next.length - 1 });
      }
    },

    toggleFace: (face) => {
      const sections = get().sections;
      const at = sections.findIndex((item) => item.kind === 'face' && sameFace(item.face, face));
      if (at >= 0) {
        update({ sections: sections.filter((_, i) => i !== at) });
      } else {
        const next: LoftPick[] = [
          ...sections,
          { kind: 'face', label: 'Face', face, twist: '0', twistTyped: false },
        ];
        update({ sections: next, activeSectionIndex: next.length - 1 });
      }
    },

    removeSection: (index) => update({ sections: get().sections.filter((_, i) => i !== index) }),

    moveSection: (index, delta) => {
      const sections = get().sections.slice();
      const to = index + delta;
      if (index < 0 || index >= sections.length || to < 0 || to >= sections.length) return;
      [sections[index], sections[to]] = [sections[to], sections[index]];
      const curActive = get().activeSectionIndex;
      const nextActive = curActive === index ? to : curActive === to ? index : curActive;
      update({ sections, activeSectionIndex: nextActive });
    },

    clearSections: () => update({ sections: [], activeSectionIndex: null }),

    setActiveSection: (index) =>
      set((s) => ({
        activeSectionIndex:
          index !== null && index >= 0 && index < s.sections.length ? index : null,
      })),

    armTwist: (index) =>
      set((s) => ({
        sections: s.sections.map((item, i) => (i === index ? { ...item, twistTyped: false } : item)),
      })),

    setTwist: (index, value, source = 'drag') => {
      const sections = get().sections;
      const item = sections[index];
      if (!item) return;
      if (source === 'drag' && item.twistTyped) return;
      const next = sections.map((entry, i) =>
        i === index ? { ...entry, twist: value, twistTyped: source === 'type' } : entry,
      );
      update({ sections: next, activeSectionIndex: index });
    },
    setStart: (start) => update({ start }),
    setEnd: (end) => update({ end }),
    setClosed: (closed) => update({ closed }),
    setTransition: (transition) => update({ transition }),
    setOperation: (operation) => update({ operation, operationLocked: true }),

    input: () => {
      const state = get();
      return {
        sections: state.sections.map((item): LoftSectionInput => {
          const twist = storedTwist(item.twist);
          return item.kind === 'profile'
            ? { ...item.section, ...(twist ? { twist } : {}) }
            : {
                kind: 'face',
                body: item.face.bodyId,
                face: item.face.faceName,
                origin: item.face.origin,
                normal: item.face.normal,
                ...(item.face.ref ? { faceRef: item.face.ref } : {}),
                ...(twist ? { twist } : {}),
              };
        }),
        start: state.start,
        end: state.end,
        closed: state.closed,
        transition: state.transition,
        operation: state.operation,
      };
    },

    syncPreview: () => {
      const state = get();
      const kernel = useKernelStore.getState();
      if (!state.active || state.sections.length < 2) {
        if (!kernel.previewCommitHeld) kernel.clearPreview();
        return;
      }
      const input = state.input();
      const problem = loftInputProblem(input);
      if (problem) {
        set({ error: problem });
        if (!kernel.previewCommitHeld) kernel.clearPreview();
        return;
      }
      try {
        kernel.regeneratePreview(loftPreviewDocument(useDocumentStore.getState().document, input));
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        if (!kernel.previewCommitHeld) kernel.clearPreview();
      }
    },

    commit: () => {
      const state = get();
      if (state.sections.length < 2) {
        set({ error: 'Pick at least two profiles: sketch regions or flat body faces.' });
        return;
      }
      const input = state.input();
      const doc = useDocumentStore.getState().document;
      let cmd;
      try {
        if (state.editingId) {
          const existing = doc.features.find((f) => f.id === state.editingId);
          const existingBody = typeof existing?.params.body === 'string' ? existing.params.body : undefined;
          const { params, refs } = loftFeatureParams(doc, input, existingBody);
          cmd = {
            type: 'feature.update' as const,
            version: 1,
            params: { id: state.editingId, params, refs },
            meta: { source: 'ui' as const, label: 'Edit Loft' },
          };
        } else {
          loftFeatureParams(doc, input);
          cmd = {
            type: 'solid.loft' as const,
            version: 1,
            params: input as unknown as Record<string, unknown>,
            meta: { source: 'ui' as const, label: 'Loft' },
          };
        }
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      const editingId = state.editingId;
      runAcceptedCommand(
        cmd,
        () => {
          const kernel = useKernelStore.getState();
          if (kernel.previewSolids?.length) kernel.holdPreview();
          else kernel.clearPreview();
          try {
            useDocumentStore.getState().dispatch(cmd);
          } catch (err) {
            useKernelStore.setState({ previewCommitHeld: false });
            set({ error: err instanceof Error ? err.message : String(err) });
            return;
          }
          if (useSketchStore.getState().mode === 'sketch') useSketchStore.getState().finishSketch();
          useSelectionStore.getState().clear();
          deactivateTool('loft');
          set({ ...idle });
          if (editingId) resumeFeatureTip();
        },
        (message) => set({ error: message }),
      );
    },
  };
});

registerToolSession({
  id: 'loft',
  section: 'Solid',
  isActive: () => useLoftStore.getState().active,
  close: () => useLoftStore.getState().close(),
});
