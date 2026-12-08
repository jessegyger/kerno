import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { mintId } from '../core/document/edit';
import type { DocumentModel, FeatureNode } from '../core/document/types';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { signatureFromOrigin, topoFaceRef, type TopoRef } from '../core/naming/topoRef';
import type { TessellatedSolid } from '../kernel/adapter';
import { useKernelStore } from '../kernel/client';
import { documentRecipeKey } from '../core/document/recipe';
import { noteAcceptedSolidRecipe } from './solidTextPreview';
import { pickedFaceOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import {
  projectedFitScale,
  raycastSurfaceFrame,
  recenterSphereFrame,
  readActiveCameraViewBasis,
  surfaceFrameFromFace,
  uvToSurface,
  worldToSurfaceUv,
  type SolidWrapMode,
  type SurfaceTextFrame,
  type Vec3,
  type ViewPlaneFrame,
} from '../solid/surfaceText';
import { fontById, fontFileUrl } from './fonts';
import { readSketch } from './model';
import type { Uv } from './snaps';
import { useSketchStore } from './store';
import {
  bboxOfLoops,
  buildTextInBox,
  getCachedFont,
  loadFontFromUrl,
  recomputeText,
  recomputeTextSync,
  textBboxCenter,
  type SketchText,
} from './text';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface SolidTextTarget {
  bodyId: string;
  faceName: string;
  face: TopoRef;
  frame: SurfaceTextFrame;
  /** Session mesh id. An imported STEP face often has an empty kernel name. */
  pickToken?: string;
}

export interface PendingSolidTextPreview {
  target: SolidTextTarget;
  text: SketchText;
  depthText: string;
  wrapMode: SolidWrapMode;
  viewFrame: ViewPlaneFrame | null;
  prevGen: number;
}

export interface TextSessionState {
  active: boolean;
  mode: 'sketch' | 'solid';
  sketchId: string | null;
  activeTextId: string | null;
  liveText: SketchText | null;
  solidTarget: SolidTextTarget | null;
  solidText: SketchText | null;
  pendingSolidPreview: PendingSolidTextPreview | null;
  wrapMode: SolidWrapMode;
  viewFrame: ViewPlaneFrame | null;
  depthText: string;
  editingFeatureId: string | null;
  boxDraftStart: Uv | null;
  boxDraftEnd: Uv | null;
  content: string;
  fontId: string;
  bold: boolean;
  italic: boolean;
  tracking: number;
  angleDeg: number;
  sizeMmText: string;
  loading: boolean;
  error: string | null;
  /** Exact solid while selecting or placing. Off until the user turns it on. */
  brepPreview: boolean;
  /** Persist this solid text feature in fast Mesh mode (manifold-3d) instead of SMLib B-Rep. */
  meshMode: boolean;
  /** Opened from a solid-text feature that already exists on the body. */
  editingExisting: boolean;
  /** Body with that feature suppressed, so re-edit shows the mesh instead of the old solid. */
  droppedSolids: TessellatedSolid[] | null;

  open: () => void;
  close: () => void;
  cancel: () => void;
  clearPendingSolidPreview: () => void;
  setBoxDraft: (start: Uv | null, end: Uv | null) => void;
  pickSolidFace: (
    bodyId: string,
    faceName: string,
    hitPoint: Vec3,
    ref?: TopoRef,
    pickToken?: string,
  ) => void;
  clearSolidFace: () => void;
  redrawSolidBox: () => void;
  setWrapMode: (mode: SolidWrapMode) => void;
  aimViewFromCamera: () => void;
  placeBox: (a: Uv, b: Uv) => Promise<void>;
  selectText: (sketchId: string, text: SketchText) => void;
  editSolidFeature: (feature: FeatureNode) => void;
  previewLive: (text: SketchText) => void;
  commitLive: (label?: string) => void;
  applyStylePatch: (patch: {
    content?: string;
    fontId?: string;
    bold?: boolean;
    italic?: boolean;
    sizeMm?: number;
    tracking?: number;
    angleDeg?: number;
  }) => Promise<void>;
  setSizeMmText: (value: string) => void;
  setDepthText: (value: string) => void;
  setBrepPreview: (on: boolean) => void;
  setMeshMode: (on: boolean) => void;
  commitSolidText: () => void;
  deleteActive: () => void;
}

function currentActiveSketchId(): string | null {
  const sketch = useSketchStore.getState();
  if ((sketch.mode === 'sketch' || sketch.mode === 'draw') && sketch.sketchId) return sketch.sketchId;
  return null;
}

export function findActiveTextItem(state: TextSessionState): SketchText | null {
  if (state.liveText) return state.liveText;
  if (state.mode === 'solid') return state.solidText;
  if (!state.sketchId || !state.activeTextId) return null;
  const doc = useDocumentStore.getState().document;
  const feature = doc.features.find((f) => f.id === state.sketchId);
  const sk = feature ? readSketch(feature) : null;
  return (sk?.texts ?? []).find((t) => t.id === state.activeTextId) ?? null;
}

function faceCentroid(face: {
  positions: ArrayLike<number>;
  signature?: { centroid?: [number, number, number] };
}): Vec3 {
  const c = face.signature?.centroid;
  if (c) return [c[0], c[1], c[2]];
  let x = 0;
  let y = 0;
  let z = 0;
  let n = 0;
  const pos = face.positions;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    x += pos[i]!;
    y += pos[i + 1]!;
    z += pos[i + 2]!;
    n += 1;
  }
  if (n === 0) return [0, 0, 0];
  return [x / n, y / n, z / n];
}

function nearestFace<T extends { positions: ArrayLike<number>; signature?: { centroid?: [number, number, number] } }>(
  faces: T[],
  seed: Vec3,
): T | undefined {
  let best: T | undefined;
  let bestD = Infinity;
  for (const face of faces) {
    const c = faceCentroid(face);
    const d = (c[0] - seed[0]) ** 2 + (c[1] - seed[1]) ** 2 + (c[2] - seed[2]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = face;
    }
  }
  return best;
}

/**
 * The mesh the click means.
 * Imported STEP faces keep an empty kernel name, and several of them share that name.
 * A session pick token distinguishes them. A named face still matches its name.
 */
function matchTextFace<
  T extends {
    faceName: string;
    pickToken?: string;
    positions: ArrayLike<number>;
    signature?: { centroid?: [number, number, number] };
  },
