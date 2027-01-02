/**
 * One selection list for the session.
 * A feature id, a sketch line, a region key, or a topo ref.
 * A rebuild re-resolves topo refs. A name the new table does not contain is dropped.
 */
import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import type { GeomSignature } from '../core/document/types';
import type { TessellatedFaceMesh, TessellatedSolid } from '../kernel/adapter';
import { NameTable, resolveTopoRef } from '../core/naming/names';
import { TopoRef, signatureFromOrigin, topoFaceRef } from '../core/naming/topoRef';

/** The solid face last clicked. Tools read this shape. The list stores the topo ref. */
export interface PickedFace {
  bodyId: string;
  /** Kernel name. Empty when the kernel did not name the face. */
  faceName: string;
  origin: [number, number, number];
  normal: [number, number, number];
  /** Boundary of the face in its own plane, captured when the face was clicked. */
  outline?: [number, number][][];
  /** Session mesh id. Not written into a feature. */
  pickToken?: string;
  /** Topo ref for the feature that remembers this face. */
  ref?: TopoRef;
}

/** A sketch line, or one edge of a solid. Marquee returns these names. */
export type CurveRef =
  | { kind: 'line'; sketchId: string; lineId: string }
  | { kind: 'edge'; bodyId: string; edgeName: string };

interface FaceClick {
  origin: [number, number, number];
  normal: [number, number, number];
  outline?: [number, number][][];
  pickToken?: string;
}

export interface ConstraintRef {
  sketchId: string;
  constraintId: string;
}

export interface CanvasRef {
  sketchId: string;
  canvasId: string;
}

export interface SvgGroupRef {
  sketchId: string;
  groupId: string;
}

export function sameCanvas(a: CanvasRef | null, b: CanvasRef | null): boolean {
  if (!a || !b) return false;
  return a.sketchId === b.sketchId && a.canvasId === b.canvasId;
}

export function sameSvgGroup(a: SvgGroupRef | null, b: SvgGroupRef | null): boolean {
  if (!a || !b) return false;
  return a.sketchId === b.sketchId && a.groupId === b.groupId;
}

export function sameConstraint(a: ConstraintRef | null, b: ConstraintRef | null): boolean {
  if (!a || !b) return false;
  return a.sketchId === b.sketchId && a.constraintId === b.constraintId;
}

export type SelectionItem =
  | { kind: 'feature'; id: string }
  | { kind: 'body'; bodyId: string }
  | { kind: 'canvas'; sketchId: string; canvasId: string }
  | { kind: 'svgGroup'; sketchId: string; groupId: string }
  | { kind: 'sketchEntity'; sketch: string; entity: string }
  | { kind: 'sketchConstraint'; sketch: string; constraint: string }
  | { kind: 'region'; key: string }
  | {
      kind: 'topo';
      ref: TopoRef;
      warning?: string;
      face?: FaceClick;
      /** World point on an edge where the user clicked — fillet/chamfer park their arrow here. */
      pick?: [number, number, number];
    };

/** A committed solid, enough to re-resolve a topo ref and retarget a face highlight. */
export interface ResolvedSolid {
  bodyId: string;
  nameTable: NameTable;
  faces: {
    faceName: string;
    pickToken?: string;
    signature?: GeomSignature;
    positions: ArrayLike<number>;
    normals: ArrayLike<number>;
  }[];
}

export type SelectionMode = 'window' | 'freeform';

const SELECTION_MODE_KEY = 'gcad:selectionMode';

function readStoredSelectionMode(): SelectionMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(SELECTION_MODE_KEY);
      if (saved === 'freeform' || saved === 'window') return saved;
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
  return 'window';
}

interface SelectionState {
  items: SelectionItem[];
  selectionMode: SelectionMode;
  setSelectionMode: (mode: SelectionMode) => void;
  hoveredFeature: string | null;
  hoveredFaceBody: string | null;
  hoveredCurve: CurveRef | null;
  hoveredConstraint: ConstraintRef | null;
  hoveredRegion: string | null;
  hoveredCanvas: CanvasRef | null;
  hoveredSvgGroup: SvgGroupRef | null;
  selectFeature: (id: string | null) => void;
  clickFeature: (id: string, additive: boolean) => void;
  setFeatures: (ids: string[], additive?: boolean) => void;
  hoverFeature: (id: string | null) => void;
  hoverFaceBody: (bodyId: string | null) => void;
  hoverCanvas: (ref: CanvasRef | null) => void;
  selectCanvas: (ref: CanvasRef | null) => void;
  hoverSvgGroup: (ref: SvgGroupRef | null) => void;
  selectSvgGroup: (ref: SvgGroupRef | null, lineIds?: readonly string[]) => void;
  /** Drops the feature highlight only. A selected face stays. */
  clearFeature: () => void;
  setFace: (face: PickedFace | null) => void;
  /** Replace the selected faces with a batch (e.g. "Select all on this plane"). */
  setFaces: (faces: PickedFace[]) => void;
  /** Shift or Ctrl click: add a face, or take it away when it is already picked. */
  clickFace: (face: PickedFace, additive: boolean) => void;
  /** Select a whole body. Shift/Ctrl adds to the body set. */
  clickBody: (bodyId: string, additive: boolean) => void;
  setBodies: (bodyIds: string[], additive?: boolean) => void;
  clearBodies: () => void;
  hoverCurve: (item: CurveRef | null) => void;
  clickCurve: (
    item: CurveRef,
    additive: boolean,
    signature?: GeomSignature,
    pick?: [number, number, number],
  ) => void;
  hoverConstraint: (item: ConstraintRef | null) => void;
  clickConstraint: (item: ConstraintRef, additive: boolean) => void;
  clearConstraints: () => void;
  boxCurves: (items: CurveRef[], additive: boolean, signatureFor?: (item: CurveRef) => GeomSignature | undefined) => void;
  /** Fillet replaces the curve selection with the tangent run, signatures included. */
  replaceEdges: (edges: TopoRef[]) => void;
  setCurves: (items: CurveRef[]) => void;
  clearCurves: () => void;
  hoverRegion: (key: string | null) => void;
  clickRegion: (key: string, modify: boolean) => void;
  setRegions: (keys: string[]) => void;
  clearRegions: () => void;
  clear: () => void;
}

function blankEdgeSignature(): GeomSignature {
  return {
    entity: 'edge',
    geomType: 'line',
    frame: [0, 0, 0],
    centroid: [0, 0, 0],
    size: 0,
    bbox: [0, 0, 0, 0, 0, 0],
    neighborNames: [],
  };
}

export function sameCurve(a: CurveRef | null, b: CurveRef | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'line' && b.kind === 'line') return a.sketchId === b.sketchId && a.lineId === b.lineId;
  if (a.kind === 'edge' && b.kind === 'edge') return a.bodyId === b.bodyId && a.edgeName === b.edgeName;
  return false;
}

