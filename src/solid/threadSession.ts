import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { combinePreviewDocument } from './combinePreview';
import {
  type ExpressionInput,
  asExprString,
  parameterContext,
  toLengthExpression,
  userLengthMm,
} from '../core/expressions/parameters';
import { FeatureNode, type Ref } from '../core/document/types';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useKernelStore } from '../kernel/client';
import type { TessellatedFaceMesh } from '../kernel/adapter';
import { runAcceptedCommand } from '../kernel/commitGate';
import { signatureFromOrigin, topoFaceRef, type TopoRef } from '../core/naming/topoRef';
import {
  isConcaveHoleFace,
  pickedFaceOf,
  useSelectionStore,
  type PickedFace,
} from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { formatSketchMm } from '../sketch/snaps';
import { lastSolidBodyId } from './extrude';
import './thread';
import type { ThreadFaceRef } from './thread';
import {
  THREAD_SERIES,
  autoPrintPitchMm,
  defaultThreadFit,
  defaultThreadProfile,
  defaultThreadSize,
  effectiveRadialClearanceMm,
  threadSizeSpec,
  threadSizesFor,
  threadToothGeometry,
  type ThreadFit,
  type ThreadHand,
  type ThreadProfile,
  type ThreadSeries,
  type ThreadSide,
} from './threadPresets';
import type { ThreadPreviewSpec } from '../viewport/threadPreview';

type Vec3 = [number, number, number];

export interface ThreadCylinderFrame {
  origin: Vec3;
  axis: Vec3;
  radius: number;
  tMin: number;
  tMax: number;
}

export interface ThreadFacePick {
  bodyId: string;
  faceName: string;
  origin: Vec3;
  normal: Vec3;
  ref: ThreadFaceRef;
  radius?: number;
  cylinder?: ThreadCylinderFrame;
  /** Human HUD label — never a raw feat_ id. */
  label: string;
  /** Auto-detected from face concavity when the pick was made. */
  suggestedSide: ThreadSide;
}

export interface ExistingThreadOption {
  id: string;
  name: string;
  series: ThreadSeries;
  size: string;
  pitch?: number;
  side: ThreadSide;
  hand: ThreadHand;
  fit: ThreadFit;
  clearance?: string;
  clearanceBias?: ThreadClearanceBias;
  depth?: string;
  profile: ThreadProfile;
  leadIn: boolean;
  leadOut: boolean;
}

export type ThreadClearanceBias = 'split' | 'shaft' | 'hole';

interface ThreadSession {
  active: boolean;
  editingId: string | null;
  series: ThreadSeries;
  size: string;
  /** Optional custom pitch override (mm). Blank uses catalog or Auto-fit pitch. */
  pitchOverride: string;
  side: ThreadSide;
  hand: ThreadHand;
  fit: ThreadFit;
  /** Optional custom radial clearance override (mm). Blank uses fit preset. */
  clearance: string;
  /** How mating clearance is distributed: split 50/50, keep shaft exact, or keep hole exact. */
  clearanceBias: ThreadClearanceBias;
  /** Optional custom radial tooth depth override (mm). Blank uses pitch + flank angle. */
  depth: string;
  profile: ThreadProfile;
  modeled: boolean;
  /** User overrode auto internal/external after pick. */
  sideLocked: boolean;
  fullLength: boolean;
  length: string;
  offset: string;
  flipEnd: boolean;
  leadIn: boolean;
  leadOut: boolean;
  /** Extend radial clearance along the unthreaded shank when partial length is used. */
  shankClearance: boolean;
  face: ThreadFacePick | null;
  /** All selected cylindrical faces (multi-bolt, multi-hole, or multi-pair). */
  faces: ThreadFacePick[];
  /** Optional 2nd coaxial mating face (kept in sync with `faces` for compatibility). */
  mateFace: ThreadFacePick | null;
  /** Auto-detected coaxial mating face on another body (for 1-click pairing). */
  suggestedMate: ThreadFacePick | null;
  /** All auto-detected coaxial mating faces for currently selected faces. */
  suggestedMates: ThreadFacePick[];
  /** When true, next viewport face click sets mateFace instead of primary face. */
  pickingMate: boolean;
  /** Target body IDs to bore & phase-lock-thread directly from an external shaft. */
  cutIntoBodies: string[];
  /** Auto-detected overlapping solid body IDs that an external shaft intersects. */
  suggestedCutBodies: string[];
  /** When true, next viewport click picks a target body for `cutIntoBodies`. */
  pickingCutBody: boolean;
  /** Whole-body hover highlight while picking a target body for `cutIntoBodies`. */
  hoveredCutBodyId: string | null;
  /** When true, make bodies translucent so hidden mating shafts/holes can be seen & picked. */
  xray: boolean;
  /** True while dragging the 3D length arrow or HUD slider (defers B-Rep regen). */
  draggingLength: boolean;
  /** Kernel generation to wait past when editing a modeled thread before reading cylinder frames. */
  editWaitGen: number | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  pickFace: (face: PickedFace) => void;
  removeFaceAt: (index: number) => void;
  clearFace: () => void;
  setPickingMate: (picking: boolean) => void;
  setPickingCutBody: (picking: boolean) => void;
  setHoveredCutBodyId: (bodyId: string | null) => void;
  toggleCutBody: (bodyId: string) => void;
  acceptSuggestedCutBodies: () => void;
  clearCutBodies: () => void;
  setXray: (xray: boolean) => void;
  acceptSuggestedMate: () => void;
  acceptAllSuggestedMates: () => void;
  clearMateFace: () => void;
  matchExistingThread: (featureId: string) => void;
  setSeries: (series: ThreadSeries) => void;
  setSize: (size: string) => void;
  setPitchOverride: (pitch: string) => void;
  setSide: (side: ThreadSide) => void;
  setHand: (hand: ThreadHand) => void;
  setFit: (fit: ThreadFit) => void;
  setClearance: (clearance: string) => void;
  setClearanceBias: (bias: ThreadClearanceBias) => void;
  setDepth: (depth: string) => void;
  setProfile: (profile: ThreadProfile) => void;
  setModeled: (modeled: boolean) => void;
  setFullLength: (fullLength: boolean) => void;
  setLength: (length: string) => void;
  setOffset: (offset: string) => void;
  setSpan: (offset: string, length?: string) => void;
  setFlipEnd: (flipEnd: boolean) => void;
  setLeadIn: (leadIn: boolean) => void;
  setLeadOut: (leadOut: boolean) => void;
  setShankClearance: (shankClearance: boolean) => void;
  setDraggingLength: (dragging: boolean) => void;
  resetSettings: () => void;
  /** Re-resolve cylinder frame from live `solids` after an async edit-rollback finishes. */
  refreshFacesFromSolids: () => void;
  commit: () => void;
  syncPreview: () => void;
}

function soleBodyId(): string | null {
  const solids = useKernelStore.getState().solids.filter((solid) => solid.bodyId);
  if (solids.length > 1) return null;
  if (solids.length === 1) return solids[0].bodyId;
  return lastSolidBodyId(useDocumentStore.getState().document);
}

function matchFaceMesh(face: PickedFace): TessellatedFaceMesh | undefined {
  const solid = useKernelStore.getState().solids.find((item) => item.bodyId === face.bodyId);
  if (!solid) return undefined;
  if (face.pickToken) {
    const byToken = solid.faces.find((item) => item.pickToken === face.pickToken);
    if (byToken) return byToken;
  }
  if (face.faceName) {
    const named = solid.faces.filter((item) => item.faceName === face.faceName);
    if (named.length === 1) return named[0];
    if (named.length > 1) {
      let best = named[0];
      let bestDist = Infinity;
      for (const item of named) {
        const c = item.signature?.centroid ?? item.cylinder?.origin;
        if (!c) continue;
        const dist = Math.hypot(c[0] - face.origin[0], c[1] - face.origin[1], c[2] - face.origin[2]);
        if (dist < bestDist) {
          best = item;
          bestDist = dist;
        }
      }
      return best;
    }
  }
  return undefined;
}

function cylinderFrameFromMesh(mesh: TessellatedFaceMesh): ThreadCylinderFrame | null {
  const cyl = mesh.cylinder;
  if (!cyl || !(cyl.radius > 1e-6)) return null;
  const len = Math.hypot(cyl.axis[0], cyl.axis[1], cyl.axis[2]);
  if (!(len > 1e-9)) return null;
  const axis: Vec3 = [cyl.axis[0] / len, cyl.axis[1] / len, cyl.axis[2] / len];
  const origin: Vec3 = [cyl.origin[0], cyl.origin[1], cyl.origin[2]];
  const pos = mesh.positions;
  let tMin = Infinity;
  let tMax = -Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const t =
      (pos[i] - origin[0]) * axis[0] +
      (pos[i + 1] - origin[1]) * axis[1] +
      (pos[i + 2] - origin[2]) * axis[2];
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax - tMin < 1e-4) return null;
  return { origin, axis, radius: cyl.radius, tMin, tMax };
}

function humanFaceLabel(side: ThreadSide, radius: number | undefined): string {
  const dia = radius != null && radius > 0 ? `Ø${formatSketchMm(radius * 2)}` : 'Cylinder';
  return side === 'internal' ? `${dia} internal` : `${dia} external`;
}

function pickFromFace(face: PickedFace): ThreadFacePick | null {
  const mesh = matchFaceMesh(face);
  const geom = mesh?.geomType ?? face.ref?.signature?.geomType;
  if (geom !== 'cylinder' && geom !== 'cone') return null;
  const cylinder = mesh ? cylinderFrameFromMesh(mesh) : null;
  const radius = cylinder?.radius ?? mesh?.cylinder?.radius;
  const suggestedSide: ThreadSide = mesh && isConcaveHoleFace(mesh) ? 'internal' : 'external';
  return {
    bodyId: face.bodyId,
    faceName: face.faceName,
    origin: [face.origin[0], face.origin[1], face.origin[2]],
    normal: [face.normal[0], face.normal[1], face.normal[2]],
    ref: face.ref ?? topoFaceRef(face.bodyId, face.faceName, signatureFromOrigin(face.origin)),
    radius,
    ...(cylinder ? { cylinder } : {}),
    label: humanFaceLabel(suggestedSide, radius),
    suggestedSide,
  };
}

function enrichPickFromRef(ref: TopoRef, side: ThreadSide): ThreadFacePick {
  const fake: PickedFace = {
    bodyId: ref.body,
    faceName: ref.name,
    origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
    normal: [0, 0, 1],
    ref,
  };
  const live = pickFromFace(fake);
  if (live) {
    return {
      ...live,
      label: humanFaceLabel(side, live.radius),
      suggestedSide: side,
    };
  }
  return {
    bodyId: ref.body,
    faceName: ref.name,
    origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
    normal: [0, 0, 1],
    ref,
    label: humanFaceLabel(side, undefined),
    suggestedSide: side,
  };
}

/**
 * Scan other bodies for a coaxial cylindrical face of opposite concavity
 * (e.g. a hole wrapping a picked shaft, or a shaft inside a picked hole).
 */