>(faces: T[], faceName: string, seed: Vec3, pickToken?: string): T | undefined {
  if (pickToken) {
    const byToken = faces.find((face) => face.pickToken === pickToken);
    if (byToken) return byToken;
  }
  if (faceName) {
    const named = faces.filter((face) => face.faceName === faceName);
    if (named.length === 1) return named[0];
    if (named.length > 1) return nearestFace(named, seed);
    return undefined;
  }
  const unnamed = faces.filter((face) => face.faceName.length === 0);
  return nearestFace(unnamed.length > 0 ? unnamed : faces, seed);
}

function resolveSolidTargetFromFace(
  bodyId: string,
  faceName: string,
  seedWorld: Vec3,
  explicitRef?: TopoRef,
  pickToken?: string,
): SolidTextTarget | null {
  const solids = useKernelStore.getState().solids;
  const solid = solids.find((s) => s.bodyId === bodyId);
  if (!solid) return null;
  const face = matchTextFace(solid.faces, faceName, seedWorld, pickToken);
  if (!face) return null;
  const frame = surfaceFrameFromFace(face, seedWorld);
  const ref: TopoRef =
    explicitRef ?? topoFaceRef(bodyId, face.faceName, face.signature ?? signatureFromOrigin(seedWorld));
  const token = pickToken || face.pickToken;
  return { bodyId, faceName: face.faceName, face: ref, frame, ...(token ? { pickToken: token } : {}) };
}