function isEdge(item: SelectionItem): item is Extract<SelectionItem, { kind: 'topo' }> {
  return item.kind === 'topo' && item.ref.signature.entity === 'edge';
}

function isFace(item: SelectionItem): item is Extract<SelectionItem, { kind: 'topo' }> {
  return item.kind === 'topo' && item.ref.signature.entity === 'face';
}

/** The face this click means. Prefer session pickToken when both exist, so shared kernel faceNames stay separate. */
function sameClickedFace(item: SelectionItem, face: PickedFace): boolean {
  if (!isFace(item) || item.ref.body !== face.bodyId) return false;
  if (face.pickToken && item.face?.pickToken) return face.pickToken === item.face.pickToken;
  if (face.faceName && item.ref.name === face.faceName) return true;
  if (face.faceName || item.ref.name) return false;
  const origin = item.face?.origin ?? item.ref.signature.centroid;
  return Math.hypot(origin[0] - face.origin[0], origin[1] - face.origin[1], origin[2] - face.origin[2]) < 0.5;
}

function withoutCurves(items: SelectionItem[]): SelectionItem[] {
  return items.filter((item) => item.kind !== 'sketchEntity' && !isEdge(item));
}

function withoutFaces(items: SelectionItem[]): SelectionItem[] {
  return items.filter((item) => !isFace(item));
}

function withoutRegions(items: SelectionItem[]): SelectionItem[] {
  return items.filter((item) => item.kind !== 'region');
}

function withoutBodies(items: SelectionItem[]): SelectionItem[] {
  return items.filter((item) => item.kind !== 'body');
}

/** The bodies picked as whole bodies, not faces or edges. */
export function bodyIdsOf(items: SelectionItem[]): string[] {
  return items.flatMap((item) => (item.kind === 'body' ? [item.bodyId] : []));
}

/** All feature ids currently selected (e.g. sketches or construction planes in the Browser). */
export function featureIdsOf(items: SelectionItem[]): string[] {
  return items.flatMap((item) => (item.kind === 'feature' ? [item.id] : []));
}

function curveOf(item: SelectionItem): CurveRef | null {
  if (item.kind === 'sketchEntity') return { kind: 'line', sketchId: item.sketch, lineId: item.entity };
  if (isEdge(item)) return { kind: 'edge', bodyId: item.ref.body, edgeName: item.ref.name };
  return null;
}

function curveItem(
  item: CurveRef,
  signature?: GeomSignature,
  pick?: [number, number, number],
): SelectionItem {
  if (item.kind === 'line') return { kind: 'sketchEntity', sketch: item.sketchId, entity: item.lineId };
  return {
    kind: 'topo',
    ref: {
      kind: 'topo',
      body: item.bodyId,
      name: item.edgeName,
      signature: signature ?? blankEdgeSignature(),
      policy: 'best',
    },
    ...(pick ? { pick: [pick[0], pick[1], pick[2]] as [number, number, number] } : {}),
  };
}

/** Click point stored on a selected solid edge, if the user picked one. */
export function edgePickOf(
  items: SelectionItem[],
  bodyId: string,
  edgeName: string,
): [number, number, number] | null {
  for (const item of items) {
    if (!isEdge(item)) continue;
    if (item.ref.body !== bodyId || item.ref.name !== edgeName) continue;
    if (item.pick) return [item.pick[0], item.pick[1], item.pick[2]];
  }
  return null;
}

function faceItem(face: PickedFace): SelectionItem {
  const ref = face.ref ?? topoFaceRef(face.bodyId, face.faceName, signatureFromOrigin(face.origin));
  return {
    kind: 'topo',
    ref,
    face: {
      origin: [face.origin[0], face.origin[1], face.origin[2]],
      normal: [face.normal[0], face.normal[1], face.normal[2]],
      ...(face.outline ? { outline: face.outline } : {}),
      ...(face.pickToken ? { pickToken: face.pickToken } : {}),
    },
  };
}

export function featureIdOf(items: SelectionItem[]): string | null {
  const feature = items.find((item) => item.kind === 'feature');
  return feature?.kind === 'feature' ? feature.id : null;
}

export function selectedCanvasOf(items: SelectionItem[]): CanvasRef | null {
  const item = items.find((entry) => entry.kind === 'canvas');
  return item?.kind === 'canvas' ? { sketchId: item.sketchId, canvasId: item.canvasId } : null;
}

export function selectedSvgGroupOf(items: SelectionItem[]): SvgGroupRef | null {
  const item = items.find((entry) => entry.kind === 'svgGroup');
  return item?.kind === 'svgGroup' ? { sketchId: item.sketchId, groupId: item.groupId } : null;
}

function pickedFaceFrom(item: Extract<SelectionItem, { kind: 'topo' }>): PickedFace {
  return {
    bodyId: item.ref.body,
    faceName: item.ref.name,
    origin: item.face?.origin ?? item.ref.signature.centroid,
    normal: item.face?.normal ?? [0, 0, 1],
    ...(item.face?.outline ? { outline: item.face.outline } : {}),
    ...(item.face?.pickToken ? { pickToken: item.face.pickToken } : {}),
    ref: item.ref,
  };
}

export function pickedFaceOf(items: SelectionItem[]): PickedFace | null {
  const item = items.find(isFace);
  if (!item) return null;
  return pickedFaceFrom(item);
}

/** Every face in the selection, in the order they were picked. */
export function pickedFacesOf(items: SelectionItem[]): PickedFace[] {
  return items.filter(isFace).map(pickedFaceFrom);
}

export function curvesOf(items: SelectionItem[]): CurveRef[] {
  const curves: CurveRef[] = [];
  for (const item of items) {
    const curve = curveOf(item);
    if (curve) curves.push(curve);
  }
  return curves;
}

export function constraintsOf(items: SelectionItem[]): ConstraintRef[] {
  const out: ConstraintRef[] = [];
  for (const item of items) {
    if (item.kind === 'sketchConstraint') {
      out.push({ sketchId: item.sketch, constraintId: item.constraint });
    }
  }
  return out;
}

export function regionKeysOf(items: SelectionItem[]): string[] {
  return items.filter((item) => item.kind === 'region').map((item) => item.key);
}

export function selectionWarning(items: SelectionItem[]): string | null {
  for (const item of items) {
    if (item.kind === 'topo' && item.warning) return item.warning;
  }
  return null;
}