export function findCoaxialMateFace(
  primary: ThreadFacePick | null,
  primarySide: ThreadSide,
): ThreadFacePick | null {
  const cyl = primary?.cylinder;
  if (!primary || !cyl) return null;
  const wantSide: ThreadSide = primarySide === 'external' ? 'internal' : 'external';
  const solids = useKernelStore.getState().solids;
  let best: { pick: ThreadFacePick; score: number } | null = null;

  for (const solid of solids) {
    if (!solid.bodyId || solid.bodyId === primary.bodyId) continue;
    for (const mesh of solid.faces) {
      if (mesh.geomType !== 'cylinder') continue;
      const mc = cylinderFrameFromMesh(mesh);
      if (!mc) continue;
      const side: ThreadSide = isConcaveHoleFace(mesh) ? 'internal' : 'external';
      if (side !== wantSide) continue;

      // Coaxial check: parallel axes + axis-to-axis perpendicular distance < 0.5 mm
      const dot =
        cyl.axis[0] * mc.axis[0] + cyl.axis[1] * mc.axis[1] + cyl.axis[2] * mc.axis[2];
      if (Math.abs(dot) < 0.995) continue;

      const dx = mc.origin[0] - cyl.origin[0];
      const dy = mc.origin[1] - cyl.origin[1];
      const dz = mc.origin[2] - cyl.origin[2];
      const along = dx * cyl.axis[0] + dy * cyl.axis[1] + dz * cyl.axis[2];
      const px = dx - along * cyl.axis[0];
      const py = dy - along * cyl.axis[1];
      const pz = dz - along * cyl.axis[2];
      const axisDist = Math.hypot(px, py, pz);
      if (axisDist > 0.5) continue;

      // Check axial overlap along primary axis
      const proj = (t: number) => {
        const vx = mc.origin[0] + mc.axis[0] * t - cyl.origin[0];
        const vy = mc.origin[1] + mc.axis[1] * t - cyl.origin[1];
        const vz = mc.origin[2] + mc.axis[2] * t - cyl.origin[2];
        return vx * cyl.axis[0] + vy * cyl.axis[1] + vz * cyl.axis[2];
      };
      const p1 = proj(mc.tMin);
      const p2 = proj(mc.tMax);
      const overlap = Math.min(cyl.tMax, Math.max(p1, p2)) - Math.max(cyl.tMin, Math.min(p1, p2));
      if (overlap < 0.5) continue;

      const rDiff = Math.abs(mc.radius - cyl.radius);
      if (rDiff > Math.max(4, cyl.radius * 0.45)) continue;

      const centroid = mesh.signature?.centroid ?? mc.origin;
      const ref = topoFaceRef(
        solid.bodyId,
        mesh.faceName,
        mesh.signature ?? signatureFromOrigin(centroid),
      );
      const pick: ThreadFacePick = {
        bodyId: solid.bodyId,
        faceName: mesh.faceName,
        origin: [centroid[0], centroid[1], centroid[2]],
        normal: [0, 0, 1],
        ref,
        radius: mc.radius,
        cylinder: mc,
        label: humanFaceLabel(wantSide, mc.radius),
        suggestedSide: wantSide,
      };
      const score = rDiff + axisDist * 2;
      if (!best || score < best.score) {
        best = { pick, score };
      }
    }
  }
  return best?.pick ?? null;
}

/** Find all unselected coaxial mating faces for a list of selected thread faces. */
export function findAllSuggestedMates(
  selected: readonly ThreadFacePick[],
  primarySide: ThreadSide,
): ThreadFacePick[] {
  const already = new Set(selected.map((f) => `${f.bodyId}|${f.faceName}`));
  const out: ThreadFacePick[] = [];
  for (let i = 0; i < selected.length; i += 1) {
    const f = selected[i];
    const side: ThreadSide = i === 0 ? primarySide : f.suggestedSide;
    const mate = findCoaxialMateFace(f, side);
    if (!mate) continue;
    const key = `${mate.bodyId}|${mate.faceName}`;
    if (already.has(key)) continue;
    already.add(key);
    out.push(mate);
  }
  return out;
}

/**
 * Find other solid bodies whose bounding box overlaps a selected external shaft
 * (for 1-click "Thread into body" when no mating hole exists yet).
 */
export function findSuggestedCutBodies(
  selected: readonly ThreadFacePick[],
  primarySide: ThreadSide,
  alreadySelected: readonly string[],
  suggestedMates: readonly ThreadFacePick[],
): string[] {
  const exclude = new Set<string>([
    ...selected.map((f) => f.bodyId),
    ...alreadySelected,
    ...suggestedMates.map((m) => m.bodyId),
  ]);
  const externalCyls: ThreadCylinderFrame[] = [];
  for (let i = 0; i < selected.length; i += 1) {
    const s = i === 0 ? primarySide : selected[i].suggestedSide;
    if (s === 'external' && selected[i].cylinder) {
      externalCyls.push(selected[i].cylinder!);
    }
  }
  if (externalCyls.length === 0) return [];

  const solids = useKernelStore.getState().solids;
  const out: string[] = [];
  for (const solid of solids) {
    if (!solid.bodyId || exclude.has(solid.bodyId)) continue;
    // Compute solid AABB from its tessellated faces
    let sMinX = Infinity, sMinY = Infinity, sMinZ = Infinity;
    let sMaxX = -Infinity, sMaxY = -Infinity, sMaxZ = -Infinity;
    for (const face of solid.faces) {
      const pos = face.positions;
      for (let k = 0; k + 2 < pos.length; k += 3) {
        const x = pos[k], y = pos[k + 1], z = pos[k + 2];
        if (x < sMinX) sMinX = x;
        if (x > sMaxX) sMaxX = x;
        if (y < sMinY) sMinY = y;
        if (y > sMaxY) sMaxY = y;
        if (z < sMinZ) sMinZ = z;
        if (z > sMaxZ) sMaxZ = z;
      }
    }
    if (!Number.isFinite(sMinX)) continue;
    let overlaps = false;
    for (const cyl of externalCyls) {
      const p1: Vec3 = [
        cyl.origin[0] + cyl.axis[0] * cyl.tMin,
        cyl.origin[1] + cyl.axis[1] * cyl.tMin,
        cyl.origin[2] + cyl.axis[2] * cyl.tMin,
      ];
      const p2: Vec3 = [
        cyl.origin[0] + cyl.axis[0] * cyl.tMax,
        cyl.origin[1] + cyl.axis[1] * cyl.tMax,
        cyl.origin[2] + cyl.axis[2] * cyl.tMax,
      ];
      const r = cyl.radius;
      const cMinX = Math.min(p1[0], p2[0]) - r;
      const cMaxX = Math.max(p1[0], p2[0]) + r;
      const cMinY = Math.min(p1[1], p2[1]) - r;
      const cMaxY = Math.max(p1[1], p2[1]) + r;
      const cMinZ = Math.min(p1[2], p2[2]) - r;
      const cMaxZ = Math.max(p1[2], p2[2]) + r;
      const eps = 0.05;
      if (
        cMaxX > sMinX + eps && cMinX < sMaxX - eps &&
        cMaxY > sMinY + eps && cMinY < sMaxY - eps &&
        cMaxZ > sMinZ + eps && cMinZ < sMaxZ - eps
      ) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) out.push(solid.bodyId);
  }
  return out;
}

function areCoaxialFrames(a: ThreadCylinderFrame, b: ThreadCylinderFrame): boolean {
  const dot = a.axis[0] * b.axis[0] + a.axis[1] * b.axis[1] + a.axis[2] * b.axis[2];
  if (Math.abs(dot) < 0.995) return false;
  const dx = b.origin[0] - a.origin[0];
  const dy = b.origin[1] - a.origin[1];
  const dz = b.origin[2] - a.origin[2];
  const along = dx * a.axis[0] + dy * a.axis[1] + dz * a.axis[2];
  const px = dx - along * a.axis[0];
  const py = dy - along * a.axis[1];
  const pz = dz - along * a.axis[2];
  if (Math.hypot(px, py, pz) > 0.5) return false;
  const proj = (t: number) => {
    const vx = b.origin[0] + b.axis[0] * t - a.origin[0];
    const vy = b.origin[1] + b.axis[1] * t - a.origin[1];
    const vz = b.origin[2] + b.axis[2] * t - a.origin[2];
    return vx * a.axis[0] + vy * a.axis[1] + vz * a.axis[2];
  };
  const p1 = proj(b.tMin);
  const p2 = proj(b.tMax);
  const overlap = Math.min(a.tMax, Math.max(p1, p2)) - Math.max(a.tMin, Math.min(p1, p2));
  return overlap > 0.25;
}

/** Count how many coaxial mating pairs exist among the selected faces. */
export function countMatedPairs(selected: readonly ThreadFacePick[]): number {
  const used = new Set<number>();
  let count = 0;
  for (let i = 0; i < selected.length; i += 1) {
    if (used.has(i) || !selected[i].cylinder) continue;
    for (let j = i + 1; j < selected.length; j += 1) {
      if (used.has(j) || !selected[j].cylinder) continue;
      if (selected[i].bodyId === selected[j].bodyId) continue;
      if (areCoaxialFrames(selected[i].cylinder!, selected[j].cylinder!)) {
        used.add(i);
        used.add(j);
        count += 1;
        break;
      }
    }
  }
  return count;
}

/** List existing `solid.thread` features in the document for 1-click Match. */
export function existingThreadOptions(excludeId: string | null): ExistingThreadOption[] {
  const doc = useDocumentStore.getState().document;
  const out: ExistingThreadOption[] = [];
  for (const feat of doc.features) {
    if (feat.type !== 'solid.thread' || feat.suppressed || feat.id === excludeId) continue;
    const series = THREAD_SERIES.includes(feat.params.series as ThreadSeries)
      ? (feat.params.series as ThreadSeries)
      : 'print';
    out.push({
      id: feat.id,
      name: feat.name || 'Thread',
      series,
      size: typeof feat.params.size === 'string' ? feat.params.size : defaultThreadSize(series),
      pitch: typeof feat.params.pitch === 'number' ? feat.params.pitch : undefined,
      side: feat.params.side === 'internal' ? 'internal' : 'external',
      hand: feat.params.hand === 'left' ? 'left' : 'right',
      fit: (feat.params.fit as ThreadFit | undefined) ?? defaultThreadFit(series),
      clearance:
        feat.params.clearance != null
          ? asExprString(feat.params.clearance as ExpressionInput)
          : undefined,
      depth:
        feat.params.depth != null
          ? asExprString(feat.params.depth as ExpressionInput)
          : undefined,
      profile: (feat.params.profile as ThreadProfile | undefined) ?? defaultThreadProfile(series),
      leadIn: feat.params.leadIn !== false,
      leadOut: feat.params.leadOut === true,
    });
  }
  return out;
}