function translateTextUv(text: SketchText, dx: number, dy: number): SketchText {
  const shift = ([u, v]: Uv): Uv => [u + dx, v + dy];
  const contours = text.contours.map((loop) => loop.map(shift));
  return {
    ...text,
    origin: shift(text.origin),
    contours,
    bbox: bboxOfLoops(contours),
  };
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function captureViewFrame(target: SolidTextTarget | null, anchorWorld?: Vec3): ViewPlaneFrame | null {
  if (!target) return null;
  const cam = readActiveCameraViewBasis();
  const baseSurf = uvToSurface(target.frame, 0, 0);
  if (!cam) {
    return {
      origin: anchorWorld ?? baseSurf.point,
      uDir: target.frame.uDir,
      vDir: target.frame.vDir,
      normal: baseSurf.normal,
    };
  }
  let origin = anchorWorld ?? baseSurf.point;
  // Ensure the anchor lies on the camera-facing side of spherical/cylindrical surfaces
  if (target.frame.kind === 'sphere') {
    const f = target.frame;
    const r = f.radius * f.outward;
    const frontPt: Vec3 = [
      f.center[0] + cam.normal[0] * r,
      f.center[1] + cam.normal[1] * r,
      f.center[2] + cam.normal[2] * r,
    ];
    if (!anchorWorld) {
      origin = frontPt;
    } else {
      const rel = [anchorWorld[0] - f.center[0], anchorWorld[1] - f.center[1], anchorWorld[2] - f.center[2]] as Vec3;
      if (dot3(rel, cam.normal) * f.outward <= 0.15 * f.radius) origin = frontPt;
    }
  } else if (target.frame.kind === 'cylinder') {
    const f = target.frame;
    const w0 = [origin[0] - f.center[0], origin[1] - f.center[1], origin[2] - f.center[2]] as Vec3;
    const along = dot3(w0, f.axis);
    const radVec = [w0[0] - f.axis[0] * along, w0[1] - f.axis[1] * along, w0[2] - f.axis[2] * along] as Vec3;
    const nPerp = [
      cam.normal[0] - f.axis[0] * dot3(cam.normal, f.axis),
      cam.normal[1] - f.axis[1] * dot3(cam.normal, f.axis),
      cam.normal[2] - f.axis[2] * dot3(cam.normal, f.axis),
    ] as Vec3;
    const nLen = Math.hypot(nPerp[0], nPerp[1], nPerp[2]);
    if (nLen > 1e-4 && dot3(radVec, cam.normal) * f.outward <= 0.15 * f.radius) {
      const s = (f.radius * f.outward) / nLen;
      origin = [
        f.center[0] + f.axis[0] * along + nPerp[0] * s,
        f.center[1] + f.axis[1] * along + nPerp[1] * s,
        f.center[2] + f.axis[2] * along + nPerp[2] * s,
      ];
    }
  }
  return {
    origin,
    uDir: cam.uDir,
    vDir: cam.vDir,
    normal: cam.normal,
  };
}

function fitProjectedText(target: SolidTextTarget, vf: ViewPlaneFrame, text: SketchText): SketchText {
  const scale = projectedFitScale(target.frame, vf, text.bbox);
  if (scale >= 0.995) return text;
  const c = textBboxCenter(text.bbox);
  const f = Math.max(0.05, scale);
  const scalePt = ([u, v]: Uv): Uv => [c[0] + (u - c[0]) * f, c[1] + (v - c[1]) * f];
  const contours = text.contours.map((loop) => loop.map(scalePt));
  return {
    ...text,
    origin: scalePt(text.origin),
    sizeMm: Math.max(0.5, text.sizeMm * f),
    contours,
    bbox: bboxOfLoops(contours),
  };
}

let trackedSketchTextId: string | null = null;
let trackedSolidTextId: string | null = null;
/** Bumped when a new text editing session starts, so a late commit cannot rewrite the next session. */
let textSessionGen = 0;
const solidIdByGen = new Map<number, string>();
let editEpoch = 0;
let editQueue: Promise<void> = Promise.resolve();
let pendingEdits = 0;
let beforeTextUndo: () => boolean = () => false;
/** Undo length when solid text editing started. Ctrl+Z closes the tool here instead of removing the solid. */
let textToolMark: number | null = null;
let sketchCancelUndoMark: number | null = null;
let undoChain: Promise<void> = Promise.resolve();
/** Feature whose B-rep we are removing while it is edited again. */
let dropSolidTextRequest: string | null = null;

function requestDroppedSolidText(featureId: string): void {
  dropSolidTextRequest = featureId;
  const doc = useDocumentStore.getState().document;
  useKernelStore.getState().regeneratePreview({
    ...doc,
    features: doc.features.map((feature) =>
      feature.id === featureId ? { ...feature, suppressed: true } : feature,
    ),
  });
}

useKernelStore.subscribe((state, prev) => {
  if (!dropSolidTextRequest) return;
  if (state.previewBusy || state.previewSolids === prev.previewSolids || !state.previewSolids) return;
  const featureId = dropSolidTextRequest;
  const session = useTextSession.getState();
  dropSolidTextRequest = null;
  if (
    !session.active ||
    session.mode !== 'solid' ||
    !session.editingExisting ||
    session.editingFeatureId !== featureId ||
    session.brepPreview
  ) {
    useKernelStore.getState().clearPreview();
    return;
  }
  useTextSession.setState({ droppedSolids: state.previewSolids });
  useKernelStore.getState().clearPreview();
});

export function registerBeforeTextUndo(fn: () => boolean): void {
  beforeTextUndo = fn;
}

function invalidateQueuedTextEdits(): void {
  editEpoch += 1;
}

let placementInFlight: Promise<unknown> = Promise.resolve();

/** Wait until every text edit queued so far has been written to the document. */
export function flushTextEdits(): Promise<void> {
  const wait = async () => {
    await placementInFlight;
    for (let i = 0; i < 32; i += 1) {
      const pending = editQueue;
      await pending;
      if (editQueue === pending) return;
    }
  };
  return wait();
}

function enqueueTextEdit(job: (epoch: number) => Promise<void> | void): void {
  const epoch = editEpoch;
  pendingEdits += 1;
  editQueue = editQueue.then(async () => {
    try {
      if (epoch !== editEpoch) return;
      await job(epoch);
    } catch (err) {
      if (epoch !== editEpoch) return;
      useTextSession.setState({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      pendingEdits = Math.max(0, pendingEdits - 1);
    }
  });
}

/**
 * Ctrl+Z while text is open.
 * A placement drag still in progress is cancelled, and that is the step.
 * A committed placement change is one document step.
 * Once those are gone, solid text closes the tool. The solid underneath stays until the next undo.
 */
export function stepTextUndo(): Promise<void> {
  const run = undoChain.then(async () => {
    const cancelledPlacement = beforeTextUndo();
    if (cancelledPlacement) return;
    await flushTextEdits();
    const session = useTextSession.getState();
    if (session.active && session.mode === 'solid' && textToolMark !== null) {
      if (useDocumentStore.getState().undoStack.length <= textToolMark) {
        session.close();
        return;
      }
    }
    useDocumentStore.getState().undo();
  });
  undoChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function sessionFieldsFromText(text: SketchText) {
  return {
    content: text.content,
    fontId: text.fontId,
    bold: text.bold,
    italic: text.italic,
    tracking: round2(text.tracking),
    angleDeg: round2(((text.angle ?? 0) * 180) / Math.PI),
    sizeMmText: String(round2(text.sizeMm)),
  };
}

function sameText(a: SketchText, b: SketchText): boolean {
  return (
    a.content === b.content &&
    a.fontId === b.fontId &&
    a.fontUrl === b.fontUrl &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.sizeMm === b.sizeMm &&
    a.tracking === b.tracking &&
    a.angle === b.angle &&
    a.origin[0] === b.origin[0] &&
    a.origin[1] === b.origin[1] &&
    a.bbox.min[0] === b.bbox.min[0] &&
    a.bbox.min[1] === b.bbox.min[1] &&
    a.bbox.max[0] === b.bbox.max[0] &&
    a.bbox.max[1] === b.bbox.max[1] &&
    JSON.stringify(a.contours) === JSON.stringify(b.contours)
  );
}

function depthKey(depth: unknown): string {
  if (typeof depth === 'string' || typeof depth === 'number') return String(depth).trim();
  if (depth && typeof depth === 'object' && 'expr' in depth) return String((depth as { expr: unknown }).expr).trim();
  return '';
}

function depthIsCommittable(value: string): boolean {
  try {
    const mm = lengthMm(value.trim() || '2', parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(mm) && Math.abs(mm) >= 1e-5;
  } catch {
    return false;
  }
}

function sketchTextInDoc(sketchId: string, textId: string): SketchText | null {
  const feature = useDocumentStore.getState().document.features.find((f) => f.id === sketchId);
  const sk = feature ? readSketch(feature) : null;
  return sk?.texts?.find((item) => item.id === textId) ?? null;
}

function solidTextFeature(id: string): FeatureNode | null {
  return useDocumentStore.getState().document.features.find((f) => f.id === id && f.type === 'solid.text') ?? null;
}

function textForWrappedCommit(captured: { featureId?: string | null; gen?: number }): SketchText | null {
  const same = captured.gen == null || captured.gen === textSessionGen;
  const id =
    captured.featureId ||
    (captured.gen != null ? (solidIdByGen.get(captured.gen) ?? null) : null) ||
    (same ? trackedSolidTextId : null);
  if (!id) return null;
  return (solidTextFeature(id)?.params.text as SketchText | undefined) ?? null;
}

function commitSketch(
  text: SketchText,
  label: string,
  captured?: { sketchId?: string | null; gen?: number },
): void {
  const session = useTextSession.getState();
  const same = captured?.gen == null || captured.gen === textSessionGen;
  const sketchId = captured?.sketchId || (same ? session.sketchId : null);
  const textId = text.id || (same ? session.activeTextId : null);
  if (!sketchId || !textId) {
    if (session.active && same) useTextSession.setState({ liveText: null, loading: false });
    return;
  }
  const next = { ...text, id: textId };
  const existing = sketchTextInDoc(sketchId, textId);
  if (existing && sameText(existing, next)) {
    if (session.active && same) useTextSession.setState({ activeTextId: textId, liveText: null, loading: false });
    return;
  }
  if (same) trackedSketchTextId = textId;
  useDocumentStore.getState().dispatch({
    type: 'sketch.updateText',
    version: 1,
    params: {
      sketch: sketchId,
      textId,
      patch: {
        content: next.content,
        fontId: next.fontId,
        fontFamily: next.fontFamily,
        fontUrl: next.fontUrl,
        sizeMm: next.sizeMm,
        bold: next.bold,
        italic: next.italic,
        tracking: next.tracking,
        angle: next.angle,
        origin: next.origin,
        lineHeight: next.lineHeight,
        scaleY: next.scaleY,
        contours: next.contours,
        bbox: next.bbox,
      },
    },
    meta: { source: 'ui', label },
  });
  if (session.active && same) useTextSession.setState({ activeTextId: textId, liveText: null, loading: false });
}

function commitWrapped(
  text: SketchText,
  label: string,
  captured?: {
    wrapMode?: SolidWrapMode;
    viewFrame?: ViewPlaneFrame | null;
    depthText?: string;
    target?: SolidTextTarget | null;
    featureId?: string | null;
    gen?: number;
  },
): void {
  const session = useTextSession.getState();
  const gen = captured?.gen;
  const same = gen == null || gen === textSessionGen;
  const target = (same ? session.solidTarget : null) ?? captured?.target ?? null;
  if (!target) {
    if (session.active && same) useTextSession.setState({ solidText: text, liveText: null, loading: false });
    return;
  }
  const remembered = gen != null ? (solidIdByGen.get(gen) ?? null) : null;
  let id =
    (same ? session.editingFeatureId : null) ||
    captured?.featureId ||
    remembered ||
    (same ? trackedSolidTextId : null);
  if (!id) id = mintId('txt3d_');
  if (gen != null) solidIdByGen.set(gen, id);
  if (same) trackedSolidTextId = id;
  const wrapMode = captured?.wrapMode ?? session.wrapMode;
  const viewFrame =
    captured && 'viewFrame' in captured ? (captured.viewFrame ?? null) : session.viewFrame;
  const depth = (captured?.depthText ?? session.depthText).trim() || '2';
  const existing = solidTextFeature(id);
  const existingText = existing?.params.text as SketchText | undefined;
  const existingWrap = existing?.params.wrapMode ?? 'flat';
  const existingView = existing ? JSON.stringify(existing.params.viewFrame ?? null) : null;
  const nextView = JSON.stringify(wrapMode === 'view' ? viewFrame : null);
  const nextRep: 'brep' | 'mesh' = session.meshMode ? 'mesh' : 'brep';
  const existingRep: 'brep' | 'mesh' = existing?.params.representation === 'mesh' ? 'mesh' : 'brep';
  if (
    existing &&
    existingText &&
    sameText(existingText, text) &&
    depthKey(existing.params.depth) === depth &&
    existingWrap === wrapMode &&
    existingView === nextView &&
    existingRep === nextRep
  ) {
    if (session.active && same) {
      useTextSession.setState({ editingFeatureId: id, solidText: text, liveText: null, loading: false });
    }
    return;
  }
  useDocumentStore.getState().dispatch({
    type: 'solid.text',
    version: 1,
    params: {
      id,
      bodyId: target.bodyId,
      face: target.face,
      frame: target.frame,
      wrapMode,
      ...(wrapMode === 'view' && viewFrame ? { viewFrame } : {}),
      text,
      depth,
      representation: nextRep,
    },
    meta: { source: 'ui', label: existing ? label : 'Solid Text' },
  });
  if (session.active && same) {
    useTextSession.setState({ editingFeatureId: id, solidText: text, liveText: null, loading: false });
  }
}

function queueWrapped(
  text: SketchText | null,
  label: string,
  captured: { wrapMode: SolidWrapMode; viewFrame: ViewPlaneFrame | null; depthText?: string },
): void {
  if (!text) return;
  const snapshot = text;
  const session = useTextSession.getState();
  const frozen = {
    ...captured,
    target: session.solidTarget,
    featureId: session.editingFeatureId ?? trackedSolidTextId,
    gen: textSessionGen,
  };
  enqueueTextEdit(() => {
    commitWrapped(snapshot, label, frozen);
  });
}

function deleteWrappedFeature(id = useTextSession.getState().editingFeatureId ?? trackedSolidTextId): void {
  if (!id || !solidTextFeature(id)) return;
  useDocumentStore.getState().dispatch({
    type: 'feature.delete',
    version: 1,
    params: { id },
    meta: { source: 'ui', label: 'Delete Solid Text' },
  });
}

function syncTextSession(doc: DocumentModel): void {
  invalidateQueuedTextEdits();
  const session = useTextSession.getState();
  if (!session.active) return;
  if (session.mode === 'sketch') {
    const sketchId = session.sketchId;
    const textId = session.activeTextId ?? trackedSketchTextId;
    if (!sketchId || !textId) return;
    const feature = doc.features.find((item) => item.id === sketchId);
    const sk = feature ? readSketch(feature) : null;
    const text = sk?.texts?.find((item) => item.id === textId) ?? null;
    if (!text) {
      if (session.activeTextId || session.liveText) {
        useTextSession.setState({ activeTextId: null, liveText: null, loading: false });
      }
      return;
    }
    trackedSketchTextId = text.id;
    const fields = sessionFieldsFromText(text);
    if (
      session.activeTextId !== text.id ||
      session.liveText ||
      session.content !== fields.content ||
      session.fontId !== fields.fontId ||
      session.bold !== fields.bold ||
      session.italic !== fields.italic ||
      session.tracking !== fields.tracking ||
      session.angleDeg !== fields.angleDeg ||
      session.sizeMmText !== fields.sizeMmText
    ) {
      useTextSession.setState({ activeTextId: text.id, liveText: null, loading: false, error: null, ...fields });
    }
    return;
  }
  const id = session.editingFeatureId ?? trackedSolidTextId;
  if (!id) return;
  const feature = doc.features.find((item) => item.id === id && item.type === 'solid.text');
  if (!feature) {
    if (session.solidText || session.liveText) {
      useTextSession.setState({ solidText: null, liveText: null, loading: false });
    }
    return;
  }
  const text = feature.params.text as SketchText;
  const rawMode = feature.params.wrapMode;
  const wrapMode: SolidWrapMode =
    rawMode === 'view' || rawMode === 'flat' || rawMode === 'curved' ? rawMode : 'flat';
  const viewFrame = (feature.params.viewFrame as ViewPlaneFrame | undefined) ?? null;
  const depthText = depthKey(feature.params.depth) || '2';
  const face = feature.params.face as TopoRef;
  const frame = feature.params.frame as SurfaceTextFrame;
  const bodyId = String(feature.params.bodyId ?? '');
  const faceName = face?.kind === 'topo' ? face.name : (session.solidTarget?.faceName ?? '');
  const fields = sessionFieldsFromText(text);
  trackedSolidTextId = id;
  useTextSession.setState({
    editingFeatureId: id,
    solidText: text,
    liveText: null,
    loading: false,
    error: null,
    wrapMode,
    viewFrame,
    depthText,
    solidTarget: face && frame ? { bodyId, faceName, face, frame } : session.solidTarget,
    ...fields,
  });
}

export const useTextSession = create<TextSessionState>((set, get) => ({
  active: false,
  mode: 'sketch',
  sketchId: null,
  activeTextId: null,
  liveText: null,
  solidTarget: null,
  solidText: null,
  pendingSolidPreview: null,
  wrapMode: 'flat',
  viewFrame: null,
  depthText: '2',
  editingFeatureId: null,
  boxDraftStart: null,
  boxDraftEnd: null,
  content: 'Text',
  fontId: 'inter',
  bold: false,
  italic: false,
  tracking: 0,
  angleDeg: 0,
  sizeMmText: '12',
  loading: false,
  error: null,
  brepPreview: false,
  meshMode: false,
  editingExisting: false,
  droppedSolids: null,

  open: () => {
    activateTool('text', 'Draw');
    textSessionGen += 1;
    const sketchId = currentActiveSketchId();
    if (sketchId) {
      textToolMark = null;
      trackedSketchTextId = null;
      sketchCancelUndoMark = useDocumentStore.getState().undoStack.length;
      useSelectionStore.getState().clearRegions();
      useSelectionStore.getState().hoverRegion(null);
      useSelectionStore.getState().setFace(null);
      set({
        active: true,
        mode: 'sketch',
        sketchId,
        activeTextId: null,
        liveText: null,
        solidTarget: null,
        solidText: null,
        pendingSolidPreview: null,
        viewFrame: null,
        editingFeatureId: null,
        boxDraftStart: null,
        boxDraftEnd: null,
        error: null,
        brepPreview: false,
        meshMode: false,
        editingExisting: false,
        droppedSolids: null,
      });
      return;
    }

    trackedSolidTextId = null;
    textToolMark = useDocumentStore.getState().undoStack.length;
    // Solid mode: use an already-selected face if present, otherwise wait for face pick.
    const picked = pickedFaceOf(useSelectionStore.getState().items);
    const solidTarget = picked
      ? resolveSolidTargetFromFace(
          picked.bodyId,
          picked.faceName,
          picked.origin,
          picked.ref,
          picked.pickToken,
        )
      : null;

    set({
      active: true,
      mode: 'solid',
      sketchId: null,
      activeTextId: null,
      liveText: null,
      solidTarget,
      solidText: null,
      pendingSolidPreview: null,
      wrapMode: 'flat',
      viewFrame: captureViewFrame(solidTarget),
      depthText: '2',
      editingFeatureId: null,
      boxDraftStart: null,
      boxDraftEnd: null,
      error: null,
      brepPreview: false,
      meshMode: false,
      editingExisting: false,
      droppedSolids: null,
    });
  },

  close: () => {
    deactivateTool('text');
    textToolMark = null;
    trackedSketchTextId = null;
    sketchCancelUndoMark = null;
    set({
      active: false,
      activeTextId: null,
      liveText: null,
      solidTarget: null,
      solidText: null,
      viewFrame: null,
      editingFeatureId: null,
      boxDraftStart: null,
      boxDraftEnd: null,
      loading: false,
      error: null,
      brepPreview: false,
      meshMode: false,
      editingExisting: false,
      droppedSolids: null,
    });
    dropSolidTextRequest = null;
  },

  cancel: () => {
    const { mode } = get();
    const mark = sketchCancelUndoMark;
    sketchCancelUndoMark = null;
    if (mode === 'sketch' && mark !== null) {
      const store = useDocumentStore.getState();
      while (useDocumentStore.getState().undoStack.length > mark) {
        store.undo();
      }
    }
    get().close();
  },

  clearPendingSolidPreview: () => set({ pendingSolidPreview: null }),

  setBoxDraft: (start, end) => set({ boxDraftStart: start, boxDraftEnd: end }),

  pickSolidFace: (bodyId, faceName, hitPoint, ref, pickToken) => {
    const target = resolveSolidTargetFromFace(bodyId, faceName, hitPoint, ref, pickToken);
    if (!target) return;
    set({
      mode: 'solid',
      solidTarget: target,
      solidText: null,
      liveText: null,
      pendingSolidPreview: null,
      viewFrame: captureViewFrame(target),
      boxDraftStart: null,
      boxDraftEnd: null,
      error: null,
    });
  },

  clearSolidFace: () => {
    const id = get().editingFeatureId ?? trackedSolidTextId;
    const gen = textSessionGen;
    enqueueTextEdit(() => {
      deleteWrappedFeature(id);
      if (gen !== textSessionGen) return;
      useTextSession.setState({
        mode: 'solid',
        solidTarget: null,
        solidText: null,
        liveText: null,
        viewFrame: null,
        boxDraftStart: null,
        boxDraftEnd: null,
        error: null,
      });
    });
  },

  redrawSolidBox: () => {
    const id = get().editingFeatureId ?? trackedSolidTextId;
    const gen = textSessionGen;
    enqueueTextEdit(() => {
      deleteWrappedFeature(id);
      if (gen !== textSessionGen) return;
      useTextSession.setState({
        solidText: null,
        liveText: null,
        boxDraftStart: null,
        boxDraftEnd: null,
        error: null,
      });
    });
  },

  setWrapMode: (nextMode) => {
    const { wrapMode: prevMode, solidTarget, viewFrame, solidText, liveText } = get();
    if (!solidTarget) {
      set({ wrapMode: nextMode });
      return;
    }
    const activeText = liveText ?? solidText;

    if (nextMode === 'view') {
      let anchorWorld: Vec3 | undefined;
      let nextText = activeText;
      if (activeText) {
        const c = textBboxCenter(activeText.bbox);
        if (prevMode === 'view' && viewFrame) {
          const rayPt: Vec3 = [
            viewFrame.origin[0] + viewFrame.uDir[0] * c[0] + viewFrame.vDir[0] * c[1],
            viewFrame.origin[1] + viewFrame.uDir[1] * c[0] + viewFrame.vDir[1] * c[1],
            viewFrame.origin[2] + viewFrame.uDir[2] * c[0] + viewFrame.vDir[2] * c[1],
          ];
          const hit = raycastSurfaceFrame(solidTarget.frame, rayPt, [-viewFrame.normal[0], -viewFrame.normal[1], -viewFrame.normal[2]], viewFrame.origin);
          anchorWorld = hit ? hit.point : rayPt;
        } else {
          anchorWorld = uvToSurface(solidTarget.frame, c[0], c[1]).point;
        }
        nextText = translateTextUv(activeText, -c[0], -c[1]);
      }
      const nextView = captureViewFrame(solidTarget, anchorWorld);
      if (nextText && nextView) {
        nextText = fitProjectedText(solidTarget, nextView, nextText);
      }
      set({
        wrapMode: 'view',
        viewFrame: nextView,
        ...(nextText
          ? { solidText: nextText, liveText: null, sizeMmText: String(round2(nextText.sizeMm)) }
          : {}),
      });
      queueWrapped(nextText, 'Edit Solid Text', { wrapMode: 'view', viewFrame: nextView, depthText: get().depthText });
      return;
    }

    // Switching from Projected back to Wrapped ('flat') or Curved Letters ('curved')
    if (prevMode === 'view' && activeText && viewFrame) {
      const c = textBboxCenter(activeText.bbox);
      const rayPt: Vec3 = [
        viewFrame.origin[0] + viewFrame.uDir[0] * c[0] + viewFrame.vDir[0] * c[1],
        viewFrame.origin[1] + viewFrame.uDir[1] * c[0] + viewFrame.vDir[1] * c[1],
        viewFrame.origin[2] + viewFrame.uDir[2] * c[0] + viewFrame.vDir[2] * c[1],
      ];
      const hit = raycastSurfaceFrame(
        solidTarget.frame,
        rayPt,
        [-viewFrame.normal[0], -viewFrame.normal[1], -viewFrame.normal[2]],
        viewFrame.origin,
      );
      const targetUv = worldToSurfaceUv(solidTarget.frame, hit ? hit.point : rayPt);
      const shifted = translateTextUv(activeText, targetUv[0] - c[0], targetUv[1] - c[1]);
      set({ wrapMode: nextMode, solidText: shifted, liveText: null });
      queueWrapped(shifted, 'Edit Solid Text', { wrapMode: nextMode, viewFrame, depthText: get().depthText });
      return;
    }

    set({ wrapMode: nextMode });
    queueWrapped(activeText, 'Edit Solid Text', { wrapMode: nextMode, viewFrame, depthText: get().depthText });
  },

  aimViewFromCamera: () => {
    const { solidTarget, viewFrame, solidText, liveText } = get();
    if (!solidTarget) return;
    const activeText = liveText ?? solidText;
    let anchorWorld: Vec3 | undefined;
    let nextText = activeText;
    if (activeText && viewFrame) {
      const c = textBboxCenter(activeText.bbox);
      const rayPt: Vec3 = [
        viewFrame.origin[0] + viewFrame.uDir[0] * c[0] + viewFrame.vDir[0] * c[1],
        viewFrame.origin[1] + viewFrame.uDir[1] * c[0] + viewFrame.vDir[1] * c[1],
        viewFrame.origin[2] + viewFrame.uDir[2] * c[0] + viewFrame.vDir[2] * c[1],
      ];
      const hit = raycastSurfaceFrame(
        solidTarget.frame,
        rayPt,
        [-viewFrame.normal[0], -viewFrame.normal[1], -viewFrame.normal[2]],
        viewFrame.origin,
      );
      anchorWorld = hit ? hit.point : rayPt;
      nextText = translateTextUv(activeText, -c[0], -c[1]);
    }
    const nextView = captureViewFrame(solidTarget, anchorWorld);
    if (nextText && nextView) {
      nextText = fitProjectedText(solidTarget, nextView, nextText);
    }
    set({
      wrapMode: 'view',
      viewFrame: nextView,
      ...(nextText
        ? { solidText: nextText, liveText: null, sizeMmText: String(round2(nextText.sizeMm)) }
        : {}),
    });
    queueWrapped(nextText, 'Edit Solid Text', { wrapMode: 'view', viewFrame: nextView, depthText: get().depthText });
  },

  placeBox: (a, b) => {
    const run = (async () => {
    const state = get();
    const placedGen = textSessionGen;
    const { content, fontId, bold, italic, tracking } = state;
    const font = fontById(fontId);
    const fontUrl = fontFileUrl(font, bold, italic);
    const id = mintId('txt_');
    set({ loading: true, error: null, boxDraftStart: null, boxDraftEnd: null });

    try {
      const text = await buildTextInBox(
        id,
        a,
        b,
        {
          content: content.trim() ? content : 'Text',
          fontId: font.id,
          fontFamily: font.family,
          fontUrl,
          sizeMm: 12,
          bold,
          italic,
          tracking,
          lineHeight: 1.2,
          scaleY: 1,
        },
        font,
      );

      if (state.mode === 'solid') {
        let nextTarget = state.solidTarget;
        let fitted =
          state.wrapMode === 'view' && state.solidTarget && state.viewFrame
            ? fitProjectedText(state.solidTarget, state.viewFrame, text)
            : text;
        // On a sphere in Wrapped / Curved Letters mode, re-center the sphere frame onto the
        // midpoint of the drawn text box aligned with camera up so off-center boxes wrap
        // symmetrically along a level great circle instead of drooping on one side.
        if (state.wrapMode !== 'view' && nextTarget && nextTarget.frame.kind === 'sphere') {
          const c = textBboxCenter(fitted.bbox);
          if (Math.hypot(c[0], c[1]) > 1e-3) {
            const midSurf = uvToSurface(nextTarget.frame, c[0], c[1]);
            const centeredFrame = recenterSphereFrame(nextTarget.frame, midSurf.point);
            nextTarget = { ...nextTarget, frame: centeredFrame };
            fitted = translateTextUv(fitted, -c[0], -c[1]);
          }
        }
        if (placedGen === textSessionGen) {
          set({
            solidTarget: nextTarget,
            sizeMmText: String(round2(fitted.sizeMm)),
            angleDeg: 0,
            content: fitted.content,
            loading: false,
          });
        }
        commitWrapped(fitted, 'Solid Text', {
          wrapMode: state.wrapMode,
          viewFrame: state.viewFrame,
          depthText: state.depthText,
          target: nextTarget,
          gen: placedGen,
        });
        return;
      }

      const sketchId = state.sketchId ?? currentActiveSketchId();
      if (!sketchId) {
        set({ loading: false, error: 'Open a sketch or pick a solid face first.' });
        return;
      }
      useDocumentStore.getState().dispatch({
        type: 'sketch.addText',
        version: 1,
        params: { sketch: sketchId, text },
        meta: { source: 'ui', label: 'Add Sketch Text' },
      });
      if (placedGen === textSessionGen) {
        trackedSketchTextId = id;
        set({
          sketchId,
          activeTextId: id,
          liveText: null,
          sizeMmText: String(round2(text.sizeMm)),
          angleDeg: 0,
          loading: false,
        });
      }
    } catch (err) {
      if (placedGen === textSessionGen) {
        set({
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    })();
    placementInFlight = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  },

  selectText: (sketchId, text) => {
    activateTool('text', 'Draw');
    textSessionGen += 1;
    trackedSketchTextId = text.id;
    trackedSolidTextId = null;
    textToolMark = null;
    sketchCancelUndoMark = useDocumentStore.getState().undoStack.length;
    void loadFontFromUrl(text.fontUrl).catch(() => undefined);
    set({
      active: true,
      mode: 'sketch',
      sketchId,
      activeTextId: text.id,
      liveText: null,
      solidTarget: null,
      solidText: null,
      editingFeatureId: null,
      boxDraftStart: null,
      boxDraftEnd: null,
      content: text.content,
      fontId: text.fontId,
      bold: text.bold,
      italic: text.italic,
      tracking: round2(text.tracking),
      angleDeg: round2((text.angle * 180) / Math.PI),
      sizeMmText: String(round2(text.sizeMm)),
      error: null,
      brepPreview: false,
      meshMode: false,
      editingExisting: false,
      droppedSolids: null,
    });
  },

  editSolidFeature: (feature) => {
    const bodyId = String(feature.params.bodyId ?? '');
    const face = feature.params.face as TopoRef | undefined;
    const frame = feature.params.frame as SurfaceTextFrame | undefined;
    const text = feature.params.text as SketchText | undefined;
    const depth = feature.params.depth;
    if (!bodyId || !face || !frame || !text) return;
    activateTool('text', 'Draw');
    textSessionGen += 1;
    trackedSolidTextId = feature.id;
    solidIdByGen.set(textSessionGen, feature.id);
    textToolMark = useDocumentStore.getState().undoStack.length;
    trackedSketchTextId = null;
    void loadFontFromUrl(text.fontUrl).catch(() => undefined);
    const faceName = face.kind === 'topo' ? face.name : '';
    const depthStr =
      typeof depth === 'string' || typeof depth === 'number'
        ? String(depth)
        : depth && typeof depth === 'object' && 'expr' in depth
          ? String((depth as { expr: unknown }).expr)
          : '2';
    const rawMode = feature.params.wrapMode;
    const wrapMode: SolidWrapMode =
      rawMode === 'view' || rawMode === 'flat' || rawMode === 'curved' ? rawMode : 'flat';
    const rawView = feature.params.viewFrame as ViewPlaneFrame | undefined;
    const viewFrame = rawView ?? captureViewFrame({ bodyId, faceName, face, frame });
    set({
      active: true,
      mode: 'solid',
      sketchId: null,
      activeTextId: null,
      liveText: null,
      solidTarget: { bodyId, faceName, face, frame },
      solidText: text,
      wrapMode,
      viewFrame,
      depthText: depthStr,
      editingFeatureId: feature.id,
      boxDraftStart: null,
      boxDraftEnd: null,
      content: text.content,
      fontId: text.fontId,
      bold: text.bold,
      italic: text.italic,
      tracking: round2(text.tracking),
      angleDeg: round2((text.angle * 180) / Math.PI),
      sizeMmText: String(round2(text.sizeMm)),
      error: null,
      brepPreview: false,
      meshMode: feature.params.representation === 'mesh',
      editingExisting: true,
      droppedSolids: null,
    });
    requestDroppedSolidText(feature.id);
  },

  previewLive: (text) => {
    set({
      liveText: text,
      sizeMmText: String(round2(text.sizeMm)),
      tracking: round2(text.tracking),
      angleDeg: round2((text.angle * 180) / Math.PI),
    });
  },

  commitLive: (label) => {
    const { liveText, mode } = get();
    if (!liveText) return;
    const snapshot = liveText;
    const stepLabel = label ?? (mode === 'solid' ? 'Edit Solid Text' : 'Edit Sketch Text');
    const captured = {
      wrapMode: get().wrapMode,
      viewFrame: get().viewFrame,
      depthText: get().depthText,
      target: get().solidTarget,
      featureId: get().editingFeatureId ?? trackedSolidTextId,
      gen: textSessionGen,
      sketchId: get().sketchId,
    };
    enqueueTextEdit(() => {
      if (mode === 'solid') commitWrapped(snapshot, stepLabel, captured);
      else commitSketch(snapshot, stepLabel, captured);
    });
  },

  applyStylePatch: async (patch) => {
    const state = get();
    const nextContent = patch.content !== undefined ? patch.content : state.content;
    const nextFontId = patch.fontId !== undefined ? patch.fontId : state.fontId;
    const nextBold = patch.bold !== undefined ? patch.bold : state.bold;
    const nextItalic = patch.italic !== undefined ? patch.italic : state.italic;
    const nextTracking = patch.tracking !== undefined ? patch.tracking : state.tracking;
    const nextAngleDeg = patch.angleDeg !== undefined ? patch.angleDeg : state.angleDeg;

    set({
      content: nextContent,
      fontId: nextFontId,
      bold: nextBold,
      italic: nextItalic,
      tracking: nextTracking,
      angleDeg: nextAngleDeg,
      ...(patch.sizeMm !== undefined ? { sizeMmText: String(round2(patch.sizeMm)) } : {}),
      error: null,
    });

    const mode = state.mode;
    const label = mode === 'solid' ? 'Edit Solid Text' : 'Edit Sketch Text';
    const fallback = findActiveTextItem(state);
    const captured = {
      wrapMode: state.wrapMode,
      viewFrame: state.viewFrame,
      depthText: state.depthText,
      target: state.solidTarget,
      featureId: state.editingFeatureId ?? trackedSolidTextId,
      gen: textSessionGen,
      sketchId: state.sketchId,
    };
    enqueueTextEdit(async (epoch) => {
      const fromDoc =
        mode === 'solid'
          ? textForWrappedCommit(captured)
          : captured.sketchId && fallback
            ? sketchTextInDoc(captured.sketchId, fallback.id)
            : null;
      const current = findActiveTextItem(useTextSession.getState()) ?? fromDoc ?? fallback;
      if (!current) return;
      const fontId = patch.fontId ?? current.fontId;
      const bold = patch.bold ?? current.bold;
      const italic = patch.italic ?? current.italic;
      const contentRaw = patch.content !== undefined ? patch.content : current.content;
      const content = contentRaw.trim() ? contentRaw : 'Text';
      const tracking = patch.tracking !== undefined ? patch.tracking : current.tracking;
      const angleDeg = patch.angleDeg !== undefined ? patch.angleDeg : ((current.angle ?? 0) * 180) / Math.PI;
      const sizeMm = Math.max(0.5, patch.sizeMm ?? current.sizeMm);
      const angle = (angleDeg * Math.PI) / 180;
      const font = fontById(fontId);
      const fontUrl = fontFileUrl(font, bold, italic);
      const style = {
        content,
        fontId: font.id,
        fontFamily: font.family,
        fontUrl,
        sizeMm,
        bold,
        italic,
        tracking,
        lineHeight: current.lineHeight,
        scaleY: current.scaleY,
        angle,
      };
      const cached = getCachedFont(fontUrl);
      if (!cached) useTextSession.setState({ loading: true });
      const geometry = cached
        ? recomputeTextSync(style, current.origin, cached)
        : await recomputeText(style, current.origin);
      if (epoch !== editEpoch) return;
      const updated: SketchText = { ...current, ...style, contours: geometry.contours, bbox: geometry.bbox };
      if (mode === 'solid') commitWrapped(updated, label, captured);
      else commitSketch(updated, label, captured);
    });
  },

  setSizeMmText: (value) => set({ sizeMmText: value }),
  setBrepPreview: (on) => {
    set({ brepPreview: on });
    if (on) {
      dropSolidTextRequest = null;
      useKernelStore.getState().clearPreview();
      return;
    }
    const session = get();
    if (session.editingExisting && session.editingFeatureId && !session.droppedSolids) {
      requestDroppedSolidText(session.editingFeatureId);
    }
  },
  setMeshMode: (on) => {
    set({ meshMode: on });
  },
  setDepthText: (value) => {
    set({ depthText: value });
    const session = get();
    if (session.mode !== 'solid' || !session.solidTarget) return;
    const text = session.liveText ?? session.solidText;
    if (!text || !depthIsCommittable(value)) return;
    const snapshot = text;
    const captured = {
      wrapMode: session.wrapMode,
      viewFrame: session.viewFrame,
      depthText: value.trim() || '2',
      target: session.solidTarget,
      featureId: session.editingFeatureId ?? trackedSolidTextId,
      gen: textSessionGen,
    };
    enqueueTextEdit(() => {
      const latest = findActiveTextItem(useTextSession.getState()) ?? textForWrappedCommit(captured) ?? snapshot;
      commitWrapped(latest, 'Edit Solid Text', captured);
    });
  },

  commitSolidText: () => {
    const session = get();
    const text = session.liveText ?? session.solidText;
    const target = session.solidTarget;
    const captured = {
      wrapMode: session.wrapMode,
      viewFrame: session.viewFrame,
      depthText: session.depthText,
      target,
      featureId: session.editingFeatureId ?? trackedSolidTextId,
      gen: textSessionGen,
    };
    enqueueTextEdit(() => {
      if (target && text) commitWrapped(text, 'Edit Solid Text', captured);
      if (captured.gen !== textSessionGen) return;
      const latest = useTextSession.getState();
      const shown = latest.solidText ?? text;
      if (target && shown) {
        useTextSession.setState({
          pendingSolidPreview: {
            target,
            text: shown,
            depthText: (latest.depthText || captured.depthText).trim() || '2',
            wrapMode: latest.wrapMode,
            viewFrame: latest.viewFrame,
            prevGen: useKernelStore.getState().generation,
          },
        });
      }
      const doc = useDocumentStore.getState().document;
      noteAcceptedSolidRecipe(documentRecipeKey(doc));
      dropSolidTextRequest = null;
      useKernelStore.getState().clearPreview();
      useKernelStore.getState().regenerate(doc);
      useTextSession.getState().close();
    });
  },

  deleteActive: () => {
    const { mode, sketchId, activeTextId } = get();
    if (mode === 'solid') {
      const id = get().editingFeatureId ?? trackedSolidTextId;
      const gen = textSessionGen;
      enqueueTextEdit(() => {
        deleteWrappedFeature(id);
        if (gen !== textSessionGen) return;
        useTextSession.setState({ solidText: null, liveText: null });
      });
      return;
    }
    if (!sketchId || !activeTextId) return;
    useDocumentStore.getState().dispatch({
      type: 'sketch.deleteText',
      version: 1,
      params: { sketch: sketchId, textId: activeTextId },
      meta: { source: 'ui', label: 'Delete Sketch Text' },
    });
    set({ activeTextId: null, liveText: null });
  },
}));

registerToolSession({
  id: 'text',
  section: 'Draw',
  isActive: () => useTextSession.getState().active,
  close: () => useTextSession.getState().close(),
});

useDocumentStore.subscribe((state, prev) => {
  if (state.document === prev.document) return;
  if (state.lastAction !== 'undo' && state.lastAction !== 'redo') return;
  syncTextSession(state.document);
});

/**
 * Duplicates a SketchText entity inside its sketch, shifted slightly so the user
 * can immediately grab/drag the copy to its new location and edit it.
 */
export function duplicateSketchText(
  sketchId: string,
  textId: string,
  offsetUv?: [number, number],
): SketchText | null {
  const src = sketchTextInDoc(sketchId, textId);
  if (!src) return null;
  const dx = offsetUv ? offsetUv[0] : 4;
  const dy = offsetUv ? offsetUv[1] : -Math.max(4, src.sizeMm * 1.15);
  const shift = (p: Uv): Uv => [p[0] + dx, p[1] + dy];
  const nextId = `txt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const copy: SketchText = {
    ...src,
    id: nextId,
    origin: shift(src.origin),
    contours: src.contours.map((loop) => loop.map(shift)),
    bbox: { min: shift(src.bbox.min), max: shift(src.bbox.max) },
  };
  useDocumentStore.getState().dispatch({
    type: 'sketch.addText',
    version: 1,
    params: { sketch: sketchId, text: copy },
    meta: { source: 'ui', label: 'Duplicate Sketch Text' },
  });
  return copy;
}

/**
 * Duplicates a solid.text feature on the same face, shifted next to the original
 * so the user can place multiple copies quickly.
 */
export function duplicateSolidText(
  featureId: string,
  offsetUv?: [number, number],
): FeatureNode | null {
  const srcFeature = solidTextFeature(featureId);
  if (!srcFeature) return null;
  const srcText = srcFeature.params.text as SketchText | undefined;
  if (!srcText) return null;
  const width = Math.max(srcText.bbox.max[0] - srcText.bbox.min[0], srcText.sizeMm);
  const dx = offsetUv ? offsetUv[0] : width + 4;
  const dy = offsetUv ? offsetUv[1] : 0;
  const nextId = mintId('txt3d_');
  const shifted = translateTextUv(srcText, dx, dy);
  const nextText: SketchText = { ...shifted, id: nextId };
  useDocumentStore.getState().dispatch({
    type: 'solid.text',
    version: 1,
    params: {
      id: nextId,
      bodyId: srcFeature.params.bodyId,
      face: srcFeature.params.face,
      frame: srcFeature.params.frame,
      wrapMode: srcFeature.params.wrapMode ?? 'flat',
      ...(srcFeature.params.viewFrame ? { viewFrame: srcFeature.params.viewFrame } : {}),
      text: nextText,
      depth: srcFeature.params.depth,
      ...(srcFeature.params.representation === 'mesh' ? { representation: 'mesh' } : {}),
    },
    meta: { source: 'ui', label: 'Duplicate Text' },
  });
  return (
    useDocumentStore
      .getState()
      .document.features.find((f) => f.id === nextId && f.type === 'solid.text') ?? null
  );
}