function clickCurves(items: SelectionItem[], incoming: SelectionItem, additive: boolean): SelectionItem[] {
  const curves = items.filter((item) => curveOf(item));
  const curve = curveOf(incoming);
  const has = curves.some((item) => sameCurve(curveOf(item), curve));
  if (!additive) {
    if (has && curves.length === 1) return withoutCurves(items).filter((i) => i.kind !== 'sketchConstraint');
    return [...withoutCurves(items).filter((i) => i.kind !== 'sketchConstraint'), incoming];
  }
  if (has) return items.filter((item) => !sameCurve(curveOf(item), curve));
  return [...items, incoming];
}

function boxedCurves(items: SelectionItem[], incoming: SelectionItem[], additive: boolean): SelectionItem[] {
  if (!additive) return [...withoutCurves(items), ...incoming];
  const next = items.slice();
  for (const item of incoming) {
    const curve = curveOf(item);
    if (!next.some((entry) => sameCurve(curveOf(entry), curve))) next.push(item);
  }
  return next;
}

const emptyHover = {
  hoveredFeature: null,
  hoveredFaceBody: null,
  hoveredCurve: null,
  hoveredConstraint: null,
  hoveredRegion: null,
  hoveredCanvas: null,
  hoveredSvgGroup: null,
};

export const useSelectionStore = create<SelectionState>((set) => ({
  items: [],
  selectionMode: readStoredSelectionMode(),
  setSelectionMode: (selectionMode) => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(SELECTION_MODE_KEY, selectionMode);
      }
    } catch {
      // Ignore storage errors
    }
    set({ selectionMode });
  },
  hoveredFeature: null,
  hoveredFaceBody: null,
  hoveredCurve: null,
  hoveredConstraint: null,
  hoveredRegion: null,
  hoveredCanvas: null,
  hoveredSvgGroup: null,

  selectFeature: (id) =>
    set((state) => ({
      items: id
        ? [
            ...state.items.filter((item) => item.kind !== 'feature' && item.kind !== 'canvas' && item.kind !== 'svgGroup'),
            { kind: 'feature', id },
          ]
        : state.items.filter((item) => item.kind !== 'feature'),
    })),

  clickFeature: (id, additive) =>
    set((state) => {
      const current = featureIdsOf(state.items);
      const has = current.includes(id);
      const next = additive
        ? has
          ? current.filter((fid) => fid !== id)
          : [...current, id]
        : [id];
      return {
        items: [
          ...state.items.filter((item) => item.kind !== 'feature'),
          ...next.map((fid) => ({ kind: 'feature' as const, id: fid })),
        ],
      };
    }),

  setFeatures: (ids, additive = false) =>
    set((state) => {
      const current = featureIdsOf(state.items);
      const next = additive ? Array.from(new Set([...current, ...ids])) : ids;
      return {
        items: [
          ...state.items.filter((item) => item.kind !== 'feature'),
          ...next.map((fid) => ({ kind: 'feature' as const, id: fid })),
        ],
      };
    }),

  hoverFeature: (hoveredFeature) =>
    set((state) => (state.hoveredFeature === hoveredFeature ? state : { hoveredFeature })),

  hoverFaceBody: (hoveredFaceBody) =>
    set((state) => (state.hoveredFaceBody === hoveredFaceBody ? state : { hoveredFaceBody })),

  hoverCanvas: (hoveredCanvas) =>
    set((state) => (sameCanvas(state.hoveredCanvas, hoveredCanvas) ? state : { hoveredCanvas })),

  selectCanvas: (ref) =>
    set((state) => {
      const cleaned = state.items.filter((item) => item.kind !== 'canvas' && item.kind !== 'svgGroup');
      if (!ref) return { items: cleaned };
      return {
        items: [
          ...cleaned.filter((item) => item.kind !== 'feature'),
          { kind: 'feature', id: ref.sketchId },
          { kind: 'canvas', sketchId: ref.sketchId, canvasId: ref.canvasId },
        ],
      };
    }),

  hoverSvgGroup: (hoveredSvgGroup) =>
    set((state) => (sameSvgGroup(state.hoveredSvgGroup, hoveredSvgGroup) ? state : { hoveredSvgGroup })),

  selectSvgGroup: (ref, lineIds) =>
    set((state) => {
      const cleaned = state.items.filter((item) => item.kind !== 'canvas' && item.kind !== 'svgGroup');
      if (!ref) return { items: cleaned };
      const withoutPrevCurves = lineIds && lineIds.length > 0 ? withoutCurves(cleaned) : cleaned;
      const curveItems: SelectionItem[] =
        lineIds && lineIds.length > 0
          ? lineIds.map((entity) => ({ kind: 'sketchEntity' as const, sketch: ref.sketchId, entity }))
          : [];
      return {
        items: [
          ...withoutPrevCurves.filter((item) => item.kind !== 'feature'),
          { kind: 'feature', id: ref.sketchId },
          { kind: 'svgGroup', sketchId: ref.sketchId, groupId: ref.groupId },
          ...curveItems,
        ],
      };
    }),

  clearFeature: () =>
    set((state) => ({
      items: state.items.filter((item) => item.kind !== 'feature'),
      hoveredFeature: null,
    })),

  setFace: (face) =>
    set((state) => ({
      items: face
        ? [...withoutBodies(withoutFaces(state.items)), faceItem(face)]
        : withoutFaces(state.items),
    })),

  setFaces: (faces) =>
    set((state) => ({
      items:
        faces.length > 0
          ? [...withoutBodies(withoutFaces(state.items)), ...faces.map(faceItem)]
          : withoutFaces(state.items),
    })),

  clickFace: (face, additive) =>
    set((state) => {
      const entry = faceItem(face);
      if (!additive) {
        return { items: [...withoutBodies(withoutFaces(state.items)), entry] };
      }
      // Shift or Ctrl adds the face, and a second pass over the same face takes it away.
      // An unnamed face is that mesh, not every unnamed face on the body.
      if (state.items.some((item) => sameClickedFace(item, face))) {
        return { items: state.items.filter((item) => !sameClickedFace(item, face)) };
      }
      return { items: [...state.items, entry] };
    }),

  clickBody: (bodyId, additive) =>
    set((state) => {
      const current = bodyIdsOf(state.items);
      const has = current.includes(bodyId);
      const next = additive
        ? has
          ? current.filter((id) => id !== bodyId)
          : [...current, bodyId]
        : has
          ? []
          : [bodyId];
      return {
        items: [
          ...withoutBodies(state.items),
          ...next.map((id) => ({ kind: 'body' as const, bodyId: id })),
        ],
      };
    }),

  setBodies: (bodyIds, additive = false) =>
    set((state) => {
      const current = bodyIdsOf(state.items);
      const next = additive ? Array.from(new Set([...current, ...bodyIds])) : bodyIds;
      return {
        items: [
          ...withoutBodies(state.items),
          ...next.map((id) => ({ kind: 'body' as const, bodyId: id })),
        ],
      };
    }),

  clearBodies: () => set((state) => ({ items: withoutBodies(state.items) })),

  hoverCurve: (hoveredCurve) =>
    set((state) => (sameCurve(state.hoveredCurve, hoveredCurve) ? state : { hoveredCurve })),

  clickCurve: (item, additive, signature, pick) =>
    set((state) => ({
      items: clickCurves(
        additive ? state.items : withoutBodies(state.items),
        curveItem(item, signature, pick),
        additive,
      ),
    })),

  hoverConstraint: (hoveredConstraint) =>
    set((state) => {
      const same =
        state.hoveredConstraint?.sketchId === hoveredConstraint?.sketchId &&
        state.hoveredConstraint?.constraintId === hoveredConstraint?.constraintId;
      return same ? state : { hoveredConstraint };
    }),

  clickConstraint: (item, additive) =>
    set((state) => {
      const has = state.items.some(
        (i) => i.kind === 'sketchConstraint' && i.sketch === item.sketchId && i.constraint === item.constraintId,
      );
      const entry: SelectionItem = {
        kind: 'sketchConstraint',
        sketch: item.sketchId,
        constraint: item.constraintId,
      };
      if (!additive) {
        const rest = withoutCurves(state.items).filter((i) => i.kind !== 'sketchConstraint');
        return { items: has ? rest : [...rest, entry] };
      }
      if (has) {
        return {
          items: state.items.filter(
            (i) => !(i.kind === 'sketchConstraint' && i.sketch === item.sketchId && i.constraint === item.constraintId),
          ),
        };
      }
      return { items: [...state.items, entry] };
    }),

  clearConstraints: () =>
    set((state) => ({
      items: state.items.filter((i) => i.kind !== 'sketchConstraint'),
      hoveredConstraint: null,
    })),

  boxCurves: (items, additive, signatureFor) =>
    set((state) => ({
      items: boxedCurves(
        state.items,
        items.map((item) => curveItem(item, signatureFor?.(item))),
        additive,
      ),
    })),

  replaceEdges: (edges) =>
    set((state) => ({
      items: [
        ...withoutCurves(state.items),
        ...edges.map((ref) => ({ kind: 'topo' as const, ref })),
      ],
    })),

  setCurves: (items) =>
    set((state) => ({
      items: [...withoutCurves(state.items), ...items.map((item) => curveItem(item))],
    })),

  clearCurves: () =>
    set((state) => ({
      items: withoutCurves(state.items),
      hoveredCurve: null,
    })),

  hoverRegion: (hoveredRegion) =>
    set((state) => (state.hoveredRegion === hoveredRegion ? state : { hoveredRegion })),

  clickRegion: (key, modify) =>
    set((state) => {
      const keys = regionKeysOf(state.items);
      const next = modify ? (keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key]) : [key];
      return {
        items: [...withoutRegions(state.items), ...next.map((region) => ({ kind: 'region' as const, key: region }))],
      };
    }),

  setRegions: (keys) =>
    set((state) => ({
      items: [...withoutRegions(state.items), ...keys.map((key) => ({ kind: 'region' as const, key }))],
      hoveredRegion: null,
    })),

  clearRegions: () =>
    set((state) => ({
      items: withoutRegions(state.items),
      hoveredRegion: null,
    })),

  clear: () => set({ items: [], ...emptyHover }),
}));

