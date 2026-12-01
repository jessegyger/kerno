import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { type ExpressionInput, asExprString, lengthMm, parameterContext, toExpression } from '../core/expressions/parameters';
import { FeatureNode, type Ref } from '../core/document/types';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { signatureFromOrigin, topoFaceRef, type TopoRef } from '../core/naming/topoRef';
import { pickedFacesOf, useSelectionStore, type PickedFace } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { lastSolidBodyId } from './extrude';
import './shell';
import type { ShellFaceRef } from './shell';
import { shellPreviewDocument } from './shellPreview';

type Vec3 = [number, number, number];

export interface ShellOpening {
  bodyId: string;
  faceName: string;
  origin: Vec3;
  normal: Vec3;
  ref: ShellFaceRef;
}

export interface ShellAnchor {
  origin: Vec3;
  direction: Vec3;
  travel: number;
}

export type ShellTarget = 'face' | 'body';

interface ShellSession {
  active: boolean;
  editingId: string | null;
  /** Face picks openings. Body shells the solid closed. */
  target: ShellTarget;
  thickness: string;
  thicknessTyped: boolean;
  bodyId: string | null;
  openings: ShellOpening[];
  anchor: ShellAnchor | null;
  /** Body mode hovers the whole solid. Face mode leaves this empty. */
  hoveredBodyId: string | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setTarget: (target: ShellTarget) => void;
  setThickness: (thickness: string, source?: 'drag' | 'type') => void;
  armThickness: () => void;
  toggleOpening: (face: PickedFace) => void;
  selectBody: (bodyId: string) => void;
  setHoveredBody: (bodyId: string | null) => void;
  clearOpenings: () => void;
  commit: () => void;
  syncPreview: () => void;
}

function soleBodyId(): string | null {
  const solids = useKernelStore.getState().solids.filter((solid) => solid.bodyId);
  if (solids.length > 1) return null;
  if (solids.length === 1) return solids[0].bodyId;
  return lastSolidBodyId(useDocumentStore.getState().document);
}

function openingFromFace(face: PickedFace): ShellOpening {
  return {
    bodyId: face.bodyId,
    faceName: face.faceName,
    origin: [face.origin[0], face.origin[1], face.origin[2]],
    normal: [face.normal[0], face.normal[1], face.normal[2]],
    ref: face.ref ?? topoFaceRef(face.bodyId, face.faceName, signatureFromOrigin(face.origin)),
  };
}

function openingFromRef(ref: TopoRef): ShellOpening {
  const frame = ref.signature.frame;
  let normal: Vec3 = [0, 0, 1];
  if (frame.length >= 6) {
    const len = Math.hypot(frame[3], frame[4], frame[5]);
    if (len > 1e-8) normal = [frame[3] / len, frame[4] / len, frame[5] / len];
  }
  return {
    bodyId: ref.body,
    faceName: ref.name,
    origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
    normal,
    ref,
  };
}

function openingsOf(feature: FeatureNode): ShellOpening[] {
  const raw = feature.refs.openings;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.filter((ref): ref is TopoRef => !!ref && ref.kind === 'topo').map(openingFromRef);
}

function lengthText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '0mm';
  if (/[a-z]/i.test(trimmed)) return trimmed;
  return `${trimmed}mm`;
}

