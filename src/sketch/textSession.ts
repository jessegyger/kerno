import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { mintId } from '../core/document/edit';
import type { DocumentModel, FeatureNode } from '../core/document/types';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { signatureFromOrigin, topoFaceRef, type TopoRef } from '../core/naming/topoRef';
import type { TessellatedSolid } from '../kernel/adapter';
import { tessellateDocumentSolids, useKernelStore } from '../kernel/client';
import { documentRecipeKey } from '../core/document/recipe';
import { noteAcceptedSolidRecipe } from './solidTextPreview';
import { pickedFaceOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import {
  buildBodySurfaceMeshFromFaces,
  raycastBodySurfaceMesh,
} from '../solid/bodySurfaceWrap';
import {
  projectedFitScale,
  raycastSurfaceFrame,
  recenterSphereFrame,
  readActiveCameraViewBasis,
  surfaceFrameFromFace,
  uvToMappedSurface,
  uvToSurface,
  worldToMappedUv,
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
  /** True once the user manually edits the extrude depth so auto-scaling doesn't overwrite it. */
  depthUserEdited: boolean;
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
  /** Hovered or actively-dragged center move axis arrow ('u' = horizontal, 'v' = vertical). */
  activeMoveAxis: 'u' | 'v' | null;

  open: () => void;
  openSolid: () => void;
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
  applyStylePatch: (
    patch: {
      content?: string;
      fontId?: string;
      bold?: boolean;
      italic?: boolean;
      sizeMm?: number;
      tracking?: number;
      angleDeg?: number;
    },
    opts?: { preview?: boolean },
  ) => Promise<void>;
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

function attachBodyMesh(frame: SurfaceTextFrame, solid: TessellatedSolid): SurfaceTextFrame {
  if (solid.faces.length <= 1) return frame;
  const bodyMesh = buildBodySurfaceMeshFromFaces(solid.faces);
  if (!bodyMesh || bodyMesh.indices.length > 60000) return frame;
  return { ...frame, bodyMesh };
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
  const frame = attachBodyMesh(surfaceFrameFromFace(face, seedWorld), solid);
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
let previewEpoch = 0;
let editQueue: Promise<void> = Promise.resolve();
let pendingEdits = 0;
let beforeTextUndo: () => boolean = () => false;
let sketchCancelUndoMark: number | null = null;
let undoChain: Promise<void> = Promise.resolve();
/** Feature whose B-rep/mesh we are removing while it is edited again. */
let dropSolidTextRequest: string | null = null;

interface SolidDraftSnapshot {
  solidTarget: SolidTextTarget | null;
  solidText: SketchText | null;
  wrapMode: SolidWrapMode;
  viewFrame: ViewPlaneFrame | null;
  depthText: string;
  meshMode: boolean;
}

let solidDraftUndo: SolidDraftSnapshot[] = [];
let solidDraftRedo: SolidDraftSnapshot[] = [];

function captureSolidDraftSnapshot(state: TextSessionState = useTextSession.getState()): SolidDraftSnapshot {
  return {
    solidTarget: state.solidTarget,
    solidText: state.solidText,
    wrapMode: state.wrapMode,
    viewFrame: state.viewFrame,
    depthText: state.depthText,
    meshMode: state.meshMode,
  };
}

function sameSolidDraft(a: SolidDraftSnapshot, b: SolidDraftSnapshot): boolean {
  return (
    a.solidTarget === b.solidTarget &&
    a.wrapMode === b.wrapMode &&
    a.depthText === b.depthText &&
    a.meshMode === b.meshMode &&
    JSON.stringify(a.viewFrame ?? null) === JSON.stringify(b.viewFrame ?? null) &&
    ((a.solidText === null && b.solidText === null) ||
      (a.solidText !== null && b.solidText !== null && sameText(a.solidText, b.solidText)))
  );
}

function pushSolidDraftUndo(prev?: SolidDraftSnapshot): void {
  const snap = prev ?? captureSolidDraftSnapshot();
  const last = solidDraftUndo[solidDraftUndo.length - 1];
  if (last && sameSolidDraft(last, snap)) return;
  solidDraftUndo.push(snap);
  if (solidDraftUndo.length > 64) solidDraftUndo.shift();
  solidDraftRedo = [];
}

function applySolidDraftSnapshot(snap: SolidDraftSnapshot): void {
  const fields = snap.solidText ? sessionFieldsFromText(snap.solidText) : null;
  useTextSession.setState({
    solidTarget: snap.solidTarget,
    solidText: snap.solidText,
    liveText: null,
    wrapMode: snap.wrapMode,
    viewFrame: snap.viewFrame,
    depthText: snap.depthText,
    meshMode: snap.meshMode,
    boxDraftStart: null,
    boxDraftEnd: null,
    loading: false,
    error: null,
    ...(fields ?? {}),
  });
}

function requestDroppedSolidText(featureId: string): void {
  dropSolidTextRequest = featureId;
  const gen = textSessionGen;
  const doc = useDocumentStore.getState().document;
  const suppressedDoc: DocumentModel = {
    ...doc,
    features: doc.features.map((feature) =>
      feature.id === featureId ? { ...feature, suppressed: true } : feature,
    ),
  };
  void tessellateDocumentSolids(suppressedDoc)
    .then((cleanSolids) => {
      if (gen !== textSessionGen || dropSolidTextRequest !== featureId) return;
      dropSolidTextRequest = null;
      const session = useTextSession.getState();
      if (!session.active || session.mode !== 'solid' || !session.editingExisting || session.editingFeatureId !== featureId) {
        return;
      }
      useTextSession.setState({ droppedSolids: cleanSolids });
    })
    .catch(() => {
      if (dropSolidTextRequest === featureId) dropSolidTextRequest = null;
    });
}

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
 * - A placement drag still in progress is cancelled, and that is the step.
 * - In solid text mode, undoes local draft edits cleanly without touching the document;
 *   once back at the beginning, cancels and closes the tool without modifying the body.
 * - In sketch text mode, steps back one document command.
 */
export function stepTextUndo(): Promise<void> {
  const run = undoChain.then(async () => {
    const cancelledPlacement = beforeTextUndo();
    if (cancelledPlacement) return;
    await flushTextEdits();
    const session = useTextSession.getState();
    if (session.active && session.mode === 'solid') {
      if (solidDraftUndo.length > 0) {
        const prev = solidDraftUndo.pop()!;
        solidDraftRedo.push(captureSolidDraftSnapshot(session));
        applySolidDraftSnapshot(prev);
        return;
      }
      session.cancel();
      return;
    }
    useDocumentStore.getState().undo();
  });
  undoChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Ctrl+Shift+Z / Ctrl+Y while text is open. */
export function stepTextRedo(): Promise<void> {
  const run = undoChain.then(async () => {
    await flushTextEdits();
    const session = useTextSession.getState();
    if (session.active && session.mode === 'solid') {
      if (solidDraftRedo.length > 0) {
        const next = solidDraftRedo.pop()!;
        solidDraftUndo.push(captureSolidDraftSnapshot(session));
        applySolidDraftSnapshot(next);
      }
      return;
    }
    const store = useDocumentStore.getState();
    if (store.canRedo) store.redo();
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
    meshMode?: boolean;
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
  const nextRep: 'brep' | 'mesh' =
    captured?.meshMode !== undefined
      ? captured.meshMode
        ? 'mesh'
        : 'brep'
      : session.meshMode
        ? 'mesh'
        : 'brep';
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
    rawMode === 'view' || rawMode === 'flat' || rawMode === 'curved' || rawMode === 'plane' ? rawMode : 'flat';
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
  wrapMode: 'curved',
  viewFrame: null,
  depthText: '2',
  depthUserEdited: false,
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
  meshMode: true,
  editingExisting: false,
  droppedSolids: null,
  activeMoveAxis: null,

  open: () => {
    const sketchId = currentActiveSketchId();
    if (!sketchId) {
      get().openSolid();
      return;
    }
    activateTool('text', 'Draw');
    textSessionGen += 1;
    trackedSketchTextId = null;
    solidDraftUndo = [];
    solidDraftRedo = [];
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
  },

  openSolid: () => {
    activateTool('solidText', 'Solid');
    textSessionGen += 1;
    trackedSolidTextId = null;
    solidDraftUndo = [];
    solidDraftRedo = [];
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
      wrapMode: 'curved',
      viewFrame: captureViewFrame(solidTarget),
      depthText: '2',
      depthUserEdited: false,
      editingFeatureId: null,
      boxDraftStart: null,
      boxDraftEnd: null,
      error: null,
      brepPreview: false,
      meshMode: true,
      editingExisting: false,
      droppedSolids: null,
    });
  },

  close: () => {
    deactivateTool('text');
    deactivateTool('solidText');
    trackedSketchTextId = null;
    trackedSolidTextId = null;
    sketchCancelUndoMark = null;
    solidDraftUndo = [];
    solidDraftRedo = [];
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
      activeMoveAxis: null,
    });
    dropSolidTextRequest = null;
  },

  cancel: () => {
    const { mode } = get();
    invalidateQueuedTextEdits();
    textSessionGen += 1;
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
    pushSolidDraftUndo();
    set({
      mode: 'solid',
      solidTarget: null,
      solidText: null,
      liveText: null,
      viewFrame: null,
      boxDraftStart: null,
      boxDraftEnd: null,
      error: null,
    });
  },

  redrawSolidBox: () => {
    pushSolidDraftUndo();
    set({
      solidText: null,
      liveText: null,
      boxDraftStart: null,
      boxDraftEnd: null,
      error: null,
    });
  },

  setWrapMode: (nextMode) => {
    const { wrapMode: prevMode, solidTarget, viewFrame, solidText, liveText } = get();
    if (prevMode === nextMode) return;
    if (!solidTarget) {
      set({ wrapMode: nextMode });
      return;
    }
    pushSolidDraftUndo();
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
          const hit = solidTarget.frame.bodyMesh
            ? raycastBodySurfaceMesh(
                solidTarget.frame.bodyMesh,
                rayPt,
                [-viewFrame.normal[0], -viewFrame.normal[1], -viewFrame.normal[2]],
                viewFrame.origin,
                viewFrame.normal,
              )
            : raycastSurfaceFrame(
                solidTarget.frame,
                rayPt,
                [-viewFrame.normal[0], -viewFrame.normal[1], -viewFrame.normal[2]],
                viewFrame.origin,
              );
          anchorWorld = hit ? hit.point : rayPt;
        } else {
          anchorWorld = uvToMappedSurface(solidTarget.frame, c[0], c[1], prevMode, viewFrame).point;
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
      return;
    }

    // Switching from Projected back to Wrapped ('flat' / 'curved') or Plane ('plane')
    if (prevMode === 'view' && activeText && viewFrame) {
      const c = textBboxCenter(activeText.bbox);
      const rayPt: Vec3 = [
        viewFrame.origin[0] + viewFrame.uDir[0] * c[0] + viewFrame.vDir[0] * c[1],
        viewFrame.origin[1] + viewFrame.uDir[1] * c[0] + viewFrame.vDir[1] * c[1],
        viewFrame.origin[2] + viewFrame.uDir[2] * c[0] + viewFrame.vDir[2] * c[1],
      ];
      const hit = solidTarget.frame.bodyMesh
        ? raycastBodySurfaceMesh(
            solidTarget.frame.bodyMesh,
            rayPt,
            [-viewFrame.normal[0], -viewFrame.normal[1], -viewFrame.normal[2]],
            viewFrame.origin,
            viewFrame.normal,
          )
        : raycastSurfaceFrame(
            solidTarget.frame,
            rayPt,
            [-viewFrame.normal[0], -viewFrame.normal[1], -viewFrame.normal[2]],
            viewFrame.origin,
          );
      const targetUv = worldToMappedUv(solidTarget.frame, hit ? hit.point : rayPt, nextMode, viewFrame);
      const shifted = translateTextUv(activeText, targetUv[0] - c[0], targetUv[1] - c[1]);
      set({ wrapMode: nextMode, solidText: shifted, liveText: null });
      return;
    }

    set({ wrapMode: nextMode });
  },

  aimViewFromCamera: () => {
    const { solidTarget, viewFrame, solidText, liveText } = get();
    if (!solidTarget) return;
    pushSolidDraftUndo();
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
      const hit = solidTarget.frame.bodyMesh
        ? raycastBodySurfaceMesh(
            solidTarget.frame.bodyMesh,
            rayPt,
            [-viewFrame.normal[0], -viewFrame.normal[1], -viewFrame.normal[2]],
            viewFrame.origin,
            viewFrame.normal,
          )
        : raycastSurfaceFrame(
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
          pushSolidDraftUndo();
          const autoDepth = Math.max(0.15, Math.round(fitted.sizeMm * 0.15 * 100) / 100);
          set({
            solidTarget: nextTarget,
            solidText: fitted,
            liveText: null,
            sizeMmText: String(round2(fitted.sizeMm)),
            ...(state.depthUserEdited ? {} : { depthText: String(autoDepth) }),
            angleDeg: 0,
            content: fitted.content,
            loading: false,
          });
        }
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
    solidDraftUndo = [];
    solidDraftRedo = [];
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
      meshMode: true,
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
    activateTool('solidText', 'Solid');
    textSessionGen += 1;
    trackedSolidTextId = feature.id;
    solidIdByGen.set(textSessionGen, feature.id);
    solidDraftUndo = [];
    solidDraftRedo = [];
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
      rawMode === 'view' || rawMode === 'flat' || rawMode === 'curved' || rawMode === 'plane' ? rawMode : 'flat';
    const liveSolid = useKernelStore.getState().solids.find((s) => s.bodyId === bodyId);
    const hydratedFrame = !frame.bodyMesh && liveSolid ? attachBodyMesh(frame, liveSolid) : frame;
    const rawView = feature.params.viewFrame as ViewPlaneFrame | undefined;
    const viewFrame = rawView ?? captureViewFrame({ bodyId, faceName, face, frame: hydratedFrame });
    set({
      active: true,
      mode: 'solid',
      sketchId: null,
      activeTextId: null,
      liveText: null,
      solidTarget: { bodyId, faceName, face, frame: hydratedFrame },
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
    if (mode === 'solid') {
      pushSolidDraftUndo();
      set({
        solidText: snapshot,
        liveText: null,
        sizeMmText: String(round2(snapshot.sizeMm)),
        tracking: round2(snapshot.tracking),
        angleDeg: round2(((snapshot.angle ?? 0) * 180) / Math.PI),
      });
      return;
    }
    const stepLabel = label ?? 'Edit Sketch Text';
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
      commitSketch(snapshot, stepLabel, captured);
    });
  },

  applyStylePatch: async (patch, opts) => {
    const state = get();
    const isPreview = Boolean(opts?.preview);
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
    const myPreviewEpoch = ++previewEpoch;
    if (isPreview) {
      // Latest-wins non-blocking preview so hovering across fonts never queues behind slow downloads.
      const myEditEpoch = editEpoch;
      void (async () => {
        try {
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
          if (myEditEpoch !== editEpoch || myPreviewEpoch !== previewEpoch) return;
          const updated: SketchText = { ...current, ...style, contours: geometry.contours, bbox: geometry.bbox };
          if (captured.gen === textSessionGen && useTextSession.getState().active) {
            if (mode === 'solid') {
              useTextSession.setState({ solidText: updated, liveText: null, loading: false });
            } else {
              useTextSession.setState({ liveText: updated, loading: false });
            }
          }
        } catch (err) {
          if (myEditEpoch !== editEpoch || myPreviewEpoch !== previewEpoch) return;
          useTextSession.setState({
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return;
    }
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
      if (mode === 'solid') {
        if (captured.gen === textSessionGen && useTextSession.getState().active) {
          if (!isPreview) pushSolidDraftUndo();
          useTextSession.setState({ solidText: updated, liveText: null, loading: false });
        }
      } else if (isPreview) {
        if (captured.gen === textSessionGen && useTextSession.getState().active) {
          useTextSession.setState({ liveText: updated, loading: false });
        }
      } else {
        commitSketch(updated, label, captured);
      }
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
    if (get().meshMode === on) return;
    if (get().mode === 'solid') pushSolidDraftUndo();
    set({ meshMode: on });
  },
  setDepthText: (value) => {
    const prev = get();
    if (prev.mode === 'solid' && prev.solidTarget && prev.depthText !== value && depthIsCommittable(value)) {
      pushSolidDraftUndo(captureSolidDraftSnapshot(prev));
    }
    set({ depthText: value, depthUserEdited: true });
  },

  commitSolidText: () => {
    const gen = textSessionGen;
    enqueueTextEdit(() => {
      if (gen !== textSessionGen) return;
      const latest = useTextSession.getState();
      const target = latest.solidTarget;
      const text = latest.liveText ?? latest.solidText;
      if (!target || !text) {
        useTextSession.getState().close();
        return;
      }
      const captured = {
        wrapMode: latest.wrapMode,
        viewFrame: latest.viewFrame,
        depthText: latest.depthText,
        meshMode: latest.meshMode,
        target,
        featureId: latest.editingFeatureId ?? trackedSolidTextId,
        gen,
      };
      commitWrapped(text, latest.editingExisting ? 'Edit Solid Text' : 'Solid Text', captured);
      if (gen !== textSessionGen) return;
      useTextSession.setState({
        pendingSolidPreview: {
          target,
          text,
          depthText: latest.depthText.trim() || '2',
          wrapMode: latest.wrapMode,
          viewFrame: latest.viewFrame,
          prevGen: useKernelStore.getState().generation,
        },
      });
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
      pushSolidDraftUndo();
      set({ solidText: null, liveText: null });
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
  isActive: () => useTextSession.getState().active && useTextSession.getState().mode === 'sketch',
  close: () => useTextSession.getState().cancel(),
});

registerToolSession({
  id: 'solidText',
  section: 'Solid',
  isActive: () => useTextSession.getState().active && useTextSession.getState().mode === 'solid',
  close: () => useTextSession.getState().cancel(),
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