/** Delete selected sketch constraints or dimensions. */
export function deleteSelectedConstraints(): boolean {
  const selected = constraintsOf(useSelectionStore.getState().items);
  if (selected.length === 0) return false;
  const bySketch = new Map<string, string[]>();
  for (const item of selected) {
    const list = bySketch.get(item.sketchId) ?? [];
    list.push(item.constraintId);
    bySketch.set(item.sketchId, list);
  }
  useDocumentStore.getState().dispatchTransaction({
    label: 'Delete Constraint',
    commands: [...bySketch].map(([sketch, ids]) => ({
      type: 'sketch.removeConstraint',
      version: 1,
      params: { sketch, ids },
      meta: { source: 'ui' as const, label: 'Delete Constraint' },
    })),
  });
  useSelectionStore.setState((state) => ({
    items: state.items.filter((item) => item.kind !== 'sketchConstraint'),
    hoveredConstraint: null,
  }));
  return true;
}

/** Toggle construction flag on selected (or hovered) sketch entities. */
export function toggleSelectedConstruction(): boolean {
  const state = useSelectionStore.getState();
  const selected = curvesOf(state.items).filter(
    (item): item is Extract<CurveRef, { kind: 'line' }> => item.kind === 'line',
  );
  if (selected.length === 0 && state.hoveredCurve?.kind === 'line') {
    selected.push(state.hoveredCurve);
  }
  if (selected.length === 0) return false;
  const bySketch = new Map<string, string[]>();
  for (const item of selected) {
    const list = bySketch.get(item.sketchId) ?? [];
    list.push(item.lineId);
    bySketch.set(item.sketchId, list);
  }
  useDocumentStore.getState().dispatchTransaction({
    label: 'Toggle Construction',
    commands: [...bySketch].map(([sketch, entities]) => ({
      type: 'sketch.toggleConstruction',
      version: 1,
      params: { sketch, entities },
      meta: { source: 'ui' as const, label: 'Toggle Construction' },
    })),
  });
  return true;
}

/** Delete the selected sketch lines. Solid edges stay; they are the body. */
export function deleteSelectedLines(): boolean {
  if (deleteSelectedConstraints()) return true;
  const items = useSelectionStore.getState().items;
  const doc = useDocumentStore.getState().document;
  const commands: { type: string; version: number; params: Record<string, unknown>; meta: { source: 'ui'; label: string } }[] = [];

  const textDeletes = new Set<string>();
  for (const key of regionKeysOf(items)) {
    if (!key.startsWith('text:')) continue;
    const parts = key.split(':');
    if (parts.length >= 3 && parts[1] && parts[2]) {
      textDeletes.add(`${parts[1]}\0${parts[2]}`);
    }
  }

  const selected = curvesOf(items);
  const lines = selected.filter((item): item is Extract<CurveRef, { kind: 'line' }> => item.kind === 'line');
  const bySketch = new Map<string, string[]>();
  for (const line of lines) {
    const feat = doc.features.find((f) => f.id === line.sketchId);
    const texts = Array.isArray(feat?.params?.texts) ? (feat!.params.texts as { id?: string }[]) : [];
    if (texts.some((t) => t.id === line.lineId)) {
      textDeletes.add(`${line.sketchId}\0${line.lineId}`);
      continue;
    }
    const list = bySketch.get(line.sketchId) ?? [];
    list.push(line.lineId);
    bySketch.set(line.sketchId, list);
  }

  if (textDeletes.size === 0 && bySketch.size === 0) return false;

  for (const entry of textDeletes) {
    const [sketch, textId] = entry.split('\0');
    if (sketch && textId) {
      commands.push({
        type: 'sketch.deleteText',
        version: 1,
        params: { sketch, textId },
        meta: { source: 'ui', label: 'Delete' },
      });
    }
  }
  for (const [sketch, ids] of bySketch) {
    commands.push({
      type: 'sketch.removeLines',
      version: 1,
      params: { sketch, lines: ids },
      meta: { source: 'ui', label: 'Delete' },
    });
  }

  useDocumentStore.getState().dispatchTransaction({
    label: 'Delete',
    commands,
  });
  useSelectionStore.setState((state) => ({
    items: state.items.filter((item) => item.kind !== 'sketchEntity' && item.kind !== 'region'),
    hoveredCurve: null,
    hoveredRegion: null,
  }));
  return true;
}