function nearestSize(series: ThreadSeries, radiusMm: number | undefined): string {
  if (series === 'print') return 'AUTO';
  const list = threadSizesFor(series).filter((s) => s.majorDiameter > 0);
  if (!radiusMm || !(radiusMm > 0) || list.length === 0) return defaultThreadSize(series);
  let best = list[0];
  let bestDist = Math.abs(best.majorDiameter / 2 - radiusMm);
  for (const item of list) {
    const dist = Math.abs(item.majorDiameter / 2 - radiusMm);
    if (dist < bestDist) {
      best = item;
      bestDist = dist;
    }
  }
  return best.id;
}

export function resolvedThreadPitchMm(state: {
  series: ThreadSeries;
  size: string;
  pitchOverride: string;
  face: ThreadFacePick | null;
}): number {
  const custom = Number(state.pitchOverride.trim());
  if (state.pitchOverride.trim() && Number.isFinite(custom) && custom > 0.1) return custom;
  if (state.size === 'AUTO') {
    const dia = state.face?.radius ? state.face.radius * 2 : 12;
    return autoPrintPitchMm(dia);
  }
  const catalog = threadSizeSpec(state.series, state.size);
  return catalog?.pitch ?? 2.5;
}

function resolvedClearanceOverrideMm(clearance: string): number | null {
  if (!clearance.trim()) return null;
  try {
    const doc = useDocumentStore.getState().document;
    const mm = userLengthMm(clearance, parameterContext(doc));
    return Number.isFinite(mm) && mm >= 0 ? mm : null;
  } catch {
    return null;
  }
}

function resolvedDepthOverrideMm(depth: string): number | null {
  if (!depth.trim()) return null;
  try {
    const doc = useDocumentStore.getState().document;
    const mm = userLengthMm(depth, parameterContext(doc));
    return Number.isFinite(mm) && mm > 0 ? mm : null;
  } catch {
    return null;
  }
}

function featureParams(state: ThreadSession): Record<string, unknown> {
  const doc = useDocumentStore.getState().document;
  const ctx = parameterContext(doc);
  const params: Record<string, unknown> = {
    series: state.series,
    size: state.size,
    side: state.side,
    hand: state.hand,
    fit: state.fit,
    profile: state.profile,
    modeled: state.modeled,
    fullLength: state.fullLength,
    flipEnd: state.flipEnd,
    leadIn: state.leadIn,
    leadOut: state.leadOut,
    shankClearance: state.shankClearance,
    body: state.face?.bodyId ?? soleBodyId() ?? '',
  };
  const customPitch = Number(state.pitchOverride.trim());
  if (state.pitchOverride.trim() && Number.isFinite(customPitch) && customPitch > 0.1) {
    params.pitch = customPitch;
  }
  if (state.clearance.trim()) {
    params.clearance = toLengthExpression(state.clearance, ctx).expr;
  }
  if (state.clearanceBias !== 'split') {
    params.clearanceBias = state.clearanceBias;
  }
  if (state.depth.trim()) {
    params.depth = toLengthExpression(state.depth, ctx).expr;
  }
  if (!state.fullLength) {
    params.length = toLengthExpression(state.length || '10', ctx).expr;
  }
  if (state.offset.trim()) {
    params.offset = toLengthExpression(state.offset, ctx).expr;
  }
  if (state.mateFace) {
    params.mateBody = state.mateFace.bodyId;
  }
  if (state.cutIntoBodies.length > 0) {
    params.cutIntoBodies = [...state.cutIntoBodies];
  }
  return params;
}

function computeSpan(
  tMin: number,
  tMax: number,
  fullLength: boolean,
  flipEnd: boolean,
  offsetStr: string,
  lengthStr: string,
): { tStart: number; tEnd: number } | null {
  const doc = useDocumentStore.getState().document;
  const ctx = parameterContext(doc);
  const height = tMax - tMin;
  let offsetMm = 0;
  if (offsetStr.trim()) {
    try {
      offsetMm = Math.max(0, Math.min(height, userLengthMm(offsetStr, ctx)));
    } catch {
      offsetMm = 0;
    }
  }
  const avail = Math.max(0, height - offsetMm);
  let len = avail;
  if (!fullLength) {
    try {
      const parsed = userLengthMm(lengthStr || '0', ctx);
      if (parsed > 0) len = Math.min(avail, parsed);
    } catch {
      /* keep avail */
    }
  }
  if (!(len > 1e-4)) return null;
  if (flipEnd) {
    const tEnd = tMax - offsetMm;
    const tStart = Math.max(tMin, tEnd - len);
    return { tStart, tEnd };
  }
  const tStart = tMin + offsetMm;
  const tEnd = Math.min(tMax, tStart + len);
  return { tStart, tEnd };
}

/** Detect if the host solid has a wider shoulder/head beyond `tCap` along `axis`. */
function meshHasShoulderBeyond(
  bodyId: string,
  cyl: ThreadCylinderFrame,
  tCap: number,
  sign: -1 | 1,
): boolean {
  const solid = useKernelStore.getState().solids.find((s) => s.bodyId === bodyId);
  if (!solid) return false;
  const [ox, oy, oz] = cyl.origin;
  const [dx, dy, dz] = cyl.axis;
  const rThresh = cyl.radius + 0.08;
  for (const f of solid.faces) {
    const pos = f.positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const vx = pos[i] - ox;
      const vy = pos[i + 1] - oy;
      const vz = pos[i + 2] - oz;
      const t = vx * dx + vy * dy + vz * dz;
      if (sign < 0 ? t < tCap - 0.05 : t > tCap + 0.05) {
        const px = vx - t * dx;
        const py = vy - t * dy;
        const pz = vz - t * dz;
        if (Math.hypot(px, py, pz) > rThresh) return true;
      }
    }
  }
  return false;
}

/**
 * Detect a ceiling or floor closing a hole at `tCap`: a flat face lying at that end whose rim
 * sits on the bore radius. A hole end with one is blocked (a lid's top plate, a blind floor).
 */
function meshHasCapDisc(bodyId: string, cyl: ThreadCylinderFrame, tCap: number): boolean {
  const solid = useKernelStore.getState().solids.find((s) => s.bodyId === bodyId);
  if (!solid) return false;
  const [ox, oy, oz] = cyl.origin;
  const [dx, dy, dz] = cyl.axis;
  for (const f of solid.faces) {
    if (f.geomType !== 'plane') continue;
    const pos = f.positions;
    if (pos.length < 9) continue;
    let tMinF = Infinity;
    let tMaxF = -Infinity;
    let rMaxF = 0;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const vx = pos[i] - ox;
      const vy = pos[i + 1] - oy;
      const vz = pos[i + 2] - oz;
      const t = vx * dx + vy * dy + vz * dz;
      if (t < tMinF) tMinF = t;
      if (t > tMaxF) tMaxF = t;
      const r = Math.hypot(vx - t * dx, vy - t * dy, vz - t * dz);
      if (r > rMaxF) rMaxF = r;
    }
    if (tMaxF - tMinF < 0.05 && Math.abs((tMinF + tMaxF) * 0.5 - tCap) < 0.05 && Math.abs(rMaxF - cyl.radius) < 0.1) {
      return true;
    }
  }
  return false;
}