function unitOr(v: Vec3, fallback: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-8) return fallback;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function computeAnchor(state: { active: boolean; bodyId: string | null; openings: ShellOpening[]; thickness: string }): ShellAnchor | null {
  if (!state.active || !state.bodyId) return null;
  const opening = state.openings[0];
  let origin: Vec3 = [0, 0, 0];
  let direction: Vec3 = [0, 0, -1];
  if (opening) {
    origin = opening.origin;
    const outward = unitOr(opening.normal, [0, 0, 1]);
    direction = [-outward[0], -outward[1], -outward[2]];
  } else {
    const solid = useKernelStore.getState().solids.find((item) => item.bodyId === state.bodyId);
    const face = solid?.faces.find((item) => item.signature);
    if (face?.signature) {
      origin = [face.signature.centroid[0], face.signature.centroid[1], face.signature.centroid[2]];
      const frame = face.signature.frame;
      if (frame.length >= 6) {
        const outward = unitOr([frame[3], frame[4], frame[5]], [0, 0, 1]);
        direction = [-outward[0], -outward[1], -outward[2]];
      }
    }
  }
  let travel = 0;
  try {
    travel = lengthMm(state.thickness || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    travel = 0;
  }
  return { origin, direction, travel: Math.max(travel, 0) };
}

export const useShellStore = create<ShellSession>((set, get) => ({
  active: false,
  editingId: null,
  target: 'face',
  thickness: '2',
  thicknessTyped: false,
  bodyId: null,
  openings: [],
  anchor: null,
  hoveredBodyId: null,
  error: null,

  open: () => {
    if (get().editingId) get().close();
    else if (get().active) return;
    activateTool('shell', 'Solid');
    const picked = pickedFacesOf(useSelectionStore.getState().items).map(openingFromFace);
    const bodyFromPick = picked[0]?.bodyId ?? null;
    const openings = bodyFromPick ? picked.filter((opening) => opening.bodyId === bodyFromPick) : [];
    const bodyId = bodyFromPick ?? soleBodyId();
    const next = {
      active: true,
      editingId: null as string | null,
      target: 'face' as const,
      thickness: '2',
      thicknessTyped: false,
      bodyId,
      openings,
      error: null as string | null,
    };
    set({ ...next, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  edit: (feature) => {
    if (feature.type !== 'solid.shell') return;
    activateTool('shell', 'Solid');
    const openings = openingsOf(feature);
    const bodyId = typeof feature.params.body === 'string' ? feature.params.body : openings[0]?.bodyId ?? null;
    const target: ShellTarget = openings.length === 0 ? 'body' : 'face';
    const thickness = asExprString((feature.params.thickness as ExpressionInput | undefined) ?? '2');
    set({ active: false, editingId: feature.id });
    if (!rollBeforeFeature(feature.id)) {
      deactivateTool('shell');
      set({ active: false, editingId: null, target: 'face', openings: [], bodyId: null, anchor: null, hoveredBodyId: null, error: null });
      resumeFeatureTip();
      return;
    }
    const next = {
      active: true,
      editingId: feature.id,
      target,
      thickness,
      thicknessTyped: false,
      bodyId,
      openings,
      error: null as string | null,
    };
    set({ ...next, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  close: () => {
    const editing = get().editingId;
    deactivateTool('shell');
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ active: false, editingId: null, target: 'face', openings: [], bodyId: null, anchor: null, hoveredBodyId: null, error: null });
    if (editing) resumeFeatureTip();
  },

  setTarget: (target) => {
    const state = get();
    const openings = target === 'body' ? [] : state.openings;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = { ...state, target, openings, error: null as string | null };
    set({
      target,
      openings,
      error: null,
      hoveredBodyId: target === 'body' ? state.hoveredBodyId : null,
      anchor: computeAnchor(next),
    });
    get().syncPreview();
  },

  armThickness: () => set({ thicknessTyped: false }),

  setThickness: (thickness, source = 'drag') => {
    if (source === 'drag' && get().thicknessTyped) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = { ...get(), thickness, thicknessTyped: source === 'type', error: null as string | null };
    set({ thickness, thicknessTyped: source === 'type', error: null, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  toggleOpening: (face) => {
    const state = get();
    if (state.target === 'body') {
      get().selectBody(face.bodyId);
      return;
    }
    const opening = openingFromFace(face);
    const sameBody = state.openings.length === 0 || state.openings[0].bodyId === opening.bodyId;
    const current = sameBody ? state.openings : [];
    const index = current.findIndex((item) => item.bodyId === opening.bodyId && item.faceName === opening.faceName);
    const openings = index >= 0 ? current.filter((_, i) => i !== index) : [...current, opening];
    const bodyId = openings[0]?.bodyId ?? opening.bodyId;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = { ...state, openings, bodyId, error: null as string | null };
    set({ openings, bodyId, error: null, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  selectBody: (bodyId) => {
    const state = get();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = { ...state, target: 'body' as const, bodyId, openings: [] as ShellOpening[], error: null as string | null };
    set({ target: 'body', bodyId, openings: [], error: null, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  setHoveredBody: (hoveredBodyId) => {
    if (get().hoveredBodyId === hoveredBodyId) return;
    set({ hoveredBodyId });
  },

  clearOpenings: () => {
    const state = get();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = { ...state, openings: [] as ShellOpening[], error: null as string | null };
    set({ openings: [], error: null, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  syncPreview: () => {
    const { active, thickness, openings, bodyId } = get();
    if (!active || !bodyId) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    let mm = 0;
    try {
      mm = lengthMm(thickness || '0', parameterContext(useDocumentStore.getState().document));
    } catch {
      mm = 0;
    }
    if (!(mm > 0)) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    useKernelStore.getState().regeneratePreview(
      shellPreviewDocument(useDocumentStore.getState().document, {
        thickness: lengthText(thickness),
        body: bodyId,
        openings: openings.map((opening) => opening.ref),
      }),
    );
  },

  commit: () => {
    const state = get();
    if (!state.bodyId) {
      set({ error: 'Select a solid.' });
      return;
    }
    const doc = useDocumentStore.getState().document;
    try {
      const mm = lengthMm(state.thickness || '0', parameterContext(doc));
      if (!(mm > 0)) {
        set({ error: 'Shell thickness must be greater than zero.' });
        return;
      }
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    const thickness = lengthText(state.thickness);
    const body = state.bodyId;
    const openings = state.openings.map((opening) => opening.ref);
    const editingId = state.editingId;
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: {
            id: editingId,
            params: { thickness: toExpression(thickness, 'length'), body },
            refs: { openings } as Record<string, Ref | Ref[]>,
          },
          meta: { source: 'ui' as const, label: 'Edit Shell' },
        }
      : {
          type: 'solid.shell' as const,
          version: 1,
          params: { thickness, body, openings },
          meta: { source: 'ui' as const, label: 'Shell' },
        };

    runAcceptedCommand(cmd, () => {
      useKernelStore.getState().holdPreview();
      deactivateTool('shell');
      set({ active: false, editingId: null, target: 'face', openings: [], bodyId: null, anchor: null, hoveredBodyId: null, error: null });
      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        activateTool('shell', 'Solid');
        set({
          active: true,
          editingId,
          target: state.target,
          thickness: state.thickness,
          thicknessTyped: state.thicknessTyped,
          bodyId: state.bodyId,
          openings: state.openings,
          anchor: state.anchor,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'shell',
  section: 'Solid',
  isActive: () => useShellStore.getState().active || !!useShellStore.getState().editingId,
  close: () => useShellStore.getState().close(),
});