/**
 * Find all non-corner faces owned by `ownerId` that form a smooth G1-tangent fillet chain
 * with `clickedFace` (e.g. straight + curved corner + straight tangent run).
 * Never crosses sharp miter seams or 3-way corner spheres/junctions so independent box edges
 * still delete one at a time.
 */
function smoothOwnedFilletChain(
  solid: TessellatedSolid | undefined,
  ownerId: string,
  clickedFace: PickedFace,
): TessellatedFaceMesh[] {
  if (!solid) return [];
  const prefix = `${ownerId}/`;
  const group = solid.faces.filter(
    (f) => f.faceName.startsWith(prefix) && f.geomType !== 'plane' && f.geomType !== 'sphere',
  );
  if (group.length <= 1) return group;

  const seedMesh = matchFaceMesh(solid, clickedFace);
  const seedIdx = seedMesh ? group.findIndex((f) => f === seedMesh) : -1;
  if (seedIdx < 0) return [];

  // Map welded 3D vertex key -> faces & normals touching that vertex
  const vertMap = new Map<string, Array<{ fi: number; nx: number; ny: number; nz: number }>>();
  for (let fi = 0; fi < group.length; fi += 1) {
    const f = group[fi]!;
    const pos = f.positions;
    const nrm = f.normals;
    const seen = new Set<string>();
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const k = `${Math.round(pos[i]! * 10)},${Math.round(pos[i + 1]! * 10)},${Math.round(pos[i + 2]! * 10)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      let list = vertMap.get(k);
      if (!list) {
        list = [];
        vertMap.set(k, list);
      }
      list.push({
        fi,
        nx: i < nrm.length ? nrm[i]! : 0,
        ny: i + 1 < nrm.length ? nrm[i + 1]! : 0,
        nz: i + 2 < nrm.length ? nrm[i + 2]! : 0,
      });
    }
  }

  // Pair faces that share >= 2 boundary vertices with G1-tangent aligned normals (dot > 0.94)
  const pairDots = new Map<string, { count: number; dotSum: number; a: number; b: number }>();
  for (const entries of vertMap.values()) {
    if (entries.length < 2) continue;
    for (let i = 0; i < entries.length; i += 1) {
      const ea = entries[i]!;
      for (let j = i + 1; j < entries.length; j += 1) {
        const eb = entries[j]!;
        if (ea.fi === eb.fi) continue;
        const a = Math.min(ea.fi, eb.fi);
        const b = Math.max(ea.fi, eb.fi);
        const pk = `${a}:${b}`;
        const d = ea.nx * eb.nx + ea.ny * eb.ny + ea.nz * eb.nz;
        let rec = pairDots.get(pk);
        if (!rec) {
          rec = { count: 0, dotSum: 0, a, b };
          pairDots.set(pk, rec);
        }
        rec.count += 1;
        rec.dotSum += d;
      }
    }
  }

  const adj: number[][] = Array.from({ length: group.length }, () => []);
  for (const rec of pairDots.values()) {
    if (rec.count >= 2 && rec.dotSum / rec.count > 0.94) {
      adj[rec.a]!.push(rec.b);
      adj[rec.b]!.push(rec.a);
    }
  }

  // Traverse only linear tangent-chain nodes (degree <= 2) so 3-way corner patches never merge distinct sharp runs
  const visited = new Set<number>([seedIdx]);
  const queue: number[] = [seedIdx];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (adj[cur]!.length > 2) continue;
    for (const nb of adj[cur]!) {
      if (visited.has(nb)) continue;
      if (adj[nb]!.length > 2) continue;
      visited.add(nb);
      queue.push(nb);
    }
  }

  return [...visited].map((idx) => group[idx]!);
}

/** Delete the selected fillet or chamfer face (removing its tangent chain when a feature owns multiple). */
export function deleteSelectedFillet(solids?: TessellatedSolid[]): boolean {
  const face = pickedFaceOf(useSelectionStore.getState().items);
  if (!face?.faceName) return false;
  const ownerId = face.faceName.split('/')[0];
  if (!ownerId) return false;
  const doc = useDocumentStore.getState().document;
  const feature = doc.features.find(
    (item) => item.id === ownerId && (item.type === 'solid.fillet' || item.type === 'solid.chamfer'),
  );
  if (!feature) return false;

  const isChamfer = feature.type === 'solid.chamfer';
  const label = isChamfer ? 'Delete Chamfer' : 'Delete Fillet';
  const edges = Array.isArray(feature.refs?.edges) ? (feature.refs.edges as TopoRef[]) : [];
  const vertices = Array.isArray(feature.params?.vertices)
    ? (feature.params.vertices as { body?: string; point?: [number, number, number] }[])
    : [];

  if (edges.length + vertices.length > 1) {
    const nearestEdgeIndexForPoint = (pt: readonly [number, number, number]): { index: number; dist: number } => {
      let bestIdx = -1;
      let bestDist = Infinity;
      edges.forEach((edge, index) => {
        const box = edge.signature?.bbox;
        if (!box) return;
        const dx = Math.max(box[0] - pt[0], 0, pt[0] - box[3]);
        const dy = Math.max(box[1] - pt[1], 0, pt[1] - box[4]);
        const dz = Math.max(box[2] - pt[2], 0, pt[2] - box[5]);
        const d = Math.hypot(dx, dy, dz);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = index;
        }
      });
      return { index: bestIdx, dist: bestDist };
    };

    const { index: bestEdgeIndex, dist: bestEdgeDist } = nearestEdgeIndexForPoint(face.origin);

    let bestVertexIndex = -1;
    let bestVertexDist = Infinity;
    vertices.forEach((vertex, index) => {
      if (face.bodyId && vertex.body && vertex.body !== face.bodyId) return;
      const pt = vertex.point;
      if (!pt || pt.length < 3) return;
      const d = Math.hypot(
        pt[0] - face.origin[0],
        pt[1] - face.origin[1],
        pt[2] - face.origin[2],
      );
      if (d < bestVertexDist) {
        bestVertexDist = d;
        bestVertexIndex = index;
      }
    });

    if (bestVertexIndex >= 0 && (bestEdgeIndex < 0 || bestVertexDist < bestEdgeDist)) {
      const remainingVertices = vertices.filter((_, index) => index !== bestVertexIndex);
      useDocumentStore.getState().dispatch({
        type: 'feature.update',
        version: 1,
        params: {
          id: feature.id,
          params: { vertices: remainingVertices },
        },
        meta: { source: 'ui', label },
      });
      useSelectionStore.getState().setFace(null);
      return true;
    }

    if (bestEdgeIndex >= 0) {
      const removeIndices = new Set<number>([bestEdgeIndex]);
      // For fillets on a smooth tangent chain (e.g. straight + curved corner + straight), SMLib propagates
      // across the whole tangent run whenever any edge in the chain remains. Remove the full tangent chain
      // in one Delete press so clicking ANY face in the chain works immediately!
      if (!isChamfer && solids && solids.length > 0) {
        const solid = solids.find((s) => s.bodyId === face.bodyId);
        const chainFaces = smoothOwnedFilletChain(solid, ownerId, face);
        for (const cf of chainFaces) {
          const pt = cf.signature?.centroid ?? centroidOf(cf.positions);
          const match = nearestEdgeIndexForPoint(pt);
          if (match.index >= 0) removeIndices.add(match.index);
        }
      }

      const remaining = edges.filter((_, index) => !removeIndices.has(index));
      if (remaining.length === 0 && vertices.length === 0) {
        useDocumentStore.getState().dispatch({
          type: 'feature.delete',
          version: 1,
          params: { id: feature.id },
          meta: { source: 'ui', label },
        });
        useSelectionStore.getState().setFace(null);
        return true;
      }

      const rawSwapped = isChamfer && Array.isArray(feature.params?.swapped) ? feature.params.swapped : null;
      const nextParams = rawSwapped
        ? { swapped: rawSwapped.filter((_, index) => !removeIndices.has(index)) }
        : undefined;
      useDocumentStore.getState().dispatch({
        type: 'feature.update',
        version: 1,
        params: {
          id: feature.id,
          ...(nextParams ? { params: nextParams } : {}),
          refs: { edges: remaining },
        },
        meta: { source: 'ui', label },
      });
      useSelectionStore.getState().setFace(null);
      return true;
    }
  }

  useDocumentStore.getState().dispatch({
    type: 'feature.delete',
    version: 1,
    params: { id: feature.id },
    meta: { source: 'ui', label },
  });
  useSelectionStore.getState().setFace(null);
  return true;
}

/** True when a cylindrical/conical face is a hole wall (normals point inward). */
export function isConcaveHoleFace(face: TessellatedFaceMesh): boolean {
  if (face.geomType !== 'cylinder' && face.geomType !== 'cone') return false;
  const pos = face.positions;
  const nrm = face.normals;
  const vCount = Math.floor(Math.min(pos.length, nrm.length) / 3);
  if (vCount < 3) return false;
  const step = Math.max(1, Math.floor(vCount / 24));
  const samples: number[] = [];
  for (let i = 0; i < vCount; i += step) {
    samples.push(i);
  }
  let score = 0;
  for (let a = 0; a < samples.length; a += 1) {
    const ia = samples[a] * 3;
    const ax = pos[ia];
    const ay = pos[ia + 1];
    const az = pos[ia + 2];
    const nax = nrm[ia];
    const nay = nrm[ia + 1];
    const naz = nrm[ia + 2];
    for (let b = a + 1; b < samples.length; b += 1) {
      const ib = samples[b] * 3;
      const dx = pos[ib] - ax;
      const dy = pos[ib + 1] - ay;
      const dz = pos[ib + 2] - az;
      const dnx = nrm[ib] - nax;
      const dny = nrm[ib + 1] - nay;
      const dnz = nrm[ib + 2] - naz;
      score += dx * dnx + dy * dny + dz * dnz;
    }
  }
  return score < -1e-4;
}

function isRemovableSolidFace(solid: TessellatedSolid, faceMesh: TessellatedFaceMesh): boolean {
  if (isConcaveHoleFace(faceMesh)) return true;
  // Never try to heal away a standalone cylinder/cone pin or plain 6-face box with 1 face.
  if (solid.faces.length <= 6) return false;
  return true;
}

function matchFaceMesh(solid: TessellatedSolid, face: PickedFace): TessellatedFaceMesh | undefined {
  if (face.pickToken) {
    const byToken = solid.faces.find((f) => f.pickToken === face.pickToken);
    if (byToken) return byToken;
  }
  const namedPool = face.faceName ? solid.faces.filter((f) => f.faceName === face.faceName) : [];
  const pool = namedPool.length > 0 ? namedPool : solid.faces;
  let best: TessellatedFaceMesh | undefined;
  let bestDist = Infinity;
  for (const candidate of pool) {
    const c = candidate.signature?.centroid ?? centroidOf(candidate.positions);
    const d = distance(face.origin, c);
    if (d < bestDist) {
      bestDist = d;
      best = candidate;
    }
  }
  return best;
}

function faceBboxOf(face: TessellatedFaceMesh): [number, number, number, number, number, number] | null {
  if (face.signature?.bbox && face.signature.bbox.length === 6) {
    return face.signature.bbox;
  }
  const pos = face.positions;
  if (!pos || pos.length < 3) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i]!, y = pos[i + 1]!, z = pos[i + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return Number.isFinite(minX) ? [minX, minY, minZ, maxX, maxY, maxZ] : null;
}

function bboxesTouch(
  a: [number, number, number, number, number, number],
  b: [number, number, number, number, number, number],
  pad = 0.25,
): boolean {
  return (
    a[0] <= b[3] + pad &&
    b[0] <= a[3] + pad &&
    a[1] <= b[4] + pad &&
    b[1] <= a[4] + pad &&
    a[2] <= b[5] + pad &&
    b[2] <= a[5] + pad
  );
}

/**
 * True when `faceMesh` shares a coplanar planar seam or coaxial cylindrical seam
 * with another face on the same solid body.
 */
export function hasCoplanarOrCoaxialNeighbor(
  solid: TessellatedSolid,
  faceMesh: TessellatedFaceMesh,
): boolean {
  const bbA = faceBboxOf(faceMesh);
  if (!bbA) return false;

  if (faceMesh.geomType === 'plane') {
    const nA = averageNormal(faceMesh.normals, [0, 0, 1]);
    const cA = faceMesh.signature?.centroid ?? centroidOf(faceMesh.positions);
    for (const other of solid.faces) {
      if (other === faceMesh || other.geomType !== 'plane') continue;
      const bbB = faceBboxOf(other);
      if (!bbB || !bboxesTouch(bbA, bbB)) continue;
      const nB = averageNormal(other.normals, [0, 0, 1]);
      if (Math.abs(nA[0] * nB[0] + nA[1] * nB[1] + nA[2] * nB[2]) < 0.998) continue;
      const cB = other.signature?.centroid ?? centroidOf(other.positions);
      const planeDist = Math.abs(
        (cB[0] - cA[0]) * nA[0] + (cB[1] - cA[1]) * nA[1] + (cB[2] - cA[2]) * nA[2],
      );
      if (planeDist < 0.05) return true;
    }
    return false;
  }

  if (faceMesh.geomType === 'cylinder' && faceMesh.cylinder) {
    const cA = faceMesh.cylinder;
    for (const other of solid.faces) {
      if (other === faceMesh || other.geomType !== 'cylinder' || !other.cylinder) continue;
      const cB = other.cylinder;
      if (Math.abs(cA.radius - cB.radius) > 0.05) continue;
      const dot = Math.abs(
        cA.axis[0] * cB.axis[0] + cA.axis[1] * cB.axis[1] + cA.axis[2] * cB.axis[2],
      );
      if (dot < 0.998) continue;
      const dx = cB.origin[0] - cA.origin[0];
      const dy = cB.origin[1] - cA.origin[1];
      const dz = cB.origin[2] - cA.origin[2];
      const proj = dx * cA.axis[0] + dy * cA.axis[1] + dz * cA.axis[2];
      const perpSq = Math.max(0, dx * dx + dy * dy + dz * dz - proj * proj);
      if (perpSq > 0.05 * 0.05) continue;
      const bbB = faceBboxOf(other);
      if (bbB && bboxesTouch(bbA, bbB)) return true;
    }
  }

  return false;
}

export function canHealFaceTarget(solids: TessellatedSolid[], face: PickedFace): boolean {
  const solid = solids.find((s) => s.bodyId === face.bodyId);
  if (!solid) return false;
  const faceMesh = matchFaceMesh(solid, face);
  if (!faceMesh) return false;
  return hasCoplanarOrCoaxialNeighbor(solid, faceMesh);
}

export function canDeleteFaceTarget(solids: TessellatedSolid[], face: PickedFace): boolean {
  const solid = solids.find((s) => s.bodyId === face.bodyId);
  if (!solid) return false;
  const faceMesh = matchFaceMesh(solid, face);
  if (!faceMesh) return false;
  if (hasCoplanarOrCoaxialNeighbor(solid, faceMesh)) return false;
  return isRemovableSolidFace(solid, faceMesh);
}

/** Heal unwanted coplanar/coaxial seams on the selected (or provided) solid face(s). */
export function healSelectedFaces(
  solids: TessellatedSolid[],
  explicitFaces?: PickedFace[],
): boolean {
  const picked = explicitFaces && explicitFaces.length > 0 ? explicitFaces : pickedFacesOf(useSelectionStore.getState().items);
  if (picked.length === 0) return false;
  const bodyId = picked[0].bodyId;
  const sameBody = picked.filter((item) => item.bodyId === bodyId);
  const solid = solids.find((s) => s.bodyId === bodyId);
  if (!solid) return false;

  const targets: { body: string; faceName: string; at: [number, number, number] }[] = [];
  for (const face of sameBody) {
    const faceMesh = matchFaceMesh(solid, face);
    const at = faceMesh?.signature?.centroid ?? face.origin;
    targets.push({
      body: bodyId,
      faceName: face.faceName,
      at: [at[0], at[1], at[2]],
    });
  }
  if (targets.length === 0) return false;

  useDocumentStore.getState().dispatch({
    type: 'solid.healFaces',
    version: 1,
    params: {
      body: bodyId,
      faces: targets,
    },
    meta: { source: 'ui', label: 'Heal Coplanar Faces' },
  });
  useSelectionStore.getState().setFace(null);
  return true;
}

/**
 * Delete selected face(s) on a solid body.
 * - If a selected face shares a coplanar/coaxial seam with an adjacent face, heals/merges the seam.
 * - Otherwise defeatures the face(s) (holes, pockets, chamfers, fillets, lips) via `solid.removeFaces`.
 */
export function deleteSelectedHole(
  solids: TessellatedSolid[],
  explicitFaces?: PickedFace[],
): boolean {
  const picked = explicitFaces && explicitFaces.length > 0 ? explicitFaces : pickedFacesOf(useSelectionStore.getState().items);
  if (picked.length === 0) return false;
  const bodyId = picked[0].bodyId;
  const sameBody = picked.filter((item) => item.bodyId === bodyId);
  const solid = solids.find((s) => s.bodyId === bodyId);
  if (!solid) return false;

  const matchedMeshes: { face: PickedFace; mesh: TessellatedFaceMesh }[] = [];
  for (const face of sameBody) {
    const faceMesh = matchFaceMesh(solid, face);
    if (faceMesh) matchedMeshes.push({ face, mesh: faceMesh });
  }
  if (matchedMeshes.length === 0) return false;

  // Fusion-style smart Delete: a face split by a coplanar/coaxial seam heals the seam instead of failing removeFaces.
  if (matchedMeshes.some(({ mesh }) => hasCoplanarOrCoaxialNeighbor(solid, mesh))) {
    return healSelectedFaces(solids, sameBody);
  }

  const targets: { body: string; faceName: string; at: [number, number, number] }[] = [];
  for (const { face, mesh } of matchedMeshes) {
    if (sameBody.length === 1 && !isRemovableSolidFace(solid, mesh)) return false;
    const at = mesh.signature?.centroid ?? face.origin;
    targets.push({
      body: bodyId,
      faceName: face.faceName,
      at: [at[0], at[1], at[2]],
    });
  }
  if (targets.length === 0) return false;

  useDocumentStore.getState().dispatch({
    type: 'solid.removeFaces',
    version: 1,
    params: {
      body: bodyId,
      faces: targets,
    },
    meta: { source: 'ui', label: targets.length > 1 ? 'Delete Faces' : 'Delete Face' },
  });
  useSelectionStore.getState().setFace(null);
  return true;
}

function centroidOf(positions: ArrayLike<number>): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  let count = 0;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    x += positions[i];
    y += positions[i + 1];
    z += positions[i + 2];
    count += 1;
  }
  if (count === 0) return [0, 0, 0];
  return [x / count, y / count, z / count];
}

function averageNormal(normals: ArrayLike<number>, fallback: [number, number, number]): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i + 2 < normals.length; i += 3) {
    x += normals[i];
    y += normals[i + 1];
    z += normals[i + 2];
  }
  const length = Math.hypot(x, y, z);
  if (length < 1e-8) return fallback;
  return [x / length, y / length, z / length];
}

function distance(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function meshFor(
  solid: ResolvedSolid,
  name: string,
  signature: GeomSignature,
): ResolvedSolid['faces'][number] | undefined {
  const named = name.length > 0 ? solid.faces.filter((face) => face.faceName === name) : [];
  const pool = named.length > 0 ? named : solid.faces.filter((face) => face.faceName.length === 0);
  let best: ResolvedSolid['faces'][number] | undefined;
  let bestDistance = Infinity;
  for (const face of pool) {
    const at = face.signature?.centroid ?? centroidOf(face.positions);
    const gap = distance(signature.centroid, at);
    if (gap < bestDistance) {
      bestDistance = gap;
      best = face;
    }
  }
  if (!best) return undefined;
  if (named.length > 0) return best;
  return bestDistance <= 1 ? best : undefined;
}

function nameIsInTable(table: NameTable, ref: TopoRef): boolean {
  if (ref.signature.entity === 'face' && ref.name.length === 0) {
    return (table.unnamedFaces ?? []).length > 0;
  }
  const collection = ref.signature.entity === 'face' ? table.faces : ref.signature.entity === 'edge' ? table.edges : table.vertices;
  return collection.has(ref.name);
}

/**
 * After a rebuild, each topo pick is resolved against that body's name table.
 * An exact name or a signature match stays. A miss leaves the list.
 * The stored name is the resolved one, never a name the new table lacks.
 */
export function reresolveSelection(solids: ResolvedSolid[]): void {
  const items = useSelectionStore.getState().items;
  const next: SelectionItem[] = [];
  for (const item of items) {
    if (item.kind !== 'topo') {
      next.push(item);
      continue;
    }
    const solid = solids.find((entry) => entry.bodyId === item.ref.body);
    if (!solid) continue;
    const result = resolveTopoRef(item.ref.name, item.ref.signature, item.ref.policy, solid.nameTable);
    const entity = result.entities[0];
    if (result.status === 'error' || !entity) continue;
    const ref: TopoRef = {
      ...item.ref,
      name: entity.name,
      signature: entity.signature,
    };
    if (!nameIsInTable(solid.nameTable, ref)) continue;
    const warning = result.status === 'warning' ? result.message : undefined;
    if (ref.signature.entity !== 'face') {
      next.push({ kind: 'topo', ref, ...(warning ? { warning } : {}) });
      continue;
    }
    const mesh = meshFor(solid, ref.name, ref.signature);
    const previous = item.face;
    const normal = mesh ? averageNormal(mesh.normals, previous?.normal ?? [0, 0, 1]) : previous?.normal ?? [0, 0, 1];
    const face: FaceClick = {
      origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
      normal,
      ...(entity.name === item.ref.name && previous?.outline ? { outline: previous.outline } : {}),
      ...(mesh?.pickToken ? { pickToken: mesh.pickToken } : {}),
    };
    next.push({ kind: 'topo', ref, face, ...(warning ? { warning } : {}) });
  }
  useSelectionStore.setState({ items: next });
}

/**
 * Deletes all currently selected whole bodies and/or selected browser features
 * (sketches, construction planes, solid text) in a single undoable transaction.
 */
export function deleteSelectedBodiesAndFeatures(): boolean {
  const state = useSelectionStore.getState();
  const bodyIds = bodyIdsOf(state.items);
  const featIds = featureIdsOf(state.items);
  if (bodyIds.length === 0 && featIds.length === 0) return false;

  const doc = useDocumentStore.getState().document;
  const commands: Parameters<ReturnType<typeof useDocumentStore.getState>['dispatchTransaction']>[0]['commands'] = [];

  for (const id of bodyIds) {
    commands.push({
      type: 'body.delete',
      version: 1,
      params: { id },
      meta: { source: 'ui', label: 'Delete Body' },
    });
  }

  for (const id of featIds) {
    const feat = doc.features.find((f) => f.id === id);
    if (!feat) continue;
    commands.push({
      type: 'feature.delete',
      version: 1,
      params: { id },
      meta: { source: 'ui', label: feat.type === 'sketch' ? 'Delete Sketch' : 'Delete Feature' },
    });
  }

  if (commands.length === 0) return false;

  const label =
    bodyIds.length > 1 && featIds.length === 0
      ? `Delete ${bodyIds.length} Bodies`
      : featIds.length > 1 && bodyIds.length === 0
        ? `Delete ${featIds.length} Items`
        : commands.length > 1
          ? `Delete ${commands.length} Items`
          : commands[0]!.meta?.label ?? 'Delete';

  if (commands.length === 1) {
    useDocumentStore.getState().dispatch(commands[0]!);
  } else {
    useDocumentStore.getState().dispatchTransaction({ label, commands });
  }
  useSelectionStore.getState().clearBodies();
  useSelectionStore.getState().clearFeature();
  return true;
}

/**
 * Toggles visibility (hide if any is visible, otherwise show all) for all currently
 * selected whole bodies and/or selected browser features (sketches, construction planes).
 */
export function toggleSelectedVisibility(): boolean {
  const state = useSelectionStore.getState();
  const bodyIds = bodyIdsOf(state.items);
  const doc = useDocumentStore.getState().document;
  const featIds = featureIdsOf(state.items).filter((id) => {
    const f = doc.features.find((feat) => feat.id === id);
    return (
      !!f &&
      (f.type === 'sketch' ||
        f.type === 'construction.offsetPlane' ||
        f.type === 'construction.anglePlane' ||
        f.type === 'construction.midplane' ||
        f.type === 'construction.planeAlongPath' ||
        f.type === 'construction.planeTwoEdges' ||
        f.type === 'construction.planeThreePoints' ||
        f.type === 'construction.planeTangent')
    );
  });
  if (bodyIds.length === 0 && featIds.length === 0) return false;

  const anyBodyVisible = bodyIds.some((id) => doc.bodies[id]?.visible !== false);
  const anyFeatVisible = featIds.some((id) => {
    const f = doc.features.find((feat) => feat.id === id);
    return f ? f.visible !== false : false;
  });
  const nextVisible = !(anyBodyVisible || anyFeatVisible);

  if (bodyIds.length > 0) {
    useDocumentStore.getState().setBodiesVisible(bodyIds, nextVisible);
  }
  if (featIds.length > 0) {
    useDocumentStore.getState().setFeaturesVisible(featIds, nextVisible);
  }
  return true;
}