/** Live mesh preview inputs for the viewport (exact 1:1 match with B-Rep kernel, <5 ms). */
export function threadViewportPreviewSpecs(state: {
  face: ThreadFacePick | null;
  faces?: readonly ThreadFacePick[];
  mateFace?: ThreadFacePick | null;
  cutIntoBodies?: readonly string[];
  series: ThreadSeries;
  size: string;
  pitchOverride?: string;
  side: ThreadSide;
  hand: ThreadHand;
  fit: ThreadFit;
  clearance?: string;
  clearanceBias?: ThreadClearanceBias;
  depth?: string;
  profile: ThreadProfile;
  fullLength: boolean;
  length: string;
  offset: string;
  flipEnd?: boolean;
  leadIn?: boolean;
  leadOut?: boolean;
  shankClearance?: boolean;
}): ThreadPreviewSpec[] {
  const selected: ThreadFacePick[] =
    state.faces && state.faces.length > 0
      ? [...state.faces]
      : state.face
        ? state.mateFace
          ? [state.face, state.mateFace]
          : [state.face]
        : [];
  const valid = selected.filter((f) => Boolean(f.cylinder));
  if (valid.length === 0) return [];

  const flipEnd = state.flipEnd === true;
  const shankClearance = state.shankClearance === true;
  const clearanceOverride = resolvedClearanceOverrideMm(state.clearance ?? '');
  const depthOverride = resolvedDepthOverrideMm(state.depth ?? '');

  // Assign effective side per face: primary uses `state.side`, every additional face uses
  // its own detected concavity (convex shaft = external, concave hole = internal).
  const sideOf = (f: ThreadFacePick, idx: number): ThreadSide => {
    if (idx === 0) return state.side;
    return f.suggestedSide;
  };

  // Auto-pair coaxial opposite-side faces on different bodies into phase-locked mating pairs.
  const paired = new Set<number>();
  const pairs: [number, number][] = [];
  for (let i = 0; i < valid.length; i += 1) {
    if (paired.has(i)) continue;
    const si = sideOf(valid[i], i);
    for (let j = i + 1; j < valid.length; j += 1) {
      if (paired.has(j)) continue;
      if (valid[i].bodyId === valid[j].bodyId) continue;
      const sj = sideOf(valid[j], j);
      if (si === sj) continue;
      if (areCoaxialFrames(valid[i].cylinder!, valid[j].cylinder!)) {
        paired.add(i);
        paired.add(j);
        pairs.push([i, j]);
        break;
      }
    }
  }

  const specs: ThreadPreviewSpec[] = [];

  const endCapInnerRadius = (
    bodyId: string,
    cyl: ThreadCylinderFrame,
    tEnd: number,
  ): number => {
    const solid = useKernelStore.getState().solids.find((s) => s.bodyId === bodyId);
    if (!solid) return 0;
    for (const f of solid.faces) {
      if (f.geomType !== 'plane') continue;
      const pos = f.positions;
      if (pos.length < 9) continue;
      let tMinF = Infinity;
      let tMaxF = -Infinity;
      let rMinF = Infinity;
      let rMaxF = 0;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const vx = pos[i] - cyl.origin[0];
        const vy = pos[i + 1] - cyl.origin[1];
        const vz = pos[i + 2] - cyl.origin[2];
        const t = vx * cyl.axis[0] + vy * cyl.axis[1] + vz * cyl.axis[2];
        if (t < tMinF) tMinF = t;
        if (t > tMaxF) tMaxF = t;
        const px = vx - t * cyl.axis[0];
        const py = vy - t * cyl.axis[1];
        const pz = vz - t * cyl.axis[2];
        const r = Math.hypot(px, py, pz);
        if (r < rMinF) rMinF = r;
        if (r > rMaxF) rMaxF = r;
      }
      if (
        rMaxF <= cyl.radius + 0.08 &&
        tMaxF - tMinF < 0.05 &&
        Math.abs((tMinF + tMaxF) * 0.5 - tEnd) < 0.05
      ) {
        return rMinF > 0.05 && rMinF < cyl.radius - 0.05 ? rMinF : 0;
      }
    }
    return 0;
  };

  const makeEndFlags = (
    bodyId: string,
    cyl: ThreadCylinderFrame,
    span: { tStart: number; tEnd: number },
    side: ThreadSide,
  ) => {
    const shoulderMin = side === 'external' && meshHasShoulderBeyond(bodyId, cyl, cyl.tMin, -1);
    const shoulderMax = side === 'external' && meshHasShoulderBeyond(bodyId, cyl, cyl.tMax, 1);
    // A hole whose end meets a ceiling/floor/plate is blocked there, not open.
    const ceilingMin = side === 'internal' && meshHasCapDisc(bodyId, cyl, cyl.tMin);
    const ceilingMax = side === 'internal' && meshHasCapDisc(bodyId, cyl, cyl.tMax);
    const openStart = span.tStart <= cyl.tMin + 1e-3 && !shoulderMin && !ceilingMin;
    const openEnd = span.tEnd >= cyl.tMax - 1e-3 && !shoulderMax && !ceilingMax;
    const wantStart = flipEnd ? state.leadOut === true : state.leadIn === true;
    const wantEnd = flipEnd ? state.leadIn === true : state.leadOut === true;
    // "Chamfered tip" lands on whichever end of the thread is actually open (never mid-wall).
    const chamferStart = wantStart && openStart;
    const chamferEnd = (wantEnd && openEnd) || (wantStart && !openStart && openEnd);
    const capInnerRadiusStart =
      side === 'external' && openStart ? endCapInnerRadius(bodyId, cyl, cyl.tMin) : 0;
    const capInnerRadiusEnd =
      side === 'external' && openEnd ? endCapInnerRadius(bodyId, cyl, cyl.tMax) : 0;
    return { openStart, openEnd, chamferStart, chamferEnd, capInnerRadiusStart, capInnerRadiusEnd };
  };

  // Emit phase-locked mating pairs
  for (const [i, j] of pairs) {
    const si = sideOf(valid[i], i);
    const extPick = si === 'external' ? valid[i] : valid[j];
    const intPick = si === 'external' ? valid[j] : valid[i];
    const cyl = extPick.cylinder!;
    const mateCyl = intPick.cylinder!;
    const pitch = resolvedThreadPitchMm({
      series: state.series,
      size: state.size,
      pitchOverride: state.pitchOverride ?? '',
      face: extPick,
    });
    if (!(pitch > 0)) continue;
    const tooth = threadToothGeometry(pitch, state.profile, state.fit, clearanceOverride, depthOverride);
    const span = computeSpan(cyl.tMin, cyl.tMax, state.fullLength, flipEnd, state.offset, state.length);
    if (!span) continue;

    const effClear = effectiveRadialClearanceMm(
      tooth.clearance,
      cyl.radius,
      'external',
      clearanceOverride !== null,
    );
    const bias = state.clearanceBias ?? 'split';
    const extClear = bias === 'shaft' ? 0 : bias === 'hole' ? effClear : effClear / 2;
    const intClear = bias === 'shaft' ? effClear : bias === 'hole' ? 0 : effClear / 2;
    const extCrest = Math.max(0.2, cyl.radius - extClear);
    const effDepth = Math.min(tooth.depth, Math.max(0.1, extCrest * 0.65));
    const intCrest = Math.max(0.2, cyl.radius - effDepth + intClear);
    const effTooth = { ...tooth, depth: effDepth };

    const proj = (t: number) => {
      const vx = mateCyl.origin[0] + mateCyl.axis[0] * t - cyl.origin[0];
      const vy = mateCyl.origin[1] + mateCyl.axis[1] * t - cyl.origin[1];
      const vz = mateCyl.origin[2] + mateCyl.axis[2] * t - cyl.origin[2];
      return vx * cyl.axis[0] + vy * cyl.axis[1] + vz * cyl.axis[2];
    };
    const p1 = proj(mateCyl.tMin);
    const p2 = proj(mateCyl.tMax);
    const mateTMin = Math.min(p1, p2);
    const mateTMax = Math.max(p1, p2);
    const mateStart = Math.max(mateTMin, span.tStart);
    const mateEnd = Math.min(mateTMax, span.tEnd);

    const extFlags = makeEndFlags(extPick.bodyId, cyl, span, 'external');
    const extRunoutDz = Math.min(pitch * 0.45, (span.tEnd - span.tStart) * 0.22);
    const extTaperStart = !extFlags.openStart && span.tStart > cyl.tMin + 1e-3 ? span.tStart : undefined;
    const extTaperEnd = !extFlags.openEnd && span.tEnd < cyl.tMax - 1e-3 ? span.tEnd : undefined;
    const intFlags = makeEndFlags(
      intPick.bodyId,
      { ...mateCyl, origin: cyl.origin, axis: cyl.axis, tMin: mateTMin, tMax: mateTMax },
      { tStart: mateStart, tEnd: mateEnd },
      'internal',
    );
    specs.push({
      bodyId: extPick.bodyId,
      origin: cyl.origin,
      axis: cyl.axis,
      radius: extCrest,
      faceRadius: cyl.radius,
      faceTMin: cyl.tMin,
      faceTMax: cyl.tMax,
      tMin: span.tStart,
      tMax: span.tEnd,
      pitch,
      depth: effDepth,
      tooth: effTooth,
      side: 'external',
      hand: state.hand,
      profile: state.profile,
      phaseRef: span.tStart,
      phaseShift: 0,
      chamferStart: extFlags.chamferStart,
      chamferEnd: extFlags.chamferEnd,
      runoutStart: !extFlags.openStart,
      runoutEnd: !extFlags.openEnd,
      capInnerRadiusStart: extFlags.capInnerRadiusStart,
      capInnerRadiusEnd: extFlags.capInnerRadiusEnd,
      shankClearance,
    });
    if (mateEnd > mateStart + 1e-4) {
      specs.push({
        bodyId: intPick.bodyId,
        origin: cyl.origin,
        axis: cyl.axis,
        radius: intCrest,
        faceRadius: mateCyl.radius,
        faceTMin: mateTMin,
        faceTMax: mateTMax,
        tMin: mateStart,
        tMax: mateEnd,
        pitch,
        depth: effDepth,
        tooth: effTooth,
        side: 'internal',
        hand: state.hand,
        profile: state.profile,
        phaseRef: span.tStart,
        phaseShift: pitch / 2,
        chamferStart: intFlags.chamferStart,
        chamferEnd: intFlags.chamferEnd,
        runoutStart: mateStart > mateTMin + 1e-3 || (span.tStart > cyl.tMin + 1e-3 && Math.abs(mateStart - span.tStart) < 1e-2),
        runoutEnd: mateEnd < mateTMax - 1e-3 || (span.tEnd < cyl.tMax - 1e-3 && Math.abs(mateEnd - span.tEnd) < 1e-2),
        partnerTaperStart: extTaperStart,
        partnerTaperEnd: extTaperEnd,
        partnerTaperDz: extRunoutDz,
        shankClearance,
      });
    }
  }

  // Emit unpaired single faces
  for (let i = 0; i < valid.length; i += 1) {
    if (paired.has(i)) continue;
    const pick = valid[i];
    const cyl = pick.cylinder!;
    const side = sideOf(pick, i);
    const pitch = resolvedThreadPitchMm({
      series: state.series,
      size: state.size,
      pitchOverride: state.pitchOverride ?? '',
      face: pick,
    });
    if (!(pitch > 0)) continue;
    const tooth = threadToothGeometry(pitch, state.profile, state.fit, clearanceOverride, depthOverride);
    const span = computeSpan(cyl.tMin, cyl.tMax, state.fullLength, flipEnd, state.offset, state.length);
    if (!span) continue;

    const effectiveClearance = effectiveRadialClearanceMm(
      tooth.clearance,
      cyl.radius,
      side,
      clearanceOverride !== null,
    );
    const hasCutMate =
      side === 'external' &&
      Boolean(state.cutIntoBodies && state.cutIntoBodies.some((bid) => bid !== pick.bodyId));
    const bias = state.clearanceBias ?? 'split';
    const extClear =
      bias === 'shaft' ? 0 : bias === 'hole' ? effectiveClearance : effectiveClearance / 2;
    const targetCrest =
      side === 'external'
        ? Math.max(0.2, cyl.radius - (hasCutMate ? extClear : effectiveClearance))
        : cyl.radius + effectiveClearance;
    const effectiveDepth =
      side === 'external'
        ? Math.min(tooth.depth, Math.max(0.1, targetCrest * 0.65))
        : tooth.depth;
    const flags = makeEndFlags(pick.bodyId, cyl, span, side);
    specs.push({
      bodyId: pick.bodyId,
      origin: cyl.origin,
      axis: cyl.axis,
      radius: targetCrest,
      faceRadius: cyl.radius,
      faceTMin: cyl.tMin,
      faceTMax: cyl.tMax,
      tMin: span.tStart,
      tMax: span.tEnd,
      pitch,
      depth: effectiveDepth,
      tooth: { ...tooth, depth: effectiveDepth },
      side,
      hand: state.hand,
      profile: state.profile,
      phaseRef: span.tStart,
      phaseShift: side === 'external' ? 0 : pitch / 2,
      chamferStart: flags.chamferStart,
      chamferEnd: flags.chamferEnd,
      runoutStart: !flags.openStart,
      runoutEnd: !flags.openEnd,
      capInnerRadiusStart: flags.capInnerRadiusStart,
      capInnerRadiusEnd: flags.capInnerRadiusEnd,
      shankClearance: shankClearance || (hasCutMate && bias === 'hole'),
    });
  }

  return specs;
}

/** Single-spec convenience wrapper kept for compatibility. */
export function threadViewportPreviewSpec(
  state: Parameters<typeof threadViewportPreviewSpecs>[0],
): ThreadPreviewSpec | null {
  return threadViewportPreviewSpecs(state)[0] ?? null;
}

/** True if the far end of the picked cylinder is an open end (not attached to a bolt head). */
export function threadHasOpenFarEnd(state: {
  face: ThreadFacePick | null;
  side: ThreadSide;
  flipEnd: boolean;
}): boolean {
  const cyl = state.face?.cylinder;
  if (!state.face || !cyl) return false;
  if (state.side === 'internal') return true;
  const farCap = state.flipEnd ? cyl.tMin : cyl.tMax;
  const farSign: -1 | 1 = state.flipEnd ? -1 : 1;
  return !meshHasShoulderBeyond(state.face.bodyId, cyl, farCap, farSign);
}

/** Find all downstream bodyIds copied from `sourceBodyIds` via `solid.move` (`copy: true`). */
function copiedBodyMap(
  sourceBodyIds: Iterable<string>,
  downstreamFeatures: readonly FeatureNode[] | undefined,
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (!downstreamFeatures || downstreamFeatures.length === 0) return result;
  const lineage = new Map<string, string>(); // bodyId -> original sourceBodyId
  for (const id of sourceBodyIds) lineage.set(id, id);

  for (const f of downstreamFeatures) {
    if (f.suppressed || f.type !== 'solid.move' || f.params.copy !== true || f.params.target === 'faces') {
      continue;
    }
    const rawBodies = Array.isArray(f.params.bodies)
      ? f.params.bodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
      : [];
    const primaryBody = typeof f.params.body === 'string' && f.params.body ? f.params.body : '';
    const srcIds = rawBodies.length > 0 ? rawBodies : primaryBody ? [primaryBody] : [];
    const rawCopyBodies = Array.isArray(f.params.copyBodies)
      ? f.params.copyBodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
      : [];
    const fallbackOut = f.outputs?.bodies ?? [];
    const singleCopy =
      typeof f.params.copyBody === 'string' && f.params.copyBody
        ? f.params.copyBody
        : fallbackOut[0] || `body_${f.id}`;

    srcIds.forEach((srcId, i) => {
      const root = lineage.get(srcId);
      if (!root) return;
      const outId = rawCopyBodies[i] ?? fallbackOut[i] ?? (i === 0 ? singleCopy : `body_${f.id}_${i}`);
      if (!outId || lineage.has(outId)) return;
      lineage.set(outId, root);
      const list = result.get(root) ?? [];
      list.push(outId);
      result.set(root, list);
    });
  }
  return result;
}

/**
 * Resolve newly Combine-Cut coaxial internal hole face(s) on `cutIntoBodies` targets from
 * `solids` (used by both live preview with `previewSolids` and committed deferred threads).
 */
export function resolveCutBodyHolePicks(
  selected: readonly ThreadFacePick[],
  primarySide: ThreadSide,
  cutIntoBodies: readonly string[],
  solids: readonly { bodyId: string; faces: TessellatedFaceMesh[] }[],
): ThreadFacePick[] {
  if (cutIntoBodies.length === 0) return [];
  const extSelected = selected.filter(
    (rf, idx) => (idx === 0 ? primarySide : rf.suggestedSide) === 'external' && rf.cylinder,
  );
  if (extSelected.length === 0) return [];
  const seenKeys = new Set(selected.map((rf) => `${rf.bodyId}|${rf.faceName}`));
  const out: ThreadFacePick[] = [];
  for (const cutBodyId of cutIntoBodies) {
    const solid = solids.find((s) => s.bodyId === cutBodyId);
    if (!solid) continue;
    for (const ext of extSelected) {
      if (ext.bodyId === cutBodyId || !ext.cylinder) continue;
      for (const mesh of solid.faces) {
        if (mesh.geomType !== 'cylinder') continue;
        const mc = cylinderFrameFromMesh(mesh);
        if (!mc || !isConcaveHoleFace(mesh)) continue;
        if (!areCoaxialFrames(ext.cylinder, mc)) continue;
        if (Math.abs(mc.radius - ext.cylinder.radius) > 0.5) continue;
        const key = `${cutBodyId}|${mesh.faceName}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const centroid = mesh.signature?.centroid ?? mc.origin;
        out.push({
          bodyId: cutBodyId,
          faceName: mesh.faceName,
          origin: [centroid[0], centroid[1], centroid[2]],
          normal: [0, 0, 1],
          ref: topoFaceRef(cutBodyId, mesh.faceName, mesh.signature ?? signatureFromOrigin(centroid)),
          radius: mc.radius,
          cylinder: mc,
          label: humanFaceLabel('internal', mc.radius),
          suggestedSide: 'internal',
        });
        break;
      }
    }
  }
  return out;
}

/** Build `ThreadPreviewSpec`s for a committed deferred (`modeled: false`) `solid.thread` feature. */
export function committedDeferredThreadSpecs(
  feature: FeatureNode,
  solids: readonly { bodyId: string; faces: TessellatedFaceMesh[] }[],
  downstreamFeatures?: readonly FeatureNode[],
): { specs: ThreadPreviewSpec[]; maskedFaces: { bodyId: string; faceName: string; cylinder?: ThreadCylinderFrame; side: ThreadSide; runoutStart?: boolean; runoutEnd?: boolean }[] } {
  if (feature.type !== 'solid.thread' || feature.suppressed || feature.params.modeled === true) {
    return { specs: [], maskedFaces: [] };
  }
  const rawFaces = feature.refs.faces;
  const faceRefs: TopoRef[] = [];
  if (Array.isArray(rawFaces) && rawFaces.length > 0) {
    for (const item of rawFaces) {
      if (item && item.kind === 'topo') faceRefs.push(item as TopoRef);
    }
  } else {
    const rawFace = feature.refs.face;
    const faceRef =
      rawFace && !Array.isArray(rawFace) && rawFace.kind === 'topo' ? (rawFace as TopoRef) : null;
    if (faceRef) faceRefs.push(faceRef);
    const rawMate = feature.refs.mateFace;
    const mateRef =
      rawMate && !Array.isArray(rawMate) && rawMate.kind === 'topo' ? (rawMate as TopoRef) : null;
    if (mateRef) faceRefs.push(mateRef);
  }
  if (faceRefs.length === 0) return { specs: [], maskedFaces: [] };

  const series = THREAD_SERIES.includes(feature.params.series as ThreadSeries)
    ? (feature.params.series as ThreadSeries)
    : 'print';
  const side: ThreadSide = feature.params.side === 'internal' ? 'internal' : 'external';
  const mateSide: ThreadSide = side === 'external' ? 'internal' : 'external';

  const findPick = (ref: TopoRef, fallbackSide: ThreadSide, detectSide: boolean, targetBodyId?: string): ThreadFacePick | null => {
    const bodyId = targetBodyId ?? ref.body;
    const solid = solids.find((item) => item.bodyId === bodyId);
    if (!solid) return null;
    let mesh = solid.faces.find((f) => f.faceName === ref.name && (f.geomType === 'cylinder' || f.geomType === 'cone'));
    if (!mesh && !targetBodyId) {
      const c = ref.signature?.centroid;
      let bestDist = Infinity;
      for (const f of solid.faces) {
        if (f.geomType !== 'cylinder' && f.geomType !== 'cone') continue;
        const fc = f.signature?.centroid ?? f.cylinder?.origin;
        if (!fc || !c) continue;
        const d = Math.hypot(fc[0] - c[0], fc[1] - c[1], fc[2] - c[2]);
        if (d < bestDist) {
          bestDist = d;
          mesh = f;
        }
      }
    }
    if (!mesh) return null;
    const cylinder = cylinderFrameFromMesh(mesh);
    if (!cylinder) return null;
    const s: ThreadSide = detectSide ? (isConcaveHoleFace(mesh) ? 'internal' : 'external') : fallbackSide;
    return {
      bodyId,
      faceName: mesh.faceName,
      origin: [cylinder.origin[0], cylinder.origin[1], cylinder.origin[2]],
      normal: [0, 0, 1],
      ref: targetBodyId ? { ...ref, body: bodyId } : ref,
      radius: cylinder.radius,
      cylinder,
      label: humanFaceLabel(s, cylinder.radius),
      suggestedSide: s,
    };
  };

  const resolvedFaces: ThreadFacePick[] = [];
  for (let i = 0; i < faceRefs.length; i += 1) {
    const p = findPick(
      faceRefs[i],
      i === 0 ? side : mateSide,
      i > 0 && Array.isArray(rawFaces) && rawFaces.length > 0,
    );
    if (p) resolvedFaces.push(p);
  }
  // Propagate deferred threads to any bodies copied from these threaded bodies via `solid.move (copy: true)`.
  const copies = copiedBodyMap(
    faceRefs.map((r) => r.body),
    downstreamFeatures,
  );
  for (let i = 0; i < faceRefs.length; i += 1) {
    const ref = faceRefs[i];
    const copiedIds = copies.get(ref.body);
    if (!copiedIds) continue;
    for (const copyId of copiedIds) {
      const p = findPick(
        ref,
        i === 0 ? side : mateSide,
        i > 0 && Array.isArray(rawFaces) && rawFaces.length > 0,
        copyId,
      );
      if (p) resolvedFaces.push(p);
    }
  }
  if (resolvedFaces.length === 0) return { specs: [], maskedFaces: [] };

  // For `cutIntoBodies` ("Thread into body"), the feature already Combine-Cut the shaft out of
  // each target body — resolve the newly cut coaxial internal hole face on each target body and
  // append it to `resolvedFaces` so it goes through the EXACT same mating-pair preview & masking!
  const cutIntoBodies: string[] = Array.isArray(feature.params.cutIntoBodies)
    ? feature.params.cutIntoBodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
    : [];
  if (cutIntoBodies.length > 0) {
    resolvedFaces.push(...resolveCutBodyHolePicks(resolvedFaces, side, cutIntoBodies, solids));
  }
  const specs = threadViewportPreviewSpecs({
    face: resolvedFaces[0],
    faces: resolvedFaces,
    mateFace: resolvedFaces.length === 2 ? resolvedFaces[1] : null,
    series,
    size: typeof feature.params.size === 'string' ? feature.params.size : defaultThreadSize(series),
    pitchOverride:
      typeof feature.params.pitch === 'number' && feature.params.pitch > 0
        ? String(feature.params.pitch)
        : '',
    side,
    hand: feature.params.hand === 'left' ? 'left' : 'right',
    fit: (feature.params.fit as ThreadFit | undefined) ?? defaultThreadFit(series),
    clearance: asExprString((feature.params.clearance as ExpressionInput | undefined) ?? ''),
    clearanceBias:
      feature.params.clearanceBias === 'shaft' || feature.params.clearanceBias === 'hole'
        ? feature.params.clearanceBias
        : 'split',
    depth: asExprString((feature.params.depth as ExpressionInput | undefined) ?? ''),
    profile: (feature.params.profile as ThreadProfile | undefined) ?? defaultThreadProfile(series),
    fullLength: feature.params.fullLength !== false,
    length: asExprString((feature.params.length as ExpressionInput | undefined) ?? '10'),
    offset: asExprString((feature.params.offset as ExpressionInput | undefined) ?? ''),
    flipEnd: feature.params.flipEnd === true,
    leadIn: feature.params.leadIn !== false,
    leadOut: feature.params.leadOut === true,
    shankClearance: feature.params.shankClearance !== false,
  });

  const maskedFaces: { bodyId: string; faceName: string; cylinder?: ThreadCylinderFrame; side: ThreadSide; runoutStart?: boolean; runoutEnd?: boolean }[] = [];
  for (const rf of resolvedFaces) {
    const spec = specs.find(
      (sp) =>
        sp.bodyId === rf.bodyId &&
        rf.cylinder &&
        Math.hypot(
          sp.origin[0] - rf.cylinder.origin[0],
          sp.origin[1] - rf.cylinder.origin[1],
          sp.origin[2] - rf.cylinder.origin[2],
        ) < 50,
    );
    maskedFaces.push({
      bodyId: rf.bodyId,
      faceName: rf.faceName,
      cylinder: rf.cylinder,
      side: spec?.side ?? rf.suggestedSide,
      runoutStart: spec?.runoutStart,
      runoutEnd: spec?.runoutEnd,
    });
  }
  return { specs, maskedFaces };
}

/** 3D drag arrow geometry along the cylinder axis for interactive length dragging. */
export function threadLengthArrowGeometry(state: {
  face: ThreadFacePick | null;
  fullLength: boolean;
  length: string;
  offset: string;
  flipEnd: boolean;
}): {
  origin: Vec3;
  dir: Vec3;
  distance: number;
  maxDistance: number;
  offsetMm: number;
  totalHeight: number;
} | null {
  const cyl = state.face?.cylinder;
  if (!cyl) return null;
  const height = cyl.tMax - cyl.tMin;
  if (!(height > 1e-4)) return null;
  const span = computeSpan(
    cyl.tMin,
    cyl.tMax,
    state.fullLength,
    state.flipEnd,
    state.offset,
    state.length,
  );
  if (!span) return null;

  const doc = useDocumentStore.getState().document;
  let offsetMm = 0;
  if (state.offset.trim()) {
    try {
      offsetMm = Math.max(0, Math.min(height, userLengthMm(state.offset, parameterContext(doc))));
    } catch {
      offsetMm = 0;
    }
  }
  const maxDistance = Math.max(0.5, height - offsetMm);
  const distance = span.tEnd - span.tStart;

  // Offset arrow slightly outside the cylinder surface so it's easy to grab.
  const a = cyl.axis;
  const helper: Vec3 = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  let rx = helper[1] * a[2] - helper[2] * a[1];
  let ry = helper[2] * a[0] - helper[0] * a[2];
  let rz = helper[0] * a[1] - helper[1] * a[0];
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;
  const radialPad = cyl.radius + Math.max(2, cyl.radius * 0.25);

  const dir: Vec3 = state.flipEnd ? [-a[0], -a[1], -a[2]] : [a[0], a[1], a[2]];
  const startT = state.flipEnd ? span.tEnd : span.tStart;
  const origin: Vec3 = [
    cyl.origin[0] + a[0] * startT + rx * radialPad,
    cyl.origin[1] + a[1] * startT + ry * radialPad,
    cyl.origin[2] + a[2] * startT + rz * radialPad,
  ];
  return { origin, dir, distance, maxDistance, offsetMm, totalHeight: height };
}

let lastCutPreviewKey: string | null = null;

export const useThreadStore = create<ThreadSession>((set, get) => ({
  active: false,
  editingId: null,
  series: 'print',
  size: defaultThreadSize('print'),
  pitchOverride: '',
  side: 'external',
  hand: 'right',
  fit: defaultThreadFit('print'),
  clearance: '',
  clearanceBias: 'split',
  depth: '',
  profile: defaultThreadProfile('print'),
  modeled: false,
  sideLocked: false,
  fullLength: true,
  length: '10',
  offset: '',
  flipEnd: false,
  leadIn: false,
  leadOut: false,
  shankClearance: false,
  face: null,
  faces: [],
  mateFace: null,
  suggestedMate: null,
  suggestedMates: [],
  pickingMate: false,
  cutIntoBodies: [],
  suggestedCutBodies: [],
  pickingCutBody: false,
  hoveredCutBodyId: null,
  xray: false,
  draggingLength: false,
  editWaitGen: null,
  error: null,

  open: () => {
    if (get().editingId) get().close();
    else if (get().active) return;
    activateTool('thread', 'Solid');
    const picked = pickedFaceOf(useSelectionStore.getState().items);
    let face: ThreadFacePick | null = null;
    let error: string | null = null;
    let side: ThreadSide = 'external';
    const series: ThreadSeries = 'print';
    let size = defaultThreadSize(series);
    let length = '10';
    let flipEnd = false;
    let suggestedMate: ThreadFacePick | null = null;
    let suggestedMates: ThreadFacePick[] = [];
    let suggestedCutBodies: string[] = [];
    if (picked) {
      face = pickFromFace(picked);
      if (!face) {
        error = 'Select a cylindrical face.';
      } else {
        side = face.suggestedSide;
        size = nearestSize(series, face.radius);
        face = { ...face, label: humanFaceLabel(side, face.radius) };
        if (face.cylinder) {
          length = formatSketchMm(face.cylinder.tMax - face.cylinder.tMin);
          if (side === 'external') {
            const shoulderMin = meshHasShoulderBeyond(face.bodyId, face.cylinder, face.cylinder.tMin, -1);
            const shoulderMax = meshHasShoulderBeyond(face.bodyId, face.cylinder, face.cylinder.tMax, 1);
            // Always start from the open bolt tip (if head is at tMin and tip is at tMax, flipEnd = true)
            if (shoulderMin && !shoulderMax) flipEnd = true;
          }
        }
        suggestedMates = findAllSuggestedMates([face], side);
        suggestedMate = suggestedMates[0] ?? null;
        suggestedCutBodies = findSuggestedCutBodies([face], side, [], suggestedMates);
      }
    }
    set({
      active: true,
      editingId: null,
      series,
      size,
      pitchOverride: '',
      side,
      hand: 'right',
      fit: defaultThreadFit(series),
      clearance: '',
      clearanceBias: 'split',
      depth: '',
      profile: defaultThreadProfile(series),
      modeled: false,
      sideLocked: false,
      fullLength: true,
      length,
      offset: '',
      flipEnd,
      leadIn: false,
      leadOut: false,
      shankClearance: false,
      face,
      faces: face ? [face] : [],
      mateFace: null,
      suggestedMate,
      suggestedMates,
      pickingMate: false,
      cutIntoBodies: [],
      suggestedCutBodies,
      pickingCutBody: false,
      hoveredCutBodyId: null,
      xray: false,
      draggingLength: false,
      editWaitGen: null,
      error,
    });
    get().syncPreview();
  },

  edit: (feature) => {
    if (feature.type !== 'solid.thread') return;
    activateTool('thread', 'Solid');
    const rawFaces = feature.refs.faces;
    const faceRefs: TopoRef[] = [];
    if (Array.isArray(rawFaces) && rawFaces.length > 0) {
      for (const item of rawFaces) {
        if (item && item.kind === 'topo') faceRefs.push(item as TopoRef);
      }
    } else {
      const rawFace = feature.refs.face;
      const faceRef =
        rawFace && !Array.isArray(rawFace) && rawFace.kind === 'topo' ? (rawFace as TopoRef) : null;
      if (faceRef) faceRefs.push(faceRef);
      const rawMate = feature.refs.mateFace;
      const mateRef =
        rawMate && !Array.isArray(rawMate) && rawMate.kind === 'topo' ? (rawMate as TopoRef) : null;
      if (mateRef) faceRefs.push(mateRef);
    }
    const series = THREAD_SERIES.includes(feature.params.series as ThreadSeries)
      ? (feature.params.series as ThreadSeries)
      : 'print';
    const side: ThreadSide = feature.params.side === 'internal' ? 'internal' : 'external';
    const mateSide: ThreadSide = side === 'external' ? 'internal' : 'external';
    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    const isModeled = feature.params.modeled === true;
    const waitGen = isModeled ? useKernelStore.getState().generation : null;
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
      deactivateTool('thread');
      set({
        active: false,
        editingId: null,
        face: null,
        faces: [],
        mateFace: null,
        suggestedMate: null,
        suggestedMates: [],
        pickingMate: false,
        draggingLength: false,
        editWaitGen: null,
        error: null,
      });
      resumeFeatureTip();
      return;
    }
    const stubPick = (ref: TopoRef, s: ThreadSide): ThreadFacePick => ({
      bodyId: ref.body,
      faceName: ref.name,
      origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
      normal: [0, 0, 1],
      ref,
      label: humanFaceLabel(s, undefined),
      suggestedSide: s,
    });
    // For modeled threads, wait for the rollback rebuild (generation > waitGen) before
    // reading `face.cylinder` — otherwise we'd accidentally match a tiny 0.8mm crest ribbon
    // from the still-threaded solid!
    const faces: ThreadFacePick[] = faceRefs.map((ref, idx) => {
      const s = idx === 0 ? side : mateSide;
      if (isModeled) return stubPick(ref, s);
      const enriched = enrichPickFromRef(ref, s);
      if (idx > 0 && Array.isArray(rawFaces) && rawFaces.length > 0) {
        const live = pickFromFace({
          bodyId: ref.body,
          faceName: ref.name,
          origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
          normal: [0, 0, 1],
          ref,
        });
        if (live) return live;
      }
      return enriched;
    });
    const face = faces[0] ?? null;
    const mateFace = faces.length === 2 ? faces[1] : null;
    const cutIntoBodies: string[] = Array.isArray(feature.params.cutIntoBodies)
      ? feature.params.cutIntoBodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
      : [];
    const suggestedMates = isModeled ? [] : findAllSuggestedMates(faces, side);
    const suggestedMate = suggestedMates[0] ?? null;
    const suggestedCutBodies = isModeled
      ? []
      : findSuggestedCutBodies(faces, side, cutIntoBodies, suggestedMates);
    set({
      active: true,
      editingId: feature.id,
      series,
      size: typeof feature.params.size === 'string' ? feature.params.size : defaultThreadSize(series),
      pitchOverride:
        typeof feature.params.pitch === 'number' && feature.params.pitch > 0
          ? String(feature.params.pitch)
          : '',
      side,
      hand: feature.params.hand === 'left' ? 'left' : 'right',
      fit:
        feature.params.fit === 'exact' ||
        feature.params.fit === 'snug' ||
        feature.params.fit === 'standard' ||
        feature.params.fit === 'loose' ||
        feature.params.fit === 'close'
          ? feature.params.fit
          : defaultThreadFit(series),
      clearance: asExprString((feature.params.clearance as ExpressionInput | undefined) ?? ''),
      clearanceBias:
        feature.params.clearanceBias === 'shaft' || feature.params.clearanceBias === 'hole'
          ? feature.params.clearanceBias
          : 'split',
      depth: asExprString((feature.params.depth as ExpressionInput | undefined) ?? ''),
      profile:
        feature.params.profile === 'print' ||
        feature.params.profile === 'print50' ||
        feature.params.profile === 'sharp'
          ? feature.params.profile
          : defaultThreadProfile(series),
      modeled: isModeled,
      sideLocked: true,
      fullLength: feature.params.fullLength !== false,
      length: asExprString(
        (feature.params.length as ExpressionInput | undefined) ??
          (face?.cylinder ? formatSketchMm(face.cylinder.tMax - face.cylinder.tMin) : '10'),
      ),
      offset: asExprString((feature.params.offset as ExpressionInput | undefined) ?? ''),
      flipEnd: feature.params.flipEnd === true,
      leadIn: feature.params.leadIn === true,
      leadOut: feature.params.leadOut === true,
      shankClearance: feature.params.shankClearance === true,
      face,
      faces,
      mateFace,
      suggestedMate,
      suggestedMates,
      pickingMate: false,
      cutIntoBodies,
      suggestedCutBodies,
      pickingCutBody: false,
      hoveredCutBodyId: null,
      xray: false,
      draggingLength: false,
      editWaitGen: waitGen,
      error: null,
    });
    void atTip;
    void held;
    get().syncPreview();
  },

  close: () => {
    const editing = get().editingId;
    lastCutPreviewKey = null;
    deactivateTool('thread');
    if (editing) resumeFeatureTip();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      active: false,
      editingId: null,
      face: null,
      faces: [],
      mateFace: null,
      suggestedMate: null,
      suggestedMates: [],
      pickingMate: false,
      cutIntoBodies: [],
      suggestedCutBodies: [],
      pickingCutBody: false,
      hoveredCutBodyId: null,
      xray: false,
      draggingLength: false,
      editWaitGen: null,
      error: null,
      sideLocked: false,
    });
  },

  pickFace: (face) => {
    const pick = pickFromFace(face);
    if (!pick) {
      set({ error: 'Select a cylindrical face.' });
      return;
    }
    const state = get();
    const existing = state.faces.length > 0 ? state.faces : state.face ? [state.face] : [];
    const sameIdx = existing.findIndex(
      (f) => f.bodyId === pick.bodyId && f.faceName === pick.faceName,
    );

    // Clicking an already-selected face removes it (toggle behavior like fillet/chamfer)
    if (sameIdx >= 0) {
      get().removeFaceAt(sameIdx);
      return;
    }

    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });

    // Adding a 2nd..Nth cylindrical face (either via multi-select click or "+ Pair mating")
    if (existing.length > 0) {
      const nextFaces = [...existing, pick];
      const nextMate =
        nextFaces.length === 2 &&
        nextFaces[0].bodyId !== nextFaces[1].bodyId &&
        nextFaces[0].cylinder &&
        nextFaces[1].cylinder &&
        areCoaxialFrames(nextFaces[0].cylinder, nextFaces[1].cylinder)
          ? nextFaces[1]
          : null;
      const suggestedMates = findAllSuggestedMates(nextFaces, state.side);
      const owned = new Set(nextFaces.map((f) => f.bodyId));
      const cutIntoBodies = state.cutIntoBodies.filter((bid) => !owned.has(bid));
      const suggestedCutBodies = findSuggestedCutBodies(nextFaces, state.side, cutIntoBodies, suggestedMates);
      set({
        face: nextFaces[0],
        faces: nextFaces,
        mateFace: nextMate,
        suggestedMate: suggestedMates[0] ?? null,
        suggestedMates,
        pickingMate: false,
        cutIntoBodies,
        suggestedCutBodies,
        pickingCutBody: false,
        error: null,
      });
      get().syncPreview();
      return;
    }

    // First face picked: auto-detect side, size, full length, and open-tip orientation
    const side = state.sideLocked ? state.side : pick.suggestedSide;
    const labeled = { ...pick, label: humanFaceLabel(side, pick.radius), suggestedSide: pick.suggestedSide };
    const size = nearestSize(state.series, pick.radius);
    const length = pick.cylinder
      ? formatSketchMm(pick.cylinder.tMax - pick.cylinder.tMin)
      : state.length;
    let flipEnd = false;
    if (pick.cylinder && side === 'external') {
      const shoulderMin = meshHasShoulderBeyond(pick.bodyId, pick.cylinder, pick.cylinder.tMin, -1);
      const shoulderMax = meshHasShoulderBeyond(pick.bodyId, pick.cylinder, pick.cylinder.tMax, 1);
      if (shoulderMin && !shoulderMax) flipEnd = true;
    }
    const suggestedMates = findAllSuggestedMates([labeled], side);
    const cutIntoBodies = state.cutIntoBodies.filter((bid) => bid !== labeled.bodyId);
    const suggestedCutBodies = findSuggestedCutBodies([labeled], side, cutIntoBodies, suggestedMates);
    set({
      face: labeled,
      faces: [labeled],
      mateFace: null,
      suggestedMate: suggestedMates[0] ?? null,
      suggestedMates,
      pickingMate: false,
      cutIntoBodies,
      suggestedCutBodies,
      pickingCutBody: false,
      size,
      side,
      length,
      flipEnd,
      sideLocked: state.sideLocked,
      error: null,
    });
    get().syncPreview();
  },

  removeFaceAt: (index) => {
    const state = get();
    const existing = state.faces.length > 0 ? state.faces : state.face ? [state.face] : [];
    const nextFaces = existing.filter((_, i) => i !== index);
    const nextPrimary = nextFaces[0] ?? null;
    const nextSide = nextPrimary ? (index === 0 ? nextPrimary.suggestedSide : state.side) : state.side;
    const suggestedMates = findAllSuggestedMates(nextFaces, nextSide);
    const cutIntoBodies = nextFaces.length === 0 ? [] : state.cutIntoBodies;
    const suggestedCutBodies = findSuggestedCutBodies(nextFaces, nextSide, cutIntoBodies, suggestedMates);
    set({
      face: nextPrimary,
      faces: nextFaces,
      mateFace: nextFaces.length === 2 ? nextFaces[1] : null,
      side: nextSide,
      suggestedMate: suggestedMates[0] ?? null,
      suggestedMates,
      pickingMate: false,
      cutIntoBodies,
      suggestedCutBodies,
      pickingCutBody: false,
      error: null,
      sideLocked: nextFaces.length === 0 ? false : state.sideLocked,
    });
    get().syncPreview();
  },

  clearFace: () => {
    set({
      face: null,
      faces: [],
      mateFace: null,
      suggestedMate: null,
      suggestedMates: [],
      pickingMate: false,
      cutIntoBodies: [],
      suggestedCutBodies: [],
      pickingCutBody: false,
      error: null,
      sideLocked: false,
    });
    get().syncPreview();
  },

  setPickingMate: (picking) =>
    set({ pickingMate: picking, pickingCutBody: false, hoveredCutBodyId: null, error: null }),

  setPickingCutBody: (picking) =>
    set({ pickingCutBody: picking, pickingMate: false, hoveredCutBodyId: null, error: null }),

  setHoveredCutBodyId: (bodyId) => {
    if (get().hoveredCutBodyId !== bodyId) set({ hoveredCutBodyId: bodyId });
  },

  toggleCutBody: (bodyId) => {
    const state = get();
    const activeFaces = state.faces.length > 0 ? state.faces : state.face ? [state.face] : [];
    if (activeFaces.some((f) => f.bodyId === bodyId)) {
      set({ error: 'Pick a different body to thread into.' });
      return;
    }
    const exists = state.cutIntoBodies.includes(bodyId);
    const nextCut = exists
      ? state.cutIntoBodies.filter((id) => id !== bodyId)
      : [...state.cutIntoBodies, bodyId];
    const suggestedCutBodies = findSuggestedCutBodies(
      activeFaces,
      state.side,
      nextCut,
      state.suggestedMates,
    );
    set({
      cutIntoBodies: nextCut,
      suggestedCutBodies,
      pickingCutBody: false,
      hoveredCutBodyId: null,
      error: null,
    });
    get().syncPreview();
  },

  acceptSuggestedCutBodies: () => {
    const state = get();
    if (state.suggestedCutBodies.length === 0) return;
    const activeFaces = state.faces.length > 0 ? state.faces : state.face ? [state.face] : [];
    const nextCut = [...new Set([...state.cutIntoBodies, ...state.suggestedCutBodies])];
    const suggestedCutBodies = findSuggestedCutBodies(
      activeFaces,
      state.side,
      nextCut,
      state.suggestedMates,
    );
    set({
      cutIntoBodies: nextCut,
      suggestedCutBodies,
      pickingCutBody: false,
      modeled: true,
      error: null,
    });
    get().syncPreview();
  },

  clearCutBodies: () => {
    const state = get();
    const activeFaces = state.faces.length > 0 ? state.faces : state.face ? [state.face] : [];
    const suggestedCutBodies = findSuggestedCutBodies(
      activeFaces,
      state.side,
      [],
      state.suggestedMates,
    );
    set({
      cutIntoBodies: [],
      suggestedCutBodies,
      pickingCutBody: false,
      error: null,
    });
    get().syncPreview();
  },

  setXray: (xray) => set({ xray }),

  refreshFacesFromSolids: () => {
    const state = get();
    if (!state.active) return;
    if (state.editWaitGen !== null && useKernelStore.getState().generation <= state.editWaitGen) {
      return;
    }
    const existing = state.faces.length > 0 ? state.faces : state.face ? [state.face] : [];
    let changed = false;
    const nextFaces = existing.map((item, idx) => {
      if (item.cylinder) return item;
      const live = pickFromFace({
        bodyId: item.bodyId,
        faceName: item.faceName,
        origin: item.origin,
        normal: item.normal,
        ref: item.ref,
      });
      if (live?.cylinder) {
        changed = true;
        const s = idx === 0 ? state.side : live.suggestedSide;
        return { ...live, label: humanFaceLabel(s, live.radius), suggestedSide: live.suggestedSide };
      }
      return item;
    });
    if (changed) {
      const nextPrimary = nextFaces[0] ?? null;
      const nextMate = nextFaces.length === 2 ? nextFaces[1] : null;
      const suggestedMates = findAllSuggestedMates(nextFaces, state.side);
      const suggestedCutBodies = findSuggestedCutBodies(
        nextFaces,
        state.side,
        state.cutIntoBodies,
        suggestedMates,
      );
      const nextLength =
        state.fullLength && nextPrimary?.cylinder
          ? formatSketchMm(nextPrimary.cylinder.tMax - nextPrimary.cylinder.tMin)
          : state.length;
      set({
        face: nextPrimary,
        faces: nextFaces,
        mateFace: nextMate,
        suggestedMate: suggestedMates[0] ?? null,
        suggestedMates,
        suggestedCutBodies,
        length: nextLength,
        editWaitGen: null,
      });
    }
  },

  acceptSuggestedMate: () => {
    get().acceptAllSuggestedMates();
  },

  acceptAllSuggestedMates: () => {
    const state = get();
    const toAdd = state.suggestedMates.length > 0
      ? state.suggestedMates
      : state.suggestedMate
        ? [state.suggestedMate]
        : [];
    if (toAdd.length === 0) return;
    const existing = state.faces.length > 0 ? state.faces : state.face ? [state.face] : [];
    const seen = new Set(existing.map((f) => `${f.bodyId}|${f.faceName}`));
    const nextFaces = [...existing];
    for (const m of toAdd) {
      const k = `${m.bodyId}|${m.faceName}`;
      if (!seen.has(k)) {
        seen.add(k);
        nextFaces.push(m);
      }
    }
    const nextSuggested = findAllSuggestedMates(nextFaces, state.side);
    set({
      face: nextFaces[0] ?? null,
      faces: nextFaces,
      mateFace: nextFaces.length === 2 ? nextFaces[1] : null,
      suggestedMate: nextSuggested[0] ?? null,
      suggestedMates: nextSuggested,
      pickingMate: false,
      error: null,
    });
    get().syncPreview();
  },

  clearMateFace: () => {
    const state = get();
    const primary = state.faces[0] ?? state.face;
    const nextFaces = primary ? [primary] : [];
    const suggestedMates = findAllSuggestedMates(nextFaces, state.side);
    set({
      face: primary,
      faces: nextFaces,
      mateFace: null,
      suggestedMate: suggestedMates[0] ?? null,
      suggestedMates,
      pickingMate: false,
      error: null,
    });
    get().syncPreview();
  },

  matchExistingThread: (featureId) => {
    const match = existingThreadOptions(get().editingId).find((item) => item.id === featureId);
    if (!match) return;
    const oppositeSide: ThreadSide = match.side === 'external' ? 'internal' : 'external';
    const face = get().face;
    set({
      series: match.series,
      size: match.size,
      pitchOverride: match.pitch != null ? String(match.pitch) : '',
      side: oppositeSide,
      sideLocked: true,
      hand: match.hand,
      fit: match.fit,
      clearance: match.clearance ?? '',
      depth: match.depth ?? '',
      profile: match.profile,
      leadIn: match.leadIn,
      leadOut: match.leadOut,
      face: face ? { ...face, label: humanFaceLabel(oppositeSide, face.radius) } : null,
      error: null,
    });
    get().syncPreview();
  },

  setSeries: (series) => {
    const size = nearestSize(series, get().face?.radius) || defaultThreadSize(series);
    set({
      series,
      size,
      pitchOverride: '',
      depth: '',
      fit: defaultThreadFit(series),
      profile: defaultThreadProfile(series),
      error: null,
    });
    get().syncPreview();
  },

  setSize: (size) => {
    set({ size, pitchOverride: '', depth: '', error: null });
    get().syncPreview();
  },

  setPitchOverride: (pitchOverride) => {
    set({ pitchOverride, error: null });
    get().syncPreview();
  },

  setSide: (side) => {
    const state = get();
    const face = state.face;
    const mateFace = state.mateFace;
    const mateSide: ThreadSide = side === 'external' ? 'internal' : 'external';
    set({
      side,
      sideLocked: true,
      face: face ? { ...face, label: humanFaceLabel(side, face.radius) } : null,
      mateFace: mateFace ? { ...mateFace, label: humanFaceLabel(mateSide, mateFace.radius) } : null,
      error: null,
    });
    get().syncPreview();
  },

  setHand: (hand) => {
    set({ hand, error: null });
    get().syncPreview();
  },

  setFit: (fit) => {
    set({ fit, clearance: '', error: null });
    get().syncPreview();
  },

  setClearance: (clearance) => {
    set({ clearance, error: null });
    get().syncPreview();
  },

  setClearanceBias: (clearanceBias) => {
    set({ clearanceBias, error: null });
    get().syncPreview();
  },

  setDepth: (depth) => {
    set({ depth, error: null });
    get().syncPreview();
  },

  setProfile: (profile) => {
    set({ profile, depth: '', error: null });
    get().syncPreview();
  },

  setModeled: (modeled) => {
    set({ modeled, error: null });
    get().syncPreview();
  },

  setFullLength: (fullLength) => {
    const cyl = get().face?.cylinder;
    const nextLength =
      !fullLength && cyl && !get().length.trim()
        ? formatSketchMm(cyl.tMax - cyl.tMin)
        : get().length;
    set({ fullLength, length: nextLength, error: null });
    get().syncPreview();
  },

  setLength: (length) => {
    set({ length, fullLength: false, error: null });
    if (!get().draggingLength) get().syncPreview();
  },

  setOffset: (offset) => {
    set({ offset, error: null });
    get().syncPreview();
  },

  setSpan: (offset, length) => {
    if (length !== undefined) {
      set({ offset, length, fullLength: false, error: null });
    } else {
      set({ offset, error: null });
    }
    get().syncPreview();
  },

  setFlipEnd: (flipEnd) => {
    set({ flipEnd, error: null });
    get().syncPreview();
  },

  setLeadIn: (leadIn) => {
    set({ leadIn, error: null });
    get().syncPreview();
  },

  setLeadOut: (leadOut) => {
    set({ leadOut, error: null });
    get().syncPreview();
  },

  setShankClearance: (shankClearance) => {
    set({ shankClearance, error: null });
    get().syncPreview();
  },

  setDraggingLength: (draggingLength) => {
    const wasDragging = get().draggingLength;
    set({ draggingLength });
    if (wasDragging && !draggingLength) {
      get().syncPreview();
    }
  },

  resetSettings: () => {
    const state = get();
    const series: ThreadSeries = 'print';
    const face = state.face;
    const size = nearestSize(series, face?.radius) || defaultThreadSize(series);
    const length = face?.cylinder ? formatSketchMm(face.cylinder.tMax - face.cylinder.tMin) : '10';
    let flipEnd = false;
    if (face?.cylinder && state.side === 'external') {
      const shoulderMin = meshHasShoulderBeyond(face.bodyId, face.cylinder, face.cylinder.tMin, -1);
      const shoulderMax = meshHasShoulderBeyond(face.bodyId, face.cylinder, face.cylinder.tMax, 1);
      if (shoulderMin && !shoulderMax) flipEnd = true;
    }
    set({
      series,
      size,
      pitchOverride: '',
      depth: '',
      hand: 'right',
      fit: defaultThreadFit(series),
      clearance: '',
      clearanceBias: 'split',
      profile: defaultThreadProfile(series),
      fullLength: true,
      length,
      offset: '',
      flipEnd,
      leadIn: false,
      leadOut: false,
      shankClearance: false,
      error: null,
    });
    get().syncPreview();
  },

  syncPreview: () => {
    // Interactive thread teeth are driven at 60 FPS (<5 ms) by the exact helical-coordinate
    // mesh in `Viewport.tsx`. When `cutIntoBodies` is selected ("Thread into body"), run ONE
    // fast (~15 ms) Combine Cut (`keepTools: true`) preview so `displaySolids` immediately has
    // the real mating hole cut out of the target body — giving a 100% clean live preview &
    // Section Analysis with zero uncut-body lines while keeping length/pitch/clearance at 60 FPS!
    const state = get();
    if (state.active && state.face && state.cutIntoBodies.length > 0) {
      const doc = useDocumentStore.getState().document;
      const allFaces = state.faces.length > 0 ? state.faces : [state.face];
      const toolBodies = [
        ...new Set(
          allFaces
            .filter((f, idx) => (idx === 0 ? state.side : f.suggestedSide) === 'external')
            .map((f) => f.bodyId),
        ),
      ];
      const targetBodies = state.cutIntoBodies.filter((id) => !toolBodies.includes(id));
      if (toolBodies.length > 0 && targetBodies.length > 0) {
        const cutKey = `${state.editingId ?? ''}|${toolBodies.join(',')}|${targetBodies.join(',')}|${doc.features.length}|${doc.rollbackIndex ?? ''}`;
        if (cutKey !== lastCutPreviewKey) {
          lastCutPreviewKey = cutKey;
          useKernelStore.getState().regeneratePreview(
            combinePreviewDocument(doc, {
              operation: 'cut',
              targetBodies,
              toolBodies,
              keepTools: true,
            }),
          );
        }
        return;
      }
    }
    lastCutPreviewKey = null;
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
  },

  commit: () => {
    const state = get();
    if (!state.face) {
      set({ error: 'Select a cylindrical face.' });
      return;
    }
    if (state.size !== 'AUTO' && !threadSizeSpec(state.series, state.size) && !state.pitchOverride.trim()) {
      set({ error: 'Pick a thread size from the list.' });
      return;
    }
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    if (!state.fullLength) {
      try {
        const mm = userLengthMm(state.length || '0', ctx);
        if (!(mm > 0)) {
          set({ error: 'Thread length must be greater than zero.' });
          return;
        }
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    if (state.offset.trim()) {
      try {
        userLengthMm(state.offset, ctx);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    if (state.clearance.trim()) {
      try {
        const c = userLengthMm(state.clearance, ctx);
        if (c < 0) {
          set({ error: 'Clearance must be zero or positive.' });
          return;
        }
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    if (state.depth.trim()) {
      try {
        const d = userLengthMm(state.depth, ctx);
        if (!(d > 0)) {
          set({ error: 'Thread depth must be greater than zero.' });
          return;
        }
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    const params = featureParams(state);
    const allFaces = state.faces.length > 0 ? state.faces : [state.face];
    const face = allFaces[0].ref;
    const mateFace = state.mateFace?.ref;
    const extraFaces = allFaces.length > 1 ? allFaces.map((f) => f.ref) : undefined;
    const editingId = state.editingId;
    const refs: Record<string, Ref | Ref[]> = extraFaces
      ? { face, ...(mateFace ? { mateFace } : {}), faces: extraFaces }
      : { face };
    const pairCount = countMatedPairs(allFaces);
    const cutCount = state.cutIntoBodies.length;
    const label =
      cutCount > 1
        ? `Thread into ${cutCount} Bodies`
        : cutCount === 1
          ? 'Thread into Body'
          : pairCount > 1
            ? `Mating Threads (${pairCount} pairs)`
            : pairCount === 1
              ? 'Mating Thread'
              : allFaces.length > 1
                ? `Threads (${allFaces.length})`
                : 'Thread';
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: {
            id: editingId,
            params,
            refs,
          },
          meta: { source: 'ui' as const, label: 'Edit Thread' },
        }
      : {
          type: 'solid.thread' as const,
          version: 1,
          params: {
            ...params,
            face,
            ...(mateFace ? { mateFace } : {}),
            ...(extraFaces ? { faces: extraFaces } : {}),
          },
          meta: { source: 'ui' as const, label },
        };

    runAcceptedCommand(cmd, () => {
      lastCutPreviewKey = null;
      useKernelStore.getState().holdPreview();
      deactivateTool('thread');
      set({
        active: false,
        editingId: null,
        face: null,
        faces: [],
        mateFace: null,
        suggestedMate: null,
        suggestedMates: [],
        pickingMate: false,
        cutIntoBodies: [],
        suggestedCutBodies: [],
        pickingCutBody: false,
        hoveredCutBodyId: null,
        draggingLength: false,
        error: null,
        sideLocked: false,
      });
      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        activateTool('thread', 'Solid');
        set({
          active: true,
          editingId,
          face: state.face,
          faces: state.faces,
          mateFace: state.mateFace,
          suggestedMate: state.suggestedMate,
          suggestedMates: state.suggestedMates,
          cutIntoBodies: state.cutIntoBodies,
          suggestedCutBodies: state.suggestedCutBodies,
          series: state.series,
          size: state.size,
          pitchOverride: state.pitchOverride,
          side: state.side,
          hand: state.hand,
          fit: state.fit,
          clearance: state.clearance,
          clearanceBias: state.clearanceBias,
          depth: state.depth,
          profile: state.profile,
          modeled: state.modeled,
          sideLocked: state.sideLocked,
          fullLength: state.fullLength,
          length: state.length,
          offset: state.offset,
          flipEnd: state.flipEnd,
          leadIn: state.leadIn,
          leadOut: state.leadOut,
          shankClearance: state.shankClearance,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'thread',
  section: 'Solid',
  isActive: () => useThreadStore.getState().active || !!useThreadStore.getState().editingId,
  close: () => useThreadStore.getState().close(),
});
