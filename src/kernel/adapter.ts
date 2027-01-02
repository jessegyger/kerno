/**
 * GCAD Kernel Adapter for NVIDIA SMLib WASM (@classcad/smlibwasm)
 * Decouples solid modeling kernel calls behind a clean TypeScript interface.
 */
import type {
  Edge,
  Face,
  FacesLike,
  Part as SmlibPart,
  MemoryUsage,
} from '@classcad/smlibwasm';
import { NamedEntity, NameTable, createEmptyNameTable, makeEdgeName, makeFaceName, sideRole } from '../core/naming/names';
import { outlineLoopsFromCurves, type SketchOutlineCurve } from '../sketch/outlineCurves';
import { inflatePolygon, unionProfiles2D } from './polygonInflate';
import { DEFAULT_RESOLVED_TESS_QUALITY, type ResolvedTessQuality } from './tessQuality';
import { GeomSignature, type DocumentModel } from '../core/document/types';
import { fastImportDataTag } from '../core/document/recipe';
import type { CheckpointBodyData, CheckpointSnapshotData } from '../core/io/brepCheckpoint';
import type { CachedStepEntry, CachedStepSpatialProbe } from './stepCache';
import { isMeshImportFilename } from '../core/io/meshImport';
import { landOnMeetingPlane, MEET_PLANE_MM, MEET_SNAP_MM } from '../solid/meet';
import type { HoleToolSpec } from '../solid/holePresets';
import type { SweepProfileFrame } from '../solid/sweep';
import { alignSweepPathSegments, splitClosedCornerStart } from '../solid/sweepAlign';
import {
  type CombineOperation,
  cutParts,
  cutPartsWithClearance,
  fuseTouchingParts,
  intersectParts,
  joinPartsGroup,
} from './combine';
import { detectAnalyticTorusFromFace, type KernelSplitTool, splitParts } from './splitBody';
import { type LoftKernelOptions, type LoftKernelSection, loftParts } from './loft';
import {
  applyVertexChamfer,
  applyVertexFillet,
  tryApplyVertexFilletsBatch,
  type VertexFilletStyle,
} from './vertexForge';
import { buildPrintHybridFillet } from './printFillet';
import {
  mirrorBodiesParts,
  mirrorFacesParts,
  mirrorFeaturesParts,
  type MirrorFaceRefSpec,
  type MirrorFeatureDeltaSpec,
  type MirrorOperation,
  type MirrorPlaneSpec,
} from './mirror';
import {
  patternCircBodiesParts,
  patternCircFacesParts,
  patternPathBodiesParts,
  patternPathFacesParts,
  patternRectBodiesParts,
  patternRectFacesParts,
  type PathPatternTransform,
  type PatternFaceRefSpec,
  type PatternOperation,
  type ResolvedAxis3d,
  type Vec3 as PatternVec3,
} from './pattern';
import {
  batchNameFacesOnPart,
  connectedPlanarFaces,
  expandFocusBox,
  mergeCoplanarFaces,
  mergeFocusBoxes,
  mergeSmoothSplits,
  type MergeFocusBox,
} from './mergeCoplanar';

declare const shapeBrand: unique symbol;

/**
 * A kernel solid. Callers store it and pass it back.
 * Only this file reads the solid inside.
 */
export type ShapeHandle = { readonly [shapeBrand]: true };

/** Sketch frame in millimetres. Datum planes are the origin frames, not a store id. */
export interface ProfileFrame {
  origin: [number, number, number];
  x: [number, number, number];
  normal: [number, number, number];
}

/** One loft section as the adapter receives it: a sketch loop on its frame, or a body face. */
export type LoftSectionSpec =
  | {
      kind: 'loop';
      label: string;
      frame: ProfileFrame;
      uv: [number, number][];
      holes?: [number, number][][];
      /** Boundary points tagged with their sketch curve, for side-face names. */
      samples?: { at: [number, number, number]; label: string }[];
      /** Twist angle in degrees around the section normal. */
      twistDeg?: number;
    }
  | {
      kind: 'face';
      label: string;
      shape: ShapeHandle;
      faceName: string;
      at?: [number, number, number];
      /** Twist angle in degrees around the section normal. */
      twistDeg?: number;
    };

/** Where an extrude sits along the profile normal. `both` is symmetric about the sketch. */
export interface ExtrudeRange {
  start: number;
  end: number;
  both: boolean;
  /** Fusion-convention taper angle in degrees: negative narrows inward, positive flares outward. */
  taperDeg?: number;
  /** Opposite-side taper angle for Two Sides extrude. */
  taper2Deg?: number;
}

function asPart(shape: ShapeHandle | SmlibPart): SmlibPart {
  return shape as unknown as SmlibPart;
}

function asShape(part: SmlibPart): ShapeHandle {
  return part as unknown as ShapeHandle;
}

/** Apply per-face names in a single B-Rep copy instead of O(F) deep copies. */
interface PriorFacesSnapshot {
  names: Set<string>;
  planes: Array<{ nx: number; ny: number; nz: number; d: number }>;
  curved: Array<{ geomType: string; cx: number; cy: number; cz: number }>;
}

function snapshotPriorFaces(part: SmlibPart): PriorFacesSnapshot {
  const names = new Set<string>();
  const planes: PriorFacesSnapshot['planes'] = [];
  const curved: PriorFacesSnapshot['curved'] = [];
  for (const f of part.faces()) {
    if (f.name) names.add(f.name);
    try {
      if (f.isPlanar) {
        const n = f.normalAt();
        const c = f.center();
        planes.push({ nx: n.x, ny: n.y, nz: n.z, d: n.x * c.x + n.y * c.y + n.z * c.z });
      } else {
        const c = f.center();
        curved.push({ geomType: f.geomType, cx: c.x, cy: c.y, cz: c.z });
      }
    } catch {
      // Skip degenerate face
    }
  }
  return { names, planes, curved };
}

/**
 * Returns true only for faces genuinely created by a vertex chamfer/fillet — never
 * for pre-existing unnamed faces (e.g. from an earlier boolean cut) that merely survived
 * on the same plane or surface.
 */
function isGenuinelyNewFace(face: Face, prior: PriorFacesSnapshot): boolean {
  if (face.name && prior.names.has(face.name)) return false;
  try {
    if (face.isPlanar) {
      const n = face.normalAt();
      const c = face.center();
      const d = n.x * c.x + n.y * c.y + n.z * c.z;
      for (const p of prior.planes) {
        const dot = p.nx * n.x + p.ny * n.y + p.nz * n.z;
        if (dot > 0.999 && Math.abs(d - p.d) < 0.05) return false;
      }
    } else {
      const c = face.center();
      for (const k of prior.curved) {
        if (k.geomType === face.geomType && Math.hypot(c.x - k.cx, c.y - k.cy, c.z - k.cz) < 0.1) {
          return false;
        }
      }
    }
  } catch {
    // Fall through as new
  }
  return true;
}

function batchNameFaces(part: SmlibPart, faces: Face[], names: string[]): SmlibPart {
  if (faces.length === 0) return part;
  const withAttrs = (
    part as unknown as {
      _withFaceAttrs?: (what: string, faces: Face[], colors: null, names: string[]) => SmlibPart;
    }
  )._withFaceAttrs;
  if (typeof withAttrs === 'function') {
    return withAttrs.call(part, 'named', faces, null, names);
  }
  let next = part;
  for (let i = 0; i < faces.length; i += 1) {
    next = next.named(names[i], { faces: [faces[i]] });
  }
  return next;
}

/**
 * Closed shell when the kernel's own shell refuses a body that already has a void.
 * The refused result is the part minus an inward offset: the old void stays empty and
 * a new cavity opens in the material. The kernel then rejects that volume because its
 * check assumes the offset is a solid core with no void of its own.
 */
function shellClosedFromOffset(part: SmlibPart, thickness: number): SmlibPart | null {
  const before = Number(part.volume);
  if (!(before > 0)) return null;
  for (const corners of ['round', 'sharp'] as const) {
    try {
      const core = part.offset(-thickness, { corners });
      const skin = part.cut(core);
      const left = Number(skin.volume);
      if (!(left > 1e-4) || !(left < before - 1e-3) || !skin.isValid()) continue;
      return skin;
    } catch {
      continue;
    }
  }
  return null;
}

/** Offsets tried inside one flush boolean. Anything larger is not applied. */
const FLUSH_NUDGE_MM = [0.01, 0.02, 0.05];

/** The kernel refused a boolean because faces sit on each other or only touch. */
function isFlushRefusal(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /not a closed, manifold solid/i.test(message) ||
    /not a valid solid/i.test(message) ||
    /lies on a face of the part/i.test(message) ||
    /touches a face of the part tangentially/i.test(message) ||
    /runs beside a parallel hole or boss/i.test(message) ||
    /touch only along an edge/i.test(message) ||
    /touch only in a degenerate way/i.test(message) ||
    /SmApiFaceInternalPoint failed/i.test(message) ||
    /tessellate failed/i.test(message) ||
    /returned host solid uncut/i.test(message) ||
    /given back uncut/i.test(message)
  );
}

function offsetTool(tool: ShapeHandle, nudge: number): ShapeHandle {
  const part = asPart(tool);
  try {
    return asShape(part.offset(nudge, { corners: 'sharp' }));
  } catch {
    return asShape(part.offset(nudge, { corners: 'round' }));
  }
}

function shapeBox(shape: ShapeHandle): { min: number[]; max: number[] } {
  const box = asPart(shape).bbox();
  return {
    min: [box.min.x, box.min.y, box.min.z],
    max: [box.max.x, box.max.y, box.max.z],
  };
}

function boxHolds(inner: { min: number[]; max: number[] }, outer: { min: number[]; max: number[] }, tol: number): boolean {
  return inner.min.every((value, index) => value >= outer.min[index] - tol) && inner.max.every((value, index) => value <= outer.max[index] + tol);
}

/**
 * The nudged boolean is the caller's boolean only when its volume and box match
 * the exact tool. A leftover offset fails this and is thrown away.
 */
function flushResultIsExact(shape: ShapeHandle, tool: ShapeHandle, result: ShapeHandle, operation: 'cut' | 'fuse'): boolean {
  const part = asPart(shape);
  const toolPart = asPart(tool);
  const resPart = asPart(result);
  try {
    if (!resPart.isValid()) return false;
  } catch {
    return false;
  }
  if (operation === 'fuse' && [...resPart.solids()].length > [...part.solids()].length) {
    return false;
  }
  let overlap = 0;
  let exactOverlap = true;
  try {
    const shared = part.intersect(toolPart);
    overlap = shared.volume;
  } catch {
    // When shape and tool share a flush/tangent seam, intersect() often hits the exact same
    // degeneracy that broke the direct boolean. Estimate overlap with a 1-micron probe shift.
    exactOverlap = false;
    let probed = false;
    let bestOverlap = 0;
    for (const [dx, dy, dz] of [
      [0, 0, -1e-3],
      [0, 0, 1e-3],
      [1e-3, 0, 0],
      [-1e-3, 0, 0],
      [0, 1e-3, 0],
      [0, -1e-3, 0],
    ]) {
      try {
        const v = part.intersect(toolPart.translate(dx, dy, dz)).volume;
        if (Number.isFinite(v)) {
          if (!probed || v > bestOverlap) bestOverlap = v;
          probed = true;
        }
      } catch {
        // try next probe axis
      }
    }
    if (!probed) return false;
    overlap = bestOverlap;
  }
  if (!Number.isFinite(overlap)) return false;
  const partVol = part.volume;
  const toolVol = toolPart.volume;
  const expect = operation === 'cut' ? partVol - overlap : partVol + toolVol - overlap;
  const got = resPart.volume;
  if (!Number.isFinite(expect) || !Number.isFinite(got)) return false;
  const volTol = exactOverlap
    ? Math.max(1e-2, Math.abs(expect) * 1e-5)
    : Math.max(0.5, Math.abs(expect) * 5e-4);
  if (Math.abs(got - expect) > volTol) return false;
  const limit = operation === 'cut' ? shapeBox(shape) : {
    min: shapeBox(shape).min.map((value, index) => Math.min(value, shapeBox(tool).min[index])),
    max: shapeBox(shape).max.map((value, index) => Math.max(value, shapeBox(tool).max[index])),
  };
  return boxHolds(shapeBox(result), limit, 0.01);
}

/** Origin datum frames stay the kernel's own planes. Anything else is a placed sketch. */
function hostPlane(
  smlib: typeof import('@classcad/smlibwasm'),
  frame: ProfileFrame,
): import('@classcad/smlibwasm').Plane {
  const { Plane } = smlib;
  if (isOriginDatum(frame, [1, 0, 0], [0, 0, 1])) return Plane.XY;
  if (isOriginDatum(frame, [1, 0, 0], [0, -1, 0])) return Plane.XZ;
  if (isOriginDatum(frame, [0, 1, 0], [1, 0, 0])) return Plane.YZ;
  return new Plane(frame.origin, frame.x, frame.normal);
}

function isOriginDatum(
  frame: ProfileFrame,
  x: [number, number, number],
  normal: [number, number, number],
): boolean {
  const origin = frame.origin;
  return (
    origin[0] === 0 &&
    origin[1] === 0 &&
    origin[2] === 0 &&
    frame.x[0] === x[0] &&
    frame.x[1] === x[1] &&
    frame.x[2] === x[2] &&
    frame.normal[0] === normal[0] &&
    frame.normal[1] === normal[1] &&
    frame.normal[2] === normal[2]
  );
}

export interface TessellatedFaceMesh {
  /** Kernel name. Empty when the kernel did not name the face. */
  faceName: string;
  /** Session pick id. Never written into a feature. */
  pickToken?: string;
  /** Kernel face index inside the solid's `faces()` list, used for view-dependent LOD refinement. */
  kernelFaceIndex?: number;
  signature?: GeomSignature;
  geomType: string;
  positions: Float32Array; // [x, y, z, ...]
  normals: Float32Array;   // [nx, ny, nz, ...]
  indices: Uint32Array;    // [i1, i2, i3, ...]
  color?: string;
  /** Radius of a fillet face, from the round itself. Flat faces have none. */
  filletRadius?: number;
  /** True when the kernel identifies this face as a fillet/round (including non-constant radius corners). */
  isFillet?: boolean;
  /** True when this face came from a Mesh-mode feature (not backed by a B-Rep face in SMLib). */
  isMeshFeature?: boolean;
  /** Analytic cylinder geometry for accurate curved-face preview fillets and split overlays. */
  cylinder?: {
    origin: [number, number, number];
    axis: [number, number, number];
    radius: number;
  };
  /** Analytic torus geometry (e.g. circular fillet around a boss) for curved split overlays. */
  torus?: {
    origin: [number, number, number];
    axis: [number, number, number];
    majorRadius: number;
    minorRadius: number;
  };
  /** Analytic sphere geometry for curved split overlays. */
  sphere?: {
    origin: [number, number, number];
    radius: number;
  };
}

export interface RegionRefinementTarget {
  bodyId: string;
  kernelFaceIndices: number[];
  edgeNames: string[];
}

export interface RefinedRegionPatch {
  bodyId: string;
  faces: {
    kernelFaceIndex: number;
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
  }[];
  edges: {
    edgeName: string;
    points: Float32Array;
  }[];
}

export interface TessellatedEdgeWire {
  edgeName: string;
  points: Float32Array;    // [x, y, z, ...] line segments
  isSeam?: boolean;
  isSmooth?: boolean;
  /** Tangent border of a fillet face. Drawn, unlike other smooth edges. */
  isFilletTangent?: boolean;
  /** Lies on a curved face. Its outline is drawn. A seam is not. */
  boundsCurve?: boolean;
  /** The edge only divides one flat plane. It is not a corner the user can see. */
  splitsCoplanar?: boolean;
}

export interface TessellatedSolid {
  bodyId: string;
  faces: TessellatedFaceMesh[];
  edges: TessellatedEdgeWire[];
  volume: number;
  memory: MemoryUsage;
  nameTable: NameTable;
}

export interface KernelExportOptions {
  unit?: 'mm' | 'cm' | 'm' | 'um' | 'inch' | 'in';
  name?: string | null;
  assembly?: boolean;
  tolerance?: number | null;
  angle?: number;
  maxEdge?: number | null;
  ascii?: boolean;
  edges?: boolean;
}

function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isShapeAlive(shape: ShapeHandle): boolean {
  const part = shape as unknown as { _h?: { alive?: boolean; _p?: number } };
  if (!part._h) return true;
  return part._h.alive !== false && (typeof part._h._p !== 'number' || part._h._p !== 0);
}

function sameHandle(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const ha = (a as { _h?: unknown } | null | undefined)?._h;
  const hb = (b as { _h?: unknown } | null | undefined)?._h;
  return ha !== undefined && hb !== undefined && ha === hb;
}

function disposeShape(shape: ShapeHandle): void {
  const part = shape as unknown as { dispose?: () => void };
  try {
    part.dispose?.();
  } catch {
    // Ignore already-disposed shapes.
  }
}

export interface CachedPrefixBody {
  bodyId: string;
  shape: ShapeHandle;
  nameTable: NameTable;
}

export interface CachedPrefixReport {
  id: string;
  status: 'ok' | 'warning' | 'error' | 'suppressed';
  statusMessage?: string;
  faceNames: string[];
  edgeNames: string[];
  bodyIds?: string[];
}

export interface CachedFeatureToolDelta {
  op: 'add' | 'cut';
  bodyId?: string;
  shape: ShapeHandle;
}

export interface CachedPrefixEntry {
  bodies: CachedPrefixBody[];
  reports: CachedPrefixReport[];
  bodyHashes?: Record<string, string>;
  toolDeltas?: CachedFeatureToolDelta[];
  lastUsed: number;
  pinned?: boolean;
}

function cloneTessellatedSolid(
  solid: TessellatedSolid,
  memory: MemoryUsage,
  bodyIdOverride?: string,
  nameTableOverride?: NameTable,
): TessellatedSolid {
  const nextBodyId = bodyIdOverride ?? solid.bodyId;
  const rewritePick = nextBodyId !== solid.bodyId;
  return {
    bodyId: nextBodyId,
    volume: solid.volume,
    memory,
    nameTable: nameTableOverride ?? solid.nameTable,
    faces: solid.faces.map((f, index) => ({
      ...f,
      ...(rewritePick ? { pickToken: `session:${nextBodyId}:${index}` } : {}),
      positions: new Float32Array(f.positions),
      normals: new Float32Array(f.normals),
      indices: new Uint32Array(f.indices),
    })),
    edges: solid.edges.map((e) => ({
      ...e,
      points: new Float32Array(e.points),
    })),
  };
}

function deltaToRigidMatrix16(delta: {
  tx: number;
  ty: number;
  tz: number;
  rxDeg: number;
  ryDeg: number;
  rzDeg: number;
  pivot: [number, number, number];
}): number[] {
  const { tx, ty, tz, rxDeg, ryDeg, rzDeg, pivot } = delta;
  const deg2rad = Math.PI / 180;
  const rx = rxDeg * deg2rad;
  const ry = ryDeg * deg2rad;
  const rz = rzDeg * deg2rad;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  // R = Rz * Ry * Rx
  const r00 = cy * cz;
  const r01 = sx * sy * cz - cx * sz;
  const r02 = cx * sy * cz + sx * sz;
  const r10 = cy * sz;
  const r11 = sx * sy * sz + cx * cz;
  const r12 = cx * sy * sz - sx * cz;
  const r20 = -sy;
  const r21 = sx * cy;
  const r22 = cx * cy;

  const [px, py, pz] = pivot;
  const ox = px + tx - (r00 * px + r01 * py + r02 * pz);
  const oy = py + ty - (r10 * px + r11 * py + r12 * pz);
  const oz = pz + tz - (r20 * px + r21 * py + r22 * pz);

  return [
    r00, r01, r02, ox,
    r10, r11, r12, oy,
    r20, r21, r22, oz,
    0, 0, 0, 1,
  ];
}

/**
 * Rigidly transforms a cached TessellatedSolid by a row-major 4x4 rigid transform matrix `m16`.
 */
function rigidTransformTessellatedSolidByMatrix(
  solid: TessellatedSolid,
  m16: readonly number[],
  nameTable: NameTable,
): TessellatedSolid {
  const r00 = m16[0]!, r01 = m16[1]!, r02 = m16[2]!, ox = m16[3]!;
  const r10 = m16[4]!, r11 = m16[5]!, r12 = m16[6]!, oy = m16[7]!;
  const r20 = m16[8]!, r21 = m16[9]!, r22 = m16[10]!, oz = m16[11]!;
  const hasRot =
    Math.abs(r00 - 1) > 1e-6 ||
    Math.abs(r11 - 1) > 1e-6 ||
    Math.abs(r22 - 1) > 1e-6 ||
    Math.abs(r01) > 1e-6 ||
    Math.abs(r02) > 1e-6 ||
    Math.abs(r10) > 1e-6 ||
    Math.abs(r12) > 1e-6 ||
    Math.abs(r20) > 1e-6 ||
    Math.abs(r21) > 1e-6;

  const xfPt = (p: readonly [number, number, number]): [number, number, number] => [
    r00 * p[0] + r01 * p[1] + r02 * p[2] + ox,
    r10 * p[0] + r11 * p[1] + r12 * p[2] + oy,
    r20 * p[0] + r21 * p[1] + r22 * p[2] + oz,
  ];
  const xfVec = (v: readonly [number, number, number]): [number, number, number] => [
    r00 * v[0] + r01 * v[1] + r02 * v[2],
    r10 * v[0] + r11 * v[1] + r12 * v[2],
    r20 * v[0] + r21 * v[1] + r22 * v[2],
  ];

  const faces: TessellatedFaceMesh[] = solid.faces.map((f) => {
    const srcPos = f.positions;
    const dstPos = new Float32Array(srcPos.length);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    if (hasRot) {
      for (let i = 0; i + 2 < srcPos.length; i += 3) {
        const x = srcPos[i]!, y = srcPos[i + 1]!, z = srcPos[i + 2]!;
        const nx = r00 * x + r01 * y + r02 * z + ox;
        const ny = r10 * x + r11 * y + r12 * z + oy;
        const nz = r20 * x + r21 * y + r22 * z + oz;
        dstPos[i] = nx;
        dstPos[i + 1] = ny;
        dstPos[i + 2] = nz;
        if (nx < minX) minX = nx;
        if (ny < minY) minY = ny;
        if (nz < minZ) minZ = nz;
        if (nx > maxX) maxX = nx;
        if (ny > maxY) maxY = ny;
        if (nz > maxZ) maxZ = nz;
      }
    } else {
      for (let i = 0; i + 2 < srcPos.length; i += 3) {
        const nx = srcPos[i]! + ox;
        const ny = srcPos[i + 1]! + oy;
        const nz = srcPos[i + 2]! + oz;
        dstPos[i] = nx;
        dstPos[i + 1] = ny;
        dstPos[i + 2] = nz;
        if (nx < minX) minX = nx;
        if (ny < minY) minY = ny;
        if (nz < minZ) minZ = nz;
        if (nx > maxX) maxX = nx;
        if (ny > maxY) maxY = ny;
        if (nz > maxZ) maxZ = nz;
      }
    }

    let dstNorm: Float32Array;
    if (hasRot) {
      const srcNorm = f.normals;
      dstNorm = new Float32Array(srcNorm.length);
      for (let i = 0; i + 2 < srcNorm.length; i += 3) {
        const x = srcNorm[i]!, y = srcNorm[i + 1]!, z = srcNorm[i + 2]!;
        dstNorm[i] = r00 * x + r01 * y + r02 * z;
        dstNorm[i + 1] = r10 * x + r11 * y + r12 * z;
        dstNorm[i + 2] = r20 * x + r21 * y + r22 * z;
      }
    } else {
      dstNorm = new Float32Array(f.normals);
    }

    let nextSig: GeomSignature | undefined;
    if (f.signature) {
      const sig = f.signature;
      const nextCentroid = xfPt(sig.centroid);
      let nextFrame = sig.frame;
      if (sig.frame.length >= 6) {
        const fp = xfPt([sig.frame[0]!, sig.frame[1]!, sig.frame[2]!]);
        const fv = xfVec([sig.frame[3]!, sig.frame[4]!, sig.frame[5]!]);
        nextFrame = [fp[0], fp[1], fp[2], fv[0], fv[1], fv[2]];
      } else if (sig.frame.length >= 3) {
        const fp = xfPt([sig.frame[0]!, sig.frame[1]!, sig.frame[2]!]);
        nextFrame = [fp[0], fp[1], fp[2]];
      }
      const nextBbox: GeomSignature['bbox'] = Number.isFinite(minX)
        ? [minX, minY, minZ, maxX, maxY, maxZ]
        : [
            nextCentroid[0] - 1,
            nextCentroid[1] - 1,
            nextCentroid[2] - 1,
            nextCentroid[0] + 1,
            nextCentroid[1] + 1,
            nextCentroid[2] + 1,
          ];
      nextSig = {
        ...sig,
        centroid: nextCentroid,
        frame: nextFrame,
        bbox: nextBbox,
      };
    }

    return {
      ...f,
      positions: dstPos,
      normals: dstNorm,
      indices: new Uint32Array(f.indices),
      ...(nextSig ? { signature: nextSig } : {}),
      ...(f.cylinder
        ? {
            cylinder: {
              origin: xfPt(f.cylinder.origin),
              axis: xfVec(f.cylinder.axis),
              radius: f.cylinder.radius,
            },
          }
        : {}),
      ...(f.torus
        ? {
            torus: {
              origin: xfPt(f.torus.origin),
              axis: xfVec(f.torus.axis),
              majorRadius: f.torus.majorRadius,
              minorRadius: f.torus.minorRadius,
            },
          }
        : {}),
      ...(f.sphere
        ? {
            sphere: {
              origin: xfPt(f.sphere.origin),
              radius: f.sphere.radius,
            },
          }
        : {}),
    };
  });

  const edges: TessellatedEdgeWire[] = solid.edges.map((e) => {
    const srcPts = e.points;
    const dstPts = new Float32Array(srcPts.length);
    if (hasRot) {
      for (let i = 0; i + 2 < srcPts.length; i += 3) {
        const x = srcPts[i]!, y = srcPts[i + 1]!, z = srcPts[i + 2]!;
        dstPts[i] = r00 * x + r01 * y + r02 * z + ox;
        dstPts[i + 1] = r10 * x + r11 * y + r12 * z + oy;
        dstPts[i + 2] = r20 * x + r21 * y + r22 * z + oz;
      }
    } else {
      for (let i = 0; i + 2 < srcPts.length; i += 3) {
        dstPts[i] = srcPts[i]! + ox;
        dstPts[i + 1] = srcPts[i + 1]! + oy;
        dstPts[i + 2] = srcPts[i + 2]! + oz;
      }
    }
    return {
      ...e,
      points: dstPts,
    };
  });

  return {
    bodyId: solid.bodyId,
    volume: solid.volume,
    memory: solid.memory,
    nameTable,
    faces,
    edges,
  };
}

/**
 * Rigidly transforms a cached TessellatedSolid using the exact Rx -> Ry -> Rz about pivot
 * followed by translation (tx, ty, tz) used by `transformBody`.
 * Avoids re-tessellating unchanged NURBS faces in WASM after rigid body moves/rotations.
 */
function rigidTransformTessellatedSolid(
  solid: TessellatedSolid,
  delta: {
    tx: number;
    ty: number;
    tz: number;
    rxDeg: number;
    ryDeg: number;
    rzDeg: number;
    pivot: [number, number, number];
  },
  nameTable: NameTable,
): TessellatedSolid {
  return rigidTransformTessellatedSolidByMatrix(solid, deltaToRigidMatrix16(delta), nameTable);
}

/**
 * Rigidly transforms an existing NameTable by a row-major 4x4 rigid transform matrix `m16`.
 */
function rigidTransformNameTableByMatrix(table: NameTable, m16: readonly number[]): NameTable {
  const r00 = m16[0]!, r01 = m16[1]!, r02 = m16[2]!, ox = m16[3]!;
  const r10 = m16[4]!, r11 = m16[5]!, r12 = m16[6]!, oy = m16[7]!;
  const r20 = m16[8]!, r21 = m16[9]!, r22 = m16[10]!, oz = m16[11]!;

  const xfPt = (p: readonly [number, number, number]): [number, number, number] => [
    r00 * p[0] + r01 * p[1] + r02 * p[2] + ox,
    r10 * p[0] + r11 * p[1] + r12 * p[2] + oy,
    r20 * p[0] + r21 * p[1] + r22 * p[2] + oz,
  ];
  const xfVec = (v: readonly [number, number, number]): [number, number, number] => [
    r00 * v[0] + r01 * v[1] + r02 * v[2],
    r10 * v[0] + r11 * v[1] + r12 * v[2],
    r20 * v[0] + r21 * v[1] + r22 * v[2],
  ];
  const xfBbox = (b: GeomSignature['bbox']): GeomSignature['bbox'] => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const xs = [b[0], b[3]];
    const ys = [b[1], b[4]];
    const zs = [b[2], b[5]];
    for (let ix = 0; ix < 2; ix += 1) {
      for (let iy = 0; iy < 2; iy += 1) {
        for (let iz = 0; iz < 2; iz += 1) {
          const x = xs[ix]!, y = ys[iy]!, z = zs[iz]!;
          const nx = r00 * x + r01 * y + r02 * z + ox;
          const ny = r10 * x + r11 * y + r12 * z + oy;
          const nz = r20 * x + r21 * y + r22 * z + oz;
          if (nx < minX) minX = nx;
          if (ny < minY) minY = ny;
          if (nz < minZ) minZ = nz;
          if (nx > maxX) maxX = nx;
          if (ny > maxY) maxY = ny;
          if (nz > maxZ) maxZ = nz;
        }
      }
    }
    return [minX, minY, minZ, maxX, maxY, maxZ];
  };
  const xfSig = (sig: GeomSignature): GeomSignature => {
    const centroid = xfPt(sig.centroid);
    let frame = sig.frame;
    if (sig.frame.length >= 6) {
      const fp = xfPt([sig.frame[0]!, sig.frame[1]!, sig.frame[2]!]);
      const fv = xfVec([sig.frame[3]!, sig.frame[4]!, sig.frame[5]!]);
      frame = [fp[0], fp[1], fp[2], fv[0], fv[1], fv[2]];
    } else if (sig.frame.length >= 3) {
      const fp = xfPt([sig.frame[0]!, sig.frame[1]!, sig.frame[2]!]);
      frame = [fp[0], fp[1], fp[2]];
    }
    return {
      ...sig,
      centroid,
      frame,
      bbox: xfBbox(sig.bbox),
    };
  };
  const xfEntity = (e: NamedEntity): NamedEntity => ({
    ...e,
    signature: xfSig(e.signature),
    ...(e.copies ? { copies: e.copies.map(xfSig) } : {}),
  });

  const faces = new Map<string, NamedEntity>();
  for (const [k, v] of table.faces) faces.set(k, xfEntity(v));
  const edges = new Map<string, NamedEntity>();
  for (const [k, v] of table.edges) edges.set(k, xfEntity(v));
  const vertices = new Map<string, NamedEntity>();
  for (const [k, v] of table.vertices) vertices.set(k, xfEntity(v));
  return {
    faces,
    edges,
    vertices,
    unnamedFaces: table.unnamedFaces.map(xfEntity),
  };
}

/**
 * Rigidly transforms an existing NameTable in pure JS using the exact Rx -> Ry -> Rz about
 * pivot + (tx, ty, tz) used by `transformBody`. Avoids calling WASM `indexPart(next)` on
 * every body during large assembly Moves.
 */
function rigidTransformNameTable(
  table: NameTable,
  delta: {
    tx: number;
    ty: number;
    tz: number;
    rxDeg: number;
    ryDeg: number;
    rzDeg: number;
    pivot: [number, number, number];
  },
): NameTable {
  return rigidTransformNameTableByMatrix(table, deltaToRigidMatrix16(delta));
}

interface InstanceProtoBasis {
  faceCount: number;
  vertCount: number;
  basisIdx: [number, number, number, number];
  p0: [number, number, number];
  /** Inverse of 3x3 column matrix [p1-p0, p2-p0, p3-p0] (row-major 9 floats). */
  invP: number[];
  checkIdx: number[];
  checkPts: [number, number, number][];
}

const instanceProtoBasisCache = new WeakMap<object, InstanceProtoBasis | null>();

function invert3x3(m: readonly number[]): number[] | null {
  const a = m[0]!, b = m[1]!, c = m[2]!;
  const d = m[3]!, e = m[4]!, f = m[5]!;
  const g = m[6]!, h = m[7]!, i = m[8]!;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-6) return null;
  const invDet = 1 / det;
  return [
    A * invDet,
    -(b * i - c * h) * invDet,
    (b * f - c * e) * invDet,
    B * invDet,
    (a * i - c * g) * invDet,
    -(a * f - c * d) * invDet,
    C * invDet,
    -(a * h - b * g) * invDet,
    (a * e - b * d) * invDet,
  ];
}

function getInstanceProtoBasis(part: SmlibPart): InstanceProtoBasis | null {
  if (instanceProtoBasisCache.has(part)) return instanceProtoBasisCache.get(part) ?? null;
  try {
    const faceCount = part.faces().length;
    const verts = part.vertices();
    const vertCount = verts.length;
    if (vertCount < 4) {
      instanceProtoBasisCache.set(part, null);
      return null;
    }
    const pts: [number, number, number][] = new Array(vertCount);
    for (let i = 0; i < vertCount; i += 1) {
      const p = verts[i]!.point;
      pts[i] = [p.x, p.y, p.z];
    }
    // Pick 4 well-spread non-coplanar vertices: i0=0, i1=farthest from i0, i2=farthest from line(i0,i1), i3=farthest from plane(i0,i1,i2)
    const i0 = 0;
    const p0 = pts[i0]!;
    let i1 = -1;
    let bestD1 = 1e-6;
    for (let i = 1; i < vertCount; i += 1) {
      const q = pts[i]!;
      const d = (q[0] - p0[0]) ** 2 + (q[1] - p0[1]) ** 2 + (q[2] - p0[2]) ** 2;
      if (d > bestD1) {
        bestD1 = d;
        i1 = i;
      }
    }
    if (i1 < 0) {
      instanceProtoBasisCache.set(part, null);
      return null;
    }
    const p1 = pts[i1]!;
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    let i2 = -1;
    let bestD2 = 1e-6 * bestD1;
    for (let i = 1; i < vertCount; i += 1) {
      if (i === i1) continue;
      const q = pts[i]!;
      const vx = q[0] - p0[0], vy = q[1] - p0[1], vz = q[2] - p0[2];
      const cx = e1y * vz - e1z * vy;
      const cy = e1z * vx - e1x * vz;
      const cz = e1x * vy - e1y * vx;
      const area2 = cx * cx + cy * cy + cz * cz;
      if (area2 > bestD2) {
        bestD2 = area2;
        i2 = i;
      }
    }
    if (i2 < 0) {
      instanceProtoBasisCache.set(part, null);
      return null;
    }
    const p2 = pts[i2]!;
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-6) {
      instanceProtoBasisCache.set(part, null);
      return null;
    }
    let i3 = -1;
    let bestD3 = 1e-4 * Math.sqrt(bestD1);
    for (let i = 1; i < vertCount; i += 1) {
      if (i === i1 || i === i2) continue;
      const q = pts[i]!;
      const h = Math.abs(((q[0] - p0[0]) * nx + (q[1] - p0[1]) * ny + (q[2] - p0[2]) * nz) / nLen);
      if (h > bestD3) {
        bestD3 = h;
        i3 = i;
      }
    }
    if (i3 < 0) {
      instanceProtoBasisCache.set(part, null);
      return null;
    }
    const p3 = pts[i3]!;
    const e3x = p3[0] - p0[0], e3y = p3[1] - p0[1], e3z = p3[2] - p0[2];
    // Column matrix P = [e1, e2, e3]
    const invP = invert3x3([e1x, e2x, e3x, e1y, e2y, e3y, e1z, e2z, e3z]);
    if (!invP) {
      instanceProtoBasisCache.set(part, null);
      return null;
    }
    const checkIdx: number[] = [];
    const checkPts: [number, number, number][] = [];
    const stride = Math.max(1, Math.floor(vertCount / 8));
    for (let i = 0; i < vertCount && checkIdx.length < 8; i += stride) {
      if (i === i0 || i === i1 || i === i2 || i === i3) continue;
      checkIdx.push(i);
      checkPts.push(pts[i]!);
    }
    const basis: InstanceProtoBasis = {
      faceCount,
      vertCount,
      basisIdx: [i0, i1, i2, i3],
      p0,
      invP,
      checkIdx,
      checkPts,
    };
    instanceProtoBasisCache.set(part, basis);
    return basis;
  } catch {
    instanceProtoBasisCache.set(part, null);
    return null;
  }
}

type CachedFaceGeom = {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
};

type BodyIncrementalTessCache = {
  faces: Map<string, CachedFaceGeom>;
  edgePoints: Map<string, Float32Array>;
};

function quant3(n: number): number {
  return Math.round(n * 1e3);
}

/**
 * Fast geometric fingerprint for analytic faces so unchanged faces can reuse cached
 * triangles across edits and drag previews without re-tessellating the whole solid.
 * Returns null for freeform/closed-vertexless faces so they always re-tessellate.
 */
function faceGeomFingerprint(face: Face | undefined): string | null {
  if (!face) return null;
  let gt: string;
  try {
    gt = face.geomType;
  } catch {
    return null;
  }
  if (gt !== 'plane' && gt !== 'cylinder' && gt !== 'cone' && gt !== 'sphere' && gt !== 'torus') {
    return null;
  }
  try {
    const verts = face.vertices();
    if (verts.length < 2) return null;
    const elen = face.edges().length;
    let extra = '';
    if (gt === 'plane') {
      const pl = (face as unknown as { plane?: { zDir?: { x: number; y: number; z: number } } }).plane;
      const n = pl?.zDir ?? face.normalAt();
      extra = `|n${Math.round(n.x * 100)},${Math.round(n.y * 100)},${Math.round(n.z * 100)}`;
    } else {
      const r = face.radius;
      if (typeof r !== 'number' || !Number.isFinite(r)) return null;
      extra = `|r${quant3(r)}`;
    }
    const coords = new Array<string>(verts.length);
    for (let i = 0; i < verts.length; i += 1) {
      const p = verts[i]!.point;
      coords[i] = `${quant3(p.x)},${quant3(p.y)},${quant3(p.z)}`;
    }
    coords.sort();
    return `${gt}|${elen}${extra}|${coords.join(';')}`;
  } catch {
    return null;
  }
}

/**
 * Fast geometric fingerprint for curved analytic edges (circles/arcs) so unchanged
 * circular rims reuse their sampled polylines instead of re-evaluating 48+ points in WASM.
 */
function edgeCurveFingerprint(edge: Edge): string | null {
  let gt: string;
  try {
    gt = edge.geomType;
  } catch {
    return null;
  }
  if (gt !== 'circle' && gt !== 'bspline') return null;
  try {
    const s = edge.start;
    const e = edge.end;
    if (gt === 'circle') {
      const r = edge.radius;
      const len = edgeLengthFast(edge);
      if (!Number.isFinite(r) || !Number.isFinite(len)) return null;
      const c = edgeMidpointFast(edge);
      const cTag = `|${quant3(c.x)},${quant3(c.y)},${quant3(c.z)}`;
      return `circle|${quant3(r)}|${quant3(len)}${cTag}|${quant3(s.x)},${quant3(s.y)},${quant3(s.z)}|${quant3(e.x)},${quant3(e.y)},${quant3(e.z)}`;
    }
    const nurbsFn = (edge as unknown as { nurbs?: () => EdgeNurbsData }).nurbs;
    const nurbs = typeof nurbsFn === 'function' ? nurbsFn.call(edge) : undefined;
    if (!nurbs || !Array.isArray(nurbs.points) || nurbs.points.length < 2) return null;
    const pts = nurbs.points;
    const mid = pts[Math.floor(pts.length / 2)]!;
    const p1 = pts[1]!;
    const pLast2 = pts[pts.length - 2]!;
    return `bspline|${nurbs.degree}|${pts.length}|${quant3(s.x)},${quant3(s.y)},${quant3(s.z)}|${quant3(p1.x)},${quant3(p1.y)},${quant3(p1.z)}|${quant3(mid.x)},${quant3(mid.y)},${quant3(mid.z)}|${quant3(pLast2.x)},${quant3(pLast2.y)},${quant3(pLast2.z)}|${quant3(e.x)},${quant3(e.y)},${quant3(e.z)}`;
  } catch {
    return null;
  }
}

/**
 * Ensure a subset-tessellated face's vertex normals and triangle winding match the
 * original solid's outward face normal (open mini-BReps copied via CopyFaces can
 * invert faces whose upward faceuse sits on the solid interior).
 */
function alignSubsetFaceOrientation(
  face: Face | undefined,
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
): void {
  if (!face || positions.length < 3 || normals.length < 3 || indices.length < 3) return;
  try {
    // Pick the first vertex with a unit-ish mesh normal
    let vi = -1;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let i = 0; i < normals.length; i += 3) {
      const lx = normals[i]!;
      const ly = normals[i + 1]!;
      const lz = normals[i + 2]!;
      if (lx * lx + ly * ly + lz * lz > 0.25) {
        vi = i;
        nx = lx;
        ny = ly;
        nz = lz;
        break;
      }
    }
    if (vi < 0) return;
    const expected =
      face.geomType === 'plane'
        ? face.normalAt()
        : face.normalAt([positions[vi]!, positions[vi + 1]!, positions[vi + 2]!]);
    const dot = nx * expected.x + ny * expected.y + nz * expected.z;
    if (dot < 0) {
      for (let i = 0; i < normals.length; i += 1) {
        normals[i] = -normals[i]!;
      }
      for (let i = 0; i < indices.length; i += 3) {
        const tmp = indices[i + 1]!;
        indices[i + 1] = indices[i + 2]!;
        indices[i + 2] = tmp;
      }
    }
  } catch {
    // Keep original orientation if normal evaluation fails
  }
}

const coarseOverlapMeshCache = new WeakMap<
  object,
  { triBoxes: Float32Array; triVerts: Float32Array; triPads: Float32Array; triCount: number } | null
>();

/** Exact 3D triangle vs AABB intersection test (Akenine-Möller SAT). */
function triangleIntersectsBox(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
): boolean {
  const hx = 0.5 * (maxX - minX);
  const hy = 0.5 * (maxY - minY);
  const hz = 0.5 * (maxZ - minZ);
  const mx = 0.5 * (minX + maxX);
  const my = 0.5 * (minY + maxY);
  const mz = 0.5 * (minZ + maxZ);

  const v0x = ax - mx, v0y = ay - my, v0z = az - mz;
  const v1x = bx - mx, v1y = by - my, v1z = bz - mz;
  const v2x = cx - mx, v2y = cy - my, v2z = cz - mz;

  const e0x = v1x - v0x, e0y = v1y - v0y, e0z = v1z - v0z;
  const e1x = v2x - v1x, e1y = v2y - v1y, e1z = v2z - v1z;
  const e2x = v0x - v2x, e2y = v0y - v2y, e2z = v0z - v2z;

  // Test the 9 cross-product axes (e_i × {X, Y, Z})
  const testAxis = (nx: number, ny: number, nz: number): boolean => {
    const p0 = v0x * nx + v0y * ny + v0z * nz;
    const p1 = v1x * nx + v1y * ny + v1z * nz;
    const p2 = v2x * nx + v2y * ny + v2z * nz;
    const r = hx * Math.abs(nx) + hy * Math.abs(ny) + hz * Math.abs(nz);
    return !(Math.max(-Math.max(p0, p1, p2), Math.min(p0, p1, p2)) > r);
  };

  if (!testAxis(0, -e0z, e0y)) return false;
  if (!testAxis(0, -e1z, e1y)) return false;
  if (!testAxis(0, -e2z, e2y)) return false;
  if (!testAxis(e0z, 0, -e0x)) return false;
  if (!testAxis(e1z, 0, -e1x)) return false;
  if (!testAxis(e2z, 0, -e2x)) return false;
  if (!testAxis(-e0y, e0x, 0)) return false;
  if (!testAxis(-e1y, e1x, 0)) return false;
  if (!testAxis(-e2y, e2x, 0)) return false;

  // Test triangle normal axis
  const nx = e0y * e1z - e0z * e1y;
  const ny = e0z * e1x - e0x * e1z;
  const nz = e0x * e1y - e0y * e1x;
  const d = nx * v0x + ny * v0y + nz * v0z;
  const r = hx * Math.abs(nx) + hy * Math.abs(ny) + hz * Math.abs(nz);
  return Math.abs(d) <= r;
}

function getCoarseTriBoxes(
  part: SmlibPart,
): { triBoxes: Float32Array; triVerts: Float32Array; triPads: Float32Array; triCount: number } | null {
  if (coarseOverlapMeshCache.has(part)) return coarseOverlapMeshCache.get(part) ?? null;
  let m: ReturnType<SmlibPart['mesh']> | null = null;
  try {
    m = part.mesh(0.08, 15);
    const verts = m.vertices;
    const tris = m.triangles;
    const triCount = Math.floor(tris.length / 3);
    if (triCount === 0) {
      coarseOverlapMeshCache.set(part, null);
      return null;
    }
    const triBoxes = new Float32Array(triCount * 6);
    const triVerts = new Float32Array(triCount * 9);
    const triPads = new Float32Array(triCount * 3);
    const CURVED_PAD = 0.1;
    const FLAT_PAD = 0;
    for (let t = 0; t < triCount; t += 1) {
      const i0 = tris[t * 3]! * 3;
      const i1 = tris[t * 3 + 1]! * 3;
      const i2 = tris[t * 3 + 2]! * 3;
      const x0 = verts[i0]!, y0 = verts[i0 + 1]!, z0 = verts[i0 + 2]!;
      const x1 = verts[i1]!, y1 = verts[i1 + 1]!, z1 = verts[i1 + 2]!;
      const x2 = verts[i2]!, y2 = verts[i2 + 1]!, z2 = verts[i2 + 2]!;
      const minX = Math.min(x0, x1, x2);
      const maxX = Math.max(x0, x1, x2);
      const minY = Math.min(y0, y1, y2);
      const maxY = Math.max(y0, y1, y2);
      const minZ = Math.min(z0, z1, z2);
      const maxZ = Math.max(z0, z1, z2);
      // A flat triangle lying on an axis-aligned plane has zero chordal sag normal to that plane.
      const padX = maxX - minX < 1e-5 ? FLAT_PAD : CURVED_PAD;
      const padY = maxY - minY < 1e-5 ? FLAT_PAD : CURVED_PAD;
      const padZ = maxZ - minZ < 1e-5 ? FLAT_PAD : CURVED_PAD;
      const o = t * 6;
      triBoxes[o] = minX - padX;
      triBoxes[o + 1] = minY - padY;
      triBoxes[o + 2] = minZ - padZ;
      triBoxes[o + 3] = maxX + padX;
      triBoxes[o + 4] = maxY + padY;
      triBoxes[o + 5] = maxZ + padZ;
      const vo = t * 9;
      triVerts[vo] = x0; triVerts[vo + 1] = y0; triVerts[vo + 2] = z0;
      triVerts[vo + 3] = x1; triVerts[vo + 4] = y1; triVerts[vo + 5] = z1;
      triVerts[vo + 6] = x2; triVerts[vo + 7] = y2; triVerts[vo + 8] = z2;
      const po = t * 3;
      triPads[po] = padX; triPads[po + 1] = padY; triPads[po + 2] = padZ;
    }
    const entry = { triBoxes, triVerts, triPads, triCount };
    coarseOverlapMeshCache.set(part, entry);
    return entry;
  } catch {
    coarseOverlapMeshCache.set(part, null);
    return null;
  } finally {
    m?.dispose?.();
  }
}

export class SMLibKernelAdapter {
  private smlib: typeof import('@classcad/smlibwasm') | null = null;
  private smlibKernel: typeof import('@classcad/smlibwasm/kernel') | null = null;
  private isLoaded = false;
  private scopeDepth = 0;
  private importCache = new Map<
    string,
    { bodies: { shape: ShapeHandle; nameTable: NameTable }[]; lastUsed: number }
  >();
  private failedImportCache = new Map<string, string>();
  private importCacheSeq = 0;
  private readonly maxImportCacheEntries = 6;
  private prefixCache = new Map<string, CachedPrefixEntry>();
  private prefixCacheSeq = 0;
  private readonly maxPrefixCacheEntries = 32;
  private readonly maxPinnedPrefixEntries = 8;
  private stepCache = new Map<string, CachedStepEntry>();
  private stepCacheSeq = 0;
  private readonly maxStepCacheEntries = 64;
  private tessCache = new WeakMap<object, Map<string, TessellatedSolid>>();
  private bodyIncrementalTessCache = new Map<string, BodyIncrementalTessCache>();
  private tessQuality: ResolvedTessQuality = DEFAULT_RESOLVED_TESS_QUALITY;
  private cachedMemoryUsage: MemoryUsage | null = null;
  private cachedMemoryUsageAt = 0;

  public resetForgeUsed(): void {
    const fn = (this.smlib as { resetForgeUsed?: () => void } | null)?.resetForgeUsed;
    fn?.();
  }

  public consumeForgeUsed(): boolean {
    const fn = (this.smlib as { consumeForgeUsed?: () => boolean } | null)?.consumeForgeUsed;
    return fn ? Boolean(fn()) : false;
  }

  public getTessQuality(): ResolvedTessQuality {
    return this.tessQuality;
  }

  public disposeShapeHandle(shape: ShapeHandle): void {
    disposeShape(shape);
  }

  public hasCachedTessellation(shape: ShapeHandle): boolean {
    const map = this.tessCache.get(asPart(shape));
    return Boolean(map && map.size > 0);
  }

  /**
   * Detects if `candidateShape` is a pure rigid-body instance (same vertex/face topology,
   * orthogonal rotation det=+1 + translation) of `protoShape`, returning its row-major 4x4
   * matrix `m16` or `null` if not an exact rigid instance.
   */
  public detectRigidInstanceTransform(
    protoShape: ShapeHandle,
    candidateShape: ShapeHandle,
  ): number[] | null {
    const proto = asPart(protoShape);
    const cand = asPart(candidateShape);
    const basis = getInstanceProtoBasis(proto);
    if (!basis) return null;
    try {
      if (cand.faces().length !== basis.faceCount) return null;
      const verts = cand.vertices();
      if (verts.length !== basis.vertCount) return null;
      const [i0, i1, i2, i3] = basis.basisIdx;
      const q0 = verts[i0]!.point;
      const q1 = verts[i1]!.point;
      const q2 = verts[i2]!.point;
      const q3 = verts[i3]!.point;
      const d1x = q1.x - q0.x, d1y = q1.y - q0.y, d1z = q1.z - q0.z;
      const d2x = q2.x - q0.x, d2y = q2.y - q0.y, d2z = q2.z - q0.z;
      const d3x = q3.x - q0.x, d3y = q3.y - q0.y, d3z = q3.z - q0.z;
      // R = Q * invP (3x3 * 3x3)
      const inv = basis.invP;
      const r00 = d1x * inv[0]! + d2x * inv[3]! + d3x * inv[6]!;
      const r01 = d1x * inv[1]! + d2x * inv[4]! + d3x * inv[7]!;
      const r02 = d1x * inv[2]! + d2x * inv[5]! + d3x * inv[8]!;
      const r10 = d1y * inv[0]! + d2y * inv[3]! + d3y * inv[6]!;
      const r11 = d1y * inv[1]! + d2y * inv[4]! + d3y * inv[7]!;
      const r12 = d1y * inv[2]! + d2y * inv[5]! + d3y * inv[8]!;
      const r20 = d1z * inv[0]! + d2z * inv[3]! + d3z * inv[6]!;
      const r21 = d1z * inv[1]! + d2z * inv[4]! + d3z * inv[7]!;
      const r22 = d1z * inv[2]! + d2z * inv[5]! + d3z * inv[8]!;

      // Check R^T * R == I and det(R) == +1 (pure rigid rotation, no scale/mirror/shear)
      const dot00 = r00 * r00 + r10 * r10 + r20 * r20;
      const dot11 = r01 * r01 + r11 * r11 + r21 * r21;
      const dot22 = r02 * r02 + r12 * r12 + r22 * r22;
      const dot01 = r00 * r01 + r10 * r11 + r20 * r21;
      const dot02 = r00 * r02 + r10 * r12 + r20 * r22;
      const dot12 = r01 * r02 + r11 * r12 + r21 * r22;
      if (
        Math.abs(dot00 - 1) > 2e-3 ||
        Math.abs(dot11 - 1) > 2e-3 ||
        Math.abs(dot22 - 1) > 2e-3 ||
        Math.abs(dot01) > 2e-3 ||
        Math.abs(dot02) > 2e-3 ||
        Math.abs(dot12) > 2e-3
      ) {
        return null;
      }
      const det =
        r00 * (r11 * r22 - r12 * r21) -
        r01 * (r10 * r22 - r12 * r20) +
        r02 * (r10 * r21 - r11 * r20);
      if (Math.abs(det - 1) > 2e-3) return null;

      const [p0x, p0y, p0z] = basis.p0;
      const ox = q0.x - (r00 * p0x + r01 * p0y + r02 * p0z);
      const oy = q0.y - (r10 * p0x + r11 * p0y + r12 * p0z);
      const oz = q0.z - (r20 * p0x + r21 * p0y + r22 * p0z);

      // Verify extra spread vertices agree within 0.02 mm
      for (let k = 0; k < basis.checkIdx.length; k += 1) {
        const pt = basis.checkPts[k]!;
        const q = verts[basis.checkIdx[k]!]!.point;
        const ex = r00 * pt[0] + r01 * pt[1] + r02 * pt[2] + ox - q.x;
        const ey = r10 * pt[0] + r11 * pt[1] + r12 * pt[2] + oy - q.y;
        const ez = r20 * pt[0] + r21 * pt[1] + r22 * pt[2] + oz - q.z;
        if (ex * ex + ey * ey + ez * ez > 4e-4) return null;
      }

      return [
        r00, r01, r02, ox,
        r10, r11, r12, oy,
        r20, r21, r22, oz,
        0, 0, 0, 1,
      ];
    } catch {
      return null;
    }
  }

  public rigidTransformTessellated(
    solid: TessellatedSolid,
    m16: readonly number[],
    nameTable: NameTable,
  ): TessellatedSolid {
    return rigidTransformTessellatedSolidByMatrix(solid, m16, nameTable);
  }

  public setTessQuality(quality: ResolvedTessQuality): void {
    const overallChanged =
      quality.overallTol !== this.tessQuality.overallTol ||
      quality.overallAngle !== this.tessQuality.overallAngle;
    this.tessQuality = quality;
    if (overallChanged) {
      this.tessCache = new WeakMap<object, Map<string, TessellatedSolid>>();
      this.bodyIncrementalTessCache.clear();
    }
  }
  private facePullPreviewCache: {
    basePart: SmlibPart;
    faceName: string;
    atKey: string;
    normal: { x: number; y: number; z: number };
    origin: { x: number; y: number; z: number };
    isPlanar: boolean;
    globalSplit?: {
      capPart: SmlibPart;
      base: SmlibPart;
      seat: number;
    };
  } | null = null;

  public clearFacePullPreviewCache(): void {
    const prev = this.facePullPreviewCache;
    this.facePullPreviewCache = null;
    if (prev?.globalSplit) {
      disposeShape(asShape(prev.globalSplit.capPart));
      disposeShape(asShape(prev.globalSplit.base));
    }
  }

  public async init(): Promise<void> {
    if (this.isLoaded) return;
    this.smlib = await import('@classcad/smlibwasm');
    this.smlibKernel = await import('@classcad/smlibwasm/kernel');
    if (typeof process === 'undefined') {
      // Browser Web Workers already run off the main thread with user-triggered cancel;
      // disable smlibwasm's nested probe worker so Atomics.wait never stalls for 30s.
      // Individual defeature calls still enforce `ext.set_deadline` directly.
      this.smlib.setGuardSeconds(0);
    }
    installFastKernelPropsOptimization(this.smlib);
    this.isLoaded = true;
  }

  private withDefeatureDeadline<T>(seconds: number, fn: () => T): T {
    const ext = this.smlibKernel?.ext;
    if (!ext || typeof process !== 'undefined') return fn();
    ext.set_deadline(seconds);
    try {
      const out = fn();
      if (ext.deadline_passed()) {
        throw new Error('Face removal timed out: the kernel could not heal this geometry.');
      }
      return out;
    } catch (err) {
      if (ext.deadline_passed()) {
        throw new Error('Face removal timed out: the kernel could not heal this geometry.');
      }
      throw err;
    } finally {
      ext.set_deadline(0);
    }
  }

  public isOutsideScope(): boolean {
    return this.scopeDepth === 0;
  }

  public isAlive(shape: ShapeHandle): boolean {
    return isShapeAlive(shape);
  }

  public getPrefixCache(key: string): {
    bodies: CachedPrefixBody[];
    reports: CachedPrefixReport[];
    bodyHashes?: Record<string, string>;
    toolDeltas?: CachedFeatureToolDelta[];
  } | null {
    const entry = this.prefixCache.get(key);
    if (!entry) return null;
    const dead = entry.bodies.find((b) => !isShapeAlive(b.shape));
    if (dead) {
      console.warn(`[gcad:checkpoint] prefixCache entry evicted because body ${dead.bodyId} handle is not alive`);
      this.prefixCache.delete(key);
      return null;
    }
    entry.lastUsed = ++this.prefixCacheSeq;
    const aliveToolDeltas =
      entry.toolDeltas && entry.toolDeltas.length > 0 && entry.toolDeltas.every((t) => isShapeAlive(t.shape))
        ? entry.toolDeltas
        : undefined;
    return {
      bodies: entry.bodies,
      reports: entry.reports,
      ...(entry.bodyHashes ? { bodyHashes: entry.bodyHashes } : {}),
      ...(aliveToolDeltas ? { toolDeltas: aliveToolDeltas } : {}),
    };
  }

  public setPrefixCache(
    key: string,
    bodies: CachedPrefixBody[],
    reports: CachedPrefixReport[],
    opts?: { pinned?: boolean; bodyHashes?: Record<string, string>; toolDeltas?: CachedFeatureToolDelta[] },
  ): void {
    if (this.scopeDepth > 0) return;
    const prev = this.prefixCache.get(key);
    const prevPinned = prev?.pinned;
    const bodyHashes = opts?.bodyHashes ?? prev?.bodyHashes;
    const toolDeltas = opts?.toolDeltas ?? prev?.toolDeltas;
    this.prefixCache.set(key, {
      bodies: bodies.map((b) => ({ ...b })),
      reports: reports.map((r) => ({ ...r })),
      ...(bodyHashes ? { bodyHashes: { ...bodyHashes } } : {}),
      ...(toolDeltas?.length ? { toolDeltas: toolDeltas.map((t) => ({ ...t })) } : {}),
      lastUsed: ++this.prefixCacheSeq,
      ...(opts?.pinned || prevPinned ? { pinned: true } : {}),
    });
    this.evictPrefixCache();
  }

  public getStepCache(key: string): CachedStepEntry | null {
    const entry = this.stepCache.get(key);
    if (!entry) return null;
    for (const shape of this.stepEntryShapes(entry)) {
      if (!isShapeAlive(shape)) {
        this.stepCache.delete(key);
        return null;
      }
    }
    entry.lastUsed = ++this.stepCacheSeq;
    return entry;
  }

  public setStepCache(key: string, entry: CachedStepEntry): void {
    if (this.scopeDepth > 0) return;
    entry.lastUsed = ++this.stepCacheSeq;
    this.stepCache.set(key, entry);
    this.evictStepCache();
  }

  private stepEntryShapes(entry: CachedStepEntry): ShapeHandle[] {
    const out: ShapeHandle[] = [];
    for (const rep of entry.replacements) {
      for (const b of rep.outputs) out.push(b.shape);
    }
    for (const app of entry.appended) out.push(app.shape);
    return out;
  }

  private evictStepCache(): void {
    const mem = this.getFastMemoryUsage();
    const wasmMb = mem ? mem.used / (1024 * 1024) : 0;
    const effectiveMaxStep = wasmMb > 220 ? 12 : wasmMb > 140 ? 24 : this.maxStepCacheEntries;
    while (this.stepCache.size > effectiveMaxStep) {
      let oldestKey: string | null = null;
      let oldestUsed = Infinity;
      for (const [k, entry] of this.stepCache) {
        if (entry.lastUsed < oldestUsed) {
          oldestUsed = entry.lastUsed;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const evicted = this.stepCache.get(oldestKey);
      this.stepCache.delete(oldestKey);
      if (evicted) {
        for (const shape of this.stepEntryShapes(evicted)) {
          if (!this.isShapeRetained(shape)) disposeShape(shape);
        }
      }
    }
  }

  private isShapeRetained(shape: ShapeHandle): boolean {
    for (const entry of this.importCache.values()) {
      if (entry.bodies.some((b) => sameHandle(b.shape, shape))) return true;
    }
    for (const entry of this.prefixCache.values()) {
      if (entry.bodies.some((b) => sameHandle(b.shape, shape))) return true;
      if (entry.toolDeltas?.some((t) => sameHandle(t.shape, shape))) return true;
    }
    for (const entry of this.stepCache.values()) {
      if (this.stepEntryShapes(entry).some((s) => sameHandle(s, shape))) return true;
    }
    for (const entry of this.combineResultCache) {
      if (
        entry.targets.some((t) => sameHandle(t.part, shape)) ||
        entry.tools.some((t) => sameHandle(t.part, shape)) ||
        entry.surviving.some((s) => sameHandle(s.part, shape))
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Extracts a pure-JS spatial overlap probe (bbox + coarse triangle mesh + interior sample
   * points) from a cut/intersect tool shape so the WASM `ShapeHandle` can be disposed
   * immediately when `withScope` exits without bloating the WASM heap.
   */
  public extractSpatialProbe(shape: ShapeHandle, multiBody: boolean): CachedStepSpatialProbe | null {
    if (!this.smlib || !multiBody || !isShapeAlive(shape)) return null;
    const part = asPart(shape);
    const cachedBox = this.bbox(shape);
    const bbox: [number, number, number, number, number, number] = [
      cachedBox.min.x,
      cachedBox.min.y,
      cachedBox.min.z,
      cachedBox.max.x,
      cachedBox.max.y,
      cachedBox.max.z,
    ];
    const triMesh = getCoarseTriBoxes(part);
    const candidates: [number, number, number][] = [
      [
        0.5 * (cachedBox.min.x + cachedBox.max.x),
        0.5 * (cachedBox.min.y + cachedBox.max.y),
        0.5 * (cachedBox.min.z + cachedBox.max.z),
      ],
    ];
    try {
      const faces = [...part.faces()];
      const stride = Math.max(1, Math.floor(faces.length / 8));
      for (let i = 0; i < faces.length && candidates.length < 13; i += stride) {
        const f = faces[i]!;
        try {
          const pt = f.interiorPoint();
          const n = f.normalAt(pt);
          candidates.push([pt.x - n.x * 0.25, pt.y - n.y * 0.25, pt.z - n.z * 0.25]);
        } catch {
          // Skip degenerate face
        }
      }
    } catch {
      // Fall back to bbox center
    }
    const interiorPoints: [number, number, number][] = [];
    try {
      const anyP = part as SmlibPart & {
        _classify?: (points: Iterable<readonly [number, number, number]>, tol?: number | null) => [string, number, number][];
      };
      const cls =
        typeof anyP._classify === 'function'
          ? anyP._classify(candidates, null).map(([w]) => w)
          : candidates.map((pt) => part.classify(pt)[0]);
      for (let i = 0; i < candidates.length && interiorPoints.length < 8; i += 1) {
        if (cls[i] === 'inside') interiorPoints.push(candidates[i]!);
      }
    } catch {
      // Ignore classify failure
    }
    if (interiorPoints.length === 0 && triMesh && triMesh.triCount > 0) {
      const step = Math.max(1, Math.floor(triMesh.triCount / 8));
      for (let t = 0; t < triMesh.triCount && interiorPoints.length < 8; t += step) {
        const o = t * 9;
        interiorPoints.push([triMesh.triVerts[o]!, triMesh.triVerts[o + 1]!, triMesh.triVerts[o + 2]!]);
      }
    }
    return { bbox, triMesh, interiorPoints };
  }

  /**
   * Conservative fast overlap check between a live body shape and a pure-JS spatial probe.
   * Returns `false` ONLY when mathematically guaranteed disjoint (padded AABB reject or
   * padded triangle-SAT boundary disjoint + probe interior points strictly outside body).
   */
  public bodyMayOverlapProbe(bodyShape: ShapeHandle, probe: CachedStepSpatialProbe): boolean {
    if (!this.smlib || !isShapeAlive(bodyShape)) return true;
    const partA = asPart(bodyShape);
    const bbA = this.bbox(bodyShape);
    const [bMinX, bMinY, bMinZ, bMaxX, bMaxY, bMaxZ] = probe.bbox;
    const pad = 0.5;
    if (
      bbA.max.x + pad < bMinX ||
      bbA.min.x - pad > bMaxX ||
      bbA.max.y + pad < bMinY ||
      bbA.min.y - pad > bMaxY ||
      bbA.max.z + pad < bMinZ ||
      bbA.min.z - pad > bMaxZ
    ) {
      return false;
    }

    const triCacheA = getCoarseTriBoxes(partA);
    if (!triCacheA) return true;

    const tbA = triCacheA.triBoxes;
    const tvA = triCacheA.triVerts;
    const tpA = triCacheA.triPads;

    // Shrink probe AABB by 1e-3 so flush coplanar faces (e.g. a cutter starting on a floor face)
    // do not spuriously enter the strict interior of the probe box.
    const sMinX = bMinX + 1e-3;
    const sMaxX = bMaxX - 1e-3;
    const sMinY = bMinY + 1e-3;
    const sMaxY = bMaxY - 1e-3;
    const sMinZ = bMinZ + 1e-3;
    const sMaxZ = bMaxZ - 1e-3;

    const hitTrisA: number[] = [];
    if (sMaxX > sMinX && sMaxY > sMinY && sMaxZ > sMinZ) {
      for (let ta = 0; ta < triCacheA.triCount; ta += 1) {
        const oa = ta * 6;
        const aMinX = Math.max(bbA.min.x, tbA[oa]!);
        const aMinY = Math.max(bbA.min.y, tbA[oa + 1]!);
        const aMinZ = Math.max(bbA.min.z, tbA[oa + 2]!);
        const aMaxX = Math.min(bbA.max.x, tbA[oa + 3]!);
        const aMaxY = Math.min(bbA.max.y, tbA[oa + 4]!);
        const aMaxZ = Math.min(bbA.max.z, tbA[oa + 5]!);
        if (
          aMaxX <= sMinX ||
          aMinX >= sMaxX ||
          aMaxY <= sMinY ||
          aMinY >= sMaxY ||
          aMaxZ <= sMinZ ||
          aMinZ >= sMaxZ
        ) {
          continue;
        }
        const voA = ta * 9;
        const poA = ta * 3;
        const pAx = tpA[poA]!, pAy = tpA[poA + 1]!, pAz = tpA[poA + 2]!;
        if (
          triangleIntersectsBox(
            tvA[voA]!, tvA[voA + 1]!, tvA[voA + 2]!,
            tvA[voA + 3]!, tvA[voA + 4]!, tvA[voA + 5]!,
            tvA[voA + 6]!, tvA[voA + 7]!, tvA[voA + 8]!,
            sMinX - pAx, sMinY - pAy, sMinZ - pAz,
            sMaxX + pAx, sMaxY + pAy, sMaxZ + pAz,
          )
        ) {
          hitTrisA.push(ta);
        }
      }
    }

    if (hitTrisA.length > 0) {
      const triCacheB = probe.triMesh;
      if (!triCacheB) return true;
      const tbB = triCacheB.triBoxes;
      const tvB = triCacheB.triVerts;
      const tpB = triCacheB.triPads;
      for (let ai = 0; ai < hitTrisA.length; ai += 1) {
        const ta = hitTrisA[ai]!;
        const oa = ta * 6;
        const aMinX = Math.max(bbA.min.x, tbA[oa]!);
        const aMinY = Math.max(bbA.min.y, tbA[oa + 1]!);
        const aMinZ = Math.max(bbA.min.z, tbA[oa + 2]!);
        const aMaxX = Math.min(bbA.max.x, tbA[oa + 3]!);
        const aMaxY = Math.min(bbA.max.y, tbA[oa + 4]!);
        const aMaxZ = Math.min(bbA.max.z, tbA[oa + 5]!);
        const voA = ta * 9;
        const poA = ta * 3;
        const pAx = tpA[poA]!, pAy = tpA[poA + 1]!, pAz = tpA[poA + 2]!;
        for (let tb = 0; tb < triCacheB.triCount; tb += 1) {
          const ob = tb * 6;
          const tBMinX = Math.max(bMinX, tbB[ob]!);
          const tBMinY = Math.max(bMinY, tbB[ob + 1]!);
          const tBMinZ = Math.max(bMinZ, tbB[ob + 2]!);
          const tBMaxX = Math.min(bMaxX, tbB[ob + 3]!);
          const tBMaxY = Math.min(bMaxY, tbB[ob + 4]!);
          const tBMaxZ = Math.min(bMaxZ, tbB[ob + 5]!);
          if (
            aMaxX > tBMinX + 1e-3 &&
            aMinX < tBMaxX - 1e-3 &&
            aMaxY > tBMinY + 1e-3 &&
            aMinY < tBMaxY - 1e-3 &&
            aMaxZ > tBMinZ + 1e-3 &&
            aMinZ < tBMaxZ - 1e-3
          ) {
            const voB = tb * 9;
            const pBx = tpB[tb * 3]!, pBy = tpB[tb * 3 + 1]!, pBz = tpB[tb * 3 + 2]!;
            if (
              triangleIntersectsBox(
                tvA[voA]!, tvA[voA + 1]!, tvA[voA + 2]!,
                tvA[voA + 3]!, tvA[voA + 4]!, tvA[voA + 5]!,
                tvA[voA + 6]!, tvA[voA + 7]!, tvA[voA + 8]!,
                tBMinX - pAx, tBMinY - pAy, tBMinZ - pAz,
                tBMaxX + pAx, tBMaxY + pAy, tBMaxZ + pAz,
              ) &&
              triangleIntersectsBox(
                tvB[voB]!, tvB[voB + 1]!, tvB[voB + 2]!,
                tvB[voB + 3]!, tvB[voB + 4]!, tvB[voB + 5]!,
                tvB[voB + 6]!, tvB[voB + 7]!, tvB[voB + 8]!,
                aMinX - pBx, aMinY - pBy, aMinZ - pBz,
                aMaxX + pBx, aMaxY + pBy, aMaxZ + pBz,
              )
            ) {
              return true;
            }
          }
        }
      }
    }

    // Boundaries are disjoint (either ∂A never enters probe.bbox, or ∂A ∩ ∂B = ∅).
    // Check probe containment: when hitTrisA is empty, probe.bbox is connected and disjoint
    // from ∂A, so testing probe.bbox's center suffices; otherwise test probe interior points.
    const testPts: [number, number, number][] =
      hitTrisA.length === 0
        ? [[0.5 * (bMinX + bMaxX), 0.5 * (bMinY + bMaxY), 0.5 * (bMinZ + bMaxZ)]]
        : probe.interiorPoints;
    if (testPts.length === 0) return true;
    try {
      const anyP = partA as SmlibPart & {
        _classify?: (points: Iterable<readonly [number, number, number]>, tol?: number | null) => [string, number, number][];
      };
      const cls =
        typeof anyP._classify === 'function'
          ? anyP._classify(testPts, null).map(([w]) => w)
          : testPts.map((pt) => partA.classify(pt)[0]);
      if (cls.some((c) => c === 'inside')) return true;
      return false;
    } catch {
      return true;
    }
  }

  private evictPrefixCache(): void {
    const evictKey = (key: string) => {
      const evicted = this.prefixCache.get(key);
      this.prefixCache.delete(key);
      if (evicted) {
        for (const body of evicted.bodies) {
          if (this.facePullPreviewCache && asPart(body.shape) === this.facePullPreviewCache.basePart) {
            this.clearFacePullPreviewCache();
          }
          if (!this.isShapeRetained(body.shape)) {
            disposeShape(body.shape);
          }
        }
        for (const td of evicted.toolDeltas ?? []) {
          if (!this.isShapeRetained(td.shape)) {
            disposeShape(td.shape);
          }
        }
      }
    };

    // Keep pinned tip count bounded so abandoned tabs cannot leak WASM handles forever.
    let pinnedCount = 0;
    for (const entry of this.prefixCache.values()) {
      if (entry.pinned) pinnedCount += 1;
    }
    while (pinnedCount > this.maxPinnedPrefixEntries) {
      let oldestPinnedKey: string | null = null;
      let oldestPinnedUsed = Infinity;
      for (const [k, entry] of this.prefixCache) {
        if (entry.pinned && entry.lastUsed < oldestPinnedUsed) {
          oldestPinnedUsed = entry.lastUsed;
          oldestPinnedKey = k;
        }
      }
      if (!oldestPinnedKey) break;
      evictKey(oldestPinnedKey);
      pinnedCount -= 1;
    }

    // Under high WASM heap pressure (e.g. long multi-body walks with dense NURBS text faces),
    // aggressively trim unpinned cache entries so the browser tab never hits Out of Memory.
    const mem = this.getFastMemoryUsage();
    const wasmMb = mem ? mem.used / (1024 * 1024) : 0;
    const effectiveMaxPrefix = wasmMb > 220 ? 6 : wasmMb > 140 ? 12 : this.maxPrefixCacheEntries;

    while (this.prefixCache.size > effectiveMaxPrefix) {
      // Prefer evicting unpinned intermediate steps so open tabs' tip snapshots survive tab switches.
      let oldestKey: string | null = null;
      let oldestUsed = Infinity;
      for (const [k, entry] of this.prefixCache) {
        if (!entry.pinned && entry.lastUsed < oldestUsed) {
          oldestUsed = entry.lastUsed;
          oldestKey = k;
        }
      }
      if (!oldestKey) {
        for (const [k, entry] of this.prefixCache) {
          if (entry.lastUsed < oldestUsed) {
            oldestUsed = entry.lastUsed;
            oldestKey = k;
          }
        }
      }
      if (!oldestKey) break;
      evictKey(oldestKey);
    }
  }

  /** Serializes a solid handle into exact binary SMLib `.smb` bytes (with ASCII SMB / STEP fallbacks) plus face names in face order. */
  public serializeShapeBrep(shape: ShapeHandle): { smbBytes: Uint8Array; faceNames: string[] } | null {
    if (!this.smlib || !isShapeAlive(shape)) return null;
    const part = asPart(shape);
    let faceNames: string[] = [];
    try {
      faceNames = [...part.faces()].map((face) => face.name ?? '');
    } catch (err) {
      console.warn('[gcad:checkpoint] failed reading face names:', err);
      return null;
    }
    try {
      const smbBytes = this.smlib.toSmb(part, { ascii: false });
      if (smbBytes && smbBytes.byteLength > 0) return { smbBytes, faceNames };
    } catch (err) {
      console.warn('[gcad:checkpoint] toSmb(binary) failed, trying ascii fallback:', err);
    }
    try {
      const smbBytes = this.smlib.toSmb(part, { ascii: true });
      if (smbBytes && smbBytes.byteLength > 0) return { smbBytes, faceNames };
    } catch (err) {
      console.warn('[gcad:checkpoint] toSmb(ascii) failed, trying STEP fallback:', err);
    }
    try {
      const stepText = this.smlib.toStep(part);
      if (typeof stepText === 'string' && stepText.length > 0) {
        const smbBytes = new TextEncoder().encode(stepText);
        return { smbBytes, faceNames };
      }
    } catch (err) {
      console.warn('[gcad:checkpoint] toStep fallback also failed:', err);
    }
    return null;
  }

  /** Restores an exact binary/ASCII `.smb` (or STEP fallback) solid handle and reapplies topological face names. */
  public deserializeShapeBrep(
    bodyId: string,
    smbBytes: Uint8Array,
    faceNames: readonly string[],
    fastIndex = false,
  ): CachedPrefixBody | null {
    if (!this.smlib) return null;
    try {
      const isStep =
        smbBytes.byteLength >= 12 &&
        smbBytes[0] === 0x49 && // I
        smbBytes[1] === 0x53 && // S
        smbBytes[2] === 0x4f && // O
        smbBytes[3] === 0x2d; // -
      let part: SmlibPart;
      if (isStep) {
        const stepText = new TextDecoder().decode(smbBytes);
        const imported = this.smlib.fromStep(stepText);
        const items = Array.isArray(imported) ? imported : [imported];
        const first = items[0] as SmlibPart | undefined;
        if (!first) return null;
        for (let i = 1; i < items.length; i += 1) {
          try {
            disposeShape(asShape(items[i] as SmlibPart));
          } catch {
            // ignore
          }
        }
        part = first;
      } else {
        part = this.smlib.fromSmb(smbBytes) as SmlibPart;
      }
      if (faceNames.length > 0) {
        const currentFaces = [...part.faces()];
        if (currentFaces.length === faceNames.length) {
          const facesToName: Face[] = [];
          const namesToApply: string[] = [];
          for (let i = 0; i < faceNames.length; i += 1) {
            const name = faceNames[i];
            if (!name) continue;
            facesToName.push(currentFaces[i]);
            namesToApply.push(name);
          }
          if (facesToName.length > 0) {
            const prev = part;
            part = batchNameFaces(prev, facesToName, namesToApply);
            if (part !== prev) disposeShape(asShape(prev));
          }
        }
      }
      const nameTable = indexPart(part, fastIndex || fastIndexDepth > 0);
      return { bodyId, shape: asShape(part), nameTable };
    } catch {
      return null;
    }
  }

  /**
   * Hydrates persisted binary B-Rep snapshots into the prefix cache before regeneration.
   * Must run outside `withScope` so deserialized handles remain alive across rebuilds.
   */
  public hydratePrefixCheckpoints(
    snapshots: readonly CheckpointSnapshotData[],
    onProgress?: (done: number, total: number) => void,
  ): number {
    if (!this.smlib || this.scopeDepth > 0 || snapshots.length === 0) return 0;
    let hydrated = 0;
    for (let snapIdx = 0; snapIdx < snapshots.length; snapIdx += 1) {
      const snap = snapshots[snapIdx]!;
      const isTipSnap = snapIdx === snapshots.length - 1;
      if (!snap.prefixKey || snap.bodies.length === 0) continue;
      // Never hydrate a checkpoint that froze a failed feature: code/kernel fixes must be
      // allowed to re-run and heal previously failing features instead of replaying stale errors.
      if (snap.reports.some((r) => r.status === 'error')) {
        console.info(
          `[gcad:checkpoint] skipping snapshot at feat ${snap.featureIndex} (contains error report)`,
        );
        continue;
      }
      const keys = snap.prefixKey.split('\n').filter((k) => k.length > 0);
      if (keys.length === 0) continue;
      const existing = keys.map((k) => this.getPrefixCache(k)).find((e) => e !== null);
      if (existing) {
        for (const k of keys) {
          if (!this.getPrefixCache(k) || isTipSnap) {
            this.setPrefixCache(k, existing.bodies, existing.reports, isTipSnap ? { pinned: true } : undefined);
          }
        }
        hydrated += 1;
        continue;
      }
      const restoredBodies: CachedPrefixBody[] = [];
      let failed = false;
      const largeAssemblySnap = snap.bodies.length >= 16;
      const reportProgress = Boolean(onProgress && largeAssemblySnap && isTipSnap);
      let lastProgressMs = 0;
      for (let bodyIdx = 0; bodyIdx < snap.bodies.length; bodyIdx += 1) {
        const body = snap.bodies[bodyIdx]!;
        if (
          reportProgress &&
          (bodyIdx === 0 ||
            bodyIdx === snap.bodies.length - 1 ||
            performance.now() - lastProgressMs >= 150)
        ) {
          lastProgressMs = performance.now();
          onProgress!(bodyIdx + 1, snap.bodies.length);
        }
        const useFastIdx = largeAssemblySnap || body.faceNames.length > 150;
        const restored = this.deserializeShapeBrep(body.bodyId, body.smbBytes, body.faceNames, useFastIdx);
        if (!restored) {
          console.warn(`[gcad:checkpoint] fromSmb failed for body ${body.bodyId} (${body.smbBytes.byteLength} B)`);
          failed = true;
          break;
        }
        const restoredPart = asPart(restored.shape);
        let ok = false;
        try {
          const faceCount = [...restoredPart.faces()].length;
          ok = faceCount > 0;
        } catch {
          ok = false;
        }
        if (!ok) {
          console.warn(`[gcad:checkpoint] restored body ${body.bodyId} had 0 faces — skipping snapshot`);
          disposeShape(restored.shape);
          failed = true;
          break;
        }
        restoredBodies.push(restored);
      }
      if (failed || restoredBodies.length === 0) {
        for (const b of restoredBodies) disposeShape(b.shape);
        continue;
      }
      for (const k of keys) {
        this.setPrefixCache(k, restoredBodies, snap.reports, isTipSnap ? { pinned: true } : undefined);
      }
      hydrated += 1;
    }
    return hydrated;
  }

  /** Serializes a cached prefix entry into a portable binary checkpoint snapshot. */
  public exportPrefixCheckpoint(
    prefixKey: string,
    featureIndex: number,
  ): CheckpointSnapshotData | null {
    const entry = this.getPrefixCache(prefixKey);
    if (!entry || entry.bodies.length === 0) {
      console.warn(
        `[gcad:checkpoint] skipping checkpoint at feat ${featureIndex}: ${!entry ? 'prefixKey not in prefixCache' : '0 bodies'}`,
      );
      return null;
    }
    if (entry.reports.some((r) => r.status === 'error')) {
      console.info(
        `[gcad:checkpoint] skipping checkpoint at feat ${featureIndex}: feature errors present`,
      );
      return null;
    }
    const bodies: CheckpointBodyData[] = [];
    for (const body of entry.bodies) {
      const part = asPart(body.shape);
      try {
        if ([...part.faces()].length === 0) {
          // An empty/consumed 0-face body carries no geometry — skip it instead of aborting the whole checkpoint.
          continue;
        }
      } catch (err) {
        console.warn(`[gcad:checkpoint] skipping body ${body.bodyId} at feat ${featureIndex}: unreadable`, err);
        continue;
      }
      const serialized = this.serializeShapeBrep(body.shape);
      if (!serialized) {
        console.warn(`[gcad:checkpoint] skipping checkpoint at feat ${featureIndex}: serialization failed for body ${body.bodyId}`);
        return null;
      }
      bodies.push({
        bodyId: body.bodyId,
        smbBytes: serialized.smbBytes,
        faceNames: serialized.faceNames,
      });
    }
    if (bodies.length === 0) return null;
    return {
      prefixKey,
      featureIndex,
      reports: entry.reports.map((r) => ({ ...r })),
      bodies,
    };
  }

  public withScope<T>(fn: () => T): T {
    if (!this.smlib) return fn();
    this.scopeDepth += 1;
    try {
      return this.smlib.scope(fn);
    } finally {
      this.scopeDepth -= 1;
    }
  }

  public warmImportCache(doc: DocumentModel, startIndex = 0): void {
    if (!this.smlib || this.scopeDepth > 0) return;
    const limit = doc.rollbackIndex !== null ? doc.rollbackIndex : doc.features.length;
    for (let i = Math.max(0, startIndex); i < limit && i < doc.features.length; i += 1) {
      const feature = doc.features[i];
      if (!feature || feature.suppressed || feature.type !== 'solid.import') continue;
      const filename = typeof feature.params.filename === 'string' ? feature.params.filename : '';
      const dataBase64 = typeof feature.params.dataBase64 === 'string' ? feature.params.dataBase64 : '';
      if (!filename || !dataBase64 || isMeshImportFilename(filename)) continue;
      const cacheKey = `${filename}\0${fastImportDataTag(dataBase64)}`;
      if (this.failedImportCache.has(cacheKey)) continue;
      try {
        this.importBodiesFromBase64(dataBase64, filename, feature.id);
      } catch (err) {
        // Remember failure so the feature evaluator reports it immediately instead of
        // re-parsing a multi-minute 40 MB STEP file a second time.
        this.failedImportCache.set(cacheKey, err instanceof Error ? err.message : String(err));
      }
    }
  }

  public hasCachedImport(dataBase64: string, filename: string): boolean {
    const key = `${filename}\0${fastImportDataTag(dataBase64)}`;
    const cached = this.importCache.get(key);
    return Boolean(cached && cached.bodies.length > 0 && cached.bodies.every((b) => isShapeAlive(b.shape)));
  }

  /**
   * Hydrate pre-built `.smb` handles + already-tessellated meshes returned by the
   * multi-worker STEP shard pool directly into `importCache` and `tessCache`.
   * Returns the number of hydrated bodies, or 0 if any handle failed to deserialize.
   */
  public hydratePrebuiltImport(
    dataBase64: string,
    filename: string,
    prebuilt: ReadonlyArray<
      | {
          kind?: 'smb';
          smbBytes: Uint8Array;
          faceNames: readonly string[];
          tess: TessellatedSolid;
        }
      | {
          kind: 'instance';
          protoIdx: number;
          matrix: readonly number[];
          tess: TessellatedSolid;
        }
    >,
    onProgress?: (done: number, total: number) => void,
  ): number {
    if (!this.smlib || prebuilt.length === 0) return 0;
    const key = `${filename}\0${fastImportDataTag(dataBase64)}`;
    const largeAssembly = prebuilt.length >= 16;
    const restored: { shape: ShapeHandle; nameTable: NameTable }[] = [];
    let lastProgressAt = performance.now();
    for (let i = 0; i < prebuilt.length; i += 1) {
      const item = prebuilt[i]!;
      if (item.kind === 'instance') {
        const proto = restored[item.protoIdx];
        if (!proto) {
          for (const prev of restored) disposeShape(prev.shape);
          return 0;
        }
        let movedPart: SmlibPart;
        try {
          const xf = (asPart(proto.shape) as unknown as { _transformed?: (m: readonly number[]) => SmlibPart })
            ._transformed;
          if (typeof xf !== 'function') {
            for (const prev of restored) disposeShape(prev.shape);
            return 0;
          }
          movedPart = xf.call(asPart(proto.shape), item.matrix);
        } catch {
          for (const prev of restored) disposeShape(prev.shape);
          return 0;
        }
        const nameTable = rigidTransformNameTableByMatrix(proto.nameTable, item.matrix);
        const map = new Map<string, TessellatedSolid>();
        map.set(item.tess.bodyId, { ...item.tess, nameTable });
        this.tessCache.set(movedPart, map);
        restored.push({ shape: asShape(movedPart), nameTable });
      } else {
        const useFastIdx = largeAssembly || item.faceNames.length > 150;
        const body = this.deserializeShapeBrep(
          item.tess.bodyId || `__prebuilt_${i}`,
          item.smbBytes,
          item.faceNames,
          useFastIdx,
        );
        if (!body) {
          for (const prev of restored) disposeShape(prev.shape);
          return 0;
        }
        const part = asPart(body.shape);
        const map = new Map<string, TessellatedSolid>();
        map.set(item.tess.bodyId, item.tess);
        this.tessCache.set(part, map);
        restored.push({ shape: body.shape, nameTable: body.nameTable });
      }
      if (onProgress && (i === prebuilt.length - 1 || performance.now() - lastProgressAt >= 200)) {
        lastProgressAt = performance.now();
        onProgress(i + 1, prebuilt.length);
      }
    }
    this.failedImportCache.delete(key);
    this.importCache.set(key, { bodies: restored, lastUsed: ++this.importCacheSeq });
    this.evictImportCache();
    return restored.length;
  }

  public emptyNames(): NameTable {
    return createEmptyNameTable();
  }

  public getMemoryUsage(): MemoryUsage | null {
    if (!this.smlib) return null;
    const mem = this.smlib.memoryUsage();
    this.cachedMemoryUsage = mem;
    this.cachedMemoryUsageAt = performance.now();
    return mem;
  }

  /**
   * Returns a recently cached WASM `memoryUsage()` snapshot (refreshed at most once per 1.5s).
   * `smlib.memoryUsage()` walks the WASM allocator (~30-80ms per call on large heaps), so
   * calling it per-body on a 400+ body STEP assembly wastes tens of seconds.
   */
  private getFastMemoryUsage(): MemoryUsage {
    if (!this.smlib) {
      return { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 };
    }
    const now = performance.now();
    if (!this.cachedMemoryUsage || now - this.cachedMemoryUsageAt > 1500) {
      this.cachedMemoryUsage = this.smlib.memoryUsage();
      this.cachedMemoryUsageAt = now;
    }
    return this.cachedMemoryUsage;
  }

  public namedShape(shape: ShapeHandle, name: string): ShapeHandle {
    return asShape(asPart(shape).named(name));
  }

  public exportShapesToFile(
    shapes: ShapeHandle[],
    filename: string,
    options?: KernelExportOptions,
  ): Uint8Array | string {
    if (!this.smlib) throw new Error('Kernel is not initialized.');
    if (shapes.length === 0) throw new Error('No solid geometry to export.');
    const parts = shapes.map(asPart);
    const lower = filename.toLowerCase();
    let filteredOpts: Record<string, unknown> | undefined = options
      ? { ...(options as Record<string, unknown>) }
      : undefined;
    if (filteredOpts && (lower.endsWith('.step') || lower.endsWith('.stp'))) {
      // smlib.toStep only accepts { unit, name, assembly } and rejects unknown keys such as ascii.
      const stepOpts: Record<string, unknown> = {};
      if (filteredOpts.unit !== undefined) stepOpts.unit = filteredOpts.unit;
      if (filteredOpts.name !== undefined) stepOpts.name = filteredOpts.name;
      if (filteredOpts.assembly !== undefined) stepOpts.assembly = filteredOpts.assembly;
      filteredOpts = Object.keys(stepOpts).length > 0 ? stepOpts : undefined;
    }
    return this.smlib.toFile(parts.length === 1 ? parts[0] : parts, filename, filteredOpts as KernelExportOptions);
  }

  /**
   * One merged triangle mesh for printing, at the requested facet angle and
   * chordal tolerance. The print tool needs triangles only, not face names.
   */
  public printMesh(
    shape: ShapeHandle,
    tolerance: number | null,
    angle: number,
  ): { positions: Float32Array; indices: Uint32Array } {
    if (!this.smlib) throw new Error('Kernel is not initialized.');
    const meshes = this.smlib.faceMeshes(asPart(shape), tolerance, angle);
    let vertexCount = 0;
    let indexCount = 0;
    for (const mesh of meshes) {
      vertexCount += Math.floor(mesh.vertices.length / 3);
      indexCount += mesh.triangles.length;
    }
    const positions = new Float32Array(vertexCount * 3);
    const indices = new Uint32Array(indexCount);
    let vertexAt = 0;
    let indexAt = 0;
    let baseVertex = 0;
    for (const mesh of meshes) {
      positions.set(mesh.vertices, vertexAt);
      for (let i = 0; i < mesh.triangles.length; i += 1) {
        indices[indexAt + i] = mesh.triangles[i] + baseVertex;
      }
      vertexAt += mesh.vertices.length;
      indexAt += mesh.triangles.length;
      baseVertex += Math.floor(mesh.vertices.length / 3);
    }
    return { positions, indices };
  }

  /**
   * Tessellate a solid at a specific print quality `(tolerance, angle)` while preserving
   * per-face `faceName` and `geomType`, so Mesh-mode features and face appearances carry
   * cleanly into 3D Print at Draft, Standard, and Fine quality.
   */
  public tessellatePrintSolid(
    bodyId: string,
    shape: ShapeHandle,
    nameTable: NameTable,
    tolerance: number | null,
    angle: number,
  ): TessellatedSolid {
    if (!this.smlib) throw new Error('Kernel is not initialized.');
    const part = asPart(shape);
    const bFaces = [...part.faces()];
    if (bFaces.length === 0) {
      return {
        bodyId,
        faces: [],
        edges: [],
        volume: 0,
        memory: this.smlib.memoryUsage(),
        nameTable,
      };
    }
    let rawMeshes: ReturnType<NonNullable<SMLibKernelAdapter['smlib']>['faceMeshes']>;
    try {
      rawMeshes = this.smlib.faceMeshes(part, tolerance, angle, { watertight: true });
    } catch {
      rawMeshes = this.smlib.faceMeshes(part, tolerance, angle);
    }
    const faces: TessellatedFaceMesh[] = [];
    for (let i = 0; i < rawMeshes.length; i += 1) {
      const m = rawMeshes[i]!;
      if (!m || m.triangles.length === 0) continue;
      const bFace = bFaces[i];
      const faceName = bFace?.name ?? '';
      const geomType = bFace?.isPlanar ? 'plane' : (bFace?.geomType ?? 'nurbs');
      const positions = m.vertices instanceof Float32Array ? m.vertices : new Float32Array(m.vertices);
      const normals =
        m.normals instanceof Float32Array
          ? m.normals
          : m.normals
            ? new Float32Array(m.normals)
            : new Float32Array(positions.length);
      let cylinder: TessellatedFaceMesh['cylinder'];
      if (bFace && (geomType === 'cylinder' || geomType === 'cone')) {
        try {
          const ax = bFace.axis;
          const rad = bFace.radius;
          if (ax && typeof rad === 'number' && rad > 1e-6) {
            cylinder = {
              origin: [ax.origin.x, ax.origin.y, ax.origin.z],
              axis: [ax.direction.x, ax.direction.y, ax.direction.z],
              radius: rad,
            };
          }
        } catch {
          /* ignore if axis unavailable */
        }
      }
      const sig =
        (faceName ? nameTable.faces.get(faceName)?.signature : undefined) ??
        (bFace ? fastFaceSignature(bFace) : undefined);
      faces.push({
        faceName,
        geomType,
        positions,
        normals,
        indices: m.triangles instanceof Uint32Array ? m.triangles : new Uint32Array(m.triangles),
        ...(sig ? { signature: sig } : {}),
        ...(cylinder ? { cylinder } : {}),
      });
    }
    return {
      bodyId,
      faces,
      edges: [],
      volume: Number(part.volume) || 0,
      memory: this.smlib.memoryUsage(),
      nameTable,
    };
  }

  public importBodiesFromBase64(
    dataBase64: string,
    filename: string,
    featureId: string,
  ): { shape: ShapeHandle; nameTable: NameTable }[] {
    if (!this.smlib) throw new Error('Kernel is not initialized.');
    const key = `${filename}\0${fastImportDataTag(dataBase64)}`;
    const priorErr = this.failedImportCache.get(key);
    if (priorErr !== undefined) {
      throw new Error(priorErr);
    }
    const cached = this.importCache.get(key);
    if (cached && cached.bodies.length > 0 && cached.bodies.every((b) => isShapeAlive(b.shape))) {
      cached.lastUsed = ++this.importCacheSeq;
      return cached.bodies;
    }
    if (cached) {
      this.importCache.delete(key);
    }

    const parse = () => {
      const bytes = decodeBase64Bytes(dataBase64);
      return this.importBodiesFromData(bytes, filename, featureId);
    };

    try {
      if (this.scopeDepth === 0) {
        const bodies = this.withScope(parse);
        this.importCache.set(key, { bodies, lastUsed: ++this.importCacheSeq });
        this.evictImportCache();
        return bodies;
      }
      return parse();
    } catch (err) {
      this.failedImportCache.set(key, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  private evictImportCache(): void {
    while (this.importCache.size > this.maxImportCacheEntries) {
      let oldestKey: string | null = null;
      let oldestUsed = Infinity;
      for (const [k, entry] of this.importCache) {
        if (entry.lastUsed < oldestUsed) {
          oldestUsed = entry.lastUsed;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const evicted = this.importCache.get(oldestKey);
      this.importCache.delete(oldestKey);
      if (evicted) {
        for (const body of evicted.bodies) {
          if (this.facePullPreviewCache && asPart(body.shape) === this.facePullPreviewCache.basePart) {
            this.clearFacePullPreviewCache();
          }
          if (!this.isShapeRetained(body.shape)) {
            disposeShape(body.shape);
          }
        }
      }
    }
  }

  public clearImportCache(): void {
    for (const [, entry] of this.importCache) {
      for (const body of entry.bodies) {
        if (!this.isShapeRetained(body.shape)) {
          disposeShape(body.shape);
        }
      }
    }
    this.importCache.clear();
    this.failedImportCache.clear();
  }

  public importBodiesFromData(
    data: Uint8Array | string,
    filename: string,
    _featureId: string,
    options?: { heal?: boolean },
  ): { shape: ShapeHandle; nameTable: NameTable }[] {
    if (!this.smlib) throw new Error('Kernel is not initialized.');
    const lowerName = filename.toLowerCase();
    const isStepFile = lowerName.endsWith('.step') || lowerName.endsWith('.stp') || lowerName.endsWith('.p21');
    const byteLen = typeof data === 'string' ? data.length : data.byteLength;
    // Large (>12 MB) vendor STEP assemblies can trigger a 21-iteration stitch+heal retry
    // loop per imperfect body inside `fromStep(..., { heal: true })`, locking WASM for
    // 5–10+ minutes. Skip slow multi-pass healing on large STEPs; valid bodies load identically.
    const shouldSkipHeal =
      options?.heal === false || (options?.heal === undefined && byteLen > 12 * 1024 * 1024);
    const loaded =
      isStepFile && shouldSkipHeal && typeof this.smlib.fromStep === 'function'
        ? this.smlib.fromStep(data, { heal: false })
        : this.smlib.fromFile(data, filename);
    const items: unknown[] = [];
    if (loaded && typeof loaded === 'object' && Symbol.iterator in loaded) {
      for (const item of loaded as Iterable<unknown>) {
        items.push(item);
      }
    } else if (loaded) {
      items.push(loaded);
    }

    const validParts: SmlibPart[] = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const candidate = item as { faces?: () => Iterable<Face> };
      if (typeof candidate.faces !== 'function') continue;
      validParts.push(item as SmlibPart);
    }

    const largeImportAssembly = validParts.length >= 16;
    const bodies: { shape: ShapeHandle; nameTable: NameTable }[] = [];
    for (const part of validParts) {
      const useFastIdx = largeImportAssembly || part.faces().length > 150;
      bodies.push({ shape: asShape(part), nameTable: indexPart(part, useFastIdx || fastIndexDepth > 0) });
    }

    if (bodies.length === 0) {
      throw new Error(`No solid or surface bodies found in '${filename}'.`);
    }
    return bodies;
  }

  /** Separate solids, ordered by center. Null when the kernel cannot list them. */
  public lumps(shape: ShapeHandle): { shape: ShapeHandle; x: number; y: number; z: number }[] | null {
    let parts: SmlibPart[];
    try {
      parts = [...asPart(shape).solids()];
    } catch {
      return null;
    }
    if (parts.length <= 1) {
      return parts.map((part) => ({ shape: asShape(part), x: 0, y: 0, z: 0 }));
    }
    return parts
      .map((part) => {
        const center = part.center();
        return { shape: asShape(part), x: center.x, y: center.y, z: center.z };
      })
      .sort((a, b) => a.x - b.x || a.y - b.y || a.z - b.z);
  }

  /** True when the point is material. A hole cavity is false. */
  public containsPoint(shape: ShapeHandle, point: [number, number, number]): boolean {
    return asPart(shape).contains(point);
  }

  public bbox(shape: ShapeHandle): {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
  } {
    const part = asPart(shape);
    const cached = partBboxCache.get(part);
    if (cached) {
      return {
        min: { x: cached.min.x, y: cached.min.y, z: cached.min.z },
        max: { x: cached.max.x, y: cached.max.y, z: cached.max.z },
      };
    }
    const box = part.bbox();
    const out = {
      min: { x: box.min.x, y: box.min.y, z: box.min.z },
      max: { x: box.max.x, y: box.max.y, z: box.max.z },
    };
    partBboxCache.set(part, out);
    return {
      min: { x: out.min.x, y: out.min.y, z: out.min.z },
      max: { x: out.max.x, y: out.max.y, z: out.max.z },
    };
  }

  public volume(shape: ShapeHandle): number {
    try {
      return asPart(shape).volume;
    } catch {
      return 0;
    }
  }

  public cut(shape: ShapeHandle, tool: ShapeHandle): ShapeHandle {
    return asShape(asPart(shape).cut(asPart(tool)));
  }

  public fuse(shape: ShapeHandle, tool: ShapeHandle): ShapeHandle {
    return asShape(asPart(shape).fuse(asPart(tool)));
  }

  public intersect(shape: ShapeHandle, tool: ShapeHandle): ShapeHandle {
    return asShape(mergeSmoothSplits(asPart(shape).intersect(asPart(tool))));
  }

  public joinTouching(shape: ShapeHandle, tool: ShapeHandle): ShapeHandle {
    if (!this.smlib) throw new Error('Kernel not initialized');
    return asShape(fuseTouchingParts(this.smlib, asPart(shape), asPart(tool)).part);
  }

  /** Join two solids and heal faces that the boolean split along a smooth side. */
  public fuseSmooth(shape: ShapeHandle, tool: ShapeHandle): ShapeHandle {
    const part = asPart(shape);
    const toolPart = asPart(tool);
    const toolBox = toolPart.bbox();
    const focus: MergeFocusBox = expandFocusBox(
      {
        min: [toolBox.min.x, toolBox.min.y, toolBox.min.z],
        max: [toolBox.max.x, toolBox.max.y, toolBox.max.z],
      },
      2,
    );
    const beforeCount = [...part.solids()].length;
    const isUsable = (candidate: SmlibPart): boolean => {
      try {
        return candidate.isValid() && candidate.volume > 1e-6;
      } catch {
        return false;
      }
    };
    const mergeStepLimit = toolMergeStepLimit(toolPart);
    let direct: SmlibPart | null = null;
    let directError: unknown = null;
    let directUsable = false;
    let afterCount = beforeCount;
    try {
      direct = part.fuse(toolPart);
      afterCount = [...direct.solids()].length;
      directUsable = isUsable(direct);
    } catch (err) {
      directError = err;
    }
    if ((!directUsable || afterCount > beforeCount) && this.smlib) {
      try {
        const bridged = fuseTouchingParts(this.smlib, part, toolPart);
        if (bridged.connected && isUsable(bridged.part)) {
          return asShape(mergeSmoothSplits(bridged.part, focus, mergeStepLimit));
        }
      } catch {
        // Fall through to sequential solid fuse / direct-fuse check below.
      }
      // If the tool is a multi-solid compound (e.g. multi-profile extrude join), fusing one
      // solid at a time avoids simultaneous coplanar/tangent failures across separate lumps.
      const toolSolids = [...toolPart.solids()];
      if (toolSolids.length > 1) {
        try {
          let acc = part;
          let allOk = true;
          for (const lump of toolSolids) {
            const res = fuseTouchingParts(this.smlib, acc, lump);
            if (!isUsable(res.part)) {
              allOk = false;
              break;
            }
            acc = res.part;
          }
          if (allOk && isUsable(acc)) {
            return asShape(mergeSmoothSplits(acc, focus, mergeStepLimit));
          }
        } catch {
          // Fall through to directError / direct check below.
        }
      }
    }
    if (directError) throw directError;
    if (!direct || !directUsable) {
      throw new Error('fuse: the part is not a valid solid (lies on a face of the part)');
    }
    return asShape(mergeSmoothSplits(direct, focus, mergeStepLimit));
  }

  /**
   * Cut with the tool at the caller's size. A flush or tangent refusal is retried
   * with a temporary offset of the tool, and that offset is removed before the
   * solid is returned. The call throws the kernel's refusal when every tiny
   * offset fails to come back to this size.
   */
  public cutFlush(shape: ShapeHandle, tool: ShapeHandle): ShapeHandle {
    return this.booleanFlush(shape, tool, 'cut', false);
  }

  /**
   * Join with the tool at the caller's size. Same rule as `cutFlush`: a flush
   * refusal may offset the tool inside this call, then the offset is discarded.
   * `smooth` heals the walls the join splits, the same as `fuseSmooth`.
   */
  public fuseFlush(shape: ShapeHandle, tool: ShapeHandle, smooth = false): ShapeHandle {
    return this.booleanFlush(shape, tool, 'fuse', smooth);
  }

  private booleanFlush(shape: ShapeHandle, tool: ShapeHandle, operation: 'cut' | 'fuse', smooth: boolean): ShapeHandle {
    const exact = () => (operation === 'cut' ? this.cut(shape, tool) : smooth ? this.fuseSmooth(shape, tool) : this.fuse(shape, tool));
    try {
      const res = exact();
      // SMLib can silently return the host solid untouched when a revolved or curved cutter
      // touches a face tangentially (e.g. a 360° corner-bevel revolve tangent to a square post).
      // If a cut removed zero volume despite real overlap, trigger the flush/shift fallback.
      if (operation === 'cut') {
        const baseVol = asPart(shape).volume;
        const resVol = asPart(res).volume;
        if (Math.abs(baseVol - resVol) <= 1e-7 && this.overlaps(shape, tool)) {
          throw new Error('cut: flush/tangent degeneracy returned host solid uncut');
        }
      }
      return res;
    } catch (error) {
      if (!isFlushRefusal(error)) throw error;
      // If a multi-profile tool is a multi-solid compound (for cuts, or for a non-manifold
      // point-touching fuse tool whose individual lumps are valid), applying one lump at a time
      // avoids compound self-touch refusals and prevents rounded tool-offset fallbacks.
      if (operation === 'cut' || !asPart(tool).isValid()) {
        const toolLumps = [...asPart(tool).solids()];
        if (toolLumps.length > 1) {
          try {
            let acc = shape;
            for (const lump of toolLumps) {
              acc =
                operation === 'cut'
                  ? this.cutFlush(acc, asShape(lump))
                  : this.fuseFlush(acc, asShape(lump), smooth);
            }
            if (asPart(acc).isValid()) return acc;
          } catch {
            // Fall through to coplanar-cap / shift / offsetTool fallbacks.
          }
        }
      }
      // For cuts that fail on coplanar caps (e.g. a tool face sitting flush with an outward
      // planar face of the target solid), extend ONLY those coplanar tool faces outward into
      // open air by 0.05 mm FIRST (before offsetTool, which can add 0.01 mm micro-fillet
      // slivers). This leaves zero extra faces and exact volume.
      if (operation === 'cut') {
        try {
          const shapePart = asPart(shape);
          const toolPart = asPart(tool);
          const hostPlanes: { o: { x: number; y: number; z: number }; n: { x: number; y: number; z: number } }[] = [];
          for (const hf of shapePart.faces()) {
            if (!hf.isPlanar) continue;
            hostPlanes.push({ o: hf.center(), n: hf.normalAt() });
          }
          const coplanarToolFaces: Face[] = [];
          for (const tf of toolPart.faces()) {
            if (!tf.isPlanar) continue;
            const tn = tf.normalAt();
            const to = tf.center();
            const isFlushOutward = hostPlanes.some((hp) => {
              const dot = tn.x * hp.n.x + tn.y * hp.n.y + tn.z * hp.n.z;
              if (dot < 0.999) return false;
              const gap = (to.x - hp.o.x) * hp.n.x + (to.y - hp.o.y) * hp.n.y + (to.z - hp.o.z) * hp.n.z;
              return Math.abs(gap) < 0.01;
            });
            if (isFlushOutward) coplanarToolFaces.push(tf);
          }
          if (coplanarToolFaces.length > 0) {
            const extended = asShape(toolPart.offsetFaces(coplanarToolFaces, 0.05));
            const cutRes = this.cut(shape, extended);
            if (flushResultIsExact(shape, tool, cutRes, 'cut')) return cutRes;
          }
        } catch {
          // Fall through to offsetTool / sub-10-micron shift fallbacks.
        }
      }
      // For cuts, try a clean sub-10-micron rigid shift BEFORE offsetTool so we never
      // introduce micro-fillet sliver faces around a tapered or sharp-cornered cutter.
      if (operation === 'cut') {
        const toolPart = asPart(tool);
        const shapePart = asPart(shape);
        const baseVol = shapePart.volume;
        const tb = toolPart.bbox();
        const sb = shapePart.bbox();
        const scx = (sb.min.x + sb.max.x) * 0.5 - (tb.min.x + tb.max.x) * 0.5;
        const scy = (sb.min.y + sb.max.y) * 0.5 - (tb.min.y + tb.max.y) * 0.5;
        const scz = (sb.min.z + sb.max.z) * 0.5 - (tb.min.z + tb.max.z) * 0.5;
        const unitDirs: [number, number, number][] = [
          [0, 0, -1],
          [0, 0, 1],
          [0, -1, 0],
          [0, 1, 0],
          [-1, 0, 0],
          [1, 0, 0],
        ];
        const leavesExteriorSkin = ([ux, uy, uz]: [number, number, number]): boolean => {
          const flushTol = 1e-2;
          if (ux > 0 && Math.abs(tb.min.x - sb.min.x) < flushTol) return true;
          if (ux < 0 && Math.abs(tb.max.x - sb.max.x) < flushTol) return true;
          if (uy > 0 && Math.abs(tb.min.y - sb.min.y) < flushTol) return true;
          if (uy < 0 && Math.abs(tb.max.y - sb.max.y) < flushTol) return true;
          if (uz > 0 && Math.abs(tb.min.z - sb.min.z) < flushTol) return true;
          if (uz < 0 && Math.abs(tb.max.z - sb.max.z) < flushTol) return true;
          return false;
        };
        unitDirs.sort((a, b) => {
          const aSkin = leavesExteriorSkin(a) ? 1 : 0;
          const bSkin = leavesExteriorSkin(b) ? 1 : 0;
          if (aSkin !== bSkin) return aSkin - bSkin;
          const aDot = a[0] * scx + a[1] * scy + a[2] * scz;
          const bDot = b[0] * scx + b[1] * scy + b[2] * scz;
          // Prefer shifting along the dominant offset axis (both into and away from the host)
          // before sideways shifts so axisymmetric tools (like 360° revolves) stay centered.
          const absDiff = Math.abs(bDot) - Math.abs(aDot);
          if (Math.abs(absDiff) > 1e-6) return absDiff;
          return bDot - aDot;
        });
        for (const eps of [1e-3, 2e-3, 5e-3]) {
          for (const [ux, uy, uz] of unitDirs) {
            try {
              const shiftedTool = asShape(toolPart.translate(ux * eps, uy * eps, uz * eps));
              const cutRes = this.cut(shape, shiftedTool);
              if (asPart(cutRes).volume >= baseVol - 1e-7) continue;
              if (flushResultIsExact(shape, tool, cutRes, 'cut')) return cutRes;
            } catch {
              // Try next axis/epsilon.
            }
          }
        }
      }
      for (const nudge of FLUSH_NUDGE_MM) {
        try {
          const nudgedTool = offsetTool(tool, nudge);
          const oversized =
            operation === 'cut'
              ? this.cut(shape, nudgedTool)
              : smooth
                ? this.fuseSmooth(shape, nudgedTool)
                : this.fuse(shape, nudgedTool);
          if (flushResultIsExact(shape, tool, oversized, operation)) return oversized;
          const restored = this.discardFlushNudge(shape, tool, nudgedTool, oversized, operation, smooth);
          if (flushResultIsExact(shape, tool, restored, operation)) return restored;
        } catch {
          // This offset did not come back to the caller's size. Try the next one, then keep the refusal.
        }
      }
      // If outward tool-offset could not be cleanly discarded (e.g. a curved wall is tangent
      // to an existing face while a cap is coplanar), try a sub-10-micron shift of the tool
      // to break the exact degeneracy, accepting only a valid, volume- and box-exact result.
      {
        const toolPart = asPart(tool);
        const shapePart = asPart(shape);
        const baseFaceCount = [...shapePart.faces()].length;
        const baseVol = shapePart.volume;
        const tb = toolPart.bbox();
        const minToolDim = Math.min(tb.max.x - tb.min.x, tb.max.y - tb.min.y, tb.max.z - tb.min.z);
        const lumpCount = [...toolPart.solids()].length;
        const rawEps = lumpCount > 2 ? [2e-3] : [1e-3, 2e-3, 5e-3];
        // Never shift a thin tool by more than 25% of its thinnest dimension, or a 0.001 mm
        // raised feature gets completely submerged inside the host body and erased.
        const epsList =
          minToolDim > 1e-6 && minToolDim < 0.01
            ? [Math.max(1e-5, minToolDim * 0.25), Math.max(1e-5, minToolDim * 0.1)]
            : rawEps;
        const retryStart = performance.now();
        const retryBudgetMs = baseFaceCount > 80 ? 12000 : 2500;
        const sb = shapePart.bbox();
        const scx = (sb.min.x + sb.max.x) * 0.5 - (tb.min.x + tb.max.x) * 0.5;
        const scy = (sb.min.y + sb.max.y) * 0.5 - (tb.min.y + tb.max.y) * 0.5;
        const scz = (sb.min.z + sb.max.z) * 0.5 - (tb.min.z + tb.max.z) * 0.5;
        const unitDirs: [number, number, number][] = [
          [0, 0, -1],
          [0, 0, 1],
          [0, -1, 0],
          [0, 1, 0],
          [-1, 0, 0],
          [1, 0, 0],
        ];
        // Try shifts that push the tool toward the host body's centroid first so flush
        // walls overlap on the very first attempt instead of burning budget on pulling away.
        unitDirs.sort(
          (a, b) =>
            b[0] * scx + b[1] * scy + b[2] * scz - (a[0] * scx + a[1] * scy + a[2] * scz),
        );
        outerShift: for (let epsIdx = 0; epsIdx < epsList.length; epsIdx += 1) {
          const eps = epsList[epsIdx]!;
          for (const [ux, uy, uz] of unitDirs) {
            if (epsIdx > 0 && performance.now() - retryStart > retryBudgetMs) break outerShift;
            const dx = ux * eps;
            const dy = uy * eps;
            const dz = uz * eps;
            try {
              const shiftedTool = asShape(toolPart.translate(dx, dy, dz));
              if (operation === 'cut') {
                const cutRes = this.cut(shape, shiftedTool);
                const cp = asPart(cutRes);
                if (cp.volume >= baseVol - 1e-7) continue;
                if (flushResultIsExact(shape, tool, cutRes, 'cut')) return cutRes;
              } else {
                const fused = lumpCount > 2 ? this.fuse(shape, shiftedTool) : (smooth ? this.fuseSmooth(shape, shiftedTool) : this.fuse(shape, shiftedTool));
                const fp = asPart(fused);
                // Reject a shift that buried the tool completely inside the host body (no new faces & no volume gain).
                if ([...fp.faces()].length <= baseFaceCount && fp.volume <= baseVol + 1e-7) continue;
                if (flushResultIsExact(shape, tool, fused, 'fuse')) return fused;
              }
            } catch {
              // Try next axis/epsilon.
            }
          }
        }
      }
      throw error;
    }
  }

  /** Take the skin the nudge added back off, so the solid is the exact tool's boolean. */
  private discardFlushNudge(
    shape: ShapeHandle,
    exact: ShapeHandle,
    nudged: ShapeHandle,
    oversized: ShapeHandle,
    operation: 'cut' | 'fuse',
    smooth: boolean,
  ): ShapeHandle {
    const shell = this.cut(nudged, exact);
    if (this.volume(shell) < 1e-6) return oversized;
    if (operation === 'cut') {
      const giveBack = this.intersect(shape, shell);
      if (this.volume(giveBack) < 1e-6) return oversized;
      try {
        return this.fuse(oversized, giveBack);
      } catch {
        return this.joinTouching(oversized, giveBack);
      }
    }
    const unwanted = this.cut(shell, shape);
    if (this.volume(unwanted) < 1e-6) return oversized;
    const trimmed = this.cut(oversized, unwanted);
    if (!smooth) return trimmed;
    const toolPart = asPart(exact);
    const toolBox = toolPart.bbox();
    const focus = expandFocusBox(
      {
        min: [toolBox.min.x, toolBox.min.y, toolBox.min.z],
        max: [toolBox.max.x, toolBox.max.y, toolBox.max.z],
      },
      2,
    );
    return asShape(mergeSmoothSplits(asPart(trimmed), focus, toolMergeStepLimit(toolPart)));
  }

  /**
   * Small preview-to-commit result cache for `combineBodies`, keyed by exact input Part
   * references + operation + clearance. When a Combine preview finishes and the user hits
   * Enter, the committed rebuild gets an instant 0 ms B-Rep hit instead of re-running the
   * entire boolean/clearance offset a second time.
   */
  private combineResultCache: Array<{
    operation: CombineOperation;
    targets: { id: string; part: SmlibPart }[];
    tools: { id: string; part: SmlibPart; clearance: number; faceKey: string }[];
    surviving: { id: string; part: SmlibPart }[];
  }> = [];

  public combineBodies(options: {
    operation: CombineOperation;
    targets: { id: string; shape: ShapeHandle }[];
    tools: {
      id: string;
      shape: ShapeHandle;
      clearance?: number;
      clearanceFaceNames?: string[];
    }[];
  }): { id: string; shape: ShapeHandle; nameTable: NameTable }[] {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const smlib = this.smlib;
    const targetParts = options.targets.map((t) => ({ id: t.id, part: asPart(t.shape) }));
    const toolEntries = options.tools.map((t) => ({
      id: t.id,
      part: asPart(t.shape),
      clearance: typeof t.clearance === 'number' && Math.abs(t.clearance) > 1e-6 ? t.clearance : 0,
      faceKey: t.clearanceFaceNames?.length ? [...t.clearanceFaceNames].sort().join('\0') : '',
      clearanceFaceNames: t.clearanceFaceNames,
    }));

    const cachedIdx = this.combineResultCache.findIndex(
      (entry) =>
        entry.operation === options.operation &&
        entry.targets.length === targetParts.length &&
        entry.tools.length === toolEntries.length &&
        entry.targets.every((et, i) => et.id === targetParts[i].id && et.part === targetParts[i].part) &&
        entry.tools.every(
          (et, i) =>
            et.id === toolEntries[i].id &&
            et.part === toolEntries[i].part &&
            Math.abs(et.clearance - toolEntries[i].clearance) <= 1e-9 &&
            et.faceKey === toolEntries[i].faceKey,
        ),
    );
    const cached = cachedIdx >= 0 ? this.combineResultCache[cachedIdx] : undefined;
    if (cached) {
      const allAlive = cached.surviving.every((item) => {
        if (!isShapeAlive(asShape(item.part))) return false;
        try {
          return item.part.isValid();
        } catch {
          return false;
        }
      });
      if (allAlive) {
        return cached.surviving.map((item) => ({
          id: item.id,
          shape: asShape(item.part),
          nameTable: indexPart(item.part),
        }));
      }
      this.combineResultCache.splice(cachedIdx, 1);
    }

    let surviving: { id: string; part: SmlibPart }[];
    if (options.operation === 'cut' && toolEntries.some((t) => t.clearance > 1e-6)) {
      surviving = cutPartsWithClearance(
        smlib,
        targetParts,
        toolEntries.map((t) => ({
          id: t.id,
          part: t.part,
          clearance: t.clearance,
          clearanceFaceNames: t.clearanceFaceNames,
        })),
      );
    } else {
      const toolParts = toolEntries.map((t) => ({ id: t.id, part: t.part }));
      const result =
        options.operation === 'join'
          ? joinPartsGroup(smlib, targetParts, toolParts)
          : options.operation === 'cut'
            ? cutParts(
                targetParts,
                toolParts.map((t) => t.part),
                smlib,
                (target, tool) => asPart(this.cutFlush(asShape(target), asShape(tool))),
              )
            : intersectParts(targetParts, toolParts.map((t) => t.part));
      surviving = result.survivingTargets;
    }

    this.combineResultCache.unshift({
      operation: options.operation,
      targets: targetParts,
      tools: toolEntries.map(({ id, part, clearance, faceKey }) => ({ id, part, clearance, faceKey })),
      surviving,
    });
    if (this.combineResultCache.length > 4) this.combineResultCache.pop();

    return surviving.map((item) => ({
      id: item.id,
      shape: asShape(item.part),
      nameTable: indexPart(item.part),
    }));
  }

  public splitBodies(options: {
    featureId: string;
    targets: { id: string; shape: ShapeHandle }[];
    existingBodyIds?: string[];
    extendTool: boolean;
    tool:
      | {
          kind: 'plane';
          origin: [number, number, number];
          normal: [number, number, number];
          xDir?: [number, number, number];
        }
      | {
          kind: 'face';
          shape: ShapeHandle;
          faceName?: string;
          at?: [number, number, number];
        }
      | {
          kind: 'sketchSheet';
          chains3d: [number, number, number][][];
          normal: [number, number, number];
        };
  }): { id: string; sourceBodyId: string; wasSplit: boolean; shape: ShapeHandle; nameTable: NameTable }[] {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const targetParts = options.targets.map((t) => ({ id: t.id, part: asPart(t.shape) }));

    let kernelTool: KernelSplitTool;
    if (options.tool.kind === 'face') {
      const host = asPart(options.tool.shape);
      const allFaces = [...host.faces()];
      const name = typeof options.tool.faceName === 'string' ? options.tool.faceName : '';
      const namedPool = name ? allFaces.filter((f) => f.name === name) : [];
      const pool = namedPool.length > 0 ? namedPool : allFaces;
      if (pool.length === 0) {
        throw new Error('Splitting face was not found on the selected tool body.');
      }
      let chosen = pool[0];
      if (options.tool.at && pool.length > 1) {
        let bestDist = Infinity;
        for (const candidate of pool) {
          const c = candidate.center();
          const dist = Math.hypot(
            c.x - options.tool.at[0],
            c.y - options.tool.at[1],
            c.z - options.tool.at[2],
          );
          if (dist < bestDist) {
            bestDist = dist;
            chosen = candidate;
          }
        }
      }
      if (chosen.isPlanar) {
        if (options.extendTool) {
          const c = chosen.center();
          const n = chosen.normalAt();
          kernelTool = {
            kind: 'plane',
            origin: [c.x, c.y, c.z],
            normal: [n.x, n.y, n.z],
          };
        } else {
          kernelTool = { kind: 'face', face: chosen };
        }
      } else {
        kernelTool = options.extendTool
          ? { kind: 'analyticFace', face: chosen }
          : { kind: 'face', face: chosen };
      }
    } else if (options.tool.kind === 'sketchSheet') {
      kernelTool = {
        kind: 'sketchSheet',
        chains3d: options.tool.chains3d,
        normal: options.tool.normal,
        extendTool: options.extendTool,
      };
    } else {
      kernelTool = options.tool;
    }

    const pieces = splitParts(this.smlib, targetParts, kernelTool, options.featureId, {
      extendTool: options.extendTool,
      existingIds: new Set(options.existingBodyIds ?? options.targets.map((t) => t.id)),
    });

    return pieces.map((item) => ({
      id: item.id,
      sourceBodyId: item.sourceBodyId,
      wasSplit: item.wasSplit,
      shape: asShape(item.part),
      nameTable: indexPart(item.part),
    }));
  }

  public mirrorBodies(options: {
    featureId: string;
    operation: MirrorOperation;
    sources: { id: string; shape: ShapeHandle }[];
    allBodies: { id: string; shape: ShapeHandle }[];
    plane: MirrorPlaneSpec;
    outputIds?: string[];
    halfMode?: boolean;
    halfSide?: 1 | -1;
  }): { bodies: { id: string; shape: ShapeHandle; nameTable: NameTable }[]; touched: string[] } {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const result = mirrorBodiesParts(this.smlib, {
      featureId: options.featureId,
      operation: options.operation,
      sources: options.sources.map((s) => ({ id: s.id, part: asPart(s.shape) })),
      allBodies: options.allBodies.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      plane: options.plane,
      outputIds: options.outputIds,
      halfMode: options.halfMode,
      halfSide: options.halfSide,
    });
    return {
      bodies: result.bodies.map((b) => ({
        id: b.id,
        shape: asShape(b.part),
        nameTable: indexPart(b.part),
      })),
      touched: result.touched,
    };
  }

  public mirrorFaces(options: {
    featureId: string;
    operation: MirrorOperation;
    faceGroups: { bodyId: string; faces: MirrorFaceRefSpec[] }[];
    allBodies: { id: string; shape: ShapeHandle }[];
    plane: MirrorPlaneSpec;
    outputIds?: string[];
  }): { bodies: { id: string; shape: ShapeHandle; nameTable: NameTable }[]; touched: string[] } {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const result = mirrorFacesParts(this.smlib, {
      featureId: options.featureId,
      operation: options.operation,
      faceGroups: options.faceGroups,
      allBodies: options.allBodies.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      plane: options.plane,
      outputIds: options.outputIds,
    });
    return {
      bodies: result.bodies.map((b) => ({
        id: b.id,
        shape: asShape(b.part),
        nameTable: indexPart(b.part),
      })),
      touched: result.touched,
    };
  }

  public mirrorFeatures(options: {
    featureId: string;
    operation: MirrorOperation;
    featureDeltas: {
      featureId: string;
      before: { id: string; shape: ShapeHandle }[];
      after: { id: string; shape: ShapeHandle }[];
      toolDeltas?: { op: 'add' | 'cut'; bodyId?: string; shape: ShapeHandle }[];
    }[];
    targetBodyId?: string;
    allBodies: { id: string; shape: ShapeHandle }[];
    plane: MirrorPlaneSpec;
    outputIds?: string[];
  }): {
    bodies: { id: string; shape: ShapeHandle; nameTable: NameTable }[];
    touched: string[];
    toolDeltas: { op: 'add' | 'cut'; bodyId?: string; shape: ShapeHandle }[];
  } {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const deltas: MirrorFeatureDeltaSpec[] = options.featureDeltas.map((d) => ({
      featureId: d.featureId,
      before: d.before.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      after: d.after.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      ...(d.toolDeltas?.length
        ? { toolDeltas: d.toolDeltas.map((t) => ({ op: t.op, bodyId: t.bodyId, part: asPart(t.shape) })) }
        : {}),
    }));
    const result = mirrorFeaturesParts(this.smlib, {
      featureId: options.featureId,
      operation: options.operation,
      featureDeltas: deltas,
      targetBodyId: options.targetBodyId,
      allBodies: options.allBodies.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      plane: options.plane,
      outputIds: options.outputIds,
      cutTool: (target, tool) => asPart(this.cutFlush(asShape(target), asShape(tool))),
    });
    return {
      bodies: result.bodies.map((b) => ({
        id: b.id,
        shape: asShape(b.part),
        nameTable: indexPart(b.part),
      })),
      touched: result.touched,
      toolDeltas: result.toolDeltas.map((t) => ({
        op: t.op,
        ...(t.bodyId ? { bodyId: t.bodyId } : {}),
        shape: asShape(t.part),
      })),
    };
  }

  public patternRectBodies(options: {
    featureId: string;
    operation: PatternOperation;
    sources: { id: string; shape: ShapeHandle }[];
    allBodies: { id: string; shape: ShapeHandle }[];
    translations: PatternVec3[];
    outputIds?: string[];
  }): { bodies: { id: string; shape: ShapeHandle; nameTable: NameTable }[]; touched: string[] } {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const result = patternRectBodiesParts(this.smlib, {
      featureId: options.featureId,
      operation: options.operation,
      sources: options.sources.map((s) => ({ id: s.id, part: asPart(s.shape) })),
      allBodies: options.allBodies.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      translations: options.translations,
      outputIds: options.outputIds,
    });
    return {
      bodies: result.bodies.map((b) => ({
        id: b.id,
        shape: asShape(b.part),
        nameTable: indexPart(b.part),
      })),
      touched: result.touched,
    };
  }

  public patternRectFaces(options: {
    featureId: string;
    operation: PatternOperation;
    faceGroups: { bodyId: string; faces: PatternFaceRefSpec[] }[];
    allBodies: { id: string; shape: ShapeHandle }[];
    translations: PatternVec3[];
    outputIds?: string[];
  }): { bodies: { id: string; shape: ShapeHandle; nameTable: NameTable }[]; touched: string[] } {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const result = patternRectFacesParts(this.smlib, {
      featureId: options.featureId,
      operation: options.operation,
      faceGroups: options.faceGroups,
      allBodies: options.allBodies.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      translations: options.translations,
      outputIds: options.outputIds,
    });
    return {
      bodies: result.bodies.map((b) => ({
        id: b.id,
        shape: asShape(b.part),
        nameTable: indexPart(b.part),
      })),
      touched: result.touched,
    };
  }

  public patternCircBodies(options: {
    featureId: string;
    operation: PatternOperation;
    sources: { id: string; shape: ShapeHandle }[];
    allBodies: { id: string; shape: ShapeHandle }[];
    axis: ResolvedAxis3d;
    anglesDeg: number[];
    outputIds?: string[];
  }): { bodies: { id: string; shape: ShapeHandle; nameTable: NameTable }[]; touched: string[] } {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const result = patternCircBodiesParts(this.smlib, {
      featureId: options.featureId,
      operation: options.operation,
      sources: options.sources.map((s) => ({ id: s.id, part: asPart(s.shape) })),
      allBodies: options.allBodies.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      axis: options.axis,
      anglesDeg: options.anglesDeg,
      outputIds: options.outputIds,
    });
    return {
      bodies: result.bodies.map((b) => ({
        id: b.id,
        shape: asShape(b.part),
        nameTable: indexPart(b.part),
      })),
      touched: result.touched,
    };
  }

  public patternCircFaces(options: {
    featureId: string;
    operation: PatternOperation;
    faceGroups: { bodyId: string; faces: PatternFaceRefSpec[] }[];
    allBodies: { id: string; shape: ShapeHandle }[];
    axis: ResolvedAxis3d;
    anglesDeg: number[];
    outputIds?: string[];
  }): { bodies: { id: string; shape: ShapeHandle; nameTable: NameTable }[]; touched: string[] } {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const result = patternCircFacesParts(this.smlib, {
      featureId: options.featureId,
      operation: options.operation,
      faceGroups: options.faceGroups,
      allBodies: options.allBodies.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      axis: options.axis,
      anglesDeg: options.anglesDeg,
      outputIds: options.outputIds,
    });
    return {
      bodies: result.bodies.map((b) => ({
        id: b.id,
        shape: asShape(b.part),
        nameTable: indexPart(b.part),
      })),
      touched: result.touched,
    };
  }

  public patternPathBodies(options: {
    featureId: string;
    operation: PatternOperation;
    sources: { id: string; shape: ShapeHandle }[];
    allBodies: { id: string; shape: ShapeHandle }[];
    transforms: PathPatternTransform[];
    outputIds?: string[];
  }): { bodies: { id: string; shape: ShapeHandle; nameTable: NameTable }[]; touched: string[] } {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const result = patternPathBodiesParts(this.smlib, {
      featureId: options.featureId,
      operation: options.operation,
      sources: options.sources.map((s) => ({ id: s.id, part: asPart(s.shape) })),
      allBodies: options.allBodies.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      transforms: options.transforms,
      outputIds: options.outputIds,
    });
    return {
      bodies: result.bodies.map((b) => ({
        id: b.id,
        shape: asShape(b.part),
        nameTable: indexPart(b.part),
      })),
      touched: result.touched,
    };
  }

  public patternPathFaces(options: {
    featureId: string;
    operation: PatternOperation;
    faceGroups: { bodyId: string; faces: PatternFaceRefSpec[] }[];
    allBodies: { id: string; shape: ShapeHandle }[];
    transforms: PathPatternTransform[];
    outputIds?: string[];
  }): { bodies: { id: string; shape: ShapeHandle; nameTable: NameTable }[]; touched: string[] } {
    if (!this.smlib) throw new Error('Kernel is not initialized');
    const result = patternPathFacesParts(this.smlib, {
      featureId: options.featureId,
      operation: options.operation,
      faceGroups: options.faceGroups,
      allBodies: options.allBodies.map((b) => ({ id: b.id, part: asPart(b.shape) })),
      transforms: options.transforms,
      outputIds: options.outputIds,
    });
    return {
      bodies: result.bodies.map((b) => ({
        id: b.id,
        shape: asShape(b.part),
        nameTable: indexPart(b.part),
      })),
      touched: result.touched,
    };
  }

  public bboxesOverlap(shape: ShapeHandle, tool: ShapeHandle, tol = 1e-3): boolean {
    try {
      const partA = asPart(shape) as unknown as { _looseBox?: () => { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }; bbox: () => { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } };
      const partB = asPart(tool) as unknown as { _looseBox?: () => { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }; bbox: () => { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } };
      const a = typeof partA._looseBox === 'function' ? partA._looseBox() : partA.bbox();
      const b = typeof partB._looseBox === 'function' ? partB._looseBox() : partB.bbox();
      return !(
        a.max.x < b.min.x - tol ||
        b.max.x < a.min.x - tol ||
        a.max.y < b.min.y - tol ||
        b.max.y < a.min.y - tol ||
        a.max.z < b.min.z - tol ||
        b.max.z < a.min.z - tol
      );
    } catch {
      return true;
    }
  }

  /**
   * True when `shape` and `tool` overlap in volume or touch within `tol` mm (e.g. flush
   * coplanar faces or shared edges). Fast-rejects disjoint bounding boxes before calling
   * the exact kernel distance query.
   */
  public touchesOrOverlaps(shape: ShapeHandle, tool: ShapeHandle, tol = 1e-2): boolean {
    if (!this.bboxesOverlap(shape, tool, tol)) return false;
    try {
      const d = asPart(shape).distanceTo(asPart(tool));
      if (Number.isFinite(d)) return d <= tol;
    } catch {
      // Fall back to volume overlap check if distanceTo throws on degenerate shapes.
    }
    return this.overlaps(shape, tool);
  }

  public anyPointInside(shape: ShapeHandle, points: readonly [number, number, number][]): boolean {
    if (points.length === 0) return false;
    try {
      const part = asPart(shape) as SmlibPart & {
        _classify?: (pts: Iterable<readonly [number, number, number]>, tol?: number | null) => [string, number, number][];
      };
      if (typeof part._classify === 'function') {
        const hits = part._classify(points, null);
        return hits.some(([where]) => where === 'inside');
      }
      for (const pt of points) {
        if (part.classify(pt)[0] === 'inside') return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  public overlaps(shape: ShapeHandle, tool: ShapeHandle): boolean {
    if (!this.bboxesOverlap(shape, tool)) return false;
    try {
      const partA = asPart(shape);
      const partB = asPart(tool);
      const fastBox = (p: SmlibPart) => {
        const anyP = p as unknown as {
          _looseBox?: () => { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
        };
        return typeof anyP._looseBox === 'function' ? anyP._looseBox() : p.bbox();
      };
      const boxA = fastBox(partA);
      const boxB = fastBox(partB);
      const boxesOverlap = (
        a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
        b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
        tol: number,
      ) =>
        !(
          a.max.x < b.min.x - tol ||
          b.max.x < a.min.x - tol ||
          a.max.y < b.min.y - tol ||
          b.max.y < a.min.y - tol ||
          a.max.z < b.min.z - tol ||
          b.max.z < a.min.z - tol
        );

      const classifyAll = (p: SmlibPart, pts: readonly [number, number, number][]): string[] => {
        const anyP = p as SmlibPart & {
          _classify?: (points: Iterable<readonly [number, number, number]>, tol?: number | null) => [string, number, number][];
        };
        if (typeof anyP._classify === 'function') {
          return anyP._classify(pts, null).map(([w]) => w);
        }
        return pts.map((pt) => p.classify(pt)[0]);
      };

      const sampleInteriorPoints = (p: SmlibPart, clipBox: typeof boxA, maxSamples = 12): [number, number, number][] => {
        const candidates: [number, number, number][] = [];
        const bb = fastBox(p);
        const cx = 0.5 * (Math.max(bb.min.x, clipBox.min.x) + Math.min(bb.max.x, clipBox.max.x));
        const cy = 0.5 * (Math.max(bb.min.y, clipBox.min.y) + Math.min(bb.max.y, clipBox.max.y));
        const cz = 0.5 * (Math.max(bb.min.z, clipBox.min.z) + Math.min(bb.max.z, clipBox.max.z));
        if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)) {
          candidates.push([cx, cy, cz]);
        }
        const faces = [...p.faces()];
        const stride = Math.max(1, Math.floor(faces.length / maxSamples));
        for (let i = 0; i < faces.length && candidates.length < maxSamples + 1; i += stride) {
          const f = faces[i]!;
          try {
            const fbb = f.bbox();
            if (!boxesOverlap(fbb, clipBox, 0.5)) continue;
            const pt = f.interiorPoint();
            const n = f.normalAt(pt);
            for (const step of [0.4, 0.12]) {
              candidates.push([pt.x - n.x * step, pt.y - n.y * step, pt.z - n.z * step]);
            }
          } catch {
            // Skip degenerate face
          }
        }
        if (candidates.length === 0) return [];
        const cls = classifyAll(p, candidates);
        const inside: [number, number, number][] = [];
        for (let i = 0; i < candidates.length; i += 1) {
          if (cls[i] === 'inside') inside.push(candidates[i]!);
        }
        return inside;
      };

      // 1. Exact fast-negative / full-containment check when no surface of A enters the strict
      //    interior of B's bbox: then ∂A ∩ int(B) = ∅, so each lump of B is either 100% inside A
      //    or 100% outside A.
      let anySurfaceAInB = false;
      const facesA = [...partA.faces()];
      for (const f of facesA) {
        if (boxesOverlap(f.bbox(), boxB, 1e-3)) {
          anySurfaceAInB = true;
          break;
        }
      }
      if (anySurfaceAInB && facesA.length >= 16) {
        // Large planar faces with holes (e.g. a housing top rim) have huge bboxes even when B
        // sits cleanly inside an open pocket. Refine the boundary test against A's cached coarse
        // mesh (padded by chord tolerance) before paying for a full 3D Boolean intersect().
        const triCacheA = getCoarseTriBoxes(partA);
        if (triCacheA) {
          const tbA = triCacheA.triBoxes;
          const tvA = triCacheA.triVerts;
          const tpA = triCacheA.triPads;
          const bMinX = boxB.min.x + 1e-3;
          const bMaxX = boxB.max.x - 1e-3;
          const bMinY = boxB.min.y + 1e-3;
          const bMaxY = boxB.max.y - 1e-3;
          const bMinZ = boxB.min.z + 1e-3;
          const bMaxZ = boxB.max.z - 1e-3;
          if (bMaxX > bMinX && bMaxY > bMinY && bMaxZ > bMinZ) {
            const hitTrisA: number[] = [];
            for (let t = 0; t < triCacheA.triCount; t += 1) {
              const o = t * 6;
              if (
                tbA[o + 3]! > bMinX &&
                tbA[o]! < bMaxX &&
                tbA[o + 4]! > bMinY &&
                tbA[o + 1]! < bMaxY &&
                tbA[o + 5]! > bMinZ &&
                tbA[o + 2]! < bMaxZ
              ) {
                const vo = t * 9;
                const po = t * 3;
                const px = tpA[po]!;
                const py = tpA[po + 1]!;
                const pz = tpA[po + 2]!;
                if (
                  triangleIntersectsBox(
                    tvA[vo]!, tvA[vo + 1]!, tvA[vo + 2]!,
                    tvA[vo + 3]!, tvA[vo + 4]!, tvA[vo + 5]!,
                    tvA[vo + 6]!, tvA[vo + 7]!, tvA[vo + 8]!,
                    bMinX - px, bMinY - py, bMinZ - pz,
                    bMaxX + px, bMaxY + py, bMaxZ + pz,
                  )
                ) {
                  hitTrisA.push(t);
                }
              }
            }
            if (hitTrisA.length === 0) {
              anySurfaceAInB = false;
            } else {
              // Box B is rectangular, so a circular/rounded cutter's bbox corners can enter A's
              // walls even when ∂A and ∂B are disjoint. Check hitting triangles of A directly
              // against B's padded coarse mesh: if no (triA, triB) pair intersects, ∂A ∩ ∂B = ∅.
              const triCacheB = getCoarseTriBoxes(partB);
              if (triCacheB) {
                const tbB = triCacheB.triBoxes;
                const tvB = triCacheB.triVerts;
                const tpB = triCacheB.triPads;
                let pairHit = false;
                outerTri: for (let ai = 0; ai < hitTrisA.length; ai += 1) {
                  const ta = hitTrisA[ai]!;
                  const oa = ta * 6;
                  const aMinX = tbA[oa]!, aMinY = tbA[oa + 1]!, aMinZ = tbA[oa + 2]!;
                  const aMaxX = tbA[oa + 3]!, aMaxY = tbA[oa + 4]!, aMaxZ = tbA[oa + 5]!;
                  const voA = ta * 9;
                  const poA = ta * 3;
                  const pAx = tpA[poA]!, pAy = tpA[poA + 1]!, pAz = tpA[poA + 2]!;
                  for (let tb = 0; tb < triCacheB.triCount; tb += 1) {
                    const ob = tb * 6;
                    if (
                      aMaxX > tbB[ob]! + 1e-3 &&
                      aMinX < tbB[ob + 3]! - 1e-3 &&
                      aMaxY > tbB[ob + 1]! + 1e-3 &&
                      aMinY < tbB[ob + 4]! - 1e-3 &&
                      aMaxZ > tbB[ob + 2]! + 1e-3 &&
                      aMinZ < tbB[ob + 5]! - 1e-3
                    ) {
                      const voB = tb * 9;
                      if (
                        triangleIntersectsBox(
                          tvA[voA]!, tvA[voA + 1]!, tvA[voA + 2]!,
                          tvA[voA + 3]!, tvA[voA + 4]!, tvA[voA + 5]!,
                          tvA[voA + 6]!, tvA[voA + 7]!, tvA[voA + 8]!,
                          tbB[ob]! - pAx, tbB[ob + 1]! - pAy, tbB[ob + 2]! - pAz,
                          tbB[ob + 3]! + pAx, tbB[ob + 4]! + pAy, tbB[ob + 5]! + pAz,
                        ) &&
                        triangleIntersectsBox(
                          tvB[voB]!, tvB[voB + 1]!, tvB[voB + 2]!,
                          tvB[voB + 3]!, tvB[voB + 4]!, tvB[voB + 5]!,
                          tvB[voB + 6]!, tvB[voB + 7]!, tvB[voB + 8]!,
                          aMinX - tpB[tb * 3]!, aMinY - tpB[tb * 3 + 1]!, aMinZ - tpB[tb * 3 + 2]!,
                          aMaxX + tpB[tb * 3]!, aMaxY + tpB[tb * 3 + 1]!, aMaxZ + tpB[tb * 3 + 2]!,
                        )
                      ) {
                        pairHit = true;
                        break outerTri;
                      }
                    }
                  }
                }
                if (!pairHit) anySurfaceAInB = false;
              }
            }
          }
        }
      }
      if (!anySurfaceAInB) {
        const lumpsB = [...partB.solids()];
        if (lumpsB.length === 0) return false;
        let allTested = true;
        for (const lump of lumpsB) {
          const pts = sampleInteriorPoints(lump, boxA, 4);
          if (pts.length === 0) {
            allTested = false;
            break;
          }
          if (classifyAll(partA, [pts[0]!])[0] === 'inside') {
            if (lump.volume > 0.05) return true;
          }
        }
        if (allTested) return false;
      }

      // 2. Fast-positive check: if a point deep inside B is also deep inside A (a 0.35 mm
      //    cross around it sits strictly inside both solids), overlap volume exceeds 0.05 mm³.
      const insideB = sampleInteriorPoints(partB, boxA, 12);
      if (insideB.length > 0) {
        const clsA = classifyAll(partA, insideB);
        const r = 0.35;
        for (let i = 0; i < insideB.length; i += 1) {
          if (clsA[i] !== 'inside') continue;
          const [x, y, z] = insideB[i]!;
          const cross: [number, number, number][] = [
            [x + r, y, z],
            [x - r, y, z],
            [x, y + r, z],
            [x, y - r, z],
            [x, y, z + r],
            [x, y, z - r],
          ];
          if (
            classifyAll(partA, cross).every((w) => w === 'inside') &&
            classifyAll(partB, cross).every((w) => w === 'inside')
          ) {
            return true;
          }
        }
      }

      try {
        return partA.intersect(partB).volume > 0.05;
      } catch {
        // When exact Boolean intersect() throws on a tangent/flush degeneracy (e.g. a 360°
        // revolve ring tangent to a square post's sides), fall back to interior point probing
        // so genuinely overlapping cut tools are never misclassified as disjoint.
        if (insideB.length > 0 && classifyAll(partA, insideB).some((w) => w === 'inside')) {
          return true;
        }
        const cxA = 0.5 * (boxA.min.x + boxA.max.x);
        const cyA = 0.5 * (boxA.min.y + boxA.max.y);
        const czA = 0.5 * (boxA.min.z + boxA.max.z);
        const probes: [number, number, number][] = [];
        for (const v of partA.vertices()) {
          if (probes.length >= 64) break;
          const vx = v.x, vy = v.y, vz = v.z;
          if (
            vx < boxB.min.x - 0.1 || vx > boxB.max.x + 0.1 ||
            vy < boxB.min.y - 0.1 || vy > boxB.max.y + 0.1 ||
            vz < boxB.min.z - 0.1 || vz > boxB.max.z + 0.1
          ) {
            continue;
          }
          const dx = cxA - vx, dy = cyA - vy, dz = czA - vz;
          const d = Math.hypot(dx, dy, dz);
          if (d < 1e-6) continue;
          const step = Math.min(0.05, d * 0.25);
          probes.push([vx + (dx / d) * step, vy + (dy / d) * step, vz + (dz / d) * step]);
        }
        if (probes.length > 0) {
          const clsB = classifyAll(partB, probes);
          for (let i = 0; i < probes.length; i += 1) {
            if (clsB[i] === 'inside' && classifyAll(partA, [probes[i]!])[0] === 'inside') {
              return true;
            }
          }
        }
        return false;
      }
    } catch {
      return false;
    }
  }

  public withPreviewIndexMode<T>(fn: () => T): T {
    fastIndexDepth += 1;
    try {
      return fn();
    } finally {
      fastIndexDepth -= 1;
    }
  }

  public index(shape: ShapeHandle): NameTable {
    return indexPart(asPart(shape));
  }

  public resolveFacePlane(
    shape: ShapeHandle,
    faceName: string,
    at?: [number, number, number],
  ): { origin: [number, number, number]; normal: [number, number, number] } | null {
    const part = asPart(shape);
    const allFaces = [...part.faces()];
    const namedPool = faceName ? allFaces.filter((f) => f.name === faceName) : [];
    const pool = namedPool.length > 0 ? namedPool : allFaces.filter((f) => f.isPlanar);
    if (pool.length === 0) return null;
    let face = pool[0];
    if (at && pool.length > 1) {
      let bestDist = Infinity;
      for (const candidate of pool) {
        const c = candidate.center();
        const dist = Math.hypot(c.x - at[0], c.y - at[1], c.z - at[2]);
        if (dist < bestDist) {
          bestDist = dist;
          face = candidate;
        }
      }
    }
    if (!face || !face.isPlanar) return null;
    const c = face.center();
    const n = face.normalAt();
    return {
      origin: [c.x, c.y, c.z],
      normal: [n.x, n.y, n.z],
    };
  }

  public resolveEdgeLine(
    shape: ShapeHandle,
    edgeName: string,
    at?: [number, number, number],
  ): {
    start: [number, number, number];
    end: [number, number, number];
    adjacentNormals: [number, number, number][];
  } | null {
    const part = asPart(shape);
    const named = clickableEdges(part);
    let hit = named.find((item) => item.edgeName === edgeName)?.edge ?? null;
    if (!hit && at) {
      let bestDist = Infinity;
      for (const item of named) {
        const c = item.edge.center();
        const d = Math.hypot(c.x - at[0], c.y - at[1], c.z - at[2]);
        if (d < bestDist) {
          bestDist = d;
          hit = item.edge;
        }
      }
      if (bestDist > 5.0) hit = null;
    }
    if (!hit || hit.geomType !== 'line') return null;
    const s = hit.start;
    const e = hit.end;
    const adjacentNormals: [number, number, number][] = [];
    try {
      for (const f of hit.faces()) {
        if (!f.isPlanar) continue;
        const n = f.normalAt();
        adjacentNormals.push([n.x, n.y, n.z]);
      }
    } catch {}
    return {
      start: [s.x, s.y, s.z],
      end: [e.x, e.y, e.z],
      adjacentNormals,
    };
  }

  public resolveEdgeGeometry(
    shape: ShapeHandle,
    edgeName: string,
    at?: [number, number, number],
  ): {
    geomType: string;
    isClosed: boolean;
    start: [number, number, number];
    end: [number, number, number];
    mid: [number, number, number];
    center?: [number, number, number];
    radius?: number;
    points: [number, number, number][];
  } | null {
    const part = asPart(shape);
    const named = clickableEdges(part);
    let hit = named.find((item) => item.edgeName === edgeName)?.edge ?? null;
    if (!hit && at) {
      let bestDist = Infinity;
      for (const item of named) {
        const c = item.edge.center();
        const d = Math.hypot(c.x - at[0], c.y - at[1], c.z - at[2]);
        if (d < bestDist) {
          bestDist = d;
          hit = item.edge;
        }
      }
      if (bestDist > 5.0) hit = null;
    }
    if (!hit) return null;
    const raw = sampleEdge(hit);
    const points: [number, number, number][] = [];
    for (let i = 0; i + 2 < raw.length; i += 3) {
      points.push([raw[i], raw[i + 1], raw[i + 2]]);
    }
    const s = hit.start;
    const e = hit.end;
    const cFallback = hit.center();
    const midPt: [number, number, number] =
      points.length > 0
        ? points[Math.floor(points.length / 2)]
        : [cFallback.x, cFallback.y, cFallback.z];
    const isClosed = Boolean(hit.isClosed);
    let center: [number, number, number] | undefined;
    let radius: number | undefined;
    if (hit.geomType === 'circle' && points.length >= 3) {
      if (isClosed) {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (const [px, py, pz] of points) {
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          if (pz < minZ) minZ = pz;
          if (pz > maxZ) maxZ = pz;
        }
        center = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
        radius = Math.hypot(
          points[0][0] - center[0],
          points[0][1] - center[1],
          points[0][2] - center[2],
        );
      } else {
        const p1 = points[0];
        const p2 = points[Math.floor(points.length / 2)];
        const p3 = points[points.length - 1];
        const ax = p2[0] - p1[0], ay = p2[1] - p1[1], az = p2[2] - p1[2];
        const bx = p3[0] - p1[0], by = p3[1] - p1[1], bz = p3[2] - p1[2];
        const cx = ay * bz - az * by;
        const cy = az * bx - ax * bz;
        const cz = ax * by - ay * bx;
        const cLen = Math.hypot(cx, cy, cz);
        if (cLen > 1e-8) {
          const aLen2 = ax * ax + ay * ay + az * az;
          const bLen2 = bx * bx + by * by + bz * bz;
          const nx = cx / cLen, ny = cy / cLen, nz = cz / cLen;
          const denom = 2 * cLen;
          const bCrossN_x = by * nz - bz * ny, bCrossN_y = bz * nx - bx * nz, bCrossN_z = bx * ny - by * nx;
          const nCrossA_x = ny * az - nz * ay, nCrossA_y = nz * ax - nx * az, nCrossA_z = nx * ay - ny * ax;
          const rx = (aLen2 * bCrossN_x + bLen2 * nCrossA_x) / denom;
          const ry = (aLen2 * bCrossN_y + bLen2 * nCrossA_y) / denom;
          const rz = (aLen2 * bCrossN_z + bLen2 * nCrossA_z) / denom;
          center = [p1[0] + rx, p1[1] + ry, p1[2] + rz];
          radius = Math.hypot(rx, ry, rz);
        }
      }
    }
    return {
      geomType: hit.geomType,
      isClosed,
      start: [s.x, s.y, s.z],
      end: [e.x, e.y, e.z],
      mid: midPt,
      ...(center ? { center } : {}),
      ...(radius !== undefined ? { radius } : {}),
      points,
    };
  }

  public resolveCylinderAxis(
    shape: ShapeHandle,
    faceName: string,
    at?: [number, number, number],
  ): { origin: [number, number, number]; dir: [number, number, number] } | null {
    const info = this.cylinderFaceInfo(shape, faceName, at);
    if (!info) return null;
    return { origin: info.origin, dir: info.dir };
  }

  /**
   * Cylinder face geometry for threads: axis, radius, and axial extent from face vertices.
   */
  public cylinderFaceInfo(
    shape: ShapeHandle,
    faceName: string,
    at?: [number, number, number],
  ): {
    origin: [number, number, number];
    dir: [number, number, number];
    radius: number;
    /** Distance along `dir` from `origin` to the low end of the face. */
    tMin: number;
    /** Distance along `dir` from `origin` to the high end of the face. */
    tMax: number;
    /** True when the solid lies outside the cylinder (concave hole wall), false for an external shaft. */
    isInternal: boolean;
  } | null {
    const part = asPart(shape);
    const allFaces = [...part.faces()];
    const namedPool = faceName ? allFaces.filter((f) => f.name === faceName) : [];
    const pool =
      namedPool.length > 0
        ? namedPool
        : allFaces.filter((f) => f.geomType === 'cylinder' || f.geomType === 'cone');
    if (pool.length === 0) return null;
    let face = pool[0];
    if (at && pool.length > 1) {
      let bestDist = Infinity;
      for (const candidate of pool) {
        const c = candidate.center();
        const dist = Math.hypot(c.x - at[0], c.y - at[1], c.z - at[2]);
        if (dist < bestDist) {
          bestDist = dist;
          face = candidate;
        }
      }
    }
    try {
      if (face.geomType !== 'cylinder' && face.geomType !== 'cone') return null;
      const ax = face.axis;
      const radius = face.radius;
      if (typeof radius !== 'number' || !(radius > 1e-6)) return null;
      const len = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
      if (!(len > 1e-9)) return null;
      const dir: [number, number, number] = [
        ax.direction.x / len,
        ax.direction.y / len,
        ax.direction.z / len,
      ];
      const origin: [number, number, number] = [ax.origin.x, ax.origin.y, ax.origin.z];
      let tMin = Infinity;
      let tMax = -Infinity;
      for (const vertex of face.vertices()) {
        const p = vertex.point;
        const t =
          (p.x - origin[0]) * dir[0] + (p.y - origin[1]) * dir[1] + (p.z - origin[2]) * dir[2];
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax - tMin < 1e-4) {
        const box = part.bbox();
        const corners: [number, number, number][] = [
          [box.min.x, box.min.y, box.min.z],
          [box.max.x, box.min.y, box.min.z],
          [box.min.x, box.max.y, box.min.z],
          [box.max.x, box.max.y, box.min.z],
          [box.min.x, box.min.y, box.max.z],
          [box.max.x, box.min.y, box.max.z],
          [box.min.x, box.max.y, box.max.z],
          [box.max.x, box.max.y, box.max.z],
        ];
        tMin = Infinity;
        tMax = -Infinity;
        for (const p of corners) {
          const t =
            (p[0] - origin[0]) * dir[0] + (p[1] - origin[1]) * dir[1] + (p[2] - origin[2]) * dir[2];
          if (t < tMin) tMin = t;
          if (t > tMax) tMax = t;
        }
      }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax - tMin < 1e-4) return null;
      // Classify concavity directly from the B-Rep surface normal at a point on the cylinder wall:
      // outward normal pointing toward the axis (dot < 0) => concave internal hole.
      let isInternal = false;
      try {
        const tMid = (tMin + tMax) / 2;
        const helper: [number, number, number] = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
        let rx = helper[1] * dir[2] - helper[2] * dir[1];
        let ry = helper[2] * dir[0] - helper[0] * dir[2];
        let rz = helper[0] * dir[1] - helper[1] * dir[0];
        const rLen = Math.hypot(rx, ry, rz) || 1;
        rx /= rLen;
        ry /= rLen;
        rz /= rLen;
        const pOnCyl: [number, number, number] = [
          origin[0] + dir[0] * tMid + rx * radius,
          origin[1] + dir[1] * tMid + ry * radius,
          origin[2] + dir[2] * tMid + rz * radius,
        ];
        const n = face.normalAt(pOnCyl);
        if (n.x * rx + n.y * ry + n.z * rz < 0) isInternal = true;
      } catch {
        /* default external if normalAt fails */
      }
      return { origin, dir, radius, tMin, tMax, isInternal };
    } catch {
      return null;
    }
  }

  /** Index the faces the kernel already named. An unnamed face stays unnamed. */
  public stampFaces(shape: ShapeHandle): { shape: ShapeHandle; nameTable: NameTable } {
    const part = asPart(shape);
    return { shape: asShape(part), nameTable: indexPart(part) };
  }

  /**
   * Create a box and stamp each face with a stable name the kernel keeps.
   */
  public createBox(
    featureId: string,
    width: number,
    depth: number,
    height: number
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');

    let part = this.smlib.Box(width, depth, height);
    const faces = [...part.faces()];
    for (const face of faces) {
      const role = boxFaceRole(face, width, depth, height);
      part = part.named(makeFaceName(featureId, role), { faces: [face] });
    }

    return { part, shape: asShape(part), nameTable: indexPart(part) };
  }

  /**
   * Create a sphere centered at `center` with `radius` (mm) and stamp its face(s) stably.
   */
  public createSphere(
    featureId: string,
    center: [number, number, number],
    radius: number,
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (!(radius > 0)) throw new Error('Sphere radius must be greater than zero.');

    let part = this.smlib.Sphere(radius);
    if (center[0] !== 0 || center[1] !== 0 || center[2] !== 0) {
      part = part.translate(center[0], center[1], center[2]);
    }
    const faces = [...part.faces()];
    faces.forEach((face, idx) => {
      const role = faces.length === 1 ? 'sphere' : `sphere.${idx}`;
      part = part.named(makeFaceName(featureId, role), { faces: [face] });
    });

    return { part, shape: asShape(part), nameTable: indexPart(part) };
  }

  /**
   * Create a cylinder starting at `baseCenter` extending `height` mm along `axisDir`
   * (negative height extends along `-axisDir`) with `radius` mm, stamping its faces stably.
   */
  public createCylinder(
    featureId: string,
    baseCenter: [number, number, number],
    axisDir: [number, number, number],
    radius: number,
    height: number,
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (!(radius > 0)) throw new Error('Cylinder radius must be greater than zero.');
    const absH = Math.abs(height);
    if (!(absH > 0)) throw new Error('Cylinder height must be non-zero.');

    const len = Math.hypot(axisDir[0], axisDir[1], axisDir[2]) || 1;
    const sign = height >= 0 ? 1 : -1;
    const dir: [number, number, number] = [
      (axisDir[0] / len) * sign,
      (axisDir[1] / len) * sign,
      (axisDir[2] / len) * sign,
    ];

    let part = this.smlib.Cylinder(radius, absH, { align: ['center', 'center', 'min'] });
    const dot = dir[2];
    if (dot < 0.999999) {
      const rotAxis: [number, number, number] =
        dot < -0.999999 ? [1, 0, 0] : [-dir[1], dir[0], 0];
      const angle =
        dot < -0.999999 ? 180 : (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
      part = part.rotate(new this.smlib.Axis([0, 0, 0], rotAxis), angle);
    }
    if (baseCenter[0] !== 0 || baseCenter[1] !== 0 || baseCenter[2] !== 0) {
      part = part.translate(baseCenter[0], baseCenter[1], baseCenter[2]);
    }

    const faces = [...part.faces()];
    let capIdx = 0;
    let wallIdx = 0;
    faces.forEach((face) => {
      const role =
        face.geomType === 'cylinder'
          ? wallIdx++ === 0
            ? 'cylinder'
            : `cylinder.${wallIdx - 1}`
          : capIdx++ === 0
            ? 'cap.start'
            : capIdx === 2
              ? 'cap.end'
              : `cap.${capIdx - 1}`;
      part = part.named(makeFaceName(featureId, role), { faces: [face] });
    });

    return { part, shape: asShape(part), nameTable: indexPart(part) };
  }

  /**
   * Create a torus centered at `center` with ring axis `axisDir`, major radius `majorRadius`
   * (center of ring to center of tube), and minor radius `minorRadius` (tube radius).
   */
  public createTorus(
    featureId: string,
    center: [number, number, number],
    axisDir: [number, number, number],
    majorRadius: number,
    minorRadius: number,
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (!(majorRadius > 0)) throw new Error('Torus major radius must be greater than zero.');
    if (!(minorRadius > 0)) throw new Error('Torus tube radius must be greater than zero.');
    if (minorRadius >= majorRadius) {
      throw new Error('Torus thickness must be smaller than its diameter.');
    }

    const len = Math.hypot(axisDir[0], axisDir[1], axisDir[2]) || 1;
    const dir: [number, number, number] = [
      axisDir[0] / len,
      axisDir[1] / len,
      axisDir[2] / len,
    ];

    let part = this.smlib.Torus(majorRadius, minorRadius);
    const dot = dir[2];
    if (dot < 0.999999) {
      const rotAxis: [number, number, number] =
        dot < -0.999999 ? [1, 0, 0] : [-dir[1], dir[0], 0];
      const angle =
        dot < -0.999999 ? 180 : (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
      part = part.rotate(new this.smlib.Axis([0, 0, 0], rotAxis), angle);
    }
    if (center[0] !== 0 || center[1] !== 0 || center[2] !== 0) {
      part = part.translate(center[0], center[1], center[2]);
    }

    const faces = [...part.faces()];
    faces.forEach((face, idx) => {
      const role = faces.length === 1 ? 'torus' : `torus.${idx}`;
      part = part.named(makeFaceName(featureId, role), { faces: [face] });
    });

    return { part, shape: asShape(part), nameTable: indexPart(part) };
  }

  /**
   * Create an oriented box centered at `center` with local axes `(xAxis, yAxis, zAxis)`
   * and full dimensions `(length, width, height)` in mm, stamping its 6 faces stably.
   */
  public createOrientedBox(
    featureId: string,
    center: [number, number, number],
    xAxis: [number, number, number],
    yAxis: [number, number, number],
    zAxis: [number, number, number],
    length: number,
    width: number,
    height: number,
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const absL = Math.abs(length);
    const absW = Math.abs(width);
    const absH = Math.abs(height);
    if (!(absL > 0) || !(absW > 0) || !(absH > 0)) {
      throw new Error('Box dimensions must be greater than zero.');
    }

    // Orthonormalize right-handed basis (x, y, z)
    const xLen = Math.hypot(xAxis[0], xAxis[1], xAxis[2]) || 1;
    const xx = xAxis[0] / xLen, xy = xAxis[1] / xLen, xz = xAxis[2] / xLen;
    const zLen = Math.hypot(zAxis[0], zAxis[1], zAxis[2]) || 1;
    const zx = zAxis[0] / zLen, zy = zAxis[1] / zLen, zz = zAxis[2] / zLen;
    // y = z x x to guarantee det = +1
    let yx = zy * xz - zz * xy;
    let yy = zz * xx - zx * xz;
    let yz = zx * xy - zy * xx;
    const yLen = Math.hypot(yx, yy, yz);
    if (yLen > 1e-8) {
      yx /= yLen; yy /= yLen; yz /= yLen;
    } else {
      const yl = Math.hypot(yAxis[0], yAxis[1], yAxis[2]) || 1;
      yx = yAxis[0] / yl; yy = yAxis[1] / yl; yz = yAxis[2] / yl;
    }

    let part = this.smlib.Box(absL, absW, absH);

    // Convert 3x3 rotation matrix R = [x | y | z] to axis-angle and rotate the box.
    const trace = xx + yy + zz;
    if (trace < 2.999999) {
      if (trace <= -0.999999) {
        // 180-degree rotation: pick largest diagonal column + I
        let ax: [number, number, number];
        if (xx >= yy && xx >= zz) {
          ax = [Math.sqrt(Math.max(0, (xx + 1) * 0.5)), xy / (2 * Math.sqrt(Math.max(1e-12, (xx + 1) * 0.5))), xz / (2 * Math.sqrt(Math.max(1e-12, (xx + 1) * 0.5)))];
        } else if (yy >= zz) {
          const s = Math.sqrt(Math.max(1e-12, (yy + 1) * 0.5));
          ax = [yx / (2 * s), s, yz / (2 * s)];
        } else {
          const s = Math.sqrt(Math.max(1e-12, (zz + 1) * 0.5));
          ax = [zx / (2 * s), zy / (2 * s), s];
        }
        part = part.rotate(new this.smlib.Axis([0, 0, 0], ax), 180);
      } else {
        const angleRad = Math.acos(Math.max(-1, Math.min(1, (trace - 1) * 0.5)));
        const sinA = 2 * Math.sin(angleRad);
        if (Math.abs(sinA) > 1e-8) {
          // Columns of R are x=(xx,xy,xz), y=(yx,yy,yz), z=(zx,zy,zz)
          // R_21 - R_12 = yz - zy, R_02 - R_20 = zx - xz, R_10 - R_01 = xy - yx
          const ax: [number, number, number] = [
            (yz - zy) / sinA,
            (zx - xz) / sinA,
            (xy - yx) / sinA,
          ];
          part = part.rotate(new this.smlib.Axis([0, 0, 0], ax), (angleRad * 180) / Math.PI);
        }
      }
    }

    if (center[0] !== 0 || center[1] !== 0 || center[2] !== 0) {
      part = part.translate(center[0], center[1], center[2]);
    }

    const faces = [...part.faces()];
    faces.forEach((face, idx) => {
      part = part.named(makeFaceName(featureId, `box.${idx}`), { faces: [face] });
    });

    return { part, shape: asShape(part), nameTable: indexPart(part) };
  }

  public createCoil(
    featureId: string,
    baseCenter: [number, number, number],
    axisDir: [number, number, number],
    radius: number,
    height: number,
    revolutions: number,
    sectionSize: number,
    section: 'circular' | 'polygon' | 'square' | 'triangular' = 'circular',
    angleDeg = 0,
    sides = 6,
    polygonMode: 'inscribed' | 'circumscribed' = 'circumscribed',
    flatEnds = false,
    xAxisDir?: [number, number, number],
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const absH = Math.abs(height);
    if (!(radius > 0)) throw new Error('Coil radius must be greater than zero.');
    if (!(absH > 0)) throw new Error('Coil height must be non-zero.');
    if (!(revolutions > 0)) throw new Error('Coil revolutions must be greater than zero.');
    if (!(sectionSize > 0)) throw new Error('Coil section size must be greater than zero.');

    const pitch = absH / revolutions;
    if (sectionSize >= pitch * 0.98) {
      throw new Error('Coil section size must be smaller than the pitch (height / revolutions) so turns do not self-intersect.');
    }
    if (sectionSize * 0.5 >= radius * 0.98) {
      throw new Error('Coil section size must be smaller than the coil diameter.');
    }

    const clampedAngle = Math.max(-60, Math.min(60, Number.isFinite(angleDeg) ? angleDeg : 0));
    const endRadius = Math.max(
      sectionSize * 0.55 + 0.1,
      radius + absH * Math.tan((clampedAngle * Math.PI) / 180),
    );
    const helix =
      Math.abs(clampedAngle) > 1e-4
        ? this.smlib.Helix(pitch, absH, radius, { endRadius })
        : this.smlib.Helix(pitch, absH, radius);
    const polySides = Math.max(3, Math.min(64, Math.round(sides || 6)));
    const profile =
      section === 'square'
        ? this.smlib.Rectangle(sectionSize, sectionSize)
        : section === 'triangular'
          ? this.smlib.RegularPolygon(sectionSize * 0.57735, 3)
          : section === 'polygon'
            ? polySides === 4 && polygonMode === 'circumscribed'
              ? this.smlib.Rectangle(sectionSize, sectionSize)
              : this.smlib.RegularPolygon(
                  polygonMode === 'inscribed'
                    ? sectionSize * 0.5
                    : (sectionSize * 0.5) / Math.cos(Math.PI / polySides),
                  polySides,
                )
            : this.smlib.Circle(sectionSize * 0.5);

    let part = this.smlib.sweep(profile, helix);
    if (flatEnds) {
      const span = (Math.max(radius, endRadius) + sectionSize * 2) * 2;
      const slab = this.smlib.Box(span, span, absH).translate(0, 0, absH * 0.5);
      part = part.intersect(slab);
    }

    const len = Math.hypot(axisDir[0], axisDir[1], axisDir[2]) || 1;
    const sign = height >= 0 ? 1 : -1;
    const dir: [number, number, number] = [
      (axisDir[0] / len) * sign,
      (axisDir[1] / len) * sign,
      (axisDir[2] / len) * sign,
    ];
    const dot = dir[2];
    // Compute where local +X = (1,0,0) lands after aligning +Z -> dir, then spin around `dir`
    // so local +X matches the caller's `xAxisDir` (preventing any twist jump between preview and B-Rep!).
    let curX: [number, number, number] = [1, 0, 0];
    if (dot < 0.999999) {
      const rotAxis: [number, number, number] =
        dot < -0.999999 ? [1, 0, 0] : [-dir[1], dir[0], 0];
      const angle =
        dot < -0.999999 ? 180 : (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
      part = part.rotate(new this.smlib.Axis([0, 0, 0], rotAxis), angle);
      const rLen = Math.hypot(rotAxis[0], rotAxis[1], rotAxis[2]) || 1;
      const kx = rotAxis[0] / rLen, ky = rotAxis[1] / rLen, kz = rotAxis[2] / rLen;
      const rad = (angle * Math.PI) / 180;
      const c = Math.cos(rad), s = Math.sin(rad);
      // Rodrigues rotation of (1,0,0) around unit k by rad
      const kDotX = kx;
      curX = [
        c + kx * kDotX * (1 - c),
        kz * s + ky * kDotX * (1 - c),
        -ky * s + kz * kDotX * (1 - c),
      ];
    }
    if (xAxisDir) {
      // Project xAxisDir orthogonal to dir
      const xd = xAxisDir[0] * dir[0] + xAxisDir[1] * dir[1] + xAxisDir[2] * dir[2];
      let tx = xAxisDir[0] - dir[0] * xd;
      let ty = xAxisDir[1] - dir[1] * xd;
      let tz = xAxisDir[2] - dir[2] * xd;
      const tLen = Math.hypot(tx, ty, tz);
      if (tLen > 1e-6) {
        tx /= tLen; ty /= tLen; tz /= tLen;
        const cosSpin = Math.max(-1, Math.min(1, curX[0] * tx + curX[1] * ty + curX[2] * tz));
        const cx = curX[1] * tz - curX[2] * ty;
        const cy = curX[2] * tx - curX[0] * tz;
        const cz = curX[0] * ty - curX[1] * tx;
        const sinSpin = cx * dir[0] + cy * dir[1] + cz * dir[2];
        const spinDeg = (Math.atan2(sinSpin, cosSpin) * 180) / Math.PI;
        if (Math.abs(spinDeg) > 1e-4) {
          part = part.rotate(new this.smlib.Axis([0, 0, 0], dir), spinDeg);
        }
      }
    }
    if (baseCenter[0] !== 0 || baseCenter[1] !== 0 || baseCenter[2] !== 0) {
      part = part.translate(baseCenter[0], baseCenter[1], baseCenter[2]);
    }

    const faces = [...part.faces()];
    faces.forEach((face, idx) => {
      part = part.named(makeFaceName(featureId, `coil.${idx}`), { faces: [face] });
    });

    return { part, shape: asShape(part), nameTable: indexPart(part) };
  }

  /** Orient a +Z-aligned part along `axisDir` and translate to `axisOrigin + axisDir * tOffset`. */
  private orientAlongAxis(
    part: SmlibPart,
    axisOrigin: [number, number, number],
    axisDir: [number, number, number],
    tOffset: number,
  ): SmlibPart {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const len = Math.hypot(axisDir[0], axisDir[1], axisDir[2]) || 1;
    const dir: [number, number, number] = [axisDir[0] / len, axisDir[1] / len, axisDir[2] / len];
    const dot = dir[2];
    let out = part;
    if (dot < 0.999999) {
      const rotAxis: [number, number, number] =
        dot < -0.999999 ? [1, 0, 0] : [-dir[1], dir[0], 0];
      const angle =
        dot < -0.999999 ? 180 : (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
      out = out.rotate(new this.smlib.Axis([0, 0, 0], rotAxis), angle);
    }
    const start: [number, number, number] = [
      axisOrigin[0] + dir[0] * tOffset,
      axisOrigin[1] + dir[1] * tOffset,
      axisOrigin[2] + dir[2] * tOffset,
    ];
    if (start[0] !== 0 || start[1] !== 0 || start[2] !== 0) {
      out = out.translate(start[0], start[1], start[2]);
    }
    return out;
  }

  /**
   * Helical thread cutting tool: exact trapezoidal/V profile swept along a helix
   * and strictly clipped to `[tStart, tEnd]` so it never sticks out past the end.
   */
  public createThreadTool(
    featureId: string,
    axisOrigin: [number, number, number],
    axisDir: [number, number, number],
    options: {
      /** Radius of the crest cylinder where the tooth mouth sits. */
      helixRadius: number;
      pitch: number;
      height: number;
      /** Radial tooth depth from the crest cylinder toward (external) or away from (internal) the axis. */
      depth: number;
      /** Optional exact groove half-widths from `threadToothGeometry`. */
      grooveMouthHalf?: number;
      grooveRootHalf?: number;
      profile: 'sharp' | 'print' | 'print50';
      hand: 'right' | 'left';
      side: 'external' | 'internal';
      tStart: number;
      /** Axial phase reference for mating pairs (external = 0, internal = pitch/2). */
      phaseRef?: number;
      phaseShift?: number;
      /** Optional strict clip range (defaults to `[tStart, tStart + height]`). */
      clipStart?: number;
      clipEnd?: number;
      twistDeg?: number;
    },
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable; actualStart: number; helixHeight: number } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const {
      helixRadius,
      pitch,
      height,
      depth,
      profile,
      hand,
      side,
      tStart,
      phaseRef,
      phaseShift = 0,
      clipStart,
      clipEnd,
      twistDeg = 23,
    } = options;
    const absH = Math.abs(height);
    if (!(helixRadius > 0)) throw new Error('Thread radius must be greater than zero.');
    if (!(pitch > 0)) throw new Error('Thread pitch must be greater than zero.');
    if (!(absH > 1e-4)) throw new Error('Thread length must be greater than zero.');
    if (!(depth > 0)) throw new Error('Thread depth must be greater than zero.');

    const wMouth =
      options.grooveMouthHalf ??
      (profile === 'sharp' ? (pitch * 0.875) / 2 : (pitch * 0.85) / 2);
    const wRoot =
      options.grooveRootHalf ??
      (profile === 'sharp' ? (pitch * 0.25) / 2 : (pitch * 0.15) / 2);
    // Small radial overshoot outside the cylinder surface prevents coplanar boolean tangencies.
    const overshoot = Math.min(0.25, Math.max(0.06, pitch * 0.08));

    // Profile in XY with helix along +Z: sketch X is radial (+X outward, -X inward), Y axial.
    // The flanks run straight on past the crest cylinder (r = helixRadius) to the overshoot radius
    // instead of kinking into a flat lip AT the crest: a kink there puts a helical edge of the
    // cutter exactly on the host's cylinder surface, which SMLib rejects as "faces on or tangent"
    // (SM_ERR / tool taken for outside), reliably on large diameters. Inside the part the groove is
    // unchanged, since each flank still passes through (0, ±wMouth).
    const flankSlope = depth > 1e-6 ? Math.max(0, wMouth - wRoot) / depth : 0;
    const maxLipHalf = pitch * 0.5 - Math.max(0.02, pitch * 0.01);
    let lipX = overshoot;
    let lipHalf = wMouth + flankSlope * lipX;
    if (lipHalf > maxLipHalf) {
      lipHalf = Math.max(wMouth, maxLipHalf);
      lipX = flankSlope > 1e-6 ? Math.max(0.02, (lipHalf - wMouth) / flankSlope) : overshoot;
    }
    const profileSketch =
      side === 'external'
        ? this.smlib.Polygon(
            [lipX, -lipHalf],
            [-depth, -wRoot],
            [-depth, wRoot],
            [lipX, lipHalf],
          )
        : this.smlib.Polygon(
            [-lipX, -lipHalf],
            [depth, -wRoot],
            [depth, wRoot],
            [-lipX, lipHalf],
          );

    // `smlib.sweep(Polygon, Helix)` centers the Polygon's X bounding box on `sweepRadius`
    // (+X outward). Shift it so the cutter spans exactly:
    //   External: [helixRadius - depth, helixRadius + lipX]
    //   Internal: [helixRadius - lipX, helixRadius + depth]
    const sweepRadius =
      side === 'external'
        ? Math.max(0.08, helixRadius + (lipX - depth) / 2)
        : Math.max(0.08, helixRadius + (depth - lipX) / 2);

    const tEnd = tStart + absH;
    const ref = phaseRef ?? tStart;
    const phase = ((phaseShift % pitch) + pitch) % pitch;

    // Start one full pitch before tStart on the exact shared phase grid, and run one pitch
    // past tEnd so the helix never has an abrupt mid-shaft stop; then trim strictly flush
    // at any non-open boundary (e.g. a bolt head shoulder or partial-length stop) using a
    // clean half-space box so the thread runs 100% flush with zero gap and zero notch!
    const openStart = clipStart !== undefined && clipStart < tStart - 1e-4;
    const openEnd = clipEnd !== undefined && clipEnd > tEnd + 1e-4;
    const kStart = Math.floor((tStart - ref - phase) / pitch) - 1;
    const actualStart = ref + phase + kStart * pitch;
    const helixHeight = Math.max(absH + 2 * pitch, tEnd + pitch - actualStart);

    const helix =
      hand === 'left'
        ? this.smlib.Helix(pitch, helixHeight, sweepRadius, { leftHanded: true })
        : this.smlib.Helix(pitch, helixHeight, sweepRadius);

    let part = this.smlib.sweep(profileSketch, helix);
    // Rotate by a fixed non-zero angle (default 23°) around Z so the helix seam never coincides
    // with the host cylinder's θ=0 seam (identical on both mating parts so phase stays locked).
    part = part.rotate(new this.smlib.Axis([0, 0, 0], [0, 0, 1]), twistDeg);
    part = this.orientAlongAxis(part, axisOrigin, axisDir, actualStart);

    const trimBoxSize = (helixRadius + depth + overshoot + 2) * 2;
    const trimBoxH = Math.max(pitch * 3, absH + 2 * pitch);
    if (!openStart) {
      try {
        const startTrim = this.orientAlongAxis(
          this.smlib.Box(trimBoxSize, trimBoxSize, trimBoxH, { align: ['center', 'center', 'max'] }),
          axisOrigin,
          axisDir,
          tStart,
        );
        const trimmed = part.cut(startTrim);
        if (trimmed.volume > 1e-6) part = trimmed;
      } catch {
        /* keep untrimmed if box cut fails */
      }
    }
    if (!openEnd) {
      try {
        const endTrim = this.orientAlongAxis(
          this.smlib.Box(trimBoxSize, trimBoxSize, trimBoxH, { align: ['center', 'center', 'min'] }),
          axisOrigin,
          axisDir,
          tEnd,
        );
        const trimmed = part.cut(endTrim);
        if (trimmed.volume > 1e-6) part = trimmed;
      } catch {
        /* keep untrimmed if box cut fails */
      }
    }

    const faces = [...part.faces()];
    faces.forEach((face, idx) => {
      part = part.named(makeFaceName(featureId, `thread.${idx}`), { faces: [face] });
    });

    return { part, shape: asShape(part), nameTable: indexPart(part), actualStart, helixHeight };
  }

  /** Check whether the solid has a wider shoulder/head beyond `tCap` along `axisDir`. */
  private hasShoulderBeyond(
    part: SmlibPart,
    axisOrigin: [number, number, number],
    axisDir: [number, number, number],
    faceRadius: number,
    tCap: number,
    sign: -1 | 1,
  ): boolean {
    const len = Math.hypot(axisDir[0], axisDir[1], axisDir[2]) || 1;
    const dx = axisDir[0] / len;
    const dy = axisDir[1] / len;
    const dz = axisDir[2] / len;
    for (const v of part.vertices()) {
      const p = v.point;
      const vx = p.x - axisOrigin[0];
      const vy = p.y - axisOrigin[1];
      const vz = p.z - axisOrigin[2];
      const t = vx * dx + vy * dy + vz * dz;
      if (sign < 0 ? t < tCap - 0.05 : t > tCap + 0.05) {
        const px = vx - t * dx;
        const py = vy - t * dy;
        const pz = vz - t * dz;
        if (Math.hypot(px, py, pz) > faceRadius + 0.05) return true;
      }
    }
    return false;
  }

  /**
   * True when material sits just past `tCap` (along `sign * axisDir`) inside the cylinder's radius:
   * a bolt head or a continuing shaft for an external thread, a ceiling/floor/plate for a hole.
   * Such an end is not open, so the cutter must stop flush there instead of running on into it.
   */
  private endBlockedBeyond(
    part: SmlibPart,
    axisOrigin: [number, number, number],
    axisDir: [number, number, number],
    faceRadius: number,
    tCap: number,
    sign: -1 | 1,
    probeDepth: number,
  ): boolean {
    const len = Math.hypot(axisDir[0], axisDir[1], axisDir[2]) || 1;
    const d: [number, number, number] = [axisDir[0] / len, axisDir[1] / len, axisDir[2] / len];
    const helper: [number, number, number] = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
    let ux = helper[1] * d[2] - helper[2] * d[1];
    let uy = helper[2] * d[0] - helper[0] * d[2];
    let uz = helper[0] * d[1] - helper[1] * d[0];
    const uLen = Math.hypot(ux, uy, uz) || 1;
    ux /= uLen;
    uy /= uLen;
    uz /= uLen;
    const vx = d[1] * uz - d[2] * uy;
    const vy = d[2] * ux - d[0] * uz;
    const vz = d[0] * uy - d[1] * ux;
    const t = tCap + sign * Math.max(0.08, Math.min(0.4, probeDepth * 0.25));
    const r = Math.max(0.05, faceRadius - Math.max(0.05, Math.min(probeDepth * 0.5, faceRadius * 0.3)));
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * Math.PI * 2 + 0.37;
      const c = Math.cos(a) * r;
      const s = Math.sin(a) * r;
      const p: [number, number, number] = [
        axisOrigin[0] + d[0] * t + ux * c + vx * s,
        axisOrigin[1] + d[1] * t + uy * c + vy * s,
        axisOrigin[2] + d[2] * t + uz * c + vz * s,
      ];
      try {
        if (part.contains(p)) return true;
      } catch {
        /* treat an unclassifiable point as open */
      }
    }
    return false;
  }

  /**
   * Apply a complete 3D-print-ready thread to a solid:
   * 1. Radial clearance adjustment (external shave, internal bore, or interlocking sleeve fuse).
   * 2. Strictly bounded helical groove cut with exact flank angle & truncated crest/root.
   * 3. Optional 45° lead-in / lead-out chamfers strictly inside `[tStart, tEnd]`.
   */
  public applyThreadToSolid(
    featureId: string,
    hostShape: ShapeHandle,
    options: {
      axisOrigin: [number, number, number];
      axisDir: [number, number, number];
      faceRadius: number;
      faceTMin: number;
      faceTMax: number;
      tStart: number;
      tEnd: number;
      targetCrestRadius: number;
      pitch: number;
      depth: number;
      grooveMouthHalf: number;
      grooveRootHalf: number;
      profile: 'sharp' | 'print' | 'print50';
      hand: 'right' | 'left';
      side: 'external' | 'internal';
      phaseRef?: number;
      phaseShift?: number;
      chamferStart: boolean;
      chamferEnd: boolean;
      /** Extend radial clearance shave/bore along the unthreaded shank (`[faceTMin, faceTMax]`). */
      shankClearance?: boolean;
    },
  ): ShapeHandle {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const {
      axisOrigin,
      axisDir,
      faceRadius,
      faceTMin,
      faceTMax,
      tStart,
      tEnd,
      targetCrestRadius,
      pitch,
      depth,
      grooveMouthHalf,
      grooveRootHalf,
      profile,
      hand,
      side,
      phaseRef,
      phaseShift = 0,
      chamferStart,
      chamferEnd,
      shankClearance = true,
    } = options;

    const length = tEnd - tStart;
    if (!(length > 1e-4)) throw new Error('Thread length must be greater than zero.');
    if (!(targetCrestRadius > 0.1)) {
      throw new Error('Thread clearance/depth is too large for this cylinder diameter.');
    }

    let part = asPart(hostShape);

    const shoulderAtMin =
      (side === 'external' && this.hasShoulderBeyond(part, axisOrigin, axisDir, faceRadius, faceTMin, -1)) ||
      this.endBlockedBeyond(part, axisOrigin, axisDir, faceRadius, faceTMin, -1, depth);
    const shoulderAtMax =
      (side === 'external' && this.hasShoulderBeyond(part, axisOrigin, axisDir, faceRadius, faceTMax, 1)) ||
      this.endBlockedBeyond(part, axisOrigin, axisDir, faceRadius, faceTMax, 1, depth);

    const openAtStart = tStart <= faceTMin + 1e-3 && !shoulderAtMin;
    const openAtEnd = tEnd >= faceTMax - 1e-3 && !shoulderAtMax;
    const cutStart = openAtStart ? tStart - 0.05 : tStart;
    const cutEnd = openAtEnd ? tEnd + 0.05 : tEnd;

    // Radial clearance shave/bore span: when `shankClearance` is on, extend clearance along
    // the full cylinder shank [faceTMin, faceTMax] so partial-length bolts slide cleanly!
    const shaveStart = shankClearance
      ? !shoulderAtMin
        ? faceTMin - 0.05
        : faceTMin
      : cutStart;
    const shaveEnd = shankClearance
      ? !shoulderAtMax
        ? faceTMax + 0.05
        : faceTMax
      : cutEnd;
    const shaveLen = Math.max(1e-4, shaveEnd - shaveStart);

    // 1. Radial clearance / sleeve adjustment
    if (side === 'external' && targetCrestRadius < faceRadius - 1e-4) {
      const outerCyl = this.smlib.Cylinder(faceRadius + 0.5, shaveLen, {
        align: ['center', 'center', 'min'],
      });
      const innerCyl = this.smlib
        .Cylinder(targetCrestRadius, shaveLen + 0.2, { align: ['center', 'center', 'min'] })
        .translate(0, 0, -0.1);
      const shaveRing = this.orientAlongAxis(
        outerCyl.cut(innerCyl).rotate(new this.smlib.Axis([0, 0, 0], [0, 0, 1]), 23),
        axisOrigin,
        axisDir,
        shaveStart,
      );
      part = part.cut(shaveRing);
    } else if (side === 'internal' && targetCrestRadius > faceRadius + 1e-4) {
      const boreCyl = this.orientAlongAxis(
        this.smlib
          .Cylinder(targetCrestRadius, shaveLen, { align: ['center', 'center', 'min'] })
          .rotate(new this.smlib.Axis([0, 0, 0], [0, 0, 1]), 23),
        axisOrigin,
        axisDir,
        shaveStart,
      );
      part = part.cut(boreCyl);
    } else if (side === 'internal' && targetCrestRadius < faceRadius - 1e-4) {
      // Mating same-diameter hole: fuse an inward sleeve strictly inside [tStart, tEnd]
      // so the internal thread teeth physically interlock with the external shaft!
      // Overlap the host wall radially AND overlap any blocked ceiling/floor axially so
      // `part.fuse(sleeve)` merges cleanly without leaving a coplanar hairline seam inside the lid.
      const overlap = Math.min(0.15, Math.max(0.05, depth * 0.15));
      const zPadStart = !openAtStart && tStart <= faceTMin + 1e-3 ? overlap : 0;
      const zPadEnd = !openAtEnd && tEnd >= faceTMax - 1e-3 ? overlap : 0;
      const sleeveLen = length + zPadStart + zPadEnd;
      const outerCyl = this.smlib.Cylinder(faceRadius + overlap, sleeveLen, {
        align: ['center', 'center', 'min'],
      });
      const innerCyl = this.smlib
        .Cylinder(targetCrestRadius, sleeveLen + 0.2, { align: ['center', 'center', 'min'] })
        .translate(0, 0, -0.1);
      const sleeveBase = outerCyl.cut(innerCyl).rotate(new this.smlib.Axis([0, 0, 0], [0, 0, 1]), 23);
      const shankBoreR = targetCrestRadius + depth;
      const sleeve = this.orientAlongAxis(sleeveBase, axisOrigin, axisDir, tStart - zPadStart);
      part = part.fuse(sleeve);
      // When shankClearance is enabled on a partial-length mating hole, bore the unthreaded
      // portion to the hole's thread root radius (R + halfClear) so the unthreaded shank gap
      // equals the full thread clearance C (not C/2).
      if (shankClearance && shankBoreR > faceRadius + 1e-4) {
        if (tStart > faceTMin + 1e-3) {
          const preLen = tStart - (faceTMin - 0.05);
          const preBore = this.orientAlongAxis(
            this.smlib.Cylinder(shankBoreR, preLen, { align: ['center', 'center', 'min'] }),
            axisOrigin,
            axisDir,
            faceTMin - 0.05,
          );
          part = part.cut(preBore);
        }
        if (faceTMax > tEnd + 1e-3) {
          const postLen = faceTMax + 0.05 - tEnd;
          const postBore = this.orientAlongAxis(
            this.smlib.Cylinder(shankBoreR, postLen, { align: ['center', 'center', 'min'] }),
            axisOrigin,
            axisDir,
            tEnd,
          );
          part = part.cut(postBore);
        }
      }
    }

    // 2. Optional 45° lead-in / lead-out chamfers cut BEFORE the helical groove
    // (cuts against the simple smooth cylinder in ~15ms instead of ~550ms against NURBS threads,
    // and matches the preview mesh's exact chamfer height 1:1!).
    const chamferH = Math.min(depth * 0.9, length * 0.2);
    if (chamferH > 0.12) {
      if (side === 'external') {
        const rInner = Math.max(0.1, targetCrestRadius - chamferH);
        const rOuter = Math.max(faceRadius, targetCrestRadius) + 0.5;
        const doStart = chamferStart && openAtStart;
        const doEnd = (chamferEnd && openAtEnd) || (chamferStart && !openAtStart && openAtEnd);
        if (doStart && rInner < targetCrestRadius - 1e-4) {
          const pad = openAtStart ? 0.05 : 0;
          const h = chamferH + pad;
          const rBot = Math.max(0.05, targetCrestRadius - chamferH - pad);
          const cyl = this.smlib.Cylinder(rOuter, h, { align: ['center', 'center', 'min'] });
          const cone = this.smlib.Cone(rBot, targetCrestRadius, h, {
            align: ['center', 'center', 'min'],
          });
          const bevel = this.orientAlongAxis(cyl.cut(cone), axisOrigin, axisDir, tStart - pad);
          try {
            part = part.cut(bevel);
          } catch {
            /* keep thread if bevel fails */
          }
        }
        if (doEnd && rInner < targetCrestRadius - 1e-4) {
          const pad = openAtEnd ? 0.05 : 0;
          const h = chamferH + pad;
          const rTop = Math.max(0.05, targetCrestRadius - chamferH - pad);
          const cyl = this.smlib.Cylinder(rOuter, h, { align: ['center', 'center', 'min'] });
          const cone = this.smlib.Cone(targetCrestRadius, rTop, h, {
            align: ['center', 'center', 'min'],
          });
          const bevel = this.orientAlongAxis(cyl.cut(cone), axisOrigin, axisDir, tEnd - chamferH);
          try {
            part = part.cut(bevel);
          } catch {
            /* keep thread if bevel fails */
          }
        }
      } else {
        const rWide = targetCrestRadius + chamferH;
        if (chamferStart && openAtStart) {
          const pad = openAtStart ? 0.05 : 0;
          const h = chamferH + pad;
          const cone = this.orientAlongAxis(
            this.smlib.Cone(rWide + pad, targetCrestRadius, h, {
              align: ['center', 'center', 'min'],
            }),
            axisOrigin,
            axisDir,
            tStart - pad,
          );
          try {
            part = part.cut(cone);
          } catch {
            /* keep thread if bevel fails */
          }
        }
        if ((chamferEnd || (chamferStart && !openAtStart)) && openAtEnd) {
          const pad = openAtEnd ? 0.05 : 0;
          const h = chamferH + pad;
          const cone = this.orientAlongAxis(
            this.smlib.Cone(targetCrestRadius, rWide + pad, h, {
              align: ['center', 'center', 'min'],
            }),
            axisOrigin,
            axisDir,
            tEnd - chamferH,
          );
          try {
            part = part.cut(cone);
          } catch {
            /* keep thread if bevel fails */
          }
        }
      }
    }

    // 3. Single flush-trimmed helical groove cut (with coplanar/seam-tangency retry for SMLib)
    const volBeforeGroove = part.volume;
    const attempts: { inset: number; twistDeg: number }[] = [
      { inset: 0, twistDeg: 23 },
      { inset: 0.005, twistDeg: 23.37 },
      { inset: 0.015, twistDeg: 37.13 },
    ];
    let cutPart: SmlibPart | null = null;
    let lastErr: unknown = null;
    for (const attempt of attempts) {
      const aStart = !openAtStart && attempt.inset > 0 ? tStart + attempt.inset : tStart;
      const aEnd = !openAtEnd && attempt.inset > 0 ? tEnd - attempt.inset : tEnd;
      if (!(aEnd - aStart > 1e-3)) continue;
      try {
        const tool = this.createThreadTool(featureId, axisOrigin, axisDir, {
          helixRadius: targetCrestRadius,
          pitch,
          height: aEnd - aStart,
          depth,
          grooveMouthHalf,
          grooveRootHalf,
          profile,
          hand,
          side,
          tStart: aStart,
          phaseRef: phaseRef ?? tStart,
          phaseShift,
          clipStart: openAtStart ? cutStart : aStart,
          clipEnd: openAtEnd ? cutEnd : aEnd,
          twistDeg: attempt.twistDeg,
        });
        cutPart = part.cut(tool.part);
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!cutPart) {
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'Helical thread groove cut failed.'));
    }
    part = cutPart;
    if (!(Math.abs(volBeforeGroove - part.volume) > 1e-4)) {
      throw new Error('Helical thread groove failed to cut the solid.');
    }

    return asShape(part);
  }

  public createPipe(
    featureId: string,
    pathSegments: (
      | { kind: 'line'; a: [number, number, number]; b: [number, number, number] }
      | { kind: 'arc'; a: [number, number, number]; mid: [number, number, number]; b: [number, number, number] }
      | { kind: 'circle'; center: [number, number, number]; normal: [number, number, number]; radius: number }
      | { kind: 'spline'; points: [number, number, number][]; closed?: boolean }
      | { kind: 'polyline'; points: [number, number, number][]; closed?: boolean }
    )[],
    sectionSize: number,
    section: 'circular' | 'polygon' | 'square' | 'triangular' = 'circular',
    hollow = false,
    wallThickness = 0,
    lengthLimit?: number,
    startOffset = 0,
    sides = 6,
    polygonMode: 'inscribed' | 'circumscribed' = 'circumscribed',
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (!(sectionSize > 0)) throw new Error('Pipe section size must be greater than zero.');
    if (pathSegments.length === 0) throw new Error('Pipe requires a path.');

    const polySides = Math.max(3, Math.min(64, Math.round(sides || 6)));
    const makeProfile = (size: number) => {
      if (section === 'square') return this.smlib!.Rectangle(size, size);
      if (section === 'triangular') return this.smlib!.RegularPolygon(size * 0.57735, 3);
      if (section === 'polygon') {
        if (polySides === 4 && polygonMode === 'circumscribed') {
          return this.smlib!.Rectangle(size, size);
        }
        const half = size * 0.5;
        const vertexR =
          polygonMode === 'inscribed' ? half : half / Math.cos(Math.PI / polySides);
        return this.smlib!.RegularPolygon(vertexR, polySides);
      }
      return this.smlib!.Circle(size * 0.5);
    };

    const edges: ReturnType<NonNullable<typeof this.smlib>['Line']>[] = [];
    let wireOverride: ReturnType<NonNullable<typeof this.smlib>['Polyline']> | null = null;
    let remaining =
      typeof lengthLimit === 'number' && Number.isFinite(lengthLimit) && lengthLimit > 0
        ? lengthLimit
        : Infinity;

    const dist3 = (a: [number, number, number], b: [number, number, number]) =>
      Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const lerp3 = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ];
    const trimPts = (pts: [number, number, number][], closed: boolean, maxL: number) => {
      const out: [number, number, number][] = [pts[0]];
      let acc = 0;
      const count = closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i += 1) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const d = dist3(a, b);
        if (d < 1e-6) continue;
        if (acc + d >= maxL) {
          const t = Math.max(0, Math.min(1, (maxL - acc) / d));
          if (t > 1e-4) out.push(lerp3(a, b, t));
          return { points: out, consumed: maxL, trimmed: true };
        }
        acc += d;
        out.push(b);
      }
      return { points: out, consumed: acc, trimmed: false };
    };

    // Handle startOffset: < 0 extends backward along start tangent; > 0 trims from the start
    let workingSegments = pathSegments.slice();
    if (Number.isFinite(startOffset) && startOffset < -0.01 && workingSegments.length > 0) {
      const extra = -startOffset;
      const first = workingSegments[0];
      if (first.kind === 'line') {
        const len = dist3(first.a, first.b);
        if (len > 1e-6) {
          const extStart: [number, number, number] = [
            first.a[0] - ((first.b[0] - first.a[0]) / len) * extra,
            first.a[1] - ((first.b[1] - first.a[1]) / len) * extra,
            first.a[2] - ((first.b[2] - first.a[2]) / len) * extra,
          ];
          workingSegments[0] = { kind: 'line', a: extStart, b: first.b };
        }
      } else if ((first.kind === 'spline' || first.kind === 'polyline') && !first.closed && first.points.length >= 2) {
        const a = first.points[0];
        const b = first.points[1];
        const len = dist3(a, b);
        if (len > 1e-6) {
          const extStart: [number, number, number] = [
            a[0] - ((b[0] - a[0]) / len) * extra,
            a[1] - ((b[1] - a[1]) / len) * extra,
            a[2] - ((b[2] - a[2]) / len) * extra,
          ];
          workingSegments.unshift({ kind: 'line', a: extStart, b: a });
        }
      }
      if (Number.isFinite(remaining)) remaining += extra;
    } else if (Number.isFinite(startOffset) && startOffset > 0.01 && workingSegments.length > 0) {
      let skip = startOffset;
      const trimmedFront: typeof workingSegments = [];
      for (const seg of workingSegments) {
        if (skip <= 1e-4) {
          trimmedFront.push(seg);
          continue;
        }
        if (seg.kind === 'line') {
          const len = dist3(seg.a, seg.b);
          if (skip >= len - 1e-4) {
            skip -= len;
          } else {
            trimmedFront.push({ kind: 'line', a: lerp3(seg.a, seg.b, skip / len), b: seg.b });
            skip = 0;
          }
        } else if (seg.kind === 'spline' || seg.kind === 'polyline') {
          const pts = seg.points;
          let acc = 0;
          let cutIdx = -1;
          let cutPt: [number, number, number] | null = null;
          for (let i = 0; i < pts.length - 1; i += 1) {
            const d = dist3(pts[i], pts[i + 1]);
            if (acc + d > skip + 1e-4) {
              cutIdx = i;
              cutPt = lerp3(pts[i], pts[i + 1], (skip - acc) / d);
              break;
            }
            acc += d;
          }
          if (cutIdx >= 0 && cutPt) {
            trimmedFront.push({ ...seg, points: [cutPt, ...pts.slice(cutIdx + 1)], closed: false });
            skip = 0;
          } else {
            skip -= acc;
          }
        } else {
          trimmedFront.push(seg);
          skip = 0;
        }
      }
      if (trimmedFront.length > 0) workingSegments = trimmedFront;
      if (Number.isFinite(remaining)) remaining = Math.max(0.5, remaining - startOffset);
    }

    for (const seg of workingSegments) {
      if (remaining <= 1e-4) break;
      if (seg.kind === 'line') {
        const len = dist3(seg.a, seg.b);
        if (len < 1e-6) continue;
        if (remaining < len - 1e-4) {
          edges.push(this.smlib.Line(seg.a, lerp3(seg.a, seg.b, remaining / len)));
          remaining = 0;
        } else {
          edges.push(this.smlib.Line(seg.a, seg.b));
          remaining -= len;
        }
      } else if (seg.kind === 'arc') {
        const edge = this.smlib.ThreePointArc(seg.a, seg.mid, seg.b);
        const arcLen = Number(edge.length) || dist3(seg.a, seg.b);
        if (remaining < arcLen - 1e-4 && arcLen > 1e-4) {
          const frac = Math.max(0.01, Math.min(0.999, remaining / arcLen));
          const pMid = edge.pointAt(frac * 0.5);
          const pEnd = edge.pointAt(frac);
          edges.push(this.smlib.ThreePointArc(seg.a, [pMid.x, pMid.y, pMid.z], [pEnd.x, pEnd.y, pEnd.z]));
          remaining = 0;
        } else {
          edges.push(edge);
          remaining -= arcLen;
        }
      } else if (seg.kind === 'circle') {
        const plane = new this.smlib.Plane(seg.center, seg.normal);
        const circ = 2 * Math.PI * seg.radius;
        if (remaining < circ - 1e-4 && circ > 1e-4) {
          const deg = Math.max(1, Math.min(359.5, (remaining / circ) * 360));
          edges.push(this.smlib.CenterArc([0, 0], seg.radius, 0, deg, plane));
          remaining = 0;
        } else {
          edges.push(this.smlib.CenterArc([0, 0], seg.radius, 0, 360, plane));
          remaining -= circ;
        }
      } else if (seg.kind === 'spline') {
        if (seg.points.length >= 2) {
          if (Number.isFinite(remaining)) {
            const tr = trimPts(seg.points, Boolean(seg.closed), remaining);
            if (tr.points.length >= 2) {
              edges.push(
                tr.points.length === 2
                  ? this.smlib.Line(tr.points[0], tr.points[1])
                  : this.smlib.Spline(...tr.points, { closed: tr.trimmed ? false : Boolean(seg.closed) }),
              );
            }
            remaining = tr.trimmed ? 0 : remaining - tr.consumed;
          } else {
            edges.push(
              seg.points.length === 2
                ? this.smlib.Line(seg.points[0], seg.points[1])
                : this.smlib.Spline(...seg.points, { closed: Boolean(seg.closed) }),
            );
          }
        }
      } else if (seg.kind === 'polyline') {
        if (seg.points.length >= 2) {
          const tr = Number.isFinite(remaining)
            ? trimPts(seg.points, Boolean(seg.closed), remaining)
            : { points: seg.points, consumed: 0, trimmed: false };
          const pts = tr.points;
          if (pts.length === 2) {
            edges.push(this.smlib.Line(pts[0], pts[1]));
          } else if (pts.length > 2 && pathSegments.length === 1) {
            wireOverride = this.smlib.Polyline(...pts, { close: tr.trimmed ? false : Boolean(seg.closed) });
          } else {
            for (let i = 1; i < pts.length; i += 1) {
              edges.push(this.smlib.Line(pts[i - 1], pts[i]));
            }
          }
          if (Number.isFinite(remaining)) {
            remaining = tr.trimmed ? 0 : remaining - tr.consumed;
          }
        }
      }
    }

    // If an explicit length exceeds an open path, extend smoothly along the end tangent
    if (Number.isFinite(remaining) && remaining > 0.01 && pathSegments.length > 0) {
      const last = pathSegments[pathSegments.length - 1];
      if (last.kind === 'line') {
        const len = dist3(last.a, last.b);
        if (len > 1e-6) {
          const ext: [number, number, number] = [
            last.b[0] + ((last.b[0] - last.a[0]) / len) * remaining,
            last.b[1] + ((last.b[1] - last.a[1]) / len) * remaining,
            last.b[2] + ((last.b[2] - last.a[2]) / len) * remaining,
          ];
          if (edges.length > 0 && pathSegments.length === 1) {
            edges[0] = this.smlib.Line(last.a, ext);
          } else {
            edges.push(this.smlib.Line(last.b, ext));
          }
        }
      } else if ((last.kind === 'spline' || last.kind === 'polyline') && !last.closed && last.points.length >= 2) {
        const a = last.points[last.points.length - 2];
        const b = last.points[last.points.length - 1];
        const len = dist3(a, b);
        if (len > 1e-6) {
          const ext: [number, number, number] = [
            b[0] + ((b[0] - a[0]) / len) * remaining,
            b[1] + ((b[1] - a[1]) / len) * remaining,
            b[2] + ((b[2] - a[2]) / len) * remaining,
          ];
          if (wireOverride) {
            wireOverride = this.smlib.Polyline(...last.points, ext, { close: false });
          } else {
            edges.push(this.smlib.Line(b, ext));
          }
        }
      }
    }

    const pathObj = wireOverride ?? (edges.length === 1 ? edges[0] : new this.smlib.Wire(edges));
    if (!pathObj) throw new Error('Pipe path has no valid geometry.');

    const isHollow = hollow && wallThickness > 0 && wallThickness * 2 < sectionSize * 0.96;
    const outerProfile = makeProfile(sectionSize);
    let part: SmlibPart;
    if (isHollow) {
      const innerSize = sectionSize - wallThickness * 2;
      const innerProfile = makeProfile(innerSize);
      try {
        const annular = outerProfile.cut(innerProfile);
        part = this.smlib.sweep(annular, pathObj);
      } catch {
        const outerPart = this.smlib.sweep(outerProfile, pathObj);
        const innerPart = this.smlib.sweep(innerProfile, pathObj);
        part = outerPart.cut(innerPart);
      }
    } else {
      part = this.smlib.sweep(outerProfile, pathObj);
    }

    const faces = [...part.faces()];
    faces.forEach((face, idx) => {
      part = part.named(makeFaceName(featureId, `pipe.${idx}`), { faces: [face] });
    });

    return { part, shape: asShape(part), nameTable: indexPart(part) };
  }

  public createSweep(
    featureId: string,
    profileUv: [number, number][],
    profileHoles: [number, number][][],
    pathSegments: (
      | { kind: 'line'; a: [number, number, number]; b: [number, number, number] }
      | { kind: 'arc'; a: [number, number, number]; mid: [number, number, number]; b: [number, number, number] }
      | { kind: 'circle'; center: [number, number, number]; normal: [number, number, number]; radius: number }
      | { kind: 'spline'; points: [number, number, number][]; closed?: boolean }
      | { kind: 'polyline'; points: [number, number, number][]; closed?: boolean }
    )[],
    distanceRatio = 1,
    twistDeg = 0,
    taperDeg = 0,
    profileFrame?: SweepProfileFrame,
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (profileUv.length < 3) throw new Error('Sweep requires a closed profile.');
    if (pathSegments.length === 0) throw new Error('Sweep requires a path.');

    const ratio = Math.max(0.01, Math.min(1, Number.isFinite(distanceRatio) ? distanceRatio : 1));
    const dist3 = (a: [number, number, number], b: [number, number, number]) =>
      Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const lerp3 = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ];

    // Align the path to the profile's actual 3D plane and position when available.
    // For full closed planar paths that start at a sharp corner, split the first straight
    // edge at its midpoint so SMLib's mitered planar_path_sweep closes cleanly around every corner.
    let anchorPt: [number, number, number] | undefined;
    let effectiveSegments = pathSegments;
    if (profileFrame) {
      const aligned = alignSweepPathSegments(pathSegments, profileUv, profileFrame);
      anchorPt = aligned.anchor;
      effectiveSegments =
        ratio >= 0.999 && aligned.closed
          ? splitClosedCornerStart(aligned.segments, true)
          : aligned.segments;
    }

    // Measure total path length if ratio < 1
    let totalLen = 0;
    if (ratio < 0.999) {
      for (const seg of effectiveSegments) {
        if (seg.kind === 'line') totalLen += dist3(seg.a, seg.b);
        else if (seg.kind === 'arc') totalLen += Number(this.smlib.ThreePointArc(seg.a, seg.mid, seg.b).length) || dist3(seg.a, seg.b);
        else if (seg.kind === 'circle') totalLen += 2 * Math.PI * seg.radius;
        else {
          const cnt = seg.closed ? seg.points.length : seg.points.length - 1;
          for (let i = 0; i < cnt; i += 1) {
            totalLen += dist3(seg.points[i], seg.points[(i + 1) % seg.points.length]);
          }
        }
      }
    }
    let remaining = ratio < 0.999 && totalLen > 1e-4 ? ratio * totalLen : Infinity;

    const edges: ReturnType<NonNullable<typeof this.smlib>['Line']>[] = [];
    let wireOverride: ReturnType<NonNullable<typeof this.smlib>['Polyline']> | null = null;

    for (const seg of effectiveSegments) {
      if (remaining <= 1e-4) break;
      if (seg.kind === 'line') {
        const len = dist3(seg.a, seg.b);
        if (len < 1e-6) continue;
        if (remaining < len - 1e-4) {
          edges.push(this.smlib.Line(seg.a, lerp3(seg.a, seg.b, remaining / len)));
          remaining = 0;
        } else {
          edges.push(this.smlib.Line(seg.a, seg.b));
          remaining -= len;
        }
      } else if (seg.kind === 'arc') {
        const edge = this.smlib.ThreePointArc(seg.a, seg.mid, seg.b);
        const arcLen = Number(edge.length) || dist3(seg.a, seg.b);
        if (remaining < arcLen - 1e-4 && arcLen > 1e-4) {
          const frac = Math.max(0.01, Math.min(0.999, remaining / arcLen));
          const pMid = edge.pointAt(frac * 0.5);
          const pEnd = edge.pointAt(frac);
          edges.push(this.smlib.ThreePointArc(seg.a, [pMid.x, pMid.y, pMid.z], [pEnd.x, pEnd.y, pEnd.z]));
          remaining = 0;
        } else {
          edges.push(edge);
          remaining -= arcLen;
        }
      } else if (seg.kind === 'circle') {
        const plane = new this.smlib.Plane(seg.center, seg.normal);
        const circ = 2 * Math.PI * seg.radius;
        if (remaining < circ - 1e-4 && circ > 1e-4) {
          const deg = Math.max(1, Math.min(359.5, (remaining / circ) * 360));
          edges.push(this.smlib.CenterArc([0, 0], seg.radius, 0, deg, plane));
          remaining = 0;
        } else {
          edges.push(this.smlib.CenterArc([0, 0], seg.radius, 0, 360, plane));
          remaining -= circ;
        }
      } else if (seg.kind === 'spline') {
        if (seg.points.length >= 2) {
          // Clean duplicate adjacent points & duplicate closing endpoint (tessellated solid edges
          // often repeat pts[0] at the end and carry 80–200+ dense vertices, which causes SMLib
          // spline sweeps to create degenerate micro-spans or hang for 30+ seconds).
          const rawPts: [number, number, number][] = [];
          for (const p of seg.points) {
            if (rawPts.length === 0 || dist3(rawPts[rawPts.length - 1]!, p) > 1e-3) {
              rawPts.push(p);
            }
          }
          let isClosedSpline = Boolean(seg.closed);
          if (rawPts.length > 2 && dist3(rawPts[0]!, rawPts[rawPts.length - 1]!) < 1e-2) {
            rawPts.pop();
            isClosedSpline = true;
          }
          // Downsample overly dense tessellated polylines (> 24 pts) to ~18 arc-length points
          let pts = rawPts;
          if (rawPts.length > 24) {
            const targetCount = isClosedSpline ? 18 : 16;
            const segCnt = isClosedSpline ? rawPts.length : rawPts.length - 1;
            const cum: number[] = [0];
            let tot = 0;
            for (let i = 0; i < segCnt; i += 1) {
              tot += dist3(rawPts[i]!, rawPts[(i + 1) % rawPts.length]!);
              cum.push(tot);
            }
            if (tot > 1e-4) {
              const resampled: [number, number, number][] = [];
              const sampleN = isClosedSpline ? targetCount : targetCount + 1;
              let cursor = 0;
              for (let k = 0; k < sampleN; k += 1) {
                const targetS = isClosedSpline ? (k / targetCount) * tot : (k / targetCount) * tot;
                while (cursor < segCnt - 1 && cum[cursor + 1]! < targetS) cursor += 1;
                const s0 = cum[cursor]!;
                const s1 = cum[cursor + 1]!;
                const t = s1 > s0 + 1e-9 ? Math.max(0, Math.min(1, (targetS - s0) / (s1 - s0))) : 0;
                resampled.push(lerp3(rawPts[cursor]!, rawPts[(cursor + 1) % rawPts.length]!, t));
              }
              pts = resampled;
            }
          }
          if (Number.isFinite(remaining)) {
            const out: [number, number, number][] = [pts[0]!];
            let acc = 0;
            const cnt = isClosedSpline ? pts.length : pts.length - 1;
            let trimmed = false;
            for (let i = 0; i < cnt; i += 1) {
              const a = pts[i]!;
              const b = pts[(i + 1) % pts.length]!;
              const d = dist3(a, b);
              if (d < 1e-6) continue;
              if (acc + d >= remaining) {
                const t = Math.max(0, Math.min(1, (remaining - acc) / d));
                if (t > 1e-4) out.push(lerp3(a, b, t));
                trimmed = true;
                break;
              }
              acc += d;
              out.push(b);
            }
            if (out.length >= 2) {
              edges.push(
                out.length === 2
                  ? this.smlib.Line(out[0]!, out[1]!)
                  : this.smlib.Spline(...out, { closed: trimmed ? false : isClosedSpline }),
              );
            }
            remaining = trimmed ? 0 : remaining - acc;
          } else {
            edges.push(
              pts.length === 2
                ? this.smlib.Line(pts[0]!, pts[1]!)
                : this.smlib.Spline(...pts, { closed: isClosedSpline }),
            );
          }
        }
      } else if (seg.kind === 'polyline') {
        if (seg.points.length >= 2) {
          if (seg.points.length === 2) {
            edges.push(this.smlib.Line(seg.points[0], seg.points[1]));
          } else if (effectiveSegments.length === 1) {
            wireOverride = this.smlib.Polyline(...seg.points, { close: Boolean(seg.closed) });
          } else {
            for (let i = 1; i < seg.points.length; i += 1) {
              edges.push(this.smlib.Line(seg.points[i - 1], seg.points[i]));
            }
          }
        }
      }
    }

    const pathObj = wireOverride ?? (edges.length === 1 ? edges[0] : new this.smlib.Wire(edges));
    if (!pathObj) throw new Error('Sweep path has no valid geometry.');

    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const [u, v] of profileUv) {
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    // Build the profile on its actual 3D plane when known so it keeps its exact position
    // and orientation relative to the path; fall back to centered XY for legacy callers without a frame.
    let profileSketch: ReturnType<typeof buildRegionWithHoles>;
    if (profileFrame) {
      const hostPlane = new this.smlib.Plane(profileFrame.origin, profileFrame.x, profileFrame.normal);
      profileSketch = buildRegionWithHoles(this.smlib, hostPlane, profileUv, profileHoles);
    } else {
      const cu = Number.isFinite(minU) ? (minU + maxU) * 0.5 : 0;
      const cv = Number.isFinite(minV) ? (minV + maxV) * 0.5 : 0;
      const centeredUv: [number, number][] = profileUv.map(([u, v]) => [u - cu, v - cv]);
      const centeredHoles: [number, number][][] = profileHoles.map((hole) =>
        hole.map(([u, v]) => [u - cu, v - cv]),
      );
      profileSketch = buildRegionWithHoles(this.smlib, this.smlib.Plane.XY, centeredUv, centeredHoles);
    }

    const twist = Number.isFinite(twistDeg) ? twistDeg : 0;
    const taper = Number.isFinite(taperDeg) ? Math.max(-60, Math.min(60, taperDeg)) : 0;
    const profR = Math.max(0.5, Math.max(maxU - minU, maxV - minV) * 0.5);
    const sweptLen = Number((pathObj as { length?: number }).length) || totalLen || 10;
    const endScale =
      Math.abs(taper) > 1e-4
        ? Math.max(0.05, 1 + (sweptLen * Math.tan((taper * Math.PI) / 180)) / profR)
        : 1;
    const sweepOpts: { twist?: number; scale?: [number, number]; anchor?: [number, number, number] } = {};
    if (anchorPt) sweepOpts.anchor = anchorPt;
    if (Math.abs(twist) > 1e-4) sweepOpts.twist = twist;
    if (Math.abs(endScale - 1) > 1e-4) sweepOpts.scale = [1, endScale];
    const hasOpts = Object.keys(sweepOpts).length > 0;

    let part: SmlibPart;
    const pathIsClosed = Boolean(
      (pathObj as { isClosed?: boolean }).isClosed ||
      (effectiveSegments.length === 1 &&
        ((effectiveSegments[0]?.kind === 'spline' && effectiveSegments[0].closed) ||
          effectiveSegments[0]?.kind === 'circle')),
    );
    const trySingleCurveSweep = (targetPath: typeof pathObj, isClosed = pathIsClosed): SmlibPart => {
      try {
        return this.smlib!.sweep(profileSketch, targetPath, hasOpts ? sweepOpts : undefined);
      } catch (err) {
        if (Math.abs(twist) <= 1e-4) {
          try {
            return this.smlib!.sweep(profileSketch, targetPath, { ...sweepOpts, up: [0, 0, 1] });
          } catch {
            // Never apply non-zero twist to a closed loop (it breaks start/end closure!)
            if (!isClosed) {
              try {
                return this.smlib!.sweep(profileSketch, targetPath, { ...sweepOpts, twist: 0.01 });
              } catch {
                // fall through
              }
            }
          }
        }
        throw err;
      }
    };

    try {
      // On multi-edge Wires (e.g. Line + Spline + Line), try primary sweep once; if SMLib's
      // wire-junction closure fails, skip slow redundant retries on the broken Wire and go
      // straight to a compact unified Spline (<= ~20 points) so sweep + downstream Join stay fast!
      part =
        edges.length > 1
          ? this.smlib.sweep(profileSketch, pathObj, hasOpts ? sweepOpts : undefined)
          : trySingleCurveSweep(pathObj, pathIsClosed);
    } catch (primaryErr) {
      if (edges.length > 1) {
        try {
          const sampled: [number, number, number][] = [];
          const pushPt = (p: [number, number, number]) => {
            if (sampled.length === 0 || dist3(sampled[sampled.length - 1]!, p) > 0.5) {
              sampled.push(p);
            }
          };
          for (let ei = 0; ei < edges.length; ei += 1) {
            const edge = edges[ei]!;
            const seg = effectiveSegments[ei];
            const isStraight = seg?.kind === 'line';
            const len = Number(edge.length) || 1;
            const steps = isStraight
              ? len > 30
                ? 2
                : 1
              : Math.max(6, Math.min(12, Math.ceil(len / 12)));
            for (let k = 0; k <= steps; k += 1) {
              const pt = edge.pointAt(k / steps);
              pushPt([pt.x, pt.y, pt.z]);
            }
          }
          const isClosedLoop = sampled.length > 3 && dist3(sampled[0]!, sampled[sampled.length - 1]!) < 0.5;
          if (isClosedLoop) sampled.pop();
          if (sampled.length >= 3) {
            const unified = this.smlib.Spline(...sampled, { closed: isClosedLoop });
            part = trySingleCurveSweep(unified, isClosedLoop);
          } else {
            throw primaryErr;
          }
        } catch {
          part = trySingleCurveSweep(pathObj, pathIsClosed);
        }
      } else if (pathIsClosed && edges.length === 1) {
        // Closed single-edge spline/curve that fails analytical closed sweep (e.g. concave dimple):
        // split into two open spline halves with tiny overlap at both ends, sweep each open half,
        // and fuse them into a clean closed solid!
        try {
          const closedEdge = edges[0]!;
          const sampleHalf = (t0: number, t1: number, steps = 14): [number, number, number][] => {
            const pts: [number, number, number][] = [];
            for (let k = 0; k <= steps; k += 1) {
              const rawT = t0 + (t1 - t0) * (k / steps);
              const t = ((rawT % 1) + 1) % 1;
              const p = closedEdge.pointAt(t);
              pts.push([p.x, p.y, p.z]);
            }
            return pts;
          };
          const halfA = this.smlib.Spline(...sampleHalf(0, 0.52), { closed: false });
          const halfB = this.smlib.Spline(...sampleHalf(0.48, 1.02), { closed: false });
          const partA = trySingleCurveSweep(halfA, false);
          const partB = trySingleCurveSweep(halfB, false);
          part = partA.fuse(partB);
        } catch {
          throw primaryErr;
        }
      } else {
        throw primaryErr;
      }
    }

    const faces = [...part.faces()];
    faces.forEach((face, idx) => {
      part = part.named(makeFaceName(featureId, `sweep.${idx}`), { faces: [face] });
    });

    return { part, shape: asShape(part), nameTable: indexPart(part) };
  }

  /**
   * Hollow a solid. Walls grow inward. No openings leaves a closed hollow.
   * Sharp corners keep a constant wall; if the kernel refuses that, the default corners are used.
   */
  public scaleSolid(
    shape: ShapeHandle,
    factor: number | [number, number, number],
    anchor: 'center' | 'origin' | [number, number, number],
  ): { shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const part = asPart(shape);
    const center: [number, number, number] =
      anchor === 'origin'
        ? [0, 0, 0]
        : anchor === 'center'
          ? (() => {
              const bb = part.bbox();
              return [
                (bb.min.x + bb.max.x) * 0.5,
                (bb.min.y + bb.max.y) * 0.5,
                (bb.min.z + bb.max.z) * 0.5,
              ];
            })()
          : anchor;
    if (typeof factor === 'number') {
      if (!Number.isFinite(factor) || factor <= 1e-4) {
        throw new Error('Scale factor must be greater than zero.');
      }
    } else {
      const [sx, sy, sz] = factor;
      if (
        !Number.isFinite(sx) ||
        !Number.isFinite(sy) ||
        !Number.isFinite(sz) ||
        sx <= 1e-4 ||
        sy <= 1e-4 ||
        sz <= 1e-4
      ) {
        throw new Error('Scale X, Y, and Z factors must all be greater than zero.');
      }
    }
    const scaled = part.scale(factor, center);
    if (!scaled.isValid()) {
      throw new Error('Scale produced an invalid solid.');
    }
    return { shape: asShape(scaled), nameTable: indexPart(scaled) };
  }

  public shellSolid(
    shape: ShapeHandle,
    thickness: number,
    openingNames: string[],
    featureId?: string,
    options?: { straight?: boolean; angle?: number },
  ): { shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (!(thickness > 0)) throw new Error('Shell thickness must be greater than zero.');
    const part = asPart(shape);
    const openings: Face[] = [];
    for (const name of openingNames) {
      const face = [...part.faces()].find((item) => item.name === name);
      if (!face) throw new Error(`Shell could not find face '${name}'.`);
      openings.push(face);
    }

    if (options?.straight && openings.length > 0) {
      const limitDeg = Math.max(0, Math.min(90, Number(options.angle ?? 0) || 0));

      // Corner Limit = 0°: pure straight-down pocket directly below each picked planar face.
      if (limitDeg <= 0.5) {
        const bb = part.bbox();
        const diag =
          Math.hypot(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z) +
          thickness +
          10;
        let current: SmlibPart = part;
        for (const face of openings) {
          if (!face.isPlanar) {
            throw new Error('Straight-down shell requires planar faces.');
          }
          const n = face.normalAt();
          const sketch = face.toSketch();
          let inset;
          try {
            inset = sketch.offset(-thickness, { corners: 'sharp' });
          } catch {
            inset = sketch.offset(-thickness, { corners: 'round' });
          }
          const lift = thickness + 1;
          const prism = inset
            .moved(this.smlib.Pos(n.x * lift, n.y * lift, n.z * lift))
            .extrude(diag + lift, { direction: [-n.x, -n.y, -n.z] });
          const shiftedPart = part.moved(
            this.smlib.Pos(n.x * thickness, n.y * thickness, n.z * thickness),
          );
          const cutter = prism.intersect(shiftedPart);
          current = current.cut(cutter);
        }
        const named = featureId ? nameOwnedFaces(current, featureId, 'wall') : current;
        return { shape: asShape(named), nameTable: indexPart(named) };
      }

      // Corner Limit > 0° (e.g. 45°): follow smooth curves & gentle turns up to `limitDeg`,
      // and stop at sharp concave protrusions (e.g. 90° side pipes or wings) above `limitDeg`.
      const openAll: FacesLike =
        openings.length === 1 ? openings[0]! : (openings as unknown as FacesLike);
      let fullShelled: SmlibPart;
      try {
        fullShelled = this.smlib.shell(part, thickness, openAll, { corners: 'sharp' });
      } catch {
        fullShelled = this.smlib.shell(part, thickness, openAll);
      }

      const allFaces = [...part.faces()];
      const faceKey = (f: Face) => {
        const c = f.center();
        return `${Math.round(c.x * 100)},${Math.round(c.y * 100)},${Math.round(c.z * 100)},${Math.round(f.area * 10)}`;
      };
      const keyToIdx = new Map<string, number>();
      allFaces.forEach((f, idx) => keyToIdx.set(faceKey(f), idx));

      const adj: Array<Array<{ to: number; edge: ReturnType<SmlibPart['edges']>[number] }>> =
        allFaces.map(() => []);
      const concaveEdges: Array<{
        a: number;
        b: number;
        edge: ReturnType<SmlibPart['edges']>[number];
        turnDeg: number;
      }> = [];

      for (const edge of part.edges()) {
        if (edge.isSeam) continue;
        const ef = [...edge.faces()];
        if (ef.length !== 2) continue;
        const ia = keyToIdx.get(faceKey(ef[0]!));
        const ib = keyToIdx.get(faceKey(ef[1]!));
        if (ia === undefined || ib === undefined || ia === ib) continue;
        adj[ia]!.push({ to: ib, edge });
        adj[ib]!.push({ to: ia, edge });
        if (edge.convexity === 'concave') {
          let turnDeg = 0;
          try {
            turnDeg = Math.max(0, edge.dihedralAngle - 180);
          } catch {
            turnDeg = 0;
          }
          if (turnDeg > limitDeg) {
            concaveEdges.push({ a: ia, b: ib, edge, turnDeg });
          }
        }
      }

      if (concaveEdges.length === 0) {
        const named = featureId ? nameOwnedFaces(fullShelled, featureId, 'wall') : fullShelled;
        return { shape: asShape(named), nameTable: indexPart(named) };
      }

      // BFS from picked opening faces to determine which side of each sharp concave edge
      // belongs to the main body (smaller distance) vs the protruding branch (larger distance).
      const dist = new Array<number>(allFaces.length).fill(Infinity);
      const queue: number[] = [];
      for (const f of openings) {
        const idx = keyToIdx.get(faceKey(f));
        if (idx !== undefined && dist[idx] === Infinity) {
          dist[idx] = 0;
          queue.push(idx);
        }
      }
      for (let head = 0; head < queue.length; head += 1) {
        const u = queue[head]!;
        for (const { to } of adj[u]!) {
          if (dist[to]! > dist[u]! + 1) {
            dist[to] = dist[u]! + 1;
            queue.push(to);
          }
        }
      }

      let cavity = part.cut(fullShelled);
      const appliedPlanes: Array<{ n: [number, number, number]; d: number }> = [];
      for (const { a, b, edge } of concaveEdges) {
        const mainIdx = (dist[a] ?? Infinity) <= (dist[b] ?? Infinity) ? a : b;
        const mainFace = allFaces[mainIdx]!;
        // Average the main face's outward normal along the edge so curved junctions (e.g. sphere+pipe)
        // produce a clean axial cut plane sealing off the protrusion.
        const samples = [0.15, 0.4, 0.65, 0.85];
        let nx = 0;
        let ny = 0;
        let nz = 0;
        const pts: Array<{ x: number; y: number; z: number }> = [];
        for (const t of samples) {
          try {
            const pt = edge.pointAt(t);
            const fn = mainFace.normalAt(pt);
            pts.push(pt);
            nx += fn.x;
            ny += fn.y;
            nz += fn.z;
          } catch {
            /* skip degenerate sample */
          }
        }
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen < 1e-6 || pts.length === 0) continue;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
        // Anchor the plane at the innermost point along the junction, then shift inward by `thickness`.
        let minProj = Infinity;
        let anchor = pts[0]!;
        for (const pt of pts) {
          const proj = pt.x * nx + pt.y * ny + pt.z * nz;
          if (proj < minProj) {
            minProj = proj;
            anchor = pt;
          }
        }
        const cutD = minProj - thickness;
        const dup = appliedPlanes.some(
          (pl) =>
            pl.n[0] * nx + pl.n[1] * ny + pl.n[2] * nz > 0.995 &&
            Math.abs(pl.d - cutD) < 0.1,
        );
        if (dup) continue;
        appliedPlanes.push({ n: [nx, ny, nz], d: cutD });
        const cutOrigin: [number, number, number] = [
          anchor.x - nx * thickness,
          anchor.y - ny * thickness,
          anchor.z - nz * thickness,
        ];
        try {
          const cutPlane = new this.smlib.Plane(cutOrigin, null, [nx, ny, nz]);
          cavity = cavity.split(cutPlane, 'below');
        } catch {
          /* plane did not intersect cavity */
        }
      }

      const trimmed = part.cut(cavity);
      const named = featureId ? nameOwnedFaces(trimmed, featureId, 'wall') : trimmed;
      return { shape: asShape(named), nameTable: indexPart(named) };
    }

    const open: FacesLike | null = openings.length === 0 ? null : openings.length === 1 ? openings[0] : (openings as unknown as FacesLike);
    let shelled: SmlibPart;
    try {
      shelled = this.smlib.shell(part, thickness, open, { corners: 'sharp' });
    } catch (sharpError) {
      try {
        shelled = this.smlib.shell(part, thickness, open);
      } catch (fallbackError) {
        // A body that already has a void makes the kernel reject a hollow it did build:
        // the offset-volume check assumes a solid with no cavity. The wall is the part
        // minus that same inward offset, which keeps the old void and adds the cavity.
        const skinned = openings.length === 0 ? shellClosedFromOffset(part, thickness) : null;
        if (!skinned) throw openings.length === 0 ? fallbackError : sharpError;
        shelled = skinned;
      }
    }
    const named = featureId ? nameOwnedFaces(shelled, featureId, 'wall') : shelled;
    return { shape: asShape(named), nameTable: indexPart(named) };
  }

  public draftSolid(
    shape: ShapeHandle,
    spec: {
      draftType: 'fixedPlane' | 'partingLine';
      faceNames: string[];
      faceTargets?: { faceName: string; origin: [number, number, number]; normal: [number, number, number] }[];
      neutralOrigin: [number, number, number];
      pullDirection: [number, number, number];
      angleDeg: number;
      angle2Deg?: number;
      direction: 'oneSide' | 'twoSides' | 'symmetric';
      angleMode: 'relative' | 'absolute';
      tangentChain: boolean;
      partingLineType?: 'move' | 'fixed';
      fixedEdgeNames?: string[];
      featureId?: string;
    },
  ): { shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const part = asPart(shape);
    const dLen = Math.hypot(spec.pullDirection[0], spec.pullDirection[1], spec.pullDirection[2]);
    if (dLen < 1e-8) throw new Error('Draft pull direction cannot be zero.');
    const d: [number, number, number] = [
      spec.pullDirection[0] / dLen,
      spec.pullDirection[1] / dLen,
      spec.pullDirection[2] / dLen,
    ];
    const negD: [number, number, number] = [-d[0], -d[1], -d[2]];

    const allFaces = [...part.faces()];
    const seedFaces: Face[] = [];
    const pickBestFaceForTarget = (target: {
      faceName: string;
      origin: [number, number, number];
      normal: [number, number, number];
    }): Face | null => {
      const tLen = Math.hypot(target.normal[0], target.normal[1], target.normal[2]) || 1;
      const tn: [number, number, number] = [
        target.normal[0] / tLen,
        target.normal[1] / tLen,
        target.normal[2] / tLen,
      ];
      const namedMatches = target.faceName
        ? allFaces.filter((item) => item.name === target.faceName)
        : [];
      const pool = namedMatches.length > 0 ? namedMatches : allFaces;
      let best: Face | null = null;
      let bestScore = Infinity;
      for (const candidate of pool) {
        let dist = Infinity;
        try {
          dist = candidate.distanceTo(target.origin);
        } catch {
          try {
            const c = candidate.center();
            dist = Math.hypot(c.x - target.origin[0], c.y - target.origin[1], c.z - target.origin[2]);
          } catch {
            continue;
          }
        }
        let nPenalty = 0;
        try {
          const fn = candidate.normalAt(target.origin);
          const fl = Math.hypot(fn.x, fn.y, fn.z);
          if (fl > 1e-8) {
            const dot = (fn.x * tn[0] + fn.y * tn[1] + fn.z * tn[2]) / fl;
            if (dot < 0.7) nPenalty = 1000;
            else nPenalty = (1 - dot) * 10;
          }
        } catch {
          // ignore
        }
        const score = dist * 100 + nPenalty;
        if (score < bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      return best;
    };

    if (spec.faceTargets && spec.faceTargets.length > 0) {
      for (const target of spec.faceTargets) {
        const face = pickBestFaceForTarget(target);
        if (!face) throw new Error(`Draft could not find face '${target.faceName || 'unnamed'}'.`);
        try {
          const fn = face.normalAt();
          const fl = Math.hypot(fn.x, fn.y, fn.z);
          if (fl > 1e-8 && Math.abs((fn.x * d[0] + fn.y * d[1] + fn.z * d[2]) / fl) > 0.985) {
            continue;
          }
        } catch {
          // Non-planar or degenerate normal check — let kernel decide.
        }
        if (!seedFaces.includes(face)) seedFaces.push(face);
      }
    } else {
      for (const name of spec.faceNames) {
        const face = allFaces.find((item) => item.name === name);
        if (!face) throw new Error(`Draft could not find face '${name}'.`);
        try {
          const fn = face.normalAt();
          const fl = Math.hypot(fn.x, fn.y, fn.z);
          if (fl > 1e-8 && Math.abs((fn.x * d[0] + fn.y * d[1] + fn.z * d[2]) / fl) > 0.985) {
            continue;
          }
        } catch {
          // Non-planar or degenerate normal check — let kernel decide.
        }
        if (!seedFaces.includes(face)) seedFaces.push(face);
      }
    }
    if (seedFaces.length === 0) {
      throw new Error('Select side faces that are not parallel to the pull plane.');
    }

    // Expand G1-tangent adjacent faces when Tangent Chain is enabled.
    const selectedFaces: Face[] = seedFaces.slice();
    if (spec.tangentChain && allFaces.length > selectedFaces.length) {
      const edgeKey = (e: Edge) => {
        const c = e.center();
        return `${c.x.toFixed(2)},${c.y.toFixed(2)},${c.z.toFixed(2)}|${e.length.toFixed(2)}`;
      };
      const edgeToFaces = new Map<string, { face: Face; mid: [number, number, number] }[]>();
      for (const f of allFaces) {
        for (const e of f.edges()) {
          const k = edgeKey(e);
          const c = e.center();
          let list = edgeToFaces.get(k);
          if (!list) {
            list = [];
            edgeToFaces.set(k, list);
          }
          list.push({ face: f, mid: [c.x, c.y, c.z] });
        }
      }
      const faceNormAt = (f: Face, pt?: [number, number, number]): [number, number, number] | null => {
        try {
          const n = pt ? f.normalAt(pt) : f.normalAt();
          const l = Math.hypot(n.x, n.y, n.z);
          return l > 1e-8 ? [n.x / l, n.y / l, n.z / l] : null;
        } catch {
          try {
            const n = f.normalAt();
            const l = Math.hypot(n.x, n.y, n.z);
            return l > 1e-8 ? [n.x / l, n.y / l, n.z / l] : null;
          } catch {
            return null;
          }
        }
      };
      const queue = seedFaces.slice();
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const e of cur.edges()) {
          const peers = edgeToFaces.get(edgeKey(e));
          if (!peers) continue;
          for (const peer of peers) {
            if (peer.face === cur || selectedFaces.includes(peer.face)) continue;
            const n1 = faceNormAt(cur, peer.mid);
            const n2 = faceNormAt(peer.face, peer.mid);
            if (!n1 || !n2) continue;
            const dot = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2];
            const pullDot = Math.abs(n2[0] * d[0] + n2[1] * d[1] + n2[2] * d[2]);
            if (dot > 0.994 && pullDot < 0.96) {
              selectedFaces.push(peer.face);
              queue.push(peer.face);
            }
          }
        }
      }
    }

    // Determine effective neutral plane origin (anchored on fixed edges when provided).
    let neutralOrigin: [number, number, number] = [
      spec.neutralOrigin[0],
      spec.neutralOrigin[1],
      spec.neutralOrigin[2],
    ];
    if (spec.draftType === 'partingLine' && spec.fixedEdgeNames && spec.fixedEdgeNames.length > 0) {
      const partNames = indexPart(part);
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let count = 0;
      for (const eName of spec.fixedEdgeNames) {
        const entry = partNames.edges.get(eName);
        if (entry?.signature?.centroid) {
          sx += entry.signature.centroid[0];
          sy += entry.signature.centroid[1];
          sz += entry.signature.centroid[2];
          count += 1;
        }
      }
      if (count > 0) {
        neutralOrigin = [sx / count, sy / count, sz / count];
      }
    }

    const faceCurrentAngleDeg = (f: Face, pullAxis: [number, number, number]): number => {
      try {
        const n = f.normalAt();
        const l = Math.hypot(n.x, n.y, n.z);
        if (l < 1e-8) return 0;
        const dot = Math.max(-1, Math.min(1, (n.x * pullAxis[0] + n.y * pullAxis[1] + n.z * pullAxis[2]) / l));
        return (Math.asin(dot) * 180) / Math.PI;
      } catch {
        return 0;
      }
    };

    const makePlane = (origin: [number, number, number], axis: [number, number, number]) => {
      const ref: [number, number, number] = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const xx = ref[1] * axis[2] - ref[2] * axis[1];
      const xy = ref[2] * axis[0] - ref[0] * axis[2];
      const xz = ref[0] * axis[1] - ref[1] * axis[0];
      const l = Math.hypot(xx, xy, xz) || 1;
      return new this.smlib!.Plane(origin, [xx / l, xy / l, xz / l], axis);
    };

    const tryInwardPlanarSplitFallback = (
      targetPart: SmlibPart,
      targetFaces: Face[],
      deg: number,
      origin: [number, number, number],
      axis: [number, number, number],
    ): SmlibPart | null => {
      if (targetFaces.length === 0) return null;
      const cutSpecs: {
        cutPlane: ReturnType<typeof makePlane>;
        faceOrigin: [number, number, number];
        faceNormal: [number, number, number];
        uAxis: [number, number, number];
        uMin: number;
        uMax: number;
      }[] = [];
      let sumHC = 0;
      for (const f of targetFaces) {
        if (!f.isPlanar) return null;
        const c = f.center();
        const n = f.normalAt();
        const nLen = Math.hypot(n.x, n.y, n.z);
        if (nLen < 1e-8) return null;
        const nx = n.x / nLen;
        const ny = n.y / nLen;
        const nz = n.z / nLen;
        const nDotD = nx * axis[0] + ny * axis[1] + nz * axis[2];
        const rx = nx - nDotD * axis[0];
        const ry = ny - nDotD * axis[1];
        const rz = nz - nDotD * axis[2];
        const rLen = Math.hypot(rx, ry, rz);
        if (rLen < 1e-4) return null;
        const ux = rx / rLen;
        const uy = ry / rLen;
        const uz = rz / rLen;
        const curRad = Math.atan2(nDotD, rLen);
        const targetRad =
          spec.draftType === 'fixedPlane' && spec.angleMode === 'absolute'
            ? (deg * Math.PI) / 180
            : curRad + (deg * Math.PI) / 180;
        const deltaRad = targetRad - curRad;
        if (Math.abs(deltaRad) < 1e-5) continue;
        if (Math.abs(targetRad) >= (89.9 * Math.PI) / 180) return null;
        const hC = (c.x - origin[0]) * axis[0] + (c.y - origin[1]) * axis[1] + (c.z - origin[2]) * axis[2];
        // Only valid as a half-space cut when tilting inward on the face's side of the neutral plane.
        if (hC * deltaRad <= 1e-6) return null;
        sumHC += hC;
        const s = hC * Math.tan(curRad);
        const hingeOrigin: [number, number, number] = [
          c.x - hC * axis[0] + s * ux,
          c.y - hC * axis[1] + s * uy,
          c.z - hC * axis[2] + s * uz,
        ];
        const cosT = Math.cos(targetRad);
        const sinT = Math.sin(targetRad);
        const tiltedNormal: [number, number, number] = [
          ux * cosT + axis[0] * sinT,
          uy * cosT + axis[1] * sinT,
          uz * cosT + axis[2] * sinT,
        ];
        // Lateral axis perpendicular to pull axis & face radial direction.
        const lx = axis[1] * uz - axis[2] * uy;
        const ly = axis[2] * ux - axis[0] * uz;
        const lz = axis[0] * uy - axis[1] * ux;
        const lLen = Math.hypot(lx, ly, lz) || 1;
        const uAxis: [number, number, number] = [lx / lLen, ly / lLen, lz / lLen];
        const fbb = f.bbox();
        let uMin = Infinity;
        let uMax = -Infinity;
        for (const x of [fbb.min.x, fbb.max.x]) {
          for (const y of [fbb.min.y, fbb.max.y]) {
            for (const z of [fbb.min.z, fbb.max.z]) {
              const u = (x - c.x) * uAxis[0] + (y - c.y) * uAxis[1] + (z - c.z) * uAxis[2];
              if (u < uMin) uMin = u;
              if (u > uMax) uMax = u;
            }
          }
        }
        cutSpecs.push({
          cutPlane: makePlane(hingeOrigin, tiltedNormal),
          faceOrigin: [c.x, c.y, c.z],
          faceNormal: [nx, ny, nz],
          uAxis,
          uMin,
          uMax,
        });
      }
      if (cutSpecs.length === 0) return targetPart;

      const applyBoundedCut = (partIn: SmlibPart, cs: (typeof cutSpecs)[number]): SmlibPart => {
        const untouched: SmlibPart[] = [];
        let active = partIn;
        const pbb = active.bbox();
        let maxFd = -Infinity;
        for (const x of [pbb.min.x, pbb.max.x]) {
          for (const y of [pbb.min.y, pbb.max.y]) {
            for (const z of [pbb.min.z, pbb.max.z]) {
              const fd =
                (x - cs.faceOrigin[0]) * cs.faceNormal[0] +
                (y - cs.faceOrigin[1]) * cs.faceNormal[1] +
                (z - cs.faceOrigin[2]) * cs.faceNormal[2];
              if (fd > maxFd) maxFd = fd;
            }
          }
        }
        if (maxFd > 0.1) {
          try {
            const pair = active.split(makePlane(cs.faceOrigin, cs.faceNormal), 'both');
            if (Array.isArray(pair) && pair.length === 2 && pair[0] && pair[1]) {
              untouched.push(pair[0]);
              active = pair[1];
            }
          } catch {
            // Fall through if plane doesn't split active cleanly.
          }
        }
        const abb = active.bbox();
        let minU = Infinity;
        let maxU = -Infinity;
        for (const x of [abb.min.x, abb.max.x]) {
          for (const y of [abb.min.y, abb.max.y]) {
            for (const z of [abb.min.z, abb.max.z]) {
              const u =
                (x - cs.faceOrigin[0]) * cs.uAxis[0] +
                (y - cs.faceOrigin[1]) * cs.uAxis[1] +
                (z - cs.faceOrigin[2]) * cs.uAxis[2];
              if (u < minU) minU = u;
              if (u > maxU) maxU = u;
            }
          }
        }
        if (minU < cs.uMin - 0.1) {
          try {
            const leftOrg: [number, number, number] = [
              cs.faceOrigin[0] + cs.uAxis[0] * cs.uMin,
              cs.faceOrigin[1] + cs.uAxis[1] * cs.uMin,
              cs.faceOrigin[2] + cs.uAxis[2] * cs.uMin,
            ];
            const pair = active.split(makePlane(leftOrg, cs.uAxis), 'both');
            if (Array.isArray(pair) && pair.length === 2 && pair[0] && pair[1]) {
              active = pair[0];
              untouched.push(pair[1]);
            }
          } catch {
            // Ignore if lateral plane misses.
          }
        }
        if (maxU > cs.uMax + 0.1) {
          try {
            const rightOrg: [number, number, number] = [
              cs.faceOrigin[0] + cs.uAxis[0] * cs.uMax,
              cs.faceOrigin[1] + cs.uAxis[1] * cs.uMax,
              cs.faceOrigin[2] + cs.uAxis[2] * cs.uMax,
            ];
            const pair = active.split(makePlane(rightOrg, cs.uAxis), 'both');
            if (Array.isArray(pair) && pair.length === 2 && pair[0] && pair[1]) {
              untouched.push(pair[0]);
              active = pair[1];
            }
          } catch {
            // Ignore if lateral plane misses.
          }
        }
        active = active.split(cs.cutPlane, 'below');
        for (const uPart of untouched) {
          active = active.fuse(uPart);
        }
        return active;
      };

      try {
        // Check whether targetPart extends past the neutral plane on the opposite side of the drafted faces
        // (e.g. a bottom step/flange below the pull plane when drafting an upper wall).
        const bb = targetPart.bbox();
        let partMinH = Infinity;
        let partMaxH = -Infinity;
        for (const x of [bb.min.x, bb.max.x]) {
          for (const y of [bb.min.y, bb.max.y]) {
            for (const z of [bb.min.z, bb.max.z]) {
              const h = (x - origin[0]) * axis[0] + (y - origin[1]) * axis[1] + (z - origin[2]) * axis[2];
              if (h < partMinH) partMinH = h;
              if (h > partMaxH) partMaxH = h;
            }
          }
        }
        const activeOnPos = sumHC >= 0;
        const hasOppositeSolid = activeOnPos ? partMinH < -1e-2 : partMaxH > 1e-2;
        let cur: SmlibPart;
        if (hasOppositeSolid) {
          const neutralPlane = makePlane(origin, axis);
          const pair = targetPart.split(neutralPlane, 'both');
          if (Array.isArray(pair) && pair.length === 2 && pair[0] && pair[1]) {
            let activeHalf = activeOnPos ? pair[0] : pair[1];
            const untouchedHalf = activeOnPos ? pair[1] : pair[0];
            for (const cs of cutSpecs) {
              activeHalf = applyBoundedCut(activeHalf, cs);
            }
            cur = activeHalf.fuse(untouchedHalf);
          } else {
            cur = targetPart;
            for (const cs of cutSpecs) {
              cur = applyBoundedCut(cur, cs);
            }
          }
        } else {
          cur = targetPart;
          for (const cs of cutSpecs) {
            cur = applyBoundedCut(cur, cs);
          }
        }
        if (cur.volume > 1e-4 && cur.volume < targetPart.volume - 1e-4) {
          return cur;
        }
      } catch {
        return null;
      }
      return null;
    };

    const applyDraftPass = (
      targetPart: SmlibPart,
      targetFaces: Face[],
      deg: number,
      origin: [number, number, number],
      axis: [number, number, number],
    ): SmlibPart => {
      if (targetFaces.length === 0) return targetPart;
      const plane = makePlane(origin, axis);
      try {
        if (spec.draftType === 'fixedPlane' && spec.angleMode === 'absolute') {
          // Group faces by required delta angle so absolute angle works on already-tapered faces.
          let currentPart = targetPart;
          const groups = new Map<string, { delta: number; names: string[] }>();
          for (const f of targetFaces) {
            const fname = f.name;
            if (!fname) continue;
            const curDeg = faceCurrentAngleDeg(f, axis);
            const delta = deg - curDeg;
            if (Math.abs(delta) < 1e-3) continue;
            const key = delta.toFixed(3);
            const g = groups.get(key);
            if (g) g.names.push(fname);
            else groups.set(key, { delta, names: [fname] });
          }
          for (const { delta, names } of groups.values()) {
            const liveFaces = [...currentPart.faces()].filter((f) => f.name != null && names.includes(f.name));
            if (liveFaces.length === 0) continue;
            const like: FacesLike = liveFaces.length === 1 ? liveFaces[0] : (liveFaces as unknown as FacesLike);
            currentPart = currentPart.draft(like, delta, plane);
          }
          return currentPart;
        }
        if (Math.abs(deg) < 1e-4) return targetPart;
        const like: FacesLike = targetFaces.length === 1 ? targetFaces[0] : (targetFaces as unknown as FacesLike);
        return targetPart.draft(like, deg, plane);
      } catch (draftErr) {
        const fallback = tryInwardPlanarSplitFallback(targetPart, targetFaces, deg, origin, axis);
        if (fallback) return fallback;
        throw draftErr;
      }
    };

    // Check whether any selected face crosses the neutral plane.
    const selectedCrossesPlane = selectedFaces.some((f) => {
      const bb = f.bbox();
      let minH = Infinity;
      let maxH = -Infinity;
      for (const x of [bb.min.x, bb.max.x]) {
        for (const y of [bb.min.y, bb.max.y]) {
          for (const z of [bb.min.z, bb.max.z]) {
            const h = (x - neutralOrigin[0]) * d[0] + (y - neutralOrigin[1]) * d[1] + (z - neutralOrigin[2]) * d[2];
            if (h < minH) minH = h;
            if (h > maxH) maxH = h;
          }
        }
      }
      return minH < -1e-2 && maxH > 1e-2;
    });

    // Signature helper to re-find corresponding faces on split halves.
    const origFaceSigs = selectedFaces.map((f) => {
      const c = f.center();
      const n = f.normalAt();
      const l = Math.hypot(n.x, n.y, n.z) || 1;
      return {
        name: f.name,
        center: [c.x, c.y, c.z] as [number, number, number],
        normal: [n.x / l, n.y / l, n.z / l] as [number, number, number],
      };
    });

    const matchFacesOnHalf = (half: SmlibPart): Face[] => {
      const halfFaces = [...half.faces()];
      const matched: Face[] = [];
      for (const hf of halfFaces) {
        if (origFaceSigs.some((s) => s.name && s.name === hf.name)) {
          matched.push(hf);
          continue;
        }
        const hc = hf.center();
        const hn = hf.normalAt();
        const hl = Math.hypot(hn.x, hn.y, hn.z) || 1;
        const hnx = hn.x / hl;
        const hny = hn.y / hl;
        const hnz = hn.z / hl;
        // Skip the newly created split cap face (its normal is parallel to pullDirection).
        if (Math.abs(hnx * d[0] + hny * d[1] + hnz * d[2]) > 0.995) continue;
        for (const sig of origFaceSigs) {
          const dot = hnx * sig.normal[0] + hny * sig.normal[1] + hnz * sig.normal[2];
          if (dot < 0.995) continue;
          const planeDist = Math.abs(
            (hc.x - sig.center[0]) * sig.normal[0] +
            (hc.y - sig.center[1]) * sig.normal[1] +
            (hc.z - sig.center[2]) * sig.normal[2],
          );
          if (planeDist < 0.05) {
            matched.push(hf);
            break;
          }
        }
      }
      return matched;
    };

    const deg1 = spec.angleDeg;
    const deg2 = spec.direction === 'symmetric' ? spec.angleDeg : (spec.angle2Deg ?? spec.angleDeg);
    const wantsSplit =
      selectedCrossesPlane &&
      (spec.direction === 'symmetric' ||
        spec.direction === 'twoSides' ||
        spec.draftType === 'partingLine');

    const runSplitAndFuse = (belowAngle: number, applyBelow: boolean): SmlibPart | null => {
      const cutPlane = makePlane(neutralOrigin, d);
      let splitHalves: [SmlibPart, SmlibPart] | null = null;
      try {
        const pair = part.split(cutPlane, 'both');
        if (Array.isArray(pair) && pair.length === 2 && pair[0] && pair[1]) {
          splitHalves = [pair[0], pair[1]];
        }
      } catch {
        splitHalves = null;
      }
      if (!splitHalves) return null;
      const [aboveHalf, belowHalf] = splitHalves;
      const aboveFaces = matchFacesOnHalf(aboveHalf);
      const belowFaces = matchFacesOnHalf(belowHalf);
      const draftedAbove =
        aboveFaces.length > 0 && (Math.abs(deg1) >= 1e-4 || spec.angleMode === 'absolute')
          ? applyDraftPass(aboveHalf, aboveFaces, deg1, neutralOrigin, d)
          : aboveHalf;
      const draftedBelow =
        applyBelow &&
        belowFaces.length > 0 &&
        (Math.abs(belowAngle) >= 1e-4 || spec.angleMode === 'absolute')
          ? applyDraftPass(belowHalf, belowFaces, belowAngle, neutralOrigin, negD)
          : belowHalf;
      return draftedAbove.fuse(draftedBelow);
    };

    let drafted: SmlibPart;
    if (wantsSplit) {
      const fused = runSplitAndFuse(deg2, spec.direction !== 'oneSide');
      drafted = fused ?? applyDraftPass(part, selectedFaces, deg1, neutralOrigin, d);
    } else if (selectedCrossesPlane) {
      // Fixed Plane One Side: pivot the entire face rigidly around the pull plane
      // (angles in on one side and juts out on the opposite side).
      try {
        drafted = applyDraftPass(part, selectedFaces, deg1, neutralOrigin, d);
      } catch (pivotErr) {
        const fused = runSplitAndFuse(-deg1, true);
        if (fused) {
          drafted = fused;
        } else {
          throw pivotErr;
        }
      }
    } else {
      drafted = applyDraftPass(part, selectedFaces, deg1, neutralOrigin, d);
    }

    const named = spec.featureId ? nameOwnedFaces(drafted, spec.featureId, 'draft') : drafted;
    return { shape: asShape(named), nameTable: indexPart(named) };
  }

  /** Center and outward normal of a named face, or null when the name is gone. */
  public faceFrame(shape: ShapeHandle, faceName: string): {
    center: [number, number, number];
    normal: [number, number, number];
  } | null {
    const face = [...asPart(shape).faces()].find((item) => item.name === faceName);
    if (!face) return null;
    const center = face.center();
    const normal = face.normalAt();
    const len = Math.hypot(normal.x, normal.y, normal.z);
    if (len < 1e-12) return null;
    return {
      center: [center.x, center.y, center.z],
      normal: [normal.x / len, normal.y / len, normal.z / len],
    };
  }

  /**
   * Cut a standard hole with Hole, CounterBoreHole, or CounterSinkHole.
   * The primitive points down −Z with its entry at the origin. It is turned onto
   * `inward` and moved to `origin`. A flush refusal is retried without changing the hole size.
   */
  public cutStandardHole(
    shape: ShapeHandle,
    spec: {
      origin: [number, number, number];
      inward: [number, number, number];
      spec: HoleToolSpec;
      featureId?: string;
      /** Start the cutter just above the face. Off by default for holes that start inside the material. */
      leadIn?: boolean;
      /** Optional 3D-print support-free teardrop roof oriented along the body's Print Up axis. */
      teardrop?: {
        mode: 'peak' | 'flat';
        /** Smooth arch peak factor in [0, 1]: 0 = original circle, 1 = full 45° point. */
        peak?: number;
        upAxis: [number, number, number];
        angleDeg: number;
        flatWidthMm: number;
      };
    },
  ): { shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const tool = spec.spec;
    if (!(tool.radius > 0) || !(tool.depth > 0)) throw new Error('Hole radius and depth must be greater than zero.');
    // Start a flat-ended drill a few microns above the face. A cutter that starts
    // exactly on the surface can leave a zero-thickness skin across the opening,
    // so the hole reads as an outline from the front even though it is open behind.
    // The lead-in is entirely outside the part: the hole's diameter and depth do
    // not change. A countersink already starts on a cone, so it needs no lead-in.
    const lead = spec.leadIn === false || tool.primitive === 'countersink' ? 0 : 0.01;
    const inward = unitInward(spec.inward);
    const entry: [number, number, number] = [
      spec.origin[0] - inward[0] * lead,
      spec.origin[1] - inward[1] * lead,
      spec.origin[2] - inward[2] * lead,
    ];
    const depth = tool.depth + lead;

    // Teardrop horizontal hole path: project the body's Print Up axis onto the hole's
    // cross-section plane. If the hole is nearly vertical (|up·inward| > 0.98) or peak <= 0.005,
    // fall back cleanly to a standard round hole.
    const tdPeak = spec.teardrop
      ? Math.max(0, Math.min(1, spec.teardrop.peak ?? 1))
      : 0;
    if (spec.teardrop && (spec.teardrop.mode === 'flat' || tdPeak > 0.005)) {
      const upRaw = spec.teardrop.upAxis;
      const uLen = Math.hypot(upRaw[0], upRaw[1], upRaw[2]) || 1;
      const ux = upRaw[0] / uLen;
      const uy = upRaw[1] / uLen;
      const uz = upRaw[2] / uLen;
      const dot = ux * inward[0] + uy * inward[1] + uz * inward[2];
      const px = ux - dot * inward[0];
      const py = uy - dot * inward[1];
      const pz = uz - dot * inward[2];
      const pLen = Math.hypot(px, py, pz);
      if (pLen > 0.15) {
        const up2D: [number, number, number] = [px / pLen, py / pLen, pz / pLen];
        // xDir = up2D × inward => normal × xDir = inward × (up2D × inward) = up2D (+Y is Print Up!)
        const rx = up2D[1] * inward[2] - up2D[2] * inward[1];
        const ry = up2D[2] * inward[0] - up2D[0] * inward[2];
        const rz = up2D[0] * inward[1] - up2D[1] * inward[0];
        const rLen = Math.hypot(rx, ry, rz) || 1;
        const xDir: [number, number, number] = [rx / rLen, ry / rLen, rz / rLen];
        const alpha = (Math.max(30, Math.min(60, spec.teardrop.angleDeg)) * Math.PI) / 180;
        const buildTeardropSolid = (radius: number, extrudeDepth: number): SmlibPart => {
          const sinA = Math.sin(alpha);
          const cosA = Math.cos(alpha);
          const tx = radius * sinA;
          const ty = radius * cosA;
          const midR = -alpha * 0.5;
          const midL = Math.PI + alpha * 0.5;
          const pTR: [number, number, number] = [tx, ty, 0];
          const pMidR: [number, number, number] = [radius * Math.cos(midR), radius * Math.sin(midR), 0];
          const pBot: [number, number, number] = [0, -radius, 0];
          const pMidL: [number, number, number] = [radius * Math.cos(midL), radius * Math.sin(midL), 0];
          const pTL: [number, number, number] = [-tx, ty, 0];
          const edges = [
            this.smlib!.ThreePointArc(pTR, pMidR, pBot),
            this.smlib!.ThreePointArc(pBot, pMidL, pTL),
          ];
          const yPeak = radius / cosA;
          if (spec.teardrop!.mode === 'flat') {
            const halfW = Math.min(Math.max(0.2, spec.teardrop!.flatWidthMm * 0.5), 0.7 * tx);
            const yFlat = (radius - halfW * sinA) / cosA;
            const pFL: [number, number, number] = [-halfW, yFlat, 0];
            const pFR: [number, number, number] = [halfW, yFlat, 0];
            edges.push(
              this.smlib!.Line(pTL, pFL),
              this.smlib!.Line(pFL, pFR),
              this.smlib!.Line(pFR, pTR),
            );
          } else if (tdPeak >= 0.995) {
            const pPeak: [number, number, number] = [0, yPeak, 0];
            edges.push(
              this.smlib!.Line(pTL, pPeak),
              this.smlib!.Line(pPeak, pTR),
            );
          } else {
            // Smooth all-curved G1-tangent conic arch from T_left through (0, yCrown) to T_right.
            // Rational quadratic Bezier with P0 = T_left, P1 = (0, yPeak), P2 = T_right and weight w:
            //   y(0.5) = (ty + w * yPeak) / (1 + w) = yCrown = radius + tdPeak * (yPeak - radius).
            const yCrown = radius + tdPeak * (yPeak - radius);
            const w = Math.max(cosA, (yCrown - ty) / Math.max(1e-6, yPeak - yCrown));
            const samples: [number, number, number][] = [];
            const steps = 12;
            for (let i = 0; i <= steps; i += 1) {
              const u = i / steps;
              const om = 1 - u;
              const b0 = om * om;
              const b1 = 2 * om * u * w;
              const b2 = u * u;
              const denom = b0 + b1 + b2;
              const sx = (b0 * -tx + b2 * tx) / denom;
              const sy = (b0 * ty + b1 * yPeak + b2 * ty) / denom;
              samples.push([sx, sy, 0]);
            }
            edges.push(this.smlib!.Spline(...samples, { closed: false }));
          }
          const plane = new this.smlib!.Plane(entry, xDir, inward);
          const wire = new this.smlib!.Wire(edges);
          return wire.toSketch().on(plane).extrude(extrudeDepth);
        };

        let cut = asPart(this.cutFlush(shape, asShape(buildTeardropSolid(tool.radius, depth))));
        if (tool.primitive === 'counterbore') {
          const headRadius = tool.counterBoreRadius ?? tool.radius;
          const headDepth = (tool.counterBoreDepth ?? tool.depth) + lead;
          if (!(headRadius > tool.radius)) throw new Error('Counterbore must be wider than the hole.');
          cut = asPart(this.cutFlush(asShape(cut), asShape(buildTeardropSolid(headRadius, headDepth))));
        } else if (tool.primitive === 'countersink') {
          const headRadius = tool.counterSinkRadius ?? tool.radius;
          if (!(headRadius > tool.radius)) throw new Error('Countersink must be wider than the hole.');
          const cskDrill = this.smlib.CounterSinkHole(tool.radius, headRadius, depth, tool.angle ?? 90);
          const placedCsk = placeDrill(this.smlib, cskDrill, entry, inward);
          cut = asPart(this.cutFlush(asShape(cut), asShape(placedCsk)));
        }
        const named = spec.featureId ? nameOwnedFaces(cut, spec.featureId, 'hole') : cut;
        return { shape: asShape(named), nameTable: indexPart(named) };
      }
    }

    let drill: SmlibPart;
    if (tool.primitive === 'counterbore') {
      const headRadius = tool.counterBoreRadius ?? tool.radius;
      const headDepth = (tool.counterBoreDepth ?? tool.depth) + lead;
      if (!(headRadius > tool.radius)) throw new Error('Counterbore must be wider than the hole.');
      drill = this.smlib.CounterBoreHole(tool.radius, headRadius, headDepth, Math.max(depth, headDepth));
    } else if (tool.primitive === 'countersink') {
      const headRadius = tool.counterSinkRadius ?? tool.radius;
      if (!(headRadius > tool.radius)) throw new Error('Countersink must be wider than the hole.');
      drill = this.smlib.CounterSinkHole(tool.radius, headRadius, depth, tool.angle ?? 90);
    } else {
      drill = this.smlib.Hole(tool.radius, depth);
    }
    const placed = placeDrill(this.smlib, drill, entry, inward);
    let cut = asPart(this.cutFlush(shape, asShape(placed)));
    if (tool.drillPointAngle && tool.drillPointAngle > 0 && tool.drillPointAngle < 180) {
      const pointHeight = tool.radius / Math.tan((tool.drillPointAngle * Math.PI) / 360);
      if (pointHeight > 1e-4) {
        const tip: [number, number, number] = [
          entry[0] + inward[0] * depth,
          entry[1] + inward[1] * depth,
          entry[2] + inward[2] * depth,
        ];
        // Wide end on the flat bottom of the hole, tip further along the drill.
        // Cone's top radius sits at +Z. Align max puts that end at the origin, and
        // placeDrill turns −Z (the zero-radius tip) onto the inward direction.
        const cone = this.smlib.Cone(0, tool.radius, pointHeight, { align: ['center', 'center', 'max'] });
        const pointed = placeDrill(this.smlib, cone, tip, inward);
        cut = asPart(this.cutFlush(asShape(cut), asShape(pointed)));
      }
    }
    const named = spec.featureId ? nameOwnedFaces(cut, spec.featureId, 'hole') : cut;
    return { shape: asShape(named), nameTable: indexPart(named) };
  }

  /**
   * Round only the edges whose two face names match `edgeNames`.
   * When the body has closed internal cavities (`voids`), filleting runs on the
   * healed outer shell and re-cuts the cavities so a round larger than the wall
   * thickness cleanly opens into the hollow interior instead of leaving an uncut
   * cavity shell protruding through the round.
   */
  public filletNamedEdges(
    part: SmlibPart | ShapeHandle,
    radius: number,
    edgeNames: string[],
    featureId?: string,
    options?: {
      filletType?: 'constant' | 'twoDistances' | 'chordLength' | 'variable';
      distance2?: number;
      swapped?: boolean[];
      radiusEnd?: number;
      continuity?: 'circular' | 'G2' | 'G3' | 'custom' | 'print';
      printFlip?: boolean;
      printAngle?: number;
      printUpAxis?: readonly [number, number, number];
      fullness?: number;
      skew?: number;
      cornerFlavor?: 'patch' | 'mitre' | 'setback';
      concentricWall?: boolean;
      concentricWallRef?: 'outer' | 'inner';
      propagate?: boolean;
      exactPreview?: boolean;
    },
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (edgeNames.length === 0) throw new Error('Fillet needs an edge name.');

    const solid = asPart(part);
    const resolved = resolveNamedEdgesCached(solid, edgeNames);
    const prepared = prepareClosedShellBlend(solid, resolved.map((r) => r.edge));
    const selected = prepared.workEdges ?? resolved.map((r) => r.edge);
    const sources = resolved.map((r) => r.source);

    const inPreviewRegen = fastIndexDepth > 0;
    const isTerminalPreview = inPreviewRegen && Boolean(featureId?.startsWith('preview_'));
    const useFastForgePreview = inPreviewRegen && !options?.exactPreview;
    const smlibPreview = this.smlib as typeof this.smlib & { setForgePreviewMode?: (enabled: boolean) => void };
    if (useFastForgePreview) smlibPreview.setForgePreviewMode?.(true);
    let filleted: SmlibPart;
    const previewT0 = inPreviewRegen ? performance.now() : 0;
    try {
      filleted = filletWithOverlapRetry(this.smlib, prepared.work, selected, radius, {
        ...options,
        previewFast: useFastForgePreview,
        isPreview: inPreviewRegen,
        cutOp: (target, tool) => asPart(this.cutFlush(asShape(target), asShape(tool))),
        fuseOp: (target, tool) => asPart(this.fuseSmooth(asShape(target), asShape(tool))),
      });
      if (
        !inPreviewRegen &&
        radius > 1e-4 &&
        (!options?.continuity || options.continuity === 'circular') &&
        (!options?.filletType || options.filletType === 'constant') &&
        selected.length > 1 &&
        filleted.isValid({ strict: true })
      ) {
        filleted = applyConvexCornerRolloverCaps(this.smlib, prepared.work, filleted, selected, radius);
      }
      filleted = restoreClosedShellVoids(filleted, prepared.voids, 'Fillet');
    } finally {
      if (inPreviewRegen) this.lastPreviewOpMs = performance.now() - previewT0;
      if (useFastForgePreview) smlibPreview.setForgePreviewMode?.(false);
    }
    if (isTerminalPreview) {
      // Throwaway live drag preview: skip blend face naming and full topology indexing.
      return { part: filleted, shape: asShape(filleted), nameTable: createEmptyNameTable() };
    }
    if (featureId) filleted = nameBlendFaces(filleted, featureId, sources);
    return { part: filleted, shape: asShape(filleted), nameTable: indexPart(filleted) };
  }

  public filletVertices(
    part: SmlibPart | ShapeHandle,
    radius: number,
    vertices: ReadonlyArray<
      | readonly [number, number, number]
      | {
          point: readonly [number, number, number];
          cutAxis?: readonly [number, number, number];
          edgeDirs?: ReadonlyArray<readonly [number, number, number]>;
          edgeDistances?: readonly number[];
        }
    >,
    style: VertexFilletStyle = 'dome',
    featureId?: string,
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (vertices.length === 0) throw new Error('Vertex fillet needs at least one vertex.');
    let cur = asPart(part);
    const parsedItems = vertices.map((item) => ({
      point: 'point' in item ? item.point : item,
      opts:
        'point' in item
          ? { cutAxis: item.cutAxis, edgeDirs: item.edgeDirs, edgeDistances: item.edgeDistances }
          : undefined,
    }));
    const shouldName = Boolean(featureId && !(fastIndexDepth > 0 && featureId.startsWith('preview_')));
    const beforeBatchPrior = shouldName && parsedItems.length >= 2 ? snapshotPriorFaces(cur) : null;
    const batched =
      parsedItems.length >= 2
        ? tryApplyVertexFilletsBatch(this.smlib, cur, parsedItems, radius)
        : null;
    if (batched) {
      cur = batched;
      if (shouldName && featureId && beforeBatchPrior) {
        const added = cur.faces().filter((f) => isGenuinelyNewFace(f, beforeBatchPrior));
        if (added.length > 0) {
          const perVertexCount = new Array<number>(parsedItems.length).fill(0);
          const names = added.map((f) => {
            const c = f.center();
            let bestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < parsedItems.length; i += 1) {
              const p = parsedItems[i]!.point;
              const d = Math.hypot(c.x - p[0], c.y - p[1], c.z - p[2]);
              if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
              }
            }
            const k = perVertexCount[bestIdx]!;
            perVertexCount[bestIdx] = k + 1;
            return `${featureId}/vertex_${bestIdx}${k > 0 ? `.${k}` : ''}`;
          });
          cur = batchNameFaces(cur, added, names);
        }
      }
    } else {
      for (let i = 0; i < parsedItems.length; i += 1) {
        const beforePrior = shouldName ? snapshotPriorFaces(cur) : null;
        const { point: pt, opts } = parsedItems[i]!;
        cur = applyVertexFillet(this.smlib, cur, pt, radius, style, opts);
        if (shouldName && featureId && beforePrior) {
          const added = cur.faces().filter((f) => isGenuinelyNewFace(f, beforePrior));
          if (added.length > 0) {
            cur = batchNameFaces(
              cur,
              added,
              added.map((_, k) => `${featureId}/vertex_${i}${k > 0 ? `.${k}` : ''}`),
            );
          }
        }
      }
    }
    if (fastIndexDepth > 0 && featureId?.startsWith('preview_')) {
      return { part: cur, shape: asShape(cur), nameTable: createEmptyNameTable() };
    }
    return { part: cur, shape: asShape(cur), nameTable: indexPart(cur) };
  }

  public chamferVertices(
    part: SmlibPart | ShapeHandle,
    distance: number,
    vertices: ReadonlyArray<
      | readonly [number, number, number]
      | {
          point: readonly [number, number, number];
          cutAxis?: readonly [number, number, number];
          edgeDirs?: ReadonlyArray<readonly [number, number, number]>;
          edgeDistances?: readonly number[];
        }
    >,
    featureId?: string,
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (vertices.length === 0) throw new Error('Vertex chamfer needs at least one vertex.');
    let cur = asPart(part);
    const shouldName = Boolean(featureId && !(fastIndexDepth > 0 && featureId.startsWith('preview_')));
    for (let i = 0; i < vertices.length; i += 1) {
      const beforePrior = shouldName ? snapshotPriorFaces(cur) : null;
      const item = vertices[i]!;
      const pt = 'point' in item ? item.point : item;
      const opts = 'point' in item ? { cutAxis: item.cutAxis, edgeDirs: item.edgeDirs, edgeDistances: item.edgeDistances } : undefined;
      cur = applyVertexChamfer(this.smlib, cur, pt, distance, opts);
      if (shouldName && featureId && beforePrior) {
        const added = cur.faces().filter((f) => isGenuinelyNewFace(f, beforePrior));
        if (added.length > 0) {
          cur = batchNameFaces(
            cur,
            added,
            added.map((_, k) => `${featureId}/vertex_${i}${k > 0 ? `.${k}` : ''}`),
          );
        }
      }
    }
    if (fastIndexDepth > 0 && featureId?.startsWith('preview_')) {
      return { part: cur, shape: asShape(cur), nameTable: createEmptyNameTable() };
    }
    return { part: cur, shape: asShape(cur), nameTable: indexPart(cur) };
  }

  /**
   * Find the largest solvable fillet radius for the given named edges on a solid.
   * Runs inside a temporary scope with zero tessellation so the UI can provide a
   * hard-stop detent at the exact maximum fillet without stalling drag FPS.
   */
  public findMaxFilletRadius(
    part: SmlibPart | ShapeHandle,
    edgeNames: string[],
    budgetMs = 1200,
    options?: {
      filletType?: 'constant' | 'twoDistances' | 'chordLength' | 'variable';
      distance2?: number;
      continuity?: 'circular' | 'G2' | 'G3' | 'custom' | 'print';
      printFlip?: boolean;
      printAngle?: number;
      printUpAxis?: readonly [number, number, number];
      fullness?: number;
      skew?: number;
      cornerFlavor?: 'patch' | 'mitre' | 'setback';
      concentricWall?: boolean;
      concentricWallRef?: 'outer' | 'inner';
      propagate?: boolean;
      /** Known-working lower bound from live drag preview so search skips probing below it. */
      loHintMm?: number;
      /** Known-failing upper bound from live drag preview so search bisects [loHintMm, hiHintMm] directly. */
      hiHintMm?: number;
    },
  ): { maxRadiusMm: number; error?: string } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (edgeNames.length === 0) return { maxRadiusMm: 0, error: 'Fillet needs an edge name.' };

    const FATAL_UNFILLETABLE_RE = /only seam or smooth edges|nothing to fillet|no sharp edges/i;
    const startedAt = performance.now();
    return this.withScope(() => {
      const solid = asPart(part);
      const resolved = resolveNamedEdges(solid, edgeNames);
      const prepared = prepareClosedShellBlend(solid, resolved.map((r) => r.edge));
      const selected = prepared.workEdges ?? resolved.map((r) => r.edge);

      const bb = prepared.work.bbox();
      const diag = Math.hypot(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z);

      let minEdgeLen = Infinity;
      let adjSpan = Infinity;
      for (const edge of selected) {
        const len = edge.length;
        if (len > 0 && len < minEdgeLen) minEdgeLen = len;
        for (const face of edge.faces()) {
          const fb = face.bbox();
          const dims = [fb.max.x - fb.min.x, fb.max.y - fb.min.y, fb.max.z - fb.min.z].filter((d) => d > 1e-3);
          if (dims.length > 0) {
            const minDim = Math.min(...dims);
            if (minDim < adjSpan) adjSpan = minDim;
          }
        }
      }

      const maxDim = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z);
      const minFaceSpan = Number.isFinite(adjSpan) && adjSpan > 1e-2 ? adjSpan : 1;
      const rolloverCeiling = (maxDim * maxDim + minFaceSpan * minFaceSpan) / (2 * minFaceSpan);
      const maxSearchHi = Math.max(diag * 4, Math.min(rolloverCeiling * 1.1, diag * 25), 2);

      const hasWallPairs = findWallCornerPairs(selected).length > 0;
      const hasCustomMaxOpts = Boolean(
        hasWallPairs ||
          (options?.filletType && options.filletType !== 'constant') ||
          (options?.continuity && options.continuity !== 'circular') ||
          (options?.cornerFlavor && options.cornerFlavor !== 'patch') ||
          options?.concentricWall ||
          options?.propagate === false,
      );
      const smlibPreview = this.smlib as typeof this.smlib & { setForgePreviewMode?: (enabled: boolean) => void };
      const tryRadius = (r: number): { ok: boolean; hint: number | null; err: string | null } => {
        smlibPreview.setForgePreviewMode?.(true);
        try {
          let filleted =
            !hasCustomMaxOpts && performance.now() - startedAt > budgetMs * 0.35
              ? prepared.work.fillet(selected, r)
              : filletWithOverlapRetry(this.smlib!, prepared.work, selected, r, {
                  ...options,
                  previewFast: true,
                });
          filleted = restoreClosedShellVoids(filleted, prepared.voids, 'Fillet');
          const valid = filleted.isValid();
          return valid ? { ok: true, hint: null, err: null } : { ok: false, hint: null, err: 'Fillet result is invalid.' };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const match = msg.match(/largest possible setback here:\s*([0-9.eE+-]+)/i);
          const hint = match ? Number(match[1]) : null;
          return {
            ok: false,
            hint: hint !== null && Number.isFinite(hint) && hint > 0 ? hint : null,
            err: msg,
          };
        } finally {
          smlibPreview.setForgePreviewMode?.(false);
        }
      };

      const loHint =
        options?.loHintMm !== undefined && Number.isFinite(options.loHintMm) && options.loHintMm > 0
          ? options.loHintMm
          : null;
      const hiHint =
        options?.hiHintMm !== undefined && Number.isFinite(options.hiHintMm) && options.hiHintMm > 0
          ? options.hiHintMm
          : null;
      const hasTightBracket = loHint !== null && hiHint !== null && hiHint > loHint + 1e-4;

      // Start from a local geometric scale instead of the full solid diagonal so we avoid
      // wasting seconds probing absurd radii (e.g. 400mm on a 15mm hole or thin wall).
      const localSeed = Number.isFinite(adjSpan)
        ? adjSpan * 0.25
        : Number.isFinite(minEdgeLen)
          ? minEdgeLen * 0.25
          : 1;
      const searchCeiling = hiHint !== null ? Math.min(maxSearchHi, hiHint) : maxSearchHi;
      const r0 = Math.max(
        0.05,
        Math.min(searchCeiling * 0.5, maxSearchHi * 0.25, localSeed),
      );

      let lo = 0;
      let hi: number | null = null;
      let lastError: string | null = null;
      let smallestFailed = hiHint ?? Infinity;

      if (hasTightBracket) {
        // Verify loHint actually succeeds (a setback-derived loHint might still fail on tighter
        // non-adjacent geometry); if it fails, step down cleanly instead of trusting it blindly.
        const loCheck = tryRadius(loHint!);
        if (loCheck.ok) {
          lo = loHint!;
          hi = hiHint!;
        } else {
          hi = loHint!;
          smallestFailed = Math.min(smallestFailed, loHint!);
          lastError = loCheck.err;
          let probe = loCheck.hint !== null && loCheck.hint > 0 && loCheck.hint < hi ? loCheck.hint * 0.9 : hi * 0.25;
          for (let i = 0; i < 5 && performance.now() - startedAt < budgetMs; i += 1) {
            if (probe <= 0.01) break;
            const res = tryRadius(probe);
            if (res.ok) {
              lo = probe;
              break;
            }
            hi = probe;
            smallestFailed = Math.min(smallestFailed, probe);
            lastError = res.err;
            probe = res.hint !== null && res.hint > 0 && res.hint < hi ? res.hint * 0.9 : probe * 0.25;
          }
          if (lo === 0) return { maxRadiusMm: 0 };
        }
      } else {
        const first = tryRadius(r0);
        if (first.ok) {
          lo = r0;
          // Exponentially double until we bracket a failing upper bound (or reach searchCeiling).
          let cand = Math.min(searchCeiling, lo * 2);
          while (cand > lo + 0.02 && performance.now() - startedAt < budgetMs) {
            if (hiHint !== null && cand >= hiHint - 1e-4) {
              hi = hiHint;
              break;
            }
            const res = tryRadius(cand);
            if (res.ok) {
              lo = cand;
              if (cand >= maxSearchHi - 0.02) {
                return { maxRadiusMm: Math.floor(lo * 100) / 100 };
              }
              cand = Math.min(searchCeiling, lo * 2);
            } else {
              const nudge = Math.min(searchCeiling, cand * 1.02);
              if (nudge > cand + 0.02 && performance.now() - startedAt < budgetMs * 0.5) {
                const past = tryRadius(nudge);
                if (past.ok) {
                  lo = nudge;
                  if (nudge >= maxSearchHi - 0.02) {
                    return { maxRadiusMm: Math.floor(lo * 100) / 100 };
                  }
                  cand = Math.min(searchCeiling, lo * 2);
                  continue;
                }
              }
              hi = cand;
              lastError = res.err;
              break;
            }
          }
          if (hi === null && hiHint !== null && lo < hiHint) {
            hi = hiHint;
          }
          // If we hit the time ceiling before finding a failing upper bound, return indeterminate
          // (maxRadiusMm: 0 without error) rather than clamping the user at a jitter-dependent ceiling.
          if (hi === null) {
            return { maxRadiusMm: 0 };
          }
        } else {
          if (first.err && FATAL_UNFILLETABLE_RE.test(first.err)) {
            return { maxRadiusMm: 0, error: first.err };
          }
          hi = r0;
          smallestFailed = Math.min(smallestFailed, r0);
          lastError = first.err;

          // Step down geometrically (following setback hints when smaller than hi) to find a working lower bound.
          let probe = first.hint !== null && first.hint > 0 && first.hint < hi ? first.hint * 0.9 : hi * 0.25;
          for (let i = 0; i < 5 && performance.now() - startedAt < budgetMs; i += 1) {
            if (probe <= 0.01) break;
            const res = tryRadius(probe);
            if (res.ok) {
              lo = probe;
              break;
            }
            if (res.err && FATAL_UNFILLETABLE_RE.test(res.err)) {
              return { maxRadiusMm: 0, error: res.err };
            }
            hi = probe;
            smallestFailed = Math.min(smallestFailed, probe);
            lastError = res.err;
            probe = res.hint !== null && res.hint > 0 && res.hint < hi ? res.hint * 0.9 : probe * 0.25;
          }

          // Only declare the edge un-filletable if a tiny radius actually fails; otherwise return
          // indeterminate so a slow probe never blocks valid radii like 1 mm.
          if (lo === 0) {
            const tinyR = Math.min(0.05, Number.isFinite(minEdgeLen) ? minEdgeLen * 0.02 : 0.05, hi * 0.5);
            if (tinyR > 1e-4 && tinyR < smallestFailed - 1e-5) {
              if (performance.now() - startedAt >= budgetMs) {
                return { maxRadiusMm: 0 };
              }
              const tinyRes = tryRadius(tinyR);
              if (tinyRes.ok) {
                lo = tinyR;
              } else {
                return { maxRadiusMm: 0, error: tinyRes.err ?? lastError ?? 'Selected edge(s) cannot be filleted.' };
              }
            } else {
              return { maxRadiusMm: 0, error: lastError ?? 'Selected edge(s) cannot be filleted.' };
            }
          }
        }
      }

      if (hi === null) return { maxRadiusMm: 0 };
      let hiBound: number = hi;

      // Deterministic bisection of [lo, hiBound] to nail the true max radius cleanly.
      const maxBisectIters = hasTightBracket ? 10 : 8;
      const stopTol = Math.max(0.005, hiBound * (hasTightBracket ? 0.0008 : 0.002));
      for (let i = 0; i < maxBisectIters && performance.now() - startedAt < budgetMs; i += 1) {
        if (hiBound - lo <= stopTol) break;
        const mid = (lo + hiBound) / 2;
        const res = tryRadius(mid);
        if (res.ok) {
          lo = mid;
        } else {
          hiBound = res.hint !== null && res.hint > lo && res.hint < mid ? res.hint : mid;
          lastError = res.err;
        }
      }

      // Step back a tiny margin and floor to 0.01mm so committing the max detent always succeeds.
      const margin = Math.min(0.005, lo * 0.001);
      const safeMax = Math.max(0.01, Math.floor((lo - margin) * 100) / 100);
      return { maxRadiusMm: safeMax };
    });
  }

  /**
   * Chamfer only the edges whose two face names match `edgeNames`.
   * Supports equal-distance and asymmetric two-distance modes.
   */
  public chamferNamedEdges(
    part: SmlibPart | ShapeHandle,
    options: {
      distance1: number;
      distance2?: number;
      mode?: 'equal' | 'twoDistance';
      edgeNames: string[];
      swapped?: boolean[];
      cornerFlavor?: 'patch' | 'mitre' | 'setback';
      concentricWall?: boolean;
      concentricWallRef?: 'outer' | 'inner';
      featureId?: string;
    },
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const {
      distance1,
      distance2,
      mode = 'equal',
      edgeNames,
      swapped = [],
      cornerFlavor = 'patch',
      concentricWall = false,
      concentricWallRef = 'outer',
      featureId,
    } = options;
    if (edgeNames.length === 0) throw new Error('Chamfer needs an edge name.');
    if (!(distance1 > 0)) throw new Error('Chamfer distance must be greater than zero.');
    const effectiveD2 = mode === 'twoDistance' ? (distance2 ?? distance1) : distance1;
    if (!(effectiveD2 > 0)) throw new Error('Chamfer distance must be greater than zero.');

    const solid = asPart(part);
    const resolved = resolveNamedEdges(solid, edgeNames, swapped);
    const prepared = prepareClosedShellBlend(solid, resolved.map((r) => r.edge));

    const isEqual = mode !== 'twoDistance' || Math.abs(effectiveD2 - distance1) <= 1e-6;
    if (isEqual) {
      const selected = expandCollinearCoplanarEdges(prepared.workEdges ?? resolved.map((r) => r.edge));
      const sources = resolved.map((r) => r.source);
      const runEqualPass = (targetPart: SmlibPart, passEdges: Edge[], dist: number): SmlibPart => {
        const conicalEqual =
          cornerFlavor === 'patch'
            ? tryConvexConicalArcChamfer(this.smlib!, targetPart, passEdges, dist, dist, null) ??
              tryConcaveConicalArcChamfer(this.smlib!, targetPart, passEdges, dist, dist, null)
            : null;
        if (conicalEqual) return conicalEqual;
        const chamferOpts: { propagate: boolean; corners?: 'patch' | 'mitre'; setback?: number } = {
          propagate: false,
        };
        if (cornerFlavor === 'mitre' && hasThreeWayCornerInSubset(passEdges)) {
          chamferOpts.corners = 'mitre';
        } else if (cornerFlavor === 'setback' && hasThreeWayCornerInSubset(passEdges)) {
          chamferOpts.setback = dist * 1.5;
        }
        try {
          return targetPart.chamfer(passEdges, dist, chamferOpts);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          let recovered =
            cornerFlavor === 'patch'
              ? tryConvexPlanarChamfer(this.smlib!, targetPart, passEdges, dist)
              : null;
          if (!recovered && /runs on tangentially into an edge that is not selected/i.test(msg)) {
            try {
              recovered = targetPart.chamfer(passEdges, dist, { ...chamferOpts, propagate: true });
            } catch {
              recovered = null;
            }
          }
          if (recovered) return recovered;
          throw err;
        }
      };

      const wallPairs = concentricWall ? findWallCornerPairs(selected) : [];
      let chamfered: SmlibPart;
      if (concentricWall && wallPairs.length > 0) {
        // Uniform-wall chamfer: on a 90° shell corner of wall thickness t,
        // s_out - s_in = (2 - sqrt(2)) * t keeps the 45° corner wall exactly t thick.
        const kUniform = 2 - Math.SQRT2;
        const assigned = new Map<number, { dist: number | null; isInner: boolean }>();
        for (const p of wallPairs) {
          if (concentricWallRef === 'inner') {
            assigned.set(p.inIdx, { dist: distance1, isInner: true });
            assigned.set(p.outIdx, { dist: distance1 + kUniform * p.thickness, isInner: false });
          } else {
            assigned.set(p.outIdx, { dist: distance1, isInner: false });
            const innerDist = distance1 - kUniform * p.thickness;
            assigned.set(p.inIdx, { dist: innerDist >= 0.05 ? innerDist : null, isInner: true });
          }
        }
        // Group into inner (concave first) and outer/unpaired (convex second) buckets by rounded distance.
        const makeBuckets = (isInnerBucket: boolean) => {
          const map = new Map<string, { dist: number; edges: Edge[] }>();
          for (let i = 0; i < selected.length; i += 1) {
            const info = assigned.get(i);
            const isInner = info ? info.isInner : false;
            if (isInner !== isInnerBucket) continue;
            const d = info ? info.dist : distance1;
            if (d === null || !(d > 0)) continue;
            const key = d.toFixed(4);
            const bucket = map.get(key) ?? { dist: d, edges: [] };
            bucket.edges.push(selected[i]!);
            map.set(key, bucket);
          }
          return [...map.values()];
        };
        const orderedBuckets = [...makeBuckets(true), ...makeBuckets(false)];
        let cur = prepared.work;
        for (let bIdx = 0; bIdx < orderedBuckets.length; bIdx += 1) {
          const bucket = orderedBuckets[bIdx]!;
          const passEdges = bIdx === 0 ? bucket.edges : reResolveEdgesOnPart(cur, bucket.edges);
          if (passEdges.length > 0) {
            cur = runEqualPass(cur, passEdges, bucket.dist);
          }
        }
        chamfered = cur;
      } else {
        chamfered = runEqualPass(prepared.work, selected, distance1);
      }
      chamfered = restoreClosedShellVoids(chamfered, prepared.voids, 'Chamfer');
      if (featureId) chamfered = nameBlendFaces(chamfered, featureId, sources);
      return { part: chamfered, shape: asShape(chamfered), nameTable: indexPart(chamfered) };
    }

    let current = prepared.work;
    const workByKey = prepared.workEdges
      ? new Map(clickableEdges(current).map((item) => [item.edgeName, item]))
      : null;

    const entries = resolved.map((r, idx) => {
      const edge = prepared.workEdges ? prepared.workEdges[idx] : r.edge;
      const sortedFaces = [...edge.faces()].sort((a, b) => {
        const na = a.name ?? '';
        const nb = b.name ?? '';
        return na < nb ? -1 : na > nb ? 1 : 0;
      });
      const faceA = sortedFaces[0]?.name ?? '';
      const faceB = sortedFaces[1]?.name ?? '';
      const refName = r.swapped ? faceB : faceA;
      const otherName = r.swapped ? faceA : faceB;
      const outerName = workByKey
        ? clickableEdges(current).find((item) => item.edge.equals(edge))?.edgeName ?? r.edgeName
        : r.edgeName;
      return {
        edgeName: outerName,
        edge,
        swapped: r.swapped,
        refName,
        otherName,
        source: r.source,
        d1: distance1,
        d2: effectiveD2,
        isInner: false,
      };
    });

    // Also include collinear continuation edges across hidden coplanar face splits
    // in two-distance mode, aligning their reference face by matching face normal.
    const expandedTwo = expandCollinearCoplanarEdges(entries.map((e) => e.edge));
    if (expandedTwo.length > entries.length) {
      const clickList = clickableEdges(current);
      for (const extra of expandedTwo.slice(entries.length)) {
        const extraFaces = [...extra.faces()];
        if (extraFaces.length !== 2) continue;
        // Find an already-selected collinear entry whose faces match extra's normals
        let matchedRefName = extraFaces[0]?.name ?? '';
        let matchedOtherName = extraFaces[1]?.name ?? '';
        let matchedSource = entries[0]!.source;
        let matchedSwapped = false;
        const nExtra0 = extraFaces[0].normalAt(extra.center());
        for (const base of entries) {
          const baseFaces = [...base.edge.faces()];
          const baseRef = baseFaces.find((f) => (f.name ?? '') === base.refName);
          if (!baseRef || !baseRef.isPlanar) continue;
          const nRef = baseRef.normalAt(base.edge.center());
          const d0 = nRef.x * nExtra0.x + nRef.y * nExtra0.y + nRef.z * nExtra0.z;
          const nExtra1 = extraFaces[1].normalAt(extra.center());
          const d1 = nRef.x * nExtra1.x + nRef.y * nExtra1.y + nRef.z * nExtra1.z;
          if (d0 > 0.999 || d1 > 0.999) {
            matchedRefName = d0 > 0.999 ? (extraFaces[0].name ?? '') : (extraFaces[1].name ?? '');
            matchedOtherName = d0 > 0.999 ? (extraFaces[1].name ?? '') : (extraFaces[0].name ?? '');
            matchedSource = base.source;
            matchedSwapped = base.swapped;
            break;
          }
        }
        const outerName = clickList.find((item) => item.edge.equals(extra))?.edgeName ?? '';
        entries.push({
          edgeName: outerName,
          edge: extra,
          swapped: matchedSwapped,
          refName: matchedRefName,
          otherName: matchedOtherName,
          source: matchedSource,
          d1: distance1,
          d2: effectiveD2,
          isInner: false,
        });
      }
    }

    let activeEntries = entries;
    if (concentricWall && entries.length >= 2) {
      const wallPairs = findWallCornerPairs(entries.map((e) => e.edge));
      if (wallPairs.length > 0) {
        const r12 = distance1 / effectiveD2;
        const r21 = effectiveD2 / distance1;
        const k1 = 1 + r12 - Math.hypot(1, r12);
        const k2 = 1 + r21 - Math.hypot(1, r21);
        for (const p of wallPairs) {
          const inEntry = entries[p.inIdx];
          const outEntry = entries[p.outIdx];
          if (!inEntry || !outEntry) continue;
          inEntry.isInner = true;
          if (concentricWallRef === 'inner') {
            outEntry.d1 = distance1 + p.thickness * k1;
            outEntry.d2 = effectiveD2 + p.thickness * k2;
          } else {
            inEntry.d1 = distance1 - p.thickness * k1;
            inEntry.d2 = effectiveD2 - p.thickness * k2;
          }
        }
        activeEntries = [
          ...entries.filter((e) => e.isInner && e.d1 >= 0.05 && e.d2 >= 0.05),
          ...entries.filter((e) => !e.isInner && e.d1 >= 0.05 && e.d2 >= 0.05),
        ];
      }
    }

    // Two-distance mode: partition entries into conflict-free batches where no edge's
    // non-reference face is in the batch's reference-face set (which SMLib rejects),
    // keeping inner concave passes ahead of outer convex passes and matching (d1, d2).
    type Batch = {
      items: typeof entries;
      refNames: Set<string>;
      otherNames: Set<string>;
      d1: number;
      d2: number;
      isInner: boolean;
    };
    const batches: Batch[] = [];
    for (const entry of activeEntries) {
      let target = batches.find(
        (b) =>
          b.isInner === entry.isInner &&
          Math.abs(b.d1 - entry.d1) < 1e-4 &&
          Math.abs(b.d2 - entry.d2) < 1e-4 &&
          !b.otherNames.has(entry.refName) &&
          !b.refNames.has(entry.otherName),
      );
      if (!target) {
        target = {
          items: [],
          refNames: new Set(),
          otherNames: new Set(),
          d1: entry.d1,
          d2: entry.d2,
          isInner: entry.isInner,
        };
        batches.push(target);
      }
      target.items.push(entry);
      if (entry.refName) target.refNames.add(entry.refName);
      if (entry.otherName) target.otherNames.add(entry.otherName);
    }

    // If conflicting per-edge swapped flags split a tangent-continuous chain of edges that all
    // share one common face (e.g. a rounded-rectangle perimeter around a top face) into multiple
    // batches, SMLib cannot chamfer across the smooth tangent junction in separate calls. Unify
    // ONLY when a cross-batch edge pair is actually smoothly tangent-continuous; sharp-corner
    // and non-adjacent edges keep their own independent per-edge swap direction in separate batches.
    if (!concentricWall && batches.length > 1 && entries.length > 1) {
      let hasCrossBatchTangent = false;
      const batchOfEntry = new Map<(typeof entries)[number], number>();
      batches.forEach((b, bIdx) => {
        for (const item of b.items) batchOfEntry.set(item, bIdx);
      });
      outerTangent: for (let i = 0; i < entries.length; i += 1) {
        const ei = entries[i]!;
        const bi = batchOfEntry.get(ei)!;
        const endsI = [
          { pt: ei.edge.start, tan: ei.edge.tangentAt(0) },
          { pt: ei.edge.end, tan: ei.edge.tangentAt(1) },
        ];
        for (let j = i + 1; j < entries.length; j += 1) {
          const ej = entries[j]!;
          if (batchOfEntry.get(ej) === bi) continue;
          const endsJ = [
            { pt: ej.edge.start, tan: ej.edge.tangentAt(0) },
            { pt: ej.edge.end, tan: ej.edge.tangentAt(1) },
          ];
          for (const a of endsI) {
            for (const b of endsJ) {
              const dist = Math.hypot(a.pt.x - b.pt.x, a.pt.y - b.pt.y, a.pt.z - b.pt.z);
              if (dist > 1e-3) continue;
              const la = Math.hypot(a.tan.x, a.tan.y, a.tan.z) || 1;
              const lb = Math.hypot(b.tan.x, b.tan.y, b.tan.z) || 1;
              const dot = Math.abs(
                (a.tan.x * b.tan.x + a.tan.y * b.tan.y + a.tan.z * b.tan.z) / (la * lb),
              );
              if (dot > 0.995) {
                hasCrossBatchTangent = true;
                break outerTangent;
              }
            }
          }
        }
      }
      const firstFaces = hasCrossBatchTangent ? [...entries[0].edge.faces()] : [];
      const commonFace = hasCrossBatchTangent
        ? firstFaces.find((cand) =>
            entries.every((e) => [...e.edge.faces()].some((f) => f.equals(cand))),
          )
        : undefined;
      if (commonFace) {
        const commonName = commonFace.name ?? '';
        let votesForCommon = 0;
        for (const entry of entries) {
          if (entry.refName && entry.refName === commonName) votesForCommon += 1;
        }
        const useCommonAsD1 = votesForCommon >= entries.length / 2;
        const unifiedEdges = entries.map((e) => e.edge);
        const unifiedSources = entries.map((e) => e.source);
        const dA = useCommonAsD1 ? distance1 : effectiveD2;
        const dB = useCommonAsD1 ? effectiveD2 : distance1;
        current = current.chamfer(unifiedEdges, dA, {
          length2: dB,
          reference: [commonFace],
          propagate: false,
        });
        current = restoreClosedShellVoids(current, prepared.voids, 'Chamfer');
        if (featureId) current = nameBlendFaces(current, featureId, unifiedSources);
        return { part: current, shape: asShape(current), nameTable: indexPart(current) };
      }
    }

    for (let bIdx = 0; bIdx < batches.length; bIdx++) {
      const batch = batches[bIdx];
      const byName = bIdx === 0
        ? null
        : new Map(clickableEdges(current).map((item) => [item.edgeName, item]));
      const batchEdges: Edge[] = [];
      const refFaceSet = new Set<Face>();
      const batchSources: { name: string; at: [number, number, number] }[] = [];
      for (const entry of batch.items) {
        const edge = bIdx === 0 ? entry.edge : byName?.get(entry.edgeName)?.edge;
        if (!edge) {
          throw new Error(`Edge not found: ${entry.edgeName}. That edge is not on this solid anymore. Pick again.`);
        }
        batchEdges.push(edge);
        batchSources.push(entry.source);
        const sortedFaces = [...edge.faces()].sort((a, b) => {
          const na = a.name ?? '';
          const nb = b.name ?? '';
          return na < nb ? -1 : na > nb ? 1 : 0;
        });
        const uniqueNameMatch = entry.refName
          ? sortedFaces.filter((f) => (f.name ?? '') === entry.refName)
          : [];
        const refFace =
          uniqueNameMatch.length === 1
            ? uniqueNameMatch[0]
            : entry.swapped
              ? (sortedFaces[1] ?? sortedFaces[0])
              : sortedFaces[0];
        if (refFace) refFaceSet.add(refFace);
      }
      const conicalChamfer = tryConvexConicalArcChamfer(
        this.smlib,
        current,
        batchEdges,
        batch.d1,
        batch.d2,
        refFaceSet,
      );
      current =
        conicalChamfer ??
        current.chamfer(batchEdges, batch.d1, {
          length2: batch.d2,
          reference: [...refFaceSet],
          propagate: false,
        });
      if (featureId) current = nameBlendFaces(current, featureId, batchSources);
    }

    current = restoreClosedShellVoids(current, prepared.voids, 'Chamfer');
    return { part: current, shape: asShape(current), nameTable: indexPart(current) };
  }

  /**
   * Rotate a solid body about a pivot (in degrees around X, Y, Z) and translate by (tx, ty, tz).
   */
  public transformBody(
    part: SmlibPart | ShapeHandle,
    delta: {
      tx: number;
      ty: number;
      tz: number;
      rxDeg: number;
      ryDeg: number;
      rzDeg: number;
      pivot: [number, number, number];
      copy?: boolean;
      fastIndex?: boolean;
      sourceNameTable?: NameTable;
    },
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const source = asPart(part);
    let next = source;
    const { tx, ty, tz, rxDeg, ryDeg, rzDeg, pivot, copy, fastIndex, sourceNameTable } = delta;
    if (Math.abs(rxDeg) > 1e-6) {
      next = next.rotate(new this.smlib.Axis(pivot, [1, 0, 0]), rxDeg);
    }
    if (Math.abs(ryDeg) > 1e-6) {
      next = next.rotate(new this.smlib.Axis(pivot, [0, 1, 0]), ryDeg);
    }
    if (Math.abs(rzDeg) > 1e-6) {
      next = next.rotate(new this.smlib.Axis(pivot, [0, 0, 1]), rzDeg);
    }
    if (Math.abs(tx) > 1e-6 || Math.abs(ty) > 1e-6 || Math.abs(tz) > 1e-6) {
      next = next.translate(tx, ty, tz);
    } else if (copy && next === source) {
      next = next.translate(0, 0, 0);
    }
    const nameTable = sourceNameTable
      ? next === source
        ? sourceNameTable
        : rigidTransformNameTable(sourceNameTable, delta)
      : indexPart(next, Boolean(fastIndex) || fastIndexDepth > 0 || next.faces().length > 150);
    if (next !== source) {
      const srcTess = this.tessCache.get(source);
      if (srcTess && srcTess.size > 0) {
        const dstTess = new Map<string, TessellatedSolid>();
        for (const [key, cachedSolid] of srcTess) {
          dstTess.set(key, rigidTransformTessellatedSolid(cachedSolid, delta, nameTable));
        }
        this.tessCache.set(next, dstTess);
      }
    }
    return { part: next, shape: asShape(next), nameTable };
  }

  /**
   * Move selected faces on a body rigidly by (tx, ty, tz) and/or rotation about pivot,
   * extending or trimming adjacent faces via the kernel's local brep operation.
   */
  public moveNamedFaces(
    part: SmlibPart | ShapeHandle,
    faces: { faceName?: string; at?: [number, number, number] }[],
    delta: {
      tx: number;
      ty: number;
      tz: number;
      rxDeg: number;
      ryDeg: number;
      rzDeg: number;
      pivot: [number, number, number];
    },
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const solid = asPart(part);
    const allFaces = [...solid.faces()];
    const selected: Face[] = [];

    for (const ref of faces) {
      const name = typeof ref.faceName === 'string' ? ref.faceName : '';
      const namedPool = name ? allFaces.filter((item) => item.name === name) : [];
      const pool = namedPool.length > 0 ? namedPool : allFaces;
      if (pool.length === 0) continue;

      let chosen: Face | null = null;
      if (ref.at) {
        let bestDist = Infinity;
        for (const candidate of pool) {
          const center = candidate.center();
          const dist = Math.hypot(center.x - ref.at[0], center.y - ref.at[1], center.z - ref.at[2]);
          if (dist < bestDist) {
            bestDist = dist;
            chosen = candidate;
          }
        }
        if (namedPool.length === 0 && bestDist > 5.0) chosen = null;
      } else {
        chosen = pool[0] ?? null;
      }

      if (chosen && selected.every((existing) => !existing.equals(chosen!))) {
        selected.push(chosen);
      }
    }

    if (selected.length === 0) {
      throw new Error('Could not find the selected faces on that solid anymore. Pick again.');
    }

    const { tx, ty, tz, rxDeg, ryDeg, rzDeg, pivot } = delta;
    const hasRot = Math.abs(rxDeg) > 1e-6 || Math.abs(ryDeg) > 1e-6 || Math.abs(rzDeg) > 1e-6;
    const hasTrans = Math.abs(tx) > 1e-6 || Math.abs(ty) > 1e-6 || Math.abs(tz) > 1e-6;
    if (!hasRot && !hasTrans) {
      return { part: solid, shape: asShape(solid), nameTable: indexPart(solid) };
    }

    const expandSmooth = (seeds: Face[], sameGeomOnly: boolean): Face[] => {
      const out: Face[] = [...seeds];
      const queue: Face[] = [...seeds];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const edge of cur.edges()) {
          let smooth = false;
          try {
            smooth = edge.convexity === 'smooth';
          } catch {
            smooth = false;
          }
          if (!smooth) continue;
          for (const adj of edge.faces()) {
            if (adj.equals(cur)) continue;
            if (sameGeomOnly && adj.geomType !== cur.geomType) continue;
            if (!out.some((existing) => existing.equals(adj))) {
              out.push(adj);
              queue.push(adj);
            }
          }
        }
      }
      return out;
    };

    // Always include smooth-connected cylinder/cone halves (e.g. split hole halves).
    const initialGroup = expandSmooth(selected, true);

    // Moving every face of a solid (e.g. a 1-face sphere or all faces of a body) is a rigid-body
    // transform; SMLib's local moveFaces requires neighboring unmoved faces to extend/trim.
    if (initialGroup.length === allFaces.length) {
      return this.transformBody(part, { ...delta, copy: false });
    }

    const applyTransformToPart = (p: SmlibPart): SmlibPart => {
      if (!hasRot) return p.translate(tx, ty, tz);
      let loc = new this.smlib!.Location();
      if (Math.abs(rxDeg) > 1e-6) {
        loc = this.smlib!.Location.about(new this.smlib!.Axis(pivot, [1, 0, 0]), rxDeg).mul(loc);
      }
      if (Math.abs(ryDeg) > 1e-6) {
        loc = this.smlib!.Location.about(new this.smlib!.Axis(pivot, [0, 1, 0]), ryDeg).mul(loc);
      }
      if (Math.abs(rzDeg) > 1e-6) {
        loc = this.smlib!.Location.about(new this.smlib!.Axis(pivot, [0, 0, 1]), rzDeg).mul(loc);
      }
      if (hasTrans) {
        loc = this.smlib!.Pos(tx, ty, tz).mul(loc);
      }
      return p.moved(loc);
    };

    const runMoveOn = (targetPart: SmlibPart, group: Face[]): SmlibPart => {
      if (!hasRot) {
        return targetPart.moveFaces(group, [tx, ty, tz]);
      }
      let loc = new this.smlib!.Location();
      if (Math.abs(rxDeg) > 1e-6) {
        loc = this.smlib!.Location.about(new this.smlib!.Axis(pivot, [1, 0, 0]), rxDeg).mul(loc);
      }
      if (Math.abs(ryDeg) > 1e-6) {
        loc = this.smlib!.Location.about(new this.smlib!.Axis(pivot, [0, 1, 0]), ryDeg).mul(loc);
      }
      if (Math.abs(rzDeg) > 1e-6) {
        loc = this.smlib!.Location.about(new this.smlib!.Axis(pivot, [0, 0, 1]), rzDeg).mul(loc);
      }
      if (hasTrans) {
        loc = this.smlib!.Pos(tx, ty, tz).mul(loc);
      }
      return targetPart.moveFaces(group, loc);
    };

    const tryBooleanFeatureMoveOn = (targetPart: SmlibPart, group: Face[]): SmlibPart | null => {
      try {
        const beforeVol = targetPart.volume;
        const defeatured = this.withDefeatureDeadline(4, () => targetPart.removeFaces(group));
        if (!defeatured.isValid() || [...defeatured.faces()].length === 0) return null;
        const defVol = defeatured.volume;
        const deltaVol = defVol - beforeVol;
        if (Math.abs(deltaVol) < 1e-4) return null;
        const isHole = deltaVol > 0;
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (const f of group) {
          const fb = f.bbox();
          if (fb.min.x < minX) minX = fb.min.x;
          if (fb.min.y < minY) minY = fb.min.y;
          if (fb.min.z < minZ) minZ = fb.min.z;
          if (fb.max.x > maxX) maxX = fb.max.x;
          if (fb.max.y > maxY) maxY = fb.max.y;
          if (fb.max.z > maxZ) maxZ = fb.max.z;
        }
        // Inset by a tiny amount along axes where the feature is open (flush with host faces
        // or internal step floors) so `localDef.cut(localSol)` never hits coplanar-face Boolean
        // failures, then extend the tool caps outward past the host faces before cutting/fusing.
        const pad = 1.0;
        const tryExtract = (inset: number, insetAllAxes: boolean): SmlibPart | null => {
          const sbb = targetPart.bbox();
          const inMinX = insetAllAxes || Math.abs(minX - sbb.min.x) < 0.05;
          const inMaxX = insetAllAxes || Math.abs(maxX - sbb.max.x) < 0.05;
          const inMinY = insetAllAxes || Math.abs(minY - sbb.min.y) < 0.05;
          const inMaxY = insetAllAxes || Math.abs(maxY - sbb.max.y) < 0.05;
          const inMinZ = insetAllAxes || Math.abs(minZ - sbb.min.z) < 0.05;
          const inMaxZ = insetAllAxes || Math.abs(maxZ - sbb.max.z) < 0.05;
          const x0 = inMinX && Math.abs(minX - sbb.min.x) < 0.05 ? minX + inset : minX - pad;
          const x1 = inMaxX && Math.abs(maxX - sbb.max.x) < 0.05 ? maxX - inset : maxX + pad;
          const y0 = inMinY ? minY + inset : minY - pad;
          const y1 = inMaxY ? maxY - inset : maxY + pad;
          const z0 = inMinZ && Math.abs(minZ - sbb.min.z) < 0.05 ? minZ + inset : minZ - pad;
          const z1 = inMaxZ && Math.abs(maxZ - sbb.max.z) < 0.05 ? maxZ - inset : maxZ + pad;
          if (!(x1 > x0 + 1e-4 && y1 > y0 + 1e-4 && z1 > z0 + 1e-4)) return null;
          const localBox = this.smlib!
            .Box(x1 - x0, y1 - y0, z1 - z0)
            .translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
          const localDef = defeatured.intersect(localBox);
          const localSol = targetPart.intersect(localBox);
          let tool = isHole ? localDef.cut(localSol) : localSol.cut(localDef);
          if (!tool.isValid() || tool.volume < 1e-5) return null;
          if (inset > 0) {
            const extend = inset + 0.1;
            const caps: { active: boolean; axis: 'x' | 'y' | 'z'; sign: 1 | -1; val: number }[] = [
              { active: Math.abs(minX - sbb.min.x) < 0.05, axis: 'x', sign: -1, val: x0 },
              { active: Math.abs(maxX - sbb.max.x) < 0.05, axis: 'x', sign: 1, val: x1 },
              { active: inMinY, axis: 'y', sign: -1, val: y0 },
              { active: inMaxY, axis: 'y', sign: 1, val: y1 },
              { active: Math.abs(minZ - sbb.min.z) < 0.05, axis: 'z', sign: -1, val: z0 },
              { active: Math.abs(maxZ - sbb.max.z) < 0.05, axis: 'z', sign: 1, val: z1 },
            ];
            for (const cap of caps) {
              if (!cap.active) continue;
              const cf = [...tool.faces()].find((f) => {
                if (!f.isPlanar) return false;
                const n = f.normalAt();
                const c = f.center();
                return n[cap.axis] * cap.sign > 0.99 && Math.abs(c[cap.axis] - cap.val) < 0.01;
              });
              if (cf) {
                try {
                  tool = tool.fuse(cf.extrude(extend));
                } catch {
                  // keep unextended
                }
              }
            }
          }
          return tool;
        };
        let tool: SmlibPart | null = null;
        for (const [inset, allAxes] of [[0.02, false], [0.02, true], [0, false]] as const) {
          try {
            tool = tryExtract(inset, allAxes);
            if (tool) break;
          } catch {
            // try next strategy
          }
        }
        if (!tool) return null;
        const movedTool = applyTransformToPart(tool);
        const rebuilt = isHole ? defeatured.cut(movedTool) : defeatured.fuse(movedTool);
        if (!rebuilt.isValid() || [...rebuilt.faces()].length === 0) return null;
        return rebuilt;
      } catch {
        return null;
      }
    };

    /**
     * Boolean fallback for sliding a semicircular cylindrical end-cap (tangent to two parallel
     * straight slot/boss walls) along a translation perpendicular to its axis. Builds the exact
     * swept crescent `(C0 ∪ strip) \ C1` and fuses (when moving into empty space) or cuts (when
     * moving into solid material).
     */
    const tryCylinderSlideMoveOn = (targetPart: SmlibPart, group: Face[]): SmlibPart | null => {
      if (hasRot || !hasTrans || group.length !== 1) return null;
      const f = group[0];
      if (f.geomType !== 'cylinder') return null;
      try {
        const ax = f.axis;
        const r = f.radius;
        if (!ax || !(r > 1e-4)) return null;
        const dLen = Math.hypot(tx, ty, tz);
        if (dLen < 1e-4) return null;
        const uDir = { x: tx / dLen, y: ty / dLen, z: tz / dLen };
        const aLen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z) || 1;
        const aDir = { x: ax.direction.x / aLen, y: ax.direction.y / aLen, z: ax.direction.z / aLen };
        // Translation must be perpendicular to the cylinder axis.
        if (Math.abs(aDir.x * uDir.x + aDir.y * uDir.y + aDir.z * uDir.z) > 1e-3) return null;
        const n = f.normalAt();
        const nDotD = n.x * uDir.x + n.y * uDir.y + n.z * uDir.z;
        if (Math.abs(nDotD) < 0.25) return null;
        const adding = nDotD > 0;

        // Height extent of `f` along `aDir`
        const fb = f.bbox();
        let hMin = Infinity;
        let hMax = -Infinity;
        for (const x of [fb.min.x, fb.max.x]) {
          for (const y of [fb.min.y, fb.max.y]) {
            for (const z of [fb.min.z, fb.max.z]) {
              const h = (x - ax.origin.x) * aDir.x + (y - ax.origin.y) * aDir.y + (z - ax.origin.z) * aDir.z;
              if (h < hMin) hMin = h;
              if (h > hMax) hMax = h;
            }
          }
        }
        const hSpan = hMax - hMin;
        if (!(hSpan > 1e-4)) return null;

        // Lateral axis perpendicular to both `aDir` and `uDir`
        const vDir = {
          x: aDir.y * uDir.z - aDir.z * uDir.y,
          y: aDir.z * uDir.x - aDir.x * uDir.z,
          z: aDir.x * uDir.y - aDir.y * uDir.x,
        };
        const hPad = adding ? 0 : 0.05;
        const rPad = adding ? 0 : 0.02;
        const baseStart: [number, number, number] = [
          ax.origin.x + aDir.x * (hMin - hPad),
          ax.origin.y + aDir.y * (hMin - hPad),
          ax.origin.z + aDir.z * (hMin - hPad),
        ];
        const plane0 = new this.smlib!.Plane(baseStart, [uDir.x, uDir.y, uDir.z], [aDir.x, aDir.y, aDir.z]);
        const extH = hSpan + 2 * hPad;
        const c0 = this.smlib!.Circle(r + rPad).on(plane0).extrude(extH);
        const strip = this.smlib!
          .Polygon([
            [0, -(r + rPad), 0],
            [dLen, -(r + rPad), 0],
            [dLen, r + rPad, 0],
            [0, r + rPad, 0],
          ])
          .on(plane0)
          .extrude(extH);
        const swept = c0.fuse(strip);
        const c1Tall = this.smlib!
          .Circle(r)
          .on(
            new this.smlib!.Plane(
              [baseStart[0] + tx - aDir.x * 0.1, baseStart[1] + ty - aDir.y * 0.1, baseStart[2] + tz - aDir.z * 0.1],
              [uDir.x, uDir.y, uDir.z],
              [aDir.x, aDir.y, aDir.z],
            ),
          )
          .extrude(extH + 0.2);
        const crescent = swept.cut(c1Tall);
        void vDir;
        if (!crescent.isValid() || crescent.volume < 1e-5) return null;
        const rebuilt = adding ? targetPart.fuse(crescent) : targetPart.cut(crescent);
        if (!rebuilt.isValid() || [...rebuilt.faces()].length === 0) return null;
        return mergeSmoothSplits(rebuilt);
      } catch {
        return null;
      }
    };

    /**
     * Boolean fallback for moving a 3-face open-sided U-slot (two parallel planar walls tangent
     * to a semicircular cylinder end-cap) by filling the old U-slot and cutting the translated
     * U-slot at its new position.
     */
    const tryUSlotMoveOn = (targetPart: SmlibPart, group: Face[]): SmlibPart | null => {
      if (group.length !== 3) return null;
      const cyls = group.filter((f) => f.geomType === 'cylinder');
      const planes = group.filter((f) => f.isPlanar);
      if (cyls.length !== 1 || planes.length !== 2) return null;
      try {
        const cyl = cyls[0];
        const p1 = planes[0];
        const p2 = planes[1];
        const n1 = p1.normalAt();
        const n2 = p2.normalAt();
        // The two side walls must have opposing normals.
        if (n1.x * n2.x + n1.y * n2.y + n1.z * n2.z > -0.98) return null;
        const ax = cyl.axis;
        const r = cyl.radius;
        if (!ax || !(r > 1e-4)) return null;
        const aLen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z) || 1;
        const aDir = { x: ax.direction.x / aLen, y: ax.direction.y / aLen, z: ax.direction.z / aLen };
        // Side-wall normals must be perpendicular to the cylinder axis.
        if (Math.abs(n1.x * aDir.x + n1.y * aDir.y + n1.z * aDir.z) > 1e-2) return null;

        // Direction along the slot (from cylinder center toward the open end of the U-slot).
        const sDirRaw = {
          x: aDir.y * n1.z - aDir.z * n1.y,
          y: aDir.z * n1.x - aDir.x * n1.z,
          z: aDir.x * n1.y - aDir.y * n1.x,
        };
        const sLen = Math.hypot(sDirRaw.x, sDirRaw.y, sDirRaw.z) || 1;
        let sDir = { x: sDirRaw.x / sLen, y: sDirRaw.y / sLen, z: sDirRaw.z / sLen };
        const p1c = p1.center();
        const toWall =
          (p1c.x - ax.origin.x) * sDir.x +
          (p1c.y - ax.origin.y) * sDir.y +
          (p1c.z - ax.origin.z) * sDir.z;
        if (toWall < 0) sDir = { x: -sDir.x, y: -sDir.y, z: -sDir.z };

        // Compute height extent [hMin, hMax] along aDir and slot open-end reach maxS along sDir.
        let hMin = Infinity;
        let hMax = -Infinity;
        let maxS = 0;
        for (const f of group) {
          const fb = f.bbox();
          for (const x of [fb.min.x, fb.max.x]) {
            for (const y of [fb.min.y, fb.max.y]) {
              for (const z of [fb.min.z, fb.max.z]) {
                const h = (x - ax.origin.x) * aDir.x + (y - ax.origin.y) * aDir.y + (z - ax.origin.z) * aDir.z;
                if (h < hMin) hMin = h;
                if (h > hMax) hMax = h;
                const s = (x - ax.origin.x) * sDir.x + (y - ax.origin.y) * sDir.y + (z - ax.origin.z) * sDir.z;
                if (s > maxS) maxS = s;
              }
            }
          }
        }
        const hSpan = hMax - hMin;
        if (!(hSpan > 1e-4 && maxS > 1e-4)) return null;

        // Check whether this is a concave recess (normals point inward toward axis) or convex tab.
        const cToP1 =
          (p1c.x - ax.origin.x) * n1.x +
          (p1c.y - ax.origin.y) * n1.y +
          (p1c.z - ax.origin.z) * n1.z;
        const isRecess = cToP1 < 0;
        if (!isRecess) return null;

        // Overlap fillSolid slightly into the host solid along the internal walls/ceiling so
        // `targetPart.fuse(fillSolid)` has clean solid overlap instead of kissing faces.
        const sbb = targetPart.bbox();
        const axMin = Math.min(
          sbb.min.x * aDir.x + sbb.min.y * aDir.y + sbb.min.z * aDir.z,
          sbb.max.x * aDir.x + sbb.max.y * aDir.y + sbb.max.z * aDir.z,
        );
        const axMax = Math.max(
          sbb.min.x * aDir.x + sbb.min.y * aDir.y + sbb.min.z * aDir.z,
          sbb.max.x * aDir.x + sbb.max.y * aDir.y + sbb.max.z * aDir.z,
        );
        const origH = ax.origin.x * aDir.x + ax.origin.y * aDir.y + ax.origin.z * aDir.z;
        const loFlush = Math.abs(origH + hMin - axMin) < 0.05;
        const hiFlush = Math.abs(origH + hMax - axMax) < 0.05;
        const baseOrigin: [number, number, number] = [
          ax.origin.x + aDir.x * hMin,
          ax.origin.y + aDir.y * hMin,
          ax.origin.z + aDir.z * hMin,
        ];
        const plane0 = new this.smlib!.Plane(baseOrigin, [sDir.x, sDir.y, sDir.z], [aDir.x, aDir.y, aDir.z]);
        const fillH = hSpan;
        const fillR = r + 0.05;
        const fillCyl = this.smlib!.Circle(fillR).on(plane0).extrude(fillH);
        const fillBox = this.smlib!
          .Polygon([
            [0, -fillR, 0],
            [maxS, -fillR, 0],
            [maxS, fillR, 0],
            [0, fillR, 0],
          ])
          .on(plane0)
          .extrude(fillH);
        const fillSolid = fillCyl.fuse(fillBox);
        const filled = targetPart.fuse(fillSolid);

        // Cut the translated U-slot slightly past the open end and any flush bottom/top cap.
        const cutPadLo = loFlush ? 0.05 : 0;
        const cutPadHi = hiFlush ? 0.05 : 0;
        const cutOrigin: [number, number, number] = [
          ax.origin.x + aDir.x * (hMin - cutPadLo),
          ax.origin.y + aDir.y * (hMin - cutPadLo),
          ax.origin.z + aDir.z * (hMin - cutPadLo),
        ];
        const cutPlane = new this.smlib!.Plane(cutOrigin, [sDir.x, sDir.y, sDir.z], [aDir.x, aDir.y, aDir.z]);
        const cutH = hSpan + cutPadLo + cutPadHi;
        const cutCyl = this.smlib!.Circle(r).on(cutPlane).extrude(cutH);
        const cutBox = this.smlib!
          .Polygon([
            [0, -r, 0],
            [maxS + 0.5, -r, 0],
            [maxS + 0.5, r, 0],
            [0, r, 0],
          ])
          .on(cutPlane)
          .extrude(cutH);
        const movedCut = applyTransformToPart(cutCyl.fuse(cutBox));
        const rebuilt = filled.cut(movedCut);
        if (!rebuilt.isValid() || [...rebuilt.faces()].length === 0) return null;
        try {
          const healed = mergeSmoothSplits(rebuilt);
          if (healed.isValid() && [...healed.faces()].length > 0) return healed;
        } catch {
          // Fall back to unmerged rebuilt solid
        }
        return rebuilt;
      } catch {
        return null;
      }
    };

    const moveOneGroup = (targetPart: SmlibPart, seeds: Face[]): SmlibPart | null => {
      const grp = expandSmooth(seeds, true);
      try {
        return runMoveOn(targetPart, grp);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/tangentially, so it must be moved with it/i.test(msg)) {
          const slideRec = tryCylinderSlideMoveOn(targetPart, grp);
          if (slideRec) return slideRec;
          const tangentGroup = expandSmooth(grp, false);
          if (tangentGroup.length > grp.length) {
            try {
              return runMoveOn(targetPart, tangentGroup);
            } catch {
              const boolRec = tryBooleanFeatureMoveOn(targetPart, tangentGroup);
              if (boolRec) return boolRec;
            }
          }
        }
        return (
          tryUSlotMoveOn(targetPart, grp) ??
          tryBooleanFeatureMoveOn(targetPart, grp) ??
          tryCylinderSlideMoveOn(targetPart, grp)
        );
      }
    };

    let moved: SmlibPart;
    try {
      moved = runMoveOn(solid, initialGroup);
    } catch (err) {
      let recovered: SmlibPart | null = moveOneGroup(solid, selected);
      if (!recovered && selected.length > 1) {
        // Partition selected faces into edge-connected islands and move each island sequentially.
        const comps: Face[][] = [];
        const visited = new Set<number>();
        for (let i = 0; i < selected.length; i += 1) {
          if (visited.has(i)) continue;
          const comp: Face[] = [selected[i]];
          visited.add(i);
          const q: Face[] = [selected[i]];
          while (q.length > 0) {
            const cur = q.shift()!;
            for (const e of cur.edges()) {
              for (const adj of e.faces()) {
                const idx = selected.findIndex((s, j) => !visited.has(j) && s.equals(adj));
                if (idx >= 0) {
                  visited.add(idx);
                  comp.push(selected[idx]);
                  q.push(selected[idx]);
                }
              }
            }
          }
          comps.push(comp);
        }
        if (comps.length > 1) {
          // Run components that succeed natively with `moveFaces` first (e.g. an inner hole
          // inside a boss) before running Boolean-fallback components (e.g. trimming the boss).
          const rematch = (partIn: SmlibPart, comp: Face[]): Face[] => {
            const curFaces = [...partIn.faces()];
            const out: Face[] = [];
            for (const origF of comp) {
              const oc = origF.center();
              let bestF: Face | null = null;
              let bestD = Infinity;
              for (const cf of curFaces) {
                if (cf.geomType !== origF.geomType) continue;
                const fc = cf.center();
                const d = Math.hypot(fc.x - oc.x, fc.y - oc.y, fc.z - oc.z);
                if (d < bestD) {
                  bestD = d;
                  bestF = cf;
                }
              }
              if (bestF && bestD < 0.5 && !out.some((r) => r.equals(bestF!))) {
                out.push(bestF);
              }
            }
            return out;
          };
          const runOrdered = (order: Face[][]): SmlibPart | null => {
            let p = solid;
            for (const comp of order) {
              const seeds = rematch(p, comp);
              const nextP = seeds.length > 0 ? moveOneGroup(p, seeds) : null;
              if (!nextP) return null;
              p = nextP;
            }
            return p;
          };
          let curPart = solid;
          const nativeComps: Face[][] = [];
          const deferred: Face[][] = [];
          for (const comp of comps) {
            const seeds = rematch(curPart, comp);
            if (seeds.length === 0) {
              deferred.push(comp);
              continue;
            }
            try {
              curPart = runMoveOn(curPart, expandSmooth(seeds, true));
              nativeComps.push(comp);
            } catch {
              deferred.push(comp);
            }
          }
          let allOk = true;
          for (const comp of deferred) {
            const seeds = rematch(curPart, comp);
            const nextPart = seeds.length > 0 ? moveOneGroup(curPart, seeds) : null;
            if (!nextPart) {
              allOk = false;
              break;
            }
            curPart = nextPart;
          }
          if (allOk) {
            recovered = curPart;
          } else if (deferred.length > 0 && nativeComps.length > 0) {
            // Retry with Boolean-fallback components first (e.g. a lower U-slot before an
            // upper concentric hole whose bottom rim would otherwise sit coplanar on the step).
            recovered = runOrdered([...deferred, ...nativeComps]);
          } else if (deferred.length > 1) {
            // Retry deferred components in reverse order (e.g. move an inner through-hole
            // before trimming the outer semicircular boss that encloses it).
            recovered = runOrdered([...deferred].reverse());
          }
        }
      }
      if (!recovered) throw err;
      moved = recovered;
    }

    return { part: moved, shape: asShape(moved), nameTable: indexPart(moved) };
  }

  /**
   * Merge coplanar planar faces and coaxial cylindrical faces on a solid body
   * (scoped around `faces` when provided, falling back to full-body merge if needed).
   */
  public healCoplanarFaces(
    part: SmlibPart | ShapeHandle,
    faces?: { faceName?: string; at?: [number, number, number] }[],
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const solid = asPart(part);
    let focusBox: MergeFocusBox | undefined;
    if (faces && faces.length > 0) {
      const allFaces = [...solid.faces()];
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let matchedAny = false;
      for (const ref of faces) {
        const name = typeof ref.faceName === 'string' ? ref.faceName : '';
        const namedPool = name ? allFaces.filter((item) => item.name === name) : [];
        const pool = namedPool.length > 0 ? namedPool : allFaces;
        let chosen: Face | null = null;
        if (ref.at) {
          let bestDist = Infinity;
          for (const cand of pool) {
            const c = cand.center();
            const d = Math.hypot(c.x - ref.at[0], c.y - ref.at[1], c.z - ref.at[2]);
            if (d < bestDist) {
              bestDist = d;
              chosen = cand;
            }
          }
          if (namedPool.length === 0 && bestDist > 5.0) chosen = null;
        } else {
          chosen = pool[0] ?? null;
        }
        if (chosen) {
          const bb = chosen.bbox();
          minX = Math.min(minX, bb.min.x);
          minY = Math.min(minY, bb.min.y);
          minZ = Math.min(minZ, bb.min.z);
          maxX = Math.max(maxX, bb.max.x);
          maxY = Math.max(maxY, bb.max.y);
          maxZ = Math.max(maxZ, bb.max.z);
          matchedAny = true;
        }
      }
      if (matchedAny) {
        focusBox = expandFocusBox({ min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }, 2.0);
      }
    }

    const beforeCount = [...solid.faces()].length;
    let healed = mergeSmoothSplits(solid, focusBox);
    if (focusBox && [...healed.faces()].length >= beforeCount) {
      healed = mergeSmoothSplits(solid);
    }
    return { part: healed, shape: asShape(healed), nameTable: indexPart(healed) };
  }

  /**
   * Remove (defeature) selected faces from a solid and heal the surrounding geometry.
   * Automatically includes tangent sibling cylinder/cone faces (e.g., split hole halves)
   * and strips touching fillet rounds first so filleted holes heal cleanly.
   */
  public removeNamedFaces(
    part: SmlibPart | ShapeHandle,
    faces: { faceName?: string; at?: [number, number, number] }[],
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const solid = asPart(part);
    const allFaces = [...solid.faces()];
    const selected: Face[] = [];

    for (const ref of faces) {
      const name = typeof ref.faceName === 'string' ? ref.faceName : '';
      const namedPool = name ? allFaces.filter((item) => item.name === name) : [];
      const pool = namedPool.length > 0 ? namedPool : allFaces;
      if (pool.length === 0) continue;

      let chosen: Face | null = null;
      if (ref.at) {
        let bestDist = Infinity;
        for (const candidate of pool) {
          const center = candidate.center();
          const dist = Math.hypot(center.x - ref.at[0], center.y - ref.at[1], center.z - ref.at[2]);
          if (dist < bestDist) {
            bestDist = dist;
            chosen = candidate;
          }
        }
        if (namedPool.length === 0 && bestDist > 5.0) chosen = null;
      } else {
        chosen = pool[0] ?? null;
      }

      if (chosen && selected.every((existing) => !existing.equals(chosen!))) {
        selected.push(chosen);
      }
    }

    if (selected.length === 0) {
      throw new Error('Could not find the selected faces on that solid anymore.');
    }

    const allFillets =
      selected.some((f) => f.geomType !== 'plane') ||
      selected.some((f) => {
        try {
          return [...f.neighbors()].some((nb) => nb.geomType !== 'plane');
        } catch {
          return true;
        }
      })
        ? filletFaces(solid)
        : [];
    const isFilletFace = (f: Face) => allFillets.some((rf) => rf.equals(f));

    // Expand smooth-connected cylinder/cone siblings (e.g. two half-cylinder faces forming one hole)
    const expanded: Face[] = [...selected];
    const queue: Face[] = selected.filter((f) => f.geomType === 'cylinder' || f.geomType === 'cone');
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const edge of cur.edges()) {
        let smooth = false;
        try {
          smooth = edge.convexity === 'smooth';
        } catch {
          smooth = false;
        }
        if (!smooth) continue;
        for (const adj of edge.faces()) {
          if (adj.equals(cur)) continue;
          if (adj.geomType !== cur.geomType) continue;
          if (isFilletFace(adj)) continue;
          if (!expanded.some((existing) => existing.equals(adj))) {
            expanded.push(adj);
            queue.push(adj);
          }
        }
      }
    }

    const isNonBenignCheck = (c: { message: string }) => !/EvalSTEP|EvalNurb/i.test(c.message);
    const beforeProblemCounts = new Map<string, number>();
    try {
      for (const c of solid.check()) {
        if (!isNonBenignCheck(c)) continue;
        beforeProblemCounts.set(c.message, (beforeProblemCounts.get(c.message) ?? 0) + 1);
      }
    } catch {
      // Ignore check failures on the input solid
    }

    const beforeCount = allFaces.length;
    const beforeVol = solid.volume;
    const changed = (candidate: SmlibPart): boolean => {
      try {
        if (!candidate.isValid()) return false;
        const afterProblemCounts = new Map<string, number>();
        for (const c of candidate.check()) {
          if (!isNonBenignCheck(c)) continue;
          const next = (afterProblemCounts.get(c.message) ?? 0) + 1;
          afterProblemCounts.set(c.message, next);
          if (next > (beforeProblemCounts.get(c.message) ?? 0)) {
            return false;
          }
        }
        const count = [...candidate.faces()].length;
        if (count === 0) return false;
        return count !== beforeCount || Math.abs(candidate.volume - beforeVol) > 1e-4;
      } catch {
        return false;
      }
    };

    // Only strip fillets that blend directly with a cylindrical/conical hole (smooth/concave edges).
    // Never grab host perimeter fillets that a flat pocket wall happens to cross at a convex rim.
    const touchingFillets: Face[] = [];
    if (allFillets.length > 0) {
      for (const f of expanded) {
        if (isFilletFace(f)) continue;
        if (f.geomType !== 'cylinder' && f.geomType !== 'cone') continue;
        for (const edge of f.edges()) {
          let conv = '';
          try {
            conv = edge.convexity;
          } catch {
            conv = '';
          }
          if (conv !== 'smooth' && conv !== 'concave') continue;
          for (const adj of edge.faces()) {
            if (adj.equals(f)) continue;
            if (isFilletFace(adj) && !touchingFillets.some((tf) => tf.equals(adj))) {
              touchingFillets.push(adj);
            }
          }
        }
      }
    }

    let result: SmlibPart | null = null;
    let lastError: unknown = null;
    const runDefeature = <T>(fn: () => T): T => this.withDefeatureDeadline(4, fn);

    if (touchingFillets.length > 0) {
      try {
        const noFillet = runDefeature(() => solid.removeFillets(touchingFillets));
        const nfFaces = [...noFillet.faces()];
        const remaining: Face[] = [];
        for (const orig of expanded) {
          const oc = orig.center();
          const match = nfFaces
            .filter((f) => f.geomType === orig.geomType)
            .sort((a, b) => a.distanceTo(oc) - b.distanceTo(oc))[0];
          if (match && !remaining.some((r) => r.equals(match))) {
            remaining.push(match);
          }
        }
        if (remaining.length === 0) {
          throw new Error('Could not re-match hole faces after removing fillets.');
        }
        const candidate = runDefeature(() => noFillet.removeFaces(remaining));
        if (changed(candidate)) result = candidate;
      } catch (err) {
        lastError = err;
        try {
          const candidate = runDefeature(() => solid.removeFaces([...expanded, ...touchingFillets]));
          if (changed(candidate)) result = candidate;
        } catch (err2) {
          lastError = err2;
        }
      }
    }

    if (!result && selected.length === 1 && !isFilletFace(selected[0]) && !isChamferFace(selected[0])) {
      // Check if this single wall is part of a closed concave-connected hole/pocket/cutout
      // (triangle, square, blind pocket, or curved cutout on a cylindrical trough).
      const pocketGroup = findConcavePocketGroup(solid, selected[0]);
      if (pocketGroup && pocketGroup.length > expanded.length) {
        try {
          const candidate = runDefeature(() => solid.removeFaces(pocketGroup));
          if (changed(candidate)) result = candidate;
        } catch (err) {
          lastError = err;
        }
      }
    }

    if (!result) {
      try {
        const candidate = runDefeature(() => solid.removeFaces(expanded));
        if (changed(candidate)) result = candidate;
      } catch (error) {
        lastError = error;
      }
      // Deleting fillet faces directly can fail removeFaces (or return an invalid B-Rep) when removeFillets heals them sharp.
      if (!result && expanded.every((f) => isFilletFace(f))) {
        try {
          const cleaned = runDefeature(() => solid.removeFillets(expanded));
          if (changed(cleaned)) result = cleaned;
        } catch (err2) {
          lastError = err2;
        }
      }
    }

    if (!result && selected.length === 1 && isFilletFace(selected[0])) {
      const healed = healFilletFace(this.smlib, solid, selected[0]);
      if (healed && changed(healed)) result = healed;
      // A rounded U-trough floor tangent to side pocket walls is classified as a fillet by curvature;
      // if removing the single fillet fails, heal the entire recessed pocket when clicked directly.
      if (!result) {
        const pocketGroup = findConcavePocketGroup(solid, selected[0]);
        if (pocketGroup && pocketGroup.length > expanded.length) {
          try {
            const candidate = runDefeature(() => solid.removeFaces(pocketGroup));
            if (changed(candidate)) result = candidate;
          } catch (err) {
            lastError = err;
          }
        }
      }
    }

    if (!result && selected.length === 1 && selected[0].geomType === 'cylinder') {
      const healed = healPlaneCylinderFilletFace(this.smlib, solid, selected[0]);
      if (healed && changed(healed)) result = healed;
    }

    if (!result && selected.length === 1 && !selected[0].isPlanar) {
      const healed = healProtrudingCurvedLipFace(this.smlib, solid, selected[0]);
      if (healed && changed(healed)) result = healed;
    }

    if (!result && selected.length === 1 && selected[0].isPlanar) {
      // Single chamfer face that needs its connected chamfer loop (e.g. mitered corners)
      const chamferChain = findChamferChain(solid, selected[0]);
      if (chamferChain.length > 1) {
        try {
          const candidate = runDefeature(() => solid.removeFaces(chamferChain));
          if (changed(candidate)) result = candidate;
        } catch (err) {
          lastError = err;
        }
      }
      if (!result) {
        const healed = healConcaveChamferFace(this.smlib, solid, selected[0]);
        if (healed && changed(healed)) result = healed;
      }
      if (!result) {
        const healed = healConvexChamferFace(this.smlib, solid, selected[0]);
        if (healed && changed(healed)) result = healed;
      }
      if (!result) {
        const healed = healPlanarCornerFace(this.smlib, solid, selected[0]);
        if (healed && changed(healed)) result = healed;
      }
    }

    if (!result) {
      if (lastError instanceof Error) throw lastError;
      throw new Error('Could not remove the selected face(s): surrounding faces cannot heal cleanly.');
    }

    return { part: result, shape: asShape(result), nameTable: indexPart(result) };
  }

  /**
   * Extrude one or more coplanar loops. Symmetric uses both sides.
   * Any other span is one prism shifted along the plane normal.
   */
  public extrudeProfiles(
    frame: ProfileFrame,
    loops: {
      uv: [number, number][];
      holes?: [number, number][][];
      edgeIds?: string[];
      splineIds?: ReadonlySet<string>;
    }[],
    range: ExtrudeRange,
    naming?: { featureId: string; planeTag: string; curveHints?: { id: string; point: [number, number, number] }[] },
    options?: { polygonOnly?: boolean; polygonOnlyIndices?: ReadonlySet<number> },
  ): ShapeHandle {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (loops.length === 0) throw new Error('Extrude needs a closed profile.');
    const host = hostPlane(this.smlib, frame);
    const polygonOnly = options?.polygonOnly === true;
    const polygonOnlyIndices = options?.polygonOnlyIndices;
    const sketchOf = (
      loop: {
        uv: [number, number][];
        holes?: [number, number][][];
        edgeIds?: string[];
        splineIds?: ReadonlySet<string>;
      },
      idx: number,
    ) =>
      buildRegionWithHoles(
        this.smlib!,
        host,
        loop.uv,
        loop.holes,
        loop.edgeIds,
        loop.splineIds,
        polygonOnly || Boolean(polygonOnlyIndices?.has(idx)),
      );

    const depth = range.end - range.start;
    if (depth < 1e-9) throw new Error('Extrude distance must not be zero.');
    const t1 = range.taperDeg ?? 0;
    const t2 = range.taper2Deg ?? t1;
    const hasTaper = Math.abs(t1) > 1e-4 || Math.abs(t2) > 1e-4;
    const extrudeSketchRegion = (reg: import('@classcad/smlibwasm').Sketch): SmlibPart => {
      if (range.both) {
        return reg.extrude(depth / 2, hasTaper ? { both: true, taper: -t1 } : { both: true });
      }
      if (hasTaper && range.start < -1e-9 && range.end > 1e-9) {
        const p1 = reg.extrude(range.end, Math.abs(t1) > 1e-4 ? { taper: -t1 } : undefined);
        const p2 = reg.extrude(range.start, Math.abs(t2) > 1e-4 ? { taper: -t2 } : undefined);
        return p1.fuse(p2);
      }
      if (hasTaper && Math.abs(range.end) < 1e-9 && range.start < -1e-9) {
        return reg.extrude(range.start, { taper: -t1 });
      }
      let out = reg.extrude(depth, hasTaper ? { taper: -t1 } : undefined);
      if (Math.abs(range.start) > 1e-9) {
        const n = host.normal;
        out = out.translate(n.x * range.start, n.y * range.start, n.z * range.start);
      }
      return out;
    };

    let part: SmlibPart;
    let failedPrimaryPart: SmlibPart | null = null;
    try {
      let region = sketchOf(loops[0], 0);
      for (let i = 1; i < loops.length; i++) region = region.fuse(sketchOf(loops[i], i));
      part = extrudeSketchRegion(region);
      if (loops.length > 1 && !part.isValid()) {
        failedPrimaryPart = part;
        throw new Error('extrude: multi-profile 2D fuse produced an invalid solid');
      }
    } catch (extrudeErr) {
      let recovered: SmlibPart | null = null;
      const hasSmoothSplines = loops.some((l) => l.splineIds && l.splineIds.size > 0);
      const unionVolumeConsistent = (merged: SmlibPart, pieces: SmlibPart[]): boolean => {
        if (!merged.isValid()) return false;
        if (pieces.length <= 1) return true;
        // Measure discarded pieces ONLY AFTER fuse() has completed (measuring refits trim curves
        // in SMLib, so operands must never be measured before being passed to fuse()).
        let sumVol = 0;
        let maxVol = 0;
        for (const p of pieces) {
          const pv = p.volume;
          if (!Number.isFinite(pv) || pv <= 0) return true;
          sumVol += pv;
          if (pv > maxVol) maxVol = pv;
        }
        const v = merged.volume;
        if (!Number.isFinite(v) || v <= 0) return false;
        // Set-theoretic union bound: vol(A ∪ B) must stay within [max(vol), sum(vol)].
        // Rejects degenerate 3D booleans where SMLib swallows an unselected interior void
        // (e.g. filling the hollow lens between two point-touching circular crescents).
        return v >= maxVol * (1 - 1e-3) - 1e-3 && v <= sumVol * (1 + 1e-3) + 1e-3;
      };
      const try3DMultiPrism = (): SmlibPart | null => {
        try {
          let builtMulti: SmlibPart | null = null;
          const pieces: SmlibPart[] = [];
          for (let li = 0; li < loops.length; li++) {
            const piece = extrudeSketchRegion(sketchOf(loops[li], li));
            pieces.push(piece);
            if (!builtMulti) {
              builtMulti = piece;
            } else {
              try {
                builtMulti = builtMulti.fuse(piece);
              } catch {
                builtMulti = asPart(this.fuseFlush(asShape(builtMulti), asShape(piece), false));
              }
            }
          }
          return builtMulti && unionVolumeConsistent(builtMulti, pieces) ? builtMulti : null;
        } catch {
          return null;
        }
      };
      // When any profile contains smooth NURBS splines, try 3D per-profile extrude + fuse FIRST
      // so splines stay exact smooth B-spline surfaces instead of being flattened into dozens of
      // planar strip facets by 2D polygon union (Clipper2).
      if (loops.length > 1 && hasSmoothSplines) {
        recovered = try3DMultiPrism();
      }
      // Fallback 1a: when multiple 2D profiles fail SMLib 2D sheet-fuse / multi-region extrude
      // (e.g. many adjacent edge-sharing or tangent sketch regions), boolean-union them in 2D
      // first to dissolve internal shared edges and extrude the resulting clean region(s).
      if (!recovered && loops.length > 1) {
        try {
          const unioned = unionProfiles2D(loops);
          if (unioned && unioned.length > 0) {
            // Preserve original sketch edgeIds (splines + arcs + lines) across 2D Clipper2 union
            // so spline and arc boundaries stay single smooth NURBS/cylindrical faces instead of
            // collapsing into dozens of flat vertical strip facets.
            let allSplineIds: Set<string> | undefined;
            const origSegs: { ax: number; ay: number; bx: number; by: number; eid: string }[] = [];
            if (hasSmoothSplines) {
              allSplineIds = new Set<string>();
              for (const l of loops) {
                if (l.splineIds) {
                  for (const sid of l.splineIds) allSplineIds.add(sid);
                }
                if (!l.edgeIds || l.edgeIds.length !== l.uv.length) continue;
                const n = l.uv.length;
                for (let k = 0; k < n; k += 1) {
                  const eid = l.edgeIds[k];
                  if (!eid) continue;
                  const a = l.uv[k]!;
                  const b = l.uv[(k + 1) % n]!;
                  origSegs.push({ ax: a[0], ay: a[1], bx: b[0], by: b[1], eid });
                }
              }
            }
            const recoverEdgeIds = (uv: [number, number][]): string[] | undefined => {
              if (!allSplineIds || origSegs.length === 0) return undefined;
              const n = uv.length;
              const out: string[] = new Array(n);
              let anySpline = false;
              const tol2 = 1e-4; // 0.01 mm squared
              for (let k = 0; k < n; k += 1) {
                const a = uv[k]!;
                const b = uv[(k + 1) % n]!;
                const mx = 0.5 * (a[0] + b[0]);
                const my = 0.5 * (a[1] + b[1]);
                let matched = `u_${k}`;
                for (const seg of origSegs) {
                  const smx = 0.5 * (seg.ax + seg.bx);
                  const smy = 0.5 * (seg.ay + seg.by);
                  const dm2 = (mx - smx) * (mx - smx) + (my - smy) * (my - smy);
                  if (dm2 <= tol2) {
                    matched = seg.eid;
                    if (allSplineIds.has(seg.eid)) anySpline = true;
                    break;
                  }
                }
                out[k] = matched;
              }
              return anySpline ? out : undefined;
            };
            let builtUnion: SmlibPart | null = null;
            const pieces: SmlibPart[] = [];
            for (const uLoop of unioned) {
              const uEdgeIds = recoverEdgeIds(uLoop.uv);
              const piece = extrudeSketchRegion(
                buildRegionWithHoles(
                  this.smlib,
                  host,
                  uLoop.uv,
                  uLoop.holes,
                  uEdgeIds,
                  uEdgeIds ? allSplineIds : undefined,
                  polygonOnly,
                ),
              );
              pieces.push(piece);
              builtUnion = builtUnion ? builtUnion.fuse(piece) : piece;
            }
            if (builtUnion && unionVolumeConsistent(builtUnion, pieces)) {
              recovered = builtUnion;
            }
          }
        } catch {
          recovered = null;
        }
      }
      // Fallback 1b: extrude each profile individually and union the resulting 3D prisms.
      if (!recovered && loops.length > 1 && !hasSmoothSplines) {
        recovered = try3DMultiPrism();
      }
      // Fallback 1c: if the regions could not be merged into a single manifold solid (e.g.
      // point-touching profiles enclosing an unselected interior hole), return the exact
      // multi-lump extrusion when every individual lump is a valid closed manifold solid
      // (`regen.ts` splits the lumps into separate bodies).
      if (!recovered && failedPrimaryPart) {
        try {
          const lumps = [...failedPrimaryPart.solids()];
          if (
            lumps.length > 1 &&
            failedPrimaryPart.check().length === 0 &&
            lumps.every((s) => s.isValid())
          ) {
            recovered = failedPrimaryPart;
          }
        } catch {
          // Not a clean multi-lump solid.
        }
      }
      if (recovered) {
        part = recovered;
      } else {
        // Fallback 2: for profiles where an inner hole touches the outer boundary at a tangent pinch
        // vertex (SMLib rejects non-manifold pinch faces on 2D extrude): extrude outer solid(s)
        // and boolean-subtract the extruded hole solid(s) in 3D.
        const decomposedLoops = loops.map((l) => {
          const { outers, innerHoles } = decomposePinchedPolygon(l.uv);
          return { outers, allHoles: [...(l.holes ?? []), ...innerHoles] };
        });
        const hasAnyHole = decomposedLoops.some((d) => d.allHoles.length > 0 || d.outers.length > 1);
        if (!hasAnyHole || hasTaper) throw extrudeErr;
        let built: SmlibPart | null = null;
        const n = host.normal;
        for (const { outers, allHoles } of decomposedLoops) {
          const holeClusters = clusterOverlappingPolys2D(allHoles);
          for (const outer of outers) {
            let piece = extrudeSketchRegion(buildRegion(this.smlib, host, outer));
            for (const cluster of holeClusters) {
              // Slightly over-extend the hole prism along the extrude normal so coplanar cap cuts are clean.
              // Combine overlapping holes in each cluster BEFORE cutting so SMLib never cuts parallel overlapping tools.
              const pad = 0.05;
              const shift = (range.both ? -depth / 2 : range.start) - pad;
              let clusterSolid: SmlibPart | null = null;
              for (const hole of cluster) {
                const holeRegion = buildRegion(this.smlib, host, hole);
                let holeSolid = holeRegion.extrude(depth + pad * 2);
                holeSolid = holeSolid.translate(n.x * shift, n.y * shift, n.z * shift);
                clusterSolid = clusterSolid ? clusterSolid.fuse(holeSolid) : holeSolid;
              }
              if (clusterSolid) {
                piece = piece.cut(clusterSolid);
              }
            }
            built = built ? built.fuse(piece) : piece;
          }
        }
        if (!built) throw extrudeErr;
        part = built;
      }
    }
    if (naming) {
      const n = host.normal;
      part = this.nameFacesAlong(part, naming.featureId, n.x, n.y, n.z, naming.planeTag, naming.curveHints);
    }
    return asShape(part);
  }

  /**
   * Wrap 2D glyph regions (outer ring + holes) onto a curved/planar solid face,
   * split the face along each glyph's wrapped contours, thicken normal to the surface,
   * and batch-fuse (depth > 0) or batch-cut (depth < 0) into `shape`.
   * Returns updated shape plus per-region fallback indices for any glyph that could not wrap.
   */
  /**
   * For a standalone single-face NURBS sphere, rotate it around its own center so its
   * +X seam meridian sits 180° opposite `awayFromWorld` (and its poles 90° away).
   * Geometrically identical, but prevents wrap/split/Boolean operations across the
   * +X seam from slicing letters in half or pinching the sphere surface.
   */
  public reorientSphereSeamAway(
    shape: ShapeHandle,
    awayFromWorld: [number, number, number],
  ): ShapeHandle {
    if (!this.smlib) return shape;
    const smlib = this.smlib;
    const part = asPart(shape);
    const faces = [...part.faces()];
    if (faces.length !== 1 || faces[0]!.geomType !== 'sphere') return shape;
    const targetFace = faces[0]!;
    try {
      const info = (targetFace as any)._surfaceInfo?.();
      const o = info?.placement?.origin;
      const sCenter: [number, number, number] | null =
        Array.isArray(o) && o.length >= 3
          ? [Number(o[0]), Number(o[1]), Number(o[2])]
          : null;
      const sRadius = Number((targetFace as any).radius) || 0;
      if (!sCenter || !(sRadius > 1e-4)) return shape;
      const rx = awayFromWorld[0] - sCenter[0];
      const ry = awayFromWorld[1] - sCenter[1];
      const rz = awayFromWorld[2] - sCenter[2];
      const rLen = Math.hypot(rx, ry, rz);
      if (rLen < 1e-6) return shape;
      const backX = -rx / rLen;
      const backY = -ry / rLen;
      const backZ = -rz / rLen;
      let cleanSphere = smlib.Sphere(sRadius);
      if (backX < -0.9999) {
        cleanSphere = cleanSphere.rotate(smlib.Axis.Z, 180);
      } else if (backX < 0.9999) {
        const axY = -backZ;
        const axZ = backY;
        const axLen = Math.hypot(axY, axZ);
        if (axLen > 1e-6) {
          const deg = (Math.acos(Math.max(-1, Math.min(1, backX))) * 180) / Math.PI;
          cleanSphere = cleanSphere.rotate(
            new smlib.Axis([0, 0, 0], [0, axY / axLen, axZ / axLen]),
            deg,
          );
        }
      }
      if (sCenter[0] !== 0 || sCenter[1] !== 0 || sCenter[2] !== 0) {
        cleanSphere = cleanSphere.translate(sCenter[0], sCenter[1], sCenter[2]);
      }
      const origName = targetFace.name;
      if (origName) {
        cleanSphere = cleanSphere.named(origName, { faces: [...cleanSphere.faces()] });
      }
      return asShape(cleanSphere);
    } catch {
      return shape;
    }
  }

  public wrapTextRegionsOnFace(
    shape: ShapeHandle,
    faceRef: { faceName?: string; at: [number, number, number]; preferCurved?: boolean },
    frame: {
      kind?: string;
      center?: [number, number, number];
      radius?: number;
      origin: [number, number, number];
      uDir: [number, number, number];
      vDir: [number, number, number];
    },
    items: {
      region: { uv: [number, number][]; holes: [number, number][][] };
      sampleWorld: [number, number, number];
    }[],
    depth: number,
  ): { shape: ShapeHandle; failedIndices: number[] } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const smlib = this.smlib;
    let part = asPart(shape);
    const allFaces = [...part.faces()];
    if (allFaces.length === 0) {
      return { shape, failedIndices: items.map((_, i) => i) };
    }

    const namedPool = faceRef.faceName ? allFaces.filter((f) => f.name === faceRef.faceName) : [];
    const curvedPool =
      namedPool.length === 0 && faceRef.preferCurved
        ? allFaces.filter((f) => f.geomType !== 'plane')
        : [];
    const pool = namedPool.length > 0 ? namedPool : curvedPool.length > 0 ? curvedPool : allFaces;
    let targetFace = pool[0]!;
    if (pool.length > 1) {
      let bestDist = Infinity;
      for (const cand of pool) {
        const d = cand.distanceTo(faceRef.at);
        if (d < bestDist) {
          bestDist = d;
          targetFace = cand;
        }
      }
    }

    // SMLib's NURBS sphere has a seam meridian along +X and poles along ±Z. Wrapping or
    // booleaning text across that seam slices letters in half and pinches the sphere surface.
    // Build a geometrically identical sphere rotated so its +X seam sits 180° opposite the
    // text origin (and its poles 90° away), use it for clean wrap/split, and for standalone
    // spheres replace `part` (preserving its face name) so the fuse/cut never crosses the seam.
    let wrapFace = targetFace;
    if (targetFace.geomType === 'sphere') {
      try {
        const sCenter: [number, number, number] | null =
          frame.kind === 'sphere' && frame.center
            ? frame.center
            : (() => {
                const info = (targetFace as any)._surfaceInfo?.();
                const o = info?.placement?.origin;
                return Array.isArray(o) && o.length >= 3 ? ([Number(o[0]), Number(o[1]), Number(o[2])] as [number, number, number]) : null;
              })();
        const sRadius: number =
          frame.kind === 'sphere' && typeof frame.radius === 'number' && frame.radius > 1e-4
            ? frame.radius
            : Number((targetFace as any).radius) || 0;
        if (sCenter && sRadius > 1e-4) {
          const rx = frame.origin[0] - sCenter[0];
          const ry = frame.origin[1] - sCenter[1];
          const rz = frame.origin[2] - sCenter[2];
          const rLen = Math.hypot(rx, ry, rz);
          if (rLen > 1e-6) {
            const backX = -rx / rLen;
            const backY = -ry / rLen;
            const backZ = -rz / rLen;
            let cleanSphere = smlib.Sphere(sRadius);
            if (backX < -0.9999) {
              cleanSphere = cleanSphere.rotate(smlib.Axis.Z, 180);
            } else if (backX < 0.9999) {
              const axY = -backZ;
              const axZ = backY;
              const axLen = Math.hypot(axY, axZ);
              if (axLen > 1e-6) {
                const deg = (Math.acos(Math.max(-1, Math.min(1, backX))) * 180) / Math.PI;
                cleanSphere = cleanSphere.rotate(
                  new smlib.Axis([0, 0, 0], [0, axY / axLen, axZ / axLen]),
                  deg,
                );
              }
            }
            if (sCenter[0] !== 0 || sCenter[1] !== 0 || sCenter[2] !== 0) {
              cleanSphere = cleanSphere.translate(sCenter[0], sCenter[1], sCenter[2]);
            }
            const cleanFaces = [...cleanSphere.faces()];
            if (cleanFaces.length === 1) {
              if (allFaces.length === 1) {
                const origName = targetFace.name;
                if (origName) {
                  cleanSphere = cleanSphere.named(origName, { faces: cleanFaces });
                }
                part = cleanSphere;
                wrapFace = [...part.faces()][0]!;
              } else {
                wrapFace = cleanFaces[0]!;
              }
            }
          }
        }
      } catch {
        // Fall back to original targetFace if sphere info is unavailable.
      }
    }

    // Verify SMLib wrap's +Y direction (cross(faceNormal, uDir)) matches our frame.vDir; flip Y if negated.
    const fn = wrapFace.normalAt(frame.origin);
    const crossX = fn.y * frame.uDir[2] - fn.z * frame.uDir[1];
    const crossY = fn.z * frame.uDir[0] - fn.x * frame.uDir[2];
    const crossZ = fn.x * frame.uDir[1] - fn.y * frame.uDir[0];
    const flipV = crossX * frame.vDir[0] + crossY * frame.vDir[1] + crossZ * frame.vDir[2] < 0 ? -1 : 1;

    const toWrapInput = (ring: [number, number][]) => {
      const simplified = simplifyClosedRingDP(
        ring.map(([u, v]) => [u, v * flipV] as [number, number]),
        0.055,
      );
      const arcEdges = loopToEdges(smlib, simplified);
      if (arcEdges && arcEdges.length >= 2) {
        try {
          return new smlib.Wire(arcEdges);
        } catch {}
      }
      return smlib.Polygon(...simplified.map(([u, v]) => [u, v, 0] as [number, number, number]));
    };

    const mag = Math.abs(depth);
    const failedIndices: number[] = [];
    const builtFaces: { idx: number; face: any }[] = [];

    for (let idx = 0; idx < items.length; idx += 1) {
      const { region, sampleWorld } = items[idx]!;
      try {
        const directEdges: any[] = [];
        const wrapRing = (ring: [number, number][]) => {
          const wrapped = wrapFace.wrap(toWrapInput(ring), frame.origin, { direction: frame.uDir });
          for (const e of wrapped) directEdges.push(e);
        };
        wrapRing(region.uv);
        for (const h of region.holes) wrapRing(h);
        if (directEdges.length === 0) {
          failedIndices.push(idx);
          continue;
        }

        let splitFaces: any;
        try {
          splitFaces = wrapFace.split(directEdges);
        } catch {
          const projected = wrapFace.project(new smlib.Wire(directEdges));
          splitFaces = wrapFace.split(projected);
        }

        const count = splitFaces.length;
        if (count < 2) {
          failedIndices.push(idx);
          continue;
        }

        let bestFace: any = null;
        let bestDist = Infinity;
        let bestArea = Infinity;
        let maxArea = -1;
        const candidates: { f: any; area: number; dist: number }[] = [];
        for (let i = 0; i < count; i += 1) {
          const f = splitFaces.at(i);
          const area = f.area;
          if (area > maxArea) maxArea = area;
          candidates.push({ f, area, dist: f.distanceTo(sampleWorld) });
        }
        for (const c of candidates) {
          if (c.area >= maxArea * 0.999 && candidates.length > 1) continue;
          if (c.dist < bestDist - 1e-4 || (Math.abs(c.dist - bestDist) <= 1e-4 && c.area < bestArea)) {
            bestDist = c.dist;
            bestArea = c.area;
            bestFace = c.f;
          }
        }
        if (!bestFace) {
          failedIndices.push(idx);
          continue;
        }
        builtFaces.push({ idx, face: bestFace });
      } catch {
        failedIndices.push(idx);
      }
    }

    if (builtFaces.length > 0) {
      let batchApplied = false;
      try {
        let combinedShell = builtFaces[0]!.face.toShell();
        if (builtFaces.length > 1) {
          combinedShell = combinedShell.fuse(builtFaces.slice(1).map((b) => b.face.toShell()));
        }
        const batchThick = combinedShell.thicken(mag * 2, { both: true });
        part = depth >= 0 ? part.fuse(batchThick) : part.cut(batchThick);
        batchApplied = true;
      } catch {
        batchApplied = false;
      }

      if (!batchApplied) {
        const builtTools: { idx: number; solid: any }[] = [];
        for (const item of builtFaces) {
          try {
            builtTools.push({ idx: item.idx, solid: item.face.toShell().thicken(mag * 2, { both: true }) });
          } catch {
            failedIndices.push(item.idx);
          }
        }
        if (builtTools.length > 0) {
          const solids = builtTools.map((t) => t.solid);
          try {
            part = depth >= 0 ? part.fuse(...solids) : part.cut(...solids);
          } catch {
            for (const item of builtTools) {
              try {
                part = depth >= 0 ? part.fuse(item.solid) : part.cut(item.solid);
              } catch {
                failedIndices.push(item.idx);
              }
            }
          }
        }
      }
    }

    return { shape: asShape(part), failedIndices };
  }

  /**
   * Project 2D glyph regions along a locked Front View direction onto a solid body,
   * trimming against the body's concentric offset shell so top/bottom follow the surface curvature
   * while walls stay parallel to the Front View camera rays.
   */
  public projectViewTextRegionOnBody(
    shape: ShapeHandle,
    viewFrame: {
      origin: [number, number, number];
      uDir: [number, number, number];
      vDir: [number, number, number];
      normal: [number, number, number];
    },
    region: { uv: [number, number][]; holes: [number, number][][] },
    depth: number,
    insetSpan: number,
    naming?: { featureId: string; planeTag: string },
    cachedShellBound?: ShapeHandle,
  ): { shape: ShapeHandle; shellBound: ShapeHandle } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const part = asPart(shape);
    const outReach = Math.max(2, Math.abs(depth) + 4);
    const inReach = Math.max(3, insetSpan);
    const prism = asPart(
      this.extrudeProfiles(
        { origin: viewFrame.origin, x: viewFrame.uDir, normal: viewFrame.normal },
        [region],
        { start: -inReach, end: outReach, both: false },
        naming,
      ),
    );

    const shellBound = cachedShellBound
      ? asPart(cachedShellBound)
      : part.offset(depth, { corners: 'round' });

    const result =
      depth >= 0
        ? part.fuse(prism.intersect(shellBound))
        : part.cut(prism.cut(shellBound));
    return { shape: asShape(result), shellBound: asShape(shellBound) };
  }

  /**
   * Revolve one or more coplanar closed loops around an axis parallel to their plane.
   */
  public revolveProfiles(
    frame: ProfileFrame,
    loops: { uv: [number, number][]; holes?: [number, number][][] }[],
    axis: { origin: [number, number, number]; dir: [number, number, number] },
    startAngleDeg: number,
    sweepAngleDeg: number,
    naming?: { featureId: string; planeTag: string },
  ): ShapeHandle {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (loops.length === 0) throw new Error('Revolve needs a closed profile.');
    if (Math.abs(sweepAngleDeg) < 1e-4) throw new Error('Revolve angle must not be zero.');
    const host = hostPlane(this.smlib, frame);
    const snapped = snapRevolveToPlane(frame, loops, axis);
    const sketchOf = (loop: { uv: [number, number][]; holes?: [number, number][][] }) =>
      buildRegionWithHoles(this.smlib!, host, loop.uv, loop.holes);
    let region = sketchOf(snapped.loops[0]);
    for (let i = 1; i < snapped.loops.length; i++) region = region.fuse(sketchOf(snapped.loops[i]));

    const ax = new this.smlib.Axis(snapped.axis.origin, snapped.axis.dir);
    let part = region.revolve(ax, sweepAngleDeg);
    if (Math.abs(startAngleDeg) > 1e-6 && Math.abs(Math.abs(sweepAngleDeg) - 360) > 0.01) {
      part = part.rotate(ax, startAngleDeg);
    }
    if (naming) {
      part = this.nameRevolvedFaces(part, naming.featureId, naming.planeTag);
    }
    return asShape(part);
  }

  /**
   * Revolve a named planar face of an existing solid around an axis.
   */
  public revolveNamedFace(
    shape: ShapeHandle,
    faceName: string,
    at: [number, number, number] | undefined,
    axis: { origin: [number, number, number]; dir: [number, number, number] },
    startAngleDeg: number,
    sweepAngleDeg: number,
    naming?: { featureId: string; planeTag: string },
  ): ShapeHandle {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (Math.abs(sweepAngleDeg) < 1e-4) throw new Error('Revolve angle must not be zero.');
    const solid = asPart(shape);
    const allFaces = [...solid.faces()];
    const pool = faceName ? allFaces.filter((f) => f.name === faceName) : allFaces;
    if (pool.length === 0) throw new Error('Selected face was not found.');
    let face = pool[0];
    if (at && pool.length > 1) {
      let bestDist = Infinity;
      for (const candidate of pool) {
        const c = candidate.center();
        const dist = Math.hypot(c.x - at[0], c.y - at[1], c.z - at[2]);
        if (dist < bestDist) {
          bestDist = dist;
          face = candidate;
        }
      }
    }
    if (!face.isPlanar) {
      throw new Error('Revolve requires a planar face or closed sketch loop.');
    }
    const region = face.toSketch();
    const faceNormal = face.normalAt();
    const faceCenter = face.center();
    const facePlaneAxis = projectAxisIntoPlane(
      axis,
      [faceCenter.x, faceCenter.y, faceCenter.z],
      [faceNormal.x, faceNormal.y, faceNormal.z],
    );
    const ax = new this.smlib.Axis(facePlaneAxis.origin, facePlaneAxis.dir);
    let part = region.revolve(ax, sweepAngleDeg);
    if (Math.abs(startAngleDeg) > 1e-6 && Math.abs(Math.abs(sweepAngleDeg) - 360) > 0.01) {
      part = part.rotate(ax, startAngleDeg);
    }
    if (naming) {
      part = this.nameRevolvedFaces(part, naming.featureId, naming.planeTag);
    }
    return asShape(part);
  }

  /**
   * A solid through an ordered list of closed sections: sketch loops on their own planes,
   * or planar faces of existing bodies. The kernel work and the face names are in ./loft.
   */
  public loftSections(
    sections: LoftSectionSpec[],
    options: LoftKernelOptions,
  ): ShapeHandle {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const smlib = this.smlib;
    const built: LoftKernelSection[] = sections.map((section) => {
      if (section.kind === 'loop') {
        const host = hostPlane(smlib, section.frame);
        const region = buildRegionWithHoles(smlib, host, section.uv, section.holes);
        return {
          sketch: region,
          label: section.label,
          ...(section.samples ? { samples: section.samples } : {}),
          ...(section.twistDeg ? { twistDeg: section.twistDeg } : {}),
        };
      }
      const solid = asPart(section.shape);
      const all = [...solid.faces()];
      const pool = section.faceName ? all.filter((f) => f.name === section.faceName) : all;
      if (pool.length === 0) throw new Error(`${section.label}: the picked face was not found.`);
      let face = pool[0];
      if (section.at && pool.length > 1) {
        let best = Infinity;
        for (const candidate of pool) {
          const c = candidate.center();
          const d = Math.hypot(c.x - section.at[0], c.y - section.at[1], c.z - section.at[2]);
          if (d < best) {
            best = d;
            face = candidate;
          }
        }
      }
      if (!face.isPlanar) throw new Error(`${section.label}: a loft profile face must be flat.`);
      return {
        sketch: face.toSketch(),
        label: section.label,
        tangentFaces: facesAlongOuterLoop(face),
        ...(section.twistDeg ? { twistDeg: section.twistDeg } : {}),
      };
    });
    return asShape(loftParts(smlib, built, options));
  }

  private nameRevolvedFaces(part: SmlibPart, featureId: string, tag: string): SmlibPart {
    const unnamed = [...part.faces()].filter((face) => !face.name);
    const names = unnamed.map((_, index) => makeFaceName(featureId, `${tag}.rev.${index}`));
    return batchNameFaces(part, unnamed, names);
  }

  /**
   * Pull one named face along its outward normal. Positive grows the part.
   * Fillets and chamfers on that face's edges translate with it. They are already
   * part of the solid, so the pull does not copy the flat middle or rebuild them.
   */
  public offsetNamedFace(
    part: SmlibPart | ShapeHandle,
    faceName: string,
    distance: number,
    at?: [number, number, number],
    requireStrict = false,
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const solid = asPart(part);
    // A point lookup considers every face. Searching only unnamed faces misses the one
    // the caller means whenever the kernel did name it but the caller has no name for it.
    const pool = faceName
      ? [...solid.faces()].filter((item) => item.name === faceName)
      : at
        ? [...solid.faces()]
        : [...solid.faces()].filter((item) => !item.name);
    if (pool.length === 0) throw new Error(faceName ? `Face not found: ${faceName}` : 'Face not found: unnamed face');
    let face = pool[0];
    if (at && pool.length > 1) {
      let best = Infinity;
      for (const candidate of pool) {
        const center = candidate.center();
        const distanceTo = Math.hypot(center.x - at[0], center.y - at[1], center.z - at[2]);
        if (distanceTo < best) {
          best = distanceTo;
          face = candidate;
        }
      }
    }
    const beforeFaceCount = solid.faces().length;
    const heavyPart = beforeFaceCount > 80;
    const fastBox = (p: SmlibPart) =>
      heavyPart && typeof (p as unknown as { _looseBox?: () => ReturnType<SmlibPart['bbox']> })._looseBox === 'function'
        ? (p as unknown as { _looseBox: () => ReturnType<SmlibPart['bbox']> })._looseBox()
        : p.bbox();
    const before = { faces: beforeFaceCount, box: fastBox(solid) };
    const inputValid = solid.isValid();
    // Strict B-Rep check scans every NURBS surface/trim and can stall WASM for 10-30s on
    // complex imported STEP bodies; use fast validity checks on heavy (>80 face) parts.
    const inputStrict = heavyPart ? false : solid.isValid({ strict: true });
    const isSevereCheck = (c: { message: string }) => /bad orientation|zero area/i.test(c.message);
    const inputSevereCount = heavyPart || inputStrict ? 0 : solid.check().filter(isSevereCheck).length;
    const fb = face.bbox();
    let focus: MergeFocusBox = {
      min: [fb.min.x, fb.min.y, fb.min.z],
      max: [fb.max.x, fb.max.y, fb.max.z],
    };
    if (!heavyPart) {
      try {
        for (const nb of face.neighbors()) {
          const nbBox = nb.bbox();
          focus = mergeFocusBoxes(focus, {
            min: [nbBox.min.x, nbBox.min.y, nbBox.min.z],
            max: [nbBox.max.x, nbBox.max.y, nbBox.max.z],
          });
        }
      } catch {
        // Fall back to face bbox only
      }
    }
    focus = expandFocusBox(focus, Math.abs(distance) + 4);
    const pullMeta: { directSharpPlanar?: boolean } = {};
    const pulled = pullFaceWithBlends(this.smlib, solid, face, distance, pullMeta);
    const mergeStep = distance < 0 ? 1e-4 : undefined;
    let moved =
      heavyPart && pulled.faces().length <= before.faces
        ? pulled
        : pullMeta.directSharpPlanar && pulled.faces().length === before.faces
          ? mergeCoplanarFaces(pulled, focus, mergeStep)
          : mergeSmoothSplits(pulled, focus, mergeStep);
    const isCleanSolid = (p: SmlibPart) => {
      if (heavyPart && !requireStrict) return p.isValid();
      if (p.isValid({ strict: true })) return true;
      if (requireStrict || !p.isValid()) return false;
      const checks = p.check();
      if (inputStrict) {
        return (
          heavyPart &&
          checks.every((c) => /EvalSTEP|EvalNurb|Internal Coincident ControlPoints/i.test(c.message))
        );
      }
      return checks.filter(isSevereCheck).length <= inputSevereCount;
    };
    if (inputValid && !isCleanSolid(moved) && isCleanSolid(pulled)) {
      moved = pulled;
    }
    if (inputValid && !isCleanSolid(moved)) {
      throw new Error('offsetFaces: the offset faces do not close the part again: invalid solid result');
    }
    // A pull that leaves the body exactly as it was is not a success: the caller has a
    // second way to make the same change, and reporting ok here hides a missing change.
    const after = { faces: moved.faces().length, box: fastBox(moved) };
    // A single-face offset must not silently destroy unrelated features on the body
    // (e.g. embossed text or pockets on an adjacent face when a cap-split or defeature runs).
    if (before.faces > 20 && before.faces - after.faces > Math.max(12, Math.floor(before.faces * 0.25))) {
      throw new Error(
        `offsetFaces: faces run into each other (dropped ${before.faces - after.faces} of ${before.faces} faces); use a Boolean`,
      );
    }
    const same =
      before.faces === after.faces &&
      Math.abs(before.box.min.x - after.box.min.x) < 1e-6 &&
      Math.abs(before.box.min.y - after.box.min.y) < 1e-6 &&
      Math.abs(before.box.min.z - after.box.min.z) < 1e-6 &&
      Math.abs(before.box.max.x - after.box.max.x) < 1e-6 &&
      Math.abs(before.box.max.y - after.box.max.y) < 1e-6 &&
      Math.abs(before.box.max.z - after.box.max.z) < 1e-6 &&
      Math.abs(this.volume(asShape(solid)) - this.volume(asShape(moved))) < 1e-6;
    if (same) throw new Error('The pull changed nothing: the face it found was left where it was.');
    return { part: moved, shape: asShape(moved), nameTable: indexPart(moved) };
  }

  /**
   * Offset multiple faces on one body simultaneously (e.g. Fusion multi-face OffsetFaces)
   * so adjacent/meeting faces move their shared corners together cleanly without carving holes
   * or zero-thickness slivers. Falls back to sequential per-face offsets if the simultaneous
   * kernel call fails.
   */
  public offsetNamedFaces(
    part: SmlibPart | ShapeHandle,
    targets: { name: string; at?: [number, number, number] }[],
    distance: number,
    options?: { slideWall?: boolean },
  ): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (targets.length === 1) {
      return this.offsetNamedFace(part, targets[0].name, distance, targets[0].at);
    }
    const solid = asPart(part);
    const allFaces = [...solid.faces()];
    const resolved: Face[] = [];
    const seen = new Set<Face>();
    for (const target of targets) {
      const pool = target.name
        ? allFaces.filter((item) => item.name === target.name)
        : target.at
          ? allFaces
          : allFaces.filter((item) => !item.name);
      if (pool.length === 0) continue;
      let face = pool[0];
      if (target.at && pool.length > 1) {
        let best = Infinity;
        for (const candidate of pool) {
          const center = candidate.center();
          const d = Math.hypot(center.x - target.at[0], center.y - target.at[1], center.z - target.at[2]);
          if (d < best) {
            best = d;
            face = candidate;
          }
        }
      }
      if (!seen.has(face)) {
        seen.add(face);
        resolved.push(face);
      }
    }
    if (
      options?.slideWall &&
      resolved.length === 2 &&
      targets.length === 2 &&
      resolved[0]!.isPlanar &&
      resolved[1]!.isPlanar
    ) {
      const f0 = resolved[0]!;
      const f1 = resolved[1]!;
      const n0 = f0.normalAt();
      const n1 = f1.normalAt();
      if (n0.x * n1.x + n0.y * n1.y + n0.z * n1.z < -0.99) {
        const c0 = f0.center();
        const c1 = f1.center();
        const wallThickness = (c0.x - c1.x) * n0.x + (c0.y - c1.y) * n0.y + (c0.z - c1.z) * n0.z;
        const solidBox = solid.bbox();
        let minAlong = Infinity;
        let maxAlong = -Infinity;
        for (const x of [solidBox.min.x, solidBox.max.x]) {
          for (const y of [solidBox.min.y, solidBox.max.y]) {
            for (const z of [solidBox.min.z, solidBox.max.z]) {
              const a = x * n0.x + y * n0.y + z * n0.z;
              if (a < minAlong) minAlong = a;
              if (a > maxAlong) maxAlong = a;
            }
          }
        }
        const span = maxAlong - minAlong;
        if (wallThickness > 0.05 && wallThickness < span * 0.45) {
          const bb0 = f0.bbox();
          const bb1 = f1.bbox();
          const p0On1 = [
            c0.x - wallThickness * n0.x,
            c0.y - wallThickness * n0.y,
            c0.z - wallThickness * n0.z,
          ] as const;
          const p1On0 = [
            c1.x + wallThickness * n0.x,
            c1.y + wallThickness * n0.y,
            c1.z + wallThickness * n0.z,
          ] as const;
          const inBox = (pt: readonly [number, number, number], bb: typeof bb0) =>
            pt[0] >= bb.min.x - 1 &&
            pt[0] <= bb.max.x + 1 &&
            pt[1] >= bb.min.y - 1 &&
            pt[1] <= bb.max.y + 1 &&
            pt[2] >= bb.min.z - 1 &&
            pt[2] <= bb.max.z + 1;
          const mid01: [number, number, number] = [
            c0.x - 0.5 * wallThickness * n0.x,
            c0.y - 0.5 * wallThickness * n0.y,
            c0.z - 0.5 * wallThickness * n0.z,
          ];
          const mid10: [number, number, number] = [
            c1.x + 0.5 * wallThickness * n0.x,
            c1.y + 0.5 * wallThickness * n0.y,
            c1.z + 0.5 * wallThickness * n0.z,
          ];
          const solidWallBetween =
            (inBox(p0On1, bb1) && solid.contains(mid01, 1e-3)) ||
            (inBox(p1On0, bb0) && solid.contains(mid10, 1e-3));
          if (solidWallBetween) {
            // Slide the entire thin wall along `distance * n0` while keeping wall thickness
            // constant: always expand the leading face first (+|distance|), then trim the
            // trailing face (-|distance|) so the opposing faces never cross each other.
            const absDist = Math.abs(distance);
            const growIdx = distance > 0 ? 0 : 1;
            const shrinkIdx = 1 - growIdx;
            const growTarget = targets[growIdx]!;
            const shrinkTarget = targets[shrinkIdx]!;
            const growCenter = growIdx === 0 ? c0 : c1;
            const shrinkNormal = shrinkIdx === 0 ? n0 : n1;
            const shrinkCenter = shrinkIdx === 0 ? c0 : c1;
            const expanded = this.offsetNamedFace(
              solid,
              growTarget.name,
              absDist,
              growTarget.at ?? [growCenter.x, growCenter.y, growCenter.z],
            );
            const expFaces = [...expanded.part.faces()];
            const matchesTrailing = (cand: Face) => {
              if (!cand.isPlanar) return false;
              const cn = cand.normalAt();
              if (cn.x * shrinkNormal.x + cn.y * shrinkNormal.y + cn.z * shrinkNormal.z < 0.99) return false;
              const cc = cand.center();
              const planeDist = Math.abs(
                (cc.x - shrinkCenter.x) * shrinkNormal.x +
                  (cc.y - shrinkCenter.y) * shrinkNormal.y +
                  (cc.z - shrinkCenter.z) * shrinkNormal.z,
              );
              return planeDist < 0.05;
            };
            const namedMatches = shrinkTarget.name
              ? expFaces.filter((cand) => cand.name === shrinkTarget.name && matchesTrailing(cand))
              : [];
            const pool = namedMatches.length > 0 ? namedMatches : expFaces.filter(matchesTrailing);
            if (pool.length > 0) {
              let best = pool[0]!;
              let bestDist = Infinity;
              for (const cand of pool) {
                const cc = cand.center();
                const d = Math.hypot(cc.x - shrinkCenter.x, cc.y - shrinkCenter.y, cc.z - shrinkCenter.z);
                if (d < bestDist) {
                  bestDist = d;
                  best = cand;
                }
              }
              const bc = best.center();
              const trailingName = best.name ?? '';
              const trailingAt: [number, number, number] = [bc.x, bc.y, bc.z];
              try {
                return this.offsetNamedFace(expanded.shape, trailingName, -absDist, trailingAt);
              } catch {
                const tool = this.extrudeNamedFace(expanded.shape, trailingName, -absDist, trailingAt);
                const cut = this.cutFlush(expanded.shape, tool);
                const cutPart = asPart(cut);
                return { part: cutPart, shape: cut, nameTable: indexPart(cutPart) };
              }
            }
          }
        }
      }
    }
    let deferredSimultaneous: (() => { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } | null) | null = null;
    if (resolved.length === targets.length && resolved.length > 1) {
      // SMLib's `solid.offsetFaces` propagates tangentially across smooth/fillet faces onto
      // unselected perpendicular walls (even on stepped inner/lower walls hidden inside the
      // outer bbox). When a selected planar face borders a cylindrical fillet that touches an
      // unselected non-parallel face, prefer sequential `pullFaceWithBlends` first, falling
      // back to simultaneous `solid.offsetFaces` (with shrink-to-zero recovery) if sequential
      // pulling fails.
      const resolvedCenters = resolved.map((f) => f.center());
      const isSelectedFace = (cand: Face): boolean => {
        const cc = cand.center();
        return resolvedCenters.some((rc) => Math.hypot(cc.x - rc.x, cc.y - rc.y, cc.z - rc.z) < 1e-4);
      };
      const hasHeavyCylinderCrashRisk =
        allFaces.length > 80 && !solid.isValid({ strict: true }) && resolved.some((f) => f.geomType === 'cylinder');
      const hasTangentLeakRisk = resolved.some((f) => {
        if (!f.isPlanar) return false;
        const fn = f.normalAt();
        for (const edge of f.edges()) {
          let smooth = false;
          try {
            smooth = edge.convexity === 'smooth';
          } catch {
            smooth = false;
          }
          if (!smooth) continue;
          for (const nb of edge.faces()) {
            if (nb.equals(f) || isSelectedFace(nb)) continue;
            if (nb.geomType !== 'cylinder' && nb.geomType !== 'torus') continue;
            for (const nb2 of nb.neighbors()) {
              if (isSelectedFace(nb2)) continue;
              if (!nb2.isPlanar) continue;
              const n2 = nb2.normalAt();
              const dot = Math.abs(fn.x * n2.x + fn.y * n2.y + fn.z * n2.z);
              if (dot < 0.95) return true;
            }
          }
        }
        return false;
      });
      const smlib = this.smlib;
      const trySimultaneous = (): { part: SmlibPart; shape: ShapeHandle; nameTable: NameTable } | null => {
        try {
          const moved = solid.offsetFaces(resolved, distance);
          if (moved.isValid({ strict: true }) && Math.abs(solid.volume - moved.volume) > 1e-6) {
            const healed = mergeSmoothSplits(moved, undefined, distance < 0 ? 1e-4 : undefined);
            return { part: healed, shape: asShape(healed), nameTable: indexPart(healed) };
          }
        } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // If offsetting these faces together overtakes a protruding face ahead of the moving
        // plane that vanishes at the target distance (e.g. pulling split faces past a rounded arch),
        // advance in stages, locally trim only the vanishing protrusion cap, and finish the offset.
        if (distance > 0 && /vanishes|run into each other|do not close the part again/i.test(msg)) {
          const healed = offsetCoplanarPastVanishingProtrusion(smlib, solid, resolved, distance);
          if (healed) {
            return { part: healed, shape: asShape(healed), nameTable: indexPart(healed) };
          }
        }
        // If offsetting these faces together shrinks an adjacent concave fillet cylinder to radius 0,
        // offset all faces simultaneously up to `minRadius - 0.02` first (keeping the corner clean
        // with zero holes or slivers), then finish the small remaining distance.
        if (distance > 0 && /would shrink to nothing|radius reaches 0/i.test(msg)) {
          try {
            const resolvedCenters = resolved.map((f) => f.center());
            const isResolved = (cand: Face): boolean => {
              const cc = cand.center();
              return resolvedCenters.some(
                (rc) => Math.hypot(cc.x - rc.x, cc.y - rc.y, cc.z - rc.z) < 1e-4,
              );
            };
            let minR = Infinity;
            for (const f of allFaces) {
              if (isResolved(f)) continue;
              if (f.geomType !== 'cylinder') continue;
              const nbs = [...f.neighbors()];
              if (!nbs.some((nb) => isResolved(nb))) continue;
              const rad = (f as unknown as { radius?: number }).radius;
              if (typeof rad === 'number' && rad > 0.03 && rad < distance + 0.05) {
                minR = Math.min(minR, rad);
              }
            }
            if (Number.isFinite(minR) && minR > 0.03) {
              const stage1Dist = Math.max(0.01, minR - 0.02);
              const remDist = distance - stage1Dist;
              const stage1 = solid.offsetFaces(resolved, stage1Dist);
              if (stage1.isValid({ strict: true }) && remDist > 1e-6) {
                let current = asShape(stage1);
                const stage1Faces = [...stage1.faces()];
                const matchedStage1: Face[] = [];
                for (const target of targets) {
                  // stage1's offset faces may be renamed/unnamed; match by centroid when name is absent.
                  const hasName = target.name && stage1Faces.some((f) => f.name === target.name);
                  const pool = hasName ? stage1Faces.filter((f) => f.name === target.name) : stage1Faces;
                  let best = pool[0];
                  if (target.at && pool.length > 1) {
                    let bd = Infinity;
                    for (const cand of pool) {
                      const c = cand.center();
                      const d = Math.hypot(c.x - target.at[0], c.y - target.at[1], c.z - target.at[2]);
                      if (d < bd) {
                        bd = d;
                        best = cand;
                      }
                    }
                  }
                  if (best) matchedStage1.push(best);
                  const tool = this.extrudeNamedFace(
                    asPart(current),
                    hasName ? target.name : '',
                    remDist,
                    target.at,
                  );
                  current = this.fuseFlush(current, tool, true);
                }
                // Fill the corner wedge between each pair of meeting planar offset faces so no
                // pie-slice / D-shaped hole remains where the concave fillet collapsed.
                const collapsedCorners: [number, number, number][] = [];
                for (let i = 0; i < matchedStage1.length; i++) {
                  for (let j = i + 1; j < matchedStage1.length; j++) {
                    const f1 = matchedStage1[i];
                    const f2 = matchedStage1[j];
                    if (!f1.isPlanar || !f2.isPlanar) continue;
                    const p1 = f1.center();
                    const p2 = f2.center();
                    const n1 = f1.normalAt(p1).normalized();
                    const n2 = f2.normalAt(p2).normalized();
                    const axis = n1.cross(n2);
                    const axisLen = axis.length;
                    if (axisLen < 1e-4) continue;
                    const ax = axis.div(axisLen);
                    const u = n1;
                    const v = ax.cross(u).normalized();
                    const n2u = n2.dot(u);
                    const n2v = n2.dot(v);
                    if (Math.abs(n2v) < 1e-5) continue;
                    const d1 = p1.dot(n1);
                    const d2 = p2.dot(n2);
                    const solve2D = (rhs1: number, rhs2: number): [number, number] => {
                      const uu = rhs1;
                      const vv = (rhs2 - n2u * uu) / n2v;
                      return [uu, vv];
                    };
                    const [c1u, c1v] = solve2D(d1 + remDist, d2);
                    const [bu, bv] = solve2D(d1 + remDist, d2 + remDist);
                    const [c2u, c2v] = solve2D(d1, d2 + remDist);
                    // Nudge A slightly into the solid to swallow the tiny 0.02 mm residual arc.
                    const inset = 0.08;
                    const [ainU, ainV] = solve2D(d1 - inset, d2 - inset);
                    // Span along ax from the overlapping axial bbox of f1 and f2.
                    const b1 = f1.bbox();
                    const b2 = f2.bbox();
                    const corners1 = [
                      [b1.min.x, b1.min.y, b1.min.z],
                      [b1.max.x, b1.max.y, b1.max.z],
                    ];
                    const corners2 = [
                      [b2.min.x, b2.min.y, b2.min.z],
                      [b2.max.x, b2.max.y, b2.max.z],
                    ];
                    const proj = (pt: number[]) => pt[0] * ax.x + pt[1] * ax.y + pt[2] * ax.z;
                    const lo1 = Math.min(proj(corners1[0]), proj(corners1[1]));
                    const hi1 = Math.max(proj(corners1[0]), proj(corners1[1]));
                    const lo2 = Math.min(proj(corners2[0]), proj(corners2[1]));
                    const hi2 = Math.max(proj(corners2[0]), proj(corners2[1]));
                    const lo = Math.max(lo1, lo2);
                    const hi = Math.min(hi1, hi2);
                    if (hi - lo < 1e-3) continue;
                    try {
                      const plane = new smlib.Plane(
                        [ax.x * lo, ax.y * lo, ax.z * lo],
                        [u.x, u.y, u.z],
                        [ax.x, ax.y, ax.z],
                      );
                      const wedge = smlib
                        .Polygon([ainU, ainV], [c1u, c1v], [bu, bv], [c2u, c2v])
                        .on(plane)
                        .extrude(hi - lo);
                      current = this.fuseFlush(current, asShape(wedge as SmlibPart), true);
                      const midAx = 0.5 * (lo + hi);
                      collapsedCorners.push([
                        ax.x * midAx + u.x * bu + v.x * bv,
                        ax.y * midAx + u.y * bu + v.y * bv,
                        ax.z * midAx + u.z * bu + v.z * bv,
                      ]);
                    } catch {
                      // Ignore if wedge doesn't apply cleanly.
                    }
                  }
                }
                let finalPart = asPart(current);
                if (finalPart.isValid({ strict: true }) && Math.abs(solid.volume - finalPart.volume) > 1e-6) {
                  // Preserve the original concave fillet radius on the newly-closed corner edge
                  // (matching CAD Press/Pull behavior where offsetting past a concave blend keeps the blend).
                  if (collapsedCorners.length > 0 && minR > 0.05) {
                    let rounded = finalPart;
                    for (const cm of collapsedCorners) {
                      const cornerEdge = [...rounded.edges()]
                        .filter((e) => e.geomType === 'line')
                        .sort((a, b) => a.center().distanceTo(cm) - b.center().distanceTo(cm))[0];
                      if (cornerEdge && cornerEdge.center().distanceTo(cm) < 0.25) {
                        try {
                          const nextR = filletWithOverlapRetry(smlib, rounded, [cornerEdge], minR);
                          if (nextR.isValid({ strict: true })) rounded = nextR;
                        } catch {
                          // Keep sharp corner if re-filleting is refused.
                        }
                      }
                    }
                    finalPart = rounded;
                  }
                  const healed = mergeSmoothSplits(finalPart);
                  return { part: healed, shape: asShape(healed), nameTable: indexPart(healed) };
                }
              }
            }
          } catch {
            // Fall through to sequential per-face pullFaceWithBlends below.
          }
        }
        // Fall through to sequential per-face pullFaceWithBlends below.
        }
        return null;
      };
      if (hasHeavyCylinderCrashRisk) {
        // Avoid SMLib `face_edit.edit_faces` WASM out-of-bounds crash on heavy bodies:
        // run sequential per-face offsets (which use the exact cylindrical Boolean first).
      } else if (hasTangentLeakRisk) {
        deferredSimultaneous = trySimultaneous;
      } else {
        const res = trySimultaneous();
        if (res) return res;
      }
    }
    try {
      let current = asShape(solid);
      let nameTable = indexPart(solid);
      for (const target of targets) {
        const step = this.offsetNamedFace(
          current,
          target.name,
          distance,
          target.at,
          Boolean(deferredSimultaneous),
        );
        current = step.shape;
        nameTable = step.nameTable;
      }
      return { part: asPart(current), shape: current, nameTable };
    } catch (seqErr) {
      if (deferredSimultaneous) {
        const res = deferredSimultaneous();
        if (res) return res;
      }
      throw seqErr;
    }
  }

  /**
   * When a multi-body direct face pull moves the exact same relative face(s) by the same
   * distance on rigid-translated congruent copies (e.g. patterned/copied bodies), translate
   * the already-pulled result and remap face names 1-to-1 from the destination body instead
   * of repeating `offsetNamedFace` + strict `isValid` on every copy.
   * Returns `null` on any geometric, target, or face-name ambiguity so the caller runs
   * the normal pull path.
   */
  public tryTranslateCongruentFacePull(
    srcBeforeShape: ShapeHandle,
    srcAfterShape: ShapeHandle,
    srcTargets: { name: string; at?: [number, number, number] }[],
    dstBeforeShape: ShapeHandle,
    dstTargets: { name: string; at?: [number, number, number] }[],
  ): { shape: ShapeHandle; nameTable: NameTable } | null {
    try {
      if (srcTargets.length === 0 || srcTargets.length !== dstTargets.length) return null;
      const srcBefore = asPart(srcBeforeShape);
      const srcAfter = asPart(srcAfterShape);
      const dstBefore = asPart(dstBeforeShape);
      const srcFaces = [...srcBefore.faces()];
      const dstFaces = [...dstBefore.faces()];
      if (
        srcFaces.length === 0 ||
        srcFaces.length !== dstFaces.length ||
        srcAfter.faces().length !== srcFaces.length
      ) {
        return null;
      }

      type FaceDesc = {
        geomType: string;
        cx: number; cy: number; cz: number;
        nx: number; ny: number; nz: number;
        area: number;
        minX: number; minY: number; minZ: number;
        maxX: number; maxY: number; maxZ: number;
        name: string | null;
      };
      const collect = (faces: Face[]): { origin: [number, number, number]; list: FaceDesc[] } => {
        let ox = Infinity;
        let oy = Infinity;
        let oz = Infinity;
        const list: FaceDesc[] = [];
        for (const f of faces) {
          const c = f.center();
          const n = f.normalAt(c);
          const bb = f.bbox();
          if (c.x < ox) ox = c.x;
          if (c.y < oy) oy = c.y;
          if (c.z < oz) oz = c.z;
          list.push({
            geomType: f.geomType,
            cx: c.x, cy: c.y, cz: c.z,
            nx: n.x, ny: n.y, nz: n.z,
            area: f.area,
            minX: bb.min.x, minY: bb.min.y, minZ: bb.min.z,
            maxX: bb.max.x, maxY: bb.max.y, maxZ: bb.max.z,
            name: f.name,
          });
        }
        return { origin: [ox, oy, oz], list };
      };
      const keyOf = (d: FaceDesc, origin: [number, number, number]): string => {
        const [ox, oy, oz] = origin;
        return `${d.geomType}|${Math.round((d.cx - ox) * 1000)},${Math.round((d.cy - oy) * 1000)},${Math.round((d.cz - oz) * 1000)}|${Math.round(d.nx * 1000)},${Math.round(d.ny * 1000)},${Math.round(d.nz * 1000)}|${Math.round(d.area * 100)}|${Math.round((d.minX - ox) * 1000)},${Math.round((d.minY - oy) * 1000)},${Math.round((d.minZ - oz) * 1000)},${Math.round((d.maxX - ox) * 1000)},${Math.round((d.maxY - oy) * 1000)},${Math.round((d.maxZ - oz) * 1000)}`;
      };

      const srcInfo = collect(srcFaces);
      const dstInfo = collect(dstFaces);

      const srcKeyMap = new Map<string, FaceDesc[]>();
      const srcKeys: string[] = [];
      for (const d of srcInfo.list) {
        const k = keyOf(d, srcInfo.origin);
        srcKeys.push(k);
        const arr = srcKeyMap.get(k) ?? [];
        arr.push(d);
        srcKeyMap.set(k, arr);
      }
      const dstKeyMap = new Map<string, FaceDesc[]>();
      const dstKeys: string[] = [];
      for (const d of dstInfo.list) {
        const k = keyOf(d, dstInfo.origin);
        dstKeys.push(k);
        const arr = dstKeyMap.get(k) ?? [];
        arr.push(d);
        dstKeyMap.set(k, arr);
      }
      srcKeys.sort();
      dstKeys.sort();
      for (let i = 0; i < srcKeys.length; i += 1) {
        if (srcKeys[i] !== dstKeys[i]) return null;
      }

      const resolveTargetKeys = (
        info: { origin: [number, number, number]; list: FaceDesc[] },
        targets: { name: string; at?: [number, number, number] }[],
      ): string[] | null => {
        const out: string[] = [];
        for (const t of targets) {
          const pool = t.name
            ? info.list.filter((d) => d.name === t.name)
            : t.at
              ? info.list
              : info.list.filter((d) => !d.name);
          if (pool.length === 0) return null;
          let chosen = pool[0]!;
          if (t.at && pool.length > 1) {
            let best = Infinity;
            for (const cand of pool) {
              const dist = Math.hypot(cand.cx - t.at[0], cand.cy - t.at[1], cand.cz - t.at[2]);
              if (dist < best) {
                best = dist;
                chosen = cand;
              }
            }
          }
          if (chosen.geomType !== 'plane') return null;
          out.push(keyOf(chosen, info.origin));
        }
        out.sort();
        return out;
      };
      const srcTargetKeys = resolveTargetKeys(srcInfo, srcTargets);
      const dstTargetKeys = resolveTargetKeys(dstInfo, dstTargets);
      if (!srcTargetKeys || !dstTargetKeys) return null;
      for (let i = 0; i < srcTargetKeys.length; i += 1) {
        if (srcTargetKeys[i] !== dstTargetKeys[i]) return null;
      }

      const srcNameToTwins = new Map<string, { src: FaceDesc; dstName: string | null }[]>();
      for (const [k, sList] of srcKeyMap) {
        const dList = dstKeyMap.get(k);
        if (!dList || dList.length !== sList.length) return null;
        if (sList.length > 1) {
          const distinctDst = new Set(dList.map((d) => d.name));
          if (distinctDst.size > 1) return null;
        }
        for (let i = 0; i < sList.length; i += 1) {
          const s = sList[i]!;
          const dName = dList[i]!.name;
          if (s.name) {
            const arr = srcNameToTwins.get(s.name) ?? [];
            arr.push({ src: s, dstName: dName });
            srcNameToTwins.set(s.name, arr);
          }
        }
      }

      const dx = dstInfo.origin[0] - srcInfo.origin[0];
      const dy = dstInfo.origin[1] - srcInfo.origin[1];
      const dz = dstInfo.origin[2] - srcInfo.origin[2];
      const translated =
        Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9 && Math.abs(dz) < 1e-9
          ? srcAfter
          : srcAfter.translate(dx, dy, dz);

      const movedFaces = [...translated.faces()];
      const renameFaces: Face[] = [];
      const renameNames: string[] = [];
      let needsRename = false;
      for (const mf of movedFaces) {
        const srcName = mf.name;
        if (!srcName) continue;
        const twins = srcNameToTwins.get(srcName);
        if (!twins || twins.length === 0) {
          renameFaces.push(mf);
          renameNames.push(srcName);
          continue;
        }
        let targetName: string | null = null;
        if (twins.length === 1) {
          targetName = twins[0]!.dstName;
        } else {
          const uniqueDst = new Set(twins.map((tw) => tw.dstName));
          if (uniqueDst.size === 1) {
            targetName = twins[0]!.dstName;
          } else {
            const mc = mf.center();
            const mn = mf.normalAt(mc);
            let best: { src: FaceDesc; dstName: string | null } | null = null;
            let bestScore = Infinity;
            for (const tw of twins) {
              if (tw.src.geomType !== mf.geomType) continue;
              const dot = tw.src.nx * mn.x + tw.src.ny * mn.y + tw.src.nz * mn.z;
              if (dot < 0.99) continue;
              const dist = Math.hypot(
                mc.x - (tw.src.cx + dx),
                mc.y - (tw.src.cy + dy),
                mc.z - (tw.src.cz + dz),
              );
              if (dist < bestScore) {
                bestScore = dist;
                best = tw;
              }
            }
            if (!best) return null;
            targetName = best.dstName;
          }
        }
        if (targetName) {
          if (targetName !== srcName) needsRename = true;
          renameFaces.push(mf);
          renameNames.push(targetName);
        } else {
          return null;
        }
      }

      const finalPart = needsRename ? batchNameFacesOnPart(translated, renameFaces, renameNames) : translated;
      return { shape: asShape(finalPart), nameTable: indexPart(finalPart) };
    } catch {
      return null;
    }
  }

  /**
   * The solid a face sweeps along its outward normal. The source body is left as it is.
   * Positive distance follows the outward normal, so the prism can be cut from another body.
   */
  public extrudeNamedFace(
    part: SmlibPart | ShapeHandle,
    faceName: string,
    distance: number,
    at?: [number, number, number],
    inflate = 0,
    taperDeg = 0,
  ): ShapeHandle {
    if (!this.smlib) throw new Error('Kernel not initialized');
    if (Math.abs(distance) < 1e-9) throw new Error('Extrude distance must not be zero.');
    const solid = asPart(part);
    const pool = faceName
      ? [...solid.faces()].filter((item) => item.name === faceName)
      : at
        ? [...solid.faces()]
        : [...solid.faces()].filter((item) => !item.name);
    if (pool.length === 0) throw new Error(faceName ? `Face not found: ${faceName}` : 'Face not found: unnamed face');
    let face = pool[0];
    if (at && pool.length > 1) {
      let best = Infinity;
      for (const candidate of pool) {
        const center = candidate.center();
        const distanceTo = Math.hypot(center.x - at[0], center.y - at[1], center.z - at[2]);
        if (distanceTo < best) {
          best = distanceTo;
          face = candidate;
        }
      }
    }
    const normal = face.normalAt();
    const sign = distance < 0 ? -1 : 1;
    // A swept face shares its sides with the walls around it, and the kernel refuses a
    // union along a surface it shares. Growing the outline first makes the sweep cross
    // those walls instead of lying on them.
    if (inflate > 0 && Math.abs(taperDeg) <= 1e-4) {
      const grown = this.inflatedFaceSweep(face, distance, inflate);
      if (grown) return grown;
    }
    const dirTuple: [number, number, number] = [normal.x * sign, normal.y * sign, normal.z * sign];
    const tool = this.smlib.extrude(face, Math.abs(distance), {
      direction: dirTuple,
    });
    const hasTaper = Number.isFinite(taperDeg) && Math.abs(taperDeg) > 1e-4;
    if (hasTaper) {
      const origin = face.center();
      const neutralPlane = new this.smlib.Plane([origin.x, origin.y, origin.z], undefined, dirTuple);
      const walls = [...tool.faces()].filter((f) => {
        if (f.geomType !== 'plane') return true;
        const fn = f.normalAt();
        return Math.abs(fn.x * dirTuple[0] + fn.y * dirTuple[1] + fn.z * dirTuple[2]) <= 0.99;
      });
      if (walls.length > 0) {
        const drafted = tool.draft(walls, -taperDeg, neutralPlane);
        tool.dispose();
        return asShape(drafted);
      }
    }
    return asShape(tool);
  }

  /**
   * The face's outline grown by `inflate` in its own plane, swept by `distance`.
   * Null when the outline cannot be read as one simple ring, so the caller falls back.
   */
  private inflatedFaceSweep(face: Face, distance: number, inflate: number): ShapeHandle | null {
    let centre: { x: number; y: number; z: number };
    let normal: { x: number; y: number; z: number };
    try {
      centre = face.center();
      normal = face.normalAt();
    } catch {
      return null;
    }
    const n: [number, number, number] = [normal.x, normal.y, normal.z];
    const axis: [number, number, number] = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const cr = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const unit = (a: [number, number, number]): [number, number, number] => {
      const len = Math.hypot(a[0], a[1], a[2]) || 1;
      return [a[0] / len, a[1] / len, a[2] / len];
    };
    const xAxis = unit(cr(axis, n));
    const yAxis = cr(n, xAxis);
    const ring: [number, number][] = [];
    try {
      for (const edge of face.edges()) {
        for (const point of [edge.start, edge.end]) {
          const off: [number, number, number] = [point.x - centre.x, point.y - centre.y, point.z - centre.z];
          const u = off[0] * xAxis[0] + off[1] * xAxis[1] + off[2] * xAxis[2];
          const v = off[0] * yAxis[0] + off[1] * yAxis[1] + off[2] * yAxis[2];
          if (!ring.some(([su, sv]) => Math.hypot(su - u, sv - v) < 1e-4)) ring.push([u, v]);
        }
      }
    } catch {
      return null;
    }
    if (ring.length < 3) return null;
    const cu = ring.reduce((sum, [u]) => sum + u, 0) / ring.length;
    const cv = ring.reduce((sum, [, v]) => sum + v, 0) / ring.length;
    const ordered = [...ring].sort(
      (a, b) => Math.atan2(a[1] - cv, a[0] - cu) - Math.atan2(b[1] - cv, b[0] - cu),
    );
    const grown = inflatePolygon(ordered, inflate);
    if (grown.length < 3) return null;
    const range: ExtrudeRange = { start: Math.min(0, distance), end: Math.max(0, distance), both: false };
    try {
      return this.extrudeProfiles(
        { origin: [centre.x, centre.y, centre.z], x: xAxis, normal: n },
        [{ uv: grown }],
        range,
      );
    } catch {
      return null;
    }
  }

  /**
   * Move the region of a face that a profile covers, the same as pulling that face.
   * A line across a face splits it, then only the covered piece moves, so the walls
   * that already bound that piece stay one face. Returns null when the profile is
   * not sitting on a face, and the caller builds a prism instead.
   * Positive `distance` follows the profile normal. A cut aimed out of the body
   * returns null so the prism path can run.
   */
  public pullOnFace(
    shape: ShapeHandle,
    frame: ProfileFrame,
    loops: { uv: [number, number][]; holes?: [number, number][][] }[],
    distance: number,
    operation: 'join' | 'cut' | 'new',
    land: (distance: number, gaps: number[]) => number,
  ): ShapeHandle | null {
    const part = asPart(shape);
    if (!this.smlib || loops.length === 0 || Math.abs(distance) < 1e-9) return null;
    if (loops.some((l) => hasArcsOrCircle(l.uv) || (l.holes ?? []).some((h) => hasArcsOrCircle(h)))) return null;
    // Imprinting high-vertex profiles (e.g. SketchText glyph contours) edge-by-edge onto a
    // face is O(N^2) in the kernel and can stall for >60s; use normal prism extrude + boolean.
    let totalVerts = 0;
    for (const l of loops) {
      totalVerts += l.uv.length;
      for (const h of l.holes ?? []) totalVerts += h.length;
    }
    if (totalVerts > 48) return null;
    const { Line, extrude } = this.smlib;
    const host = hostPlane(this.smlib, frame);
    const n = host.normal;
    const coplanar = [...part.faces()].filter((face) => {
      if (!face.isPlanar) return false;
      const fn = face.normalAt();
      const align = Math.abs(fn.x * n.x + fn.y * n.y + fn.z * n.z);
      if (align < 0.999) return false;
      const c = face.center();
      const gap = (c.x - host.origin.x) * n.x + (c.y - host.origin.y) * n.y + (c.z - host.origin.z) * n.z;
      return Math.abs(gap) < 0.05;
    });
    if (coplanar.length === 0) return null;

    const world = (uv: [number, number]) => {
      const o = host.origin;
      const x = host.xDir;
      const y = host.yDir;
      return [o.x + x.x * uv[0] + y.x * uv[1], o.y + x.y * uv[0] + y.y * uv[1], o.z + x.z * uv[0] + y.z * uv[1]] as [number, number, number];
    };
    const toUv = (point: { x: number; y: number; z: number }): [number, number] => {
      const dx = point.x - host.origin.x;
      const dy = point.y - host.origin.y;
      const dz = point.z - host.origin.z;
      return [dx * host.xDir.x + dy * host.xDir.y + dz * host.xDir.z, dx * host.yDir.x + dy * host.yDir.y + dz * host.yDir.z];
    };
    const nearFace = (point: [number, number, number]) => {
      let best: Face | null = null;
      let bestD = 0.4;
      for (const face of coplanar) {
        const hit = face.closestPoint(point);
        const d = Math.hypot(hit.x - point[0], hit.y - point[1], hit.z - point[2]);
        if (d < bestD) {
          bestD = d;
          best = face;
        }
      }
      return best;
    };
    const rings: [number, number][][] = [];
    for (const loop of loops) {
      rings.push(loop.uv);
      for (const hole of loop.holes ?? []) rings.push(hole);
    }
    for (const loop of loops) {
      let sx = 0;
      let sy = 0;
      for (const point of loop.uv) {
        sx += point[0];
        sy += point[1];
      }
      if (!nearFace(world([sx / loop.uv.length, sy / loop.uv.length]))) return null;
      for (const point of loop.uv) {
        if (!nearFace(world(point))) return null;
      }
    }

    const onBoundary = (face: Face, point: [number, number, number]) => {
      let best = Infinity;
      for (const edge of face.edges()) {
        const d = edge.distanceTo(point);
        if (d < best) best = d;
      }
      return best < 0.02;
    };
    const cuts: Edge[] = [];
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i += 1) {
        const a = world(ring[i]);
        const b = world(ring[(i + 1) % ring.length]);
        const mid: [number, number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
        const face = nearFace(mid);
        if (!face || onBoundary(face, mid)) continue;
        cuts.push(Line(a, b));
      }
    }

    const outward = coplanar[0].normalAt();
    const sense = outward.x * n.x + outward.y * n.y + outward.z * n.z >= 0 ? 1 : -1;
    if (operation === 'cut' && distance * sense > 1e-9) return null;
    // Join into the body must not cut a hole. The prism fuse keeps faces that already meet.
    if (operation === 'join' && distance * sense < -1e-9) return null;

    const covered = (point: { x: number; y: number; z: number }) => {
      const uv = toUv(point);
      return loops.some((loop) => inRing(uv, loop.uv) && !(loop.holes ?? []).some((hole) => inRing(uv, hole)));
    };
    try {
      const split = cuts.length > 0 ? part.imprint(cuts) : part;
      const moving = [...split.faces()].filter((face) => {
        if (!face.isPlanar) return false;
        const fn = face.normalAt();
        if (Math.abs(fn.x * n.x + fn.y * n.y + fn.z * n.z) < 0.999) return false;
        const at = facePoint(face);
        const gap = (at.x - host.origin.x) * n.x + (at.y - host.origin.y) * n.y + (at.z - host.origin.z) * n.z;
        return Math.abs(gap) < 0.05 && covered(at);
      });
      if (moving.length === 0) return null;
      const loopArea = loops.reduce(
        (sum, loop) =>
          sum +
          ringArea2d(loop.uv) -
          (loop.holes ?? []).reduce((holeSum, hole) => holeSum + ringArea2d(hole), 0),
        0,
      );
      const movingArea = moving.reduce((sum, face) => sum + face.area, 0);
      if (loopArea > 1e-6 && Math.abs(movingArea - loopArea) > Math.max(0.5, loopArea * 0.05)) {
        return null;
      }
      const sign = Math.sign(distance) || 1;
      const dir: [number, number, number] = [n.x * sign, n.y * sign, n.z * sign];
      const at = facePoint(moving[0]);
      const gaps: number[] = [];
      if (distance * sense > 0) {
        for (const face of split.faces()) {
          if (!face.isPlanar) continue;
          const fn = face.normalAt();
          const align = fn.x * dir[0] + fn.y * dir[1] + fn.z * dir[2];
          if (align < 0.999 && align > -0.999) continue;
          const c = facePoint(face);
          const gap = (c.x - at.x) * dir[0] + (c.y - at.y) * dir[1] + (c.z - at.z) * dir[2];
          if (gap > 0.05) gaps.push(gap);
        }
      }
      const length = distance * sense > 0 ? land(Math.abs(distance), gaps) : Math.abs(distance);
      let prism: SmlibPart | null = null;
      for (const face of moving) {
        const piece = extrude(face, length, { direction: dir });
        prism = prism ? prism.fuse(piece) : piece;
      }
      if (!prism) return null;
      if (distance * sense <= 0) {
        return this.cutFlush(asShape(split), asShape(prism));
      }
      const joined = split.fuse(prism);
      const pb = prism.bbox();
      const focus = expandFocusBox(
        {
          min: [pb.min.x, pb.min.y, pb.min.z],
          max: [pb.max.x, pb.max.y, pb.max.z],
        },
        2,
      );
      return asShape(mergeSmoothSplits(joined, focus));
    } catch {
      return null;
    }
  }

  /**
   * Snap an exposed coplanar cut entry onto the exact B-Rep plane (extending slightly into open air)
   * and offset outer `face:` outline boundary edges by 0.01 mm when they border open air,
   * eliminating Float32-to-Float64 skin slivers without altering user-sketched cut lines.
   */
  public prepareCutExtrusion(
    shape: ShapeHandle,
    frame: ProfileFrame,
    profiles: { uv: [number, number][]; holes?: [number, number][][]; edgeIds?: string[]; splineIds?: ReadonlySet<string> }[],
    range: ExtrudeRange,
  ): {
    frame: ProfileFrame;
    profiles: { uv: [number, number][]; holes?: [number, number][][]; edgeIds?: string[]; splineIds?: ReadonlySet<string> }[];
    range: ExtrudeRange;
  } {
    const strip = (p: { uv: [number, number][]; holes?: [number, number][][]; edgeIds?: string[]; splineIds?: ReadonlySet<string> }) => ({
      uv: p.uv,
      ...(p.holes ? { holes: p.holes } : {}),
      ...(p.edgeIds ? { edgeIds: p.edgeIds } : {}),
      ...(p.splineIds ? { splineIds: p.splineIds } : {}),
    });
    if (!this.smlib || range.both || profiles.length === 0) {
      return { frame, profiles: profiles.map(strip), range };
    }
    const cutNeg = range.start < -1e-9 && Math.abs(range.end) < 1e-6;
    const cutPos = range.end > 1e-9 && Math.abs(range.start) < 1e-6;
    if (!cutNeg && !cutPos) {
      return { frame, profiles: profiles.map(strip), range };
    }

    const part = asPart(shape);
    const host = hostPlane(this.smlib, frame);
    const n = host.normal;
    const entrySign = cutNeg ? 1 : -1;
    const cutSign = -entrySign;
    const cutSpan = Math.abs(cutNeg ? range.start : range.end);

    let nextFrame = frame;
    let nextRange = range;

    // 1. Entry face clearance: snap to coplanar entry plane and clear Float32 Z skin when open air above.
    let bestEntryGap: number | null = null;
    let bestEntryAbs = 0.05;
    for (const face of part.faces()) {
      if (!face.isPlanar) continue;
      const fn = face.normalAt();
      const align = (fn.x * n.x + fn.y * n.y + fn.z * n.z) * entrySign;
      if (align < 0.999) continue;
      const at = facePoint(face);
      const gap = (at.x - host.origin.x) * n.x + (at.y - host.origin.y) * n.y + (at.z - host.origin.z) * n.z;
      if (Math.abs(gap) < bestEntryAbs) {
        bestEntryAbs = Math.abs(gap);
        bestEntryGap = gap;
      }
    }
    if (bestEntryGap !== null) {
      let airAbove = false;
      try {
        const partWithContains = part as unknown as {
          contains?: (pt: [number, number, number]) => boolean;
        };
        if (typeof partWithContains.contains === 'function') {
          const dMid = cutNeg ? 0.05 : -0.05;
          let hitSolid = false;
          let sampledAll = true;
          for (const p of profiles) {
            const uv = p.uv;
            const nUv = uv.length;
            if (nUv < 3) continue;
            let cu = 0;
            let cv = 0;
            let area2 = 0;
            for (let k = 0; k < nUv; k += 1) {
              const a = uv[k]!;
              const b = uv[(k + 1) % nUv]!;
              cu += a[0];
              cv += a[1];
              area2 += a[0] * b[1] - b[0] * a[1];
            }
            cu /= nUv;
            cv /= nUv;
            const ccw = area2 >= 0 ? 1 : -1;
            const isInsideProfile = (cand: [number, number]): boolean => {
              if (!pointInPoly2D(cand, uv)) return false;
              if (p.holes) {
                for (const hole of p.holes) {
                  if (hole.length >= 3 && pointInPoly2D(cand, hole)) return false;
                }
              }
              return true;
            };
            const samples: [number, number][] = [];
            if (isInsideProfile([cu, cv])) {
              samples.push([cu, cv]);
              const step = Math.max(1, Math.floor(nUv / 4));
              for (let k = 0; k < nUv && samples.length < 5; k += step) {
                const cand: [number, number] = [
                  cu + (uv[k]![0] - cu) * 0.85,
                  cv + (uv[k]![1] - cv) * 0.85,
                ];
                if (isInsideProfile(cand)) samples.push(cand);
              }
            }
            // Concave profiles (e.g. fillet spandrels, L/U/C shapes) can have their vertex-average
            // outside the polygon. Probe inward from edge midpoints so we always test true interior points.
            if (samples.length < 3) {
              const edgeStep = Math.max(1, Math.floor(nUv / 8));
              for (let k = 0; k < nUv && samples.length < 6; k += edgeStep) {
                const a = uv[k]!;
                const b = uv[(k + 1) % nUv]!;
                const dx = b[0] - a[0];
                const dy = b[1] - a[1];
                const len = Math.hypot(dx, dy);
                if (len < 1e-4) continue;
                // Inward unit normal (opposite of outward normal (ccw*dy, -ccw*dx)/len)
                const inx = (-ccw * dy) / len;
                const iny = (ccw * dx) / len;
                const mx = (a[0] + b[0]) * 0.5;
                const my = (a[1] + b[1]) * 0.5;
                for (const inset of [Math.min(len * 0.25, 0.25), Math.min(len * 0.1, 0.05)]) {
                  const cand: [number, number] = [mx + inx * inset, my + iny * inset];
                  if (isInsideProfile(cand)) {
                    samples.push(cand);
                    break;
                  }
                }
              }
            }
            if (samples.length === 0) {
              sampledAll = false;
              break;
            }
            for (const [u, v] of samples) {
              const pt: [number, number, number] = [
                host.origin.x + host.xDir.x * u + host.yDir.x * v + n.x * dMid,
                host.origin.y + host.xDir.y * u + host.yDir.y * v + n.y * dMid,
                host.origin.z + host.xDir.z * u + host.yDir.z * v + n.z * dMid,
              ];
              if (partWithContains.contains(pt)) {
                hitSolid = true;
                break;
              }
            }
            if (hitSolid) break;
          }
          if (sampledAll) {
            airAbove = !hitSolid;
          } else {
            const capRange: ExtrudeRange = cutNeg
              ? { start: 0.01, end: 0.1, both: false }
              : { start: -0.1, end: -0.01, both: false };
            const capTest = this.extrudeProfiles(frame, profiles.map(strip), capRange);
            airAbove = !this.overlaps(shape, capTest);
          }
        } else {
          const capRange: ExtrudeRange = cutNeg
            ? { start: 0.01, end: 0.1, both: false }
            : { start: -0.1, end: -0.01, both: false };
          const capTest = this.extrudeProfiles(frame, profiles.map(strip), capRange);
          airAbove = !this.overlaps(shape, capTest);
        }
      } catch {
        airAbove = false;
      }
      if (airAbove) {
        nextFrame = {
          ...frame,
          origin: [
            frame.origin[0] + n.x * bestEntryGap,
            frame.origin[1] + n.y * bestEntryGap,
            frame.origin[2] + n.z * bestEntryGap,
          ],
        };
        nextRange = cutNeg
          ? { start: range.start, end: 0.05, both: false }
          : { start: -0.05, end: range.end, both: false };
      }
    }

    // 2. Outer `face:` boundary edge clearance (0.01 mm into open air) so Float32 outline vertices
    // never leave razor-thin vertical skins along chamfered/filleted side walls.
    const nextHost = hostPlane(this.smlib, nextFrame);
    const toWorldAt = (uv: [number, number], depthOffset: number): [number, number, number] => [
      nextHost.origin.x + nextHost.xDir.x * uv[0] + nextHost.yDir.x * uv[1] + nextHost.normal.x * depthOffset,
      nextHost.origin.y + nextHost.xDir.y * uv[0] + nextHost.yDir.y * uv[1] + nextHost.normal.y * depthOffset,
      nextHost.origin.z + nextHost.xDir.z * uv[0] + nextHost.yDir.z * uv[1] + nextHost.normal.z * depthOffset,
    ];
    // Collect perpendicular host side walls overlapping the cut span so Float32-quantized
    // curved-profile endpoints (e.g. fillet spandrel arc tangents) snap to exact Float64 walls
    // instead of overhanging by ~1e-6 mm and triggering tangent-contact SM_ERR.
    const nextOriginAlongN =
      nextHost.origin.x * nextHost.normal.x +
      nextHost.origin.y * nextHost.normal.y +
      nextHost.origin.z * nextHost.normal.z;
    const cutSideLines = this.collectPerpSideLines(
      part,
      nextHost,
      Math.min(nextOriginAlongN, nextOriginAlongN + cutSign * cutSpan),
      Math.max(nextOriginAlongN, nextOriginAlongN + cutSign * cutSpan),
    );
    const hasFaceOutlineEdges = profiles.some((p) => p.edgeIds?.some((id) => id?.startsWith('face:')));
    const cutSideCylinders = hasFaceOutlineEdges
      ? this.withScope(() =>
          this.collectCoaxialSideCylinders(
            part,
            nextHost,
            Math.min(nextOriginAlongN, nextOriginAlongN + cutSign * cutSpan),
            Math.max(nextOriginAlongN, nextOriginAlongN + cutSign * cutSpan),
          ),
        )
      : [];
    const CUT_SNAP_MM = 2e-5;

    const nextProfiles = profiles.map((p) => {
      let edgeIds = p.edgeIds;
      const nPts = p.uv.length;
      if (nPts < 3 || detectCircle(p.uv) != null) {
        return strip(p);
      }
      const curvedProfile = hasArcsOrCircle(p.uv);
      let baseUv = p.uv;
      let snappedAny = false;
      if (curvedProfile && cutSideLines.length > 0) {
        baseUv = p.uv.map((pt) => {
          const snapped = this.snapUvToSideLines(pt, cutSideLines, CUT_SNAP_MM);
          if (snapped !== pt) snappedAny = true;
          return snapped;
        });
      }
      if (curvedProfile && cutSideCylinders.length > 0 && nPts >= 4) {
        const snapRes = this.snapArcRunsToSideCylinders(
          baseUv,
          cutSideCylinders,
          part,
          toWorldAt,
          entrySign,
          cutSign,
          cutSpan,
          edgeIds,
        );
        if (snapRes.snapped) {
          baseUv = snapRes.uv;
          if (snapRes.edgeIds) {
            edgeIds = snapRes.edgeIds;
            p = { ...p, edgeIds: snapRes.edgeIds };
          }
          snappedAny = true;
        }
      }
      // Mark chord edges belonging to circular arc runs so curved cut boundaries stay exact
      // while straight open-air boundary edges (e.g. fillet spandrel outer walls) can clear
      // flush/tangent faces cleanly into open air.
      const isArcChord = new Array<boolean>(nPts).fill(false);
      if (curvedProfile && nPts >= 4) {
        for (let i = 0; i < nPts; i += 1) {
          const p0 = baseUv[i];
          const p1 = baseUv[(i + 1) % nPts];
          const p2 = baseUv[(i + 2) % nPts];
          const p3 = baseUv[(i + 3) % nPts];
          const seg1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
          const seg2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
          const seg3 = Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
          const c1 = circumcircle(p0, p1, p2);
          const c2 = circumcircle(p1, p2, p3);
          if (
            c1 &&
            c2 &&
            c1.r >= 0.2 &&
            c1.r <= 1e5 &&
            seg1 <= 0.45 * c1.r &&
            seg2 <= 0.45 * c1.r &&
            seg3 <= 0.45 * c2.r &&
            Math.abs(c1.r - c2.r) <= Math.max(0.05 * c1.r, 0.1) &&
            Math.hypot(c1.center[0] - c2.center[0], c1.center[1] - c2.center[1]) <= Math.max(0.05 * c1.r, 0.1) &&
            Math.abs(seg1 - seg2) <= Math.max(0.35 * seg1, 0.1) &&
            Math.abs(seg2 - seg3) <= Math.max(0.35 * seg2, 0.1)
          ) {
            isArcChord[i] = true;
            isArcChord[(i + 1) % nPts] = true;
            isArcChord[(i + 2) % nPts] = true;
          }
        }
      }
      let area2 = 0;
      for (let i = 0; i < nPts; i += 1) {
        const a = baseUv[i];
        const b = baseUv[(i + 1) % nPts];
        area2 += a[0] * b[1] - b[0] * a[1];
      }
      if (Math.abs(area2) < 1e-8) return strip(p);
      const ccw = area2 > 0 ? 1 : -1;

      const edgeLines: { a: [number, number]; dx: number; dy: number; len: number; nx: number; ny: number; off: number }[] = [];
      let anyShifted = false;
      for (let i = 0; i < nPts; i += 1) {
        const a = baseUv[i];
        const b = baseUv[(i + 1) % nPts];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-9) {
          edgeLines.push({ a, dx, dy, len: 0, nx: 0, ny: 0, off: 0 });
          continue;
        }
        const nx = (ccw * dy) / len;
        const ny = (-ccw * dx) / len;
        let off = 0;
        if (!isArcChord[i] && (!curvedProfile || len > 0.2)) {
          const isFaceEdge = Boolean(edgeIds && edgeIds.length === nPts && edgeIds[i]?.startsWith('face:'));
          const fracs = curvedProfile ? [0.2, 0.5, 0.8] : [0.5];
          try {
            const isOpenAirAt = (dist: number) => {
              for (const frac of fracs) {
                const probeUv: [number, number] = [a[0] + dx * frac + nx * dist, a[1] + dy * frac + ny * dist];
                const pAbove = toWorldAt(probeUv, entrySign * 0.05);
                const pShallow = toWorldAt(probeUv, cutSign * Math.min(0.1, cutSpan * 0.25));
                const pMid = toWorldAt(probeUv, cutSign * cutSpan * 0.5);
                if (part.contains(pAbove) || part.contains(pShallow) || part.contains(pMid)) return false;
                if (!isFaceEdge || curvedProfile) {
                  const pDeep = toWorldAt(probeUv, cutSign * Math.max(cutSpan - 0.1, cutSpan * 0.9));
                  if (part.contains(pDeep)) return false;
                }
              }
              return true;
            };
            if (curvedProfile) {
              if (isOpenAirAt(0.05) && isOpenAirAt(0.12)) {
                // Step straight open-air boundary edges outward into verified open air so
                // curved/tangent junctions (e.g. fillet spandrel cusps) never lie flush on
                // or touch the part's side walls tangentially during boolean cut.
                off = 0.05;
                anyShifted = true;
              }
            } else if (isFaceEdge) {
              if (isOpenAirAt(0.025)) {
                off = 0.01;
                anyShifted = true;
              }
            } else if (isOpenAirAt(0.025) && isOpenAirAt(0.08)) {
              // Sketched boundary flush with open air (including tessellated circle chords whose sagitta
              // sits slightly inside a curved cylinder wall): nudge into verified open air so boolean cut
              // never leaves paper-thin non-manifold slivers.
              off = 0.04;
              anyShifted = true;
            }
          } catch {
            // Leave edge unshifted if containment query fails
          }
        }
        edgeLines.push({
          a: [a[0] + nx * off, a[1] + ny * off],
          dx,
          dy,
          len,
          nx,
          ny,
          off,
        });
      }
      if (!anyShifted) {
        return snappedAny
          ? {
              uv: baseUv,
              ...(p.holes ? { holes: p.holes } : {}),
              ...(p.edgeIds ? { edgeIds: p.edgeIds } : {}),
              ...(p.splineIds ? { splineIds: p.splineIds } : {}),
            }
          : strip(p);
      }

      const shiftedUv: [number, number][] = [];
      const shiftedEdgeIds: string[] | null = p.edgeIds && p.edgeIds.length === nPts ? [] : null;
      for (let i = 0; i < nPts; i += 1) {
        const orig = baseUv[i];
        const prev = edgeLines[(i + nPts - 1) % nPts];
        const curr = edgeLines[i];
        const eid = shiftedEdgeIds ? p.edgeIds![i]! : '';
        if (prev.off === 0 && curr.off === 0) {
          shiftedUv.push(orig);
          if (shiftedEdgeIds) shiftedEdgeIds.push(eid);
          continue;
        }
        if (curvedProfile && prev.off === 0 && curr.off > 0) {
          // Arc/fixed edge meeting a shifted open-air straight edge: keep exact arc endpoint
          // and step perpendicularly out into open air to eliminate zero-degree tangent cusps.
          shiftedUv.push(orig);
          shiftedUv.push([orig[0] + curr.nx * curr.off, orig[1] + curr.ny * curr.off]);
          if (shiftedEdgeIds) {
            shiftedEdgeIds.push('');
            shiftedEdgeIds.push(eid);
          }
          continue;
        }
        if (curvedProfile && prev.off > 0 && curr.off === 0) {
          // Shifted open-air straight edge meeting an arc/fixed edge: step perpendicularly back
          // from open air onto the exact arc start point.
          shiftedUv.push([orig[0] + prev.nx * prev.off, orig[1] + prev.ny * prev.off]);
          shiftedUv.push(orig);
          if (shiftedEdgeIds) {
            shiftedEdgeIds.push('');
            shiftedEdgeIds.push(eid);
          }
          continue;
        }
        if (prev.len < 1e-9 || curr.len < 1e-9) {
          shiftedUv.push(orig);
          if (shiftedEdgeIds) shiftedEdgeIds.push(eid);
          continue;
        }
        const det = prev.dx * curr.dy - prev.dy * curr.dx;
        if (Math.abs(det) <= 1e-4 * prev.len * curr.len) {
          const mx = (prev.nx * prev.off + curr.nx * prev.off) * 0.5;
          const my = (prev.ny * prev.off + curr.ny * prev.off) * 0.5;
          shiftedUv.push([orig[0] + mx, orig[1] + my]);
          if (shiftedEdgeIds) shiftedEdgeIds.push(eid);
          continue;
        }
        const rx = curr.a[0] - prev.a[0];
        const ry = curr.a[1] - prev.a[1];
        const t = (rx * curr.dy - ry * curr.dx) / det;
        const cand: [number, number] = [prev.a[0] + prev.dx * t, prev.a[1] + prev.dy * t];
        const maxMove = Math.max(0.05, Math.max(prev.off, curr.off) * 3);
        shiftedUv.push(Math.hypot(cand[0] - orig[0], cand[1] - orig[1]) > maxMove ? orig : cand);
        if (shiftedEdgeIds) shiftedEdgeIds.push(eid);
      }
      return {
        uv: shiftedUv,
        ...(p.holes ? { holes: p.holes } : {}),
        ...(shiftedEdgeIds ? { edgeIds: shiftedEdgeIds } : {}),
        ...(p.splineIds ? { splineIds: p.splineIds } : {}),
      };
    });

    // 3. Strip inner holes from cut profiles when the hole interior is already empty air
    // throughout the entire cut depth (e.g. cutting an offset pocket across existing through-holes).
    // Avoiding redundant coincident hole walls eliminates 10s face-on-face booleans and SM_ERR.
    const filterVoidHoles = (holes?: [number, number][][]): [number, number][][] | undefined => {
      if (!holes || holes.length === 0) return holes;
      const depthFractions = [
        Math.min(0.05, cutSpan * 0.1),
        cutSpan * 0.25,
        cutSpan * 0.5,
        cutSpan * 0.75,
        Math.max(cutSpan - 0.05, cutSpan * 0.95),
      ];
      const kept: [number, number][][] = [];
      for (const hole of holes) {
        if (hole.length < 3) continue;
        let cu = 0;
        let cv = 0;
        for (const [u, v] of hole) {
          cu += u;
          cv += v;
        }
        cu /= hole.length;
        cv /= hole.length;
        const samples: [number, number][] = [];
        if (pointInPoly2D([cu, cv], hole)) {
          samples.push([cu, cv]);
          const step = Math.max(1, Math.floor(hole.length / 4));
          for (let k = 0; k < hole.length && samples.length < 5; k += step) {
            const cand: [number, number] = [
              cu + (hole[k]![0] - cu) * 0.5,
              cv + (hole[k]![1] - cv) * 0.5,
            ];
            if (pointInPoly2D(cand, hole)) samples.push(cand);
          }
        }
        if (samples.length === 0) {
          kept.push(hole);
          continue;
        }
        let hasSolidMaterial = false;
        try {
          for (const uv of samples) {
            for (const d of depthFractions) {
              if (part.contains(toWorldAt(uv, cutSign * d))) {
                hasSolidMaterial = true;
                break;
              }
            }
            if (hasSolidMaterial) break;
          }
        } catch {
          hasSolidMaterial = true;
        }
        if (hasSolidMaterial) kept.push(hole);
      }
      return kept.length > 0 ? kept : undefined;
    };

    const nextProfilesWithCleanHoles = nextProfiles.map((p) => {
      const holes = filterVoidHoles(p.holes);
      return {
        uv: p.uv,
        ...(holes ? { holes } : {}),
        ...(p.edgeIds ? { edgeIds: p.edgeIds } : {}),
        ...(p.splineIds ? { splineIds: p.splineIds } : {}),
      };
    });

    return { frame: nextFrame, profiles: nextProfilesWithCleanHoles, range: nextRange };
  }

  /**
   * Shift straight outer boundary edges of a cut-revolve profile slightly into verified open air
   * (0.05 mm) when they lie flush with the host solid around the entire revolve sweep, while
   * keeping curved arc runs and axis-adjacent edges exact. Eliminates flush-cap SM_ERR without
   * falling back to 3D `cutFlush` tool inflation (which can distort adjacent curved/side faces).
   */
  public prepareCutRevolve(
    targets: ShapeHandle[],
    frame: ProfileFrame,
    profiles: { uv: [number, number][]; holes?: [number, number][][] }[],
    axis: { origin: [number, number, number]; dir: [number, number, number] },
    startAngleDeg: number,
    sweepAngleDeg: number,
  ): { uv: [number, number][]; holes?: [number, number][][] }[] {
    if (!this.smlib || targets.length === 0 || profiles.length === 0) return profiles;
    const parts = targets.map((t) => asPart(t));
    const host = hostPlane(this.smlib, frame);
    const snapped = snapRevolveToPlane(frame, profiles, axis);
    const axOrig = snapped.axis.origin;
    const axLen = Math.hypot(snapped.axis.dir[0], snapped.axis.dir[1], snapped.axis.dir[2]);
    if (axLen < 1e-9) return profiles;
    const kx = snapped.axis.dir[0] / axLen;
    const ky = snapped.axis.dir[1] / axLen;
    const kz = snapped.axis.dir[2] / axLen;

    // Project axis into sketch 2D coordinates to guard axis-adjacent edges.
    const relX = axOrig[0] - host.origin.x;
    const relY = axOrig[1] - host.origin.y;
    const relZ = axOrig[2] - host.origin.z;
    const axOu = relX * host.xDir.x + relY * host.xDir.y + relZ * host.xDir.z;
    const axOv = relX * host.yDir.x + relY * host.yDir.y + relZ * host.yDir.z;
    let axDu = kx * host.xDir.x + ky * host.xDir.y + kz * host.xDir.z;
    let axDv = kx * host.yDir.x + ky * host.yDir.y + kz * host.yDir.z;
    const axD2 = Math.hypot(axDu, axDv);
    if (axD2 < 1e-9) return profiles;
    axDu /= axD2;
    axDv /= axD2;
    const signedAxisDist = (pt: [number, number]) => (pt[0] - axOu) * -axDv + (pt[1] - axOv) * axDu;

    const fullTurn = Math.abs(Math.abs(sweepAngleDeg) - 360) < 0.01;
    const sweepAngles: number[] = [];
    if (fullTurn) {
      const steps = 16;
      for (let k = 0; k < steps; k += 1) sweepAngles.push((k * 2 * Math.PI) / steps);
    } else {
      const startRad = (startAngleDeg * Math.PI) / 180;
      const totalRad = (sweepAngleDeg * Math.PI) / 180;
      const steps = Math.max(5, Math.ceil(Math.abs(sweepAngleDeg) / 22.5));
      for (let k = 0; k <= steps; k += 1) sweepAngles.push(startRad + (totalRad * k) / steps);
    }
    const trig = sweepAngles.map((a) => ({ c: Math.cos(a), s: Math.sin(a) }));

    const toWorldRotated = (uv: [number, number], c: number, s: number): [number, number, number] => {
      const px = host.origin.x + host.xDir.x * uv[0] + host.yDir.x * uv[1] - axOrig[0];
      const py = host.origin.y + host.xDir.y * uv[0] + host.yDir.y * uv[1] - axOrig[1];
      const pz = host.origin.z + host.xDir.z * uv[0] + host.yDir.z * uv[1] - axOrig[2];
      const dot = kx * px + ky * py + kz * pz;
      const cx = ky * pz - kz * py;
      const cy = kz * px - kx * pz;
      const cz = kx * py - ky * px;
      const oneMinusC = 1 - c;
      return [
        axOrig[0] + px * c + cx * s + kx * dot * oneMinusC,
        axOrig[1] + py * c + cy * s + ky * dot * oneMinusC,
        axOrig[2] + pz * c + cz * s + kz * dot * oneMinusC,
      ];
    };

    const isPointInAnyPart = (pt: [number, number, number]): boolean => {
      for (const part of parts) {
        try {
          if (part.contains(pt)) return true;
        } catch {
          return true;
        }
      }
      return false;
    };

    return snapped.loops.map((p) => {
      const baseUv = p.uv;
      const nPts = baseUv.length;
      if (nPts < 3 || detectCircle(baseUv) != null) return p;
      const curvedProfile = hasArcsOrCircle(baseUv);
      const isArcChord = new Array<boolean>(nPts).fill(false);
      if (curvedProfile && nPts >= 4) {
        for (let i = 0; i < nPts; i += 1) {
          const p0 = baseUv[i];
          const p1 = baseUv[(i + 1) % nPts];
          const p2 = baseUv[(i + 2) % nPts];
          const p3 = baseUv[(i + 3) % nPts];
          const seg1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
          const seg2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
          const seg3 = Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
          const c1 = circumcircle(p0, p1, p2);
          const c2 = circumcircle(p1, p2, p3);
          if (
            c1 &&
            c2 &&
            c1.r >= 0.2 &&
            c1.r <= 1e5 &&
            seg1 <= 0.45 * c1.r &&
            seg2 <= 0.45 * c1.r &&
            seg3 <= 0.45 * c2.r &&
            Math.abs(c1.r - c2.r) <= Math.max(0.05 * c1.r, 0.1) &&
            Math.hypot(c1.center[0] - c2.center[0], c1.center[1] - c2.center[1]) <= Math.max(0.05 * c1.r, 0.1) &&
            Math.abs(seg1 - seg2) <= Math.max(0.35 * seg1, 0.1) &&
            Math.abs(seg2 - seg3) <= Math.max(0.35 * seg2, 0.1)
          ) {
            isArcChord[i] = true;
            isArcChord[(i + 1) % nPts] = true;
            isArcChord[(i + 2) % nPts] = true;
          }
        }
      }

      let area2 = 0;
      for (let i = 0; i < nPts; i += 1) {
        const a = baseUv[i];
        const b = baseUv[(i + 1) % nPts];
        area2 += a[0] * b[1] - b[0] * a[1];
      }
      if (Math.abs(area2) < 1e-8) return p;
      const ccw = area2 > 0 ? 1 : -1;

      const edgeLines: { a: [number, number]; dx: number; dy: number; len: number; nx: number; ny: number; off: number }[] = [];
      let anyShifted = false;
      const SHIFT_MM = 0.05;
      for (let i = 0; i < nPts; i += 1) {
        const a = baseUv[i];
        const b = baseUv[(i + 1) % nPts];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-9) {
          edgeLines.push({ a, dx, dy, len: 0, nx: 0, ny: 0, off: 0 });
          continue;
        }
        const nx = (ccw * dy) / len;
        const ny = (-ccw * dx) / len;
        let off = 0;
        const rA = signedAxisDist(a);
        const rB = signedAxisDist(b);
        const onAxis = Math.abs(rA) < 1e-3 && Math.abs(rB) < 1e-3;
        const rAShift = signedAxisDist([a[0] + nx * SHIFT_MM, a[1] + ny * SHIFT_MM]);
        const rBShift = signedAxisDist([b[0] + nx * SHIFT_MM, b[1] + ny * SHIFT_MM]);
        const crossesAxis =
          (Math.abs(rA) > 1e-3 && (rA * rAShift <= 0 || Math.abs(rAShift) < 1e-3)) ||
          (Math.abs(rB) > 1e-3 && (rB * rBShift <= 0 || Math.abs(rBShift) < 1e-3));

        if (!isArcChord[i] && !onAxis && !crossesAxis && (!curvedProfile || len > 0.2)) {
          let openAir = true;
          outerProbe: for (const dist of [0.01, 0.05, 0.12]) {
            for (const frac of [0.15, 0.5, 0.85]) {
              const probeUv: [number, number] = [
                a[0] + dx * frac + nx * dist,
                a[1] + dy * frac + ny * dist,
              ];
              for (const { c, s } of trig) {
                if (isPointInAnyPart(toWorldRotated(probeUv, c, s))) {
                  openAir = false;
                  break outerProbe;
                }
              }
            }
          }
          if (openAir) {
            off = SHIFT_MM;
            anyShifted = true;
          }
        }
        edgeLines.push({
          a: [a[0] + nx * off, a[1] + ny * off],
          dx,
          dy,
          len,
          nx,
          ny,
          off,
        });
      }
      if (!anyShifted) return p;

      const shiftedUv: [number, number][] = [];
      for (let i = 0; i < nPts; i += 1) {
        const orig = baseUv[i];
        const prevIdx = (i + nPts - 1) % nPts;
        const prev = edgeLines[prevIdx];
        const curr = edgeLines[i];
        if (prev.off === 0 && curr.off === 0) {
          shiftedUv.push(orig);
          continue;
        }
        if (prev.off === 0 && curr.off > 0 && isArcChord[prevIdx]) {
          shiftedUv.push(orig);
          shiftedUv.push([orig[0] + curr.nx * curr.off, orig[1] + curr.ny * curr.off]);
          continue;
        }
        if (prev.off > 0 && curr.off === 0 && isArcChord[i]) {
          shiftedUv.push([orig[0] + prev.nx * prev.off, orig[1] + prev.ny * prev.off]);
          shiftedUv.push(orig);
          continue;
        }
        if (prev.len < 1e-9 || curr.len < 1e-9) {
          shiftedUv.push(orig);
          continue;
        }
        const det = prev.dx * curr.dy - prev.dy * curr.dx;
        if (Math.abs(det) <= 1e-4 * prev.len * curr.len) {
          const mx = (prev.nx * prev.off + curr.nx * prev.off) * 0.5;
          const my = (prev.ny * prev.off + curr.ny * prev.off) * 0.5;
          shiftedUv.push([orig[0] + mx, orig[1] + my]);
          continue;
        }
        const rx = curr.a[0] - prev.a[0];
        const ry = curr.a[1] - prev.a[1];
        const t = (rx * curr.dy - ry * curr.dx) / det;
        const cand: [number, number] = [prev.a[0] + prev.dx * t, prev.a[1] + prev.dy * t];
        const maxMove = Math.max(0.05, Math.max(prev.off, curr.off) * 3);
        shiftedUv.push(Math.hypot(cand[0] - orig[0], cand[1] - orig[1]) > maxMove ? orig : cand);
      }
      return {
        uv: shiftedUv,
        ...(p.holes ? { holes: p.holes } : {}),
      };
    });
  }

  /**
   * Align a join-extrude's frame origin and 2D profile vertices onto the host body's exact
   * Float64 planar faces when they sit within sub-20-micron Float32/6-decimal snap drift
   * (e.g. a sketch hosted on a face whose outline came from Float32 tessellation).
   * Eliminates 1e-6 mm flush steps that leave split faces, break native fillets at matching
   * radii, and produce coaxial cylinder seams.
   */
  public prepareJoinExtrusion<
    P extends {
      uv: [number, number][];
      holes?: [number, number][][];
      edgeIds?: string[];
      splineIds?: ReadonlySet<string>;
    },
  >(
    shape: ShapeHandle,
    frame: ProfileFrame,
    profiles: P[],
    range?: ExtrudeRange,
  ): { frame: ProfileFrame; profiles: P[]; range?: ExtrudeRange } {
    if (!this.smlib || profiles.length === 0) return { frame, profiles, ...(range ? { range } : {}) };
    const SNAP_MM = 2e-5;
    const part = asPart(shape);
    const host = hostPlane(this.smlib, frame);
    const n = host.normal;

    // Collect coplanar planar host faces once for both entry-plane and far-cap snapping.
    const coplanarOffsets: number[] = [];
    for (const face of part.faces()) {
      if (!face.isPlanar) continue;
      const fn = face.normalAt();
      if (Math.abs(fn.x * n.x + fn.y * n.y + fn.z * n.z) < 0.9999) continue;
      const at = facePoint(face);
      coplanarOffsets.push(
        (at.x - host.origin.x) * n.x + (at.y - host.origin.y) * n.y + (at.z - host.origin.z) * n.z,
      );
    }

    // 1. Snap frame origin onto a coplanar host face within SNAP_MM along extrusion normal.
    let nextFrame = frame;
    let entryShift = 0;
    let bestEntryAbs = SNAP_MM;
    for (const gap of coplanarOffsets) {
      if (Math.abs(gap) <= bestEntryAbs) {
        bestEntryAbs = Math.abs(gap);
        entryShift = gap;
      }
    }
    if (Math.abs(entryShift) > 1e-12) {
      nextFrame = {
        ...frame,
        origin: [
          frame.origin[0] + n.x * entryShift,
          frame.origin[1] + n.y * entryShift,
          frame.origin[2] + n.z * entryShift,
        ],
      };
    }

    // 1b. Snap non-zero cap endpoints onto coplanar host faces within SNAP_MM so join extrusions
    // spanning to an opposite host face land at exact Float64 plane parity without 1e-6 mm steps.
    let nextRange = range;
    if (range && !range.both) {
      let nextStart = range.start;
      let nextEnd = range.end;
      const snapCap = (cap: number): number => {
        if (Math.abs(cap) <= 1e-9) return cap;
        let bestTarget = cap;
        let bestAbs = SNAP_MM;
        for (const hostOff of coplanarOffsets) {
          const targetInNextFrame = hostOff - entryShift;
          const err = Math.abs(targetInNextFrame - cap);
          if (err <= bestAbs) {
            bestAbs = err;
            bestTarget = targetInNextFrame;
          }
        }
        return Math.abs(bestTarget - cap) > 1e-12 ? bestTarget : cap;
      };
      nextStart = snapCap(range.start);
      nextEnd = snapCap(range.end);
      if (nextStart !== range.start || nextEnd !== range.end) {
        nextRange = { ...range, start: nextStart, end: nextEnd };
      }
    }

    // 2. Collect host planar side walls perpendicular to the extrusion normal that meet this plane.
    const nextHost = hostPlane(this.smlib, nextFrame);
    const originAlongN =
      nextHost.origin.x * nextHost.normal.x +
      nextHost.origin.y * nextHost.normal.y +
      nextHost.origin.z * nextHost.normal.z;
    const sideLines = this.collectPerpSideLines(part, nextHost, originAlongN, originAlongN);
    if (sideLines.length === 0) return { frame: nextFrame, profiles, ...(nextRange ? { range: nextRange } : {}) };

    const nextProfiles = profiles.map((p) => {
      let changed = false;
      const nextUv = p.uv.map((pt) => {
        const snapped = this.snapUvToSideLines(pt, sideLines, SNAP_MM);
        if (snapped !== pt) changed = true;
        return snapped;
      });
      const nextHoles = p.holes?.map((ring) =>
        ring.map((pt) => {
          const snapped = this.snapUvToSideLines(pt, sideLines, SNAP_MM);
          if (snapped !== pt) changed = true;
          return snapped;
        }),
      );
      if (!changed) return p;
      return {
        ...p,
        uv: nextUv,
        ...(nextHoles ? { holes: nextHoles } : {}),
      };
    });

    return { frame: nextFrame, profiles: nextProfiles, ...(nextRange ? { range: nextRange } : {}) };
  }

  /** Project host planar side walls perpendicular to `host.normal` into 2D sketch UV lines `ax*u + ay*v = c`. */
  private collectPerpSideLines(
    part: SmlibPart,
    host: ReturnType<typeof hostPlane>,
    minAlongN: number,
    maxAlongN: number,
  ): { ax: number; ay: number; c: number }[] {
    const nn = host.normal;
    const ox = host.origin.x;
    const oy = host.origin.y;
    const oz = host.origin.z;
    const sideLines: { ax: number; ay: number; c: number }[] = [];
    for (const face of part.faces()) {
      if (!face.isPlanar) continue;
      const fn = face.normalAt();
      if (Math.abs(fn.x * nn.x + fn.y * nn.y + fn.z * nn.z) > 1e-4) continue;
      const fb = face.bbox();
      const minN =
        (nn.x >= 0 ? fb.min.x : fb.max.x) * nn.x +
        (nn.y >= 0 ? fb.min.y : fb.max.y) * nn.y +
        (nn.z >= 0 ? fb.min.z : fb.max.z) * nn.z;
      const maxN =
        (nn.x >= 0 ? fb.max.x : fb.min.x) * nn.x +
        (nn.y >= 0 ? fb.max.y : fb.min.y) * nn.y +
        (nn.z >= 0 ? fb.max.z : fb.min.z) * nn.z;
      if (maxAlongN < minN - 0.1 || minAlongN > maxN + 0.1) continue;
      const rawAx = fn.x * host.xDir.x + fn.y * host.xDir.y + fn.z * host.xDir.z;
      const rawAy = fn.x * host.yDir.x + fn.y * host.yDir.y + fn.z * host.yDir.z;
      const len = Math.hypot(rawAx, rawAy);
      if (len < 0.999) continue;
      const ax = rawAx / len;
      const ay = rawAy / len;
      const at = facePoint(face);
      const c = ((at.x - ox) * fn.x + (at.y - oy) * fn.y + (at.z - oz) * fn.z) / len;
      const duplicate = sideLines.some(
        (existing) =>
          Math.abs(existing.ax * ax + existing.ay * ay) > 0.999999 &&
          Math.abs(existing.c - (existing.ax * ax + existing.ay * ay > 0 ? c : -c)) < 1e-7,
      );
      if (!duplicate) sideLines.push({ ax, ay, c });
    }
    return sideLines;
  }

  /** Project host cylindrical side walls coaxial with `host.normal` into 2D sketch UV circles `{ cx, cy, r }`. */
  private collectCoaxialSideCylinders(
    part: SmlibPart,
    host: ReturnType<typeof hostPlane>,
    minAlongN: number,
    maxAlongN: number,
  ): { cx: number; cy: number; r: number }[] {
    const nn = host.normal;
    const ox = host.origin.x;
    const oy = host.origin.y;
    const oz = host.origin.z;
    const cyls: { cx: number; cy: number; r: number }[] = [];
    for (const face of part.faces()) {
      if (face.geomType !== 'cylinder') continue;
      let ax: { origin: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } };
      let radius: number;
      try {
        ax = face.axis;
        radius = face.radius;
      } catch {
        continue;
      }
      if (typeof radius !== 'number' || !(radius > 1e-4)) continue;
      const dLen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
      if (!(dLen > 1e-9)) continue;
      const dot =
        Math.abs(ax.direction.x * nn.x + ax.direction.y * nn.y + ax.direction.z * nn.z) / dLen;
      if (dot < 0.9999) continue;
      const fb = face.bbox();
      const minN =
        (nn.x >= 0 ? fb.min.x : fb.max.x) * nn.x +
        (nn.y >= 0 ? fb.min.y : fb.max.y) * nn.y +
        (nn.z >= 0 ? fb.min.z : fb.max.z) * nn.z;
      const maxN =
        (nn.x >= 0 ? fb.max.x : fb.min.x) * nn.x +
        (nn.y >= 0 ? fb.max.y : fb.min.y) * nn.y +
        (nn.z >= 0 ? fb.max.z : fb.min.z) * nn.z;
      if (maxAlongN < minN - 0.1 || minAlongN > maxN + 0.1) continue;
      const dx = ax.origin.x - ox;
      const dy = ax.origin.y - oy;
      const dz = ax.origin.z - oz;
      const cx = dx * host.xDir.x + dy * host.xDir.y + dz * host.xDir.z;
      const cy = dx * host.yDir.x + dy * host.yDir.y + dz * host.yDir.z;
      const dup = cyls.some(
        (c) => Math.hypot(c.cx - cx, c.cy - cy) < 1e-5 && Math.abs(c.r - radius) < 1e-5,
      );
      if (!dup) cyls.push({ cx, cy, r: radius });
    }
    return cyls;
  }

  /**
   * Snap vertices of `face:` circular arc runs (including mid-chord clipped endpoints) onto
   * their matching exact Float64 host cylinder circle — and, when one side of that cylinder is
   * verified open air, step the arc radially outward into open air by 0.05 mm (matching how
   * straight open-air edges are cleared) so the boolean cut never leaves coincident curved skins
   * or razor-thin chord slivers.
   */
  private snapArcRunsToSideCylinders(
    uv: [number, number][],
    cyls: { cx: number; cy: number; r: number }[],
    part: SmlibPart,
    toWorldAt: (uv: [number, number], depthOffset: number) => [number, number, number],
    entrySign: number,
    cutSign: number,
    cutSpan: number,
    edgeIds?: string[],
  ): { uv: [number, number][]; edgeIds?: string[]; snapped: boolean } {
    const n = uv.length;
    if (n < 4 || cyls.length === 0 || !edgeIds || edgeIds.length !== n) return { uv, snapped: false };
    const out = uv.map((pt) => [pt[0], pt[1]] as [number, number]);
    let snapped = false;
    let firstArcInteriorIdx = -1;
    const isFaceIdx = (idx: number): boolean => {
      const prevE = edgeIds[(idx - 1 + n) % n] ?? '';
      const currE = edgeIds[idx] ?? '';
      return prevE.startsWith('face:') || currE.startsWith('face:');
    };
    const isAirAtUv = (probeUv: [number, number]): boolean => {
      try {
        const pAbove = toWorldAt(probeUv, entrySign * 0.05);
        const pShallow = toWorldAt(probeUv, cutSign * Math.min(0.1, cutSpan * 0.25));
        const pQuarter = toWorldAt(probeUv, cutSign * cutSpan * 0.25);
        const pMid = toWorldAt(probeUv, cutSign * cutSpan * 0.5);
        const pThreeQuarter = toWorldAt(probeUv, cutSign * cutSpan * 0.75);
        const pDeep = toWorldAt(probeUv, cutSign * Math.max(cutSpan - 0.1, cutSpan * 0.9));
        return (
          !part.contains(pAbove) &&
          !part.contains(pShallow) &&
          !part.contains(pQuarter) &&
          !part.contains(pMid) &&
          !part.contains(pThreeQuarter) &&
          !part.contains(pDeep)
        );
      } catch {
        return false;
      }
    };
    const intersectLineCircle = (
      a: [number, number],
      b: [number, number],
      cyl: { cx: number; cy: number; r: number },
    ): [number, number] | null => {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      if (len2 < 1e-12) return null;
      const fx = a[0] - cyl.cx;
      const fy = a[1] - cyl.cy;
      const B = 2 * (fx * dx + fy * dy);
      const C = fx * fx + fy * fy - cyl.r * cyl.r;
      const disc = B * B - 4 * len2 * C;
      if (disc < 0) return null;
      const s = Math.sqrt(disc);
      const t1 = (-B - s) / (2 * len2);
      const t2 = (-B + s) / (2 * len2);
      const bestT = Math.abs(t1 - 1) <= Math.abs(t2 - 1) ? t1 : t2;
      return [a[0] + dx * bestT, a[1] + dy * bestT];
    };

    const visited = new Array<boolean>(n).fill(false);
    for (let i = 0; i < n; i += 1) {
      if (visited[i]) continue;
      // Only consider runs whose chords are actually `face:` edges when edgeIds are present.
      if (edgeIds && edgeIds.length === n && !(edgeIds[i]?.startsWith('face:'))) continue;
      let matchedCyl: { cx: number; cy: number; r: number } | null = null;
      for (const cyl of cyls) {
        const tol = Math.min(0.02, 0.005 * cyl.r);
        let ok = true;
        for (let k = 0; k < 4; k += 1) {
          const p = out[(i + k) % n]!;
          const err = Math.abs(Math.hypot(p[0] - cyl.cx, p[1] - cyl.cy) - cyl.r);
          if (err > tol) {
            ok = false;
            break;
          }
        }
        if (ok) {
          matchedCyl = cyl;
          break;
        }
      }
      if (!matchedCyl) continue;

      const tol = Math.min(0.02, 0.005 * matchedCyl.r);
      // Expand run backward & forward across vertices lying on the exact cylinder within Float32 tol.
      let runStart = i;
      let runEnd = (i + 3) % n;
      let len = 4;
      for (let step = 0; step < n && len < n; step += 1) {
        const prevIdx = (runStart - 1 + n) % n;
        if (visited[prevIdx]) break;
        const p = out[prevIdx]!;
        if (Math.abs(Math.hypot(p[0] - matchedCyl.cx, p[1] - matchedCyl.cy) - matchedCyl.r) > tol) break;
        runStart = prevIdx;
        len += 1;
      }
      for (let step = 0; step < n && len < n; step += 1) {
        const nextIdx = (runEnd + 1) % n;
        if (visited[nextIdx]) break;
        const p = out[nextIdx]!;
        if (Math.abs(Math.hypot(p[0] - matchedCyl.cx, p[1] - matchedCyl.cy) - matchedCyl.r) > tol) break;
        runEnd = nextIdx;
        len += 1;
      }
      if (len >= 4 && firstArcInteriorIdx < 0) {
        firstArcInteriorIdx = (runStart + Math.min(2, len - 2)) % n;
      }
      // Estimate max chord length across the run to compute true worst-case chord sagitta
      // (SMLib outline polygons can have non-uniform chord spacing around a circle).
      let maxChordLen = 0;
      for (let k = 0; k + 1 < len; k += 1) {
        const a = out[(runStart + k) % n]!;
        const b = out[(runStart + k + 1) % n]!;
        const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (d > maxChordLen) maxChordLen = d;
      }
      const maxSagitta = (maxChordLen * maxChordLen) / (8 * matchedCyl.r);
      const clipTol = Math.min(Math.max(0.05, maxSagitta * 1.5), 0.03 * matchedCyl.r);

      // Probe radially outside & inside across the full arc span at both 0.05 mm and 0.12 mm
      // to verify genuine open air (never expanding into a stepped wall or adjacent fillet).
      const airOffset = Math.min(0.05, matchedCyl.r * 0.1);
      const airClear = Math.min(0.12, matchedCyl.r * 0.2);
      let targetR = matchedCyl.r;
      const sampleIdxs = [
        runStart % n,
        (runStart + Math.floor(len * 0.25)) % n,
        (runStart + Math.floor(len * 0.5)) % n,
        (runStart + Math.floor(len * 0.75)) % n,
        runEnd % n,
      ];
      const probeSide = (rProbe: number) =>
        sampleIdxs.every((idx) => {
          const p = out[idx]!;
          const rc = Math.hypot(p[0] - matchedCyl.cx, p[1] - matchedCyl.cy);
          if (rc <= 1e-6) return false;
          const u = matchedCyl.cx + ((p[0] - matchedCyl.cx) / rc) * rProbe;
          const v = matchedCyl.cy + ((p[1] - matchedCyl.cy) / rc) * rProbe;
          return isAirAtUv([u, v]);
        });
      const outAir = probeSide(matchedCyl.r + airOffset) && probeSide(matchedCyl.r + airClear);
      const inAir =
        matchedCyl.r > airClear * 2 &&
        probeSide(matchedCyl.r - airOffset) &&
        probeSide(matchedCyl.r - airClear);
      if (outAir && !inAir) {
        targetR = matchedCyl.r + airOffset;
      } else if (inAir && !outAir) {
        targetR = matchedCyl.r - airOffset;
      }
      const targetCyl = { cx: matchedCyl.cx, cy: matchedCyl.cy, r: targetR };

      // Snap interior vertices radially onto the target cylinder circle.
      for (let k = 0; k < len; k += 1) {
        const idx = (runStart + k) % n;
        visited[idx] = true;
        if (!isFaceIdx(idx)) continue;
        const p = out[idx]!;
        const rCur = Math.hypot(p[0] - matchedCyl.cx, p[1] - matchedCyl.cy);
        if (rCur > 1e-6 && Math.abs(rCur - targetR) > 1e-7) {
          out[idx] = [
            matchedCyl.cx + ((p[0] - matchedCyl.cx) / rCur) * targetR,
            matchedCyl.cy + ((p[1] - matchedCyl.cy) / rCur) * targetR,
          ];
          snapped = true;
        }
      }

      // Snap immediately preceding/following mid-chord clipped endpoints onto the target circle
      // along their adjacent straight cut line direction so radial wall angles stay unchanged.
      const trySnapClipped = (clipIdx: number, lineAnchorIdx: number) => {
        if (visited[clipIdx] || !isFaceIdx(clipIdx)) return;
        const cp = out[clipIdx]!;
        const radErr = Math.hypot(cp[0] - matchedCyl.cx, cp[1] - matchedCyl.cy) - matchedCyl.r;
        if (radErr > 0.005 || Math.abs(radErr) > clipTol) return;
        const hit = intersectLineCircle(out[lineAnchorIdx]!, cp, targetCyl);
        if (!hit) return;
        if (Math.hypot(hit[0] - cp[0], hit[1] - cp[1]) <= Math.max(clipTol * 2.5, 0.25) + airOffset) {
          out[clipIdx] = hit;
          visited[clipIdx] = true;
          snapped = true;
        }
      };
      if (len < n - 1) {
        const prevClip = (runStart - 1 + n) % n;
        const prevAnchor = (runStart - 2 + n) % n;
        trySnapClipped(prevClip, prevAnchor);
        const nextClip = (runEnd + 1) % n;
        const nextAnchor = (runEnd + 2) % n;
        trySnapClipped(nextClip, nextAnchor);
      }
    }
    if (!snapped) return { uv, snapped: false };
    // Rotate so index 0 starts cleanly inside a verified circular arc; loopToEdges then
    // marches to the true arc end corner without tripping on radial-corner trapezoids.
    if (firstArcInteriorIdx > 0 && firstArcInteriorIdx < n) {
      const rotUv = [...out.slice(firstArcInteriorIdx), ...out.slice(0, firstArcInteriorIdx)];
      const rotEdgeIds = [...edgeIds.slice(firstArcInteriorIdx), ...edgeIds.slice(0, firstArcInteriorIdx)];
      return { uv: rotUv, edgeIds: rotEdgeIds, snapped: true };
    }
    return { uv: out, snapped: true };
  }

  /** Snap a 2D sketch UV point onto up to two intersecting perpendicular host side walls within `snapMm`. */
  private snapUvToSideLines(
    pt: [number, number],
    sideLines: { ax: number; ay: number; c: number }[],
    snapMm: number,
  ): [number, number] {
    const [u, v] = pt;
    let best0: { ax: number; ay: number; c: number; err: number } | null = null;
    let best1: { ax: number; ay: number; c: number; err: number } | null = null;
    for (const line of sideLines) {
      const err = line.ax * u + line.ay * v - line.c;
      const absErr = Math.abs(err);
      if (absErr > snapMm) continue;
      if (!best0 || absErr < Math.abs(best0.err)) {
        if (best0 && Math.abs(best0.ax * line.ay - best0.ay * line.ax) > 0.1) {
          best1 = best0;
        }
        best0 = { ...line, err };
      } else if (
        Math.abs(best0.ax * line.ay - best0.ay * line.ax) > 0.1 &&
        (!best1 || absErr < Math.abs(best1.err))
      ) {
        best1 = { ...line, err };
      }
    }
    if (!best0) return pt;
    if (best1) {
      const det = best0.ax * best1.ay - best0.ay * best1.ax;
      if (Math.abs(det) > 0.1) {
        const nu = (best0.c * best1.ay - best0.ay * best1.c) / det;
        const nv = (best0.ax * best1.c - best0.c * best1.ax) / det;
        if (Math.hypot(nu - u, nv - v) <= snapMm * 4) {
          return [nu, nv];
        }
      }
    }
    return [u - best0.ax * best0.err, v - best0.ay * best0.err];
  }

  /** Stamp unnamed faces so a later click can pull the cap or a side. */
  public nameFacesAlong(
    part: SmlibPart,
    featureId: string,
    nx: number,
    ny: number,
    nz: number,
    tag: string,
    curveHints?: { id: string; point: [number, number, number] }[],
  ): SmlibPart {
    const nLen = Math.hypot(nx, ny, nz) || 1;
    const ux = nx / nLen;
    const uy = ny / nLen;
    const uz = nz / nLen;
    const placed = [...part.faces()]
      .filter((face) => !face.name)
      .map((face) => {
        const planar = Boolean(face.isPlanar);
        if (planar) {
          const normal = face.normalAt();
          const cap = Math.abs(normal.x * ux + normal.y * uy + normal.z * uz) > 0.7;
          if (cap) {
            const v0 = face.vertices()[0]?.point;
            const at: [number, number, number] = v0
              ? [v0.x, v0.y, v0.z]
              : (() => {
                  const c = face.center();
                  return [c.x, c.y, c.z];
                })();
            return {
              face,
              at,
              along: at[0] * ux + at[1] * uy + at[2] * uz,
              cap: true,
              planar: true,
              normal: [normal.x, normal.y, normal.z] as [number, number, number],
              fullCyl: null as { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number; r: number } | null,
            };
          }
          const center = face.center();
          return {
            face,
            at: [center.x, center.y, center.z] as [number, number, number],
            along: center.x * ux + center.y * uy + center.z * uz,
            cap: false,
            planar: true,
            normal: [normal.x, normal.y, normal.z] as [number, number, number],
            fullCyl: null as { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number; r: number } | null,
          };
        }
        if (face.geomType === 'cylinder') {
          try {
            const r = face.radius;
            const ax = face.axis;
            const alen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
            if (typeof r === 'number' && Number.isFinite(r) && r > 1e-6 && alen > 1e-9) {
              const dx = ax.direction.x / alen;
              const dy = ax.direction.y / alen;
              const dz = ax.direction.z / alen;
              if (Math.abs(dx * ux + dy * uy + dz * uz) > 0.999) {
                const isFullCircle = face.edges().some((e) => e.geomType === 'circle' && e.isClosed);
                if (isFullCircle) {
                  const at: [number, number, number] = [ax.origin.x, ax.origin.y, ax.origin.z];
                  return {
                    face,
                    at,
                    along: at[0] * ux + at[1] * uy + at[2] * uz,
                    cap: false,
                    planar: false,
                    normal: [0, 0, 0] as [number, number, number],
                    fullCyl: { ox: ax.origin.x, oy: ax.origin.y, oz: ax.origin.z, dx, dy, dz, r },
                  };
                }
              }
            }
          } catch {
            // Fall through to general face.center()/normalAt() path.
          }
        }
        const center = face.center();
        const normal = face.normalAt();
        return {
          face,
          at: [center.x, center.y, center.z] as [number, number, number],
          along: center.x * ux + center.y * uy + center.z * uz,
          cap: Math.abs(normal.x * ux + normal.y * uy + normal.z * uz) > 0.7,
          planar: false,
          normal: [normal.x, normal.y, normal.z] as [number, number, number],
          fullCyl: null as { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number; r: number } | null,
        };
      });
    const caps = placed.filter((item) => item.cap).sort((a, b) => a.along - b.along);
    const capStart = caps[0];
    const capEnd = caps[caps.length - 1];
    const midAlong = capStart && capEnd ? (capStart.along + capEnd.along) * 0.5 : 0;
    const sides = placed.filter((item) => item !== capEnd && !(item === capStart && capStart !== capEnd));
    const orderedSides = orderAroundAxis(sides, ux, uy, uz);
    const sideIndex = new Map(orderedSides.map((item, index) => [item, index]));
    const usedSides = new Map<string, number>();
    const usedHintIds = new Set<string>();
    const ordered = [
      ...(capStart && capStart !== capEnd ? [capStart] : []),
      ...(capEnd ? [capEnd] : []),
      ...orderedSides,
    ];
    const facesToName: Face[] = [];
    const namesToApply: string[] = [];
    for (const item of ordered) {
      let role: string;
      if (item === capEnd) {
        role = `${tag}.cap.end`;
      } else if (item === capStart && capStart !== capEnd) {
        role = `${tag}.cap.start`;
      } else {
        let matchedCurveId: string | null = null;
        if (!item.planar && curveHints && curveHints.length > 0) {
          let bestDist = 0.05;
          let cyl = item.fullCyl;
          if (!cyl && item.face.geomType === 'cylinder') {
            try {
              const r = item.face.radius;
              const ax = item.face.axis;
              const alen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
              if (typeof r === 'number' && Number.isFinite(r) && r > 1e-6 && alen > 1e-9) {
                cyl = {
                  ox: ax.origin.x,
                  oy: ax.origin.y,
                  oz: ax.origin.z,
                  dx: ax.direction.x / alen,
                  dy: ax.direction.y / alen,
                  dz: ax.direction.z / alen,
                  r,
                };
              }
            } catch {
              cyl = null;
            }
          }
          for (const hint of curveHints) {
            if (usedHintIds.has(hint.id)) continue;
            const hintAlong = hint.point[0] * ux + hint.point[1] * uy + hint.point[2] * uz;
            const shift = capStart && capEnd ? midAlong - hintAlong : 0;
            const probe: [number, number, number] = [
              hint.point[0] + ux * shift,
              hint.point[1] + uy * shift,
              hint.point[2] + uz * shift,
            ];
            let d = Infinity;
            if (cyl) {
              const vx = probe[0] - cyl.ox;
              const vy = probe[1] - cyl.oy;
              const vz = probe[2] - cyl.oz;
              const proj = vx * cyl.dx + vy * cyl.dy + vz * cyl.dz;
              const px = vx - cyl.dx * proj;
              const py = vy - cyl.dy * proj;
              const pz = vz - cyl.dz * proj;
              const radialDist = Math.abs(Math.hypot(px, py, pz) - cyl.r);
              if (radialDist > bestDist) continue;
              if (item.fullCyl) {
                d = radialDist;
              }
            }
            if (!Number.isFinite(d)) {
              try {
                const hit = item.face.closestPoint(probe);
                d = Math.hypot(hit.x - probe[0], hit.y - probe[1], hit.z - probe[2]);
              } catch {
                d = Infinity;
              }
            }
            if (d < bestDist) {
              bestDist = d;
              matchedCurveId = hint.id;
              if (bestDist < 1e-4) break;
            }
          }
          if (matchedCurveId) usedHintIds.add(matchedCurveId);
        }
        if (matchedCurveId) {
          role = `${tag}.side.${matchedCurveId}`;
        } else {
          const directed = item.planar ? sideRole(item.normal) : null;
          let sideName = `${tag}.side.${sideIndex.get(item) ?? 0}`;
          if (directed) {
            const count = usedSides.get(directed) ?? 0;
            usedSides.set(directed, count + 1);
            sideName = count === 0 ? `${tag}.${directed}` : `${tag}.${directed}.${count + 1}`;
          }
          role = sideName;
        }
      }
      facesToName.push(item.face);
      namesToApply.push(makeFaceName(featureId, role));
    }
    return batchNameFaces(part, facesToName, namesToApply);
  }

  private tessellateFacesIncremental(
    solid: SmlibPart,
    faces: Face[],
    tolPairs: ReadonlyArray<readonly [number | null, number]>,
    prevFaceCache: Map<string, CachedFaceGeom> | undefined,
    nextFaceCache?: Map<string, CachedFaceGeom>,
  ): CachedFaceGeom[] {
    const canSubset =
      !!prevFaceCache &&
      prevFaceCache.size > 0 &&
      faces.length >= 12 &&
      typeof this.smlib!.faceMeshesSubset === 'function';

    let fingerprints: (string | null)[] | null = null;
    if (canSubset) {
      fingerprints = new Array<string | null>(faces.length);
      const reused = new Map<number, CachedFaceGeom>();
      const changedIndices: number[] = [];
      for (let i = 0; i < faces.length; i += 1) {
        const fp = faceGeomFingerprint(faces[i]);
        fingerprints[i] = fp;
        const hit = fp ? prevFaceCache.get(fp) : undefined;
        if (hit) {
          reused.set(i, hit);
        } else {
          changedIndices.push(i);
        }
      }

      if (changedIndices.length === 0) {
        const geoms = new Array<CachedFaceGeom>(faces.length);
        for (let i = 0; i < faces.length; i += 1) {
          const g = reused.get(i)!;
          geoms[i] = g;
          if (nextFaceCache && fingerprints[i]) nextFaceCache.set(fingerprints[i]!, g);
        }
        return geoms;
      }

      if (changedIndices.length <= Math.floor(faces.length * 0.65)) {
        // SMLib's `faceMeshesSubset` can invert the UV trim domain on trimmed
        // periodic/curved faces (cylinder, cone, sphere, torus) and emit bogus
        // radial cap or chord sliver triangles across `extrusion` / `bspline` faces.
        const hasPeriodicTrimmedChanged = changedIndices.some((idx) => {
          const gt = faces[idx]?.geomType;
          return (
            gt === 'cylinder' ||
            gt === 'cone' ||
            gt === 'sphere' ||
            gt === 'torus' ||
            gt === 'extrusion' ||
            gt === 'bspline'
          );
        });
        let subMeshes: ReturnType<NonNullable<SMLibKernelAdapter['smlib']>['faceMeshes']> | null = null;
        if (!hasPeriodicTrimmedChanged) {
          for (const [tol, ang] of tolPairs) {
            try {
              subMeshes = this.smlib!.faceMeshesSubset(solid, changedIndices, tol, ang);
              if (subMeshes && subMeshes.length === changedIndices.length) break;
              if (subMeshes) {
                for (const fm of subMeshes) fm.dispose();
              }
              subMeshes = null;
            } catch {
              subMeshes = null;
            }
          }
        }
        if (subMeshes) {
          // Verify no subset mesh escaped its own B-Rep face bbox (inverted trim guard).
          let subsetValid = true;
          for (let k = 0; k < changedIndices.length; k += 1) {
            const idx = changedIndices[k]!;
            const fm = subMeshes[k]!;
            const fb = faces[idx]?.bbox();
            if (!fb || fm.vertices.length === 0) continue;
            const pad = Math.max(
              1.0,
              Math.hypot(fb.max.x - fb.min.x, fb.max.y - fb.min.y, fb.max.z - fb.min.z) * 0.05,
            );
            for (let v = 0; v + 2 < fm.vertices.length; v += 3) {
              const vx = fm.vertices[v]!;
              const vy = fm.vertices[v + 1]!;
              const vz = fm.vertices[v + 2]!;
              if (
                vx < fb.min.x - pad ||
                vx > fb.max.x + pad ||
                vy < fb.min.y - pad ||
                vy > fb.max.y + pad ||
                vz < fb.min.z - pad ||
                vz > fb.max.z + pad
              ) {
                subsetValid = false;
                break;
              }
            }
            if (!subsetValid) break;
          }
          if (!subsetValid) {
            for (const fm of subMeshes) fm.dispose();
            subMeshes = null;
          }
        }
        if (subMeshes) {
          try {
            const geoms = new Array<CachedFaceGeom>(faces.length);
            for (const [idx, g] of reused) {
              geoms[idx] = g;
              if (nextFaceCache && fingerprints[idx]) nextFaceCache.set(fingerprints[idx]!, g);
            }
            for (let k = 0; k < changedIndices.length; k += 1) {
              const idx = changedIndices[k]!;
              const fm = subMeshes[k]!;
              const pos = new Float32Array(fm.vertices);
              const indices = new Uint32Array(fm.triangles);
              const norms = buildMeshVertexNormals(pos, indices, fm.normals);
              alignSubsetFaceOrientation(faces[idx], pos, norms, indices);
              const g: CachedFaceGeom = { positions: pos, normals: norms, indices };
              geoms[idx] = g;
              if (nextFaceCache && fingerprints[idx]) nextFaceCache.set(fingerprints[idx]!, g);
            }
            return geoms;
          } finally {
            for (const fm of subMeshes) fm.dispose();
          }
        }
      }
    }

    let faceMeshesData: ReturnType<NonNullable<SMLibKernelAdapter['smlib']>['faceMeshes']> | null = null;
    for (const [tol, ang] of tolPairs) {
      try {
        faceMeshesData = this.smlib!.faceMeshes(solid, tol, ang);
        break;
      } catch {
        faceMeshesData = null;
      }
    }
    if (!faceMeshesData) {
      return [];
    }
    try {
      const geoms = new Array<CachedFaceGeom>(faceMeshesData.length);
      const shouldCache = !!nextFaceCache && faces.length >= 12;
      for (let i = 0; i < faceMeshesData.length; i += 1) {
        const fm = faceMeshesData[i]!;
        const pos = new Float32Array(fm.vertices);
        const indices = new Uint32Array(fm.triangles);
        const norms = buildMeshVertexNormals(pos, indices, fm.normals);
        const g: CachedFaceGeom = { positions: pos, normals: norms, indices };
        geoms[i] = g;
        if (shouldCache) {
          const fp = fingerprints ? fingerprints[i] : faceGeomFingerprint(faces[i]);
          if (fp) nextFaceCache!.set(fp, g);
        }
      }
      return geoms;
    } finally {
      for (const fm of faceMeshesData) fm.dispose();
    }
  }

  /**
   * Extract exact analytic B-Rep boundary curves (`line`, `circle`, `arc`, and densely sampled
   * exact B-Rep `polyline` for splines/ellipses) for a planar face — or its connected coplanar
   * planar face group — without ever scraping display-mesh triangles.
   *
   * Also returns `loops` derived directly from those exact Float64 curves so polygon-based
   * sketch consumers stay 1:1 synchronized with `curves`.
   * Returns null only for non-planar faces or degenerate/un-chainable geometry (caller falls back).
   */
  public extractPlanarFaceOutlineBRep(
    part: SmlibPart | ShapeHandle,
    targetName: string,
    centroid: [number, number, number],
    toUv: (x: number, y: number, z: number) => [number, number],
    fallbackNormal?: [number, number, number],
  ): { loops: [number, number][][]; curves: SketchOutlineCurve[][] } | null {
    if (!this.smlib) return null;
    const solidObj = asPart(part);
    return this.withScope(() => {
      const faces = solidObj.faces();
      if (faces.length === 0) return null;
      const baseName = targetName.replace(/#\d+$/, '');
      let targetFaceIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < faces.length; i += 1) {
        const f = faces[i]!;
        if (!f.isPlanar) continue;
        const fn = f.name || '';
        if (targetName ? fn !== targetName && fn !== baseName : fn !== '') continue;
        const c = f.center();
        const d = Math.hypot(c.x - centroid[0], c.y - centroid[1], c.z - centroid[2]);
        if (d < bestDist) {
          bestDist = d;
          targetFaceIdx = i;
        }
      }
      // Fallback lookup by plane normal + world origin (e.g. unnamed face picked from viewport).
      if (targetFaceIdx < 0 && fallbackNormal) {
        const fnLen = Math.hypot(fallbackNormal[0], fallbackNormal[1], fallbackNormal[2]);
        if (fnLen > 1e-6) {
          const fnx = fallbackNormal[0] / fnLen;
          const fny = fallbackNormal[1] / fnLen;
          const fnz = fallbackNormal[2] / fnLen;
          const targetD = centroid[0] * fnx + centroid[1] * fny + centroid[2] * fnz;
          for (let i = 0; i < faces.length; i += 1) {
            const f = faces[i]!;
            if (!f.isPlanar) continue;
            const n = f.normalAt();
            if (n.x * fnx + n.y * fny + n.z * fnz <= 0.999) continue;
            const c = f.center();
            const fd = c.x * fnx + c.y * fny + c.z * fnz;
            if (Math.abs(fd - targetD) > 0.02) continue;
            const bb = f.bbox();
            const inBox =
              centroid[0] >= bb.min.x - 0.1 &&
              centroid[0] <= bb.max.x + 0.1 &&
              centroid[1] >= bb.min.y - 0.1 &&
              centroid[1] <= bb.max.y + 0.1 &&
              centroid[2] >= bb.min.z - 0.1 &&
              centroid[2] <= bb.max.z + 0.1;
            const d = Math.hypot(c.x - centroid[0], c.y - centroid[1], c.z - centroid[2]) + (inBox ? 0 : 1e4);
            if (d < bestDist) {
              bestDist = d;
              targetFaceIdx = i;
            }
          }
        }
      }
      if (targetFaceIdx < 0) return null;
      const targetFace = faces[targetFaceIdx]!;
      if (!targetFace.isPlanar) return null;
      const tn = targetFace.normalAt();
      const tc = targetFace.center();
      const td = tc.x * tn.x + tc.y * tn.y + tc.z * tn.z;

      // Gather all coplanar planar faces on this solid.
      const coplanarIndices: number[] = [targetFaceIdx];
      for (let i = 0; i < faces.length; i += 1) {
        if (i === targetFaceIdx) continue;
        const f = faces[i]!;
        if (!f.isPlanar) continue;
        const n = f.normalAt();
        if (n.x * tn.x + n.y * tn.y + n.z * tn.z <= 0.999) continue;
        const c = f.center();
        if (Math.abs(c.x * tn.x + c.y * tn.y + c.z * tn.z - td) <= 0.005) {
          coplanarIndices.push(i);
        }
      }

      const ptDist2 = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

      const extractEdgeCurves = (edge: Edge): SketchOutlineCurve[] => {
        if (edge.isSeam) return [];
        const len = edge.length;
        if (!(len > 1e-6)) return [];
        const gt = edge.geomType;
        if (gt === 'line') {
          const s = edge.start;
          const e = edge.end;
          const a = toUv(s.x, s.y, s.z);
          const b = toUv(e.x, e.y, e.z);
          return ptDist2(a, b) > 1e-6 ? [{ kind: 'line', a, b }] : [];
        }
        if (gt === 'circle') {
          let r = 0;
          let cUv: [number, number] | null = null;
          try {
            r = edge.radius;
            const ac = edge.arcCenter;
            cUv = toUv(ac.x, ac.y, ac.z);
          } catch {
            r = 0;
            cUv = null;
          }
          if (cUv && r > 1e-6 && Number.isFinite(r) && Number.isFinite(cUv[0]) && Number.isFinite(cUv[1])) {
            const s = edge.start;
            const e = edge.end;
            const start = toUv(s.x, s.y, s.z);
            const end = toUv(e.x, e.y, e.z);
            const closed = Boolean(edge.isClosed) || (ptDist2(start, end) < 1e-4 && len > Math.PI * r);
            if (closed) {
              return [{ kind: 'circle', center: cUv, radius: r }];
            }
            const m = edge.pointAt(0.5);
            const mid = toUv(m.x, m.y, m.z);
            // If an open arc nearly closes on itself (> ~350°), split into two well-conditioned arcs.
            if (ptDist2(start, end) < Math.max(1e-3 * r, 1e-3) && len > Math.PI * r) {
              const q1 = edge.pointAt(0.25);
              const q3 = edge.pointAt(0.75);
              return [
                { kind: 'arc', start, mid: toUv(q1.x, q1.y, q1.z), end: mid, center: cUv, radius: r },
                { kind: 'arc', start: mid, mid: toUv(q3.x, q3.y, q3.z), end, center: cUv, radius: r },
              ];
            }
            return [{ kind: 'arc', start, mid, end, center: cUv, radius: r }];
          }
        }
        // Ellipses, B-splines, and other analytic curves: sample exact Float64 points from B-Rep curve.
        const closed = Boolean(edge.isClosed);
        const steps = Math.max(16, Math.min(96, Math.ceil(len / 0.5)));
        const pts: [number, number][] = [];
        if (closed) {
          for (let k = 0; k < steps; k += 1) {
            const p = edge.pointAt(k / steps);
            pts.push(toUv(p.x, p.y, p.z));
          }
          return pts.length >= 3 ? [{ kind: 'polyline', points: pts, closed: true }] : [];
        }
        const s = edge.start;
        const e = edge.end;
        pts.push(toUv(s.x, s.y, s.z));
        for (let k = 1; k < steps; k += 1) {
          const p = edge.pointAt(k / steps);
          pts.push(toUv(p.x, p.y, p.z));
        }
        pts.push(toUv(e.x, e.y, e.z));
        return pts.length >= 2 ? [{ kind: 'polyline', points: pts }] : [];
      };

      const curveEndpoints = (c: SketchOutlineCurve): { a: [number, number]; b: [number, number] } | null => {
        if (c.kind === 'line') return { a: c.a, b: c.b };
        if (c.kind === 'arc') return { a: c.start, b: c.end };
        if (c.kind === 'polyline' && !c.closed && c.points.length >= 2) {
          return { a: c.points[0]!, b: c.points[c.points.length - 1]! };
        }
        return null;
      };

      const reverseCurve = (c: SketchOutlineCurve): SketchOutlineCurve => {
        if (c.kind === 'line') return { kind: 'line', a: c.b, b: c.a };
        if (c.kind === 'arc') {
          return { kind: 'arc', start: c.end, mid: c.mid, end: c.start, center: c.center, radius: c.radius };
        }
        if (c.kind === 'polyline') {
          return { kind: 'polyline', points: [...c.points].reverse(), ...(c.closed ? { closed: true } : {}) };
        }
        return c;
      };

      /** Collapse a closed chain of co-circular arcs into one exact full circle. */
      const simplifyArcChain = (chain: SketchOutlineCurve[]): SketchOutlineCurve[] => {
        if (chain.length >= 2 && chain.every((c) => c.kind === 'arc')) {
          const arcs = chain as Extract<SketchOutlineCurve, { kind: 'arc' }>[];
          const c0 = arcs[0]!;
          const sameCircle = arcs.every(
            (a) => ptDist2(a.center, c0.center) <= 1e-3 && Math.abs(a.radius - c0.radius) <= 1e-3,
          );
          if (sameCircle) {
            let totalSweep = 0;
            for (const a of arcs) {
              const tau = Math.PI * 2;
              const wrap = (ang: number) => ((ang % tau) + tau) % tau;
              const sa = wrap(Math.atan2(a.start[1] - c0.center[1], a.start[0] - c0.center[0]));
              const ma = wrap(Math.atan2(a.mid[1] - c0.center[1], a.mid[0] - c0.center[0]));
              const ea = wrap(Math.atan2(a.end[1] - c0.center[1], a.end[0] - c0.center[0]));
              const ccwEnd = (ea - sa + tau) % tau;
              const ccwMid = (ma - sa + tau) % tau;
              const sweep = ccwMid <= ccwEnd + 1e-3 ? ccwEnd : tau - ccwEnd;
              totalSweep += sweep;
            }
            if (Math.abs(totalSweep - Math.PI * 2) <= 0.05) {
              return [{ kind: 'circle', center: c0.center, radius: c0.radius }];
            }
          }
        }
        return chain;
      };

      const chainOpenCurves = (curves: SketchOutlineCurve[]): SketchOutlineCurve[][] | null => {
        const result: SketchOutlineCurve[][] = [];
        const open: SketchOutlineCurve[] = [];
        for (const c of curves) {
          if (c.kind === 'circle' || (c.kind === 'polyline' && c.closed)) {
            result.push([c]);
          } else {
            open.push(c);
          }
        }
        const used = new Array<boolean>(open.length).fill(false);
        const EPS = 1e-3;
        for (let seed = 0; seed < open.length; seed += 1) {
          if (used[seed]) continue;
          used[seed] = true;
          const chain: SketchOutlineCurve[] = [open[seed]!];
          const seedEnds = curveEndpoints(open[seed]!);
          if (!seedEnds) return null;
          const startPt = seedEnds.a;
          let tip = seedEnds.b;
          let closed = false;
          for (let guard = 0; guard < open.length + 1; guard += 1) {
            if (chain.length >= 2 && ptDist2(tip, startPt) <= EPS) {
              closed = true;
              break;
            }
            let bestIdx = -1;
            let bestRev = false;
            let bestD = EPS;
            for (let j = 0; j < open.length; j += 1) {
              if (used[j]) continue;
              const ends = curveEndpoints(open[j]!);
              if (!ends) continue;
              const da = ptDist2(ends.a, tip);
              if (da <= bestD) {
                bestD = da;
                bestIdx = j;
                bestRev = false;
              }
              const db = ptDist2(ends.b, tip);
              if (db <= bestD) {
                bestD = db;
                bestIdx = j;
                bestRev = true;
              }
            }
            if (bestIdx < 0) break;
            used[bestIdx] = true;
            const nextCurve = bestRev ? reverseCurve(open[bestIdx]!) : open[bestIdx]!;
            chain.push(nextCurve);
            const nextEnds = curveEndpoints(nextCurve)!;
            tip = nextEnds.b;
          }
          if (!closed && !(chain.length >= 2 && ptDist2(tip, startPt) <= EPS)) {
            return null;
          }
          result.push(simplifyArcChain(chain));
        }
        return result.length > 0 ? result : null;
      };

      const extractFaceCurves = (face: Face): SketchOutlineCurve[][] | null => {
        const wires = [face.outerWire(), ...face.innerWires()];
        const loopsOut: SketchOutlineCurve[][] = [];
        for (const wire of wires) {
          const edges = wire.edges();
          if (edges.length === 0) continue;
          const wireCurves: SketchOutlineCurve[] = [];
          for (const e of edges) {
            wireCurves.push(...extractEdgeCurves(e));
          }
          if (wireCurves.length === 0) return null;
          const chained = chainOpenCurves(wireCurves);
          if (!chained) return null;
          loopsOut.push(...chained);
        }
        return loopsOut.length > 0 ? loopsOut : null;
      };

      // Fast path: single coplanar face on this plane.
      if (coplanarIndices.length === 1) {
        const curveLoops = extractFaceCurves(targetFace);
        if (!curveLoops) return null;
        const loops = outlineLoopsFromCurves(curveLoops);
        return loops.length === curveLoops.length && loops.length > 0 ? { loops, curves: curveLoops } : null;
      }

      // Multiple coplanar faces exist: find the connected component touching targetFace.
      const faceCurvesList = coplanarIndices.map((fi) => {
        const f = faces[fi]!;
        const wires = [f.outerWire(), ...f.innerWires()];
        const list: SketchOutlineCurve[] = [];
        for (const w of wires) {
          for (const e of w.edges()) list.push(...extractEdgeCurves(e));
        }
        return list;
      });
      const sampleCurvePoints = (c: SketchOutlineCurve): [number, number][] => {
        if (c.kind === 'line') return [c.a, c.b, [(c.a[0] + c.b[0]) * 0.5, (c.a[1] + c.b[1]) * 0.5]];
        if (c.kind === 'arc') return [c.start, c.mid, c.end];
        if (c.kind === 'circle') {
          return [
            [c.center[0] + c.radius, c.center[1]],
            [c.center[0] - c.radius, c.center[1]],
            [c.center[0], c.center[1] + c.radius],
            [c.center[0], c.center[1] - c.radius],
          ];
        }
        return c.points;
      };
      const curvesOverlap = (a: SketchOutlineCurve, b: SketchOutlineCurve): boolean => {
        if (a.kind === 'line' && b.kind === 'line') {
          const dx = a.b[0] - a.a[0], dy = a.b[1] - a.a[1];
          const lenA = Math.hypot(dx, dy);
          const bx = b.b[0] - b.a[0], by = b.b[1] - b.a[1];
          const lenB = Math.hypot(bx, by);
          if (lenA < 1e-5 || lenB < 1e-5) return false;
          const ux = dx / lenA, uy = dy / lenA;
          if (Math.abs((ux * bx + uy * by) / lenB) < 0.999) return false;
          const wx = b.a[0] - a.a[0], wy = b.a[1] - a.a[1];
          const s0 = wx * ux + wy * uy;
          if (Math.hypot(wx - s0 * ux, wy - s0 * uy) > 1e-3) return false;
          const s1 = (b.b[0] - a.a[0]) * ux + (b.b[1] - a.a[1]) * uy;
          return Math.min(lenA, Math.max(s0, s1)) - Math.max(0, Math.min(s0, s1)) > 1e-3;
        }
        if (a.kind === 'arc' && b.kind === 'arc') {
          if (ptDist2(a.center, b.center) > 1e-3 || Math.abs(a.radius - b.radius) > 1e-3) return false;
          const sameEnds =
            (ptDist2(a.start, b.start) <= 1e-3 && ptDist2(a.end, b.end) <= 1e-3) ||
            (ptDist2(a.start, b.end) <= 1e-3 && ptDist2(a.end, b.start) <= 1e-3);
          return sameEnds && ptDist2(a.mid, b.mid) <= 1e-2;
        }
        if (a.kind === 'circle' && b.kind === 'circle') {
          return ptDist2(a.center, b.center) <= 1e-3 && Math.abs(a.radius - b.radius) <= 1e-3;
        }
        const pa = sampleCurvePoints(a);
        const pb = sampleCurvePoints(b);
        let matches = 0;
        for (const p of pa) {
          if (pb.some((q) => ptDist2(p, q) <= 1e-3)) matches += 1;
        }
        return matches >= 2;
      };
      const facesTouch = (ia: number, ib: number): boolean => {
        for (const ca of faceCurvesList[ia]!) {
          for (const cb of faceCurvesList[ib]!) {
            if (curvesOverlap(ca, cb)) return true;
          }
        }
        return false;
      };

      const visited = new Set<number>([0]);
      const queue = [0];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (let j = 0; j < coplanarIndices.length; j += 1) {
          if (visited.has(j)) continue;
          if (facesTouch(cur, j)) {
            visited.add(j);
            queue.push(j);
          }
        }
      }

      if (visited.size === 1) {
        // Other coplanar faces are disconnected islands — just return targetFace!
        const curveLoops = extractFaceCurves(targetFace);
        if (!curveLoops) return null;
        const loops = outlineLoopsFromCurves(curveLoops);
        return loops.length === curveLoops.length && loops.length > 0 ? { loops, curves: curveLoops } : null;
      }

      // Connected coplanar group: subtract shared internal line overlaps and cancel shared arcs/curves.
      const subtractLineOverlaps = (
        line: Extract<SketchOutlineCurve, { kind: 'line' }>,
        others: SketchOutlineCurve[],
      ): SketchOutlineCurve[] => {
        const dx = line.b[0] - line.a[0], dy = line.b[1] - line.a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-4) return [];
        const ux = dx / len, uy = dy / len;
        const cuts: [number, number][] = [];
        for (const o of others) {
          if (o.kind !== 'line') continue;
          const odx = o.b[0] - o.a[0], ody = o.b[1] - o.a[1];
          const olen = Math.hypot(odx, ody);
          if (olen < 1e-4) continue;
          if (Math.abs((ux * odx + uy * ody) / olen) < 0.999) continue;
          const wx = o.a[0] - line.a[0], wy = o.a[1] - line.a[1];
          const s0 = wx * ux + wy * uy;
          if (Math.hypot(wx - s0 * ux, wy - s0 * uy) > 1e-3) continue;
          const s1 = (o.b[0] - line.a[0]) * ux + (o.b[1] - line.a[1]) * uy;
          const lo = Math.max(0, Math.min(s0, s1));
          const hi = Math.min(len, Math.max(s0, s1));
          if (hi - lo > 1e-4) cuts.push([lo, hi]);
        }
        if (cuts.length === 0) return [line];
        cuts.sort((x, y) => x[0] - y[0]);
        const out: SketchOutlineCurve[] = [];
        let cursor = 0;
        for (const [lo, hi] of cuts) {
          if (lo > cursor + 1e-4) {
            out.push({
              kind: 'line',
              a: [line.a[0] + ux * cursor, line.a[1] + uy * cursor],
              b: [line.a[0] + ux * lo, line.a[1] + uy * lo],
            });
          }
          if (hi > cursor) cursor = hi;
        }
        if (len > cursor + 1e-4) {
          out.push({
            kind: 'line',
            a: [line.a[0] + ux * cursor, line.a[1] + uy * cursor],
            b: line.b,
          });
        }
        return out;
      };

      const groupIdx = [...visited];
      const kept: SketchOutlineCurve[] = [];
      for (const gi of groupIdx) {
        const others: SketchOutlineCurve[] = [];
        for (const gj of groupIdx) {
          if (gj !== gi) others.push(...faceCurvesList[gj]!);
        }
        for (const c of faceCurvesList[gi]!) {
          if (c.kind === 'line') {
            kept.push(...subtractLineOverlaps(c, others));
          } else if (!others.some((o) => curvesOverlap(c, o))) {
            kept.push(c);
          }
        }
      }
      const curveLoops = chainOpenCurves(kept);
      if (!curveLoops) return null;
      const loops = outlineLoopsFromCurves(curveLoops);
      return loops.length === curveLoops.length && loops.length > 0 ? { loops, curves: curveLoops } : null;
    });
  }

  /**
   * Zero-tessellation outline extraction for a single planar face bounded purely
   * by straight line edges (the common case for sketches on flat faces of boxes,
   * brackets, plates, etc.). Returns null if there are coplanar neighbor faces,
   * curved edges, or any ambiguity — caller then falls back to tessellation.
   */
  public extractSinglePlanarFaceOutlineUv(
    part: SmlibPart | ShapeHandle,
    targetName: string,
    centroid: [number, number, number],
    toUv: (x: number, y: number, z: number) => [number, number],
  ): [number, number][][] | null {
    if (!this.smlib) return null;
    const solidObj = asPart(part);
    return this.withScope(() => {
      const faces = solidObj.faces();
      if (faces.length === 0) return null;
      const baseName = targetName.replace(/#\d+$/, '');
      let targetFaceIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < faces.length; i += 1) {
        const f = faces[i]!;
        const fn = f.name || '';
        if (targetName ? fn !== targetName && fn !== baseName : fn !== '') continue;
        const c = f.center();
        const d = Math.hypot(c.x - centroid[0], c.y - centroid[1], c.z - centroid[2]);
        if (d < bestDist) {
          bestDist = d;
          targetFaceIdx = i;
        }
      }
      if (targetFaceIdx < 0) return null;
      const targetFace = faces[targetFaceIdx]!;
      if (!targetFace.isPlanar) return null;
      const tn = targetFace.normalAt();
      const tc = targetFace.center();
      const td = tc.x * tn.x + tc.y * tn.y + tc.z * tn.z;

      // If any other planar face is coplanar, fall back so coplanarFaceGroups merges them.
      for (let i = 0; i < faces.length; i += 1) {
        if (i === targetFaceIdx) continue;
        const f = faces[i]!;
        if (!f.isPlanar) continue;
        const n = f.normalAt();
        if (n.x * tn.x + n.y * tn.y + n.z * tn.z <= 0.999) continue;
        const c = f.center();
        if (Math.abs(c.x * tn.x + c.y * tn.y + c.z * tn.z - td) <= 0.005) return null;
      }

      const wires = [targetFace.outerWire(), ...targetFace.innerWires()];
      const loops: [number, number][][] = [];
      for (const wire of wires) {
        const edges = wire.edges();
        if (edges.length < 3) return null;
        const segs: { a: [number, number, number]; b: [number, number, number] }[] = [];
        for (const e of edges) {
          if (e.geomType !== 'line') return null;
          const s = e.start;
          const t = e.end;
          segs.push({ a: [s.x, s.y, s.z], b: [t.x, t.y, t.z] });
        }
        // Chain segments in connected loop order.
        const used = new Array<boolean>(segs.length).fill(false);
        used[0] = true;
        const orderedPts: [number, number, number][] = [segs[0]!.a, segs[0]!.b];
        for (let step = 1; step < segs.length; step += 1) {
          const tip = orderedPts[orderedPts.length - 1]!;
          let found = -1;
          let reverse = false;
          for (let j = 1; j < segs.length; j += 1) {
            if (used[j]) continue;
            const sj = segs[j]!;
            if (Math.hypot(sj.a[0] - tip[0], sj.a[1] - tip[1], sj.a[2] - tip[2]) < 1e-3) {
              found = j;
              reverse = false;
              break;
            }
            if (Math.hypot(sj.b[0] - tip[0], sj.b[1] - tip[1], sj.b[2] - tip[2]) < 1e-3) {
              found = j;
              reverse = true;
              break;
            }
          }
          if (found < 0) return null;
          used[found] = true;
          const nextPt = reverse ? segs[found]!.a : segs[found]!.b;
          if (step < segs.length - 1) {
            orderedPts.push(nextPt);
          } else {
            // Verify closure back to start vertex.
            const firstPt = orderedPts[0]!;
            if (Math.hypot(nextPt[0] - firstPt[0], nextPt[1] - firstPt[1], nextPt[2] - firstPt[2]) > 1e-3) {
              return null;
            }
          }
        }
        if (orderedPts.length < 3) return null;
        loops.push(orderedPts.map((p) => toUv(p[0], p[1], p[2])));
      }
      return loops.length > 0 ? loops : null;
    });
  }

  /**
   * Fast-path tessellation of ONLY the planar faces coplanar with a target face
   * (used by hosted-sketch outline refresh to avoid tessellating curved faces,
   * edges, and blend recognition on intermediate solids).
   * Returns null if the target face is non-planar or subset tessellation fails.
   */
  public tessellateCoplanarPlanarFaces(
    part: SmlibPart | ShapeHandle,
    targetName: string,
    centroid: [number, number, number],
  ): {
    faces: { faceName: string; geomType: string; positions: Float32Array; normals: Float32Array; indices: Uint32Array }[];
    targetIdx: number;
  } | null {
    if (!this.smlib || typeof this.smlib.faceMeshesSubset !== 'function') return null;
    const solidObj = asPart(part);
    return this.withScope(() => {
      const faces = solidObj.faces();
      if (faces.length === 0) return null;
      const baseName = targetName.replace(/#\d+$/, '');
      let targetFaceIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < faces.length; i += 1) {
        const f = faces[i]!;
        const fn = f.name || '';
        if (targetName ? fn !== targetName && fn !== baseName : fn !== '') continue;
        const c = f.center();
        const d = Math.hypot(c.x - centroid[0], c.y - centroid[1], c.z - centroid[2]);
        if (d < bestDist) {
          bestDist = d;
          targetFaceIdx = i;
        }
      }
      if (targetFaceIdx < 0) return null;
      const targetFace = faces[targetFaceIdx]!;
      if (!targetFace.isPlanar) return null;
      const tn = targetFace.normalAt();
      const tc = targetFace.center();
      const td = tc.x * tn.x + tc.y * tn.y + tc.z * tn.z;

      const coplanarIndices: number[] = [];
      let localTargetIdx = -1;
      for (let i = 0; i < faces.length; i += 1) {
        const f = faces[i]!;
        if (i === targetFaceIdx) {
          localTargetIdx = coplanarIndices.length;
          coplanarIndices.push(i);
          continue;
        }
        if (!f.isPlanar) continue;
        const n = f.normalAt();
        if (n.x * tn.x + n.y * tn.y + n.z * tn.z <= 0.999) continue;
        const c = f.center();
        if (Math.abs(c.x * tn.x + c.y * tn.y + c.z * tn.z - td) > 0.005) continue;
        coplanarIndices.push(i);
      }
      if (localTargetIdx < 0 || coplanarIndices.length === 0) return null;

      let subMeshes: ReturnType<NonNullable<SMLibKernelAdapter['smlib']>['faceMeshes']> | null = null;
      try {
        subMeshes = this.smlib!.faceMeshesSubset(
          solidObj,
          coplanarIndices,
          this.tessQuality.overallTol,
          this.tessQuality.overallAngle,
        );
      } catch {
        return null;
      }
      if (!subMeshes || subMeshes.length !== coplanarIndices.length) {
        if (subMeshes) for (const fm of subMeshes) fm.dispose();
        return null;
      }
      try {
        const out: {
          faceName: string;
          geomType: string;
          positions: Float32Array;
          normals: Float32Array;
          indices: Uint32Array;
        }[] = [];
        for (let k = 0; k < subMeshes.length; k += 1) {
          const fm = subMeshes[k]!;
          if (fm.vertices.length < 9 || fm.triangles.length < 3 || !fm.normals) return null;
          out.push({
            faceName: faces[coplanarIndices[k]!]?.name || '',
            geomType: 'plane',
            positions: new Float32Array(fm.vertices),
            normals: new Float32Array(fm.normals),
            indices: new Uint32Array(fm.triangles),
          });
        }
        return { faces: out, targetIdx: localTargetIdx };
      } finally {
        for (const fm of subMeshes) fm.dispose();
      }
    });
  }

  /**
   * Tessellate a solid into packed arrays with per-face breakdown for high-precision picking
   */
  public tessellateSolid(
    bodyId: string,
    part: SmlibPart | ShapeHandle,
    nameTable: NameTable,
    onFaceProgress?: (done: number, total: number) => void,
    options?: { assemblyBodyCount?: number },
  ): TessellatedSolid {
    if (!this.smlib) throw new Error('Kernel not initialized');

    const solidObj = asPart(part);
    const cachedMap = this.tessCache.get(solidObj);
    const exactCached = cachedMap?.get(bodyId);
    if (exactCached) {
      return cloneTessellatedSolid(exactCached, this.getFastMemoryUsage(), undefined, nameTable);
    }
    const anyCached = cachedMap?.values().next().value;
    if (anyCached) {
      const retagged = cloneTessellatedSolid(anyCached, this.getFastMemoryUsage(), bodyId, nameTable);
      cachedMap!.set(bodyId, retagged);
      return cloneTessellatedSolid(retagged, retagged.memory);
    }

    const assemblyFast = (options?.assemblyBodyCount ?? 1) >= 16;
    let nextFaceCache: Map<string, CachedFaceGeom> | undefined;
    let nextEdgePointsCache: Map<string, Float32Array> | undefined;

    const built = this.withScope(() => {
      const solid = solidObj;
      const faces = solid.faces();
      const heavySolid = faces.length > 60;
      const veryHeavySolid = faces.length > 150;
      const fastCosmetics = heavySolid || assemblyFast;
      const skipIncrementalCache = assemblyFast || faces.length > 250;
      const prevBodyCache = skipIncrementalCache ? undefined : this.bodyIncrementalTessCache.get(bodyId);
      nextFaceCache = skipIncrementalCache ? undefined : new Map<string, CachedFaceGeom>();
      nextEdgePointsCache = skipIncrementalCache ? undefined : new Map<string, Float32Array>();
      const userTol = this.tessQuality.overallTol;
      const userAng = this.tessQuality.overallAngle;
      const baseTol = veryHeavySolid
        ? Math.max(userTol ?? 0.12, 0.12)
        : heavySolid
          ? Math.max(userTol ?? 0.06, 0.06)
          : assemblyFast
            ? Math.max(userTol ?? 0.08, 0.08)
            : userTol;
      const baseAng = veryHeavySolid
        ? Math.max(userAng, 12)
        : heavySolid
          ? Math.max(userAng, 9)
          : assemblyFast
            ? Math.max(userAng, 10)
            : userAng;
      const tolPairs: ReadonlyArray<readonly [number | null, number]> = [
        [baseTol, baseAng],
        [Math.max(0.35, (baseTol ?? 0.05) * 2), Math.max(18, Math.round(baseAng * 1.6))],
        [Math.max(1.0, (baseTol ?? 0.1) * 4), Math.max(32, Math.round(baseAng * 2.2))],
      ];
      const faceGeoms = this.tessellateFacesIncremental(
        solid,
        faces,
        tolPairs,
        prevBodyCache?.faces,
        nextFaceCache,
      );
      // B-rep blend recognition (filletFaces) and quadratic face matching are slow/can stall
      // WASM on large imported STEPs; skip them above 60 faces or on large assemblies.
      const rounds = fastCosmetics ? [] : filletFaces(solid);
      const skipRichFaceSig = faces.length > 120 || assemblyFast;
      const tessFaces: TessellatedFaceMesh[] = [];

      const faceNames = uniqueFaceLabels(faceGeoms.map((_, i) => faces[i]?.name || ''));
      let unnamedSigIdx = 0;
      const namedSigCursor = new Map<string, number>();
      const signatureFromNameTable = (rawName: string): GeomSignature | undefined => {
        if (!rawName) {
          const entry = nameTable.unnamedFaces[unnamedSigIdx++];
          return entry?.signature;
        }
        const entry = nameTable.faces.get(rawName);
        if (!entry) return undefined;
        const idx = namedSigCursor.get(rawName) ?? 0;
        namedSigCursor.set(rawName, idx + 1);
        if (idx === 0) return entry.signature;
        return entry.copies?.[idx - 1] ?? entry.signature;
      };

      let lastFaceProgressMs = 0;
      const reportFaces = Boolean(onFaceProgress && faceGeoms.length >= 60);
      for (let i = 0; i < faceGeoms.length; i++) {
        if (reportFaces && (i === 0 || i === faceGeoms.length - 1 || performance.now() - lastFaceProgressMs >= 120)) {
          lastFaceProgressMs = performance.now();
          onFaceProgress!(i + 1, faceGeoms.length);
        }
        const fg = faceGeoms[i]!;
        const fObj = faces[i];
        const faceName = faceNames[i];

        const isNamedBlend = !!(fObj?.name && /\/blend(?:\.\d+)?\b/.test(fObj.name));
        const isFillet =
          !!(
            fObj &&
            fObj.geomType !== 'plane' &&
            ((rounds.length > 0 && rounds.some((round) => round.equals(fObj))) || isNamedBlend)
          );
        let filletRadius: number | undefined;
        if (isFillet && fObj) {
          try {
            const radius = fObj.radius;
            if (typeof radius === 'number' && Number.isFinite(radius) && radius > 1e-6) {
              filletRadius = radius;
            }
          } catch {
            filletRadius = undefined;
          }
          // Curved corner blends (e.g. 'revolution' or 'bspline' faces joining straight fillet faces)
          // throw on `fObj.radius`: infer the exact blend radius from smooth-connected neighbors of the
          // same fillet feature (never inheriting an unrelated larger cylinder wall from another feature),
          // falling back to `fObj.minRadius()` (exact tube radius for circular revolution blends).
          if (filletRadius == null) {
            try {
              const rawFaceLabel = fObj.name ?? '';
              const rawOwnerSlash = rawFaceLabel.indexOf('/');
              const ownerPrefix = rawOwnerSlash > 0 ? rawFaceLabel.slice(0, rawOwnerSlash + 1) : '';
              const neighborRadii: number[] = [];
              for (const nb of fObj.neighbors()) {
                if (ownerPrefix) {
                  if (!nb.name || !nb.name.startsWith(ownerPrefix)) continue;
                } else if (!rounds.some((round) => round.equals(nb))) {
                  continue;
                }
                try {
                  const nr = nb.radius;
                  if (typeof nr === 'number' && Number.isFinite(nr) && nr > 1e-6) {
                    neighborRadii.push(nr);
                  }
                } catch {
                  // ignore non-analytic neighbor
                }
              }
              if (neighborRadii.length > 0) {
                filletRadius = Math.min(...neighborRadii);
              } else {
                const mr = fObj.minRadius();
                if (typeof mr === 'number' && Number.isFinite(mr) && mr > 1e-6) {
                  filletRadius = mr;
                }
              }
            } catch {
              filletRadius = undefined;
            }
          }
        }
        let cylinder: TessellatedFaceMesh['cylinder'];
        if (fObj && fObj.geomType === 'cylinder') {
          try {
            const r = fObj.radius;
            const ax = fObj.axis;
            const alen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
            if (typeof r === 'number' && Number.isFinite(r) && r > 1e-6 && alen > 1e-9) {
              cylinder = {
                origin: [ax.origin.x, ax.origin.y, ax.origin.z],
                axis: [ax.direction.x / alen, ax.direction.y / alen, ax.direction.z / alen],
                radius: r,
              };
            }
          } catch {
            cylinder = undefined;
          }
        }
        let torus: TessellatedFaceMesh['torus'];
        let sphere: TessellatedFaceMesh['sphere'];
        if (fObj && fObj.geomType === 'torus') {
          try {
            const minorR = fObj.radius;
            const majorR = fObj.majorRadius;
            const ax = fObj.axis;
            const alen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
            if (
              Number.isFinite(minorR) &&
              minorR > 1e-6 &&
              Number.isFinite(majorR) &&
              majorR > 1e-6 &&
              alen > 1e-9
            ) {
              torus = {
                origin: [ax.origin.x, ax.origin.y, ax.origin.z],
                axis: [ax.direction.x / alen, ax.direction.y / alen, ax.direction.z / alen],
                majorRadius: majorR,
                minorRadius: minorR,
              };
            }
          } catch {
            torus = undefined;
          }
        } else if (fObj && fObj.geomType === 'sphere') {
          try {
            const r = fObj.radius;
            const ax = fObj.axis;
            if (Number.isFinite(r) && r > 1e-6 && ax) {
              sphere = { origin: [ax.origin.x, ax.origin.y, ax.origin.z], radius: r };
            }
          } catch {
            sphere = undefined;
          }
        } else if (!fastCosmetics && fObj && !fObj.isPlanar && fObj.geomType !== 'cylinder' && fObj.geomType !== 'cone') {
          const detected = detectAnalyticTorusFromFace(fObj, fg.positions);
          if (detected) torus = detected;
        }
        const rawFaceName = fObj?.name || '';
        const signature =
          signatureFromNameTable(rawFaceName) ??
          (fObj && !skipRichFaceSig ? faceSignature(fObj) : undefined);
        const normals = cylinder
          ? buildAnalyticCylinderNormals(fg.positions, fg.normals, cylinder)
          : fg.normals;
        tessFaces.push({
          faceName,
          kernelFaceIndex: i,
          ...(signature ? { signature } : {}),
          geomType: fObj ? fObj.geomType : 'nurbs',
          positions: fg.positions,
          normals,
          indices: fg.indices,
          ...(filletRadius != null ? { filletRadius } : {}),
          ...(isFillet ? { isFillet: true } : {}),
          ...(cylinder ? { cylinder } : {}),
          ...(torus ? { torus } : {}),
          ...(sphere ? { sphere } : {}),
        });
      }

      if (faces.length > 0 && fastIndexDepth > 0 && !tessFaces.some((f) => f.indices.length > 0)) {
        throw new Error('Preview tessellation failed to mesh solid faces.');
      }

      tessFaces.sort((a, b) => {
        const nameDiff = a.faceName.localeCompare(b.faceName);
        if (nameDiff !== 0) return nameDiff;
        const ac = a.signature?.centroid ?? [0, 0, 0];
        const bc = b.signature?.centroid ?? [0, 0, 0];
        return ac[0] - bc[0] || ac[1] - bc[1] || ac[2] - bc[2];
      });
      for (let i = 0; i < tessFaces.length; i++) {
        tessFaces[i].pickToken = `session:${bodyId}:${i}`;
      }

      const relaxEdges = veryHeavySolid || assemblyFast;
      const edgeAngleRad =
        baseAng >= 20 || relaxEdges
          ? Math.max(EDGE_ANGLE_RAD, (Math.min(baseAng, 36) * Math.PI) / 180)
          : EDGE_ANGLE_RAD;
      const edgeMaxSteps = baseAng >= 30 ? 20 : relaxEdges ? 32 : EDGE_MAX_CURVED_STEPS;
      const edgeMaxDepth = baseAng >= 30 ? 3 : relaxEdges ? 4 : 5;

      return {
        bodyId,
        faces: tessFaces,
        edges: tessellateEdges(
          solid,
          rounds,
          fastCosmetics,
          prevBodyCache?.edgePoints,
          nextEdgePointsCache,
          { angleRad: edgeAngleRad, maxSteps: edgeMaxSteps, maxDepth: edgeMaxDepth, skipNurbsPlanarCheck: fastCosmetics },
        ),
        volume: fastCosmetics ? computeMeshVolume(tessFaces) : solid.volume,
        memory: this.getFastMemoryUsage(),
        nameTable,
      };
    });

    if (nextFaceCache && nextEdgePointsCache && (nextFaceCache.size > 0 || nextEdgePointsCache.size > 0)) {
      if (this.bodyIncrementalTessCache.size >= 16 && !this.bodyIncrementalTessCache.has(bodyId)) {
        const oldest = this.bodyIncrementalTessCache.keys().next().value;
        if (oldest) this.bodyIncrementalTessCache.delete(oldest);
      }
      this.bodyIncrementalTessCache.set(bodyId, {
        faces: nextFaceCache,
        edgePoints: nextEdgePointsCache,
      });
    }

    try {
      solidObj.compact();
    } catch {
      // Ignore compact errors on transient handles
    }

    let map = this.tessCache.get(solidObj);
    if (!map) {
      map = new Map();
      this.tessCache.set(solidObj, map);
    }
    map.set(bodyId, built);
    return cloneTessellatedSolid(built, built.memory);
  }

  /**
   * Fast, resilient preview tessellation for imported CAD solids (STEP/IGES/etc.):
   * bypasses expensive fillet recognition & per-face signatures needed only for parametric
   * editing, uses a lightweight angular tolerance with coarser fallbacks, and keeps edge
   * wireframes if any degenerate face still throws SM_ERR.
   */
  public tessellatePreviewSolid(
    bodyId: string,
    shape: ShapeHandle,
    nameTable: NameTable,
  ): TessellatedSolid {
    return this.withScope(() => {
      const solid = asPart(shape);
      const tessFaces: TessellatedFaceMesh[] = [];
      let edges: TessellatedEdgeWire[] = [];
      try {
        edges = tessellateEdges(solid, [], true);
      } catch {
        edges = [];
      }

      let solidVolume = 0;
      try {
        solidVolume = solid.volume;
      } catch {
        solidVolume = 0;
      }

      let wholeMeshes: ReturnType<NonNullable<SMLibKernelAdapter['smlib']>['faceMeshes']> | null = null;
      for (const [tol, ang] of [
        [null, 14],
        [0.35, 25],
        [1.0, 35],
      ] as const) {
        try {
          wholeMeshes = this.smlib!.faceMeshes(solid, tol, ang);
          break;
        } catch {
          wholeMeshes = null;
        }
      }

      if (wholeMeshes) {
        try {
          const faces = solid.faces();
          for (let i = 0; i < wholeMeshes.length; i += 1) {
            const fm = wholeMeshes[i]!;
            const fObj = faces[i];
            const pos = new Float32Array(fm.vertices);
            const indices = new Uint32Array(fm.triangles);
            const norms = buildMeshVertexNormals(pos, indices, fm.normals);
            tessFaces.push({
              faceName: fObj?.name || `face_${i}`,
              kernelFaceIndex: i,
              geomType: fObj ? fObj.geomType : 'nurbs',
              positions: pos,
              normals: norms,
              indices,
            });
          }
        } finally {
          for (const fm of wholeMeshes) fm.dispose();
        }
      }

      return {
        bodyId,
        faces: tessFaces,
        edges,
        volume: solidVolume,
        memory: this.smlib!.memoryUsage(),
        nameTable,
      };
    });
  }

  /**
   * Fast, cached-base B-Rep face pull for interactive drag previews.
   * Runs the EXACT same B-Rep operation as `extrudeEval.ts` (`pullFaceWithBlends` +
   * flush boolean fallback) so the preview geometry is 100% identical to Accept,
   * while skipping `indexPart`, `volume`, and full-res `tessellateSolid`.
   */
  public previewFacePull(
    bodyId: string,
    part: SmlibPart | ShapeHandle,
    faceName: string,
    distance: number,
    at?: [number, number, number],
    operation: 'join' | 'cut' | 'new' = 'join',
  ): TessellatedSolid {
    if (!this.smlib) throw new Error('Kernel not initialized');
    const solid = asPart(part);

    const findFaceOn = (target: SmlibPart): Face => {
      const pool = faceName
        ? [...target.faces()].filter((item) => item.name === faceName)
        : at
          ? [...target.faces()]
          : [...target.faces()].filter((item) => !item.name);
      if (pool.length === 0) {
        throw new Error(faceName ? `Face not found: ${faceName}` : 'Face not found: unnamed face');
      }
      let bestFace = pool[0]!;
      if (at && pool.length > 1) {
        let best = Infinity;
        for (const candidate of pool) {
          const c = candidate.center();
          const d = Math.hypot(c.x - at[0], c.y - at[1], c.z - at[2]);
          if (d < best) {
            best = d;
            bestFace = candidate;
          }
        }
      }
      return bestFace;
    };

    return this.withScope(() => {
      const face = findFaceOn(solid);
      const normal = face.normalAt();
      let result: SmlibPart;

      if (Math.abs(distance) < 1e-5) {
        result = solid;
      } else if (operation === 'new') {
        const dir: [number, number, number] =
          distance >= 0 ? [normal.x, normal.y, normal.z] : [-normal.x, -normal.y, -normal.z];
        result = this.smlib!.extrude(face, Math.abs(distance), { direction: dir });
      } else {
        try {
          result = pullFaceWithBlends(this.smlib!, solid, face, distance);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (
            !/do not close the part again|run into (?:each )?other|change which faces of the part meet|face vanishes|edges leave its faces|changed nothing|lies on a face of the part|touch only along an edge|tangentially|could not be prepared/i.test(
              message,
            )
          ) {
            throw error;
          }
          const tool = this.extrudeNamedFace(solid, faceName, distance, at);
          const moved = distance < 0 ? this.cutFlush(asShape(solid), tool) : this.fuseFlush(asShape(solid), tool);
          result = asPart(moved);
        }
      }

      return this.tessellateDragPreviewSolid(bodyId, result);
    });
  }

  private lastPreviewOpMs = 0;

  public tessellateDragPreview(bodyId: string, shape: ShapeHandle): TessellatedSolid {
    return this.withScope(() => this.tessellateDragPreviewSolid(bodyId, asPart(shape)));
  }

  /**
   * Ultra-fast coarse tessellation for interactive drag previews: skips volume,
   * fillet recognition, and per-face signatures, and uses coarse angular tolerance.
   */
  private tessellateDragPreviewSolid(bodyId: string, solid: SmlibPart): TessellatedSolid {
    const prevBodyCache = this.bodyIncrementalTessCache.get(bodyId);
    const prevEdgePoints = prevBodyCache?.edgePoints;
    const tessFaces: TessellatedFaceMesh[] = [];
    const edges: TessellatedEdgeWire[] = [];
    const faces = solid.faces();
    const heavyDrag = this.lastPreviewOpMs > 200 || faces.length >= 48;
    const edgeAngleRad = heavyDrag
      ? (11 * Math.PI) / 180
      : this.tessQuality.crispDragEdges
        ? (7 * Math.PI) / 180
        : (10 * Math.PI) / 180;
    const edgeMaxSteps = heavyDrag ? 40 : this.tessQuality.crispDragEdges ? 64 : 48;
    try {
      let ei = 0;
      const planarCache = new Map<number, boolean>();
      const normalCache = new Map<number, { x: number; y: number; z: number }>();
      for (const edge of solid.edges()) {
        let isSeam = false;
        try {
          isSeam = !!edge.isSeam;
        } catch {}
        if (isSeam) continue;
        let adjFaces: Face[] = [];
        try {
          adjFaces = [...edge.faces()];
        } catch {
          adjFaces = [];
        }
        if (splitsCoplanarFromFaces(adjFaces, { skipNurbsPlanarCheck: true, planarCache, normalCache })) continue;
        let pts: Float32Array | undefined;
        if (prevEdgePoints && prevEdgePoints.size > 0) {
          const efp = edgeCurveFingerprint(edge);
          if (efp) pts = prevEdgePoints.get(efp);
        }
        if (!pts) {
          pts = sampleEdge(edge, edgeAngleRad, edgeMaxSteps, heavyDrag ? 3 : 4);
        }
        if (pts.length >= 6) {
          edges.push({
            edgeName: `p_edge_${ei++}`,
            points: new Float32Array(pts),
            isSeam: false,
            isSmooth: false,
            isFilletTangent: false,
            boundsCurve: false,
            splitsCoplanar: false,
          });
        }
      }
    } catch {
      // Fall back to shaded faces without edges
    }

    // Use scale-invariant auto-tolerance (`null`) during live drag previews whenever the user
    // hasn't explicitly configured a custom fixed mm tolerance — forcing a tiny fixed 0.08 mm
    // absolute chord tolerance on 200mm+ parts emitted >2x more triangles than idle High quality
    // and added ~100ms per drag frame. On heavy solves (>200ms or >=48 faces), step dragAngle up to 22deg.
    const dragFaceTol = this.tessQuality.dragTol;
    const dragFaceAngle = heavyDrag
      ? Math.max(this.tessQuality.dragAngle, 22)
      : this.tessQuality.dragAngle;
    // Skip per-face fingerprinting on compact solids (< 24 faces) where curved fillet faces
    // invalidate subset meshing anyway — calling a single whole-part faceMeshes is faster.
    const dragPrevFaceCache = faces.length >= 24 ? prevBodyCache?.faces : undefined;
    const faceGeoms = this.tessellateFacesIncremental(
      solid,
      faces,
      [
        [dragFaceTol, dragFaceAngle],
        [Math.max(0.25, (dragFaceTol ?? 0.12) * 2), Math.max(20, dragFaceAngle + 6)],
        [0.75, 30],
      ],
      dragPrevFaceCache,
    );
    for (let i = 0; i < faceGeoms.length; i += 1) {
      const fg = faceGeoms[i]!;
      const fObj = faces[i];
      let cylinder: TessellatedFaceMesh['cylinder'];
      if (fObj && fObj.geomType === 'cylinder') {
        try {
          const r = fObj.radius;
          const ax = fObj.axis;
          const alen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
          if (typeof r === 'number' && Number.isFinite(r) && r > 1e-6 && alen > 1e-9) {
            cylinder = {
              origin: [ax.origin.x, ax.origin.y, ax.origin.z],
              axis: [ax.direction.x / alen, ax.direction.y / alen, ax.direction.z / alen],
              radius: r,
            };
          }
        } catch {
          cylinder = undefined;
        }
      }
      const posCopy = new Float32Array(fg.positions);
      const normCopy = cylinder
        ? buildAnalyticCylinderNormals(posCopy, fg.normals, cylinder)
        : new Float32Array(fg.normals);
      tessFaces.push({
        faceName: fObj?.name || `face_${i}`,
        kernelFaceIndex: i,
        geomType: fObj ? fObj.geomType : 'nurbs',
        positions: posCopy,
        normals: normCopy,
        indices: new Uint32Array(fg.indices),
        ...(cylinder ? { cylinder } : {}),
      });
    }

    if (faces.length > 0 && !tessFaces.some((f) => f.indices.length > 0)) {
      throw new Error('Preview tessellation failed to mesh solid faces.');
    }

    return {
      bodyId,
      faces: tessFaces,
      edges,
      volume: 0,
      memory: this.getFastMemoryUsage(),
      nameTable: createEmptyNameTable(),
    };
  }

  /**
   * Re-tessellate only the specified curved faces and edges in view at higher precision
   * when the camera zooms in closely, leaving unmodified faces untouched.
   */
  public refineBodiesRegion(
    bodies: ReadonlyArray<{ bodyId: string; shape: ShapeHandle }>,
    targets: RegionRefinementTarget[],
    tolerance: number,
    angleDeg: number,
  ): RefinedRegionPatch[] {
    if (!this.smlib || targets.length === 0) return [];
    const tol = Math.max(0.0005, Math.min(0.25, tolerance));
    const angDeg = Math.max(0.8, Math.min(12, angleDeg));
    const angRad = (angDeg * Math.PI) / 180;

    return this.withScope(() => {
      const byBody = new Map(bodies.map((b) => [b.bodyId, asPart(b.shape)] as const));
      const patches: RefinedRegionPatch[] = [];
      for (const target of targets) {
        const solid = byBody.get(target.bodyId);
        if (!solid) continue;
        const facePatches: RefinedRegionPatch['faces'] = [];
        const edgePatches: RefinedRegionPatch['edges'] = [];

        if (target.kernelFaceIndices.length > 0) {
          const faces = solid.faces();
          const validIndices = target.kernelFaceIndices.filter((kfIdx) => kfIdx >= 0 && kfIdx < faces.length);
          // Use per-face `face.mesh(tol, angDeg)` instead of `faceMeshesSubset` for zoom-in LOD:
          // SMLib's `faceMeshesSubset` emits flat chord/cap sliver triangles on `extrusion` and
          // `bspline` curved faces (and can invert trimmed `sphere`/`torus` domains), whereas
          // `face.mesh(tol, angDeg)` produces clean, exact tessellations for every face type.
          for (const kfIdx of validIndices) {
            const face = faces[kfIdx];
            if (!face) continue;
            let fm: ReturnType<Face['mesh']> | null = null;
            try {
              fm = face.mesh(tol, angDeg);
              const positions = new Float32Array(fm.vertices);
              const indices = new Uint32Array(fm.triangles);
              const normals = buildMeshVertexNormals(positions, indices, fm.normals);
              alignSubsetFaceOrientation(face, positions, normals, indices);
              if (positions.length > 0 && indices.length > 0) {
                facePatches.push({ kernelFaceIndex: kfIdx, positions, normals, indices });
              }
            } catch {
              // Skip individual faces the kernel cannot mesh standalone
            } finally {
              fm?.dispose();
            }
          }
        }

        if (target.edgeNames.length > 0) {
          const wanted = new Set(target.edgeNames);
          for (const { edge, edgeName } of clickableEdges(solid)) {
            if (!wanted.has(edgeName)) continue;
            try {
              const points = sampleEdge(edge, angRad, 1024, 6);
              if (points.length >= 6) {
                edgePatches.push({ edgeName, points });
              }
            } catch {
              // Ignore edge refinement errors
            }
          }
        }

        if (facePatches.length > 0 || edgePatches.length > 0) {
          patches.push({ bodyId: target.bodyId, faces: facePatches, edges: edgePatches });
        }
      }
      return patches;
    });
  }
}

function buildAnalyticCylinderNormals(
  positions: Float32Array,
  fallbackNormals: Float32Array,
  cylinder: NonNullable<TessellatedFaceMesh['cylinder']>,
): Float32Array {
  const [ox, oy, oz] = cylinder.origin;
  const [ax, ay, az] = cylinder.axis;
  // Determine outward (+1) vs inward (-1) sign from the existing oriented mesh normals.
  let radialDotSum = 0;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const vx = positions[i]! - ox;
    const vy = positions[i + 1]! - oy;
    const vz = positions[i + 2]! - oz;
    const vp = vx * ax + vy * ay + vz * az;
    const rx = vx - vp * ax;
    const ry = vy - vp * ay;
    const rz = vz - vp * az;
    radialDotSum += rx * fallbackNormals[i]! + ry * fallbackNormals[i + 1]! + rz * fallbackNormals[i + 2]!;
  }
  const sign = radialDotSum >= 0 ? 1 : -1;
  const out = new Float32Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const vx = positions[i]! - ox;
    const vy = positions[i + 1]! - oy;
    const vz = positions[i + 2]! - oz;
    const vp = vx * ax + vy * ay + vz * az;
    const rx = vx - vp * ax;
    const ry = vy - vp * ay;
    const rz = vz - vp * az;
    const len = Math.hypot(rx, ry, rz);
    if (len > 1e-8) {
      const inv = sign / len;
      out[i] = rx * inv;
      out[i + 1] = ry * inv;
      out[i + 2] = rz * inv;
    } else {
      out[i] = fallbackNormals[i]!;
      out[i + 1] = fallbackNormals[i + 1]!;
      out[i + 2] = fallbackNormals[i + 2]!;
    }
  }
  return out;
}

function buildMeshVertexNormals(
  positions: Float32Array,
  indices: Uint32Array,
  rawNormals: Float32Array | null | undefined,
): Float32Array {
  const norms = new Float32Array(positions.length);
  if (rawNormals && rawNormals.length === indices.length * 3) {
    for (let k = 0; k < indices.length; k += 1) {
      const vi = indices[k]! * 3;
      const ni = k * 3;
      norms[vi] += rawNormals[ni]!;
      norms[vi + 1] += rawNormals[ni + 1]!;
      norms[vi + 2] += rawNormals[ni + 2]!;
    }
    for (let vi = 0; vi + 2 < norms.length; vi += 3) {
      const len = Math.hypot(norms[vi]!, norms[vi + 1]!, norms[vi + 2]!);
      if (len > 1e-8) {
        norms[vi] /= len;
        norms[vi + 1] /= len;
        norms[vi + 2] /= len;
      }
    }
  } else if (rawNormals) {
    norms.set(rawNormals.subarray(0, norms.length));
  }

  // SMLib can return underlying surface normals without flipping them for reversed
  // B-Rep faces (such as concave spherical/cylindrical boolean cuts), while the
  // triangle winding is oriented outward from the solid. Align vertex normals with
  // the area-weighted triangle winding so concave cuts shade as true cavities.
  let windingDot = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t]! * 3;
    const i1 = indices[t + 1]! * 3;
    const i2 = indices[t + 2]! * 3;
    const e1x = positions[i1]! - positions[i0]!;
    const e1y = positions[i1 + 1]! - positions[i0 + 1]!;
    const e1z = positions[i1 + 2]! - positions[i0 + 2]!;
    const e2x = positions[i2]! - positions[i0]!;
    const e2y = positions[i2 + 1]! - positions[i0 + 1]!;
    const e2z = positions[i2 + 2]! - positions[i0 + 2]!;
    const fnx = e1y * e2z - e1z * e2y;
    const fny = e1z * e2x - e1x * e2z;
    const fnz = e1x * e2y - e1y * e2x;
    const anx = norms[i0]! + norms[i1]! + norms[i2]!;
    const any = norms[i0 + 1]! + norms[i1 + 1]! + norms[i2 + 1]!;
    const anz = norms[i0 + 2]! + norms[i1 + 2]! + norms[i2 + 2]!;
    windingDot += fnx * anx + fny * any + fnz * anz;
  }
  if (windingDot < 0) {
    for (let i = 0; i < norms.length; i += 1) {
      norms[i] = -norms[i]!;
    }
  }

  return norms;
}

/** One polyline per boundary edge, so a click can land on a single side of a solid. */
/** The edge names drawn on screen. A fillet looks these up, including `#2` and `edge_N`. */
export function clickableEdges(part: SmlibPart): { edge: Edge; edgeName: string }[] {
  const wires: { edge: Edge; edgeName: string }[] = [];
  const used = new Map<string, number>();
  let index = 0;
  for (const edge of part.edges()) {
    if (edgeLengthFast(edge) < 1e-6) continue;
    const raw = edgeNameFromFaces(edge) || `edge_${index}`;
    const count = (used.get(raw) ?? 0) + 1;
    used.set(raw, count);
    wires.push({ edge, edgeName: count === 1 ? raw : `${raw}#${count}` });
    index += 1;
  }
  // Publish edges in name order so two rebuilds of the same solid list them the same way.
  wires.sort((a, b) => a.edgeName.localeCompare(b.edgeName));
  return wires;
}

function tessellateEdges(
  part: SmlibPart,
  rounds = filletFaces(part),
  skipSmoothProbe = false,
  prevEdgePoints?: Map<string, Float32Array>,
  nextEdgePoints?: Map<string, Float32Array>,
  edgeOpts?: { angleRad?: number; maxSteps?: number; maxDepth?: number; skipNurbsPlanarCheck?: boolean },
): TessellatedEdgeWire[] {
  const planarCache = new Map<number, boolean>();
  const normalCache = new Map<number, { x: number; y: number; z: number }>();
  const angleRad = edgeOpts?.angleRad ?? EDGE_ANGLE_RAD;
  const maxSteps = edgeOpts?.maxSteps ?? EDGE_MAX_CURVED_STEPS;
  const maxDepth = edgeOpts?.maxDepth ?? 5;
  const skipNurbsPlanarCheck = Boolean(edgeOpts?.skipNurbsPlanarCheck);
  return clickableEdges(part).map(({ edge, edgeName }) => {
    let isSeam = false;
    let isSmooth = false;
    try {
      isSeam = !!edge.isSeam;
    } catch {}
    if (!skipSmoothProbe) {
      try {
        isSmooth = edge.convexity === 'smooth';
      } catch {}
    }
    let adjFaces: Face[] = [];
    try {
      adjFaces = [...edge.faces()];
    } catch {
      adjFaces = [];
    }
    const isFilletTangent =
      rounds.length > 0 &&
      !isSeam &&
      isSmooth &&
      adjFaces.some((face) => face.geomType !== 'plane' && rounds.some((round) => round.equals(face)));
    const boundsCurve = adjFaces.some((face) => face.geomType !== 'plane');
    const splitsCoplanar = splitsCoplanarFromFaces(adjFaces, { planarCache, normalCache, skipNurbsPlanarCheck });
    const efp = (prevEdgePoints || nextEdgePoints) ? edgeCurveFingerprint(edge) : null;
    let points = efp && prevEdgePoints ? prevEdgePoints.get(efp) : undefined;
    if (!points) {
      points = sampleEdge(edge, angleRad, maxSteps, maxDepth);
    }
    if (efp && nextEdgePoints) {
      nextEdgePoints.set(efp, points);
    }
    return {
      edgeName,
      points,
      isSeam,
      isSmooth,
      isFilletTangent,
      boundsCurve,
      splitsCoplanar,
    };
  });
}

/** Rounds found on the solid by geometry, including the corner patches where fillets meet. */
function findConcavePocketGroup(solid: SmlibPart, seed: Face): Face[] | null {
  try {
    const totalArea = [...solid.faces()].reduce((acc, f) => acc + (Number.isFinite(f.area) ? f.area : 0), 0);
    const seedArea = Number.isFinite(seed.area) ? seed.area : 0;
    const group: Face[] = [seed];
    const queue: Face[] = [seed];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const edge of cur.edges()) {
        let conv = '';
        try {
          conv = edge.convexity;
        } catch {
          conv = '';
        }
        if (conv !== 'concave' && conv !== 'smooth') continue;
        for (const adj of edge.faces()) {
          if (adj.equals(cur)) continue;
          if (group.some((g) => g.equals(adj))) continue;
          if (totalArea > 0 && adj.area > totalArea * 0.45) return null;
          // Never expand a tiny clicked strip/lip onto a much larger parent pocket or trough.
          if (seedArea > 0 && adj.area > Math.max(seedArea * 6, 40)) return null;
          group.push(adj);
          if (group.length > 24) return null;
          queue.push(adj);
        }
      }
    }
    if (group.length < 2) return null;

    // A closed hole, blind pocket, or recessed cutout only meets convex rim edges into a small set
    // of surrounding host faces (planar caps or parent curved surfaces).
    const hostFaces: Face[] = [];
    for (const f of group) {
      for (const edge of f.edges()) {
        let conv = '';
        try {
          conv = edge.convexity;
        } catch {
          conv = '';
        }
        for (const adj of edge.faces()) {
          if (group.some((g) => g.equals(adj))) continue;
          if (conv === 'concave') return null;
          if (!hostFaces.some((h) => h.equals(adj))) {
            hostFaces.push(adj);
            if (hostFaces.length > 6) return null;
          }
        }
      }
    }
    return hostFaces.length >= 1 ? group : null;
  } catch {
    return null;
  }
}

function isChamferFace(face: Face): boolean {
  if (!face.isPlanar) return false;
  try {
    const fn = face.normalAt();
    let bevelNeighbors = 0;
    for (const nb of face.neighbors()) {
      if (!nb.isPlanar) continue;
      const nn = nb.normalAt();
      const dot = Math.abs(fn.x * nn.x + fn.y * nn.y + fn.z * nn.z);
      if (dot > 0.12 && dot < 0.985) bevelNeighbors += 1;
    }
    return bevelNeighbors >= 2;
  } catch {
    return false;
  }
}

function findChamferChain(_solid: SmlibPart, seed: Face): Face[] {
  if (!isChamferFace(seed)) return [seed];
  const chain: Face[] = [seed];
  const queue: Face[] = [seed];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const edge of cur.edges()) {
      for (const adj of edge.faces()) {
        if (adj.equals(cur) || chain.some((c) => c.equals(adj))) continue;
        if (!isChamferFace(adj)) continue;
        // Share at least one common host neighbor with `cur` so we only walk along the chamfer loop.
        let sharesHost = false;
        try {
          const curNbs = [...cur.neighbors()];
          for (const adjNb of adj.neighbors()) {
            if (chain.some((c) => c.equals(adjNb)) || adjNb.equals(cur)) continue;
            if (curNbs.some((cn) => cn.equals(adjNb))) {
              sharesHost = true;
              break;
            }
          }
        } catch {
          sharesHost = false;
        }
        if (!sharesHost) continue;
        chain.push(adj);
        if (chain.length >= 32) return chain;
        queue.push(adj);
      }
    }
  }
  return chain;
}

function healConcaveChamferFace(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  face: Face,
): SmlibPart | null {
  if (!face.isPlanar) return null;
  try {
    const fn = face.normalAt();
    const fc = face.center();
    const rails: { face: Face; n: { x: number; y: number; z: number }; c: { x: number; y: number; z: number } }[] = [];
    for (const edge of face.edges()) {
      let conv = '';
      try {
        conv = edge.convexity;
      } catch {
        conv = '';
      }
      if (conv !== 'concave') continue;
      for (const adj of edge.faces()) {
        if (adj.equals(face) || !adj.isPlanar) continue;
        const an = adj.normalAt();
        const dot = fn.x * an.x + fn.y * an.y + fn.z * an.z;
        if (dot > 0.12 && dot < 0.985 && !rails.some((r) => r.face.equals(adj))) {
          rails.push({ face: adj, n: an, c: adj.center() });
        }
      }
    }
    if (rails.length < 2) return null;
    const a = rails[0];
    const b = rails[1];
    // Rail direction along the intersection of the two host planes
    const rx = a.n.y * b.n.z - a.n.z * b.n.y;
    const ry = a.n.z * b.n.x - a.n.x * b.n.z;
    const rz = a.n.x * b.n.y - a.n.y * b.n.x;
    const rLen = Math.hypot(rx, ry, rz);
    if (rLen < 1e-6) return null;
    const dir = { x: rx / rLen, y: ry / rLen, z: rz / rLen };

    const bb = face.bbox();
    const size = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z, 1) * 4 + 4;
    const cx = (bb.min.x + bb.max.x) / 2;
    const cy = (bb.min.y + bb.max.y) / 2;
    const cz = (bb.min.z + bb.max.z) / 2;

    // Build an oriented box around the chamfer along its rail direction, then clip it
    // by the two rail planes (outside side) and behind the chamfer plane.
    const up = Math.abs(dir.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const u = {
      x: dir.y * up.z - dir.z * up.y,
      y: dir.z * up.x - dir.x * up.z,
      z: dir.x * up.y - dir.y * up.x,
    };
    const uLen = Math.hypot(u.x, u.y, u.z) || 1;
    u.x /= uLen;
    u.y /= uLen;
    u.z /= uLen;
    // Project face bbox onto `dir` so we don't cut past the ends of the chamfer.
    let minD = Infinity;
    let maxD = -Infinity;
    for (const x of [bb.min.x, bb.max.x]) {
      for (const y of [bb.min.y, bb.max.y]) {
        for (const z of [bb.min.z, bb.max.z]) {
          const d = (x - cx) * dir.x + (y - cy) * dir.y + (z - cz) * dir.z;
          if (d < minD) minD = d;
          if (d > maxD) maxD = d;
        }
      }
    }
    const spanD = Math.max(maxD - minD, 0.1) + 0.02;
    const midD = (minD + maxD) / 2;
    const origin: [number, number, number] = [
      cx + dir.x * (midD - spanD / 2),
      cy + dir.y * (midD - spanD / 2),
      cz + dir.z * (midD - spanD / 2),
    ];
    const planeOrigin = (n: { x: number; y: number; z: number }) => {
      const ref = Math.abs(n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
      const px = n.y * ref.z - n.z * ref.y;
      const py = n.z * ref.x - n.x * ref.z;
      const pz = n.x * ref.y - n.y * ref.x;
      const pLen = Math.hypot(px, py, pz) || 1;
      return [px / pLen, py / pLen, pz / pLen] as [number, number, number];
    };
    const plane = new smlib.Plane(origin, [u.x, u.y, u.z], [dir.x, dir.y, dir.z]);
    const rect = smlib.Polygon([
      [-size, -size, 0],
      [size, -size, 0],
      [size, size, 0],
      [-size, size, 0],
    ]).on(plane);
    let wedge = rect.extrude(spanD);

    const planeA = new smlib.Plane([a.c.x, a.c.y, a.c.z], planeOrigin(a.n), [a.n.x, a.n.y, a.n.z]);
    const planeB = new smlib.Plane([b.c.x, b.c.y, b.c.z], planeOrigin(b.n), [b.n.x, b.n.y, b.n.z]);
    const planeF = new smlib.Plane(
      [fc.x + fn.x * 0.01, fc.y + fn.y * 0.01, fc.z + fn.z * 0.01],
      planeOrigin(fn),
      [fn.x, fn.y, fn.z],
    );
    wedge = wedge.split(planeA, 'above');
    wedge = wedge.split(planeB, 'above');
    wedge = wedge.split(planeF, 'below');
    if ([...wedge.faces()].length === 0 || wedge.volume <= 1e-6) return null;

    const cut = mergeSmoothSplits(solid.cut(wedge));
    if ([...cut.faces()].length === 0 || !cut.isValid()) return null;
    return cut;
  } catch {
    return null;
  }
}

/**
 * Boolean fallback for deleting a planar convex chamfer face that `removeFaces` leaves unchanged
 * (e.g. a chamfer spanning across a stepped slot or multiple co-directional rail faces).
 * For each convex rail edge pair, builds the exact triangular prism bounded by the two host
 * planes and the chamfer plane, clipped to the shared span along the rail, and fuses it back.
 */
function healConvexChamferFace(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  face: Face,
): SmlibPart | null {
  if (!face.isPlanar) return null;
  try {
    const fn = face.normalAt();
    const fc = face.center();
    interface RailEdge {
      edge: Edge;
      face: Face;
      n: { x: number; y: number; z: number };
      c: { x: number; y: number; z: number };
    }
    const railEdges: RailEdge[] = [];
    for (const edge of face.edges()) {
      let conv = '';
      try {
        conv = edge.convexity;
      } catch {
        conv = '';
      }
      if (conv !== 'convex') continue;
      for (const adj of edge.faces()) {
        if (adj.equals(face) || !adj.isPlanar) continue;
        const an = adj.normalAt();
        const dot = fn.x * an.x + fn.y * an.y + fn.z * an.z;
        if (dot > 0.12 && dot < 0.985) {
          railEdges.push({ edge, face: adj, n: an, c: adj.center() });
        }
      }
    }
    if (railEdges.length < 2) return null;

    // Partition rail edges into two opposing normal families (side A vs side B).
    const sideA = [railEdges[0]];
    const sideB: RailEdge[] = [];
    for (const re of railEdges.slice(1)) {
      const dotA = re.n.x * sideA[0].n.x + re.n.y * sideA[0].n.y + re.n.z * sideA[0].n.z;
      if (dotA > 0.98) {
        sideA.push(re);
      } else if (Math.abs(dotA) < 0.95) {
        if (sideB.length === 0) {
          sideB.push(re);
        } else {
          const dotB = re.n.x * sideB[0].n.x + re.n.y * sideB[0].n.y + re.n.z * sideB[0].n.z;
          if (dotB > 0.98) sideB.push(re);
        }
      }
    }
    if (sideB.length === 0) return null;

    const aN = sideA[0].n;
    const bN = sideB[0].n;
    const rx = aN.y * bN.z - aN.z * bN.y;
    const ry = aN.z * bN.x - aN.x * bN.z;
    const rz = aN.x * bN.y - aN.y * bN.x;
    const rLen = Math.hypot(rx, ry, rz);
    if (rLen < 1e-6) return null;
    const dir = { x: rx / rLen, y: ry / rLen, z: rz / rLen };

    const bb = face.bbox();
    const size = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z, 1) * 4 + 4;
    const cx = (bb.min.x + bb.max.x) / 2;
    const cy = (bb.min.y + bb.max.y) / 2;
    const cz = (bb.min.z + bb.max.z) / 2;

    const up = Math.abs(dir.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const u = {
      x: dir.y * up.z - dir.z * up.y,
      y: dir.z * up.x - dir.x * up.z,
      z: dir.x * up.y - dir.y * up.x,
    };
    const uLen = Math.hypot(u.x, u.y, u.z) || 1;
    u.x /= uLen;
    u.y /= uLen;
    u.z /= uLen;

    const planeOrigin = (n: { x: number; y: number; z: number }) => {
      const ref = Math.abs(n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
      const px = n.y * ref.z - n.z * ref.y;
      const py = n.z * ref.x - n.x * ref.z;
      const pz = n.x * ref.y - n.y * ref.x;
      const pLen = Math.hypot(px, py, pz) || 1;
      return [px / pLen, py / pLen, pz / pLen] as [number, number, number];
    };

    const edgeSpan = (e: Edge): [number, number] => {
      const eb = e.bbox();
      let lo = Infinity;
      let hi = -Infinity;
      for (const x of [eb.min.x, eb.max.x]) {
        for (const y of [eb.min.y, eb.max.y]) {
          for (const z of [eb.min.z, eb.max.z]) {
            const d = (x - cx) * dir.x + (y - cy) * dir.y + (z - cz) * dir.z;
            if (d < lo) lo = d;
            if (d > hi) hi = d;
          }
        }
      }
      return [lo, hi];
    };

    const planeF = new smlib.Plane(
      [fc.x - fn.x * 0.01, fc.y - fn.y * 0.01, fc.z - fn.z * 0.01],
      planeOrigin(fn),
      [fn.x, fn.y, fn.z],
    );

    let result = solid;
    let fusedAny = false;
    for (const ea of sideA) {
      const [aLo, aHi] = edgeSpan(ea.edge);
      for (const eb of sideB) {
        const [bLo, bHi] = edgeSpan(eb.edge);
        const lo = Math.max(aLo, bLo);
        const hi = Math.min(aHi, bHi);
        if (hi - lo < 1e-3) continue;

        const spanD = hi - lo;
        const origin: [number, number, number] = [
          cx + dir.x * lo,
          cy + dir.y * lo,
          cz + dir.z * lo,
        ];
        const plane = new smlib.Plane(origin, [u.x, u.y, u.z], [dir.x, dir.y, dir.z]);
        const rect = smlib
          .Polygon([
            [-size, -size, 0],
            [size, -size, 0],
            [size, size, 0],
            [-size, size, 0],
          ])
          .on(plane);
        let wedge = rect.extrude(spanD);
        const planeA = new smlib.Plane([ea.c.x, ea.c.y, ea.c.z], planeOrigin(ea.n), [ea.n.x, ea.n.y, ea.n.z]);
        const planeB = new smlib.Plane([eb.c.x, eb.c.y, eb.c.z], planeOrigin(eb.n), [eb.n.x, eb.n.y, eb.n.z]);
        wedge = wedge.split(planeA, 'below');
        wedge = wedge.split(planeB, 'below');
        wedge = wedge.split(planeF, 'above');
        if ([...wedge.faces()].length === 0 || wedge.volume <= 1e-6) continue;
        result = result.fuse(wedge);
        fusedAny = true;
      }
    }
    if (!fusedAny) return null;
    const healed = mergeSmoothSplits(result);
    if (!healed.isValid() || [...healed.faces()].length === 0) return null;
    return healed;
  } catch {
    return null;
  }
}

/**
 * Heals a 3-sided (or N-sided) planar corner bevel / triangular gusset face whose
 * adjacent planar faces meet at a unique 3D apex point A.
 * - Convex corner (A outside solid): fuses the exact half-space tetrahedron/pyramid
 *   bounded by the adjacent planes back onto the solid.
 * - Concave triangular wedge (A inside solid): cuts the exact half-space tetrahedron
 *   out of the solid so the adjacent planes extend cleanly to their inner corner.
 */
function healPlanarCornerFace(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  face: Face,
): SmlibPart | null {
  if (!face.isPlanar) return null;
  try {
    const fn = face.normalAt();
    const fc = face.center();
    const neighbors: { face: Face; n: { x: number; y: number; z: number }; c: { x: number; y: number; z: number }; d: number }[] = [];

    for (const edge of face.edges()) {
      let foundPlanar = false;
      for (const adj of edge.faces()) {
        if (adj.equals(face)) continue;
        if (!adj.isPlanar) return null;
        foundPlanar = true;
        if (!neighbors.some((nb) => nb.face.equals(adj))) {
          const an = adj.normalAt();
          const ac = adj.center();
          neighbors.push({
            face: adj,
            n: an,
            c: ac,
            d: an.x * ac.x + an.y * ac.y + an.z * ac.z,
          });
        }
      }
      if (!foundPlanar) return null;
    }

    if (neighbors.length < 3 || neighbors.length > 6) return null;

    // Pick the 3 neighbor planes with the strongest linear independence (largest |det|)
    let bestDet = 0;
    let bestTriple: [number, number, number] | null = null;
    for (let i = 0; i < neighbors.length; i += 1) {
      for (let j = i + 1; j < neighbors.length; j += 1) {
        for (let k = j + 1; k < neighbors.length; k += 1) {
          const a = neighbors[i].n;
          const b = neighbors[j].n;
          const c = neighbors[k].n;
          const det =
            a.x * (b.y * c.z - b.z * c.y) -
            a.y * (b.x * c.z - b.z * c.x) +
            a.z * (b.x * c.y - b.y * c.x);
          if (Math.abs(det) > Math.abs(bestDet)) {
            bestDet = det;
            bestTriple = [i, j, k];
          }
        }
      }
    }
    if (!bestTriple || Math.abs(bestDet) < 0.05) return null;

    const p0 = neighbors[bestTriple[0]];
    const p1 = neighbors[bestTriple[1]];
    const p2 = neighbors[bestTriple[2]];
    const a = p0.n;
    const b = p1.n;
    const c = p2.n;
    const bx = b.y * c.z - b.z * c.y;
    const by = b.z * c.x - b.x * c.z;
    const bz = b.x * c.y - b.y * c.x;
    const cx = c.y * a.z - c.z * a.y;
    const cy = c.z * a.x - c.x * a.z;
    const cz = c.x * a.y - c.y * a.x;
    const ax = a.y * b.z - a.z * b.y;
    const ay = a.z * b.x - a.x * b.z;
    const az = a.x * b.y - a.y * b.x;

    const apex = {
      x: (p0.d * bx + p1.d * cx + p2.d * ax) / bestDet,
      y: (p0.d * by + p1.d * cy + p2.d * ay) / bestDet,
      z: (p0.d * bz + p1.d * cz + p2.d * az) / bestDet,
    };
    if (!Number.isFinite(apex.x) || !Number.isFinite(apex.y) || !Number.isFinite(apex.z)) return null;

    const h = (apex.x - fc.x) * fn.x + (apex.y - fc.y) * fn.y + (apex.z - fc.z) * fn.z;
    if (Math.abs(h) < 1e-3) return null;

    const fb = face.bbox();
    const faceDiag = Math.max(
      Math.hypot(fb.max.x - fb.min.x, fb.max.y - fb.min.y, fb.max.z - fb.min.z),
      1,
    );
    if (Math.abs(h) > Math.max(faceDiag * 8, 50)) return null;

    const isConvex = h > 0;
    const minX = Math.min(fb.min.x, apex.x);
    const maxX = Math.max(fb.max.x, apex.x);
    const minY = Math.min(fb.min.y, apex.y);
    const maxY = Math.max(fb.max.y, apex.y);
    const minZ = Math.min(fb.min.z, apex.z);
    const maxZ = Math.max(fb.max.z, apex.z);
    const pad = Math.max(faceDiag, Math.abs(h)) * 0.5 + 4;
    const sx = maxX - minX + pad * 2;
    const sy = maxY - minY + pad * 2;
    const sz = maxZ - minZ + pad * 2;
    const mid: [number, number, number] = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];

    const planeX = (n: { x: number; y: number; z: number }): [number, number, number] => {
      const ref = Math.abs(n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
      const px = ref.y * n.z - ref.z * n.y;
      const py = ref.z * n.x - ref.x * n.z;
      const pz = ref.x * n.y - ref.y * n.x;
      const l = Math.hypot(px, py, pz) || 1;
      return [px / l, py / l, pz / l];
    };

    let cap = smlib.Box(sx, sy, sz).translate(mid[0], mid[1], mid[2]);
    const eps = Math.min(0.02, Math.abs(h) * 0.15);
    const baseOrig: [number, number, number] = isConvex
      ? [fc.x - fn.x * eps, fc.y - fn.y * eps, fc.z - fn.z * eps]
      : [fc.x + fn.x * eps, fc.y + fn.y * eps, fc.z + fn.z * eps];
    const planeF = new smlib.Plane(baseOrig, planeX(fn), [fn.x, fn.y, fn.z]);
    cap = cap.split(planeF, isConvex ? 'above' : 'below');

    for (const nb of neighbors) {
      const sideDot = (fc.x - nb.c.x) * nb.n.x + (fc.y - nb.c.y) * nb.n.y + (fc.z - nb.c.z) * nb.n.z;
      if (Math.abs(sideDot) < 1e-5) continue;
      const planeNb = new smlib.Plane([nb.c.x, nb.c.y, nb.c.z], planeX(nb.n), [nb.n.x, nb.n.y, nb.n.z]);
      cap = cap.split(planeNb, sideDot < 0 ? 'below' : 'above');
      if ([...cap.faces()].length === 0) return null;
    }

    const capVol = cap.volume;
    const solidVol = solid.volume;
    if (!(capVol > 1e-6) || (solidVol > 0 && capVol > solidVol * 0.5)) return null;

    const combined = isConvex ? solid.fuse(cap) : solid.cut(cap);
    const healed = mergeSmoothSplits(combined);
    if (!healed.isValid() || [...healed.faces()].length === 0) return null;
    return healed;
  } catch {
    return null;
  }
}

function healFilletFace(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  face: Face,
): SmlibPart | null {
  try {
    const rails: { face: Face; n: { x: number; y: number; z: number }; c: { x: number; y: number; z: number } }[] = [];
    const endFaces: { face: Face; n: { x: number; y: number; z: number }; c: { x: number; y: number; z: number } }[] = [];
    for (const edge of face.edges()) {
      let conv = '';
      try {
        conv = edge.convexity;
      } catch {
        conv = '';
      }
      for (const adj of edge.faces()) {
        if (adj.equals(face) || !adj.isPlanar) continue;
        const n = adj.normalAt();
        const c = adj.center();
        if (conv === 'smooth') {
          if (!rails.some((r) => r.face.equals(adj))) rails.push({ face: adj, n, c });
        } else {
          if (!endFaces.some((r) => r.face.equals(adj))) endFaces.push({ face: adj, n, c });
        }
      }
    }
    if (rails.length !== 2) return null;
    const [a, b] = rails;
    const rx = a.n.y * b.n.z - a.n.z * b.n.y;
    const ry = a.n.z * b.n.x - a.n.x * b.n.z;
    const rz = a.n.x * b.n.y - a.n.y * b.n.x;
    const rLen = Math.hypot(rx, ry, rz);
    if (rLen < 1e-6) return null;
    const dir = { x: rx / rLen, y: ry / rLen, z: rz / rLen };

    const fc = face.center();
    const dA = (fc.x - a.c.x) * a.n.x + (fc.y - a.c.y) * a.n.y + (fc.z - a.c.z) * a.n.z;
    const dB = (fc.x - b.c.x) * b.n.x + (fc.y - b.c.y) * b.n.y + (fc.z - b.c.z) * b.n.z;
    const isConvex = dA < -1e-5 && dB < -1e-5;
    const isConcave = dA > 1e-5 && dB > 1e-5;
    if (!isConvex && !isConcave) return null;

    const bb = face.bbox();
    const size = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z, 1) * 4 + 4;
    const cx = (bb.min.x + bb.max.x) / 2;
    const cy = (bb.min.y + bb.max.y) / 2;
    const cz = (bb.min.z + bb.max.z) / 2;

    const up = Math.abs(dir.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const u = {
      x: dir.y * up.z - dir.z * up.y,
      y: dir.z * up.x - dir.x * up.z,
      z: dir.x * up.y - dir.y * up.x,
    };
    const uLen = Math.hypot(u.x, u.y, u.z) || 1;
    u.x /= uLen;
    u.y /= uLen;
    u.z /= uLen;

    let minD = Infinity;
    let maxD = -Infinity;
    for (const x of [bb.min.x, bb.max.x]) {
      for (const y of [bb.min.y, bb.max.y]) {
        for (const z of [bb.min.z, bb.max.z]) {
          const d = (x - cx) * dir.x + (y - cy) * dir.y + (z - cz) * dir.z;
          if (d < minD) minD = d;
          if (d > maxD) maxD = d;
        }
      }
    }
    const pad = endFaces.length >= 2 ? 1.0 : 0;
    const spanD = Math.max(maxD - minD, 0.1) + pad * 2;
    const midD = (minD + maxD) / 2;
    const origin: [number, number, number] = [
      cx + dir.x * (midD - spanD / 2),
      cy + dir.y * (midD - spanD / 2),
      cz + dir.z * (midD - spanD / 2),
    ];

    const planeOrigin = (n: { x: number; y: number; z: number }) => {
      const ref = Math.abs(n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
      const px = n.y * ref.z - n.z * ref.y;
      const py = n.z * ref.x - n.x * ref.z;
      const pz = n.x * ref.y - n.y * ref.x;
      const pLen = Math.hypot(px, py, pz) || 1;
      return [px / pLen, py / pLen, pz / pLen] as [number, number, number];
    };

    const plane = new smlib.Plane(origin, [u.x, u.y, u.z], [dir.x, dir.y, dir.z]);
    const rect = smlib.Polygon([
      [-size, -size, 0],
      [size, -size, 0],
      [size, size, 0],
      [-size, size, 0],
    ]).on(plane);
    let wedge = rect.extrude(spanD);

    const planeA = new smlib.Plane([a.c.x, a.c.y, a.c.z], planeOrigin(a.n), [a.n.x, a.n.y, a.n.z]);
    const planeB = new smlib.Plane([b.c.x, b.c.y, b.c.z], planeOrigin(b.n), [b.n.x, b.n.y, b.n.z]);
    const railSide = isConvex ? 'below' : 'above';
    wedge = wedge.split(planeA, railSide);
    wedge = wedge.split(planeB, railSide);
    for (const ef of endFaces) {
      const planeE = new smlib.Plane([ef.c.x, ef.c.y, ef.c.z], planeOrigin(ef.n), [ef.n.x, ef.n.y, ef.n.z]);
      wedge = wedge.split(planeE, 'below');
    }

    const bs = { x: a.n.x + b.n.x, y: a.n.y + b.n.y, z: a.n.z + b.n.z };
    const bsLen = Math.hypot(bs.x, bs.y, bs.z) || 1;
    bs.x /= bsLen;
    bs.y /= bsLen;
    bs.z /= bsLen;
    let boundProj = isConvex ? Infinity : -Infinity;
    for (const v of face.vertices()) {
      const p = v.point;
      const d = (p.x - fc.x) * bs.x + (p.y - fc.y) * bs.y + (p.z - fc.z) * bs.z;
      if (isConvex ? d < boundProj : d > boundProj) boundProj = d;
    }
    const backOffset = isConvex ? Math.min(boundProj, 0) - 0.05 : Math.max(boundProj, 0) + 0.05;
    const planeBack = new smlib.Plane(
      [fc.x + bs.x * backOffset, fc.y + bs.y * backOffset, fc.z + bs.z * backOffset],
      planeOrigin(bs),
      [bs.x, bs.y, bs.z],
    );
    wedge = wedge.split(planeBack, isConvex ? 'above' : 'below');

    if ([...wedge.faces()].length === 0 || wedge.volume <= 1e-6) return null;
    const healed = mergeSmoothSplits(isConvex ? solid.fuse(wedge) : solid.cut(wedge));
    if ([...healed.faces()].length === 0 || !healed.isValid()) return null;
    return healed;
  } catch {
    return null;
  }
}

/**
 * Heal a convex cylindrical fillet face whose smooth edges meet one plane and one parallel
 * cylinder by building the exact sharp corner wedge between the plane and cylinder and fusing it.
 */
function healProtrudingCurvedLipFace(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  face: Face,
): SmlibPart | null {
  try {
    const candidates: { floor: Face; innerEdge: Edge }[] = [];
    const seen = new Set<string>();
    const addCandidate = (floor: Face, innerEdge: Edge) => {
      const fc = floor.center();
      const ec = innerEdge.center();
      const key = `${Math.round(fc.x * 100)},${Math.round(fc.y * 100)},${Math.round(fc.z * 100)}:${Math.round(ec.x * 100)},${Math.round(ec.y * 100)},${Math.round(ec.z * 100)}`;
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ floor, innerEdge });
    };

    for (const edge of face.edges()) {
      if (edge.geomType !== 'line') continue;
      let conv = '';
      try {
        conv = edge.convexity;
      } catch {
        conv = '';
      }
      const es = edge.start;
      const ee = edge.end;
      const edx = ee.x - es.x;
      const edy = ee.y - es.y;
      const edz = ee.z - es.z;
      const eLen = Math.hypot(edx, edy, edz);
      if (eLen < 1e-4) continue;
      for (const adj of edge.faces()) {
        if (adj.equals(face) || !adj.isPlanar) continue;
        if (conv === 'smooth') {
          addCandidate(adj, edge);
        } else if (conv === 'convex' && adj.area < face.area * 0.25) {
          const nStep = adj.normalAt();
          for (const se of adj.edges()) {
            if (se.geomType !== 'line') continue;
            const sLen = Math.hypot(se.end.x - se.start.x, se.end.y - se.start.y, se.end.z - se.start.z);
            if (sLen < 1e-4) continue;
            const par = Math.abs(
              ((se.end.x - se.start.x) * edx + (se.end.y - se.start.y) * edy + (se.end.z - se.start.z) * edz) /
                (sLen * eLen),
            );
            if (par < 0.999) continue;
            for (const floor of se.faces()) {
              if (floor.equals(adj) || floor.equals(face) || !floor.isPlanar) continue;
              const nFloor = floor.normalAt();
              if (Math.abs(nStep.x * nFloor.x + nStep.y * nFloor.y + nStep.z * nFloor.z) < 0.05) {
                addCandidate(floor, edge);
              }
            }
          }
        }
      }
    }
    if (candidates.length === 0) return null;

    const isOutside = (pt: [number, number, number]): boolean => {
      try {
        return solid.classify(pt)[0] === 'outside';
      } catch {
        return false;
      }
    };

    const inputStrict = solid.isValid({ strict: true });
    const baseSolids = [...solid.solids()].length;
    const baseFaces = solid.faces().length;
    const baseVol = solid.volume;
    const fCenter = face.center();
    const faceVerts = [...face.vertices()].map((v) => v.point);
    if (faceVerts.length === 0) return null;

    for (const { floor, innerEdge } of candidates) {
      const rawN = floor.normalAt();
      const nLen = Math.hypot(rawN.x, rawN.y, rawN.z);
      if (nLen < 1e-8) continue;
      const nF = { x: rawN.x / nLen, y: rawN.y / nLen, z: rawN.z / nLen };
      const origF = facePoint(floor);

      const rawE = {
        x: innerEdge.end.x - innerEdge.start.x,
        y: innerEdge.end.y - innerEdge.start.y,
        z: innerEdge.end.z - innerEdge.start.z,
      };
      const eDotN = rawE.x * nF.x + rawE.y * nF.y + rawE.z * nF.z;
      const flatE = { x: rawE.x - nF.x * eDotN, y: rawE.y - nF.y * eDotN, z: rawE.z - nF.z * eDotN };
      const eLen = Math.hypot(flatE.x, flatE.y, flatE.z);
      if (eLen < 1e-6) continue;
      const eDir = { x: flatE.x / eLen, y: flatE.y / eLen, z: flatE.z / eLen };

      let alongMax = -Infinity;
      let validSide = true;
      for (const p of faceVerts) {
        const along = (p.x - origF.x) * nF.x + (p.y - origF.y) * nF.y + (p.z - origF.z) * nF.z;
        if (along < -1e-3) {
          validSide = false;
          break;
        }
        if (along > alongMax) alongMax = along;
      }
      if (!validSide || !(alongMax > 1e-3)) continue;
      // Include bbox corners so curved surface bulges above vertices are enclosed.
      const fbb = face.bbox();
      for (const x of [fbb.min.x, fbb.max.x]) {
        for (const y of [fbb.min.y, fbb.max.y]) {
          for (const z of [fbb.min.z, fbb.max.z]) {
            const along = (x - origF.x) * nF.x + (y - origF.y) * nF.y + (z - origF.z) * nF.z;
            if (along > alongMax) alongMax = along;
          }
        }
      }

      if (!isOutside([fCenter.x + nF.x * (alongMax + 0.5), fCenter.y + nF.y * (alongMax + 0.5), fCenter.z + nF.z * (alongMax + 0.5)])) {
        continue;
      }

      // Right-handed plane basis (x = eDir, y = nF × eDir, z = nF).
      const yAxis = {
        x: nF.y * eDir.z - nF.z * eDir.y,
        y: nF.z * eDir.x - nF.x * eDir.z,
        z: nF.x * eDir.y - nF.y * eDir.x,
      };
      const iec = innerEdge.center();
      const outDotY =
        (fCenter.x - iec.x) * yAxis.x + (fCenter.y - iec.y) * yAxis.y + (fCenter.z - iec.z) * yAxis.z;
      const outSign = outDotY >= 0 ? 1 : -1;
      const outDir = { x: yAxis.x * outSign, y: yAxis.y * outSign, z: yAxis.z * outSign };

      let uMin = Infinity;
      let uMax = -Infinity;
      let vMin = Infinity;
      let vMax = -Infinity;
      let outMin = Infinity;
      let outMax = -Infinity;
      for (const p of faceVerts) {
        const dx = p.x - origF.x;
        const dy = p.y - origF.y;
        const dz = p.z - origF.z;
        const u = dx * eDir.x + dy * eDir.y + dz * eDir.z;
        const v = dx * yAxis.x + dy * yAxis.y + dz * yAxis.z;
        const out = v * outSign;
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
        if (out < outMin) outMin = out;
        if (out > outMax) outMax = out;
      }
      for (const x of [fbb.min.x, fbb.max.x]) {
        for (const y of [fbb.min.y, fbb.max.y]) {
          for (const z of [fbb.min.z, fbb.max.z]) {
            const dx = x - origF.x;
            const dy = y - origF.y;
            const dz = z - origF.z;
            const v = dx * yAxis.x + dy * yAxis.y + dz * yAxis.z;
            const out = v * outSign;
            if (out > outMax) {
              outMax = out;
              if (outSign > 0) vMax = v;
              else vMin = v;
            }
          }
        }
      }
      if (!(uMax - uMin > 1e-3) || !(outMax - outMin > 1e-3)) continue;

      const uSamples = [
        uMin + 0.2 * (uMax - uMin),
        0.5 * (uMin + uMax),
        uMax - 0.2 * (uMax - uMin),
      ];
      const ptAt = (u: number, out: number, along: number): [number, number, number] => [
        origF.x + eDir.x * u + outDir.x * out + nF.x * along,
        origF.y + eDir.y * u + outDir.y * out + nF.y * along,
        origF.z + eDir.z * u + outDir.z * out + nF.z * along,
      ];
      const outOpen = uSamples.every(
        (u) =>
          isOutside(ptAt(u, outMax + 1.0, alongMax * 0.5)) &&
          isOutside(ptAt(u, outMax + 1.0, alongMax + 0.5)),
      );
      if (!outOpen) continue;

      let boundedLo = false;
      let boundedHi = false;
      const uMid = 0.5 * (uMin + uMax);
      for (const nb of face.neighbors()) {
        if (!nb.isPlanar) continue;
        const nw = nb.normalAt();
        if (Math.abs(nw.x * eDir.x + nw.y * eDir.y + nw.z * eDir.z) <= 0.99) continue;
        const nc = nb.center();
        const nu = (nc.x - origF.x) * eDir.x + (nc.y - origF.y) * eDir.y + (nc.z - origF.z) * eDir.z;
        if (nu < uMid) boundedLo = true;
        else boundedHi = true;
      }
      const outMid = 0.5 * (outMin + outMax);
      const padLo =
        !boundedLo &&
        isOutside(ptAt(uMin - 0.1, outMid, alongMax * 0.5)) &&
        isOutside(ptAt(uMin - 1.0, outMid, alongMax * 0.5))
          ? 1.0
          : 0;
      const padHi =
        !boundedHi &&
        isOutside(ptAt(uMax + 0.1, outMid, alongMax * 0.5)) &&
        isOutside(ptAt(uMax + 1.0, outMid, alongMax * 0.5))
          ? 1.0
          : 0;

      const vLo = outSign > 0 ? vMin : vMin - 2.0;
      const vHi = outSign > 0 ? vMax + 2.0 : vMax;
      const cutPlane = new smlib.Plane([origF.x, origF.y, origF.z], [eDir.x, eDir.y, eDir.z], [nF.x, nF.y, nF.z]);
      const cutBox = smlib
        .Polygon(
          [uMin - padLo, vLo, 0],
          [uMax + padHi, vLo, 0],
          [uMax + padHi, vHi, 0],
          [uMin - padLo, vHi, 0],
        )
        .on(cutPlane)
        .extrude(alongMax + 2.0);
      const cut = solid.cut(cutBox);
      if (!cut.isValid() || [...cut.solids()].length !== baseSolids) continue;
      if (inputStrict && !cut.isValid({ strict: true })) continue;
      const focus = expandFocusBox(
        { min: [fbb.min.x, fbb.min.y, fbb.min.z], max: [fbb.max.x, fbb.max.y, fbb.max.z] },
        2.0,
      );
      let out = mergeSmoothSplits(cut, focus, 1e-4);
      if (inputStrict && !out.isValid({ strict: true })) out = cut;
      const drop = baseVol - out.volume;
      const maxDrop = (uMax - uMin) * (outMax - outMin) * (alongMax + 0.5) * 1.5;
      if (
        out.isValid() &&
        (!inputStrict || out.isValid({ strict: true })) &&
        [...out.solids()].length === baseSolids &&
        out.faces().length < baseFaces &&
        drop > 1e-4 &&
        drop < maxDrop
      ) {
        return out;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function healPlaneCylinderFilletFace(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  face: Face,
): SmlibPart | null {
  try {
    if (face.geomType !== 'cylinder') return null;
    const smoothFaces: Face[] = [];
    const endFaces: { face: Face; n: { x: number; y: number; z: number }; c: { x: number; y: number; z: number } }[] = [];
    for (const edge of face.edges()) {
      let conv = '';
      try {
        conv = edge.convexity;
      } catch {
        conv = '';
      }
      for (const adj of edge.faces()) {
        if (adj.equals(face)) continue;
        if (conv === 'smooth') {
          if (!smoothFaces.some((f) => f.equals(adj))) smoothFaces.push(adj);
        } else if (adj.isPlanar) {
          if (!endFaces.some((f) => f.face.equals(adj))) {
            endFaces.push({ face: adj, n: adj.normalAt(), c: adj.center() });
          }
        }
      }
    }
    if (smoothFaces.length !== 2) return null;
    const planeRail = smoothFaces.find((f) => f.isPlanar);
    const cylRail = smoothFaces.find((f) => f.geomType === 'cylinder');
    if (!planeRail || !cylRail) return null;

    const axF = face.axis;
    const axC = cylRail.axis;
    const dir = axF.direction;
    const axDot = dir.x * axC.direction.x + dir.y * axC.direction.y + dir.z * axC.direction.z;
    if (Math.abs(axDot) < 0.999) return null;

    const up = Math.abs(dir.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const ux = dir.y * up.z - dir.z * up.y;
    const uy = dir.z * up.x - dir.x * up.z;
    const uz = dir.x * up.y - dir.y * up.x;
    const uLen = Math.hypot(ux, uy, uz) || 1;
    const u = { x: ux / uLen, y: uy / uLen, z: uz / uLen };
    const v = {
      x: dir.y * u.z - dir.z * u.y,
      y: dir.z * u.x - dir.x * u.z,
      z: dir.x * u.y - dir.y * u.x,
    };

    const o0 = axC.origin;
    const to2 = (p: { x: number; y: number; z: number }): [number, number] => [
      (p.x - o0.x) * u.x + (p.y - o0.y) * u.y + (p.z - o0.z) * u.z,
      (p.x - o0.x) * v.x + (p.y - o0.y) * v.y + (p.z - o0.z) * v.z,
    ];
    const vecTo2 = (p: { x: number; y: number; z: number }): [number, number] => [
      p.x * u.x + p.y * u.y + p.z * u.z,
      p.x * v.x + p.y * v.y + p.z * v.z,
    ];

    const Rc = cylRail.radius;
    const Rf = face.radius;
    const fc3 = face.center();
    const fc2 = to2(fc3);
    const cf2 = to2(axF.origin);

    const nP3 = planeRail.normalAt(fc3);
    const nP2Raw = vecTo2(nP3);
    const nP2Len = Math.hypot(nP2Raw[0], nP2Raw[1]) || 1;
    const nP2: [number, number] = [nP2Raw[0] / nP2Len, nP2Raw[1] / nP2Len];
    const cP2 = to2(planeRail.center());
    const dP = cP2[0] * nP2[0] + cP2[1] * nP2[1];
    if (Math.abs(dP) >= Rc - 1e-5) return null;

    const q0: [number, number] = [nP2[0] * dP, nP2[1] * dP];
    const h = Math.sqrt(Math.max(0, Rc * Rc - dP * dP));
    const tau: [number, number] = [-nP2[1], nP2[0]];
    const i1: [number, number] = [q0[0] + tau[0] * h, q0[1] + tau[1] * h];
    const i2: [number, number] = [q0[0] - tau[0] * h, q0[1] - tau[1] * h];
    const V = Math.hypot(i1[0] - fc2[0], i1[1] - fc2[1]) <= Math.hypot(i2[0] - fc2[0], i2[1] - fc2[1]) ? i1 : i2;

    const distToPlane = dP - (cf2[0] * nP2[0] + cf2[1] * nP2[1]);
    const tPlane: [number, number] = [cf2[0] + nP2[0] * distToPlane, cf2[1] + nP2[1] * distToPlane];
    const cfLen = Math.hypot(cf2[0], cf2[1]);
    if (cfLen < 1e-6) return null;
    const uRad: [number, number] = [cf2[0] / cfLen, cf2[1] / cfLen];
    const cCand1: [number, number] = [uRad[0] * Rc, uRad[1] * Rc];
    const cCand2: [number, number] = [-uRad[0] * Rc, -uRad[1] * Rc];
    const tCyl =
      Math.abs(Math.hypot(cCand1[0] - cf2[0], cCand1[1] - cf2[1]) - Rf) <=
      Math.abs(Math.hypot(cCand2[0] - cf2[0], cCand2[1] - cf2[1]) - Rf)
        ? cCand1
        : cCand2;

    if (
      Math.abs(Math.hypot(tPlane[0] - cf2[0], tPlane[1] - cf2[1]) - Rf) > 0.05 ||
      Math.abs(Math.hypot(tCyl[0] - cf2[0], tCyl[1] - cf2[1]) - Rf) > 0.05
    ) {
      return null;
    }
    if (Math.hypot(V[0] - cf2[0], V[1] - cf2[1]) <= Rf + 1e-4) return null;

    // Arc midpoints: shorter arc on cylRail from V to tCyl, and fillet arc from tCyl to tPlane toward fc2.
    const cylMidRaw: [number, number] = [(V[0] + tCyl[0]) * 0.5, (V[1] + tCyl[1]) * 0.5];
    const cylMidLen = Math.hypot(cylMidRaw[0], cylMidRaw[1]);
    if (cylMidLen < 1e-6) return null;
    const cylMid: [number, number] = [(cylMidRaw[0] / cylMidLen) * Rc, (cylMidRaw[1] / cylMidLen) * Rc];

    const fMidRaw: [number, number] = [fc2[0] - cf2[0], fc2[1] - cf2[1]];
    const fMidLen = Math.hypot(fMidRaw[0], fMidRaw[1]);
    if (fMidLen < 1e-6) return null;
    const fMidDir: [number, number] = [fMidRaw[0] / fMidLen, fMidRaw[1] / fMidLen];

    let minD = Infinity;
    let maxD = -Infinity;
    for (const vert of face.vertices()) {
      const p = vert.point;
      const d = (p.x - o0.x) * dir.x + (p.y - o0.y) * dir.y + (p.z - o0.z) * dir.z;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
    if (!Number.isFinite(minD) || !Number.isFinite(maxD) || maxD - minD < 1e-4) return null;

    const hasSlantedEnd = endFaces.some(
      (ef) => Math.abs(ef.n.x * dir.x + ef.n.y * dir.y + ef.n.z * dir.z) < 0.999,
    );
    const pad = hasSlantedEnd && endFaces.length >= 2 ? 0.5 : 0;
    const spanD = maxD - minD + pad * 2;
    const origin: [number, number, number] = [
      o0.x + dir.x * (minD - pad),
      o0.y + dir.y * (minD - pad),
      o0.z + dir.z * (minD - pad),
    ];

    const eps = Math.min(0.02, Rf * 0.05);
    const tCyl3: [number, number, number] = [
      o0.x + u.x * tCyl[0] + v.x * tCyl[1] + dir.x * ((minD + maxD) * 0.5),
      o0.y + u.y * tCyl[0] + v.y * tCyl[1] + dir.y * ((minD + maxD) * 0.5),
      o0.z + u.z * tCyl[0] + v.z * tCyl[1] + dir.z * ((minD + maxD) * 0.5),
    ];
    const nCyl2Raw = vecTo2(cylRail.normalAt(tCyl3));
    const nCylOutDot = nCyl2Raw[0] * tCyl[0] + nCyl2Raw[1] * tCyl[1];
    const nCylSign = nCylOutDot >= 0 ? 1 : -1;
    const tCylDir: [number, number] = [(tCyl[0] / Rc) * nCylSign, (tCyl[1] / Rc) * nCylSign];

    const tPlaneIn: [number, number] = [tPlane[0] - nP2[0] * eps, tPlane[1] - nP2[1] * eps];
    const tCylIn: [number, number] = [tCyl[0] - tCylDir[0] * eps, tCyl[1] - tCylDir[1] * eps];
    const fMidIn: [number, number] = [cf2[0] + fMidDir[0] * Math.max(1e-4, Rf - eps), cf2[1] + fMidDir[1] * Math.max(1e-4, Rf - eps)];

    const plane = new smlib.Plane(origin, [u.x, u.y, u.z], [dir.x, dir.y, dir.z]);
    const wire = new smlib.Wire([
      smlib.Line([tPlane[0], tPlane[1], 0], [V[0], V[1], 0]),
      smlib.ThreePointArc([V[0], V[1], 0], [cylMid[0], cylMid[1], 0], [tCyl[0], tCyl[1], 0]),
      smlib.Line([tCyl[0], tCyl[1], 0], [tCylIn[0], tCylIn[1], 0]),
      smlib.ThreePointArc([tCylIn[0], tCylIn[1], 0], [fMidIn[0], fMidIn[1], 0], [tPlaneIn[0], tPlaneIn[1], 0]),
      smlib.Line([tPlaneIn[0], tPlaneIn[1], 0], [tPlane[0], tPlane[1], 0]),
    ]);
    let wedge = wire.toSketch().on(plane).extrude(spanD);

    if (pad > 0) {
      const planeOrigin = (n: { x: number; y: number; z: number }) => {
        const ref = Math.abs(n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
        const px = n.y * ref.z - n.z * ref.y;
        const py = n.z * ref.x - n.x * ref.z;
        const pz = n.x * ref.y - n.y * ref.x;
        const pLen = Math.hypot(px, py, pz) || 1;
        return [px / pLen, py / pLen, pz / pLen] as [number, number, number];
      };
      for (const ef of endFaces) {
        const planeE = new smlib.Plane([ef.c.x, ef.c.y, ef.c.z], planeOrigin(ef.n), [ef.n.x, ef.n.y, ef.n.z]);
        wedge = wedge.split(planeE, 'below');
      }
    }
    if ([...wedge.faces()].length === 0 || wedge.volume <= 1e-6) return null;

    const healed = mergeSmoothSplits(solid.fuse(wedge));
    if ([...healed.faces()].length === 0 || !healed.isValid()) return null;
    if (!(healed.volume > solid.volume + 1e-6)) return null;
    return healed;
  } catch {
    return null;
  }
}

function filletFaces(part: SmlibPart): Face[] {
  try {
    return [...part.faces().fillets()];
  } catch {
    return [];
  }
}

/** The radius a click on this face snaps to, when the face is a fillet round. */
export function filletFaceRadius(face: { filletRadius?: number } | null | undefined): number | null {
  const radius = face?.filletRadius;
  if (typeof radius !== 'number' || !(radius > 0)) return null;
  return radius;
}

/** Seams stay hidden. An edge between two faces of one flat plane stays hidden. Outlines of curved faces are drawn, including where a blend meets a flat face. Other smooth edges stay hidden. */
export function drawnModelEdge(edge: { isSeam?: boolean; isSmooth?: boolean; isFilletTangent?: boolean; boundsCurve?: boolean; splitsCoplanar?: boolean }): boolean {
  if (edge.isSeam || edge.splitsCoplanar) return false;
  if (edge.isSmooth && !edge.isFilletTangent && !edge.boundsCurve) return false;
  return true;
}

/** True when every face on the edge lies on one plane or one smooth coaxial cylinder, so the edge is not a corner. */
function isFacePlanarFast(
  face: Face,
  options?: { skipNurbsPlanarCheck?: boolean; planarCache?: Map<number, boolean> },
): boolean {
  let gt: string | undefined;
  try {
    gt = face.geomType;
  } catch {
    gt = undefined;
  }
  if (gt === 'plane') return true;
  if (gt === 'cylinder' || gt === 'cone' || gt === 'sphere' || gt === 'torus') return false;
  if (options?.skipNurbsPlanarCheck) return false;
  const fid = (face as unknown as { _h?: { id?: number } })._h?.id;
  if (typeof fid === 'number' && options?.planarCache?.has(fid)) {
    return options.planarCache.get(fid)!;
  }
  const planar = Boolean(face.isPlanar);
  if (typeof fid === 'number' && options?.planarCache) {
    options.planarCache.set(fid, planar);
  }
  return planar;
}

function cachedFaceNormal(
  face: Face,
  normalCache?: Map<number, { x: number; y: number; z: number }>,
): { x: number; y: number; z: number } {
  const fid = (face as unknown as { _h?: { id?: number } })._h?.id;
  if (typeof fid === 'number' && normalCache?.has(fid)) {
    return normalCache.get(fid)!;
  }
  const n = face.normalAt();
  if (typeof fid === 'number' && normalCache) {
    normalCache.set(fid, n);
  }
  return n;
}

function splitsCoplanarFromFaces(
  adjFaces: Face[],
  options?: {
    skipNurbsPlanarCheck?: boolean;
    planarCache?: Map<number, boolean>;
    normalCache?: Map<number, { x: number; y: number; z: number }>;
  },
): boolean {
  try {
    if (adjFaces.length >= 2 && adjFaces.every((face) => face.geomType === 'cylinder')) {
      const ax0 = adjFaces[0].axis;
      const r0 = adjFaces[0].radius;
      if (r0 > 1e-6) {
        let sameAxis = true;
        for (let i = 1; i < adjFaces.length; i += 1) {
          const face = adjFaces[i]!;
          if (Math.abs(face.radius - r0) > 1e-3) { sameAxis = false; break; }
          const ax = face.axis;
          const dot = Math.abs(ax0.direction.x * ax.direction.x + ax0.direction.y * ax.direction.y + ax0.direction.z * ax.direction.z);
          if (dot < 0.999) { sameAxis = false; break; }
          const wx = ax.origin.x - ax0.origin.x;
          const wy = ax.origin.y - ax0.origin.y;
          const wz = ax.origin.z - ax0.origin.z;
          const cx = wy * ax0.direction.z - wz * ax0.direction.y;
          const cy = wz * ax0.direction.x - wx * ax0.direction.z;
          const cz = wx * ax0.direction.y - wy * ax0.direction.x;
          if (Math.hypot(cx, cy, cz) > 0.05) { sameAxis = false; break; }
        }
        if (sameAxis) {
          const radialSign = (pt: { x: number; y: number; z: number }, n: { x: number; y: number; z: number }, ax: typeof ax0) => {
            const dx = pt.x - ax.origin.x;
            const dy = pt.y - ax.origin.y;
            const dz = pt.z - ax.origin.z;
            const proj = dx * ax.direction.x + dy * ax.direction.y + dz * ax.direction.z;
            return (dx - proj * ax.direction.x) * n.x + (dy - proj * ax.direction.y) * n.y + (dz - proj * ax.direction.z) * n.z >= 0 ? 1 : -1;
          };
          const p0 = adjFaces[0].interiorPoint();
          const sign0 = radialSign(p0, adjFaces[0].normalAt(p0), ax0);
          let sameSign = true;
          for (let i = 1; i < adjFaces.length; i += 1) {
            const face = adjFaces[i]!;
            const p = face.interiorPoint();
            if (radialSign(p, face.normalAt(p), face.axis) !== sign0) { sameSign = false; break; }
          }
          if (sameSign) return true;
        }
      }
    }

    const faces = adjFaces.filter((face) => isFacePlanarFast(face, options));
    if (faces.length < 2) return false;
    const normal = cachedFaceNormal(faces[0], options?.normalCache);
    let allAnalyticPlanes = faces[0].geomType === 'plane';
    for (let i = 1; i < faces.length; i += 1) {
      const face = faces[i]!;
      if (face.geomType !== 'plane') allAnalyticPlanes = false;
      const on = cachedFaceNormal(face, options?.normalCache);
      if (normal.x * on.x + normal.y * on.y + normal.z * on.z < 0.999) return false;
    }
    // Two analytic planar faces sharing an edge with the same unit normal are mathematically
    // guaranteed to lie on the exact same plane — skip expensive `face.interiorPoint()` checks.
    if (allAnalyticPlanes) return true;

    let origin: { x: number; y: number; z: number } | null = null;
    for (let i = 1; i < faces.length; i += 1) {
      if (!origin) origin = facePoint(faces[0]);
      const point = facePoint(faces[i]!);
      const gap = (point.x - origin.x) * normal.x + (point.y - origin.y) * normal.y + (point.z - origin.z) * normal.z;
      if (Math.abs(gap) > 0.05) return false;
    }
    return true;
  } catch {
    return false;
  }
}

const EDGE_ANGLE_RAD = (6 * Math.PI) / 180;
const EDGE_MIN_CURVED_STEPS = 4;
const EDGE_MAX_CURVED_STEPS = 512;

function vecAngle(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): number {
  const la = Math.hypot(a.x, a.y, a.z);
  const lb = Math.hypot(b.x, b.y, b.z);
  if (la < 1e-12 || lb < 1e-12) return 0;
  const dot = Math.max(-1, Math.min(1, (a.x * b.x + a.y * b.y + a.z * b.z) / (la * lb)));
  return Math.acos(dot);
}

function sampleEdgeUniform(edge: Edge, steps: number): Float32Array {
  const pts = new Float32Array((steps + 1) * 3);
  for (let i = 0; i <= steps; i += 1) {
    const p = edge.pointAt(i / steps);
    pts[i * 3] = p.x;
    pts[i * 3 + 1] = p.y;
    pts[i * 3 + 2] = p.z;
  }
  return pts;
}

interface EdgeNurbsData {
  degree: number;
  knots: number[];
  points: { x: number; y: number; z: number }[];
  weights: number[] | null;
}

/**
 * Evaluate a rational B-spline curve at knot parameter u using De Boor's algorithm.
 * Pure JS evaluation avoids smlibwasm's `curve_parameter_at_length` arc-length
 * integration (~350-410ms per call on tight/complex BSpline fillet edges).
 */
function evaluateNurbsPoint(nurbs: EdgeNurbsData, uParam: number): { x: number; y: number; z: number } {
  const { degree: p, knots, points, weights } = nurbs;
  const n = points.length - 1;
  const uMin = knots[p]!;
  const uMax = knots[n + 1]!;
  const u = Math.min(Math.max(uParam, uMin), uMax);

  let span = p;
  if (u >= uMax) {
    span = n;
    while (span > p && knots[span]! === knots[span + 1]!) span -= 1;
  } else {
    let lo = p;
    let hi = n + 1;
    let mid = (lo + hi) >> 1;
    while (u < knots[mid]! || u >= knots[mid + 1]!) {
      if (u < knots[mid]!) hi = mid;
      else lo = mid;
      mid = (lo + hi) >> 1;
      if (hi - lo <= 1) {
        mid = lo;
        break;
      }
    }
    span = mid;
  }

  const dx: number[] = new Array(p + 1);
  const dy: number[] = new Array(p + 1);
  const dz: number[] = new Array(p + 1);
  const dw: number[] = new Array(p + 1);
  for (let j = 0; j <= p; j += 1) {
    const idx = span - p + j;
    const pt = points[idx]!;
    const w = weights ? weights[idx]! : 1;
    dx[j] = pt.x * w;
    dy[j] = pt.y * w;
    dz[j] = pt.z * w;
    dw[j] = w;
  }
  for (let r = 1; r <= p; r += 1) {
    for (let j = p; j >= r; j -= 1) {
      const kLeft = knots[j + span - p]!;
      const kRight = knots[j + 1 + span - r]!;
      const denom = kRight - kLeft;
      const alpha = denom > 1e-15 ? (u - kLeft) / denom : 0;
      const oneMinus = 1 - alpha;
      dx[j] = oneMinus * dx[j - 1]! + alpha * dx[j]!;
      dy[j] = oneMinus * dy[j - 1]! + alpha * dy[j]!;
      dz[j] = oneMinus * dz[j - 1]! + alpha * dz[j]!;
      dw[j] = oneMinus * dw[j - 1]! + alpha * dw[j]!;
    }
  }
  const wOut = dw[p]!;
  if (Math.abs(wOut) < 1e-15) {
    return { x: dx[p]!, y: dy[p]!, z: dz[p]! };
  }
  return { x: dx[p]! / wOut, y: dy[p]! / wOut, z: dz[p]! / wOut };
}

function edgeNurbsData(edge: Edge): EdgeNurbsData | null {
  try {
    const maybeNurbs = (edge as unknown as { nurbs?: () => EdgeNurbsData }).nurbs?.();
    if (
      !maybeNurbs ||
      !Array.isArray(maybeNurbs.points) ||
      maybeNurbs.points.length < 2 ||
      !Array.isArray(maybeNurbs.knots) ||
      maybeNurbs.knots.length < maybeNurbs.points.length + maybeNurbs.degree + 1
    ) {
      return null;
    }
    return maybeNurbs;
  } catch {
    return null;
  }
}

function nurbsArcLength(nurbs: EdgeNurbsData, geomType: string, radius?: number): number {
  const u0 = nurbs.knots[nurbs.degree]!;
  const u1 = nurbs.knots[nurbs.points.length]!;
  const STEPS = 16;
  let prev = evaluateNurbsPoint(nurbs, u0);
  let total = 0;
  const useExactCircle = geomType === 'circle' && radius !== undefined && Number.isFinite(radius) && radius > 1e-9;
  for (let i = 1; i <= STEPS; i += 1) {
    const u = u0 + (u1 - u0) * (i / STEPS);
    const cur = evaluateNurbsPoint(nurbs, u);
    const chord = Math.hypot(cur.x - prev.x, cur.y - prev.y, cur.z - prev.z);
    if (useExactCircle) {
      total += 2 * radius! * Math.asin(Math.min(1, chord / (2 * radius!)));
    } else {
      total += chord;
    }
    prev = cur;
  }
  return total;
}

/**
 * Fast arc-length computation avoiding SMLib's `curve_length` integrator, which can
 * take ~500 ms on sub-micron circular arcs produced by rolling-ball Booleans.
 */
function edgeLengthFast(edge: Edge): number {
  let gt: string;
  try {
    gt = edge.geomType;
  } catch {
    return edge.length;
  }
  if (gt === 'line') {
    const s = edge.start;
    const e = edge.end;
    return Math.hypot(e.x - s.x, e.y - s.y, e.z - s.z);
  }
  if (gt === 'circle' || gt === 'bspline') {
    const nurbs = edgeNurbsData(edge);
    if (nurbs) {
      try {
        const r = gt === 'circle' ? edge.radius : undefined;
        const len = nurbsArcLength(nurbs, gt, r);
        if (Number.isFinite(len)) return len;
      } catch {
        // Fall through to bbox/WASM fallback.
      }
    }
  }
  try {
    const bb = edge.bbox();
    const diag = Math.hypot(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z);
    if (diag < 1e-4) return diag;
  } catch {
    // Fall through to WASM length.
  }
  return edge.length;
}

function trySampleCircleNurbs(
  edge: Edge,
  start: { x: number; y: number; z: number },
  end: { x: number; y: number; z: number },
  angleRad = EDGE_ANGLE_RAD,
  maxSteps = EDGE_MAX_CURVED_STEPS,
): Float32Array | null {
  const nurbs = edgeNurbsData(edge);
  if (!nurbs) return null;
  let r: number;
  try {
    r = edge.radius;
  } catch {
    return null;
  }
  if (!Number.isFinite(r) || r <= 1e-9) return null;
  const len = nurbsArcLength(nurbs, 'circle', r);
  if (!Number.isFinite(len) || len <= 1e-9) return null;
  if (len < 1e-3) {
    return new Float32Array([start.x, start.y, start.z, end.x, end.y, end.z]);
  }
  const sweep = len / r;
  const steps = Math.max(
    EDGE_MIN_CURVED_STEPS,
    Math.min(maxSteps, Math.ceil(sweep / angleRad)),
  );
  const p0 = evaluateNurbsPoint(nurbs, nurbs.knots[nurbs.degree]!);
  const pLast = evaluateNurbsPoint(nurbs, nurbs.knots[nurbs.points.length]!);
  const dStart0 = Math.hypot(p0.x - start.x, p0.y - start.y, p0.z - start.z);
  const dStart1 = Math.hypot(pLast.x - start.x, pLast.y - start.y, pLast.z - start.z);
  const reversed = dStart1 < dStart0;
  const uStart = reversed ? nurbs.knots[nurbs.points.length]! : nurbs.knots[nurbs.degree]!;
  const uEnd = reversed ? nurbs.knots[nurbs.degree]! : nurbs.knots[nurbs.points.length]!;

  const pts = new Float32Array((steps + 1) * 3);
  pts[0] = start.x;
  pts[1] = start.y;
  pts[2] = start.z;
  for (let i = 1; i < steps; i += 1) {
    const u = uStart + (uEnd - uStart) * (i / steps);
    const p = evaluateNurbsPoint(nurbs, u);
    pts[i * 3] = p.x;
    pts[i * 3 + 1] = p.y;
    pts[i * 3 + 2] = p.z;
  }
  pts[steps * 3] = end.x;
  pts[steps * 3 + 1] = end.y;
  pts[steps * 3 + 2] = end.z;
  return pts;
}

/**
 * Breadth-first adaptive curve refinement: refines all segments exceeding `angleRad`
 * level-by-level so a full 360° B-spline curve never burns its entire vertex budget
 * on the first half and leaves the second half with coarse chords that clip into faces.
 */
function refineCurveBreadthFirst(
  tsInit: number[],
  psInit: { x: number; y: number; z: number }[],
  evalAt: (t: number) => { x: number; y: number; z: number },
  angleRad: number,
  maxSteps: number,
  maxDepth: number,
): Float32Array {
  let ts = tsInit;
  let ps = psInit;
  // For a circular arc spanning chord angle Δθ, the turn between its two half-chords is Δθ/2.
  const halfAngleTol = Math.max(1e-3, angleRad * 0.5);
  for (let depth = 0; depth < maxDepth; depth += 1) {
    const segCount = ts.length - 1;
    if (segCount >= maxSteps) break;
    const mids: Array<{ idx: number; tm: number; pm: { x: number; y: number; z: number }; turn: number }> = [];
    for (let i = 0; i < segCount; i += 1) {
      const pa = ps[i]!;
      const pb = ps[i + 1]!;
      const tm = 0.5 * (ts[i]! + ts[i + 1]!);
      const pm = evalAt(tm);
      const d1 = { x: pm.x - pa.x, y: pm.y - pa.y, z: pm.z - pa.z };
      const d2 = { x: pb.x - pm.x, y: pb.y - pm.y, z: pb.z - pm.z };
      const turn = vecAngle(d1, d2);
      if (turn > halfAngleTol) {
        mids.push({ idx: i, tm, pm, turn });
      }
    }
    if (mids.length === 0) break;
    const budget = maxSteps - segCount;
    let chosen = mids;
    if (mids.length > budget) {
      chosen = mids
        .slice()
        .sort((a, b) => b.turn - a.turn)
        .slice(0, budget)
        .sort((a, b) => a.idx - b.idx);
    }
    const nextTs: number[] = [ts[0]!];
    const nextPs: { x: number; y: number; z: number }[] = [ps[0]!];
    let cPtr = 0;
    for (let i = 0; i < segCount; i += 1) {
      if (cPtr < chosen.length && chosen[cPtr]!.idx === i) {
        nextTs.push(chosen[cPtr]!.tm);
        nextPs.push(chosen[cPtr]!.pm);
        cPtr += 1;
      }
      nextTs.push(ts[i + 1]!);
      nextPs.push(ps[i + 1]!);
    }
    ts = nextTs;
    ps = nextPs;
  }
  const out = new Float32Array(ps.length * 3);
  for (let i = 0; i < ps.length; i += 1) {
    out[i * 3] = ps[i]!.x;
    out[i * 3 + 1] = ps[i]!.y;
    out[i * 3 + 2] = ps[i]!.z;
  }
  return out;
}

function trySampleBsplineNurbs(
  edge: Edge,
  start: { x: number; y: number; z: number },
  end: { x: number; y: number; z: number },
  angleRad = EDGE_ANGLE_RAD,
  maxSteps = EDGE_MAX_CURVED_STEPS,
  maxDepth = 5,
): Float32Array | null {
  const nurbs = edgeNurbsData(edge);
  if (!nurbs) return null;

  const p0 = evaluateNurbsPoint(nurbs, nurbs.knots[nurbs.degree]!);
  const pLast = evaluateNurbsPoint(nurbs, nurbs.knots[nurbs.points.length]!);
  const dStart0 = Math.hypot(p0.x - start.x, p0.y - start.y, p0.z - start.z);
  const dStart1 = Math.hypot(pLast.x - start.x, pLast.y - start.y, pLast.z - start.z);
  const reversed = dStart1 < dStart0;
  const uStart = reversed ? nurbs.knots[nurbs.points.length]! : nurbs.knots[nurbs.degree]!;
  const uEnd = reversed ? nurbs.knots[nurbs.degree]! : nurbs.knots[nurbs.points.length]!;

  const len = nurbsArcLength(nurbs, 'bspline');
  const chord = { x: end.x - start.x, y: end.y - start.y, z: end.z - start.z };
  const chordLen = Math.hypot(chord.x, chord.y, chord.z);
  const INITIAL_STEPS = 8;
  const ts: number[] = [];
  const ps: { x: number; y: number; z: number }[] = [];
  for (let i = 0; i <= INITIAL_STEPS; i += 1) {
    const f = i / INITIAL_STEPS;
    const u = uStart + (uEnd - uStart) * f;
    ts.push(u);
    ps.push(i === 0 ? start : i === INITIAL_STEPS ? end : evaluateNurbsPoint(nurbs, u));
  }

  if (chordLen > 1e-9 && Math.abs(len - chordLen) <= 1e-4 * Math.max(1, chordLen)) {
    const dir = { x: chord.x / chordLen, y: chord.y / chordLen, z: chord.z / chordLen };
    let straight = true;
    for (let i = 1; i < ps.length - 1; i += 1) {
      const dx = ps[i]!.x - start.x;
      const dy = ps[i]!.y - start.y;
      const dz = ps[i]!.z - start.z;
      const proj = dx * dir.x + dy * dir.y + dz * dir.z;
      const perpSq = Math.max(0, dx * dx + dy * dy + dz * dz - proj * proj);
      if (perpSq > (1e-4 * Math.max(1, chordLen)) ** 2) {
        straight = false;
        break;
      }
    }
    if (straight) {
      return new Float32Array([start.x, start.y, start.z, end.x, end.y, end.z]);
    }
  }

  return refineCurveBreadthFirst(ts, ps, (u) => evaluateNurbsPoint(nurbs, u), angleRad, maxSteps, maxDepth);
}

function sampleEdgeByAngle(
  edge: Edge,
  start: { x: number; y: number; z: number },
  end: { x: number; y: number; z: number },
  angleRad = EDGE_ANGLE_RAD,
  maxSteps = EDGE_MAX_CURVED_STEPS,
  maxDepth = 5,
): Float32Array {
  const INITIAL_STEPS = 8;
  const len = edge.length;
  const ts: number[] = [];
  const ps: { x: number; y: number; z: number }[] = [];

  for (let i = 0; i <= INITIAL_STEPS; i += 1) {
    const t = i / INITIAL_STEPS;
    ts.push(t);
    ps.push(i === 0 ? start : i === INITIAL_STEPS ? end : edge.pointAt(t));
  }

  // Straight splines/curves (such as chamfer or projected straight edges) stay 2 points.
  const chord = { x: end.x - start.x, y: end.y - start.y, z: end.z - start.z };
  const chordLen = Math.hypot(chord.x, chord.y, chord.z);
  if (chordLen > 1e-9 && Math.abs(len - chordLen) <= 1e-4 * Math.max(1, chordLen)) {
    const dir = { x: chord.x / chordLen, y: chord.y / chordLen, z: chord.z / chordLen };
    let straight = true;
    for (let i = 1; i < ps.length - 1; i += 1) {
      const dx = ps[i].x - start.x;
      const dy = ps[i].y - start.y;
      const dz = ps[i].z - start.z;
      const proj = dx * dir.x + dy * dir.y + dz * dir.z;
      const perpSq = Math.max(0, dx * dx + dy * dy + dz * dz - proj * proj);
      if (perpSq > (1e-4 * Math.max(1, chordLen)) ** 2) {
        straight = false;
        break;
      }
    }
    if (straight) {
      return new Float32Array([start.x, start.y, start.z, end.x, end.y, end.z]);
    }
  }

  return refineCurveBreadthFirst(ts, ps, (t) => edge.pointAt(t), angleRad, maxSteps, maxDepth);
}

function sampleEdge(
  edge: Edge,
  angleRad = EDGE_ANGLE_RAD,
  maxSteps = EDGE_MAX_CURVED_STEPS,
  maxDepth = 5,
): Float32Array {
  const start = edge.start;
  const end = edge.end;
  if (edge.geomType === 'line') {
    return new Float32Array([start.x, start.y, start.z, end.x, end.y, end.z]);
  }
  try {
    if (edge.geomType === 'circle') {
      const fastCircle = trySampleCircleNurbs(edge, start, end, angleRad, maxSteps);
      if (fastCircle) return fastCircle;
      const r = edge.radius;
      const len = edgeLengthFast(edge);
      if (Number.isFinite(r) && r > 1e-9 && Number.isFinite(len) && len > 1e-9) {
        if (len < 1e-3) {
          return new Float32Array([start.x, start.y, start.z, end.x, end.y, end.z]);
        }
        const sweep = len / r;
        const steps = Math.max(
          EDGE_MIN_CURVED_STEPS,
          Math.min(maxSteps, Math.ceil(sweep / angleRad)),
        );
        return sampleEdgeUniform(edge, steps);
      }
    }
    if (edge.geomType === 'bspline') {
      // Multi-turn helical thread crests/roots can be several meters long; lift the cap
      // for long splines so chords never sag inside the curved wall and render as dashes.
      const len = edgeLengthFast(edge);
      const isLongHelix = Number.isFinite(len) && len > 250;
      const effMaxSteps = isLongHelix ? Math.max(maxSteps, 2048) : maxSteps;
      const effMaxDepth = isLongHelix ? Math.max(maxDepth, 7) : maxDepth;
      const fastNurbs = trySampleBsplineNurbs(edge, start, end, angleRad, effMaxSteps, effMaxDepth);
      if (fastNurbs) return fastNurbs;
      if (isLongHelix) return sampleEdgeByAngle(edge, start, end, angleRad, effMaxSteps, effMaxDepth);
    }
    return sampleEdgeByAngle(edge, start, end, angleRad, maxSteps, maxDepth);
  } catch {
    try {
      return sampleEdgeUniform(edge, edge.isClosed ? 60 : 32);
    } catch {
      return new Float32Array([start.x, start.y, start.z, end.x, end.y, end.z]);
    }
  }
}

function ringArea2d(ring: [number, number][]): number {
  let twice = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    twice += x0 * y1 - x1 * y0;
  }
  return Math.abs(twice) * 0.5;
}

function inRing(point: [number, number], ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if (yi > point[1] !== yj > point[1] && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi + 0) + xi) inside = !inside;
  }
  return inside;
}

/** Neighbour faces that touch this face's outer boundary (not its holes). */
function facesAlongOuterLoop(face: Face): Face[] {
  const outer = face.wires()[0];
  if (!outer) return [];
  const samples = Array.from({ length: 17 }, (_, i) => outer.pointAt(i / 16));
  const out: Face[] = [];
  for (const neighbor of face.neighbors()) {
    const touches = samples.some((point) => {
      try {
        return neighbor.distanceTo(point) < 1e-6;
      } catch {
        return false;
      }
    });
    if (touches && !out.includes(neighbor)) out.push(neighbor);
  }
  return out;
}

function samePoint(center: { x: number; y: number; z: number }, at: [number, number, number]) {
  return Math.abs(center.x - at[0]) < 1e-4 && Math.abs(center.y - at[1]) < 1e-4 && Math.abs(center.z - at[2]) < 1e-4;
}

/**
 * Name faces this feature created.
 * A shell keeps the outer name and stamps it on the inner wall too.
 * The copy, and any face the kernel left blank, belongs to this feature.
 */
function nameOwnedFaces(part: SmlibPart, featureId: string, role: string): SmlibPart {
  const seen = new Set<string>();
  const centers: [number, number, number][] = [];
  for (const face of part.faces()) {
    const name = face.name ?? '';
    if (name && !seen.has(name)) {
      seen.add(name);
      continue;
    }
    const center = face.center();
    centers.push([center.x, center.y, center.z]);
  }
  centers.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  let next = part;
  centers.forEach((at, index) => {
    const live = [...next.faces()].find((face) => {
      if (!samePoint(face.center(), at)) return false;
      const name = face.name ?? '';
      if (!name) return true;
      if (name.startsWith(`${featureId}/`)) return false;
      let count = 0;
      for (const other of next.faces()) {
        if (other.name === name) count += 1;
      }
      return count > 1;
    });
    if (!live) return;
    next = next.named(makeFaceName(featureId, `${role}.${index}`), { faces: [live] });
  });
  return next;
}

/**
 * A drill primitive points down −Z and enters at the origin.
 * Turn −Z onto `inward`, then move the entry to `origin`.
 */
function unitInward(inwardRaw: [number, number, number]): [number, number, number] {
  const len = Math.hypot(inwardRaw[0], inwardRaw[1], inwardRaw[2]);
  if (len < 1e-12) throw new Error('Hole direction is zero.');
  return [inwardRaw[0] / len, inwardRaw[1] / len, inwardRaw[2] / len];
}

function placeDrill(
  smlib: typeof import('@classcad/smlibwasm'),
  tool: SmlibPart,
  origin: [number, number, number],
  inwardRaw: [number, number, number],
): SmlibPart {
  const inward = unitInward(inwardRaw);
  const dot = -inward[2];
  let placed = tool;
  if (dot < 0.999999) {
    const axis: [number, number, number] = dot < -0.999999 ? [1, 0, 0] : [inward[1], -inward[0], 0];
    const angle = dot < -0.999999 ? 180 : (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
    placed = placed.rotate(new smlib.Axis([0, 0, 0], axis), angle);
  }
  return placed.translate(origin[0], origin[1], origin[2]);
}

export function circumcircle(
  a: [number, number],
  b: [number, number],
  c: [number, number],
): { center: [number, number]; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-7) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  const r = Math.hypot(a[0] - ux, a[1] - uy);
  return { center: [ux, uy], r };
}

export function hasArcsOrCircle(uv: [number, number][]): boolean {
  if (detectCircle(uv) != null) return true;
  const N = uv.length;
  if (N < 4) return false;
  for (let i = 0; i < N; i++) {
    const p0 = uv[i];
    const p1 = uv[(i + 1) % N];
    const p2 = uv[(i + 2) % N];
    const p3 = uv[(i + 3) % N];
    const seg1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const seg2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const seg3 = Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
    const c1 = circumcircle(p0, p1, p2);
    const c2 = circumcircle(p1, p2, p3);
    if (
      c1 && c2 &&
      c1.r >= 0.2 && c1.r <= 1e5 &&
      seg1 <= 0.45 * c1.r && seg2 <= 0.45 * c1.r && seg3 <= 0.45 * c2.r &&
      Math.abs(c1.r - c2.r) <= Math.max(0.05 * c1.r, 0.1) &&
      Math.hypot(c1.center[0] - c2.center[0], c1.center[1] - c2.center[1]) <= Math.max(0.05 * c1.r, 0.1) &&
      Math.abs(seg1 - seg2) <= Math.max(0.35 * seg1, 0.1) &&
      Math.abs(seg2 - seg3) <= Math.max(0.35 * seg2, 0.1)
    ) {
      return true;
    }
  }
  return false;
}

export function loopToEdges(
  smlib: typeof import('@classcad/smlibwasm'),
  uv: [number, number][],
): Edge[] | null {
  const { Line, ThreePointArc } = smlib;
  const N = uv.length;
  if (N < 4) return null;

  let startOffset = 0;
  for (let k = 0; k < N; k++) {
    const pPrev = uv[(k - 1 + N) % N];
    const p0 = uv[k];
    const p1 = uv[(k + 1) % N];
    const p2 = uv[(k + 2) % N];
    const p3 = uv[(k + 3) % N];
    const c1 = circumcircle(p0, p1, p2);
    const c2 = circumcircle(p1, p2, p3);
    if (!c1 || !c2 || Math.abs(c1.r - c2.r) > 0.05 * c1.r || Math.hypot(c1.center[0] - c2.center[0], c1.center[1] - c2.center[1]) > 0.05 * c1.r) {
      // If pPrev..p2 are genuinely on the same arc (not a long straight wall flanked by
      // two symmetric corner arcs forming giant matching circumcircles) and p3 broke off,
      // start at corner p2 (not p1) so we don't strand the final chord of the arc at ordered[0].
      const cPrev = circumcircle(pPrev, p0, p1);
      const prevOnC1 =
        cPrev && c1 &&
        Math.abs(cPrev.r - c1.r) <= 0.05 * c1.r &&
        Math.hypot(cPrev.center[0] - c1.center[0], cPrev.center[1] - c1.center[1]) <= 0.05 * c1.r;
      startOffset = prevOnC1 ? (k + 2) % N : (k + 1) % N;
      break;
    }
  }

  const ordered: [number, number][] = [];
  for (let k = 0; k < N; k++) {
    ordered.push(uv[(startOffset + k) % N]);
  }

  const edges: Edge[] = [];
  const edgeSingleChordStart: number[] = [];
  let i = 0;
  let hasArcs = false;
  let firstArcInfo: { endIndex: number; circle: { center: [number, number]; r: number }; chordLen: number } | null = null;

  while (i < N) {
    let foundArc = false;
    if (i + 4 <= N) {
      const p0 = ordered[i];
      const p1 = ordered[i + 1];
      const p2 = ordered[i + 2];
      const p3 = ordered[i + 3];
      const seg1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const seg2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      const seg3 = Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
      const c1 = circumcircle(p0, p1, p2);
      const c2 = circumcircle(p1, p2, p3);
      if (
        c1 && c2 &&
        c1.r >= 0.2 && c1.r <= 1e5 &&
        seg1 <= 0.45 * c1.r && seg2 <= 0.45 * c1.r && seg3 <= 0.45 * c2.r &&
        Math.abs(c1.r - c2.r) <= Math.max(0.05 * c1.r, 0.1) &&
        Math.hypot(c1.center[0] - c2.center[0], c1.center[1] - c2.center[1]) <= Math.max(0.05 * c1.r, 0.1) &&
        Math.abs(seg1 - seg2) <= Math.max(0.35 * seg1, 0.1) &&
        Math.abs(seg2 - seg3) <= Math.max(0.35 * seg2, 0.1)
      ) {
        const circle = c1;
        const crossAt = (fromPt: [number, number], toPt: [number, number]): number =>
          (fromPt[0] - circle.center[0]) * (toPt[1] - fromPt[1]) -
          (fromPt[1] - circle.center[1]) * (toPt[0] - fromPt[0]);
        const c12 = crossAt(p1, p2);
        const arcSign = c12 > 0 ? 1 : c12 < 0 ? -1 : 0;
        const followsCircleTangent = (fromPt: [number, number], toPt: [number, number], segLen: number): boolean =>
          arcSign !== 0 && crossAt(fromPt, toPt) * arcSign >= 0.5 * circle.r * segLen;
        const curvesAlongCircle = (fromPt: [number, number], toPt: [number, number]): boolean => {
          const dx = toPt[0] - fromPt[0];
          const dy = toPt[1] - fromPt[1];
          const seg = Math.hypot(dx, dy);
          if (seg <= 1e-4) return false;
          const expectedDrop = (seg * seg) / (2 * circle.r);
          const actualDrop =
            ((circle.center[0] - fromPt[0]) * dx + (circle.center[1] - fromPt[1]) * dy) / circle.r;
          return actualDrop >= 0.5 * expectedDrop - 2e-6;
        };
        let count =
          followsCircleTangent(p0, p1, seg1) &&
          followsCircleTangent(p1, p2, seg2) &&
          followsCircleTangent(p2, p3, seg3)
            ? 4
            : 0;
        while (count >= 4 && i + count < N) {
          const prev = ordered[i + count - 1];
          const curr = ordered[i + count];
          const seg = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
          if (seg > 0.45 * circle.r || seg < 0.35 * seg2) break;
          if (Math.abs(seg - seg2) > Math.max(0.35 * seg2, 0.2)) break;
          const dist = Math.abs(Math.hypot(curr[0] - circle.center[0], curr[1] - circle.center[1]) - circle.r);
          if (dist > 0.08 * circle.r && dist > 0.08) break;
          if (!curvesAlongCircle(prev, curr) || !followsCircleTangent(prev, curr, seg)) break;
          count++;
        }
        if (count >= 4) {
          let startIdx = i;
          let endIndex = i + count - 1;
          const clipTol = Math.min(0.05, 0.02 * circle.r);
          const maxOutwardRadErr = Math.min(0.005, 0.002 * circle.r);
          // Absorb up to 2 leading clipped chords (e.g. arc split mid-chord by a crossing line).
          // Only pop the exact preceding single-chord Line `ordered[startIdx - 1] -> ordered[startIdx]`
          // — never pop a preceding multi-chord ThreePointArc (e.g. at the cusp where two circles
          // intersect), which would leave the wire open and force a faceted polygon fallback.
          for (
            let step = 0;
            step < 2 &&
            startIdx > 0 &&
            edges.length > 0 &&
            edgeSingleChordStart[edges.length - 1] === startIdx - 1;
            step += 1
          ) {
            const prevPt = ordered[startIdx - 1];
            const firstPt = ordered[startIdx];
            const leadSeg = Math.hypot(firstPt[0] - prevPt[0], firstPt[1] - prevPt[1]);
            const leadRadErr =
              Math.hypot(prevPt[0] - circle.center[0], prevPt[1] - circle.center[1]) - circle.r;
            if (
              leadSeg > 1e-4 &&
              leadSeg <= 0.45 * circle.r &&
              Math.abs(leadRadErr) <= clipTol &&
              leadRadErr <= maxOutwardRadErr &&
              curvesAlongCircle(firstPt, prevPt) &&
              followsCircleTangent(prevPt, firstPt, leadSeg)
            ) {
              edges.pop();
              edgeSingleChordStart.pop();
              startIdx -= 1;
            } else {
              break;
            }
          }
          // Absorb up to 2 trailing clipped chords (including wrap-around to ordered[0]).
          for (let step = 0; step < 2 && endIndex < N; step += 1) {
            const lastPt = ordered[endIndex];
            const nextPt = ordered[(endIndex + 1) % N];
            const trailSeg = Math.hypot(nextPt[0] - lastPt[0], nextPt[1] - lastPt[1]);
            const trailRadErr =
              Math.hypot(nextPt[0] - circle.center[0], nextPt[1] - circle.center[1]) - circle.r;
            if (
              trailSeg > 1e-4 &&
              trailSeg <= 0.45 * circle.r &&
              Math.abs(trailRadErr) <= clipTol &&
              trailRadErr <= maxOutwardRadErr &&
              curvesAlongCircle(lastPt, nextPt) &&
              followsCircleTangent(lastPt, nextPt, trailSeg)
            ) {
              endIndex += 1;
            } else {
              break;
            }
          }
          const spanCount = endIndex - startIdx;
          let totalSweep = 0;
          for (let k = startIdx; k < endIndex; k += 1) {
            const a = ordered[k % N];
            const b = ordered[(k + 1) % N];
            const angA = Math.atan2(a[1] - circle.center[1], a[0] - circle.center[0]);
            const angB = Math.atan2(b[1] - circle.center[1], b[0] - circle.center[0]);
            let delta = angB - angA;
            while (delta > Math.PI) delta -= 2 * Math.PI;
            while (delta < -Math.PI) delta += 2 * Math.PI;
            totalSweep += delta;
          }
          const chunks =
            Math.abs(totalSweep) > Math.PI * 1.75 && spanCount >= 4
              ? Math.max(
                  2,
                  Math.min(
                    Math.floor(spanCount / 2),
                    Math.ceil(Math.abs(totalSweep) / (Math.PI * 0.85)),
                  ),
                )
              : 1;
          try {
            const arcEdges: Edge[] = [];
            for (let c = 0; c < chunks; c += 1) {
              const k0 = startIdx + Math.floor((spanCount * c) / chunks);
              const k1 = c === chunks - 1 ? endIndex : startIdx + Math.floor((spanCount * (c + 1)) / chunks);
              const km = Math.floor((k0 + k1) / 2);
              const pStart: [number, number, number] = [ordered[k0 % N][0], ordered[k0 % N][1], 0];
              const pMid: [number, number, number] = [ordered[km % N][0], ordered[km % N][1], 0];
              const pEnd: [number, number, number] = [ordered[k1 % N][0], ordered[k1 % N][1], 0];
              arcEdges.push(ThreePointArc(pStart, pMid, pEnd));
            }
            edges.push(...arcEdges);
            for (let c = 0; c < arcEdges.length; c += 1) edgeSingleChordStart.push(-1);
            if (chunks === 1 && edges.length === 1 && startIdx === 0) {
              firstArcInfo = { endIndex, circle, chordLen: seg2 };
            }
            hasArcs = true;
            foundArc = true;
            i = endIndex;
          } catch {}
        }
      }
    }
    if (!foundArc) {
      const next = (i + 1) % N;
      const pA: [number, number, number] = [ordered[i][0], ordered[i][1], 0];
      const pB: [number, number, number] = [ordered[next][0], ordered[next][1], 0];
      if (Math.hypot(pB[0] - pA[0], pB[1] - pA[1]) > 1e-4) {
        edges.push(Line(pA, pB));
        edgeSingleChordStart.push(i);
      }
      i++;
    }
  }

  if (!hasArcs) return null;

  // If startOffset landed 1 chord inside a tangent corner fillet arc (e.g. a symmetric straight
  // wall caused prevOnC1 to skip to the 2nd arc vertex), the arc's true first chord
  // `ordered[N-1] -> ordered[0]` was emitted as a trailing flat Line tangent to the preceding
  // straight wall. Fold it cleanly back into `edges[0]`.
  if (firstArcInfo && edges.length >= 3) {
    const lastEdge = edges[edges.length - 1]!;
    const prevEdge = edges[edges.length - 2]!;
    if (lastEdge.geomType === 'line' && prevEdge.geomType === 'line') {
      const prev2Pt = ordered[N - 2]!;
      const prevPt = ordered[N - 1]!;
      const firstPt = ordered[0]!;
      const segLen = Math.hypot(firstPt[0] - prevPt[0], firstPt[1] - prevPt[1]);
      const wallLen = Math.hypot(prevPt[0] - prev2Pt[0], prevPt[1] - prev2Pt[1]);
      const tangentDot =
        segLen > 1e-6 && wallLen > 1e-6
          ? ((prevPt[0] - prev2Pt[0]) * (firstPt[0] - prevPt[0]) +
              (prevPt[1] - prev2Pt[1]) * (firstPt[1] - prevPt[1])) /
            (wallLen * segLen)
          : 0;
      const { circle, chordLen, endIndex } = firstArcInfo;
      const radErr = Math.abs(
        Math.hypot(prevPt[0] - circle.center[0], prevPt[1] - circle.center[1]) - circle.r,
      );
      const dx = prevPt[0] - firstPt[0];
      const dy = prevPt[1] - firstPt[1];
      const expectedDrop = (segLen * segLen) / (2 * circle.r);
      const actualDrop =
        ((circle.center[0] - firstPt[0]) * dx + (circle.center[1] - firstPt[1]) * dy) / circle.r;
      if (
        tangentDot > 0.95 &&
        wallLen > 2 * segLen &&
        segLen > 1e-4 &&
        segLen <= 0.45 * circle.r &&
        Math.abs(segLen - chordLen) <= Math.max(0.2 * chordLen, 0.05) &&
        radErr <= Math.min(0.01, 0.005 * circle.r) &&
        actualDrop >= 0.5 * expectedDrop - 2e-6 &&
        endIndex < N - 1
      ) {
        const midIndex = Math.floor(endIndex / 2);
        const pStart: [number, number, number] = [prevPt[0], prevPt[1], 0];
        const pMid: [number, number, number] = [ordered[midIndex]![0], ordered[midIndex]![1], 0];
        const pEnd: [number, number, number] = [ordered[endIndex % N]![0], ordered[endIndex % N]![1], 0];
        try {
          edges[0] = ThreePointArc(pStart, pMid, pEnd);
          edges.pop();
        } catch {}
      }
    }
  }

  return edges;
}

function simplifyClosedRingDP(pts: [number, number][], eps: number): [number, number][] {
  if (pts.length <= 6) return pts;
  const distToSeg = (p: [number, number], a: [number, number], b: [number, number]) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };
  const dp = (arr: [number, number][], start: number, end: number, keep: boolean[]) => {
    let maxD = 0;
    let idx = -1;
    for (let i = start + 1; i < end; i += 1) {
      const d = distToSeg(arr[i]!, arr[start]!, arr[end]!);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > eps && idx !== -1) {
      keep[idx] = true;
      dp(arr, start, idx, keep);
      dp(arr, idx, end, keep);
    }
  };
  let farIdx = 1;
  let farD = -1;
  for (let i = 1; i < pts.length; i += 1) {
    const d = Math.hypot(pts[i]![0] - pts[0]![0], pts[i]![1] - pts[0]![1]);
    if (d > farD) {
      farD = d;
      farIdx = i;
    }
  }
  const keep = new Array<boolean>(pts.length).fill(false);
  keep[0] = true;
  keep[farIdx] = true;
  dp(pts, 0, farIdx, keep);
  const tail = pts.slice(farIdx).concat([pts[0]!]);
  const keepTail = new Array<boolean>(tail.length).fill(false);
  keepTail[0] = true;
  keepTail[tail.length - 1] = true;
  dp(tail, 0, tail.length - 1, keepTail);
  for (let k = 1; k < tail.length - 1; k += 1) {
    if (keepTail[k]) keep[farIdx + k] = true;
  }
  const out = pts.filter((_, i) => keep[i]);
  return out.length >= 3 ? out : pts;
}

/** Size of a profile, unsigned. Used to tell a real circle from a shape that rounds into one. */
function signedArea(uv: [number, number][]): number {
  let twice = 0;
  for (let i = 0; i < uv.length; i += 1) {
    const [u0, v0] = uv[i];
    const [u1, v1] = uv[(i + 1) % uv.length];
    twice += u0 * v1 - u1 * v0;
  }
  return Math.abs(twice) / 2;
}

export function detectCircle(uv: [number, number][]): { center: [number, number]; radius: number } | null {
  if (uv.length < 8) return null;
  // Use the circumcircle of 3 well-spaced points first so uneven vertex density around a
  // full circle (e.g. two merged arcs with different chord counts) never shifts the center.
  const n = uv.length;
  const fit = circumcircle(uv[0], uv[Math.floor(n / 3)], uv[Math.floor((2 * n) / 3)]);
  let cu: number;
  let cv: number;
  if (fit && fit.r > 1e-4 && fit.r < 1e6) {
    cu = fit.center[0];
    cv = fit.center[1];
  } else {
    let su = 0;
    let sv = 0;
    for (const [u, v] of uv) {
      su += u;
      sv += v;
    }
    cu = su / n;
    cv = sv / n;
  }
  let rSum = 0;
  const rs: number[] = [];
  for (const [u, v] of uv) {
    const r = Math.hypot(u - cu, v - cv);
    rs.push(r);
    rSum += r;
  }
  const avgR = rSum / n;
  if (avgR < 1e-4) return null;
  for (const r of rs) {
    if (Math.abs(r - avgR) > 0.01 * avgR && Math.abs(r - avgR) > 0.05) return null;
  }

  // Sitting on a circle is not being one. A rounded rectangle with short sides keeps all
  // of its samples on the corner rounds, so every point is within a few percent of the
  // circle through those corners and it passed this test — then the whole profile was
  // replaced by a real circle, and the extrude came out as a cylinder.
  // A circle also fills its own area, and its samples ring it evenly.
  const circleArea = Math.PI * avgR * avgR;
  if (signedArea(uv) < 0.85 * circleArea) return null;

  const angles = uv.map(([u, v]) => Math.atan2(v - cv, u - cu)).sort((a, b) => a - b);
  const maxGap = Math.PI / 3;
  for (let i = 1; i < angles.length; i += 1) {
    if (angles[i] - angles[i - 1] > maxGap) return null;
  }
  if (angles[0] + Math.PI * 2 - angles[angles.length - 1] > maxGap) return null;

  return { center: [cu, cv], radius: avgR };
}

/** A profile point this close to the axis is on it. Solver noise is far below this. */
const AXIS_SNAP_MM = 1e-3;
/** The axis may leave the sketch plane by this much (as a sine) and still be taken as in it. */
const AXIS_PLANE_TOL = 1e-3;

type Vec3Tuple = [number, number, number];

/**
 * Lay an axis into a plane: origin onto it, direction flattened. The kernel refuses an axis that
 * is not exactly parallel to the sketch, and builds slow or broken bodies from one that is nearly so.
 */
function projectAxisIntoPlane(
  axis: { origin: Vec3Tuple; dir: Vec3Tuple },
  planeOrigin: Vec3Tuple,
  planeNormal: Vec3Tuple,
): { origin: Vec3Tuple; dir: Vec3Tuple } {
  const nl = Math.hypot(planeNormal[0], planeNormal[1], planeNormal[2]) || 1;
  const n: Vec3Tuple = [planeNormal[0] / nl, planeNormal[1] / nl, planeNormal[2] / nl];
  const dl = Math.hypot(axis.dir[0], axis.dir[1], axis.dir[2]) || 1;
  const d: Vec3Tuple = [axis.dir[0] / dl, axis.dir[1] / dl, axis.dir[2] / dl];
  const tilt = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
  if (Math.abs(tilt) > AXIS_PLANE_TOL) return { origin: axis.origin, dir: axis.dir };
  const flat: Vec3Tuple = [d[0] - tilt * n[0], d[1] - tilt * n[1], d[2] - tilt * n[2]];
  const fl = Math.hypot(flat[0], flat[1], flat[2]) || 1;
  const rel: Vec3Tuple = [
    axis.origin[0] - planeOrigin[0],
    axis.origin[1] - planeOrigin[1],
    axis.origin[2] - planeOrigin[2],
  ];
  const lift = rel[0] * n[0] + rel[1] * n[1] + rel[2] * n[2];
  return {
    origin:
      Math.abs(lift) > 1e-2
        ? axis.origin
        : [axis.origin[0] - lift * n[0], axis.origin[1] - lift * n[1], axis.origin[2] - lift * n[2]],
    dir: [flat[0] / fl, flat[1] / fl, flat[2] / fl],
  };
}

/**
 * Put the axis in the profile's plane and move profile points that sit within solver noise of it
 * onto it. A profile edge that is 1e-8 off the axis makes the kernel return a broken body, or take
 * seconds to sweep one. Exactly on the axis it is a fast, clean revolve.
 */
function snapRevolveToPlane(
  frame: ProfileFrame,
  loops: { uv: [number, number][]; holes?: [number, number][][] }[],
  axis: { origin: Vec3Tuple; dir: Vec3Tuple },
): {
  loops: { uv: [number, number][]; holes?: [number, number][][] }[];
  axis: { origin: Vec3Tuple; dir: Vec3Tuple };
} {
  const flat = projectAxisIntoPlane(axis, frame.origin, frame.normal);
  const xl = Math.hypot(frame.x[0], frame.x[1], frame.x[2]) || 1;
  const nl = Math.hypot(frame.normal[0], frame.normal[1], frame.normal[2]) || 1;
  const x: Vec3Tuple = [frame.x[0] / xl, frame.x[1] / xl, frame.x[2] / xl];
  const n: Vec3Tuple = [frame.normal[0] / nl, frame.normal[1] / nl, frame.normal[2] / nl];
  const y: Vec3Tuple = [
    n[1] * x[2] - n[2] * x[1],
    n[2] * x[0] - n[0] * x[2],
    n[0] * x[1] - n[1] * x[0],
  ];
  const rel: Vec3Tuple = [
    flat.origin[0] - frame.origin[0],
    flat.origin[1] - frame.origin[1],
    flat.origin[2] - frame.origin[2],
  ];
  const o: [number, number] = [
    rel[0] * x[0] + rel[1] * x[1] + rel[2] * x[2],
    rel[0] * y[0] + rel[1] * y[1] + rel[2] * y[2],
  ];
  let du = flat.dir[0] * x[0] + flat.dir[1] * x[1] + flat.dir[2] * x[2];
  let dv = flat.dir[0] * y[0] + flat.dir[1] * y[1] + flat.dir[2] * y[2];
  const dn = Math.hypot(du, dv);
  if (dn < 1e-9) return { loops, axis: flat };
  du /= dn;
  dv /= dn;

  const snapRing = (ring: [number, number][]): [number, number][] => {
    const moved = ring.map(([u, v]): [number, number] => {
      const pu = u - o[0];
      const pv = v - o[1];
      const along = pu * du + pv * dv;
      const perp = Math.abs(pu * -dv + pv * du);
      if (perp > AXIS_SNAP_MM) return [u, v];
      return [o[0] + along * du, o[1] + along * dv];
    });
    const out: [number, number][] = [];
    for (const point of moved) {
      const last = out[out.length - 1];
      if (last && Math.hypot(point[0] - last[0], point[1] - last[1]) < 1e-9) continue;
      out.push(point);
    }
    while (
      out.length > 1 &&
      Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 1e-9
    ) {
      out.pop();
    }
    return out.length >= 3 ? out : ring;
  };

  return {
    loops: loops.map((loop) => ({
      uv: snapRing(loop.uv),
      ...(loop.holes ? { holes: loop.holes.map(snapRing) } : {}),
    })),
    axis: flat,
  };
}

function simplifyCollinearLoop(uv: [number, number][]): [number, number][] {
  if (uv.length <= 3) return uv;
  let pts = uv.slice();
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    const next: [number, number][] = [];
    const n = pts.length;
    for (let i = 0; i < n; i += 1) {
      const prev = pts[(i - 1 + n) % n]!;
      const curr = pts[i]!;
      const after = pts[(i + 1) % n]!;
      const v1x = curr[0] - prev[0];
      const v1y = curr[1] - prev[1];
      const v2x = after[0] - curr[0];
      const v2y = after[1] - curr[1];
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-6 || l2 < 1e-6) {
        changed = true;
        continue;
      }
      const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (dot > 1 - 1e-8) {
        const sx = after[0] - prev[0];
        const sy = after[1] - prev[1];
        const sl = Math.hypot(sx, sy);
        const perp = sl > 1e-9 ? Math.abs(v1x * sy - v1y * sx) / sl : 0;
        if (perp < 1e-4) {
          changed = true;
          continue;
        }
      }
      next.push(curr);
    }
    if (next.length >= 3) pts = next;
    else break;
  }
  return pts;
}

function buildRegionWire(
  smlib: typeof import('@classcad/smlibwasm'),
  uv: [number, number][],
) {
  const circle = detectCircle(uv);
  if (circle) {
    const sk = smlib.Circle(circle.radius).moved(smlib.Pos(circle.center[0], circle.center[1]));
    const wires = [...sk.wires()];
    if (wires.length === 1) return wires[0];
  }
  const cleanUv = simplifyCollinearLoop(uv);
  const wireEdges = loopToEdges(smlib, cleanUv);
  if (wireEdges && wireEdges.length >= 2) {
    try {
      return new smlib.Wire(wireEdges);
    } catch {}
  }
  const poly = smlib.Polygon(...cleanUv.map(([u, v]) => [u, v, 0] as [number, number, number]));
  const wires = [...poly.wires()];
  return wires[0] ?? null;
}

function signedPolygonArea2D(pts: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

/**
 * Splits a self-touching ("keyhole" / figure-8) polygon at repeated pinch vertices
 * (e.g. where a tangent circle or hole touches an outer line at a single point) into
 * simple outer contours and simple inner holes based on winding sign.
 */
function decomposePinchedPolygon(uv: [number, number][]): {
  outers: [number, number][][];
  innerHoles: [number, number][][];
} {
  const splitOnce = (pts: [number, number][]): [number, number][][] => {
    const n = pts.length;
    if (n < 4) return [pts];
    for (let i = 0; i < n; i++) {
      const a = pts[i]!;
      for (let j = i + 1; j < n; j++) {
        const b = pts[j]!;
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4) {
          const loopA = pts.slice(i, j);
          const loopB = [...pts.slice(0, i), ...pts.slice(j)];
          return [
            ...(loopA.length >= 3 ? splitOnce(loopA) : []),
            ...(loopB.length >= 3 ? splitOnce(loopB) : []),
          ];
        }
      }
    }
    return [pts];
  };

  const parts = splitOnce(uv);
  if (parts.length === 0 || (parts.length === 1 && parts[0]!.length === uv.length)) {
    return { outers: [uv], innerHoles: [] };
  }
  const totalSign = signedPolygonArea2D(uv) >= 0 ? 1 : -1;
  const outers: [number, number][][] = [];
  const innerHoles: [number, number][][] = [];
  for (const part of parts) {
    const area = signedPolygonArea2D(part);
    if (Math.abs(area) < 1e-6) continue;
    if (area * totalSign >= 0) outers.push(part);
    else innerHoles.push(part);
  }
  if (outers.length === 0) return { outers: [uv], innerHoles: [] };
  return { outers, innerHoles };
}

function polyBBox2D(poly: readonly [number, number][]): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function bboxesOverlap2D(
  a: [number, number, number, number],
  b: [number, number, number, number],
  pad = 1e-3,
): boolean {
  return a[0] <= b[2] + pad && a[2] >= b[0] - pad && a[1] <= b[3] + pad && a[3] >= b[1] - pad;
}

function segmentsIntersectOrTouch2D(
  a1: [number, number],
  a2: [number, number],
  b1: [number, number],
  b2: [number, number],
  eps = 1e-4,
): boolean {
  const minAx = Math.min(a1[0], a2[0]) - eps;
  const maxAx = Math.max(a1[0], a2[0]) + eps;
  const minAy = Math.min(a1[1], a2[1]) - eps;
  const maxAy = Math.max(a1[1], a2[1]) + eps;
  const minBx = Math.min(b1[0], b2[0]) - eps;
  const maxBx = Math.max(b1[0], b2[0]) + eps;
  const minBy = Math.min(b1[1], b2[1]) - eps;
  const maxBy = Math.max(b1[1], b2[1]) + eps;
  if (maxAx < minBx || maxBx < minAx || maxAy < minBy || maxBy < minAy) return false;
  const cross = (o: [number, number], p: [number, number], q: [number, number]) =>
    (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(a1, a2, b1);
  const d2 = cross(a1, a2, b2);
  const d3 = cross(b1, b2, a1);
  const d4 = cross(b1, b2, a2);
  if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) {
    return true;
  }
  const lenA = Math.hypot(a2[0] - a1[0], a2[1] - a1[1]);
  const lenB = Math.hypot(b2[0] - b1[0], b2[1] - b1[1]);
  if (lenA > 1e-9 && (Math.abs(d1) <= eps * lenA || Math.abs(d2) <= eps * lenA)) return true;
  if (lenB > 1e-9 && (Math.abs(d3) <= eps * lenB || Math.abs(d4) <= eps * lenB)) return true;
  return false;
}

function pointInPoly2D(pt: [number, number], poly: readonly [number, number][]): boolean {
  let inside = false;
  const [px, py] = pt;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function polysOverlapOrTouch2D(
  a: readonly [number, number][],
  b: readonly [number, number][],
): boolean {
  if (a.length < 3 || b.length < 3) return false;
  for (let i = 0; i < a.length; i += 1) {
    const a1 = a[i]!;
    const a2 = a[(i + 1) % a.length]!;
    for (let j = 0; j < b.length; j += 1) {
      const b1 = b[j]!;
      const b2 = b[(j + 1) % b.length]!;
      if (segmentsIntersectOrTouch2D(a1, a2, b1, b2)) return true;
    }
  }
  return pointInPoly2D(a[0]!, b) || pointInPoly2D(b[0]!, a);
}

function clusterOverlappingPolys2D(
  polys: readonly [number, number][][],
): [number, number][][][] {
  const n = polys.length;
  if (n <= 1) return n === 1 ? [[polys[0]!]] : [];
  const bboxes = polys.map(polyBBox2D);
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (!bboxesOverlap2D(bboxes[i]!, bboxes[j]!)) continue;
      if (polysOverlapOrTouch2D(polys[i]!, polys[j]!)) union(i, j);
    }
  }
  const groups = new Map<number, [number, number][][]>();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    const list = groups.get(root) ?? [];
    list.push(polys[i]!);
    groups.set(root, list);
  }
  return [...groups.values()];
}

interface ArcSeg2D {
  start: [number, number];
  mid: [number, number];
  end: [number, number];
}

function normalizeAngle2Pi(a: number): number {
  const tau = Math.PI * 2;
  const r = a % tau;
  return r < 0 ? r + tau : r;
}

/**
 * Analytically computes the exact circular-arc boundary wire(s) of the 2D union of
 * overlapping circles, avoiding fragile SMLib 2D/3D boolean cuts on parallel overlapping
 * cylinders. Returns null if the cluster cannot be chained cleanly.
 */
function unionCircleClusterToWires(
  smlib: typeof import('@classcad/smlibwasm'),
  rawCircles: { center: [number, number]; radius: number }[],
): unknown[] | null {
  if (rawCircles.length === 0) return [];
  // Filter out circles completely contained inside another circle.
  const circles: { center: [number, number]; radius: number }[] = [];
  for (let i = 0; i < rawCircles.length; i += 1) {
    const ci = rawCircles[i]!;
    let contained = false;
    for (let j = 0; j < rawCircles.length; j += 1) {
      if (i === j) continue;
      const cj = rawCircles[j]!;
      const d = Math.hypot(ci.center[0] - cj.center[0], ci.center[1] - cj.center[1]);
      if (d + ci.radius <= cj.radius + 1e-5) {
        if (Math.abs(ci.radius - cj.radius) <= 1e-5 && d <= 1e-5 && i < j) continue;
        contained = true;
        break;
      }
    }
    if (!contained) circles.push(ci);
  }
  if (circles.length === 0) return [];
  if (circles.length === 1) {
    const c = circles[0]!;
    const sk = smlib.Circle(c.radius).moved(smlib.Pos(c.center[0], c.center[1]));
    const wires = [...sk.wires()];
    return wires.length === 1 ? [wires[0]!] : null;
  }

  const keptArcs: ArcSeg2D[] = [];
  const standaloneWires: unknown[] = [];

  for (let i = 0; i < circles.length; i += 1) {
    const ci = circles[i]!;
    const angles: number[] = [];
    for (let j = 0; j < circles.length; j += 1) {
      if (i === j) continue;
      const cj = circles[j]!;
      const dx = cj.center[0] - ci.center[0];
      const dy = cj.center[1] - ci.center[1];
      const d = Math.hypot(dx, dy);
      if (d < 1e-7) continue;
      if (d >= ci.radius + cj.radius - 1e-6) continue;
      if (d <= Math.abs(ci.radius - cj.radius) + 1e-6) continue;
      const alpha = Math.atan2(dy, dx);
      const cosB = Math.max(-1, Math.min(1, (d * d + ci.radius * ci.radius - cj.radius * cj.radius) / (2 * d * ci.radius)));
      const beta = Math.acos(cosB);
      angles.push(normalizeAngle2Pi(alpha - beta), normalizeAngle2Pi(alpha + beta));
    }

    angles.sort((a, b) => a - b);
    const unique: number[] = [];
    for (const a of angles) {
      if (unique.length === 0 || a - unique[unique.length - 1]! > 1e-6) {
        unique.push(a);
      }
    }
    if (unique.length >= 2 && Math.PI * 2 - unique[unique.length - 1]! + unique[0]! <= 1e-6) {
      unique.pop();
    }

    if (unique.length < 2) {
      // Tangent-only or isolated circle: keep as full circle if not inside another.
      const testAngle = unique.length === 1 ? unique[0]! + Math.PI : 0;
      const px = ci.center[0] + ci.radius * Math.cos(testAngle);
      const py = ci.center[1] + ci.radius * Math.sin(testAngle);
      const insideAny = circles.some(
        (cj, j) => j !== i && Math.hypot(px - cj.center[0], py - cj.center[1]) < cj.radius - 1e-5,
      );
      if (!insideAny) {
        const sk = smlib.Circle(ci.radius).moved(smlib.Pos(ci.center[0], ci.center[1]));
        const wires = [...sk.wires()];
        if (wires.length === 1) standaloneWires.push(wires[0]!);
      }
      continue;
    }

    const ptOn = (ang: number): [number, number] => [
      ci.center[0] + ci.radius * Math.cos(ang),
      ci.center[1] + ci.radius * Math.sin(ang),
    ];

    for (let k = 0; k < unique.length; k += 1) {
      const a0 = unique[k]!;
      const a1 = k + 1 < unique.length ? unique[k + 1]! : unique[0]! + Math.PI * 2;
      const span = a1 - a0;
      if (span < 1e-5) continue;
      const midA = a0 + span * 0.5;
      const midPt = ptOn(midA);
      const insideAny = circles.some(
        (cj, j) => j !== i && Math.hypot(midPt[0] - cj.center[0], midPt[1] - cj.center[1]) < cj.radius - 1e-5,
      );
      if (insideAny) continue;
      // Split large arcs (> 170 deg) into two so ThreePointArc stays well-conditioned.
      if (span > Math.PI * 0.94) {
        keptArcs.push(
          { start: ptOn(a0), mid: ptOn(a0 + span * 0.25), end: midPt },
          { start: midPt, mid: ptOn(a0 + span * 0.75), end: ptOn(a1) },
        );
      } else {
        keptArcs.push({ start: ptOn(a0), mid: midPt, end: ptOn(a1) });
      }
    }
  }

  // Chain kept arcs end-to-end into closed loops.
  const used = new Uint8Array(keptArcs.length);
  const wires: unknown[] = [...standaloneWires];
  for (let i = 0; i < keptArcs.length; i += 1) {
    if (used[i]) continue;
    const chain: ArcSeg2D[] = [];
    let curIdx = i;
    while (curIdx >= 0 && !used[curIdx]) {
      used[curIdx] = 1;
      const seg = keptArcs[curIdx]!;
      chain.push(seg);
      // Check if closed back to chain[0].start
      const firstStart = chain[0]!.start;
      if (chain.length >= 2 && Math.hypot(seg.end[0] - firstStart[0], seg.end[1] - firstStart[1]) < 1e-3) {
        break;
      }
      // Find next unused arc whose start matches seg.end
      let bestIdx = -1;
      let bestDist = 1e-2;
      for (let j = 0; j < keptArcs.length; j += 1) {
        if (used[j]) continue;
        const d = Math.hypot(keptArcs[j]!.start[0] - seg.end[0], keptArcs[j]!.start[1] - seg.end[1]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = j;
        }
      }
      curIdx = bestIdx;
    }
    if (chain.length < 2) return null;
    const first = chain[0]!;
    const last = chain[chain.length - 1]!;
    if (Math.hypot(last.end[0] - first.start[0], last.end[1] - first.start[1]) > 1e-2) {
      return null;
    }
    try {
      const edges = chain.map((seg, idx) => {
        const s = idx === 0 ? seg.start : chain[idx - 1]!.end;
        const e = idx === chain.length - 1 ? first.start : seg.end;
        return smlib.ThreePointArc([s[0], s[1], 0], [seg.mid[0], seg.mid[1], 0], [e[0], e[1], 0]);
      });
      wires.push(new smlib.Wire(edges));
    } catch {
      return null;
    }
  }
  return wires.length > 0 ? wires : null;
}

function holeTouchesOuter2D(
  outer: readonly [number, number][],
  hole: readonly [number, number][],
): boolean {
  for (let k = 0; k < hole.length; k += 1) {
    const h1 = hole[k]!;
    const h2 = hole[(k + 1) % hole.length]!;
    for (let m = 0; m < outer.length; m += 1) {
      if (segmentsIntersectOrTouch2D(h1, h2, outer[m]!, outer[(m + 1) % outer.length]!)) {
        return true;
      }
    }
  }
  return !pointInPoly2D(hole[0]!, outer);
}

/**
 * Merges a cluster of edge-adjacent planar subdivision cells (such as overlapping circles
 * already split into lenses/crescents by `loops.ts`) into their single outer boundary loop(s)
 * by cancelling shared opposite half-edges `(a -> b)` and `(b -> a)`.
 */
function mergeAdjacentSubdivisionPolys2D(
  cluster: readonly [number, number][][],
): [number, number][][] | null {
  if (cluster.length <= 1) return null;
  const keyPt = (p: [number, number]) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`;
  const halfEdges = new Map<string, { a: [number, number]; b: [number, number] }>();
  let totalInputEdges = 0;
  let cancelledCount = 0;

  for (const rawPoly of cluster) {
    if (rawPoly.length < 3) continue;
    const poly = signedPolygonArea2D(rawPoly) < 0 ? [...rawPoly].reverse() : rawPoly;
    for (let i = 0; i < poly.length; i += 1) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const ka = keyPt(a);
      const kb = keyPt(b);
      if (ka === kb) continue;
      totalInputEdges += 1;
      const revKey = `${kb}|${ka}`;
      if (halfEdges.has(revKey)) {
        halfEdges.delete(revKey);
        cancelledCount += 1;
      } else {
        halfEdges.set(`${ka}|${kb}`, { a, b });
      }
    }
  }

  if (cancelledCount === 0 || halfEdges.size < 3 || halfEdges.size >= totalInputEdges) {
    return null;
  }

  // Build adjacency from start-vertex key -> outgoing edges.
  const outgoing = new Map<string, { a: [number, number]; b: [number, number]; used: boolean }[]>();
  const allEdges: { a: [number, number]; b: [number, number]; used: boolean }[] = [];
  for (const edge of halfEdges.values()) {
    const rec = { a: edge.a, b: edge.b, used: false };
    allEdges.push(rec);
    const ka = keyPt(edge.a);
    const list = outgoing.get(ka) ?? [];
    list.push(rec);
    outgoing.set(ka, list);
  }

  const loops: [number, number][][] = [];
  for (const startEdge of allEdges) {
    if (startEdge.used) continue;
    const loop: [number, number][] = [];
    let cur: typeof startEdge | undefined = startEdge;
    const startKey = keyPt(startEdge.a);
    let guard = allEdges.length + 2;
    while (cur && !cur.used && guard-- > 0) {
      cur.used = true;
      loop.push(cur.a);
      const nextKey = keyPt(cur.b);
      if (nextKey === startKey) break;
      const candidates = outgoing.get(nextKey)?.filter((e) => !e.used) ?? [];
      if (candidates.length === 0) return null;
      if (candidates.length === 1) {
        cur = candidates[0];
      } else {
        // At a pinch vertex with multiple outgoing boundary edges, turn rightmost (outermost CCW).
        const inAng = Math.atan2(cur.b[1] - cur.a[1], cur.b[0] - cur.a[0]);
        let best = candidates[0]!;
        let bestTurn = Infinity;
        for (const cand of candidates) {
          const outAng = Math.atan2(cand.b[1] - cand.a[1], cand.b[0] - cand.a[0]);
          let turn = outAng - inAng;
          while (turn <= -Math.PI) turn += Math.PI * 2;
          while (turn > Math.PI) turn -= Math.PI * 2;
          if (turn < bestTurn) {
            bestTurn = turn;
            best = cand;
          }
        }
        cur = best;
      }
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops.length > 0 ? loops : null;
}

function buildRegionWithHoles(
  smlib: typeof import('@classcad/smlibwasm'),
  host: import('@classcad/smlibwasm').Plane,
  uv: [number, number][],
  holes?: [number, number][][],
  edgeIds?: string[],
  splineIds?: ReadonlySet<string>,
  polygonOnly = false,
) {
  const { outers, innerHoles } = decomposePinchedPolygon(uv);
  const allHoles = [...(holes ?? []), ...innerHoles];
  if (outers.length === 1 && allHoles.length === 0) {
    return buildRegion(
      smlib,
      host,
      outers[0]!,
      outers[0]!.length === uv.length ? edgeIds : undefined,
      splineIds,
      polygonOnly,
    );
  }
  const SketchCtor = smlib.Sketch as unknown as {
    _fromWires?: (wires: unknown[], plane?: unknown) => import('@classcad/smlibwasm').Sketch;
  };
  const clusters = clusterOverlappingPolys2D(allHoles);
  const anyTouchesOuter = outers.length === 1 && allHoles.some((h) => holeTouchesOuter2D(outers[0]!, h));

  // Fast path: pass outer + all disjoint (or analytically unioned circle-cluster) hole wires
  // to SMLib's create_planar_faces in ONE call — zero 2D/3D boolean cuts!
  if (!polygonOnly && outers.length === 1 && innerHoles.length === 0 && !anyTouchesOuter && typeof SketchCtor._fromWires === 'function') {
    try {
      const outerWire = buildRegionWire(smlib, outers[0]!);
      if (outerWire) {
        const wires: unknown[] = [outerWire];
        let allBuilt = true;
        for (const cluster of clusters) {
          if (cluster.length === 1) {
            const hw = buildRegionWire(smlib, cluster[0]!);
            if (!hw) {
              allBuilt = false;
              break;
            }
            wires.push(hw);
          } else {
            const detected = cluster.map((poly) => detectCircle(poly));
            if (detected.every((c): c is { center: [number, number]; radius: number } => c !== null)) {
              const merged = unionCircleClusterToWires(smlib, detected);
              if (!merged) {
                allBuilt = false;
                break;
              }
              wires.push(...merged);
            } else {
              const mergedPolys = mergeAdjacentSubdivisionPolys2D(cluster);
              if (!mergedPolys) {
                allBuilt = false;
                break;
              }
              for (const mp of mergedPolys) {
                const hw = buildRegionWire(smlib, mp);
                if (!hw) {
                  allBuilt = false;
                  break;
                }
                wires.push(hw);
              }
              if (!allBuilt) break;
            }
          }
        }
        if (allBuilt) {
          return SketchCtor._fromWires(wires).on(host);
        }
      }
    } catch {
      // Fall back to sequential 2D boolean cuts below.
    }
  }
  let region = buildRegion(smlib, host, outers[0]!);
  for (let i = 1; i < outers.length; i++) {
    region = region.fuse(buildRegion(smlib, host, outers[i]!));
  }
  for (const cluster of clusters) {
    if (cluster.length > 1 && typeof SketchCtor._fromWires === 'function') {
      const detected = cluster.map((poly) => detectCircle(poly));
      if (detected.every((c): c is { center: [number, number]; radius: number } => c !== null)) {
        const merged = unionCircleClusterToWires(smlib, detected);
        if (merged && merged.length > 0) {
          region = region.cut(SketchCtor._fromWires(merged).on(host));
          continue;
        }
      } else {
        const mergedPolys = mergeAdjacentSubdivisionPolys2D(cluster);
        if (mergedPolys && mergedPolys.length > 0) {
          for (const mp of mergedPolys) {
            region = region.cut(buildRegion(smlib, host, mp));
          }
          continue;
        }
      }
    }
    let tool = buildRegion(smlib, host, cluster[0]!);
    for (let k = 1; k < cluster.length; k += 1) {
      tool = tool.fuse(buildRegion(smlib, host, cluster[k]!));
    }
    region = region.cut(tool);
  }
  return region;
}

function buildSplineAwareEdges(
  smlib: typeof import('@classcad/smlibwasm'),
  uv: [number, number][],
  edgeIds: string[],
  splineIds: ReadonlySet<string>,
): Edge[] | null {
  const N = uv.length;
  if (N < 3 || edgeIds.length !== N) return null;
  if (!edgeIds.some((id) => splineIds.has(id))) return null;

  // Find a boundary between distinct edgeIds so a spline run isn't split across index 0.
  let startOffset = 0;
  let allSame = true;
  for (let k = 0; k < N; k += 1) {
    if (edgeIds[k] !== edgeIds[(k - 1 + N) % N]) {
      startOffset = k;
      allSame = false;
      break;
    }
  }

  const pt3 = (p: [number, number]): [number, number, number] => [p[0], p[1], 0];
  if (allSame && splineIds.has(edgeIds[0]!)) {
    const stride = Math.max(1, Math.round(N / 36));
    const sampled: [number, number, number][] = [];
    for (let k = 0; k < N; k += stride) sampled.push(pt3(uv[k]!));
    if (sampled.length < 3) return null;
    try {
      return [smlib.Spline(...sampled, { closed: true })];
    } catch {
      return null;
    }
  }

  const orderedUv: [number, number][] = [];
  const orderedIds: string[] = [];
  for (let k = 0; k < N; k += 1) {
    const idx = (startOffset + k) % N;
    orderedUv.push(uv[idx]!);
    orderedIds.push(edgeIds[idx]!);
  }

  const edges: Edge[] = [];
  let i = 0;
  while (i < N) {
    const eid = orderedIds[i]!;
    let j = i + 1;
    while (j < N && orderedIds[j] === eid) j += 1;
    const endPt = orderedUv[j % N]!;
    if (splineIds.has(eid) && j - i >= 2) {
      const runPts: [number, number][] = [];
      for (let k = i; k < j; k += 1) runPts.push(orderedUv[k]!);
      runPts.push(endPt);
      const stride = Math.max(1, Math.round((runPts.length - 1) / 36));
      const sampled: [number, number, number][] = [];
      for (let k = 0; k < runPts.length - 1; k += stride) {
        sampled.push(pt3(runPts[k]!));
      }
      // Always end at the exact shared endpoint (replace last sample if very close).
      const last = sampled[sampled.length - 1]!;
      const ep = pt3(endPt);
      if (Math.hypot(last[0] - ep[0], last[1] - ep[1]) < 1e-4 && sampled.length >= 2) {
        sampled[sampled.length - 1] = ep;
      } else {
        sampled.push(ep);
      }
      if (sampled.length === 2) {
        edges.push(smlib.Line(sampled[0]!, sampled[1]!));
      } else {
        edges.push(smlib.Spline(...sampled, { closed: false }));
      }
    } else {
      // Collapse collinear straight segments in a non-spline run into a single Line edge.
      const a = orderedUv[i]!;
      const dx = endPt[0] - a[0];
      const dy = endPt[1] - a[1];
      const len = Math.hypot(dx, dy);
      let collinear = len > 1e-7;
      if (collinear && j - i > 1) {
        for (let k = i + 1; k < j; k += 1) {
          const p = orderedUv[k]!;
          const perp = Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len;
          if (perp > 1e-4) {
            collinear = false;
            break;
          }
        }
      }
      if (collinear) {
        edges.push(smlib.Line(pt3(a), pt3(endPt)));
      } else {
        // Check if this non-collinear non-spline run (e.g. a tessellated sketch arc)
        // lies on an exact circular arc so it extrudes as 1 cylindrical face instead of
        // dozens of tiny planar strip facets that break downstream fillets.
        let pushedArc = false;
        if (j - i >= 2) {
          const midPt = orderedUv[i + Math.floor((j - i) / 2)]!;
          // When a run has >= 4 segments, fit the circle from interior vertices (i+1, mid, j-1)
          // so chord-intersection rounding at chopped arc endpoints (a, endPt) doesn't distort
          // the circle fit, while still requiring every interior vertex to lie on the exact
          // circle within 1e-3 mm (rejecting gently-curved non-circular polylines/splines).
          const fitA = j - i >= 4 ? orderedUv[i + 1]! : a;
          const fitC = j - i >= 4 ? orderedUv[j - 1]! : endPt;
          const ax = fitA[0], ay = fitA[1];
          const bx = midPt[0], by = midPt[1];
          const cx = fitC[0], cy = fitC[1];
          const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
          if (Math.abs(d) > 1e-8) {
            const a2 = ax * ax + ay * ay;
            const b2 = bx * bx + by * by;
            const c2 = cx * cx + cy * cy;
            const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
            const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
            const r = Math.hypot(ax - ux, ay - uy);
            if (r > 1e-4 && r < 1e6) {
              const endTol = j - i >= 4 ? Math.max(0.015, r * 2.5e-3) : 1e-3;
              let allOnCircle = true;
              for (let k = i; k <= j; k += 1) {
                const p = k === j ? endPt : orderedUv[k]!;
                const tol = k === i || k === j ? endTol : 1e-3;
                if (Math.abs(Math.hypot(p[0] - ux, p[1] - uy) - r) > tol) {
                  allOnCircle = false;
                  break;
                }
              }
              if (allOnCircle) {
                try {
                  edges.push(smlib.ThreePointArc(pt3(a), pt3(midPt), pt3(endPt)));
                  pushedArc = true;
                } catch {
                  pushedArc = false;
                }
              }
            }
          }
        }
        if (!pushedArc) {
          for (let k = i; k < j; k += 1) {
            const p0 = orderedUv[k]!;
            const p1 = orderedUv[(k + 1) % N]!;
            if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 1e-7) {
              edges.push(smlib.Line(pt3(p0), pt3(p1)));
            }
          }
        }
      }
    }
    i = j;
  }
  return edges.length >= 2 ? edges : null;
}

function detectEllipse(
  uv: [number, number][],
): { center: [number, number]; rx: number; ry: number; angleDeg: number } | null {
  const n = uv.length;
  if (n < 16) return null;
  // Require roughly uniform centroid / bbox center
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let sx = 0, sy = 0;
  for (const [x, y] of uv) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    sx += x;
    sy += y;
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const meanX = sx / n;
  const meanY = sy / n;
  const span = Math.max(maxX - minX, maxY - minY);
  if (!(span > 1e-4)) return null;
  if (Math.hypot(cx - meanX, cy - meanY) > span * 0.05) return null;

  // Principal axes via 2x2 covariance matrix
  let cxx = 0, cxy = 0, cyy = 0;
  for (const [x, y] of uv) {
    const dx = x - cx;
    const dy = y - cy;
    cxx += dx * dx;
    cxy += dx * dy;
    cyy += dy * dy;
  }
  const angleRad = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const ca = Math.cos(angleRad);
  const sa = Math.sin(angleRad);

  let rx = 0, ry = 0;
  const local: [number, number][] = [];
  for (const [x, y] of uv) {
    const dx = x - cx;
    const dy = y - cy;
    const u = dx * ca + dy * sa;
    const v = -dx * sa + dy * ca;
    if (Math.abs(u) > rx) rx = Math.abs(u);
    if (Math.abs(v) > ry) ry = Math.abs(v);
    local.push([u, v]);
  }
  if (!(rx > 1e-4 && ry > 1e-4)) return null;
  // Must be genuinely elliptical (circles are handled by detectCircle)
  const ratio = Math.max(rx, ry) / Math.min(rx, ry);
  if (ratio < 1.02 || ratio > 50) return null;

  // Verify every point lies on the ellipse (u/rx)^2 + (v/ry)^2 = 1 within tight tolerance
  const angles: number[] = [];
  for (const [u, v] of local) {
    const val = (u * u) / (rx * rx) + (v * v) / (ry * ry);
    if (Math.abs(val - 1) > 0.015) return null;
    angles.push(Math.atan2(v / ry, u / rx));
  }
  // Ensure full 360-degree coverage (not a partial arc)
  angles.sort((a, b) => a - b);
  let maxGap = 2 * Math.PI - (angles[angles.length - 1]! - angles[0]!);
  for (let i = 1; i < angles.length; i += 1) {
    const g = angles[i]! - angles[i - 1]!;
    if (g > maxGap) maxGap = g;
  }
  if (maxGap > (35 * Math.PI) / 180) return null;

  let angleDeg = (angleRad * 180) / Math.PI;
  if (Math.abs(Math.abs(angleDeg) - 90) < 0.5) {
    const tmp = rx;
    rx = ry;
    ry = tmp;
    angleDeg = 0;
  }
  return { center: [cx, cy], rx, ry, angleDeg };
}

function buildRegion(
  smlib: typeof import('@classcad/smlibwasm'),
  host: import('@classcad/smlibwasm').Plane,
  uv: [number, number][],
  edgeIds?: string[],
  splineIds?: ReadonlySet<string>,
  polygonOnly = false,
) {
  if (polygonOnly) {
    return polygonOn(smlib.Polygon, host, simplifyCollinearLoop(uv));
  }
  const circle = detectCircle(uv);
  if (circle) {
    return smlib.Circle(circle.radius).moved(smlib.Pos(circle.center[0], circle.center[1])).on(host);
  }
  const ellipse = detectEllipse(uv);
  if (ellipse) {
    let sk = smlib.Ellipse(ellipse.rx, ellipse.ry);
    if (Math.abs(ellipse.angleDeg) > 1e-4) {
      sk = sk.rotate(smlib.Axis.Z, ellipse.angleDeg);
    }
    return sk.moved(smlib.Pos(ellipse.center[0], ellipse.center[1])).on(host);
  }
  if (edgeIds && splineIds && splineIds.size > 0) {
    try {
      const splineEdges = buildSplineAwareEdges(smlib, uv, edgeIds, splineIds);
      if (splineEdges && splineEdges.length >= 1) {
        const wire = new smlib.Wire(splineEdges);
        return wire.toSketch().on(host);
      }
    } catch {
      // Fall back to arc/polygon path below.
    }
  }
  const cleanUv = simplifyCollinearLoop(uv);
  const wireEdges = loopToEdges(smlib, cleanUv);
  if (wireEdges && wireEdges.length >= 2) {
    try {
      const wire = new smlib.Wire(wireEdges);
      return wire.toSketch().on(host);
    } catch {}
  }
  return polygonOn(smlib.Polygon, host, cleanUv);
}

function polygonOn(
  Polygon: typeof import('@classcad/smlibwasm').Polygon,
  host: import('@classcad/smlibwasm').Plane,
  uv: [number, number][],
) {
  const sketch = Polygon(...uv.map(([u, v]) => [u, v, 0] as [number, number, number]));
  return sketch.on(host);
}

/**
 * Side faces keep the same index when an extrude only changes length.
 * Kernel face order does not. The index is the angle around the extrude axis.
 */
function orderAroundAxis<T extends { at: [number, number, number] }>(
  sides: T[],
  nx: number,
  ny: number,
  nz: number,
): T[] {
  if (sides.length <= 1) return sides.slice();
  let ox = 0;
  let oy = 0;
  let oz = 0;
  for (const side of sides) {
    ox += side.at[0];
    oy += side.at[1];
    oz += side.at[2];
  }
  const n = sides.length;
  ox /= n;
  oy /= n;
  oz /= n;
  const axis = Math.hypot(nx, ny, nz) || 1;
  const normal: [number, number, number] = [nx / axis, ny / axis, nz / axis];
  const hint: [number, number, number] = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const drop = hint[0] * normal[0] + hint[1] * normal[1] + hint[2] * normal[2];
  let xAxis: [number, number, number] = [
    hint[0] - normal[0] * drop,
    hint[1] - normal[1] * drop,
    hint[2] - normal[2] * drop,
  ];
  const xLen = Math.hypot(xAxis[0], xAxis[1], xAxis[2]) || 1;
  xAxis = [xAxis[0] / xLen, xAxis[1] / xLen, xAxis[2] / xLen];
  const yAxis: [number, number, number] = [
    normal[1] * xAxis[2] - normal[2] * xAxis[1],
    normal[2] * xAxis[0] - normal[0] * xAxis[2],
    normal[0] * xAxis[1] - normal[1] * xAxis[0],
  ];
  const angle = (at: [number, number, number]) => {
    const dx = at[0] - ox;
    const dy = at[1] - oy;
    const dz = at[2] - oz;
    const u = dx * xAxis[0] + dy * xAxis[1] + dz * xAxis[2];
    const v = dx * yAxis[0] + dy * yAxis[1] + dz * yAxis[2];
    return Math.atan2(v, u);
  };
  return sides.slice().sort((a, b) => {
    const delta = angle(a.at) - angle(b.at);
    if (Math.abs(delta) > 1e-9) return delta;
    return a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.at[2] - b.at[2];
  });
}

/**
 * A pull that comes within the meeting snap of another face lands on that face.
 * The other face may point back at the pull, or the same way, so either side of a part joins.
 */
function safeFaceCenter(face: Face): { x: number; y: number; z: number } {
  try {
    return face.center();
  } catch {
    try {
      const b = face.bbox();
      return {
        x: (b.min.x + b.max.x) * 0.5,
        y: (b.min.y + b.max.y) * 0.5,
        z: (b.min.z + b.max.z) * 0.5,
      };
    } catch {
      return { x: 0, y: 0, z: 0 };
    }
  }
}

function safeFaceNormal(face: Face, at?: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  try {
    return face.normalAt();
  } catch {
    if (at) {
      try {
        return face.normalAt([at.x, at.y, at.z]);
      } catch {
        // fall through
      }
    }
    return { x: 0, y: 0, z: 1 };
  }
}

function facePoint(face: Face): { x: number; y: number; z: number } {
  try {
    return face.interiorPoint();
  } catch {
    return safeFaceCenter(face);
  }
}

function perpBasis(normal: { x: number; y: number; z: number }) {
  const up = Math.abs(normal.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 };
  const ux = up.y * normal.z - up.z * normal.y;
  const uy = up.z * normal.x - up.x * normal.z;
  const uz = up.x * normal.y - up.y * normal.x;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  const u = { x: ux / uLen, y: uy / uLen, z: uz / uLen };
  const v = {
    x: normal.y * u.z - normal.z * u.y,
    y: normal.z * u.x - normal.x * u.z,
    z: normal.x * u.y - normal.y * u.x,
  };
  return { u, v };
}

function facePerpBox(
  face: Face,
  u: { x: number; y: number; z: number },
  v: { x: number; y: number; z: number },
) {
  const bb = face.bbox();
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const x of [bb.min.x, bb.max.x]) {
    for (const y of [bb.min.y, bb.max.y]) {
      for (const z of [bb.min.z, bb.max.z]) {
        const uu = x * u.x + y * u.y + z * u.z;
        const vv = x * v.x + y * v.y + z * v.z;
        if (uu < uMin) uMin = uu; if (uu > uMax) uMax = uu;
        if (vv < vMin) vMin = vv; if (vv > vMax) vMax = vv;
      }
    }
  }
  return { uMin, uMax, vMin, vMax };
}

function snapPullToMeetingFace(
  part: SmlibPart,
  face: Face,
  origin: { x: number; y: number; z: number },
  normal: { x: number; y: number; z: number },
  distance: number,
): number {
  const sign = Math.sign(distance) || 1;
  const dir = { x: normal.x * sign, y: normal.y * sign, z: normal.z * sign };
  const { u, v } = perpBasis(dir);
  const srcBox = facePerpBox(face, u, v);
  const sameGaps: number[] = [];
  const oppGaps: number[] = [];
  try {
    for (const item of part.faces()) {
      if (!item.isPlanar || item.equals(face)) continue;
      const on = item.normalAt();
      const normalAlign = on.x * normal.x + on.y * normal.y + on.z * normal.z;
      if (normalAlign < 0.999 && normalAlign > -0.999) continue;
      const isOpposing = normalAlign < -0.999;
      const itemBox = facePerpBox(item, u, v);
      const du = Math.max(0, srcBox.uMin - itemBox.uMax, itemBox.uMin - srcBox.uMax);
      const dv = Math.max(0, srcBox.vMin - itemBox.vMax, itemBox.vMin - srcBox.vMax);
      // Opposing faces only collide when their footprints overlap; same-facing walls snap flush when touching/adjacent.
      const maxPerpGap = isOpposing ? 0.1 : 1.0;
      if (du > maxPerpGap || dv > maxPerpGap) continue;
      const point = facePoint(item);
      const gap = (point.x - origin.x) * dir.x + (point.y - origin.y) * dir.y + (point.z - origin.z) * dir.z;
      if (gap > 0.05) {
        if (isOpposing) oppGaps.push(gap);
        else sameGaps.push(gap);
      }
    }
  } catch {
    return distance;
  }
  const absDist = Math.abs(distance);
  const oppLanded = landOnMeetingPlane(absDist, oppGaps, MEET_PLANE_MM);
  if (oppLanded !== absDist) return oppLanded * sign;
  if (distance <= 0) return distance;
  return landOnMeetingPlane(absDist, sameGaps, MEET_SNAP_MM) * sign;
}

/**
 * Move `face` and the fillets or chamfers on its boundary by `distance` along the
 * outward normal. A sharp face is joined the same way a sketch on that face is:
 * the face is extruded and fused, and the caller heals coplanar walls.
 * A blend stays the same shape: offsetting it would change its radius, and moving
 * only the flat face leaves the blend behind. The walls under the blends are
 * extended, not copied as a new block.
 */
function canDirectOffsetPositive(part: SmlibPart, group: Face[], seed: Face, distance: number): boolean {
  try {
    const normal = seed.normalAt();
    const origin = facePoint(seed);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const f of group) {
      const bb = f.bbox();
      if (bb.min.x < minX) minX = bb.min.x;
      if (bb.min.y < minY) minY = bb.min.y;
      if (bb.min.z < minZ) minZ = bb.min.z;
      if (bb.max.x > maxX) maxX = bb.max.x;
      if (bb.max.y > maxY) maxY = bb.max.y;
      if (bb.max.z > maxZ) maxZ = bb.max.z;
      for (const edge of f.edges()) {
        if (edge.convexity === 'concave') return false;
        const adj = [...edge.faces()];
        for (const other of adj) {
          if (group.some((g) => g.equals(other))) continue;
          if (other.isPlanar) {
            const on = other.normalAt();
            if (normal.x * on.x + normal.y * on.y + normal.z * on.z > 0.999) return false;
          }
        }
      }
    }
    const sx = minX + Math.min(0, normal.x * distance) - 0.1;
    const sy = minY + Math.min(0, normal.y * distance) - 0.1;
    const sz = minZ + Math.min(0, normal.z * distance) - 0.1;
    const ex = maxX + Math.max(0, normal.x * distance) + 0.1;
    const ey = maxY + Math.max(0, normal.y * distance) + 0.1;
    const ez = maxZ + Math.max(0, normal.z * distance) + 0.1;
    for (const other of part.faces()) {
      if (group.some((g) => g.equals(other))) continue;
      const bb = other.bbox();
      if (bb.max.x < sx || bb.min.x > ex || bb.max.y < sy || bb.min.y > ey || bb.max.z < sz || bb.min.z > ez) {
        continue;
      }
      const along = signedAlong(normal, facePoint(other), origin);
      if (along > 0.05 && along <= distance + 0.1) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function allAdjacentWallsOrthogonal(group: Face[], normal: { x: number; y: number; z: number }): boolean {
  try {
    for (const f of group) {
      for (const edge of f.edges()) {
        for (const other of edge.faces()) {
          if (group.some((g) => g.equals(other))) continue;
          if (other.isPlanar) {
            const on = other.normalAt();
            if (Math.abs(on.x * normal.x + on.y * normal.y + on.z * normal.z) > 0.02) return false;
          } else {
            const axis = other.axis;
            if (!axis) return false;
            const dir = axis.direction;
            const len = Math.hypot(dir.x, dir.y, dir.z);
            if (len < 1e-8) return false;
            const align = Math.abs((dir.x * normal.x + dir.y * normal.y + dir.z * normal.z) / len);
            if (align < 0.99) return false;
          }
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * General geometric fallback for pulling a planar face outward (+distance) when it meets
 * one or more slanted planar walls and SMLib's native `offsetFaces` refuses the solid.
 * Extrudes the face along its normal, trims any inward-leaning slanted walls (nWall · N > 0),
 * and fuses the exact slanted prism wedges for any outward-leaning slanted walls (nWall · N < 0).
 */
function pullSlantedFaceViaCollar(
  smlib: typeof import('@classcad/smlibwasm'),
  part: SmlibPart,
  face: Face,
  distance: number,
): SmlibPart | null {
  try {
    const n = face.normalAt();
    const bb = part.bbox();
    const span = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z, 20);
    const pad = span * 3;
    const beforeSolids = [...part.solids()].length;
    const inputStrict = part.isValid({ strict: true });

    const group = connectedPlanarFaces(part, face);
    const outerSlants: Array<{ origin: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } }> = [];
    const innerSlants: Array<{
      edge: Edge;
      normal: { x: number; y: number; z: number };
      dotN: number;
    }> = [];
    const slantedCyls: Array<{
      axisOrigin: { x: number; y: number; z: number };
      axisDir: { x: number; y: number; z: number };
      radius: number;
      faceCenter: { x: number; y: number; z: number };
      dotN: number;
    }> = [];
    const seenOuter = new Set<string>();
    const seenCyl = new Set<string>();

    for (const gf of group) {
      for (const edge of gf.edges()) {
        for (const other of edge.faces()) {
          if (group.some((g) => g.equals(other))) continue;
          if (other.isPlanar) {
            const wn = other.normalAt();
            const dotN = wn.x * n.x + wn.y * n.y + wn.z * n.z;
            if (Math.abs(dotN) <= 0.02 || Math.abs(dotN) >= 0.99) continue;
            if (dotN > 0.02) {
              const wo = facePoint(other);
              const key = `${Math.round(wn.x * 100)},${Math.round(wn.y * 100)},${Math.round(wn.z * 100)}:${Math.round((wo.x * wn.x + wo.y * wn.y + wo.z * wn.z) * 10)}`;
              if (!seenOuter.has(key)) {
                seenOuter.add(key);
                outerSlants.push({ origin: wo, normal: wn });
              }
            } else if (dotN < -0.02 && edge.geomType === 'line') {
              innerSlants.push({ edge, normal: wn, dotN });
            }
          } else if (other.geomType === 'cylinder') {
            try {
              const ax = other.axis;
              const rad = other.radius;
              if (!ax || !(rad > 1e-4)) continue;
              const dl = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
              if (dl < 1e-8) continue;
              let dx = ax.direction.x / dl;
              let dy = ax.direction.y / dl;
              let dz = ax.direction.z / dl;
              let dotN = dx * n.x + dy * n.y + dz * n.z;
              if (dotN < 0) {
                dx = -dx; dy = -dy; dz = -dz; dotN = -dotN;
              }
              if (dotN <= 0.05 || dotN >= 0.99) continue;
              const fc = other.center();
              const key = `${Math.round(ax.origin.x * 10)},${Math.round(ax.origin.y * 10)},${Math.round(ax.origin.z * 10)},${Math.round(rad * 100)}`;
              if (!seenCyl.has(key)) {
                seenCyl.add(key);
                slantedCyls.push({
                  axisOrigin: ax.origin,
                  axisDir: { x: dx, y: dy, z: dz },
                  radius: rad,
                  faceCenter: fc,
                  dotN,
                });
              }
            } catch {
              // Ignore degenerate cylinder metadata
            }
          }
        }
      }
    }
    if (outerSlants.length === 0 && innerSlants.length === 0 && slantedCyls.length === 0) {
      return null;
    }

    let ext = group[0].extrude(distance) as SmlibPart;
    for (const item of group.slice(1)) ext = ext.fuse(item.extrude(distance) as SmlibPart);

    const trimByOuterSlants = (solid: SmlibPart): SmlibPart => {
      let cur = solid;
      for (const slant of outerSlants) {
        const wn = slant.normal;
        const ref = Math.abs(wn.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
        const ux = wn.y * ref.z - wn.z * ref.y;
        const uy = wn.z * ref.x - wn.x * ref.z;
        const uz = wn.x * ref.y - wn.y * ref.x;
        const uLen = Math.hypot(ux, uy, uz);
        if (uLen < 1e-8) continue;
        const plane = new smlib.Plane(
          [slant.origin.x, slant.origin.y, slant.origin.z],
          [ux / uLen, uy / uLen, uz / uLen],
          [wn.x, wn.y, wn.z],
        );
        const halfBox = smlib
          .Polygon([-pad, -pad], [pad, -pad], [pad, pad], [-pad, pad])
          .on(plane)
          .extrude(pad) as SmlibPart;
        cur = cur.cut(halfBox);
      }
      return cur;
    };

    // 1. Fuse slightly-oversized slanted wedges for outward-leaning walls (nWall · N < 0)
    //    into `ext` BEFORE trimming so there are zero coplanar top/bottom/side faces during fuse.
    const zPad = Math.min(0.25, distance * 0.05);
    let addedWedge = false;
    for (const slant of innerSlants) {
      const wn = slant.normal;
      const hx = wn.x - slant.dotN * n.x;
      const hy = wn.y - slant.dotN * n.y;
      const hz = wn.z - slant.dotN * n.z;
      const hLen = Math.hypot(hx, hy, hz);
      if (hLen < 1e-6) continue;
      const hDir = { x: hx / hLen, y: hy / hLen, z: hz / hLen };
      const slope = -slant.dotN / hLen;
      const shift = distance * slope;
      if (!(shift > 1e-4)) continue;

      const sPt = slant.edge.start;
      const ePt = slant.edge.end;
      const ex = ePt.x - sPt.x;
      const ey = ePt.y - sPt.y;
      const ez = ePt.z - sPt.z;
      const eLen = Math.hypot(ex, ey, ez);
      if (!(eLen > 1e-4)) continue;
      const eDir: [number, number, number] = [ex / eLen, ey / eLen, ez / eLen];
      const cx = hDir.y * n.z - hDir.z * n.y;
      const cy = hDir.z * n.x - hDir.x * n.z;
      const cz = hDir.x * n.y - hDir.y * n.x;
      const rh = cx * eDir[0] + cy * eDir[1] + cz * eDir[2];
      const basePt = rh >= 0 ? sPt : ePt;
      const sweepDir: [number, number, number] = rh >= 0 ? eDir : [-eDir[0], -eDir[1], -eDir[2]];

      const sidePad = Math.min(0.5, eLen * 0.05);
      const backPad = Math.max(shift + 4.0, 6.0);
      const plane = new smlib.Plane(
        [
          basePt.x - sweepDir[0] * sidePad,
          basePt.y - sweepDir[1] * sidePad,
          basePt.z - sweepDir[2] * sidePad,
        ],
        [hDir.x, hDir.y, hDir.z],
        sweepDir,
      );
      const rawWedge = smlib
        .Polygon(
          [-backPad, -zPad],
          [-zPad * slope, -zPad],
          [shift + zPad * slope, distance + zPad],
          [-backPad, distance + zPad],
        )
        .on(plane)
        .extrude(eLen + 2 * sidePad) as SmlibPart;
      ext = ext.fuse(rawWedge);
      addedWedge = true;
    }

    // 2. Trim the combined extension cleanly along all outer slanted walls, slanted fillet cylinders, and [0, distance] along `n`.
    ext = trimByOuterSlants(ext);
    const faceOrigin = facePoint(face);
    for (const cyl of slantedCyls) {
      const D = cyl.axisDir;
      const A = cyl.axisOrigin;
      const R = cyl.radius;
      // Normal of the slanted plane through axis A perpendicular to D, facing +n (outward air).
      const sx = n.x - cyl.dotN * D.x;
      const sy = n.y - cyl.dotN * D.y;
      const sz = n.z - cyl.dotN * D.z;
      const sLen = Math.hypot(sx, sy, sz);
      if (sLen < 1e-6) continue;
      const sN: [number, number, number] = [sx / sLen, sy / sLen, sz / sLen];
      // Lateral axis perpendicular to both D and sN.
      const lx = D.y * sN[2] - D.z * sN[1];
      const ly = D.z * sN[0] - D.x * sN[2];
      const lz = D.x * sN[1] - D.y * sN[0];
      const lLen = Math.hypot(lx, ly, lz);
      if (lLen < 1e-6) continue;
      const lDir: [number, number, number] = [lx / lLen, ly / lLen, lz / lLen];
      // Project faceOrigin onto the cylinder axis to center the cylinder & air box around [z0, z0 + distance].
      const tStart = ((faceOrigin.x - A.x) * n.x + (faceOrigin.y - A.y) * n.y + (faceOrigin.z - A.z) * n.z) / cyl.dotN;
      const tSpan = distance / cyl.dotN;
      const tMargin = 4.0;
      const t0 = tStart - tMargin;
      const cylLen = tSpan + 2 * tMargin;
      const c0: [number, number, number] = [A.x + D.x * t0, A.y + D.y * t0, A.z + D.z * t0];

      // Build the extended exact cylinder solid along D.
      const cylPlane = new smlib.Plane(c0, lDir, [D.x, D.y, D.z]);
      const extCyl = smlib.Circle(R).on(cylPlane).extrude(cylLen) as SmlibPart;

      // Determine which lateral side of axis A the cylinder face sits on so the air box only trims this wall.
      const fcRel = (cyl.faceCenter.x - A.x) * lDir[0] + (cyl.faceCenter.y - A.y) * lDir[1] + (cyl.faceCenter.z - A.z) * lDir[2];
      const uMin = fcRel >= 0 ? -0.05 : -(R + 1.0);
      const uMax = fcRel >= 0 ? R + 1.0 : 0.05;
      // Local air box in front of the axis plane (along +sN), spanning [t0, t0 + cylLen] along D and [uMin, uMax] along lDir.
      const boxPlane = new smlib.Plane(c0, lDir, sN);
      // Note: boxPlane.yDir = sN × lDir = -D (or +D); check dot with D so v goes from 0 to cylLen along +D.
      const byx = sN[1] * lDir[2] - sN[2] * lDir[1];
      const byy = sN[2] * lDir[0] - sN[0] * lDir[2];
      const byz = sN[0] * lDir[1] - sN[1] * lDir[0];
      const byDotD = byx * D.x + byy * D.y + byz * D.z;
      const v0 = byDotD >= 0 ? 0 : -cylLen;
      const v1 = byDotD >= 0 ? cylLen : 0;
      const airBox = smlib
        .Polygon([uMin, v0], [uMax, v0], [uMax, v1], [uMin, v1])
        .on(boxPlane)
        .extrude(pad) as SmlibPart;
      const cylCutter = airBox.cut(extCyl);
      ext = ext.cut(cylCutter);
    }
    if (addedWedge) {
      const o = facePoint(face);
      const ref = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
      const ux = n.y * ref.z - n.z * ref.y;
      const uy = n.z * ref.x - n.x * ref.z;
      const uz = n.x * ref.y - n.y * ref.x;
      const uLen = Math.hypot(ux, uy, uz);
      if (uLen > 1e-8) {
        const uVec: [number, number, number] = [ux / uLen, uy / uLen, uz / uLen];
        const topCutPlane = new smlib.Plane(
          [o.x + n.x * distance, o.y + n.y * distance, o.z + n.z * distance],
          uVec,
          [n.x, n.y, n.z],
        );
        const topCut = smlib
          .Polygon([-pad, -pad], [pad, -pad], [pad, pad], [-pad, pad])
          .on(topCutPlane)
          .extrude(pad) as SmlibPart;
        ext = ext.cut(topCut);
        // Leave a tiny 0.05 mm embed below `o` so `part.fuse(ext)` has zero coplanar seam at `o`.
        const botCutPlane = new smlib.Plane(
          [o.x - n.x * 0.05, o.y - n.y * 0.05, o.z - n.z * 0.05],
          uVec,
          [-n.x, -n.y, -n.z],
        );
        const botCut = smlib
          .Polygon([-pad, -pad], [pad, -pad], [pad, pad], [-pad, pad])
          .on(botCutPlane)
          .extrude(pad) as SmlibPart;
        ext = ext.cut(botCut);
      }
    }

    const fused = part.fuse(ext);
    const fusedClean =
      fused.isValid({ strict: true }) ||
      (fused.isValid() && !fused.check().some((c) => !/EvalSTEP|EvalNurb/i.test(c.message)));
    if (
      fused.isValid() &&
      (!inputStrict || fusedClean) &&
      [...fused.solids()].length === beforeSolids &&
      Number.isFinite(fused.volume) &&
      fused.volume > part.volume + 1e-4
    ) {
      return fused;
    }
  } catch {
    // Fall through to caller's fallback
  }
  return null;
}

/**
 * Exact half-space wedge offset for a convex planar face bordered by planar neighbors
 * (works identically for concave pockets, convex bevels, 4-way valence corners, and
 * both inward push `distance < 0` and outward pull `distance > 0` when SMLib's native
 * `offsetFaces` fails to close the corner).
 */
function pullPlanarFaceByHalfspaces(
  smlib: typeof import('@classcad/smlibwasm'),
  part: SmlibPart,
  face: Face,
  distance: number,
): SmlibPart | null {
  try {
    if (!face.isPlanar || Math.abs(distance) < 1e-6) return null;
    const n = face.normalAt();
    const orig = facePoint(face);
    const neighbors = [...face.neighbors()];
    if (neighbors.length < 3) return null;

    // Collect every vertex of `face` to verify convexity against each neighbor plane,
    // and also include any planar face touching a 4+ valence corner vertex of `face`
    // so the cut/fuse overshoot (`eps`) never nibbles micro-slivers at multi-face corners.
    const faceVerts: { x: number; y: number; z: number }[] = [];
    for (const edge of face.edges()) {
      faceVerts.push(edge.start, edge.end);
    }
    if (faceVerts.length < 3) return null;

    const clipPlanes: Array<{ point: [number, number, number]; cutNormal: [number, number, number]; face?: Face }> = [];
    const clipCylinders: Array<{
      origin: [number, number, number];
      dir: [number, number, number];
      radius: number;
      outside: boolean;
    }> = [];
    type ConcaveFilletExt = {
      origin: [number, number, number];
      dir: [number, number, number];
      radius: number;
      fA: Face;
      fB: Face;
      nA: [number, number, number];
      nB: [number, number, number];
    };
    const concaveFillets: ConcaveFilletExt[] = [];

    // Pre-detect concave fillet cylinders running into `face` (e.g. a floor-wall fillet
    // whose end meets a slanted drain-slot wall being pushed/pulled outward).
    if (distance > 0) {
      for (const nb of neighbors) {
        if (nb.isPlanar || nb.geomType !== 'cylinder') continue;
        try {
          const ax = nb.axis;
          const rad = nb.radius;
          if (!ax || !(rad > 1e-4)) continue;
          const dLen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
          if (dLen <= 1e-8) continue;
          const dx = ax.direction.x / dLen;
          const dy = ax.direction.y / dLen;
          const dz = ax.direction.z / dLen;
          const dotAxis = Math.abs(dx * n.x + dy * n.y + dz * n.z);
          if (dotAxis < 0.01) continue;
          const fc = facePoint(nb);
          const rx = fc.x - ax.origin.x;
          const ry = fc.y - ax.origin.y;
          const rz = fc.z - ax.origin.z;
          const proj = rx * dx + ry * dy + rz * dz;
          const radX = rx - dx * proj;
          const radY = ry - dy * proj;
          const radZ = rz - dz * proj;
          const cn = nb.normalAt([fc.x, fc.y, fc.z]);
          // Concave cylinder: outward solid normal points TOWARD the cylinder axis.
          if (cn.x * radX + cn.y * radY + cn.z * radZ >= 0) continue;
          const tangentPlanes = [...nb.neighbors()].filter((p) => {
            if (!p.isPlanar || p.equals(face)) return false;
            const pn = p.normalAt();
            if (Math.abs(pn.x * dx + pn.y * dy + pn.z * dz) > 0.02) return false;
            const pp = facePoint(p);
            const distToAxis = (ax.origin.x - pp.x) * pn.x + (ax.origin.y - pp.y) * pn.y + (ax.origin.z - pp.z) * pn.z;
            return Math.abs(distToAxis - rad) < 0.08;
          });
          if (tangentPlanes.length === 2) {
            const pA = tangentPlanes[0]!;
            const pB = tangentPlanes[1]!;
            const nA = pA.normalAt();
            const nB = pB.normalAt();
            concaveFillets.push({
              origin: [ax.origin.x, ax.origin.y, ax.origin.z],
              dir: [dx, dy, dz],
              radius: rad,
              fA: pA,
              fB: pB,
              nA: [nA.x, nA.y, nA.z],
              nB: [nB.x, nB.y, nB.z],
            });
          }
        } catch {
          // ignore
        }
      }
    }

    const addClipPlane = (nb: Face, required: boolean): boolean => {
      if (!nb.isPlanar) {
        if (distance > 0 && required && nb.geomType === 'cylinder') {
          try {
            const ax = nb.axis;
            const rad = nb.radius;
            if (ax && rad > 1e-4) {
              const dLen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
              if (dLen > 1e-8) {
                const dx = ax.direction.x / dLen;
                const dy = ax.direction.y / dLen;
                const dz = ax.direction.z / dLen;
                const dotAxis = Math.abs(dx * n.x + dy * n.y + dz * n.z);
                if (dotAxis < 0.01) {
                  // Cylinder axis is parallel to `face` (perpendicular to `n`): clip wedge against cylinder.
                  const rx = orig.x - ax.origin.x;
                  const ry = orig.y - ax.origin.y;
                  const rz = orig.z - ax.origin.z;
                  const proj = rx * dx + ry * dy + rz * dz;
                  const radDist = Math.hypot(rx - dx * proj, ry - dy * proj, rz - dz * proj);
                  if (Math.abs(radDist - rad) > 1e-4) {
                    clipCylinders.push({
                      origin: [ax.origin.x, ax.origin.y, ax.origin.z],
                      dir: [dx, dy, dz],
                      radius: rad,
                      outside: radDist > rad,
                    });
                    return true;
                  }
                } else {
                  // Small tangent blend cylinder (e.g. a fillet along an adjacent planar wall):
                  // allow it when its two planar neighbors are already bounding `face`.
                  const planarNbs = [...nb.neighbors()].filter((n2) => n2.isPlanar && !n2.equals(face));
                  if (planarNbs.length >= 2) {
                    for (const pnb of planarNbs) addClipPlane(pnb, false);
                    return true;
                  }
                }
              }
            }
          } catch {
            // fall through
          }
        }
        return !required;
      }
      const mn = nb.normalAt();
      const dotN = Math.abs(mn.x * n.x + mn.y * n.y + mn.z * n.z);
      if (dotN > 0.999) return true;
      const mp = facePoint(nb);
      const side = (orig.x - mp.x) * mn.x + (orig.y - mp.y) * mn.y + (orig.z - mp.z) * mn.z;
      if (Math.abs(side) < 1e-5) return true;
      const s = side > 0 ? 1 : -1;
      const matchingConcaveFillet = concaveFillets.find((cf) => cf.fA.equals(nb) || cf.fB.equals(nb));
      for (const v of faceVerts) {
        const vs = ((v.x - mp.x) * mn.x + (v.y - mp.y) * mn.y + (v.z - mp.z) * mn.z) * s;
        if (vs < -0.05) {
          // If `nb` is one of the two tangent planar faces of a concave fillet running into
          // `face`, vertices on the fillet arc naturally extend up to `radius` past `nb`.
          if (matchingConcaveFillet && vs >= -(matchingConcaveFillet.radius + 0.1)) {
            continue;
          }
          // On outward pulls (distance > 0), a small concave-corner blend/notch cap (e.g. from
          // an adjacent fillet ending on `face`) can be non-convex relative to `face` without
          // being an outer bounding wall; skip it so the outer planes/cylinders trim the wedge.
          // Never skip bounding neighbors on inward cuts (distance < 0) or the cut wedge could
          // chew past an unclipped side into the rest of the solid.
          if (distance > 0 && required && nb.area < face.area * 0.25) {
            return true;
          }
          return !required;
        }
      }
      const cn: [number, number, number] = [-mn.x * s, -mn.y * s, -mn.z * s];
      if (!required) {
        // A vertex-only peer (does not share an edge with `face`, e.g. an adjacent fillet end-cap)
        // must never clip off the forward travel direction of the pulled face.
        const pullSign = distance > 0 ? 1 : -1;
        const cutDotPull = (cn[0] * n.x + cn[1] * n.y + cn[2] * n.z) * pullSign;
        if (cutDotPull > 0.05) return true;
      }
      clipPlanes.push({
        point: [mp.x, mp.y, mp.z],
        cutNormal: cn,
        face: nb,
      });
      return true;
    };

    for (const nb of neighbors) {
      if (!addClipPlane(nb, true)) return null;
    }
    if (clipPlanes.length + clipCylinders.length < 3) return null;

    // Also include planar faces sharing a corner vertex with `face` (4+ valence corners)
    const vertexPeers: Face[] = [];
    for (const candidate of part.faces()) {
      if (candidate.equals(face) || !candidate.isPlanar) continue;
      if (neighbors.some((nb) => nb.equals(candidate))) continue;
      let touches = false;
      for (const edge of candidate.edges()) {
        for (const v of faceVerts) {
          if (
            Math.hypot(edge.start.x - v.x, edge.start.y - v.y, edge.start.z - v.z) < 1e-3 ||
            Math.hypot(edge.end.x - v.x, edge.end.y - v.y, edge.end.z - v.z) < 1e-3
          ) {
            touches = true;
            break;
          }
        }
        if (touches) break;
      }
      if (touches) vertexPeers.push(candidate);
    }
    for (const peer of vertexPeers) {
      addClipPlane(peer, false);
    }

    const makePlane = (p: [number, number, number], nz: [number, number, number]) => {
      const len = Math.hypot(nz[0], nz[1], nz[2]);
      const z: [number, number, number] = [nz[0] / len, nz[1] / len, nz[2] / len];
      const ref: [number, number, number] = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
      const xx = ref[1] * z[2] - ref[2] * z[1];
      const xy = ref[2] * z[0] - ref[0] * z[2];
      const xz = ref[0] * z[1] - ref[1] * z[0];
      const xl = Math.hypot(xx, xy, xz);
      return new smlib.Plane(p, [xx / xl, xy / xl, xz / xl], z);
    };

    const bb = face.bbox();
    const faceSpan = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z, 1);
    const span = Math.max(faceSpan, Math.abs(distance) * 4, 20) * 3;
    const eps = Math.min(0.02, Math.abs(distance) * 0.25);
    const zMin = distance < 0 ? distance : -eps;
    const zMax = distance < 0 ? eps : distance;
    const slabH = zMax - zMin;
    const slabPlane = makePlane(
      [orig.x + n.x * zMin, orig.y + n.y * zMin, orig.z + n.z * zMin],
      [n.x, n.y, n.z],
    );
    let wedge = smlib.Rectangle(span, span).on(slabPlane).extrude(slabH);

    for (const cp of clipPlanes) {
      const cutPlane = makePlane(cp.point, cp.cutNormal);
      const halfCut = smlib.Rectangle(span * 2, span * 2).on(cutPlane).extrude(span * 2);
      wedge = wedge.cut(halfCut);
      if (!wedge.isValid() || wedge.volume < 1e-9) return null;
    }
    const keepLumpNearFace = (shape: SmlibPart): SmlibPart => {
      const lumps = [...shape.solids()];
      if (lumps.length <= 1) return shape;
      const probe: [number, number, number] = [
        orig.x + n.x * Math.min(Math.abs(distance) * 0.1, 0.5) * Math.sign(distance),
        orig.y + n.y * Math.min(Math.abs(distance) * 0.1, 0.5) * Math.sign(distance),
        orig.z + n.z * Math.min(Math.abs(distance) * 0.1, 0.5) * Math.sign(distance),
      ];
      let best = lumps[0]!;
      let bestDist = Infinity;
      for (const lump of lumps) {
        if (lump.contains(probe, 1e-2)) return lump;
        const lb = lump.bbox();
        const dx = Math.max(lb.min.x - orig.x, 0, orig.x - lb.max.x);
        const dy = Math.max(lb.min.y - orig.y, 0, orig.y - lb.max.y);
        const dz = Math.max(lb.min.z - orig.z, 0, orig.z - lb.max.z);
        const d = Math.hypot(dx, dy, dz);
        if (d < bestDist) {
          bestDist = d;
          best = lump;
        }
      }
      return best;
    };

    for (const cc of clipCylinders) {
      const cylStart: [number, number, number] = [
        cc.origin[0] - cc.dir[0] * span,
        cc.origin[1] - cc.dir[1] * span,
        cc.origin[2] - cc.dir[2] * span,
      ];
      const cylPlane = makePlane(cylStart, cc.dir);
      const cylSolid = smlib.Circle(cc.radius).on(cylPlane).extrude(span * 2);
      wedge = cc.outside ? wedge.cut(cylSolid) : wedge.intersect(cylSolid);
      wedge = keepLumpNearFace(wedge);
      if (!wedge.isValid() || wedge.volume < 1e-9) return null;
    }

    // Extend any concave fillet cylinder that runs into `face` across the same [zMin, zMax]
    // slab and outer clip bounds, and fuse it into `wedge` so the fillet moves seamlessly
    // along with the pushed/pulled face instead of leaving a step.
    for (const cf of concaveFillets) {
      try {
        const rad = cf.radius;
        const sink = Math.min(0.05, rad * 0.1);
        const axDot = (orig.x - cf.origin[0]) * cf.dir[0] + (orig.y - cf.origin[1]) * cf.dir[1] + (orig.z - cf.origin[2]) * cf.dir[2];
        const cBall: [number, number, number] = [
          cf.origin[0] + cf.dir[0] * axDot,
          cf.origin[1] + cf.dir[1] * axDot,
          cf.origin[2] + cf.dir[2] * axDot,
        ];
        const qA: [number, number, number] = [cBall[0] - cf.nA[0] * rad, cBall[1] - cf.nA[1] * rad, cBall[2] - cf.nA[2] * rad];
        const qB: [number, number, number] = [cBall[0] - cf.nB[0] * rad, cBall[1] - cf.nB[1] * rad, cBall[2] - cf.nB[2] * rad];
        const cosPhi = Math.max(-0.999, Math.min(0.999, cf.nA[0] * cf.nB[0] + cf.nA[1] * cf.nB[1] + cf.nA[2] * cf.nB[2]));
        const sinHalf = Math.sin(Math.acos(cosPhi) * 0.5);
        if (sinHalf < 1e-4) continue;
        const bx = cf.nA[0] + cf.nB[0];
        const by = cf.nA[1] + cf.nB[1];
        const bz = cf.nA[2] + cf.nB[2];
        const bLen = Math.hypot(bx, by, bz) || 1;
        const bis: [number, number, number] = [bx / bLen, by / bLen, bz / bLen];
        const arcMid: [number, number, number] = [cBall[0] - bis[0] * rad, cBall[1] - bis[1] * rad, cBall[2] - bis[2] * rad];
        const cornerDist = rad / Math.cos(Math.acos(cosPhi) * 0.5);
        const cornerPt: [number, number, number] = [
          cBall[0] - bis[0] * cornerDist,
          cBall[1] - bis[1] * cornerDist,
          cBall[2] - bis[2] * cornerDist,
        ];
        const pCorner: [number, number, number] = [
          cornerPt[0] - (cf.nA[0] + cf.nB[0]) * sink,
          cornerPt[1] - (cf.nA[1] + cf.nB[1]) * sink,
          cornerPt[2] - (cf.nA[2] + cf.nB[2]) * sink,
        ];
        const qAs: [number, number, number] = [qA[0] - cf.nA[0] * sink, qA[1] - cf.nA[1] * sink, qA[2] - cf.nA[2] * sink];
        const qBs: [number, number, number] = [qB[0] - cf.nB[0] * sink, qB[1] - cf.nB[1] * sink, qB[2] - cf.nB[2] * sink];
        const sh: [number, number, number] = [-cf.dir[0] * span, -cf.dir[1] * span, -cf.dir[2] * span];
        const add3 = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
        const fWire = new smlib.Wire([
          smlib.ThreePointArc(add3(qA, sh), add3(arcMid, sh), add3(qB, sh)),
          smlib.Line(add3(qB, sh), add3(qBs, sh)),
          smlib.Line(add3(qBs, sh), add3(pCorner, sh)),
          smlib.Line(add3(pCorner, sh), add3(qAs, sh)),
          smlib.Line(add3(qAs, sh), add3(qA, sh)),
        ]);
        let fPrism = fWire.toSketch().extrude(span * 2);
        const fbb = fPrism.bbox();
        if (
          cBall[0] < fbb.min.x - 1 || cBall[0] > fbb.max.x + 1 ||
          cBall[1] < fbb.min.y - 1 || cBall[1] > fbb.max.y + 1 ||
          cBall[2] < fbb.min.z - 1 || cBall[2] > fbb.max.z + 1
        ) {
          fPrism = fWire.toSketch().extrude(-span * 2);
        }
        // Clip fPrism to the [zMin, zMax] slab along `face` normal `n`.
        const backCut = smlib.Rectangle(span * 2, span * 2).on(
          makePlane([orig.x + n.x * zMin, orig.y + n.y * zMin, orig.z + n.z * zMin], [-n.x, -n.y, -n.z]),
        ).extrude(span * 2);
        const frontCut = smlib.Rectangle(span * 2, span * 2).on(
          makePlane([orig.x + n.x * zMax, orig.y + n.y * zMax, orig.z + n.z * zMax], [n.x, n.y, n.z]),
        ).extrude(span * 2);
        fPrism = fPrism.cut(backCut).cut(frontCut);
        for (const cp of clipPlanes) {
          if (cp.face && (cp.face.equals(cf.fA) || cp.face.equals(cf.fB))) continue;
          const halfCut = smlib.Rectangle(span * 2, span * 2).on(makePlane(cp.point, cp.cutNormal)).extrude(span * 2);
          fPrism = fPrism.cut(halfCut);
        }
        for (const cc of clipCylinders) {
          const cylStart: [number, number, number] = [
            cc.origin[0] - cc.dir[0] * span,
            cc.origin[1] - cc.dir[1] * span,
            cc.origin[2] - cc.dir[2] * span,
          ];
          const cylSolid = smlib.Circle(cc.radius).on(makePlane(cylStart, cc.dir)).extrude(span * 2);
          fPrism = cc.outside ? fPrism.cut(cylSolid) : fPrism.intersect(cylSolid);
          fPrism = keepLumpNearFace(fPrism);
        }
        if (fPrism.isValid() && fPrism.volume > 1e-6) {
          wedge = wedge.fuse(fPrism);
        }
      } catch {
        // ignore
      }
    }

    const beforeSolids = [...part.solids()].length;
    const beforeVol = part.volume;
    const inputStrict = part.isValid({ strict: true });
    let out = distance < 0 ? part.cut(wedge) : part.fuse(wedge);
    if (!out.isValid() || [...out.solids()].length !== beforeSolids) return null;
    if (inputStrict && !out.isValid({ strict: true })) return null;
    if (distance < 0 ? out.volume >= beforeVol - 1e-5 : out.volume <= beforeVol + 1e-5) return null;

    // Preserve the original face name on the moved plane so downstream refs stay stable.
    const origName = face.name;
    if (origName) {
      const targetC = n.x * orig.x + n.y * orig.y + n.z * orig.z + distance;
      const movedFaces = [...out.faces()].filter((f) => {
        if (!f.isPlanar) return false;
        const fn = f.normalAt();
        if (fn.x * n.x + fn.y * n.y + fn.z * n.z < 0.999) return false;
        const fc = facePoint(f);
        const c = fn.x * fc.x + fn.y * fc.y + fn.z * fc.z;
        return Math.abs(c - targetC) < 0.05;
      });
      if (movedFaces.length > 0) {
        out = out.named(origName, { faces: movedFaces });
      }
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Fallback cut for negative planar offsets when SMLib's `offsetFaces` fails or flips volume
 * (for example, pulling a planar slot wall bounded by concentric curved cylinders).
 * Extrudes `face` by `distance`, then pads only planar tool side faces (and the front cap)
 * that face into verified open air so the cut exits cleanly past curved bounding walls
 * without ever crossing a gap into another solid wall.
 */
function cutPlanarFaceAirPadded(
  part: SmlibPart,
  face: Face,
  distance: number,
): SmlibPart | null {
  try {
    if (!face.isPlanar || !(distance < -1e-6)) return null;
    const baseVol = part.volume;
    const baseSolids = [...part.solids()].length;
    const inputStrict = part.isValid({ strict: true });
    const rawN = face.normalAt();
    const nLen = Math.hypot(rawN.x, rawN.y, rawN.z);
    if (nLen < 1e-8) return null;
    const n = { x: rawN.x / nLen, y: rawN.y / nLen, z: rawN.z / nLen };
    const orig = facePoint(face);
    const absDist = Math.abs(distance);
    const expectedVol = face.area * absDist;
    if (!Number.isFinite(expectedVol) || expectedVol <= 1e-6) return null;

    const tool0 = face.extrude(distance);
    if (!tool0.isValid() || !Number.isFinite(tool0.volume) || tool0.volume <= 1e-6) return null;

    const isOutside = (pt: [number, number, number]): boolean => {
      try {
        return part.classify(pt)[0] === 'outside';
      } catch {
        return false;
      }
    };

    const padCandidates = [
      Math.min(2.0, Math.max(0.5, absDist * 3)),
      Math.min(1.0, Math.max(0.3, absDist * 1.5)),
      0.25,
      0.1,
    ];

    let extTool = tool0;
    const toolFaces = [...tool0.faces()];
    for (const tf of toolFaces) {
      if (!tf.isPlanar) continue;
      const rawTn = tf.normalAt();
      const tnLen = Math.hypot(rawTn.x, rawTn.y, rawTn.z);
      if (tnLen < 1e-8) continue;
      const tn = { x: rawTn.x / tnLen, y: rawTn.y / tnLen, z: rawTn.z / tnLen };
      const dotN = tn.x * n.x + tn.y * n.y + tn.z * n.z;

      if (Math.abs(dotN) < 0.05) {
        const tc = tf.center();
        const samples: { x: number; y: number; z: number }[] = [tc];
        try {
          const verts = [...tf.vertices()];
          const vStep = Math.max(1, Math.floor(verts.length / 8));
          for (let vi = 0; vi < verts.length; vi += vStep) {
            const p = verts[vi]!.point;
            samples.push({
              x: p.x * 0.98 + tc.x * 0.02,
              y: p.y * 0.98 + tc.y * 0.02,
              z: p.z * 0.98 + tc.z * 0.02,
            });
          }
        } catch {
          // Keep remaining samples.
        }
        try {
          const edges = [...tf.edges()];
          const eStep = Math.max(1, Math.floor(edges.length / 8));
          for (let ei = 0; ei < edges.length; ei += eStep) {
            const ec = edges[ei]!.center();
            samples.push({
              x: ec.x * 0.98 + tc.x * 0.02,
              y: ec.y * 0.98 + tc.y * 0.02,
              z: ec.z * 0.98 + tc.z * 0.02,
            });
          }
        } catch {
          // Keep remaining samples.
        }
        const openAt = (d: number) =>
          samples.every((s) => isOutside([s.x + tn.x * d, s.y + tn.y * d, s.z + tn.z * d]));
        if (!openAt(0.05)) continue;
        let safePad = 0;
        for (const cand of padCandidates) {
          if (cand > 0.05 && openAt(cand * 0.5) && openAt(cand)) {
            safePad = cand;
            break;
          }
        }
        if (safePad > 0) {
          try {
            const fused = extTool.fuse(tf.extrude(safePad));
            if (fused.isValid() && Number.isFinite(fused.volume) && fused.volume > extTool.volume) {
              extTool = fused;
            }
          } catch {
            // Keep previous extTool.
          }
        }
      } else if (dotN > 0.999) {
        const tp = facePoint(tf);
        const along = (tp.x - orig.x) * n.x + (tp.y - orig.y) * n.y + (tp.z - orig.z) * n.z;
        if (Math.abs(along) < 0.05) {
          const fc = face.center();
          if (isOutside([fc.x + n.x * 0.05, fc.y + n.y * 0.05, fc.z + n.z * 0.05])) {
            try {
              const fused = extTool.fuse(tf.extrude(0.05));
              if (fused.isValid() && Number.isFinite(fused.volume) && fused.volume > extTool.volume) {
                extTool = fused;
              }
            } catch {
              // Keep previous extTool.
            }
          }
        }
      }
    }

    const cut = part.cut(extTool);
    if (!cut.isValid()) return null;
    if (inputStrict && !cut.isValid({ strict: true })) return null;
    if ([...cut.solids()].length !== baseSolids) return null;
    if (!Number.isFinite(cut.volume) || cut.volume >= baseVol - 1e-5) return null;
    const removed = baseVol - cut.volume;
    if (removed > expectedVol * 1.5 + 1.0 || removed < expectedVol * 0.25 - 0.5) return null;

    let out = mergeSmoothSplits(cut, undefined, 1e-4);
    if (inputStrict && !out.isValid({ strict: true })) {
      out = cut;
    }

    const origName = face.name;
    if (origName) {
      const targetPos = orig.x * n.x + orig.y * n.y + orig.z * n.z + distance;
      const tb = extTool.bbox();
      const pad = 0.5;
      const movedFaces = [...out.faces()].filter((f) => {
        if (!f.isPlanar) return false;
        const fn = f.normalAt();
        if (fn.x * n.x + fn.y * n.y + fn.z * n.z <= 0.999) return false;
        const fp = facePoint(f);
        if (Math.abs(fp.x * n.x + fp.y * n.y + fp.z * n.z - targetPos) >= 0.05) return false;
        const fb = f.bbox();
        return (
          fb.max.x >= tb.min.x - pad &&
          fb.min.x <= tb.max.x + pad &&
          fb.max.y >= tb.min.y - pad &&
          fb.min.y <= tb.max.y + pad &&
          fb.max.z >= tb.min.z - pad &&
          fb.min.z <= tb.max.z + pad
        );
      });
      if (movedFaces.length > 0) {
        out = out.named(origName, { faces: movedFaces });
      }
    }
    return out;
  } catch {
    return null;
  }
}

function pullSharpFace(
  smlib: typeof import('@classcad/smlibwasm'),
  part: SmlibPart,
  face: Face,
  distance: number,
  meta?: { directSharpPlanar?: boolean },
): SmlibPart {
  if (face.isPlanar) {
    const group = connectedPlanarFaces(part, face);
    const normal = face.normalAt();
    const ortho = allAdjacentWallsOrthogonal(group, normal);
    // Kernos 0.6.4+ implements a zero-boolean C++ fast path in offsetFaces for orthogonal
    // planar pulls when no non-moved vertex lies in the swept slab. Prefer it on heavy
    // strictly-valid solids (>24 faces) where a 3D boolean fuse/cut would intersect many faces;
    // on large non-strict multi-body solids (>80 faces), skip edit_faces to avoid WASM OOB crashes.
    const sdx = normal.x * distance;
    const sdy = normal.y * distance;
    const sdz = normal.z * distance;
    const withinPullBox = (cand: SmlibPart): boolean => {
      const beforeBox = part.bbox();
      const cb = cand.bbox();
      const px = Math.abs(normal.x) > 0.99 ? 0.5 : Math.max(15.0, Math.abs(distance) * 5);
      const py = Math.abs(normal.y) > 0.99 ? 0.5 : Math.max(15.0, Math.abs(distance) * 5);
      const pz = Math.abs(normal.z) > 0.99 ? 0.5 : Math.max(15.0, Math.abs(distance) * 5);
      return !(
        cb.min.x < beforeBox.min.x + Math.min(0, sdx) - px ||
        cb.max.x > beforeBox.max.x + Math.max(0, sdx) + px ||
        cb.min.y < beforeBox.min.y + Math.min(0, sdy) - py ||
        cb.max.y > beforeBox.max.y + Math.max(0, sdy) + py ||
        cb.min.z < beforeBox.min.z + Math.min(0, sdz) - pz ||
        cb.max.z > beforeBox.max.z + Math.max(0, sdz) + pz
      );
    };
    if (
      ortho &&
      part.faces().length > 24 &&
      (part.faces().length <= 80 || part.isValid({ strict: true })) &&
      (distance < 0 || canDirectOffsetPositive(part, group, face, distance))
    ) {
      try {
        const direct = part.offsetFaces(group, distance);
        if (direct.faces().length === part.faces().length && withinPullBox(direct)) {
          if (meta) meta.directSharpPlanar = true;
          return direct;
        }
      } catch {
        // Fall through to extrude + fuse/cut
      }
    }
    if (distance > 0) {
      // Non-orthogonal (drafted/slanted/pocket) walls use offsetFaces so pulling outward
      // is the exact geometric mirror opposite of pushing inward (sliding cleanly along
      // adjacent slanted/chamfered walls instead of extruding a straight rectangular step).
      if (!ortho) {
        if (part.faces().length <= 80 || part.isValid({ strict: true })) {
          const beforeSolids = [...part.solids()].length;
          try {
            const direct = part.offsetFaces(group, distance);
            if (
              direct.isValid() &&
              withinPullBox(direct) &&
              Number.isFinite(direct.volume) &&
              direct.volume > part.volume + 1e-4 &&
              direct.faces().length <= part.faces().length &&
              [...direct.solids()].length === beforeSolids
            ) {
              return direct;
            }
          } catch {
            // Fall through to collar-slice slanted pull (when unobstructed), then extrude + fuse
          }
        }
        if (canDirectOffsetPositive(part, group, face, distance)) {
          const viaCollar = pullSlantedFaceViaCollar(smlib, part, face, distance);
          if (viaCollar) return viaCollar;
        }
        const viaHalfspaces = pullPlanarFaceByHalfspaces(smlib, part, face, distance);
        if (viaHalfspaces) return viaHalfspaces;
      }
      try {
        let tool = group[0].extrude(distance);
        for (const item of group.slice(1)) tool = tool.fuse(item.extrude(distance));
        return part.fuse(tool);
      } catch {
        try {
          return part.offsetFaces(group, distance);
        } catch {
          return part.offsetFaces([face], distance);
        }
      }
    }
    if (ortho && distance < 0) {
      try {
        let tool = group[0].extrude(distance);
        for (const item of group.slice(1)) tool = tool.fuse(item.extrude(distance));
        const cut = part.cut(tool);
        if (cut.isValid() && cut.faces().length > 0) return cut;
      } catch {
        // Fall through to offsetFaces
      }
    }
    try {
      return part.offsetFaces(group, distance);
    } catch {
      try {
        return part.offsetFaces([face], distance);
      } catch (offsetErr) {
        if (!ortho) {
          const viaHalfspaces = pullPlanarFaceByHalfspaces(smlib, part, face, distance);
          if (viaHalfspaces) return viaHalfspaces;
        }
        if (distance < 0) {
          const airCut = cutPlanarFaceAirPadded(part, face, distance);
          if (airCut) return airCut;
        }
        throw offsetErr;
      }
    }
  }
  return part.offsetFaces([face], distance);
}

function offsetCylindricalFaceBoolean(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  face: Face,
  distance: number,
): SmlibPart | null {
  if (face.geomType !== 'cylinder') return null;
  let axis: { origin: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } } | undefined;
  let r0: number;
  try {
    axis = face.axis;
    r0 = face.radius;
  } catch {
    return null;
  }
  if (!axis || !(r0 > 1e-4)) return null;
  const dLen = Math.hypot(axis.direction.x, axis.direction.y, axis.direction.z);
  if (dLen < 1e-8) return null;
  const d = {
    x: axis.direction.x / dLen,
    y: axis.direction.y / dLen,
    z: axis.direction.z / dLen,
  };
  const axOrig = axis.origin;

  const sampleOutwardSign = (): number | null => {
    const candidates: { x: number; y: number; z: number }[] = [facePoint(face)];
    try {
      for (const e of face.edges()) {
        candidates.push(e.center());
        if (candidates.length >= 8) break;
      }
    } catch {
      // ignore edge iteration issues
    }
    for (const pt of candidates) {
      try {
        const rx = pt.x - axOrig.x;
        const ry = pt.y - axOrig.y;
        const rz = pt.z - axOrig.z;
        const proj = rx * d.x + ry * d.y + rz * d.z;
        const radX = rx - d.x * proj;
        const radY = ry - d.y * proj;
        const radZ = rz - d.z * proj;
        if (Math.hypot(radX, radY, radZ) <= 1e-6) continue;
        const n = face.normalAt([pt.x, pt.y, pt.z]);
        return radX * n.x + radY * n.y + radZ * n.z >= 0 ? 1 : -1;
      } catch {
        // try next sample
      }
    }
    return null;
  };

  const s = sampleOutwardSign();
  if (s === null) return null;
  const r1 = r0 + s * distance;
  if (!(r1 > 1e-4)) return null;

  const { u, v } = perpBasis(d);
  let tMin = Infinity;
  let tMax = -Infinity;
  const angles: number[] = [];
  for (const e of face.edges()) {
    for (let k = 0; k <= 64; k++) {
      try {
        const pt = e.pointAt(k / 64);
        const rx = pt.x - axOrig.x;
        const ry = pt.y - axOrig.y;
        const rz = pt.z - axOrig.z;
        const t = rx * d.x + ry * d.y + rz * d.z;
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
        const pu = rx * u.x + ry * u.y + rz * u.z;
        const pv = rx * v.x + ry * v.y + rz * v.z;
        if (Math.hypot(pu, pv) > 1e-5) {
          angles.push(Math.atan2(pv, pu));
        }
      } catch {
        // skip sample
      }
    }
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax - tMin <= 1e-5 || angles.length < 2) {
    return null;
  }

  angles.sort((a, b) => a - b);
  let maxGap = -1;
  let gapAfterIdx = 0;
  for (let i = 0; i < angles.length; i++) {
    const nextAngle = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI;
    const gap = nextAngle - angles[i];
    if (gap > maxGap) {
      maxGap = gap;
      gapAfterIdx = i;
    }
  }
  const isFullCircle = maxGap < 0.12;
  const thetaStart = isFullCircle ? 0 : angles[(gapAfterIdx + 1) % angles.length];
  const span = isFullCircle ? 2 * Math.PI : 2 * Math.PI - maxGap;
  if (!(span > 1e-4)) return null;
  const thetaEnd = thetaStart + span;

  const ptAt = (t: number, ang: number, rad: number): [number, number, number] => {
    const cA = Math.cos(ang);
    const sA = Math.sin(ang);
    const ru = rad * cA;
    const rv = rad * sA;
    return [
      axOrig.x + d.x * t + u.x * ru + v.x * rv,
      axOrig.y + d.y * t + u.y * ru + v.y * rv,
      axOrig.z + d.z * t + u.z * ru + v.z * rv,
    ];
  };

  const tMid = 0.5 * (tMin + tMax);
  const midAngle = isFullCircle ? 0 : 0.5 * (thetaStart + thetaEnd);
  const rMid = 0.5 * (r0 + r1);

  const isOutside = (pt: [number, number, number]): boolean => {
    try {
      return solid.classify(pt)[0] === 'outside';
    } catch {
      return false;
    }
  };
  const isInside = (pt: [number, number, number]): boolean => {
    try {
      return solid.classify(pt)[0] === 'inside';
    } catch {
      return false;
    }
  };

  const sampleAngles: number[] = isFullCircle
    ? [0, 1, 2, 3, 4, 5, 6, 7].map((k) => (k * Math.PI) / 4)
    : [thetaStart + span * 0.15, midAngle, thetaEnd - span * 0.15];

  const allOutsideAt = (tVal: number, rad: number) =>
    sampleAngles.every((ang) => isOutside(ptAt(tVal, ang, rad)));
  const allInsideAt = (tVal: number, rad: number) =>
    sampleAngles.every((ang) => isInside(ptAt(tVal, ang, rad)));

  let padMin = 0;
  let padMax = 0;
  if (distance < 0) {
    // Cut: extend open-air ends past the solid to avoid coplanar end-cap failures.
    padMin = allOutsideAt(tMin - 0.05, rMid) ? 0.5 : 0;
    padMax = allOutsideAt(tMax + 0.05, rMid) ? 0.5 : 0;
  } else {
    // Fuse: never pad into open air (that would extrude extra material outside the body).
    // Instead, nudge an interior end slightly into the solid to avoid coplanar floor-cap failures.
    const inPad = Math.min(0.05, (tMax - tMin) * 0.25);
    if (inPad > 1e-4) {
      if (allInsideAt(tMin - inPad, rMid) && allInsideAt(tMin - inPad, r1)) padMin = inPad;
      if (allInsideAt(tMax + inPad, rMid) && allInsideAt(tMax + inPad, r1)) padMax = inPad;
    }
  }
  const extrudeStart = tMin - padMin;
  const extrudeLen = tMax + padMax - extrudeStart;
  if (!(extrudeLen > 1e-4)) return null;

  let angPadLo = 0;
  let angPadHi = 0;
  if (!isFullCircle && distance < 0) {
    const padMaxRad = Math.min(0.25, maxGap * 0.35);
    if (padMaxRad > 1e-3) {
      if (isOutside(ptAt(tMid, thetaStart - 0.03, r0))) angPadLo = padMaxRad;
      if (isOutside(ptAt(tMid, thetaEnd + 0.03, r0))) angPadHi = padMaxRad;
    }
  }
  const a0 = thetaStart - angPadLo;
  const a1 = thetaEnd + angPadHi;
  const aSpan = a1 - a0;

  const originAtStart: [number, number, number] = [
    axOrig.x + d.x * extrudeStart,
    axOrig.y + d.y * extrudeStart,
    axOrig.z + d.z * extrudeStart,
  ];
  const plane = new smlib.Plane(originAtStart, [u.x, u.y, u.z], [d.x, d.y, d.z]);

  let rIn: number;
  let rOut: number;
  if (distance < 0) {
    if (s === -1) {
      rOut = r1;
      rIn = Math.max(1e-3, r0 - Math.min(r0 * 0.45, Math.max(Math.abs(distance) * 2, 0.5)));
    } else {
      rIn = r1;
      rOut = r0 + Math.max(Math.abs(distance) * 2, 0.5);
    }
  } else {
    const eps = Math.min(0.1, Math.abs(distance) * 0.5, r0 * 0.1);
    if (s === 1) {
      rIn = Math.max(1e-3, r0 - eps);
      rOut = r1;
    } else {
      rIn = r1;
      rOut = r0 + eps;
    }
  }
  if (!(rOut > rIn + 1e-4)) return null;

  const pt2 = (rad: number, ang: number): [number, number, number] => [
    rad * Math.cos(ang),
    rad * Math.sin(ang),
    0,
  ];

  const tools: SmlibPart[] = [];
  if (isFullCircle || aSpan >= 2 * Math.PI - 0.05) {
    try {
      if (s === -1 && distance < 0) {
        tools.push(smlib.Circle(rOut).on(plane).extrude(extrudeLen));
      } else {
        const innerOrigin: [number, number, number] = [
          originAtStart[0] - d.x * 0.5,
          originAtStart[1] - d.y * 0.5,
          originAtStart[2] - d.z * 0.5,
        ];
        const innerPlane = new smlib.Plane(innerOrigin, [u.x, u.y, u.z], [d.x, d.y, d.z]);
        const outer = smlib.Circle(rOut).on(plane).extrude(extrudeLen);
        const inner = smlib.Circle(rIn).on(innerPlane).extrude(extrudeLen + 1.0);
        tools.push(outer.cut(inner));
      }
    } catch {
      // ignore tool build error
    }
  } else {
    const pushArc = (edges: Edge[], startA: number, endA: number, rad: number) => {
      if (Math.abs(endA - startA) > Math.PI * 1.5) {
        const m = 0.5 * (startA + endA);
        edges.push(smlib.ThreePointArc(pt2(rad, startA), pt2(rad, 0.5 * (startA + m)), pt2(rad, m)));
        edges.push(smlib.ThreePointArc(pt2(rad, m), pt2(rad, 0.5 * (m + endA)), pt2(rad, endA)));
      } else {
        edges.push(smlib.ThreePointArc(pt2(rad, startA), pt2(rad, 0.5 * (startA + endA)), pt2(rad, endA)));
      }
    };

    // When a partial cylinder meets axial planar side walls (e.g. ribs or flat sides
    // parallel to the cylinder axis), trim the offset sector directly against those exact
    // side planes so the fused/cut result extends the planar walls cleanly with zero step faces.
    if (distance > 0) {
      try {
        interface SideLine2D {
          nu: number;
          nv: number;
          c: number;
        }
        const pStart2 = [r0 * Math.cos(thetaStart), r0 * Math.sin(thetaStart)];
        const pEnd2 = [r0 * Math.cos(thetaEnd), r0 * Math.sin(thetaEnd)];
        const pStartMid = ptAt(tMid, thetaStart, r0);
        const pEndMid = ptAt(tMid, thetaEnd, r0);
        const boxContains = (
          bb: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
          pt: [number, number, number],
          tol: number,
        ) =>
          pt[0] >= bb.min.x - tol &&
          pt[0] <= bb.max.x + tol &&
          pt[1] >= bb.min.y - tol &&
          pt[1] <= bb.max.y + tol &&
          pt[2] >= bb.min.z - tol &&
          pt[2] <= bb.max.z + tol;
        let startLine: SideLine2D | null = null;
        let endLine: SideLine2D | null = null;
        let bestStartDist = 0.025;
        let bestEndDist = 0.025;
        // Collect 1-hop neighbors, stepping across degenerate zero-area sliver faces
        // (e.g. from micro-steps between extruded walls) so we find the true bounding planar wall.
        const candidateNeighbors: Face[] = [];
        const visitedNb = new Set<Face>([face]);
        for (const nb of face.neighbors()) {
          if (visitedNb.has(nb)) continue;
          visitedNb.add(nb);
          if (nb.area < 1e-2) {
            for (const nb2 of nb.neighbors()) {
              if (visitedNb.has(nb2) || nb2.area < 1e-2) continue;
              visitedNb.add(nb2);
              candidateNeighbors.push(nb2);
            }
          } else {
            candidateNeighbors.push(nb);
          }
        }
        for (const nb of candidateNeighbors) {
          if (!nb.isPlanar) continue;
          const nn = nb.normalAt();
          if (Math.abs(nn.x * d.x + nn.y * d.y + nn.z * d.z) > 0.01) continue;
          const nbBox = nb.bbox();
          const nearStartEdge = boxContains(nbBox, pStartMid, 0.05);
          const nearEndEdge = boxContains(nbBox, pEndMid, 0.05);
          if (!nearStartEdge && !nearEndEdge) continue;
          const nuRaw = nn.x * u.x + nn.y * u.y + nn.z * u.z;
          const nvRaw = nn.x * v.x + nn.y * v.y + nn.z * v.z;
          const nLen = Math.hypot(nuRaw, nvRaw);
          if (nLen < 1e-6) continue;
          const nu = nuRaw / nLen;
          const nv = nvRaw / nLen;
          const np = facePoint(nb);
          const rx = np.x - axOrig.x;
          const ry = np.y - axOrig.y;
          const rz = np.z - axOrig.z;
          const pu = rx * u.x + ry * u.y + rz * u.z;
          const pv = rx * v.x + ry * v.y + rz * v.z;
          const c = nu * pu + nv * pv;
          if (nearStartEdge) {
            const dStart = Math.abs(nu * pStart2[0] + nv * pStart2[1] - c);
            if (dStart < bestStartDist) {
              bestStartDist = dStart;
              startLine = { nu, nv, c };
            }
          }
          if (nearEndEdge) {
            const dEnd = Math.abs(nu * pEnd2[0] + nv * pEnd2[1] - c);
            if (dEnd < bestEndDist) {
              bestEndDist = dEnd;
              endLine = { nu, nv, c };
            }
          }
        }
        const angDiff = (a: number, b: number) => {
          let diff = (a - b) % (2 * Math.PI);
          if (diff > Math.PI) diff -= 2 * Math.PI;
          if (diff < -Math.PI) diff += 2 * Math.PI;
          return Math.abs(diff);
        };
        const lineCircleAngle = (line: SideLine2D, rad: number, refAng: number): number | null => {
          if (Math.abs(line.c) >= rad - 1e-4) return null;
          const h = Math.sqrt(Math.max(0, rad * rad - line.c * line.c));
          const x0 = line.nu * line.c;
          const y0 = line.nv * line.c;
          const tx = -line.nv;
          const ty = line.nu;
          const aPlus = Math.atan2(y0 + h * ty, x0 + h * tx);
          const aMinus = Math.atan2(y0 - h * ty, x0 - h * tx);
          return angDiff(aPlus, refAng) <= angDiff(aMinus, refAng) ? aPlus : aMinus;
        };
        const unwrapNear = (ang: number, ref: number) => {
          let out = ang;
          while (out - ref > Math.PI) out -= 2 * Math.PI;
          while (out - ref < -Math.PI) out += 2 * Math.PI;
          return out;
        };
        if (startLine || endLine) {
          const sOutRaw = startLine ? lineCircleAngle(startLine, rOut, thetaStart) : thetaStart;
          const sInRaw = startLine ? lineCircleAngle(startLine, rIn, thetaStart) : thetaStart;
          const eOutRaw = endLine ? lineCircleAngle(endLine, rOut, thetaEnd) : thetaEnd;
          const eInRaw = endLine ? lineCircleAngle(endLine, rIn, thetaEnd) : thetaEnd;
          if (sOutRaw !== null && sInRaw !== null && eOutRaw !== null && eInRaw !== null) {
            const sOut = unwrapNear(sOutRaw, thetaStart);
            const sIn = unwrapNear(sInRaw, thetaStart);
            let eOut = unwrapNear(eOutRaw, thetaEnd);
            let eIn = unwrapNear(eInRaw, thetaEnd);
            while (eOut <= sOut) eOut += 2 * Math.PI;
            while (eIn <= sIn) eIn += 2 * Math.PI;
            if (eOut - sOut > 1e-3 && eOut - sOut < 2 * Math.PI - 1e-3 && eIn - sIn > 1e-3 && eIn - sIn < 2 * Math.PI - 1e-3) {
              const edges: Edge[] = [];
              pushArc(edges, sOut, eOut, rOut);
              edges.push(smlib.Line(pt2(rOut, eOut), pt2(rIn, eIn)));
              pushArc(edges, eIn, sIn, rIn);
              edges.push(smlib.Line(pt2(rIn, sIn), pt2(rOut, sOut)));
              tools.push(new smlib.Wire(edges).toSketch().on(plane).extrude(extrudeLen));
            }
          }
        }
      } catch {
        // fall through to radial annular sector
      }
    }

    try {
      const edges: Edge[] = [];
      pushArc(edges, a0, a1, rOut);
      edges.push(smlib.Line(pt2(rOut, a1), pt2(rIn, a1)));
      pushArc(edges, a1, a0, rIn);
      edges.push(smlib.Line(pt2(rIn, a0), pt2(rOut, a0)));
      tools.push(new smlib.Wire(edges).toSketch().on(plane).extrude(extrudeLen));
    } catch {
      // ignore annular sector build error
    }
    if (s === -1 && distance < 0) {
      const gapMid = thetaStart - maxGap * 0.5;
      const oppAngles = [gapMid - maxGap * 0.3, gapMid - maxGap * 0.1, gapMid + maxGap * 0.1, gapMid + maxGap * 0.3];
      if (oppAngles.every((ang) => isOutside(ptAt(tMid, ang, r1)))) {
        try {
          tools.push(smlib.Circle(r1).on(plane).extrude(extrudeLen));
        } catch {
          // ignore backup cylinder build error
        }
      }
    }
  }

  let inputSolidsCount = 1;
  try {
    inputSolidsCount = [...solid.solids()].length;
  } catch {
    inputSolidsCount = 1;
  }
  const beforeVol = solid.volume;
  const inputStrict = solid.isValid({ strict: true });
  const isSevereCheck = (c: { message: string }) => /bad orientation|zero area/i.test(c.message);
  const inputSevereCount = inputStrict ? 0 : solid.check().filter(isSevereCheck).length;

  const tryApply = (t: SmlibPart): SmlibPart | null => {
    try {
      const candidate = distance < 0 ? solid.cut(t) : solid.fuse(t);
      const strict = candidate.isValid({ strict: true });
      const chk = strict ? [] : candidate.check();
      const candOk =
        strict ||
        (!inputStrict &&
          candidate.isValid() &&
          chk.filter(isSevereCheck).length <= inputSevereCount);
      if (!candOk) return null;
      if ([...candidate.solids()].length !== inputSolidsCount) return null;
      const afterVol = candidate.volume;
      if (distance < 0 ? afterVol < beforeVol - 1e-6 : afterVol > beforeVol + 1e-6) {
        return candidate;
      }
    } catch {
      // try next tool
    }
    return null;
  };

  for (const tool of tools) {
    const direct = tryApply(tool);
    if (direct) return direct;
    if (distance < 0 && (padMin === 0 || padMax === 0)) {
      const shifts = padMax === 0 ? [1e-3, -1e-3, 2e-3, -2e-3] : [-1e-3, 1e-3, -2e-3, 2e-3];
      for (const eps of shifts) {
        try {
          const shifted = tool.translate(d.x * eps, d.y * eps, d.z * eps);
          const res = tryApply(shifted);
          if (res) return res;
        } catch {
          // try next axial shift
        }
      }
    }
  }
  return null;
}

/**
 * Staged recovery for outward coplanar planar face offsets (`offsetFaces`) that fail
 * because a protruding neighbor face ahead of the moving plane vanishes before reaching
 * `distance` (for example, pulling two split wing faces forward across a semicircular arch).
 * Advances to the largest strictly-valid intermediate offset, locally trims only the
 * vanishing protrusion cap (aborting if any unrelated geometry overlaps the trim box),
 * and finishes the remaining offset distance.
 */
function offsetCoplanarPastVanishingProtrusion(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  faces: Face[],
  distance: number,
): SmlibPart | null {
  try {
    if (!(distance > 1e-4) || faces.length === 0) return null;
    if (faces.some((f) => !f.isPlanar)) return null;

    const rawN = faces[0]!.normalAt();
    const nLen = Math.hypot(rawN.x, rawN.y, rawN.z);
    if (nLen < 1e-8) return null;
    const n = { x: rawN.x / nLen, y: rawN.y / nLen, z: rawN.z / nLen };

    const dotDir = (p: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }) =>
      p.x * dir.x + p.y * dir.y + p.z * dir.z;
    const p0 = dotDir(facePoint(faces[0]!), n);
    for (const f of faces.slice(1)) {
      const fn = f.normalAt();
      const fl = Math.hypot(fn.x, fn.y, fn.z) || 1;
      const dot = (fn.x * n.x + fn.y * n.y + fn.z * n.z) / fl;
      if (dot <= 0.999) return null;
      if (Math.abs(dotDir(facePoint(f), n) - p0) >= 0.05) return null;
    }

    const sharedName =
      faces[0]!.name && faces.every((f) => f.name === faces[0]!.name) ? faces[0]!.name : null;
    const baseSolids = [...solid.solids()].length;
    const { u, v } = perpBasis(n);

    const boxRangeAlong = (
      bb: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      dir: { x: number; y: number; z: number },
    ) => {
      let min = Infinity;
      let max = -Infinity;
      for (const x of [bb.min.x, bb.max.x]) {
        for (const y of [bb.min.y, bb.max.y]) {
          for (const z of [bb.min.z, bb.max.z]) {
            const p = x * dir.x + y * dir.y + z * dir.z;
            if (p < min) min = p;
            if (p > max) max = p;
          }
        }
      }
      return { min, max };
    };

    const collectVanishingProtrusion = (
      movingFaces: Face[],
      planePos: number,
      targetPos: number,
    ): Face[] => {
      const movingSet = (cand: Face) => movingFaces.some((m) => m.equals(cand));
      const collected: Face[] = [];
      const queue: Face[] = [];
      for (const mf of movingFaces) {
        for (const nb of mf.neighbors()) {
          if (movingSet(nb) || collected.some((c) => c.equals(nb))) continue;
          const rng = boxRangeAlong(nb.bbox(), n);
          if (rng.min >= planePos - 0.05 && rng.max > planePos + 0.05 && rng.max <= targetPos + 0.05) {
            collected.push(nb);
            queue.push(nb);
          }
        }
      }
      while (queue.length > 0 && collected.length < 24) {
        const cur = queue.shift()!;
        for (const nb of cur.neighbors()) {
          if (movingSet(nb) || collected.some((c) => c.equals(nb))) continue;
          const rng = boxRangeAlong(nb.bbox(), n);
          if (rng.min >= planePos - 0.05 && rng.max <= targetPos + 0.05) {
            collected.push(nb);
            queue.push(nb);
          }
        }
      }
      return collected;
    };

    const targetPlane = p0 + distance;
    const initialVanishing = collectVanishingProtrusion(faces, p0, targetPlane);
    if (initialVanishing.length === 0) return null;

    let envUMin = Infinity;
    let envUMax = -Infinity;
    let envVMin = Infinity;
    let envVMax = -Infinity;
    for (const f of [...faces, ...initialVanishing]) {
      const bb = f.bbox();
      const ur = boxRangeAlong(bb, u);
      const vr = boxRangeAlong(bb, v);
      if (ur.min < envUMin) envUMin = ur.min;
      if (ur.max > envUMax) envUMax = ur.max;
      if (vr.min < envVMin) envVMin = vr.min;
      if (vr.max > envVMax) envVMax = vr.max;
    }
    const envPad = Math.max(2, Math.abs(distance) * 0.25);
    envUMin -= envPad;
    envUMax += envPad;
    envVMin -= envPad;
    envVMax += envPad;

    const findCoplanarFaces = (part: SmlibPart, planePos: number): Face[] =>
      [...part.faces()].filter((cand) => {
        if (!cand.isPlanar) return false;
        const fn = cand.normalAt();
        const fl = Math.hypot(fn.x, fn.y, fn.z) || 1;
        if ((fn.x * n.x + fn.y * n.y + fn.z * n.z) / fl <= 0.999) return false;
        if (Math.abs(dotDir(facePoint(cand), n) - planePos) >= 0.05) return false;
        const bb = cand.bbox();
        const ur = boxRangeAlong(bb, u);
        const vr = boxRangeAlong(bb, v);
        return ur.max >= envUMin && ur.min <= envUMax && vr.max >= envVMin && vr.min <= envVMax;
      });

    const finalize = (result: SmlibPart): SmlibPart => {
      let out = mergeSmoothSplits(result);
      if (sharedName) {
        const moved = findCoplanarFaces(out, targetPlane);
        if (moved.length > 0) {
          out = out.named(sharedName, { faces: moved });
        }
      }
      return out;
    };

    const isCleanStep = (cand: SmlibPart, prevVol: number) =>
      cand.isValid({ strict: true }) &&
      [...cand.solids()].length === baseSolids &&
      Number.isFinite(cand.volume) &&
      cand.volume > prevVol + 1e-4;

    let curPart = solid;
    let curFaces = faces;
    let curPlane = p0;

    for (let stage = 0; stage < 3; stage += 1) {
      const remaining = targetPlane - curPlane;
      if (remaining <= 1e-4) break;

      if (stage > 0) {
        try {
          const done = curPart.offsetFaces(curFaces, remaining);
          if (isCleanStep(done, curPart.volume)) {
            return finalize(done);
          }
        } catch {
          // Continue with partial staged trim below.
        }
      }

      const curVol = curPart.volume;
      let lo = 0;
      let hi = remaining;
      const cleanSteps: { d: number; part: SmlibPart }[] = [];
      const tryDist = (d: number): boolean => {
        if (!(d > 1e-3)) return false;
        try {
          const cand = curPart.offsetFaces(curFaces, d);
          if (isCleanStep(cand, curVol)) {
            cleanSteps.push({ d, part: cand });
            return true;
          }
        } catch {
          // Try smaller distance.
        }
        return false;
      };

      if (tryDist(remaining * 0.75)) {
        lo = remaining * 0.75;
      } else {
        hi = remaining * 0.75;
      }
      for (let iter = 0; iter < 6; iter += 1) {
        const mid = 0.5 * (lo + hi);
        if (tryDist(mid)) lo = mid;
        else hi = mid;
      }
      if (cleanSteps.length === 0) return null;

      // Prefer a candidate with margin from the vanishing apex so the local trim cut
      // does not land on a grazing sliver where strict validity becomes flaky.
      const safeMargin = Math.min(1.0, remaining * 0.15);
      const safeSteps = cleanSteps
        .filter((c) => remaining - c.d >= safeMargin)
        .sort((a, b) => b.d - a.d);
      const razorSteps = cleanSteps
        .filter((c) => remaining - c.d < safeMargin)
        .sort((a, b) => b.d - a.d);
      const orderedSteps = [...safeSteps, ...razorSteps];

      let advanced = false;
      for (const cand of orderedSteps) {
        const s1: SmlibPart = cand.part;
        const pMid = curPlane + cand.d;
        const midFaces = findCoplanarFaces(s1, pMid);
        if (midFaces.length === 0) continue;

        const vanishing = collectVanishingProtrusion(midFaces, pMid, targetPlane);
        if (vanishing.length === 0) continue;

        let vuMin = Infinity;
        let vuMax = -Infinity;
        let vvMin = Infinity;
        let vvMax = -Infinity;
        let vMaxN = pMid;
        for (const vf of vanishing) {
          const bb = vf.bbox();
          const ur = boxRangeAlong(bb, u);
          const vr = boxRangeAlong(bb, v);
          const nr = boxRangeAlong(bb, n);
          if (ur.min < vuMin) vuMin = ur.min;
          if (ur.max > vuMax) vuMax = ur.max;
          if (vr.min < vvMin) vvMin = vr.min;
          if (vr.max > vvMax) vvMax = vr.max;
          if (nr.max > vMaxN) vMaxN = nr.max;
        }
        if (!(vuMax - vuMin > 1e-4) || !(vvMax - vvMin > 1e-4) || !(vMaxN - pMid > 1e-4)) {
          continue;
        }

        const uvPad = 0.2;
        const inVanishing = (c: Face) => vanishing.some((vf) => vf.equals(c));
        const inMid = (c: Face) => midFaces.some((mf) => mf.equals(c));
        const boundingWalls: Face[] = [];
        for (const vf of vanishing) {
          for (const nb of vf.neighbors()) {
            if (inVanishing(nb) || inMid(nb) || boundingWalls.some((w) => w.equals(nb))) continue;
            if (boxRangeAlong(nb.bbox(), n).min < pMid - 0.05) {
              boundingWalls.push(nb);
            }
          }
        }
        let overlapsOther = false;
        for (const other of s1.faces()) {
          if (inVanishing(other) || inMid(other) || boundingWalls.some((w) => w.equals(other))) continue;
          const otherBb = other.bbox();
          if (boxRangeAlong(otherBb, n).max <= pMid + 0.05) continue;
          const ou = boxRangeAlong(otherBb, u);
          const ov = boxRangeAlong(otherBb, v);
          if (
            ou.max >= vuMin - uvPad &&
            ou.min <= vuMax + uvPad &&
            ov.max >= vvMin - uvPad &&
            ov.min <= vvMax + uvPad
          ) {
            overlapsOther = true;
            break;
          }
        }
        if (overlapsOther) continue;

        const uMid = 0.5 * (vuMin + vuMax);
        const vMid = 0.5 * (vvMin + vvMax);
        const cutOrigin: [number, number, number] = [
          u.x * uMid + v.x * vMid + n.x * pMid,
          u.y * uMid + v.y * vMid + n.y * pMid,
          u.z * uMid + v.z * vMid + n.z * pMid,
        ];
        const cutPlane = new smlib.Plane(cutOrigin, [u.x, u.y, u.z], [n.x, n.y, n.z]);
        const cutBox = smlib
          .Rectangle(vuMax - vuMin + uvPad * 2, vvMax - vvMin + uvPad * 2)
          .on(cutPlane)
          .extrude(vMaxN - pMid + 1.0);
        let trimmed: SmlibPart;
        try {
          trimmed = s1.cut(cutBox);
        } catch {
          continue;
        }
        if (
          !trimmed.isValid({ strict: true }) ||
          [...trimmed.solids()].length !== baseSolids ||
          !Number.isFinite(trimmed.volume) ||
          trimmed.volume <= 1e-4
        ) {
          continue;
        }

        const nextFaces = findCoplanarFaces(trimmed, pMid);
        if (nextFaces.length === 0) continue;
        curPart = trimmed;
        curFaces = nextFaces;
        curPlane = pMid;
        advanced = true;
        break;
      }
      if (!advanced) return null;
    }

    if (
      Math.abs(targetPlane - curPlane) <= 1e-4 &&
      curPart !== solid &&
      curPart.isValid({ strict: true }) &&
      [...curPart.solids()].length === baseSolids &&
      curPart.volume > solid.volume + 1e-4
    ) {
      return finalize(curPart);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Move `face` by `distance` along its outward normal.
 * Sharp faces are extruded/fused (or offset). When fillets touch `face`,
 * remove only those local fillets, pull the sharp face, and re-apply them
 * so the pull never slices or resizes unrelated geometry on the body.
 */
function pullFaceWithBlends(
  smlib: typeof import('@classcad/smlibwasm'),
  part: SmlibPart,
  face: Face,
  distance: number,
  meta?: { directSharpPlanar?: boolean },
): SmlibPart {
  const normal = face.normalAt();
  const origin = facePoint(face);
  distance = snapPullToMeetingFace(part, face, origin, normal, distance);
  if (Math.abs(distance) < 1e-6) return part;
  if (!face.isPlanar) {
    // On large multi-body/high-face-count parts, SMLib's `face_edit.edit_faces` can crash
    // WASM with out-of-bounds memory access on partial cylindrical walls, corrupting the
    // heap for all subsequent operations. Try the exact Boolean cylinder offset first.
    if (face.geomType === 'cylinder' && part.faces().length > 80 && !part.isValid({ strict: true })) {
      const healed = offsetCylindricalFaceBoolean(smlib, part, face, distance);
      if (healed) return healed;
    }
    const inputValid = part.isValid();
    let offsetErr: unknown = null;
    try {
      const moved = part.offsetFaces([face], distance);
      if (!inputValid || (moved.isValid({ strict: true }) && moved.check().length === 0)) {
        return moved;
      }
    } catch (err) {
      offsetErr = err;
    }
    if (face.geomType === 'cylinder') {
      const healed = offsetCylindricalFaceBoolean(smlib, part, face, distance);
      if (healed) return healed;
    }
    if (offsetErr) throw offsetErr;
    throw new Error('offsetFaces: the offset faces do not close the part again: invalid solid result');
  }

  const cap = boundaryCap(part, face);
  if (!cap) {
    return pullSharpFace(smlib, part, face, distance, meta);
  }
  const seat = capSeat(cap, face, normal, origin);
  if (seat >= -1e-4) {
    const movedCap = moveBoundaryCap(part, normal, origin, distance, cap);
    if (movedCap) return movedCap;
    const concaveCap = pullConcaveBoundaryCap(smlib, part, distance, normal, origin, cap, seat);
    if (concaveCap) return concaveCap;
    return pullSharpFace(smlib, part, face, distance);
  }
  try {
    return pullBoundaryCap(smlib, part, face, distance, normal, origin, cap, seat);
  } catch {
    return pullSharpFace(smlib, part, face, distance);
  }
}

/**
 * Boolean fallback for concave-filleted pockets (`seat >= 0`) whose tangent walls
 * form a closed loop around the pocket, causing `moveFaces` to reject a partial move.
 */
function pullConcaveBoundaryCap(
  smlib: typeof import('@classcad/smlibwasm'),
  part: SmlibPart,
  distance: number,
  normal: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
  cap: Face[],
  seat: number,
): SmlibPart | null {
  try {
    const baseVol = part.volume;
    const forwardReach = Math.max(seat, capUvExtents(cap, normal, origin).front, 0.5);
    const pointInBox = (
      p: { x: number; y: number; z: number },
      bb: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
      tol: number,
    ) =>
      p.x >= bb.min.x - tol &&
      p.x <= bb.max.x + tol &&
      p.y >= bb.min.y - tol &&
      p.y <= bb.max.y + tol &&
      p.z >= bb.min.z - tol &&
      p.z <= bb.max.z + tol;

    if (distance < 0) {
      const ext = capUvExtents(cap, normal, origin);
      const maxExpected = (ext.uMax - ext.uMin) * (ext.vMax - ext.vMin) * Math.abs(distance) * 1.2 + 1.0;
      const baseSolids = [...part.solids()].length;
      const isOutside = (pt: [number, number, number]): boolean => {
        try {
          return part.classify(pt)[0] === 'outside';
        } catch {
          return false;
        }
      };
      const buildPocketVoid = (reach: number) => {
        for (const uvPad of [0, 0.5, 1.0]) {
          let allVoids: SmlibPart;
          try {
            const pocketBox = localCapBox(smlib, cap, normal, origin, 0, reach, uvPad);
            allVoids = pocketBox.cut(part);
          } catch {
            continue;
          }
          const voids = [...allVoids.solids()];
          if (voids.length === 0) continue;
          voids.sort((a, b) => {
            const aHit = pointInBox(origin, a.bbox(), 0.2) ? 1 : 0;
            const bHit = pointInBox(origin, b.bbox(), 0.2) ? 1 : 0;
            if (aHit !== bHit) return bHit - aHit;
            return b.volume - a.volume;
          });
          const mv = voids[0]!;
          if (uvPad > 0) {
            let safePad = true;
            for (const mf of mv.faces()) {
              if (!mf.isPlanar) continue;
              const mc = mf.center();
              const dx = mc.x - origin.x;
              const dy = mc.y - origin.y;
              const dz = mc.z - origin.z;
              const mu = dx * ext.u.x + dy * ext.u.y + dz * ext.u.z;
              const mvCoord = dx * ext.v.x + dy * ext.v.y + dz * ext.v.z;
              const onOuterPad =
                Math.abs(mu - (ext.uMin - uvPad)) < 0.05 ||
                Math.abs(mu - (ext.uMax + uvPad)) < 0.05 ||
                Math.abs(mvCoord - (ext.vMin - uvPad)) < 0.05 ||
                Math.abs(mvCoord - (ext.vMax + uvPad)) < 0.05;
              if (!onOuterPad) continue;
              if (
                !isOutside([
                  mc.x + normal.x * distance,
                  mc.y + normal.y * distance,
                  mc.z + normal.z * distance,
                ])
              ) {
                safePad = false;
                break;
              }
            }
            if (!safePad) continue;
          }
          const caps = [...mv.faces()].filter((item) => {
            if (!item.isPlanar) return false;
            const fn = item.normalAt();
            if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z < 0.999) return false;
            return Math.abs(signedAlong(normal, item.center(), origin) - reach) < 0.05;
          });
          return { mainVoid: mv, backCaps: caps, uvPad };
        }
        return null;
      };

      const baseVoid = buildPocketVoid(forwardReach);
      if (!baseVoid) return null;
      let tool = baseVoid.mainVoid;
      for (const bc of baseVoid.backCaps) {
        tool = tool.fuse(smlib.extrude(bc, -distance, { direction: [normal.x, normal.y, normal.z] }));
      }
      const inputStrict = part.isValid({ strict: true });
      const baseFaceCount = part.faces().length;
      let res: SmlibPart | null = null;
      try {
        const direct = mergeSmoothSplits(
          part.cut(tool.translate(normal.x * distance, normal.y * distance, normal.z * distance)),
          undefined,
          1e-4,
        );
        if (
          direct.isValid() &&
          (!inputStrict || direct.isValid({ strict: true })) &&
          direct.volume > 1e-6 &&
          direct.volume < baseVol - 1e-4 &&
          (baseVoid.uvPad === 0 ||
            ([...direct.solids()].length === baseSolids && baseVol - direct.volume <= maxExpected))
        ) {
          res = direct;
        }
      } catch {}

      // If the direct cut split a side wall (e.g. a sub-micron over-bulging corner arc left
      // a tiny dimple sliver), sample slightly past `forwardReach` into the straight-walled
      // cavity, plug the old corner void first, and accept only if it strictly reduces faces.
      if (!res || res.faces().length > baseFaceCount) {
        try {
          const healVoid = buildPocketVoid(forwardReach + 0.2);
          if (healVoid && healVoid.backCaps.length > 0) {
            let healTool = healVoid.mainVoid;
            for (const bc of healVoid.backCaps) {
              healTool = healTool.fuse(
                smlib.extrude(bc, -distance + 0.1, { direction: [normal.x, normal.y, normal.z] }),
              );
            }
            const healed = mergeSmoothSplits(
              part
                .fuse(healVoid.mainVoid)
                .cut(healTool.translate(normal.x * distance, normal.y * distance, normal.z * distance)),
              undefined,
              1e-4,
            );
            if (
              healed.isValid() &&
              (!inputStrict || healed.isValid({ strict: true })) &&
              healed.volume > 1e-6 &&
              healed.volume < baseVol - 1e-4 &&
              (healVoid.uvPad === 0 ||
                ([...healed.solids()].length === baseSolids && baseVol - healed.volume <= maxExpected)) &&
              (!res || healed.faces().length < res.faces().length)
            ) {
              res = healed;
            }
          }
        } catch {}
      }

      // Prismatic open-air void sweep fallback: when an open-sided concave-filleted shelf
      // meets outer curved/tangent walls (e.g. R=74), `part.cut(tool)` hits coplanar/tangent
      // squeeze vertices. If `tool` is a pure prism between two opposing open-air planar end
      // caps, re-extrude its cross-section past both ends and pad any remaining open-air side
      // walls so the cut exits cleanly past curved bounding walls.
      if (!res) {
        try {
          const faceFacesOpenAir = (
            tf: Face,
            dir: { x: number; y: number; z: number },
            dist: number,
            shift = 0,
          ): boolean => {
            const tc = tf.center();
            const samples: { x: number; y: number; z: number }[] = [tc];
            try {
              const verts = [...tf.vertices()];
              const step = Math.max(1, Math.floor(verts.length / 8));
              for (let vi = 0; vi < verts.length; vi += step) {
                const p = verts[vi]!.point;
                samples.push({
                  x: p.x * 0.98 + tc.x * 0.02,
                  y: p.y * 0.98 + tc.y * 0.02,
                  z: p.z * 0.98 + tc.z * 0.02,
                });
              }
            } catch {
              // Keep center sample only.
            }
            return samples.every((s) =>
              isOutside([
                s.x + normal.x * shift + dir.x * dist,
                s.y + normal.y * shift + dir.y * dist,
                s.z + normal.z * shift + dir.z * dist,
              ]),
            );
          };

          const perpPlanar = [...tool.faces()].filter((tf) => {
            if (!tf.isPlanar || !(tf.area > 1e-6)) return false;
            const fn = tf.normalAt();
            return Math.abs(fn.x * normal.x + fn.y * normal.y + fn.z * normal.z) < 0.05;
          });
          let cleanSweep: SmlibPart | null = null;
          let sweepAxis: { x: number; y: number; z: number } | null = null;
          for (let i = 0; i < perpPlanar.length && !cleanSweep; i += 1) {
            const capA = perpPlanar[i]!;
            const nA = capA.normalAt();
            const aLen = Math.hypot(nA.x, nA.y, nA.z) || 1;
            const w = { x: nA.x / aLen, y: nA.y / aLen, z: nA.z / aLen };
            const cA = capA.center();
            for (let j = i + 1; j < perpPlanar.length; j += 1) {
              const capB = perpPlanar[j]!;
              const nB = capB.normalAt();
              const bLen = Math.hypot(nB.x, nB.y, nB.z) || 1;
              const dotAB = (nA.x * nB.x + nA.y * nB.y + nA.z * nB.z) / (aLen * bLen);
              if (dotAB > -0.999) continue;
              const areaRatio = Math.min(capA.area, capB.area) / Math.max(capA.area, capB.area);
              if (areaRatio <= 0.99) continue;
              const cB = capB.center();
              const spanW = (cA.x - cB.x) * w.x + (cA.y - cB.y) * w.y + (cA.z - cB.z) * w.z;
              if (!(spanW > 1e-3)) continue;
              if (Math.abs(tool.volume - capA.area * spanW) > tool.volume * 0.02 + 0.5) continue;
              const negW = { x: -w.x, y: -w.y, z: -w.z };
              if (
                !faceFacesOpenAir(capA, w, 0.1, 0) ||
                !faceFacesOpenAir(capA, w, 1.0, 0) ||
                !faceFacesOpenAir(capA, w, 0.1, distance) ||
                !faceFacesOpenAir(capA, w, 1.0, distance) ||
                !faceFacesOpenAir(capB, negW, 0.1, 0) ||
                !faceFacesOpenAir(capB, negW, 1.0, 0) ||
                !faceFacesOpenAir(capB, negW, 0.1, distance) ||
                !faceFacesOpenAir(capB, negW, 1.0, distance)
              ) {
                continue;
              }
              cleanSweep = smlib
                .extrude(capA, spanW + 4.0, { direction: [negW.x, negW.y, negW.z] })
                .translate(w.x * 2.0, w.y * 2.0, w.z * 2.0);
              sweepAxis = w;
              break;
            }
          }

          if (cleanSweep && sweepAxis) {
            const w = sweepAxis;
            let sweep: SmlibPart = cleanSweep;
            const sideFaces = [...sweep.faces()];
            for (const sf of sideFaces) {
              if (!sf.isPlanar || !(sf.area > 1e-6)) continue;
              const rawSn = sf.normalAt();
              const snLen = Math.hypot(rawSn.x, rawSn.y, rawSn.z);
              if (snLen < 1e-8) continue;
              const sn = { x: rawSn.x / snLen, y: rawSn.y / snLen, z: rawSn.z / snLen };
              if (Math.abs(sn.x * normal.x + sn.y * normal.y + sn.z * normal.z) >= 0.05) continue;
              if (Math.abs(sn.x * w.x + sn.y * w.y + sn.z * w.z) >= 0.05) continue;
              if (
                faceFacesOpenAir(sf, sn, 0.1, 0) &&
                faceFacesOpenAir(sf, sn, 2.0, 0) &&
                faceFacesOpenAir(sf, sn, 0.1, distance * 0.5) &&
                faceFacesOpenAir(sf, sn, 0.1, distance) &&
                faceFacesOpenAir(sf, sn, 2.0, distance)
              ) {
                try {
                  const fused: SmlibPart = sweep.fuse(sf.extrude(2.0));
                  if (fused.isValid() && Number.isFinite(fused.volume) && fused.volume > sweep.volume) {
                    sweep = fused;
                  }
                } catch {
                  // Keep previous sweep.
                }
              }
            }
            const cutter = sweep.translate(normal.x * distance, normal.y * distance, normal.z * distance);
            const cut = part.cut(cutter);
            const drop = baseVol - cut.volume;
            if (
              cut.isValid() &&
              (!inputStrict || cut.isValid({ strict: true })) &&
              [...cut.solids()].length === baseSolids &&
              Number.isFinite(cut.volume) &&
              cut.volume > 1e-6 &&
              cut.volume < baseVol - 1e-4 &&
              drop <= maxExpected
            ) {
              let out = mergeSmoothSplits(cut, undefined, 1e-4);
              if (inputStrict && !out.isValid({ strict: true })) out = cut;
              res = out;
            }
          }
        } catch {}
      }

      if (!res || !res.isValid() || res.volume <= 1e-6 || res.volume >= baseVol - 1e-4) return null;
      return res;
    }

    try {
      const sliceBox = localCapBox(smlib, cap, normal, origin, -0.5, forwardReach + 0.05);
      const sliceAll = part.intersect(sliceBox);
      const sliceSolids = [...sliceAll.solids()];
      if (sliceSolids.length > 0) {
        sliceSolids.sort((a, b) => {
          const aHit = pointInBox(origin, a.bbox(), 0.2) ? 1 : 0;
          const bHit = pointInBox(origin, b.bbox(), 0.2) ? 1 : 0;
          if (aHit !== bHit) return bHit - aHit;
          return b.volume - a.volume;
        });
        const capWall = sliceSolids[0]!;
        const backFaces = [...capWall.faces()].filter((item) => {
          if (!item.isPlanar) return false;
          const fn = item.normalAt();
          if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z > -0.999) return false;
          return Math.abs(signedAlong(normal, item.center(), origin) - -0.5) < 0.05;
        });
        if (backFaces.length > 0) {
          let out = part;
          for (const bf of backFaces) {
            out = out.fuse(smlib.extrude(bf, distance, { direction: [normal.x, normal.y, normal.z] }));
          }
          out = out.fuse(capWall.translate(normal.x * distance, normal.y * distance, normal.z * distance));
          const res = mergeSmoothSplits(out);
          if (res.isValid() && res.volume > baseVol + 1e-4) return res;
        }
      }
    } catch {
      // Tangent corner rounds can make `part.intersect(sliceBox)` fail; fall through to the
      // exact void-plug construction below (`part ∪ fillBox \ shiftedVoid`).
    }

    // Void-plug fallback for advancing a concave filleted pocket wall inward (distance > 0):
    // isolate the pocket air `mainVoid = pocketBox \ part`, fill the swept cavity slab with
    // `fillBox`, and cut back `mainVoid` shifted forward by `+distance` (with its open front
    // extended slightly into air so it never sits coplanar on `fillBox`).
    const pocketBox = localCapBox(smlib, cap, normal, origin, 0, forwardReach);
    const allVoids = pocketBox.cut(part);
    const voids = [...allVoids.solids()];
    if (voids.length === 0) return null;
    voids.sort((a, b) => {
      const aHit = pointInBox(origin, a.bbox(), 0.2) ? 1 : 0;
      const bHit = pointInBox(origin, b.bbox(), 0.2) ? 1 : 0;
      if (aHit !== bHit) return bHit - aHit;
      return b.volume - a.volume;
    });
    const mainVoid = voids[0]!;
    const openCaps = [...mainVoid.faces()].filter((item) => {
      if (!item.isPlanar) return false;
      const fn = item.normalAt();
      if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z < 0.999) return false;
      return Math.abs(signedAlong(normal, item.center(), origin) - forwardReach) < 0.05;
    });
    let voidTool = mainVoid;
    for (const oc of openCaps) {
      voidTool = voidTool.fuse(smlib.extrude(oc, 0.2, { direction: [normal.x, normal.y, normal.z] }));
    }
    const fillBox = localCapBox(smlib, cap, normal, origin, 0, forwardReach + distance);
    // Cut `voidTool` from `fillBox` first (rather than from `part.fuse(fillBox)`) so the
    // 0.2 mm clean-cut extension on `openCaps` never carves into an opposite wall of `part`.
    const plug = fillBox.cut(
      voidTool.translate(normal.x * distance, normal.y * distance, normal.z * distance),
    );
    const res = mergeSmoothSplits(part.fuse(plug));
    if (!res.isValid() || res.volume <= baseVol + 1e-4) return null;
    return res;
  } catch {
    return null;
  }
}

function capUvExtents(
  cap: Face[],
  normal: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
): { u: { x: number; y: number; z: number }; v: { x: number; y: number; z: number }; uMin: number; uMax: number; vMin: number; vMax: number; front: number } {
  const ref = Math.abs(normal.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const ux = normal.y * ref.z - normal.z * ref.y;
  const uy = normal.z * ref.x - normal.x * ref.z;
  const uz = normal.x * ref.y - normal.y * ref.x;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  const u = { x: ux / uLen, y: uy / uLen, z: uz / uLen };
  const v = {
    x: normal.y * u.z - normal.z * u.y,
    y: normal.z * u.x - normal.x * u.z,
    z: normal.x * u.y - normal.y * u.x,
  };
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  let front = 0;
  for (const item of cap) {
    const bb = item.bbox();
    for (const x of [bb.min.x, bb.max.x]) {
      for (const y of [bb.min.y, bb.max.y]) {
        for (const z of [bb.min.z, bb.max.z]) {
          const dx = x - origin.x;
          const dy = y - origin.y;
          const dz = z - origin.z;
          const pu = dx * u.x + dy * u.y + dz * u.z;
          const pv = dx * v.x + dy * v.y + dz * v.z;
          const along = dx * normal.x + dy * normal.y + dz * normal.z;
          if (pu < uMin) uMin = pu;
          if (pu > uMax) uMax = pu;
          if (pv < vMin) vMin = pv;
          if (pv > vMax) vMax = pv;
          if (along > front) front = along;
        }
      }
    }
  }
  return { u, v, uMin, uMax, vMin, vMax, front };
}

function moveBoundaryCap(
  part: SmlibPart,
  normal: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
  distance: number,
  cap: Face[],
): SmlibPart | null {
  try {
    const baseVolume = part.volume;
    const targetPos =
      origin.x * normal.x + origin.y * normal.y + origin.z * normal.z + distance;
    const isTargetPlane = (item: Face) => {
      if (!item.isPlanar) return false;
      const fn = item.normalAt();
      if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z < 0.999) return false;
      const c = item.center();
      const pos = c.x * normal.x + c.y * normal.y + c.z * normal.z;
      return Math.abs(pos - targetPos) <= 0.05;
    };
    const existingCount = [...part.faces()].filter(
      (item) => !cap.some((c) => c.equals(item)) && isTargetPlane(item),
    ).length;
    const group: Face[] = [...cap];
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of [...group]) {
        for (const edge of item.edges()) {
          let smooth = false;
          try {
            smooth = edge.convexity === 'smooth';
          } catch {
            smooth = false;
          }
          if (!smooth) continue;
          for (const adj of edge.faces()) {
            if (group.some((existing) => existing.equals(adj))) continue;
            if (!adj.isPlanar) continue;
            const an = adj.normalAt();
            const dot = Math.abs(an.x * normal.x + an.y * normal.y + an.z * normal.z);
            if (dot < 1e-3) {
              group.push(adj);
              changed = true;
            }
          }
        }
      }
    }
    const beforeFaces = part.faces().length;
    if (beforeFaces > 80 && !part.isValid({ strict: true })) return null;
    const dx = normal.x * distance;
    const dy = normal.y * distance;
    const dz = normal.z * distance;
    const moved = part.moveFaces(group, [dx, dy, dz]);
    // Moving a boundary cap must not silently delete unrelated features (e.g. embossed text
    // or pockets on a perpendicular face pulled into `group`) or explode the bounding box.
    const afterFaces = moved.faces().length;
    if (beforeFaces - afterFaces > Math.max(8, group.length * 2)) return null;
    const beforeBox = part.bbox();
    const movedBox = moved.bbox();
    const padX = Math.abs(normal.x) > 0.99 ? 0.5 : Math.max(15.0, Math.abs(distance) * 5);
    const padY = Math.abs(normal.y) > 0.99 ? 0.5 : Math.max(15.0, Math.abs(distance) * 5);
    const padZ = Math.abs(normal.z) > 0.99 ? 0.5 : Math.max(15.0, Math.abs(distance) * 5);
    if (
      movedBox.min.x < beforeBox.min.x + Math.min(0, dx) - padX ||
      movedBox.max.x > beforeBox.max.x + Math.max(0, dx) + padX ||
      movedBox.min.y < beforeBox.min.y + Math.min(0, dy) - padY ||
      movedBox.max.y > beforeBox.max.y + Math.max(0, dy) + padY ||
      movedBox.min.z < beforeBox.min.z + Math.min(0, dz) - padZ ||
      movedBox.max.z > beforeBox.max.z + Math.max(0, dz) + padZ
    ) {
      return null;
    }
    const movedVol = moved.volume;
    if (!Number.isFinite(movedVol) || movedVol <= 0) return null;
    const delta = movedVol - baseVolume;
    if (Math.abs(delta) <= 1e-4 || delta * distance <= 0) return null;
    if (existingCount > 0) {
      const merged = mergeSmoothSplits(moved);
      const planeCount = [...merged.faces()].filter(isTargetPlane).length;
      if (planeCount > existingCount) {
        return null;
      }
      return merged;
    }
    return moved;
  } catch {
    return null;
  }
}

function defeatureAndRefilletBoundaryCap(
  smlib: typeof import('@classcad/smlibwasm'),
  part: SmlibPart,
  face: Face,
  normal: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
  distance: number,
  cap: Face[],
): SmlibPart | null {
  try {
    const blends = cap.filter((item) => !item.equals(face));
    if (blends.length === 0) return null;
    const radiusSpecs: {
      radius: number;
      planes: { n: { x: number; y: number; z: number }; pos: number }[];
    }[] = [];
    for (const blend of blends) {
      if (blend.geomType !== 'cylinder') return null;
      // Do not defeature blends that meet a 3-way corner sphere/revolution/bspline patch;
      // let pullBoundaryCap translate the entire cap+corner cleanly instead.
      if (
        [...blend.neighbors()].some(
          (nb) =>
            !nb.isPlanar &&
            (nb.geomType !== 'cylinder' || !nb.name || nb.name.includes('blend')),
        )
      ) {
        return null;
      }
      const radius = blend.radius;
      if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 1e-6) return null;
      const planes: { n: { x: number; y: number; z: number }; pos: number }[] = [];
      for (const edge of blend.edges()) {
        let isSmooth = false;
        try {
          isSmooth = edge.convexity === 'smooth';
        } catch {
          isSmooth = false;
        }
        if (!isSmooth) continue;
        for (const nb of edge.faces()) {
          if (nb.equals(blend) || nb.equals(face) || cap.some((c) => c.equals(nb))) continue;
          if (!nb.isPlanar) return null;
          const n = nb.normalAt();
          const c = nb.center();
          const pos = c.x * n.x + c.y * n.y + c.z * n.z;
          if (!planes.some((p) => p.n.x * n.x + p.n.y * n.y + p.n.z * n.z > 0.999 && Math.abs(p.pos - pos) < 0.05)) {
            planes.push({ n, pos });
          }
        }
      }
      if (planes.length === 0) return null;
      radiusSpecs.push({ radius, planes });
    }

    const basePos = origin.x * normal.x + origin.y * normal.y + origin.z * normal.z;
    const targetPos = basePos + distance;
    const isTargetPlane = (item: Face) => {
      if (!item.isPlanar) return false;
      const fn = item.normalAt();
      if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z < 0.999) return false;
      const c = item.center();
      return Math.abs(c.x * normal.x + c.y * normal.y + c.z * normal.z - targetPos) <= 0.05;
    };
    const existingCount = [...part.faces()].filter(
      (item) => !cap.some((c) => c.equals(item)) && isTargetPlane(item),
    ).length;

    const defeatured = part.removeFaces(blends);
    const grownFace = [...defeatured.faces()].find((item) => {
      if (!item.isPlanar) return false;
      const fn = item.normalAt();
      if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z < 0.999) return false;
      const c = item.center();
      return Math.abs(c.x * normal.x + c.y * normal.y + c.z * normal.z - basePos) <= 0.05;
    });
    if (!grownFace) return null;

    let offset: SmlibPart;
    const skipDirectOffset = defeatured.faces().length > 80 && !defeatured.isValid({ strict: true });
    try {
      if (skipDirectOffset) throw new Error('skip edit_faces on non-strict heavy solid');
      offset = defeatured.offsetFaces([grownFace], distance);
    } catch {
      if (distance > 0) {
        offset = defeatured.fuse(grownFace.extrude(distance));
      } else {
        const slab = localCapBox(smlib, [grownFace], normal, origin, distance, 0.05);
        offset = defeatured.cut(slab);
      }
    }
    const movedFace = [...offset.faces()].find(isTargetPlane);
    if (!movedFace) return null;

    const batches = new Map<number, { radius: number; planes: { n: { x: number; y: number; z: number }; pos: number }[] }>();
    for (const spec of radiusSpecs) {
      const key = Math.round(spec.radius * 1000);
      const existing = batches.get(key);
      if (existing) existing.planes.push(...spec.planes);
      else batches.set(key, { radius: spec.radius, planes: [...spec.planes] });
    }

    let current = offset;
    for (const batch of batches.values()) {
      const mf = [...current.faces()].find(isTargetPlane);
      if (!mf) return null;
      const edges: Edge[] = [];
      for (const edge of mf.edges()) {
        for (const owner of edge.faces()) {
          if (owner.equals(mf) || !owner.isPlanar) continue;
          const on = owner.normalAt();
          const oc = owner.center();
          const opos = oc.x * on.x + oc.y * on.y + oc.z * on.z;
          const matchesWall = batch.planes.some(
            (p) => on.x * p.n.x + on.y * p.n.y + on.z * p.n.z > 0.999 && Math.abs(opos - p.pos) < 0.05,
          );
          if (matchesWall) edges.push(edge);
        }
      }
      if (edges.length === 0) return null;
      current = current.fillet(edges, batch.radius);
    }

    const finalVol = current.volume;
    if (!Number.isFinite(finalVol) || finalVol <= 0) return null;
    const delta = finalVol - part.volume;
    if (Math.abs(delta) <= 1e-4 || delta * distance <= 0) return null;
    if (existingCount > 0) {
      const merged = mergeSmoothSplits(current);
      if ([...merged.faces()].filter(isTargetPlane).length > existingCount) return null;
      return merged;
    }
    return current;
  } catch {
    return null;
  }
}

function pullSlantedConsumedCap(
  smlib: typeof import('@classcad/smlibwasm'),
  part: SmlibPart,
  face: Face,
  distance: number,
  normal: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
  cap: Face[],
  seat: number,
): SmlibPart | null {
  if (!(distance > 0)) return null;
  try {
    // Only treat `face` and its curved rounds as the cap; planar slanted walls
    // (which `boundaryCap` may classify as bevels) are bounding walls that can
    // consume `face` as it moves outward.
    const roundCap = cap.filter((f) => f.equals(face) || !f.isPlanar);
    const walls: Face[] = [];
    for (const cf of roundCap) {
      for (const nb of cf.neighbors()) {
        if (roundCap.some((kept) => kept.equals(nb))) continue;
        if (!nb.isPlanar) return null;
        if (!walls.some((w) => w.equals(nb))) walls.push(nb);
      }
    }
    if (walls.length === 0) return null;

    // Check if at least one neighboring slanted wall leans inward along +normal
    // (0.05 < wn · normal < 0.99) and completely consumes `face` before it reaches `distance`.
    const fVerts = [...face.vertices()].map((v) => v.point);
    if (fVerts.length === 0) return null;
    const consumedBySlantedWall = walls.some((w) => {
      const wn = w.normalAt();
      const dot = wn.x * normal.x + wn.y * normal.y + wn.z * normal.z;
      if (!(dot > 0.05 && dot < 0.99)) return false;
      const wo = facePoint(w);
      return fVerts.every((p) => {
        const px = p.x + normal.x * distance - wo.x;
        const py = p.y + normal.y * distance - wo.y;
        const pz = p.z + normal.z * distance - wo.z;
        return px * wn.x + py * wn.y + pz * wn.z >= -1e-4;
      });
    });
    if (!consumedBySlantedWall) return null;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const cf of roundCap) {
      const bb = cf.bbox();
      if (bb.min.x < minX) minX = bb.min.x;
      if (bb.min.y < minY) minY = bb.min.y;
      if (bb.min.z < minZ) minZ = bb.min.z;
      if (bb.max.x > maxX) maxX = bb.max.x;
      if (bb.max.y > maxY) maxY = bb.max.y;
      if (bb.max.z > maxZ) maxZ = bb.max.z;
    }
    const pad = distance + 2;
    let wedge: SmlibPart = smlib
      .Box(maxX - minX + pad * 2, maxY - minY + pad * 2, maxZ - minZ + pad * 2)
      .moved(smlib.Pos((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2));

    for (const w of walls) {
      const wn = w.normalAt();
      const wo = facePoint(w);
      wedge = wedge.split(new smlib.Plane(new smlib.Vector(wo.x, wo.y, wo.z), undefined, wn), 'below');
    }
    const oVec = new smlib.Vector(origin.x, origin.y, origin.z);
    const nVec = new smlib.Vector(normal.x, normal.y, normal.z);
    try {
      wedge = wedge.split(new smlib.Plane(oVec.add(nVec.mul(distance)), undefined, nVec), 'below');
    } catch {
      // Already strictly on the solid side of the offset plane (consumed by slanted wall).
    }
    try {
      wedge = wedge.split(new smlib.Plane(oVec.add(nVec.mul(seat - 0.1)), undefined, nVec.neg()), 'below');
    } catch {
      // Already strictly in front of the seat plane.
    }

    const inputStrict = part.isValid({ strict: true });
    const beforeSolids = [...part.solids()].length;
    const beforeVol = part.volume;
    const fused = part.fuse(wedge);
    const fusedClean =
      fused.isValid({ strict: true }) ||
      (fused.isValid() &&
        (!inputStrict || !fused.check().some((c) => !/EvalSTEP|EvalNurb/i.test(c.message))) &&
        !fused.check().some((c) => /bad orientation|zero area/i.test(c.message)));
    if (
      fusedClean &&
      [...fused.solids()].length === beforeSolids &&
      fused.volume > beforeVol + 1e-6
    ) {
      return fused;
    }
    return null;
  } catch {
    return null;
  }
}

function pullBoundaryCap(
  smlib: typeof import('@classcad/smlibwasm'),
  part: SmlibPart,
  face: Face,
  distance: number,
  normal: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
  cap: Face[],
  seat: number,
): SmlibPart {
  const slantedConsumed = pullSlantedConsumedCap(smlib, part, face, distance, normal, origin, cap, seat);
  if (slantedConsumed) return slantedConsumed;
  const movedCap = moveBoundaryCap(part, normal, origin, distance, cap);
  if (movedCap) return movedCap;
  const refilleted = defeatureAndRefilletBoundaryCap(smlib, part, face, normal, origin, distance, cap);
  if (refilleted) return refilleted;
  const ext = capUvExtents(cap, normal, origin);
  const allPartFaces = [...part.faces()];
  const isOutermost = allPartFaces.every((item) => signedAlong(normal, item.center(), origin) <= 0.05);
  const hasOpposingWallInSlice = allPartFaces.some((item) => {
    if (!item.isPlanar || cap.some((kept) => kept.equals(item))) return false;
    const fn = item.normalAt();
    if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z > -0.99) return false;
    const along = signedAlong(normal, item.center(), origin);
    return along < -0.1 && along > seat + 0.1;
  });
  let hasInnerWallInNegSweep = false;
  if (distance < 0 && isOutermost && !hasOpposingWallInSlice) {
    let minPartAlong = Infinity;
    const partBb = part.bbox();
    for (const x of [partBb.min.x, partBb.max.x]) {
      for (const y of [partBb.min.y, partBb.max.y]) {
        for (const z of [partBb.min.z, partBb.max.z]) {
          const a = (x - origin.x) * normal.x + (y - origin.y) * normal.y + (z - origin.z) * normal.z;
          if (a < minPartAlong) minPartAlong = a;
        }
      }
    }
    hasInnerWallInNegSweep = allPartFaces.some((item) => {
      if (!item.isPlanar || cap.some((kept) => kept.equals(item))) return false;
      const fn = item.normalAt();
      if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z > -0.99) return false;
      const along = signedAlong(normal, item.center(), origin);
      return along <= seat + 0.1 && along > seat + distance + 0.1 && along > minPartAlong + 0.5;
    });
  }
  const canSplitGlobal =
    isOutermost &&
    !hasOpposingWallInSlice &&
    !hasInnerWallInNegSweep &&
    [...part.faces()].every((item) => {
      if (cap.some((kept) => kept.equals(item))) return true;
      const bb = item.bbox();
      let outsideUv = true;
      let maxAlong = -Infinity;
      for (const x of [bb.min.x, bb.max.x]) {
        for (const y of [bb.min.y, bb.max.y]) {
          for (const z of [bb.min.z, bb.max.z]) {
            const dx = x - origin.x;
            const dy = y - origin.y;
            const dz = z - origin.z;
            const pu = dx * ext.u.x + dy * ext.u.y + dz * ext.u.z;
            const pv = dx * ext.v.x + dy * ext.v.y + dz * ext.v.z;
            const a = dx * normal.x + dy * normal.y + dz * normal.z;
            if (a > maxAlong) maxAlong = a;
            if (pu >= ext.uMin - 0.1 && pu <= ext.uMax + 0.1 && pv >= ext.vMin - 0.1 && pv <= ext.vMax + 0.1) {
              outsideUv = false;
            }
          }
        }
      }
      if (!outsideUv) return true;
      const safeLimit = distance < 0 ? seat + distance : seat;
      return maxAlong <= safeLimit + 0.05;
    });

  // If any internal through-holes/bores straddle the split plane at `seat` within the cap's
  // UV footprint (e.g. mounting holes centered on a corner-fillet tangent plane), seal them
  // before splitting/bridging and carve them back out afterward so pulling the outer wall
  // never stretches round holes into slots.
  const sealStraddlingHoles = (
    srcPart: SmlibPart,
  ): { workPart: SmlibPart; holeVoid: SmlibPart | null } => {
    try {
      const straddlingSeeds: Face[] = [];
      for (const item of srcPart.faces()) {
        if (item.geomType !== 'cylinder' || cap.some((kept) => kept.equals(item))) continue;
        const bb = item.bbox();
        let minA = Infinity;
        let maxA = -Infinity;
        let inUv = false;
        for (const x of [bb.min.x, bb.max.x]) {
          for (const y of [bb.min.y, bb.max.y]) {
            for (const z of [bb.min.z, bb.max.z]) {
              const dx = x - origin.x;
              const dy = y - origin.y;
              const dz = z - origin.z;
              const a = dx * normal.x + dy * normal.y + dz * normal.z;
              if (a < minA) minA = a;
              if (a > maxA) maxA = a;
              const pu = dx * ext.u.x + dy * ext.u.y + dz * ext.u.z;
              const pv = dx * ext.v.x + dy * ext.v.y + dz * ext.v.z;
              if (pu >= ext.uMin - 0.5 && pu <= ext.uMax + 0.5 && pv >= ext.vMin - 0.5 && pv <= ext.vMax + 0.5) {
                inUv = true;
              }
            }
          }
        }
        if (!inUv || !(minA < seat - 0.1 && maxA > seat + 0.1)) continue;
        const fp = facePoint(item);
        const fn = item.normalAt([fp.x, fp.y, fp.z]);
        const cx = 0.5 * (bb.min.x + bb.max.x);
        const cy = 0.5 * (bb.min.y + bb.max.y);
        const cz = 0.5 * (bb.min.z + bb.max.z);
        if ((cx - fp.x) * fn.x + (cy - fp.y) * fn.y + (cz - fp.z) * fn.z <= 0) continue;
        straddlingSeeds.push(item);
      }
      if (straddlingSeeds.length === 0) return { workPart: srcPart, holeVoid: null };
      const holeChain: Face[] = [...straddlingSeeds];
      let added = true;
      while (added) {
        added = false;
        for (const item of [...holeChain]) {
          for (const edge of item.edges()) {
            let isSmooth = false;
            try {
              isSmooth = edge.convexity === 'smooth';
            } catch {
              isSmooth = false;
            }
            if (!isSmooth) continue;
            for (const nb of edge.faces()) {
              if (nb.isPlanar || cap.some((kept) => kept.equals(nb)) || holeChain.some((h) => h.equals(nb))) {
                continue;
              }
              holeChain.push(nb);
              added = true;
            }
          }
        }
      }
      const sealed = srcPart.removeFaces(holeChain);
      if (sealed.isValid()) {
        const v = sealed.cut(srcPart);
        if (v.volume > 1e-4) {
          return { workPart: sealed, holeVoid: v };
        }
      }
    } catch {
      // Fall back to unsealed part
    }
    return { workPart: srcPart, holeVoid: null };
  };

  if (canSplitGlobal) {
    const { workPart, holeVoid } = sealStraddlingHoles(part);
    const cut = face.plane.offset(seat);
    const [sideA, sideB] = workPart.split(cut, 'both');
    const capPart = signedAlong(normal, sideA.center(), origin) > signedAlong(normal, sideB.center(), origin) ? sideA : sideB;
    const base = capPart === sideA ? sideB : sideA;
    const moved = capPart.translate(normal.x * distance, normal.y * distance, normal.z * distance);
    let result: SmlibPart;
    if (distance > 0) {
      const seatFaces = [...base.faces()].filter((item) => {
        if (!item.isPlanar) return false;
        const fn = item.normalAt();
        if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z < 0.999) return false;
        return Math.abs(signedAlong(normal, item.center(), origin) - seat) < 0.05;
      });
      const bridges = seatFaces.length > 0 ? seatFaces : [outermostPlanar(base, normal, origin)];
      let out = base;
      for (const bf of bridges) {
        out = out.fuse(smlib.extrude(bf, distance, { direction: [normal.x, normal.y, normal.z] }));
      }
      result = out.fuse(moved);
    } else {
      result = base.split(face.plane.offset(seat + distance), 'below').fuse(moved);
    }
    return holeVoid ? result.cut(holeVoid) : result;
  }

  // Host body extends past `face` (or has unrelated geometry past `seat`): isolate only the cap within its own footprint.
  const { workPart: localWorkPart, holeVoid: localHoleVoid } = sealStraddlingHoles(part);
  // If pulling forward (`distance > 0`) would carry a concave front fillet past the top of
  // the adjacent perpendicular wall it rests against (creating a floating "shark fin" above
  // a flush/higher top), slice the cap at `face` (`alongMax = 0`) so the concave fillet is
  // left behind and absorbed cleanly by the upward bridge instead of sticking out into air.
  let frontBlendExceedsWall = false;
  if (distance > 0 && ext.front > 1e-3) {
    for (const item of cap) {
      if (item.equals(face) || signedAlong(normal, item.center(), origin) <= 1e-3) continue;
      for (const nb of item.neighbors()) {
        if (!nb.isPlanar || cap.some((kept) => kept.equals(nb))) continue;
        const wn = nb.normalAt();
        if (Math.abs(wn.x * normal.x + wn.y * normal.y + wn.z * normal.z) > 0.05) continue;
        const wbb = nb.bbox();
        let wallMax = -Infinity;
        for (const x of [wbb.min.x, wbb.max.x]) {
          for (const y of [wbb.min.y, wbb.max.y]) {
            for (const z of [wbb.min.z, wbb.max.z]) {
              const a = (x - origin.x) * normal.x + (y - origin.y) * normal.y + (z - origin.z) * normal.z;
              if (a > wallMax) wallMax = a;
            }
          }
        }
        if (ext.front + distance > wallMax + 0.05) {
          frontBlendExceedsWall = true;
          break;
        }
      }
      if (frontBlendExceedsWall) break;
    }
  }
  const capFrontMargin = [...localWorkPart.faces()].some(
    (item) =>
      !cap.some((kept) => kept.equals(item)) &&
      signedAlong(normal, item.center(), origin) > ext.front + 0.05,
  )
    ? 0.01
    : 1;
  const capTopAlong = frontBlendExceedsWall ? 0 : ext.front + capFrontMargin;
  const hullTopAlong = frontBlendExceedsWall ? 0 : ext.front + Math.max(capFrontMargin, 0.05);
  let usedHullBox = false;
  let capBox: SmlibPart;
  let capPart: SmlibPart;
  let base: SmlibPart;
  try {
    capBox = localCapBox(smlib, cap, normal, origin, seat, capTopAlong);
    capPart = localWorkPart.intersect(capBox);
    base = localWorkPart.cut(capBox);
  } catch {
    capBox = localCapHullBox(smlib, cap, normal, origin, seat, hullTopAlong);
    capPart = localWorkPart.intersect(capBox);
    base = localWorkPart.cut(capBox);
    usedHullBox = true;
  }

  // If the cap footprint encloses an internal opposing pocket wall between `face` and `seat`,
  // seal the pocket inside `capPart` before translating/bridging and carve `pocket` back out at the end.
  const pocketSeed = [...capPart.faces()].filter((item) => {
    if (!item.isPlanar) return false;
    const fn = item.normalAt();
    if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z > -0.99) return false;
    const along = signedAlong(normal, item.center(), origin);
    return along < -0.1 && along > seat + 0.1;
  });
  if (pocketSeed.length > 0) {
    const pocketChain = [...pocketSeed];
    try {
      let added = true;
      while (added) {
        added = false;
        for (const item of [...pocketChain]) {
          for (const edge of item.edges()) {
            let isSmooth = false;
            try {
              isSmooth = edge.convexity === 'smooth';
            } catch {
              isSmooth = false;
            }
            if (!isSmooth) continue;
            for (const neighbor of edge.faces()) {
              if (!pocketChain.some((kept) => kept.equals(neighbor))) {
                pocketChain.push(neighbor);
                added = true;
              }
            }
          }
        }
      }
      const sealed = capPart.removeFaces(pocketChain);
      if (sealed.isValid()) {
        const pocket = sealed.cut(capPart);
        if (pocket.volume > 1e-4) {
          const movedSealed = sealed.translate(
            normal.x * distance,
            normal.y * distance,
            normal.z * distance,
          );
          if (distance > 0) {
            const bridgeFaces = [...sealed.faces()].filter((item) => {
              if (!item.isPlanar) return false;
              const fn = item.normalAt();
              if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z > -0.999) return false;
              return Math.abs(signedAlong(normal, item.center(), origin) - seat) < 0.05;
            });
            let out = base;
            for (const bf of bridgeFaces) {
              out = out.fuse(smlib.extrude(bf, distance, { direction: [normal.x, normal.y, normal.z] }));
            }
            return mergeSmoothSplits(out.fuse(movedSealed).cut(pocket));
          }
          const negBox = localCapBox(smlib, cap, normal, origin, seat + distance, seat);
          const negVoid = negBox.cut(part);
          let out = base.cut(negBox);
          if (capFrontMargin < 0.5) {
            const cutPlanePos = ext.front + capFrontMargin;
            const protrudeBridges = [...out.faces()].filter((item) => {
              if (!item.isPlanar) return false;
              const fn = item.normalAt();
              if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z > -0.999) return false;
              return Math.abs(signedAlong(normal, item.center(), origin) - cutPlanePos) < 0.05;
            });
            for (const pf of protrudeBridges) {
              out = out.fuse(
                smlib.extrude(pf, -distance + capFrontMargin, {
                  direction: [-normal.x, -normal.y, -normal.z],
                }),
              );
            }
          }
          return mergeSmoothSplits(out.fuse(movedSealed).cut(pocket).cut(negVoid));
        }
      }
    } catch {
      // Fall back below if pocket sealing fails
    }
    // Thin-walled shell fallback for inward pull (distance < 0):
    // fill the cavity behind `pocketSeed` along `-normal` so `capBox.cut(filled)` isolates
    // ONLY the outer air bounded by `face` and its boundary rounds (never touching the inner
    // cavity wall or slanted cutouts), then shift that outer-air cutter inward by `distance`.
    if (distance < 0) {
      try {
        const fillDepth = Math.abs(seat) + Math.abs(distance) + 2;
        const fillDir: [number, number, number] = [-normal.x, -normal.y, -normal.z];
        let filled = capPart;
        for (const pf of pocketSeed) {
          filled = filled.fuse(smlib.extrude(pf, fillDepth, { direction: fillDir }) as SmlibPart);
        }
        const outerAir = capBox.cut(filled);
        if (outerAir.volume > 1e-4) {
          const cutter = outerAir.translate(
            normal.x * distance,
            normal.y * distance,
            normal.z * distance,
          );
          const cutRes = mergeSmoothSplits(part.cut(cutter));
          if (
            cutRes.isValid({ strict: true }) &&
            cutRes.check().length === 0 &&
            [...cutRes.solids()].length === [...part.solids()].length &&
            cutRes.volume < part.volume - 1e-4
          ) {
            return cutRes;
          }
        }
      } catch {
        // Fall through to generic cap cut below
      }
    }
  }

  // Outermost thin-walled cup inward pull when an interior cavity wall lies inside `[seat + distance, seat]`:
  // isolate only the outer air in front of `capPart`, extend it back past the original wall, and trim.
  if (hasInnerWallInNegSweep && distance < 0) {
    try {
      const frontPos = ext.front + capFrontMargin;
      const maxAlongPart = (p: SmlibPart): number => {
        const bb = p.bbox();
        let best = -Infinity;
        for (const x of [bb.min.x, bb.max.x]) {
          for (const y of [bb.min.y, bb.max.y]) {
            for (const z of [bb.min.z, bb.max.z]) {
              const a =
                (x - origin.x) * normal.x +
                (y - origin.y) * normal.y +
                (z - origin.z) * normal.z;
              if (a > best) best = a;
            }
          }
        }
        return best;
      };
      const voids = [...capBox.cut(capPart).solids()].filter(
        (v) => maxAlongPart(v) >= frontPos - 0.05,
      );
      if (voids.length > 0) {
        let outerAir = voids[0]!;
        for (let i = 1; i < voids.length; i += 1) outerAir = outerAir.fuse(voids[i]!);
        const frontFaces = [...outerAir.faces()].filter((item) => {
          if (!item.isPlanar) return false;
          const fn = item.normalAt();
          if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z < 0.999) return false;
          return Math.abs(signedAlong(normal, item.center(), origin) - frontPos) < 0.05;
        });
        let extAir = outerAir;
        for (const ff of frontFaces) {
          extAir = extAir.fuse(
            smlib.extrude(ff, Math.abs(distance) + 0.5, {
              direction: [normal.x, normal.y, normal.z],
            }),
          );
        }
        const cutter = extAir.translate(
          normal.x * distance,
          normal.y * distance,
          normal.z * distance,
        );
        const cutRes = mergeSmoothSplits(part.cut(cutter));
        if (
          cutRes.isValid({ strict: true }) &&
          cutRes.check().length === 0 &&
          [...cutRes.solids()].length === [...part.solids()].length &&
          cutRes.volume < part.volume - 1e-4
        ) {
          return cutRes;
        }
      }
    } catch {
      // Fall through to generic cap cut below
    }
  }

  if (pocketSeed.length > 0) {
    // Thin-walled shell fallback (e.g. open scoop/cup/box where inner wall opens to a rim
    // and cannot be removed with `removeFaces`).
    if (distance > 0) {
      const totalPlanarWires = (p: SmlibPart): number => {
        let total = 0;
        for (const f of p.faces()) {
          if (!f.isPlanar) continue;
          total += [...f.wires()].length;
        }
        return total;
      };
      let beforeTotalWires = -1;
      const getBeforeTotalWires = () =>
        beforeTotalWires < 0 ? (beforeTotalWires = totalPlanarWires(part)) : beforeTotalWires;
      let legacyThickened: SmlibPart | null = null;
      try {
        const movedCap = capPart.translate(normal.x * distance, normal.y * distance, normal.z * distance);
        let out = part;
        const bridgeFaces = [...capPart.faces()].filter((item) => {
          if (!item.isPlanar) return false;
          const fn = item.normalAt();
          if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z > -0.999) return false;
          return Math.abs(signedAlong(normal, item.center(), origin) - seat) < 0.05;
        });
        for (const bf of bridgeFaces) {
          try {
            out = out.fuse(smlib.extrude(bf, distance, { direction: [normal.x, normal.y, normal.z] }));
          } catch {
            // Skip degenerate bridge face
          }
        }
        for (const pf of pocketSeed) {
          try {
            out = out.fuse(smlib.extrude(pf, distance, { direction: [normal.x, normal.y, normal.z] }));
          } catch {
            // Skip any face that cannot be swept along normal
          }
        }
        out = out.fuse(smlib.extrude(face, distance, { direction: [normal.x, normal.y, normal.z] }));
        let thickened = out.fuse(movedCap);
        if (thickened.isValid() && thickened.volume > part.volume + 1e-4) {
          // Heal any small corner-fillet notches left inside the newly added slab (along > 0.2).
          // Expand each seed across concave/smooth edges inside the slab so removeFaces gets every
          // wall and floor face of the notch pocket.
          const notchSeeds = [...thickened.faces()].filter((item) => {
            const c = item.center();
            const along = signedAlong(normal, c, origin);
            if (along <= 0.2 || along >= distance - 0.1) return false;
            const fn = item.normalAt();
            return fn.x * normal.x + fn.y * normal.y + fn.z * normal.z < -0.15;
          });
          if (notchSeeds.length > 0) {
            // Group connected notch faces into individual pockets
            const visited: Face[] = [];
            const pocketGroups: Face[][] = [];
            for (const seed of notchSeeds) {
              if (visited.some((v) => v.equals(seed))) continue;
              const group: Face[] = [seed];
              const queue: Face[] = [seed];
              visited.push(seed);
              while (queue.length > 0 && group.length < 32) {
                const cur = queue.shift()!;
                for (const edge of cur.edges()) {
                  let conv = '';
                  try {
                    conv = edge.convexity;
                  } catch {
                    conv = '';
                  }
                  if (conv !== 'concave' && conv !== 'smooth') continue;
                  for (const adj of edge.faces()) {
                    if (group.some((p) => p.equals(adj))) continue;
                    const ac = adj.center();
                    const aAlong = signedAlong(normal, ac, origin);
                    if (aAlong <= 0.1 || aAlong >= distance - 0.1) continue;
                    group.push(adj);
                    visited.push(adj);
                    queue.push(adj);
                  }
                }
              }
              pocketGroups.push(group);
            }

            // First try native removeFaces on all pocket faces; if curved corners prevent healing,
            // fill each pocket with a tight solid plug clipped flush to its adjacent planar host faces.
            const allPocketFaces = pocketGroups.flat();
            let healedAll = false;
            try {
              const healed = thickened.removeFaces(allPocketFaces);
              if (healed.isValid() && healed.volume >= thickened.volume - 1e-3) {
                thickened = healed;
                healedAll = true;
              }
            } catch {
              healedAll = false;
            }

            if (!healedAll) {
              for (const group of pocketGroups) {
                try {
                  let minX = Infinity, minY = Infinity, minZ = Infinity;
                  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
                  const hostPlanes: Face[] = [];
                  for (const gf of group) {
                    const bb = gf.bbox();
                    if (bb.min.x < minX) minX = bb.min.x;
                    if (bb.min.y < minY) minY = bb.min.y;
                    if (bb.min.z < minZ) minZ = bb.min.z;
                    if (bb.max.x > maxX) maxX = bb.max.x;
                    if (bb.max.y > maxY) maxY = bb.max.y;
                    if (bb.max.z > maxZ) maxZ = bb.max.z;
                    for (const nb of gf.neighbors()) {
                      if (group.some((g) => g.equals(nb)) || !nb.isPlanar) continue;
                      if (!hostPlanes.some((h) => h.equals(nb))) hostPlanes.push(nb);
                    }
                  }
                  const pad = 0.08;
                  const x0 = minX - pad;
                  const x1 = maxX + pad;
                  const y0 = minY - pad;
                  const y1 = maxY + pad;
                  const z0 = minZ - pad;
                  const z1 = maxZ + pad;
                  const sz = z1 - z0;
                  if (x1 - x0 <= 1e-3 || y1 - y0 <= 1e-3 || sz <= 1e-3) continue;
                  const plugPlane = new smlib.Plane([x0, y0, z0], [1, 0, 0], [0, 0, 1]);
                  const plugSketch = smlib
                    .Polygon([0, 0, 0], [x1 - x0, 0, 0], [x1 - x0, y1 - y0, 0], [0, y1 - y0, 0])
                    .on(plugPlane);
                  let plug = plugSketch.extrude(sz);
                  const midX = (minX + maxX) * 0.5;
                  const midY = (minY + maxY) * 0.5;
                  const midZ = (minZ + maxZ) * 0.5;
                  for (const host of hostPlanes) {
                    try {
                      const hc = host.center();
                      const hn = host.normalAt();
                      const side = (midX - hc.x) * hn.x + (midY - hc.y) * hn.y + (midZ - hc.z) * hn.z;
                      // Only clip against outer rim/boundary faces where the pocket sits on the material ('below') side
                      if (side >= -1e-3) continue;
                      const clipped = plug.split(host.plane, 'below');
                      if (clipped.isValid() && clipped.volume > 1e-4) {
                        plug = clipped;
                      }
                    } catch {
                      // Host plane does not intersect plug
                    }
                  }
                  const filled = thickened.fuse(plug);
                  if (filled.isValid() && filled.volume >= thickened.volume - 1e-3) {
                    thickened = filled;
                  }
                } catch {
                  // Skip pocket if plug creation fails
                }
              }
            }
          }
          if (totalPlanarWires(thickened) <= getBeforeTotalWires()) {
            return thickened;
          }
          legacyThickened = thickened;
        }
      } catch {
        // Fall through to cavity-free solidCap recovery below
      }
      // If the legacy thickening left crescent corner holes in a rim face (more wires than before)
      // or failed, build a cavity-free `solidCap = capBox \ outerAir`, bridge & fuse it, then cut
      // back only the original `innerCavity`.
      try {
        const frontPos = ext.front + capFrontMargin;
        const maxAlongPart = (p: SmlibPart): number => {
          const bb = p.bbox();
          let best = -Infinity;
          for (const x of [bb.min.x, bb.max.x]) {
            for (const y of [bb.min.y, bb.max.y]) {
              for (const z of [bb.min.z, bb.max.z]) {
                const a =
                  (x - origin.x) * normal.x +
                  (y - origin.y) * normal.y +
                  (z - origin.z) * normal.z;
                if (a > best) best = a;
              }
            }
          }
          return best;
        };
        const voids = [...capBox.cut(capPart).solids()];
        const outerAir: SmlibPart[] = [];
        const innerCavity: SmlibPart[] = [];
        for (const v of voids) {
          if (maxAlongPart(v) >= frontPos - 0.05) outerAir.push(v);
          else innerCavity.push(v);
        }
        if (outerAir.length > 0 && innerCavity.length > 0) {
          let solidCap = capBox;
          for (const oa of outerAir) solidCap = solidCap.cut(oa);
          if (solidCap.isValid() && solidCap.volume > capPart.volume + 1e-4) {
            const movedSolidCap = solidCap.translate(
              normal.x * distance,
              normal.y * distance,
              normal.z * distance,
            );
            const backFaces = [...solidCap.faces()].filter((item) => {
              if (!item.isPlanar) return false;
              const fn = item.normalAt();
              if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z > -0.999) return false;
              return Math.abs(signedAlong(normal, item.center(), origin) - seat) < 0.05;
            });
            const buildFrom = (start: SmlibPart): SmlibPart => {
              let acc = start;
              for (const bf of backFaces) {
                acc = acc.fuse(
                  smlib.extrude(bf, distance, { direction: [normal.x, normal.y, normal.z] }),
                );
              }
              acc = acc.fuse(movedSolidCap);
              for (const ic of innerCavity) {
                acc = acc.cut(ic);
              }
              return mergeSmoothSplits(acc);
            };
            // Prefer starting from `base = part.cut(capBox)` so the old curved fillets in
            // `capPart` do not overlap and self-intersect with `movedSolidCap`. If cutting
            // right on the tangent fillet seam (`seat`) leaves degenerate sliver loops or
            // extra planar wires, retry shifting the split plane 0.1mm deeper into the
            // straight walls (`seat - 0.1`) to stay clear of the tangent seam.
            const severeCountOf = (p: SmlibPart) =>
              p.isValid({ strict: true })
                ? 0
                : p.check().filter((c) => /bad orientation|zero area/i.test(c.message)).length;
            let healed: SmlibPart | null = null;
            try {
              const fromBase = buildFrom(base);
              if (
                fromBase.isValid() &&
                fromBase.volume > part.volume + 1e-4 &&
                [...fromBase.solids()].length === [...part.solids()].length
              ) {
                healed = fromBase;
              }
            } catch {
              // Fall back below
            }
            if (!healed || severeCountOf(healed) > 0 || totalPlanarWires(healed) > getBeforeTotalWires()) {
              try {
                const shift = 0.1;
                const safeSeat = seat - shift;
                const safeBox = localCapBox(smlib, cap, normal, origin, safeSeat, ext.front + capFrontMargin);
                const safeCapPart = part.intersect(safeBox);
                const safeBase = part.cut(safeBox);
                const safeVoids = [...safeBox.cut(safeCapPart).solids()];
                const safeOuter: SmlibPart[] = [];
                const safeInner: SmlibPart[] = [];
                for (const v of safeVoids) {
                  if (maxAlongPart(v) >= frontPos - 0.05) safeOuter.push(v);
                  else safeInner.push(v);
                }
                if (safeOuter.length > 0 && safeInner.length > 0) {
                  let safeSolidCap = safeBox;
                  for (const oa of safeOuter) safeSolidCap = safeSolidCap.cut(oa);
                  if (safeSolidCap.isValid() && safeSolidCap.volume > safeCapPart.volume + 1e-4) {
                    const safeMoved = safeSolidCap.translate(
                      normal.x * distance,
                      normal.y * distance,
                      normal.z * distance,
                    );
                    const safeBack = [...safeSolidCap.faces()].filter((item) => {
                      if (!item.isPlanar) return false;
                      const fn = item.normalAt();
                      if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z > -0.999) return false;
                      return Math.abs(signedAlong(normal, item.center(), origin) - safeSeat) < 0.05;
                    });
                    let acc = safeBase;
                    for (const bf of safeBack) {
                      acc = acc.fuse(
                        smlib.extrude(bf, distance, { direction: [normal.x, normal.y, normal.z] }),
                      );
                    }
                    acc = acc.fuse(safeMoved);
                    for (const ic of safeInner) {
                      acc = acc.cut(ic);
                    }
                    const safeHealed = mergeSmoothSplits(acc);
                    if (
                      safeHealed.isValid() &&
                      safeHealed.volume > part.volume + 1e-4 &&
                      [...safeHealed.solids()].length === [...part.solids()].length &&
                      (!healed || severeCountOf(safeHealed) < severeCountOf(healed) || totalPlanarWires(safeHealed) < totalPlanarWires(healed))
                    ) {
                      healed = safeHealed;
                    }
                  }
                }
              } catch {
                // Keep previous healed candidate
              }
            }
            if (!healed) {
              healed = buildFrom(part);
            }
            if (
              healed.isValid() &&
              healed.volume > part.volume + 1e-4 &&
              [...healed.solids()].length === [...part.solids()].length &&
              (totalPlanarWires(healed) <= getBeforeTotalWires() || severeCountOf(healed) === 0)
            ) {
              return healed;
            }
          }
        }
      } catch {
        // Fall through to legacyThickened or standard capPart below
      }
      if (legacyThickened) return legacyThickened;
    }
  }

  const moved = capPart.translate(normal.x * distance, normal.y * distance, normal.z * distance);
  let localResult: SmlibPart;
  if (distance > 0) {
    const bridgeFaces = [...capPart.faces()].filter((item) => {
      if (!item.isPlanar) return false;
      const fn = item.normalAt();
      if (fn.x * normal.x + fn.y * normal.y + fn.z * normal.z > -0.999) return false;
      return Math.abs(signedAlong(normal, item.center(), origin) - seat) < 0.05;
    });
    let out = base;
    for (const bf of bridgeFaces) {
      out = out.fuse(smlib.extrude(bf, distance, { direction: [normal.x, normal.y, normal.z] }));
    }
    localResult = out.fuse(moved);
  } else {
    const negBox = usedHullBox
      ? localCapHullBox(smlib, cap, normal, origin, seat + distance, seat)
      : localCapBox(smlib, cap, normal, origin, seat + distance, seat);
    localResult = base.cut(negBox).fuse(moved);
  }
  return localHoleVoid ? localResult.cut(localHoleVoid) : localResult;
}

function localCapHullBox(
  smlib: typeof import('@classcad/smlibwasm'),
  cap: Face[],
  normal: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
  alongMin: number,
  alongMax: number,
): SmlibPart {
  const { u, v } = capUvExtents(cap, normal, origin);
  const pts: [number, number][] = [];
  const push3 = (p: { x: number; y: number; z: number }) => {
    const dx = p.x - origin.x;
    const dy = p.y - origin.y;
    const dz = p.z - origin.z;
    pts.push([dx * u.x + dy * u.y + dz * u.z, dx * v.x + dy * v.y + dz * v.z]);
  };
  for (const item of cap) {
    for (const edge of item.edges()) {
      try {
        push3(edge.start);
        push3(edge.end);
        if (edge.geomType !== 'line') {
          const eAny = edge as unknown as { pointAt?: (t: number) => { x: number; y: number; z: number } };
          if (typeof eAny.pointAt === 'function') {
            for (let k = 1; k < 16; k += 1) {
              push3(eAny.pointAt(k / 16));
            }
          } else {
            push3(edge.center());
          }
        }
      } catch {
        // Ignore degenerate edges
      }
    }
  }
  if (pts.length < 3) {
    return localCapBox(smlib, cap, normal, origin, alongMin, alongMax, 0.5);
  }
  const computeHull = (raw: [number, number][]): [number, number][] => {
    const sorted = [...raw].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const dedup: [number, number][] = [];
    for (const p of sorted) {
      const prev = dedup[dedup.length - 1];
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-2) {
        dedup.push(p);
      }
    }
    const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
      (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower: [number, number][] = [];
    for (const p of dedup) {
      while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 1e-3) {
        lower.pop();
      }
      lower.push(p);
    }
    const upper: [number, number][] = [];
    for (let i = dedup.length - 1; i >= 0; i -= 1) {
      const p = dedup[i]!;
      while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 1e-3) {
        upper.pop();
      }
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  };

  const hull = computeHull(pts);
  if (hull.length < 3) {
    return localCapBox(smlib, cap, normal, origin, alongMin, alongMax, 0.5);
  }

  // Collect perpendicular planar walls of `part` that touch `cap` (e.g. a housing wall
  // meeting a boss's concave fillet). We clamp padded hull points to these wall planes so
  // the hull never cuts into an adjacent wall, while padding all open-air edges outward by
  // 0.5mm so curved outer rims are never grazed tangentially.
  const wallConstraints: { a: [number, number]; nx: number; ny: number }[] = [];
  for (const item of cap) {
    for (const nb of item.neighbors()) {
      if (!nb.isPlanar || cap.some((kept) => kept.equals(nb))) continue;
      const wn = nb.normalAt();
      if (Math.abs(wn.x * normal.x + wn.y * normal.y + wn.z * normal.z) > 0.05) continue;
      // Outward normal of the capBox toward the wall is `-wn` (pointing into the wall).
      const nx = -(wn.x * u.x + wn.y * u.y + wn.z * u.z);
      const ny = -(wn.x * v.x + wn.y * v.y + wn.z * v.z);
      const nLen = Math.hypot(nx, ny);
      if (nLen < 0.5) continue;
      const wc = nb.center();
      const dx = wc.x - origin.x;
      const dy = wc.y - origin.y;
      const dz = wc.z - origin.z;
      const au = dx * u.x + dy * u.y + dz * u.z;
      const av = dx * v.x + dy * v.y + dz * v.z;
      const unx = nx / nLen;
      const uny = ny / nLen;
      if (
        !wallConstraints.some(
          (w) =>
            w.nx * unx + w.ny * uny > 0.999 &&
            Math.abs((au - w.a[0]) * w.nx + (av - w.a[1]) * w.ny) < 0.05,
        )
      ) {
        wallConstraints.push({ a: [au, av], nx: unx, ny: uny });
      }
    }
  }
  const clampToWalls = (p: [number, number]): [number, number] => {
    let px = p[0];
    let py = p[1];
    for (const w of wallConstraints) {
      const over = (px - w.a[0]) * w.nx + (py - w.a[1]) * w.ny;
      if (over > 0) {
        px -= over * w.nx;
        py -= over * w.ny;
      }
    }
    return [px, py];
  };
  const paddedPts: [number, number][] = [];
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 1e-4) continue;
    // Outward normal for CCW polygon is (ey, -ex) / len
    const nx = ey / len;
    const ny = -ex / len;
    // Project outward offset so it never pushes any point toward or along a touching wall plane.
    let ox = nx * 1.0;
    let oy = ny * 1.0;
    for (const w of wallConstraints) {
      const towardWall = ox * w.nx + oy * w.ny;
      if (towardWall > 0) {
        ox -= towardWall * w.nx;
        oy -= towardWall * w.ny;
      }
    }
    const nearWall = (p: [number, number]) =>
      wallConstraints.some((w) => Math.abs((p[0] - w.a[0]) * w.nx + (p[1] - w.a[1]) * w.ny) < 0.05);
    paddedPts.push(nearWall(a) ? a : clampToWalls([a[0] + ox, a[1] + oy]));
    paddedPts.push(nearWall(b) ? b : clampToWalls([b[0] + ox, b[1] + oy]));
  }
  const finalHull = computeHull(paddedPts);
  const poly: [number, number, number][] = (finalHull.length >= 3 ? finalHull : hull).map(([pu, pv]) => [pu, pv, 0]);
  const baseOrigin: [number, number, number] = [
    origin.x + normal.x * alongMin,
    origin.y + normal.y * alongMin,
    origin.z + normal.z * alongMin,
  ];
  const plane = new smlib.Plane(baseOrigin, [u.x, u.y, u.z], [normal.x, normal.y, normal.z]);
  return smlib.Polygon(...poly).on(plane).extrude(Math.max(1e-3, alongMax - alongMin));
}

function localCapBox(
  smlib: typeof import('@classcad/smlibwasm'),
  cap: Face[],
  normal: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
  alongMin: number,
  alongMax: number,
  uvPad = 0,
): SmlibPart {
  const { u, uMin, uMax, vMin, vMax } = capUvExtents(cap, normal, origin);
  const baseOrigin: [number, number, number] = [
    origin.x + normal.x * alongMin,
    origin.y + normal.y * alongMin,
    origin.z + normal.z * alongMin,
  ];
  const plane = new smlib.Plane(baseOrigin, [u.x, u.y, u.z], [normal.x, normal.y, normal.z]);
  const sketch = smlib.Polygon(
    [uMin - uvPad, vMin - uvPad, 0],
    [uMax + uvPad, vMin - uvPad, 0],
    [uMax + uvPad, vMax + uvPad, 0],
    [uMin - uvPad, vMax + uvPad, 0],
  ).on(plane);
  return sketch.extrude(Math.max(1e-3, alongMax - alongMin));
}

/** The selected face plus the blends on its edges, or null when the face is sharp. */
function boundaryCap(part: SmlibPart, face: Face): Face[] | null {
  // Global B-Rep blend recognition (`filletFaces`) can stall WASM on heavy imported STEP
  // bodies (>60 faces); `isSmoothToFace` below already detects smooth fillets bordering `face`.
  const rounds = part.faces().length > 60 ? [] : filletFaces(part);
  const isRound = (item: Face) => rounds.some((round) => round.equals(item));
  const normal = face.normalAt();
  const origin = facePoint(face);
  const signedAlignOf = (item: Face) => {
    const fn = item.normalAt();
    return fn.x * normal.x + fn.y * normal.y + fn.z * normal.z;
  };
  const alignOf = (item: Face) => Math.abs(signedAlignOf(item));
  const meetsBeveledWall = (item: Face) => {
    const fn = item.normalAt();
    return [...item.neighbors()].some((neighbor) => {
      if (neighbor.equals(face) || alignOf(neighbor) >= 0.2) return false;
      const wn = neighbor.normalAt();
      // A real edge chamfer transitions between `face` and a perpendicular wall `W` with
      // the same bevel orientation (`fn · wn > 0.25`). A slanted wall meeting a perpendicular
      // front/back face at 90° (`fn · wn ≈ 0`) or a vertical stem at a concave V-notch
      // (`fn · wn < 0`) is NOT a chamfer.
      return fn.x * wn.x + fn.y * wn.y + fn.z * wn.z > 0.25;
    });
  };
  const isSmoothToFace = (item: Face) => {
    for (const edge of face.edges()) {
      let touches = false;
      for (const owner of edge.faces()) {
        if (owner.equals(item)) {
          touches = true;
          break;
        }
      }
      if (!touches) continue;
      try {
        if (edge.convexity === 'smooth') return true;
      } catch {
        // Check surface normal agreement along the shared edge if convexity probe fails
      }
      try {
        const pt = edge.center();
        const ni = item.normalAt(pt);
        if (Math.abs(ni.x * normal.x + ni.y * normal.y + ni.z * normal.z) > 0.94) {
          return true;
        }
      } catch {
        // Ignore probe errors
      }
    }
    return false;
  };
  const isConvexToFace = (item: Face) => {
    let sawShared = false;
    for (const edge of face.edges()) {
      let touches = false;
      for (const owner of edge.faces()) {
        if (owner.equals(item)) {
          touches = true;
          break;
        }
      }
      if (!touches) continue;
      sawShared = true;
      try {
        if (edge.convexity === 'concave') return false;
      } catch {
        // Fall through to geometric convexity check below
      }
      // Geometric check: for a convex outer rim chamfer, the neighbor's interior lies
      // BEHIND `face` along `face`'s outward normal (signedAlong < 0). For a concave
      // pocket/cutout wall, the neighbor's interior lies IN FRONT of `face` (signedAlong > 0).
      if (signedAlong(normal, facePoint(item), origin) > 1e-4) return false;
    }
    return sawShared;
  };
  const isCornerBlend = (item: Face) => {
    if (isRound(item)) return true;
    if (!item.isPlanar && (item.geomType === 'bspline' || item.geomType === 'sphere' || item.geomType === 'revolution' || item.geomType === 'torus')) {
      return Boolean(item.name && item.name.includes('blend'));
    }
    const sa = signedAlignOf(item);
    return item.isPlanar && sa > 0.2 && sa < 0.98 && meetsBeveledWall(item);
  };
  const isCapBlend = (item: Face) => {
    if ((isRound(item) || (!item.isPlanar && (item.geomType === 'revolution' || item.geomType === 'torus'))) && isSmoothToFace(item)) {
      return true;
    }
    const sa = signedAlignOf(item);
    return item.isPlanar && sa > 0.2 && sa < 0.98 && isConvexToFace(item) && meetsBeveledWall(item);
  };
  const edgeBlends = [...face.neighbors()].filter(isCapBlend);
  if (edgeBlends.length === 0) return null;
  const reach = Math.max(1, ...edgeBlends.map((item) => Math.abs(signedAlong(normal, item.center(), origin))));
  const cap = [face, ...edgeBlends];
  const candidates: Face[] = [];
  for (const blend of edgeBlends) {
    try {
      for (const item of blend.neighbors()) {
        if (cap.some((kept) => kept.equals(item)) || candidates.some((seen) => seen.equals(item))) continue;
        candidates.push(item);
      }
    } catch {
      // Ignore neighbor traversal errors
    }
  }
  for (const item of candidates) {
    if (!isCornerBlend(item)) continue;
    const hits = [...item.neighbors()].filter((neighbor) => edgeBlends.some((blend) => blend.equals(neighbor))).length;
    if (hits < 2) continue;
    const along = signedAlong(normal, item.center(), origin);
    if (along > -reach * 2 && along < reach) cap.push(item);
  }
  return cap;
}

/** How far inward the cap meets the walls that stay, along the outward normal. */
function capSeat(
  cap: Face[],
  face: Face,
  normal: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
): number {
  let seat = 0;
  for (const item of cap) {
    if (item.equals(face)) continue;
    for (const edge of item.edges()) {
      const outside = [...edge.faces()].some((owner) => !cap.some((kept) => kept.equals(owner)));
      if (!outside) continue;
      for (const point of [edge.start, edge.end, edge.center()]) {
        const along = signedAlong(normal, point, origin);
        if (along < seat) seat = along;
      }
    }
  }
  return seat;
}

function outermostPlanar(
  part: SmlibPart,
  normal: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
): Face {
  const planar = [...part.faces()].filter((item) => item.isPlanar);
  if (planar.length === 0) throw new Error('Face pull could not find the wall under that face.');
  return planar.reduce((best, item) =>
    signedAlong(normal, item.center(), origin) > signedAlong(normal, best.center(), origin) ? item : best,
  );
}

function signedAlong(
  normal: { x: number; y: number; z: number },
  point: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
): number {
  return (point.x - origin.x) * normal.x + (point.y - origin.y) * normal.y + (point.z - origin.z) * normal.z;
}

export function boxFaceRole(face: Face, width: number, depth: number, height: number): string {
  const c = face.center();
  const tol = 1e-4;
  if (Math.abs(c.z - height / 2) < tol) return 'cap.end';
  if (Math.abs(c.z + height / 2) < tol) return 'cap.start';
  if (Math.abs(c.x - width / 2) < tol) return 'side.posX';
  if (Math.abs(c.x + width / 2) < tol) return 'side.negX';
  if (Math.abs(c.y - depth / 2) < tol) return 'side.posY';
  if (Math.abs(c.y + depth / 2) < tol) return 'side.negY';
  return `face.${face.geomType}`;
}

/**
 * The round is a new face. Name it from the edge that was filleted so the
 * edges around it stay E{face | face} instead of edge_12.
 */
function nameBlendFaces(
  part: SmlibPart,
  featureId: string,
  sources: { name: string; at: [number, number, number] }[],
): SmlibPart {
  const unnamed = [...part.faces()]
    .filter((face) => !face.name)
    .map((face) => {
      const center = face.center();
      return { face, at: [center.x, center.y, center.z] as [number, number, number] };
    })
    .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.at[2] - b.at[2]);
  const used = new Map<string, number>();
  const facesToName: Face[] = [];
  const namesToApply: string[] = [];
  for (const item of unnamed) {
    const source = nearestBlendSource(item.at, sources);
    const count = used.get(source) ?? 0;
    used.set(source, count + 1);
    const role = count === 0 ? 'blend' : `blend.${count}`;
    facesToName.push(item.face);
    namesToApply.push(makeFaceName(featureId, role, blendSource(source)));
  }
  return batchNameFaces(part, facesToName, namesToApply);
}

function nearestBlendSource(at: [number, number, number], sources: { name: string; at: [number, number, number] }[]): string {
  if (sources.length === 0) return 'round';
  let best = sources[0].name;
  let bestD = Infinity;
  for (const source of sources) {
    const d = Math.hypot(source.at[0] - at[0], source.at[1] - at[1], source.at[2] - at[2]);
    if (d < bestD) {
      bestD = d;
      best = source.name;
    }
  }
  return best;
}

/** Face names inside an edge name cannot contain `|` or `}`. */
function blendSource(edgeName: string): string {
  const match = edgeName.match(/^E\{([^}]*)\}/);
  if (!match) return 'round';
  const faces = match[1].split('~')[0].split('|').map((part) => part.trim()).filter(Boolean);
  return faces.join('+') || 'round';
}

/**
 * Expand a selection of edges to include any collinear straight continuation edges
 * meeting across a hidden coplanar face split (same two planar face normals).
 * Because Kerno hides coplanar seam edges visually, two collinear split segments
 * appear as one continuous edge to the user and must chamfer seamlessly together.
 */
function expandCollinearCoplanarEdges(edges: Edge[]): Edge[] {
  const result: Edge[] = [...edges];
  const hasEdge = (cand: Edge): boolean => result.some((existing) => existing.equals(cand));
  const queue: Edge[] = [...edges];

  const unitDir = (e: Edge): [number, number, number] | null => {
    const s = e.start;
    const t = e.end;
    const dx = t.x - s.x;
    const dy = t.y - s.y;
    const dz = t.z - s.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return null;
    return [dx / len, dy / len, dz / len];
  };

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.geomType !== 'line') continue;
    const dir = unitDir(cur);
    if (!dir) continue;
    const curFaces = [...cur.faces()];
    if (curFaces.length !== 2 || !curFaces[0].isPlanar || !curFaces[1].isPlanar) continue;
    const n0 = curFaces[0].normalAt(cur.center());
    const n1 = curFaces[1].normalAt(cur.center());

    for (const v of cur.vertices()) {
      for (const other of v.edges()) {
        if (other.geomType !== 'line' || hasEdge(other)) continue;
        const oDir = unitDir(other);
        if (!oDir) continue;
        const align = Math.abs(dir[0] * oDir[0] + dir[1] * oDir[1] + dir[2] * oDir[2]);
        if (align < 1 - 1e-4) continue;
        const oFaces = [...other.faces()];
        if (oFaces.length !== 2 || !oFaces[0].isPlanar || !oFaces[1].isPlanar) continue;
        const m0 = oFaces[0].normalAt(other.center());
        const m1 = oFaces[1].normalAt(other.center());
        const sameOrder =
          n0.x * m0.x + n0.y * m0.y + n0.z * m0.z > 0.999 &&
          n1.x * m1.x + n1.y * m1.y + n1.z * m1.z > 0.999;
        const swapOrder =
          n0.x * m1.x + n0.y * m1.y + n0.z * m1.z > 0.999 &&
          n1.x * m0.x + n1.y * m0.y + n1.z * m0.z > 0.999;
        if (!sameOrder && !swapOrder) continue;
        result.push(other);
        queue.push(other);
      }
    }
  }
  return result;
}

function reResolveEdgesOnPart(part: SmlibPart, targets: Edge[]): Edge[] {
  const candidates = [...part.edges()];
  const used = new Set<number>();
  const matched: Edge[] = [];
  for (const target of targets) {
    const mid = target.pointAt(0.5);
    const s = target.start;
    const en = target.end;
    const dx = en.x - s.x;
    const dy = en.y - s.y;
    const dz = en.z - s.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    const dir = { x: dx / len, y: dy / len, z: dz / len };
    let bestIdx = -1;
    let bestDist = 0.5;
    for (let j = 0; j < candidates.length; j += 1) {
      if (used.has(j)) continue;
      const cand = candidates[j]!;
      const cm = cand.pointAt(0.5);
      const d = Math.hypot(cm.x - mid.x, cm.y - mid.y, cm.z - mid.z);
      if (d >= bestDist) continue;
      const cs = cand.start;
      const ce = cand.end;
      const cdx = ce.x - cs.x;
      const cdy = ce.y - cs.y;
      const cdz = ce.z - cs.z;
      const clen = Math.hypot(cdx, cdy, cdz) || 1;
      const align = Math.abs((dir.x * cdx + dir.y * cdy + dir.z * cdz) / clen);
      if (align < 0.98) continue;
      bestDist = d;
      bestIdx = j;
    }
    if (bestIdx >= 0) {
      used.add(bestIdx);
      matched.push(candidates[bestIdx]!);
    }
  }
  return matched;
}

const resolvedNamedEdgesCache = new Map<string, { edge: Edge; source: { name: string; at: [number, number, number] } }[]>();
const MAX_RESOLVED_EDGE_CACHE = 24;

function resolveNamedEdgesCached(
  part: SmlibPart,
  edgeNames: string[],
): { edge: Edge; source: { name: string; at: [number, number, number] } }[] {
  const partId = (part as unknown as { _h?: { id?: number } })._h?.id;
  if (typeof partId !== 'number') return resolveNamedEdges(part, edgeNames);
  const key = `${partId}|${edgeNames.join('\0')}`;
  const hit = resolvedNamedEdgesCache.get(key);
  if (hit) return hit;
  const res = resolveNamedEdges(part, edgeNames);
  if (resolvedNamedEdgesCache.size >= MAX_RESOLVED_EDGE_CACHE) {
    const oldest = resolvedNamedEdgesCache.keys().next().value;
    if (oldest !== undefined) resolvedNamedEdgesCache.delete(oldest);
  }
  resolvedNamedEdgesCache.set(key, res);
  return res;
}

function resolveNamedEdges(
  solid: SmlibPart,
  edgeNames: string[],
  swapped: boolean[] = [],
): { edgeName: string; edge: Edge; swapped: boolean; source: { name: string; at: [number, number, number] } }[] {
  const byName = new Map(clickableEdges(solid).map((item) => [item.edgeName, item]));
  const missing = edgeNames.filter((name) => !byName.has(name));
  if (missing.length > 0) {
    const noun = missing.length === 1 ? 'That edge is' : 'Those edges are';
    throw new Error(`Edge not found: ${missing.join(', ')}. ${noun} not on this solid anymore. Pick again.`);
  }
  const result: { edgeName: string; edge: Edge; swapped: boolean; source: { name: string; at: [number, number, number] } }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < edgeNames.length; i++) {
    const name = edgeNames[i];
    if (seen.has(name)) continue;
    seen.add(name);
    const item = byName.get(name)!;
    const center = item.edge.center();
    result.push({
      edgeName: name,
      edge: item.edge,
      swapped: Boolean(swapped[i]),
      source: { name, at: [center.x, center.y, center.z] },
    });
  }
  return result;
}

/**
 * SMLib's `fillet` and `chamfer` operate on the outer shell only and do not
 * intersect against closed internal void shells (`voids()`), leaving an uncut
 * cavity shell poking through if a blend cuts past the wall. When all selected
 * edges lie on the outer shell of a single-solid body with voids, run the
 * blend on the healed outer shell and re-cut the voids afterward.
 */
const partNoVoidsCache = new Set<number>();
const MAX_NO_VOIDS_CACHE = 256;

function prepareClosedShellBlend(
  solid: SmlibPart,
  edges: Edge[],
): { work: SmlibPart; voids: SmlibPart[]; workEdges: Edge[] | null } {
  const partId = (solid as unknown as { _h?: { id?: number } })._h?.id;
  if (typeof partId === 'number' && partNoVoidsCache.has(partId)) {
    return { work: solid, voids: [], workEdges: null };
  }
  let voids: SmlibPart[] = [];
  try {
    voids = solid.voids();
  } catch {
    return { work: solid, voids: [], workEdges: null };
  }
  if (voids.length === 0 || solid.solids().length !== 1) {
    if (voids.length === 0 && typeof partId === 'number') {
      if (partNoVoidsCache.size >= MAX_NO_VOIDS_CACHE) {
        const oldest = partNoVoidsCache.values().next().value;
        if (oldest !== undefined) partNoVoidsCache.delete(oldest);
      }
      partNoVoidsCache.add(partId);
    }
    return { work: solid, voids: [], workEdges: null };
  }
  try {
    const outerShell = solid.shells()[0];
    const healed = outerShell?.heal();
    if (!healed || !('volume' in healed) || !(Number((healed as SmlibPart).volume) > Number(solid.volume))) {
      return { work: solid, voids: [], workEdges: null };
    }
    const outerPart = healed as SmlibPart;
    const candidates = [...outerPart.edges()];
    const matched: Edge[] = [];
    for (const edge of edges) {
      const c = edge.center();
      const len = edge.length;
      let best: Edge | null = null;
      let bestDist = 1e-3;
      for (const cand of candidates) {
        if (Math.abs(cand.length - len) > 1e-3) continue;
        const d = cand.center().distanceTo(c);
        if (d < bestDist) {
          bestDist = d;
          best = cand;
        }
      }
      if (!best || matched.includes(best)) {
        return { work: solid, voids: [], workEdges: null };
      }
      matched.push(best);
    }
    return { work: outerPart, voids, workEdges: matched };
  } catch {
    return { work: solid, voids: [], workEdges: null };
  }
}

function restoreClosedShellVoids(part: SmlibPart, voids: SmlibPart[], opLabel: string): SmlibPart {
  if (voids.length === 0) return part;
  try {
    const res = part.cut(...voids);
    if (!(Number(res.volume) > 1e-6) || !res.isValid()) {
      throw new Error(`${opLabel} cuts away the entire wall.`);
    }
    return res;
  } catch (err) {
    if (isFlushRefusal(err)) {
      throw new Error(`${opLabel} grazes an inner hollow cavity wall; adjust the size slightly.`);
    }
    throw err;
  }
}

/**
 * SMLib's JS setback guard assumes setback equals radius (90° planar corners),
 * rejecting concave cylinder-plane fillets whose contact point actually still
 * fits inside the planar shelf. When that happens, fuse the exact extruded
 * curvilinear fillet wedge directly onto the solid.
 */
const OVERLAP_FILLET_ERR_RE = /the radius is too large; the rounds on edges .* apart would overlap/i;

function hasUnselectedTangentNeighbor(work: SmlibPart, selected: Edge[]): boolean {
  const openSelected = selected.filter((e) => !e.isClosed);
  if (openSelected.length === 0) return false;
  const selCenters = selected.map((e) => edgeMidpointFast(e));
  const selLengths = selected.map((e) => edgeLengthFast(e));
  const isSelectedEdge = (cand: Edge): boolean => {
    const c = edgeMidpointFast(cand);
    const candLen = edgeLengthFast(cand);
    for (let i = 0; i < selected.length; i += 1) {
      const sc = selCenters[i]!;
      if (
        Math.hypot(c.x - sc.x, c.y - sc.y, c.z - sc.z) < 1e-3 &&
        Math.abs(candLen - selLengths[i]!) < 1e-3
      ) {
        return true;
      }
    }
    return false;
  };
  const allEdges = [...work.edges()];
  for (const e of openSelected) {
    const verts = e.vertices();
    if (verts.length < 2) continue;
    const p0 = verts[0]!;
    const p1 = verts[verts.length - 1]!;
    let t0: { x: number; y: number; z: number };
    let t1: { x: number; y: number; z: number };
    try {
      const d0 = e.tangentAt(0);
      const d1 = e.tangentAt(1);
      const l0 = Math.hypot(d0.x, d0.y, d0.z) || 1;
      const l1 = Math.hypot(d1.x, d1.y, d1.z) || 1;
      t0 = { x: d0.x / l0, y: d0.y / l0, z: d0.z / l0 };
      t1 = { x: d1.x / l1, y: d1.y / l1, z: d1.z / l1 };
    } catch {
      return true;
    }
    for (const cand of allEdges) {
      if (cand.isClosed || isSelectedEdge(cand)) continue;
      const cv = cand.vertices();
      if (cv.length < 2) continue;
      const cp0 = cv[0]!;
      const cp1 = cv[cv.length - 1]!;
      const checks: Array<[number, { x: number; y: number; z: number }]> = [];
      if (p0.distanceTo(cp0) < 1e-3) checks.push([0, t0]);
      if (p0.distanceTo(cp1) < 1e-3) checks.push([1, t0]);
      if (p1.distanceTo(cp0) < 1e-3) checks.push([0, t1]);
      if (p1.distanceTo(cp1) < 1e-3) checks.push([1, t1]);
      for (const [param, tSel] of checks) {
        try {
          const cd = cand.tangentAt(param);
          const cl = Math.hypot(cd.x, cd.y, cd.z) || 1;
          const dot = Math.abs((cd.x / cl) * tSel.x + (cd.y / cl) * tSel.y + (cd.z / cl) * tSel.z);
          if (dot > 0.98) return true;
        } catch {
          return true;
        }
      }
    }
  }
  return false;
}

function chordLengthToRadius(edge: Edge, chordMm: number): number {
  try {
    const fs = edge.faces();
    if (fs.length === 2) {
      const mid = edge.pointAt(0.5);
      const deg = fs[0].normalAt(mid).angleTo(fs[1].normalAt(mid));
      const theta = (deg * Math.PI) / 180;
      const denom = 2 * Math.sin(theta / 2);
      if (Number.isFinite(denom) && denom > 1e-3) {
        return chordMm / denom;
      }
    }
  } catch {
    // Fall back to 90-degree dihedral conversion (chord / sqrt(2))
  }
  return chordMm / Math.SQRT2;
}

function findWallCornerPairs(
  selected: Edge[],
): Array<{ outIdx: number; inIdx: number; thickness: number }> {
  if (selected.length < 2) return [];
  type Vec3 = { x: number; y: number; z: number };
  interface WallEdgeInfo {
    idx: number;
    convex: boolean;
    p0: Vec3;
    p1: Vec3;
    mid: Vec3;
    dir: Vec3;
    len: number;
    minProj: number;
    maxProj: number;
    nA: Vec3;
    nB: Vec3;
    air: Vec3;
  }
  const dot3 = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
  const norm3 = (v: Vec3): Vec3 | null => {
    const l = Math.hypot(v.x, v.y, v.z);
    return l > 1e-6 ? { x: v.x / l, y: v.y / l, z: v.z / l } : null;
  };

  const infos: WallEdgeInfo[] = [];
  for (let i = 0; i < selected.length; i += 1) {
    const e = selected[i]!;
    try {
      const len = e.length;
      if (!(len > 0.05)) continue;
      const p0 = e.start;
      const p1 = e.end;
      const mid = e.pointAt(0.5);
      const chordLen = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
      if (chordLen < 0.05 || chordLen < len * 0.995) continue;
      const dir: Vec3 = {
        x: (p1.x - p0.x) / chordLen,
        y: (p1.y - p0.y) / chordLen,
        z: (p1.z - p0.z) / chordLen,
      };
      const conv = e.convexity;
      if (conv !== 'convex' && conv !== 'concave') continue;
      const fs = e.faces();
      if (fs.length !== 2) continue;
      const nA = norm3(fs[0]!.normalAt(mid));
      const nB = norm3(fs[1]!.normalAt(mid));
      if (!nA || !nB || dot3(nA, nB) > 0.95) continue;
      const air = norm3({ x: nA.x + nB.x, y: nA.y + nB.y, z: nA.z + nB.z });
      if (!air) continue;
      const proj0 = dot3(p0, dir);
      const proj1 = dot3(p1, dir);
      infos.push({
        idx: i,
        convex: conv === 'convex',
        p0,
        p1,
        mid,
        dir,
        len: chordLen,
        minProj: Math.min(proj0, proj1),
        maxProj: Math.max(proj0, proj1),
        nA,
        nB,
        air,
      });
    } catch {
      // Skip edges whose B-Rep metadata cannot be queried cleanly.
    }
  }

  const outers = infos.filter((x) => x.convex);
  const inners = infos.filter((x) => !x.convex);
  if (outers.length === 0 || inners.length === 0) return [];

  const candidates: Array<{ outIdx: number; inIdx: number; perpLen: number; thickness: number }> = [];
  for (const out of outers) {
    for (const inn of inners) {
      if (Math.abs(dot3(out.dir, inn.dir)) < 0.99) continue;
      if (dot3(out.air, inn.air) > -0.85) continue;
      const inP0 = dot3(inn.p0, out.dir);
      const inP1 = dot3(inn.p1, out.dir);
      const overlap = Math.min(out.maxProj, Math.max(inP0, inP1)) - Math.max(out.minProj, Math.min(inP0, inP1));
      if (overlap <= 0.25 * Math.min(out.len, inn.len)) continue;
      const vx = out.mid.x - inn.mid.x;
      const vy = out.mid.y - inn.mid.y;
      const vz = out.mid.z - inn.mid.z;
      const along = vx * out.dir.x + vy * out.dir.y + vz * out.dir.z;
      const perp: Vec3 = {
        x: vx - along * out.dir.x,
        y: vy - along * out.dir.y,
        z: vz - along * out.dir.z,
      };
      const perpLen = Math.hypot(perp.x, perp.y, perp.z);
      if (perpLen < 0.05) continue;
      if (dot3(perp, out.air) / perpLen < 0.85) continue;
      const tA = dot3(perp, out.nA);
      const tB = dot3(perp, out.nB);
      if (tA <= 0.05 || tB <= 0.05) continue;
      if (Math.abs(tA - tB) / Math.max(tA, tB) > 0.2) continue;
      candidates.push({
        outIdx: out.idx,
        inIdx: inn.idx,
        perpLen,
        thickness: (tA + tB) * 0.5,
      });
    }
  }
  if (candidates.length === 0) return [];

  candidates.sort((a, b) => a.perpLen - b.perpLen);
  const usedOut = new Set<number>();
  const usedIn = new Set<number>();
  const pairs: Array<{ outIdx: number; inIdx: number; thickness: number }> = [];
  for (const c of candidates) {
    if (usedOut.has(c.outIdx) || usedIn.has(c.inIdx)) continue;
    usedOut.add(c.outIdx);
    usedIn.add(c.inIdx);
    pairs.push({ outIdx: c.outIdx, inIdx: c.inIdx, thickness: c.thickness });
  }
  return pairs;
}

function computeConcentricEdgeRadii(
  selected: Edge[],
  radius: number,
  ref: 'outer' | 'inner',
  pairs: ReadonlyArray<{ outIdx: number; inIdx: number; thickness: number }>,
): { edges: Edge[]; radii: number[] } | null {
  if (pairs.length === 0) return null;
  const assigned = new Map<number, number | null>(); // null => omit inner edge when R_out <= t
  for (const p of pairs) {
    if (ref === 'inner') {
      assigned.set(p.inIdx, radius);
      assigned.set(p.outIdx, radius + p.thickness);
    } else {
      assigned.set(p.outIdx, radius);
      const innerR = radius - p.thickness;
      assigned.set(p.inIdx, innerR >= 0.05 ? innerR : null);
    }
  }
  const activeEdges: Edge[] = [];
  const activeRadii: number[] = [];
  for (let i = 0; i < selected.length; i += 1) {
    if (assigned.has(i)) {
      const r = assigned.get(i);
      if (r === null || r === undefined) continue;
      activeEdges.push(selected[i]!);
      activeRadii.push(r);
    } else {
      activeEdges.push(selected[i]!);
      activeRadii.push(radius);
    }
  }
  if (activeEdges.length === 0) return null;
  return { edges: activeEdges, radii: activeRadii };
}

/**
 * When a fillet selection includes both outer (convex) and inner (concave) edges of the
 * same thin wall, applying all edges in one simultaneous SMLib pass causes the outer
 * fillet cylinder to slice through the un-filleted sharp inner corner (leaving detached
 * square corner chunks on Circular fillets and causing G2/G3 to fail at small radii).
 * Splitting vertex-disjoint inner-wall components into Pass 1 (concave first, reinforcing
 * the inside corner) and remaining outer-wall components into Pass 2 eliminates both bugs.
 */
function splitThinWallFilletPasses(
  activeEdges: Edge[],
  pairs: ReadonlyArray<{ outIdx: number; inIdx: number }>,
): { pass1Indices: number[]; pass2Indices: number[] } | null {
  if (pairs.length === 0 || activeEdges.length < 2) return null;
  const n = activeEdges.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  const ends = activeEdges.map((e) => ({ s: e.start, e: e.end }));
  const near = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-2;
  for (let i = 0; i < n; i += 1) {
    const ei = ends[i]!;
    for (let j = i + 1; j < n; j += 1) {
      const ej = ends[j]!;
      if (near(ei.s, ej.s) || near(ei.s, ej.e) || near(ei.e, ej.s) || near(ei.e, ej.e)) {
        unite(i, j);
      }
    }
  }
  const innerComps = new Set<number>();
  const outerComps = new Set<number>();
  for (const p of pairs) {
    innerComps.add(find(p.inIdx));
    outerComps.add(find(p.outIdx));
  }
  for (const c of innerComps) {
    if (outerComps.has(c)) return null;
  }
  const pass1Indices: number[] = [];
  const pass2Indices: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (innerComps.has(find(i))) pass1Indices.push(i);
    else pass2Indices.push(i);
  }
  if (pass1Indices.length === 0 || pass2Indices.length === 0) return null;
  return { pass1Indices, pass2Indices };
}

function hasThreeWayCornerInSubset(edges: Edge[]): boolean {
  if (edges.length < 3) return false;
  const clusters: Array<{ x: number; y: number; z: number; count: number }> = [];
  const add = (p: { x: number; y: number; z: number }) => {
    for (const c of clusters) {
      if (Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z) < 0.05) {
        c.count += 1;
        return;
      }
    }
    clusters.push({ x: p.x, y: p.y, z: p.z, count: 1 });
  };
  for (const e of edges) {
    const s = e.start;
    const en = e.end;
    if (Math.hypot(en.x - s.x, en.y - s.y, en.z - s.z) < 0.05) continue;
    add(s);
    add(en);
  }
  return clusters.some((c) => c.count >= 3);
}

const wallCornerPairsCache = new Map<string, Array<{ outIdx: number; inIdx: number; thickness: number }>>();
const thinWallSplitCache = new Map<string, { pass1Indices: number[]; pass2Indices: number[] } | null>();
const MAX_FILLET_TOPO_CACHE = 128;

function filletSelectionCacheKey(part: SmlibPart, edges: readonly Edge[]): string | null {
  const partId = (part as unknown as { _h?: { id?: number } })._h?.id;
  if (typeof partId !== 'number') return null;
  let key = `${partId}|`;
  for (let i = 0; i < edges.length; i += 1) {
    const eid = (edges[i] as unknown as { _h?: { id?: number } })._h?.id;
    if (typeof eid !== 'number') return null;
    key += `${eid},`;
  }
  return key;
}

function findWallCornerPairsCached(
  part: SmlibPart,
  edges: Edge[],
): Array<{ outIdx: number; inIdx: number; thickness: number }> {
  const key = filletSelectionCacheKey(part, edges);
  if (key) {
    const hit = wallCornerPairsCache.get(key);
    if (hit) return hit;
  }
  const res = findWallCornerPairs(edges);
  if (key) {
    if (wallCornerPairsCache.size >= MAX_FILLET_TOPO_CACHE) {
      const oldest = wallCornerPairsCache.keys().next().value;
      if (oldest !== undefined) wallCornerPairsCache.delete(oldest);
    }
    wallCornerPairsCache.set(key, res);
  }
  return res;
}

function splitThinWallFilletPassesCached(
  part: SmlibPart,
  activeEdges: Edge[],
  pairs: ReadonlyArray<{ outIdx: number; inIdx: number }>,
): { pass1Indices: number[]; pass2Indices: number[] } | null {
  if (pairs.length === 0 || activeEdges.length < 2) return null;
  const key = filletSelectionCacheKey(part, activeEdges);
  if (key) {
    const hit = thinWallSplitCache.get(key);
    if (hit !== undefined) return hit;
  }
  const res = splitThinWallFilletPasses(activeEdges, pairs);
  if (key) {
    if (thinWallSplitCache.size >= MAX_FILLET_TOPO_CACHE) {
      const oldest = thinWallSplitCache.keys().next().value;
      if (oldest !== undefined) thinWallSplitCache.delete(oldest);
    }
    thinWallSplitCache.set(key, res);
  }
  return res;
}

function filletWithOverlapRetry(
  smlib: typeof import('@classcad/smlibwasm'),
  work: SmlibPart,
  selected: Edge[],
  radius: number,
  options?: {
    filletType?: 'constant' | 'twoDistances' | 'chordLength' | 'variable';
    distance2?: number;
    swapped?: boolean[];
    radiusEnd?: number;
    continuity?: 'circular' | 'G2' | 'G3' | 'custom' | 'print';
    printFlip?: boolean;
    printAngle?: number;
    printUpAxis?: readonly [number, number, number];
    fullness?: number;
    skew?: number;
    cornerFlavor?: 'patch' | 'mitre' | 'setback';
    concentricWall?: boolean;
    concentricWallRef?: 'outer' | 'inner';
    propagate?: boolean;
    previewFast?: boolean;
    isPreview?: boolean;
    cutOp?: (target: SmlibPart, tool: SmlibPart) => SmlibPart;
    fuseOp?: (target: SmlibPart, tool: SmlibPart) => SmlibPart;
  },
): SmlibPart {
  const filletType = options?.filletType ?? 'constant';
  const isVariable = filletType === 'variable' && options?.radiusEnd != null && options.radiusEnd > 0;
  if (!isVariable && options?.continuity === 'print') {
    return buildPrintHybridFillet(work, selected, radius, {
      propagate: options.propagate,
      flip: options.printFlip === true,
      angleDeg: options.printAngle,
      upAxis: options.printUpAxis,
    });
  }
  const initialWallPairs = findWallCornerPairsCached(work, selected);
  const concentric =
    !isVariable && filletType === 'constant' && options?.concentricWall
      ? computeConcentricEdgeRadii(
          selected,
          radius,
          options.concentricWallRef === 'inner' ? 'inner' : 'outer',
          initialWallPairs,
        )
      : null;
  const activeSelected = concentric ? concentric.edges : selected;
  const activeWallPairs = concentric ? findWallCornerPairsCached(work, activeSelected) : initialWallPairs;
  const isTwoDist =
    !isVariable &&
    filletType === 'twoDistances' &&
    typeof options?.distance2 === 'number' &&
    Number.isFinite(options.distance2) &&
    options.distance2 > 0;
  const isKernelFace0FaceB = (edge: Edge): boolean => {
    const fs = [...edge.faces()];
    if (fs.length !== 2) return false;
    const n0 = fs[0]!.name ?? '';
    const n1 = fs[1]!.name ?? '';
    const isCircCylPlane =
      edge.geomType === 'circle' ||
      (fs.some((f) => f.isPlanar) && fs.some((f) => f.geomType === 'cylinder'));
    if (isCircCylPlane) {
      const fPlane = fs.find((f) => f.isPlanar);
      const fCyl = fs.find((f) => f !== fPlane);
      return Boolean(fPlane && fCyl && (fCyl.name ?? '') < (fPlane.name ?? ''));
    }
    return n0 > n1;
  };
  const reResolveTrimmedTwoDistEdges = (targetPart: SmlibPart, targets: Edge[]): Edge[] => {
    const candidates = [...targetPart.edges()];
    const used = new Set<number>();
    const out: Edge[] = [];
    for (const target of targets) {
      const s = target.start;
      const en = target.end;
      const dx = en.x - s.x;
      const dy = en.y - s.y;
      const dz = en.z - s.z;
      const len = Math.hypot(dx, dy, dz);
      let bestIdx = -1;
      if (target.geomType === 'line' && len > 1e-4) {
        const ux = dx / len;
        const uy = dy / len;
        const uz = dz / len;
        let bestErr = 0.08;
        for (let j = 0; j < candidates.length; j += 1) {
          if (used.has(j)) continue;
          const cand = candidates[j]!;
          if (cand.geomType !== 'line') continue;
          const cs = cand.start;
          const ce = cand.end;
          const cdx = ce.x - cs.x;
          const cdy = ce.y - cs.y;
          const cdz = ce.z - cs.z;
          const clen = Math.hypot(cdx, cdy, cdz);
          if (clen < 1e-4) continue;
          const dot = Math.abs((cdx * ux + cdy * uy + cdz * uz) / clen);
          if (dot < 0.995) continue;
          const cm = cand.pointAt(0.5);
          const rx = cm.x - s.x;
          const ry = cm.y - s.y;
          const rz = cm.z - s.z;
          const proj = rx * ux + ry * uy + rz * uz;
          if (proj < -0.1 || proj > len + 0.1) continue;
          const px = rx - proj * ux;
          const py = ry - proj * uy;
          const pz = rz - proj * uz;
          const perp = Math.hypot(px, py, pz);
          if (perp < bestErr) {
            bestErr = perp;
            bestIdx = j;
          }
        }
      }
      if (bestIdx >= 0) {
        used.add(bestIdx);
        out.push(candidates[bestIdx]!);
      } else {
        const fallback = reResolveEdgesOnPart(targetPart, [target]);
        if (fallback[0]) out.push(fallback[0]);
      }
    }
    return out;
  };
  // Align two-distance (d1, d2) per edge with the alphabetical face order [faceA, faceB] used by
  // `chamferGizmoFrame` in the viewport, XORed with each edge's per-edge `swapped[i]` flag.
  let twoDistD1 = radius;
  let twoDistD2 = isTwoDist ? options!.distance2! : undefined;
  if (isTwoDist && activeSelected.length > 0) {
    const normalEdges: Edge[] = [];
    const flippedEdges: Edge[] = [];
    for (let i = 0; i < activeSelected.length; i += 1) {
      const e = activeSelected[i]!;
      const userSwapped = Boolean(options?.swapped?.[i]);
      const effectiveSwap = userSwapped !== isKernelFace0FaceB(e);
      if (effectiveSwap) flippedEdges.push(e);
      else normalEdges.push(e);
    }
    if (normalEdges.length > 0 && flippedEdges.length > 0) {
      const buildPassOpts = (d2: number) => {
        const o: Record<string, unknown> = { propagate: false, distance2: d2 };
        if (options?.continuity && options.continuity !== 'circular') {
          if (options.continuity === 'custom') {
            o.continuity = 'G1';
            if (typeof options.fullness === 'number' && Number.isFinite(options.fullness)) o.fullness = options.fullness;
            if (typeof options.skew === 'number' && Number.isFinite(options.skew) && Math.abs(options.skew) > 1e-3) o.skew = options.skew;
          } else {
            o.continuity = options.continuity;
            if (options.continuity === 'G3') o.fullness = 0.9;
          }
        }
        return o;
      };
      const pass1 = work.fillet(normalEdges, radius as never, buildPassOpts(options!.distance2!) as never);
      const nextEdges = reResolveTrimmedTwoDistEdges(pass1, flippedEdges);
      if (nextEdges.length === 0) return pass1;
      return pass1.fillet(nextEdges, options!.distance2! as never, buildPassOpts(radius) as never);
    }
    if (flippedEdges.length > 0) {
      twoDistD1 = options!.distance2!;
      twoDistD2 = radius;
    }
  }
  const radiusArg: number | number[] | { start: number; end: number } = isVariable
    ? { start: radius, end: options!.radiusEnd! }
    : concentric
      ? concentric.radii
      : filletType === 'chordLength'
        ? activeSelected.map((e) => chordLengthToRadius(e, radius))
        : isTwoDist
          ? twoDistD1
          : radius;
  const radiusForEdge = Array.isArray(radiusArg)
    ? (e: Edge) => {
        const idx = activeSelected.findIndex((se) => se.equals(e));
        return idx >= 0 ? radiusArg[idx]! : radius;
      }
    : null;
  const makePassOpts = (passEdges: Edge[], passRadius: number | number[] | { start: number; end: number }) => {
    const opts: Record<string, unknown> = {};
    if (options?.propagate === false) {
      opts.propagate = false;
    }
    if (isTwoDist && twoDistD2 !== undefined) {
      opts.distance2 = twoDistD2;
    }
    if (!isVariable && options?.continuity && options.continuity !== 'circular') {
      if (options.continuity === 'custom') {
        opts.continuity = 'G1';
        if (typeof options.fullness === 'number' && Number.isFinite(options.fullness)) {
          opts.fullness = options.fullness;
        }
        if (typeof options.skew === 'number' && Number.isFinite(options.skew) && Math.abs(options.skew) > 1e-3) {
          opts.skew = options.skew;
        }
      } else {
        opts.continuity = options.continuity;
        // SMLib's G3 solver sporadically fails at fullness=1.0 and succeeds at 0.9; pinning
        // G3 to a single consistent fullness prevents the blend width from jumping back and
        // forth as the user drags the radius.
        if (options.continuity === 'G3') {
          opts.fullness = 0.9;
        }
      }
    }
    if (options?.cornerFlavor === 'mitre' && hasThreeWayCornerInSubset(passEdges)) {
      opts.corners = 'mitre';
    } else if (!isVariable && options?.cornerFlavor === 'setback' && hasThreeWayCornerInSubset(passEdges)) {
      const maxR = Array.isArray(passRadius) ? Math.max(...passRadius) : radius;
      opts.setback = maxR * 1.5;
    }
    return opts;
  };
  const baseFilletOpts = makePassOpts(activeSelected, radiusArg);
  const hasCustomOpts = Object.keys(baseFilletOpts).length > 0;
  const runFilletPass = (
    target: SmlibPart,
    passEdges: Edge[],
    passRadius: number | number[] | { start: number; end: number },
    passOpts: Record<string, unknown>,
  ): SmlibPart => {
    const hasOpts = Object.keys(passOpts).length > 0;
    try {
      const res = hasOpts
        ? target.fillet(passEdges, passRadius as never, passOpts as never)
        : target.fillet(passEdges, passRadius as never);
      // When native SMLib fillets concave straight edges that terminate at angled cutout walls,
      // it can leave flat 90° end caps and overhanging shelves (adding far more than 1 face/edge).
      // Replace with exact angled-wall-clipped concave prisms whenever it yields a strictly cleaner solid.
      if (
        !options?.isPreview &&
        typeof passRadius === 'number' &&
        passRadius > 1e-4 &&
        (!options?.continuity || options.continuity === 'circular') &&
        (!options?.filletType || options.filletType === 'constant') &&
        passEdges.length > 0 &&
        [...res.faces()].length > [...target.faces()].length + passEdges.length + 2
      ) {
        const cleaned = tryConcaveAngledEndFillet(smlib, target, passEdges, passRadius, options?.fuseOp);
        if (cleaned && [...cleaned.faces()].length < [...res.faces()].length) {
          return cleaned;
        }
      }
      // If native SMLib silently returned a non-strict or truncated partial fillet on convex curved
      // edges meeting a planar face (e.g. a concave-cylinder x plane arc where SMLib stops early),
      // replace with the exact curved-plane arc/loft fillet.
      const singleConvexCircle =
        passEdges.length === 1 &&
        passEdges[0]!.geomType === 'circle' &&
        passEdges[0]!.convexity === 'convex';
      const truncatedCircleFillet =
        singleConvexCircle &&
        typeof passRadius === 'number' &&
        passRadius > 1e-4 &&
        target.volume - res.volume < 0.6 * passEdges[0]!.length * passRadius * passRadius * (1 - Math.PI / 4);
      if (
        !options?.isPreview &&
        typeof passRadius === 'number' &&
        passRadius > 1e-4 &&
        (!options?.continuity || options.continuity === 'circular') &&
        (!options?.filletType || options.filletType === 'constant') &&
        passEdges.length > 0 &&
        ((!res.isValid({ strict: true }) && target.isValid({ strict: true })) || truncatedCircleFillet)
      ) {
        const arcClean =
          tryConvexArcPlaneFillet(smlib, target, passEdges, passRadius, options?.cutOp) ??
          tryConvexCurvedPlaneLoftFillet(smlib, target, passEdges, passRadius, options?.cutOp, true);
        if (
          arcClean &&
          arcClean.isValid() &&
          (arcClean.isValid({ strict: true }) ||
            (passEdges.every((e) => e.convexity === 'convex') && arcClean.volume < res.volume - 1e-2))
        ) {
          return arcClean;
        }
      }
      return res;
    } catch (passErr) {
      // SMLib's G3 blend corner solver hits a numerical convergence limit around r>=10mm at
      // fullness=1.0; retrying once with fullness=0.9 extends usable G3 radii cleanly.
      if (options?.continuity === 'G3' && passOpts.fullness === undefined) {
        try {
          const softer = target.fillet(passEdges, passRadius as never, { ...passOpts, fullness: 0.9 } as never);
          if (softer.isValid()) return softer;
        } catch {
          // Fall through and throw the original error.
        }
      }
      throw passErr;
    }
  };
  const bboxOvershoots = (before: SmlibPart, after: SmlibPart, tol = 0.05): boolean => {
    const b0 = before.bbox();
    const b1 = after.bbox();
    return (
      b1.min.x < b0.min.x - tol ||
      b1.max.x > b0.max.x + tol ||
      b1.min.y < b0.min.y - tol ||
      b1.max.y > b0.max.y + tol ||
      b1.min.z < b0.min.z - tol ||
      b1.max.z > b0.max.z + tol
    );
  };
  let firstPassStart = performance.now();
  try {
    // Thin-wall two-pass ordering: whenever outer (convex) + inner (concave) corners of the
    // same wall are selected together and don't share vertices, fillet inner corners first so
    // they reinforce the corner before outer fillets trim the outside wall.
    const wallSplit = splitThinWallFilletPassesCached(work, activeSelected, activeWallPairs);
    if (wallSplit) {
      const p1Edges = wallSplit.pass1Indices.map((i) => activeSelected[i]!);
      const p1Radius = Array.isArray(radiusArg)
        ? wallSplit.pass1Indices.map((i) => radiusArg[i]!)
        : radiusArg;
      const p2Specs = wallSplit.pass2Indices.map((i) => {
        const e = activeSelected[i]!;
        const s = e.start;
        const en = e.end;
        const mid = e.pointAt(0.5);
        const dx = en.x - s.x;
        const dy = en.y - s.y;
        const dz = en.z - s.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        return {
          idx: i,
          s,
          en,
          mid,
          dir: { x: dx / len, y: dy / len, z: dz / len },
          radius: Array.isArray(radiusArg) ? radiusArg[i]! : radius,
        };
      });
      const afterInner = runFilletPass(work, p1Edges, p1Radius, makePassOpts(p1Edges, p1Radius));
      const nextEdges = [...afterInner.edges()];
      const usedNext = new Set<number>();
      const matchedP2Edges: Edge[] = [];
      const matchedP2Radii: number[] = [];
      let allMatched = true;
      for (const spec of p2Specs) {
        let bestIdx = -1;
        let bestScore = Infinity;
        for (let j = 0; j < nextEdges.length; j += 1) {
          if (usedNext.has(j)) continue;
          const cand = nextEdges[j]!;
          const cm = cand.pointAt(0.5);
          const midDist = Math.hypot(cm.x - spec.mid.x, cm.y - spec.mid.y, cm.z - spec.mid.z);
          if (midDist > 0.25) continue;
          const cs = cand.start;
          const ce = cand.end;
          const sameEnd =
            Math.hypot(cs.x - spec.s.x, cs.y - spec.s.y, cs.z - spec.s.z) < 0.1 &&
            Math.hypot(ce.x - spec.en.x, ce.y - spec.en.y, ce.z - spec.en.z) < 0.1;
          const revEnd =
            Math.hypot(cs.x - spec.en.x, cs.y - spec.en.y, cs.z - spec.en.z) < 0.1 &&
            Math.hypot(ce.x - spec.s.x, ce.y - spec.s.y, ce.z - spec.s.z) < 0.1;
          if (sameEnd || revEnd) {
            if (midDist < bestScore) {
              bestScore = midDist;
              bestIdx = j;
            }
          } else {
            const cdx = ce.x - cs.x;
            const cdy = ce.y - cs.y;
            const cdz = ce.z - cs.z;
            const clen = Math.hypot(cdx, cdy, cdz) || 1;
            const dot = Math.abs((cdx / clen) * spec.dir.x + (cdy / clen) * spec.dir.y + (cdz / clen) * spec.dir.z);
            if (dot > 0.99 && midDist + 0.5 < bestScore) {
              bestScore = midDist + 0.5;
              bestIdx = j;
            }
          }
        }
        if (bestIdx < 0) {
          allMatched = false;
          break;
        }
        usedNext.add(bestIdx);
        matchedP2Edges.push(nextEdges[bestIdx]!);
        matchedP2Radii.push(spec.radius);
      }
      if (allMatched && matchedP2Edges.length === p2Specs.length) {
        const p2Radius = Array.isArray(radiusArg) ? matchedP2Radii : radiusArg;
        const afterOuter = runFilletPass(afterInner, matchedP2Edges, p2Radius, makePassOpts(matchedP2Edges, p2Radius));
        if (afterOuter.isValid() && !bboxOvershoots(work, afterOuter)) {
          return afterOuter;
        }
      }
    }

    firstPassStart = performance.now();
    const built = runFilletPass(work, activeSelected, radiusArg, baseFilletOpts);
    // A valid fillet (convex or concave) can never expand the solid's bounding box beyond the
    // input solid. If SMLib silently extruded a shallow pocket/step wall out into open air instead
    // of rolling over onto the outer boundary, fall back to exact rollover construction.
    if (!options?.previewFast && !isVariable && !hasCustomOpts && typeof radiusArg === 'number' && bboxOvershoots(work, built)) {
      const rolled = tryConcaveCircularPocketRolloverFillet(smlib, work, activeSelected, radiusArg);
      if (rolled) return rolled;
    }
    return built;
  } catch (err) {
    const firstPassMs = performance.now() - firstPassStart;
    const msg = err instanceof Error ? err.message : String(err);
    if (/only seam or smooth edges, nothing to fillet/i.test(msg)) return work;
    if (options?.continuity === 'G3' && /fillet failed|could not build/i.test(msg)) {
      throw new Error(
        'G3 blend hit a kernel corner-solver limit at this radius — try a smaller radius or switch to G2 (squircle) or Circular.',
      );
    }
    if (options?.continuity === 'G2' && /fillet failed|could not build/i.test(msg)) {
      throw new Error(
        'G2 blend could not solve at this radius — try a smaller radius or switch to Circular.',
      );
    }
    // If non-default flavor/variable mode failed, rethrow directly so user sees the exact kernel reason
    if (isVariable || hasCustomOpts) throw err;
    // During live drag preview (or an interactive preview whose primary Forge pass already spent >750ms
    // and failed), skip expensive multi-pass SMLib/Forge retries (reordering, connected-component splits,
    // per-edge sequential fillets) that multiply a single failing frame by 4-5x into a multi-second freeze.
    if (options?.previewFast || (options?.isPreview && firstPassMs > 750)) throw err;
    const isOverlap = OVERLAP_FILLET_ERR_RE.test(msg);
    const isCornerOrKernelFail = /fillet failed|could not build the corner|could not build the round/i.test(msg);
    if (!isOverlap && !isCornerOrKernelFail) throw err;
    // Only retry with propagate:false if at least one selected open edge actually meets an
    // unselected smooth-tangent neighbor; otherwise propagate:false would re-run the exact
    // same failing multi-edge kernel + Forge call a second time (doubling failure latency).
    const canPropagate = hasUnselectedTangentNeighbor(work, activeSelected);
    const inputStrict = work.isValid({ strict: true });
    // When SMLib reports a severe geometric setback limit (<= 25% of requested radius, e.g.
    // two edges 0.10 mm apart at R=2.5 mm or 0.5 mm at R=2.0 mm), try propagate:false once if
    // applicable, then rethrow immediately instead of burning 1–2 minutes on futile retries.
    const hardSetbackMatch = /largest possible setback here:\s*([\d.]+)/i.exec(msg);
    const hardSetback = hardSetbackMatch ? Number(hardSetbackMatch[1]) : null;
    if (isOverlap && hardSetback !== null && Number.isFinite(hardSetback) && hardSetback <= radius * 0.25 + 1e-6) {
      if (canPropagate) {
        try {
          const nonProp = work.fillet(activeSelected, radiusArg as never, { propagate: false });
          if (nonProp.isValid() && (!inputStrict || nonProp.check().length === 0) && !bboxOvershoots(work, nonProp)) {
            return nonProp;
          }
        } catch {
          // Fall through and rethrow immediately.
        }
      }
      throw err;
    }
    // SMLib's rolling-ball corner solver is sensitive to the input edge list ordering;
    // when arbitrary click/export order fails, retrying in the solid's topological edge
    // order (and reversed) often succeeds cleanly in a single simultaneous pass.
    // Skip when an open convex circular arc exceeds its own radius (always bypasses native SMLib
    // straight into order-independent Forge).
    const skipsNativeOrder =
      Boolean(options?.isPreview) &&
      activeSelected.some(
        (e) =>
          e.geomType === 'circle' &&
          !e.isClosed &&
          e.convexity === 'convex' &&
          (radiusForEdge ? radiusForEdge(e) : radius) > e.radius + 1e-3,
      );
    if (activeSelected.length > 1 && !skipsNativeOrder) {
      const workEdges = [...work.edges()];
      const topoOrdered = workEdges.filter((we) => activeSelected.some((se) => we.equals(se)));
      const sameOrder =
        topoOrdered.length === activeSelected.length && topoOrdered.every((e, i) => e.equals(activeSelected[i]!));
      const candidates = sameOrder
        ? [topoOrdered.slice().reverse()]
        : activeSelected.length >= 16 && firstPassMs > 1500
          ? [topoOrdered]
          : [topoOrdered, topoOrdered.slice().reverse()];
      for (const ordered of candidates) {
        if (ordered.length !== activeSelected.length) continue;
        try {
          const orderedRadius = radiusForEdge ? ordered.map(radiusForEdge) : radius;
          const retried = work.fillet(ordered, orderedRadius as never);
          if (retried.isValid() && (!inputStrict || retried.check().length === 0) && !bboxOvershoots(work, retried)) {
            return retried;
          }
        } catch {
          // Try next ordering / fallback.
        }
      }
    }
    if (isOverlap && canPropagate) {
      // First: if tangent-chain propagation dragged the fillet onto adjacent edges whose
      // rounds collide or exceed a thin wall (e.g. Gridfinity Scoop R=20mm propagating
      // around 2mm corner arcs onto side walls), retry with propagate:false on the exact
      // selected edges only before falling back to concave Boolean fallback.
      try {
        const nonProp = work.fillet(activeSelected, radiusArg as never, { propagate: false });
        if (nonProp.isValid() && (!inputStrict || nonProp.check().length === 0) && !bboxOvershoots(work, nonProp)) {
          return nonProp;
        }
      } catch {
        // Fall through to concave Boolean fallback.
      }
    }
    if (isCornerOrKernelFail && !isOverlap && canPropagate) {
      try {
        const nonProp = work.fillet(activeSelected, radiusArg as never, { propagate: false });
        if (nonProp.isValid() && (!inputStrict || nonProp.check().length === 0) && !bboxOvershoots(work, nonProp)) {
          return nonProp;
        }
      } catch {
        // Fall through to connected-component / concave Boolean fallback or original error.
      }
    }
    if (Array.isArray(radiusArg)) throw err;
    if (isCornerOrKernelFail) {
      const convexHole = tryConvexFullCircleHoleFillet(smlib, work, selected, radius, options?.cutOp);
      if (convexHole) return convexHole;
      const convexArc = tryConvexArcPlaneFillet(smlib, work, selected, radius, options?.cutOp);
      if (convexArc) return convexArc;
      const curvedPlane = tryConvexCurvedPlaneLoftFillet(smlib, work, selected, radius, options?.cutOp);
      if (curvedPlane) return curvedPlane;
    }
    if ((isCornerOrKernelFail || isOverlap) && selected.length > 1) {
      // Connected-component fallback: when a multi-edge fillet spans disjoint edge chains
      // (or chains that only interact across a thin wall/tangent pinch), applying one
      // vertex-connected group at a time preserves 3-way corner patches and tangent chains
      // while avoiding cross-chain corner solver failures.
      try {
        const edgeMeta = selected.map((e) => {
          const mid = e.pointAt(0.5);
          const s = e.start;
          const en = e.end;
          const dx = en.x - s.x;
          const dy = en.y - s.y;
          const dz = en.z - s.z;
          const len = Math.hypot(dx, dy, dz) || 1;
          return {
            s,
            en,
            mx: mid.x,
            my: mid.y,
            mz: mid.z,
            dir: [dx / len, dy / len, dz / len] as [number, number, number],
          };
        });
        const parent = edgeMeta.map((_, idx) => idx);
        const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
        const unite = (a: number, b: number) => {
          const ra = find(a);
          const rb = find(b);
          if (ra !== rb) parent[ra] = rb;
        };
        const ptNear = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
          Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-2;
        for (let i = 0; i < edgeMeta.length; i += 1) {
          for (let j = i + 1; j < edgeMeta.length; j += 1) {
            const a = edgeMeta[i]!;
            const b = edgeMeta[j]!;
            if (ptNear(a.s, b.s) || ptNear(a.s, b.en) || ptNear(a.en, b.s) || ptNear(a.en, b.en)) {
              unite(i, j);
            }
          }
        }
        const compMap = new Map<number, typeof edgeMeta>();
        for (let i = 0; i < edgeMeta.length; i += 1) {
          const r = find(i);
          const list = compMap.get(r) ?? [];
          list.push(edgeMeta[i]!);
          compMap.set(r, list);
        }
        const descComponents = [...compMap.values()].sort((a, b) => b.length - a.length);
        const ascComponents = [...compMap.values()].sort((a, b) => a.length - b.length);
        const orders =
          descComponents.length > 1 &&
          descComponents[0]!.length !== descComponents[descComponents.length - 1]!.length
            ? [descComponents, ascComponents]
            : [descComponents];
        if (descComponents.length > 1) {
          for (const components of orders) {
            try {
              let cur = work;
              let allOk = true;
              for (let ci = 0; ci < components.length; ci += 1) {
                const comp = components[ci]!;
                const matched: Edge[] = [];
                for (const sp of comp) {
                  let bestEdge: Edge | null = null;
                  let bestDist = Infinity;
                  for (const cand of cur.edges()) {
                    const cm = cand.pointAt(0.5);
                    const d = Math.hypot(cm.x - sp.mx, cm.y - sp.my, cm.z - sp.mz);
                    const cs = cand.start;
                    const ce = cand.end;
                    const cdx = ce.x - cs.x;
                    const cdy = ce.y - cs.y;
                    const cdz = ce.z - cs.z;
                    const clen = Math.hypot(cdx, cdy, cdz) || 1;
                    const dot = Math.abs((cdx / clen) * sp.dir[0] + (cdy / clen) * sp.dir[1] + (cdz / clen) * sp.dir[2]);
                    if (dot > 0.9 && d < Math.max(radius * 0.75, 1.5) && d < bestDist) {
                      bestDist = d;
                      bestEdge = cand;
                    }
                  }
                  if (bestEdge) matched.push(bestEdge);
                }
                if (matched.length === 0) {
                  allOk = false;
                  break;
                }
                try {
                  cur = cur.fillet(matched, radius, { propagate: false });
                } catch (cErr) {
                  const cMsg = cErr instanceof Error ? cErr.message : String(cErr);
                  if (/only seam or smooth edges, nothing to fillet/i.test(cMsg)) continue;
                  if (matched.length <= 1) throw new Error('single-edge component failed');
                  // If a multi-edge chain fails together (e.g. a curved fillet edge meeting a
                  // tangent cusp), try filleting its curved edges first and then straight edges.
                  const orderedSpecs = comp
                    .map((sp, idx) => ({ sp, isLine: matched[idx]?.geomType === 'line' }))
                    .sort((a, b) => Number(a.isLine) - Number(b.isLine));
                  for (const item of orderedSpecs) {
                    const sp = item.sp;
                    let bestEdge: Edge | null = null;
                    let bestDist = Infinity;
                    for (const cand of cur.edges()) {
                      const cm = cand.pointAt(0.5);
                      const d = Math.hypot(cm.x - sp.mx, cm.y - sp.my, cm.z - sp.mz);
                      const cs = cand.start;
                      const ce = cand.end;
                      const cdx = ce.x - cs.x;
                      const cdy = ce.y - cs.y;
                      const cdz = ce.z - cs.z;
                      const clen = Math.hypot(cdx, cdy, cdz) || 1;
                      const dot = Math.abs((cdx / clen) * sp.dir[0] + (cdy / clen) * sp.dir[1] + (cdz / clen) * sp.dir[2]);
                      if (dot > 0.9 && d < Math.max(radius * 0.75, 1.5) && d < bestDist) {
                        bestDist = d;
                        bestEdge = cand;
                      }
                    }
                    if (!bestEdge) continue;
                    try {
                      cur = cur.fillet([bestEdge], radius, { propagate: false });
                    } catch (sErr1) {
                      const sMsg1 = sErr1 instanceof Error ? sErr1.message : String(sErr1);
                      if (/only seam or smooth edges, nothing to fillet/i.test(sMsg1)) continue;
                      try {
                        cur = cur.fillet([bestEdge], radius);
                      } catch (sErr2) {
                        const sMsg2 = sErr2 instanceof Error ? sErr2.message : String(sErr2);
                        if (/only seam or smooth edges, nothing to fillet/i.test(sMsg2)) continue;
                        throw sErr2;
                      }
                    }
                  }
                }
              }
              if (allOk && cur.isValid() && !bboxOvershoots(work, cur)) {
                return cur;
              }
            } catch {
              // Try next component ordering
            }
          }
        }
      } catch {
        // Fall through to sequential per-edge fallback
      }
      // Sequential per-edge fallback: when SMLib's simultaneous multi-edge corner
      // solver fails at a tangent pinch, applying the edges one at a time often
      // produces a clean, valid solid where each round blends smoothly into the last.
      // Cap edge count and wall-clock budget so large multi-edge selections (e.g. 40+ edges)
      // never stall the worker for 30–75s on an unfilletable geometry state.
      if (selected.length <= 32) {
        try {
          const specs = selected.map((e) => {
            const mid = e.pointAt(0.5);
            const s = e.start;
            const en = e.end;
            const dx = en.x - s.x;
            const dy = en.y - s.y;
            const dz = en.z - s.z;
            const len = Math.hypot(dx, dy, dz) || 1;
            return {
              mx: mid.x,
              my: mid.y,
              mz: mid.z,
              dir: [dx / len, dy / len, dz / len] as [number, number, number],
            };
          });
          let cur = work;
          let allApplied = true;
          for (const sp of specs) {
            let bestEdge: Edge | null = null;
            let bestDist = Infinity;
            for (const cand of cur.edges()) {
              const cm = cand.pointAt(0.5);
              const d = Math.hypot(cm.x - sp.mx, cm.y - sp.my, cm.z - sp.mz);
              const cs = cand.start;
              const ce = cand.end;
              const cdx = ce.x - cs.x;
              const cdy = ce.y - cs.y;
              const cdz = ce.z - cs.z;
              const clen = Math.hypot(cdx, cdy, cdz) || 1;
              const dot = Math.abs((cdx / clen) * sp.dir[0] + (cdy / clen) * sp.dir[1] + (cdz / clen) * sp.dir[2]);
              if (dot > 0.95 && d < Math.max(radius * 0.75, 1.5) && d < bestDist) {
                bestDist = d;
                bestEdge = cand;
              }
            }
            if (!bestEdge) {
              allApplied = false;
              break;
            }
            cur = cur.fillet([bestEdge], radius);
          }
          if (allApplied && cur.isValid()) return cur;
        } catch {
          // Fall through to concave Boolean fallback or original error.
        }
      }
    }
    const fallback =
      tryConcaveCircularPocketRolloverFillet(smlib, work, selected, radius) ??
      tryConcaveLinearFillet(smlib, work, selected, radius) ??
      (!isCornerOrKernelFail ? tryConvexArcPlaneFillet(smlib, work, selected, radius, options?.cutOp) : null);
    if (fallback) return fallback;
    throw err;
  }
}

/**
 * Exact concave rollover fillet for a circular pocket floor edge when `radius` exceeds the pocket
 * depth `h`: SMLib's native fillet extends the short cylindrical pocket wall out into open air
 * instead of rolling onto the outer rim edge. Revolve the exact circular-arc fillet tangent to
 * the pocket floor and pinned at the outer rim `(u = h, r = rCyl)` and fuse it into the solid.
 */
function tryConcaveCircularPocketRolloverFillet(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  radius: number,
): SmlibPart | null {
  if (selected.length === 0 || !(radius > 1e-4)) return null;
  let current = solid;
  for (let idx = 0; idx < selected.length; idx += 1) {
    const edge =
      idx === 0
        ? selected[0]
        : [...current.edges()].find(
            (cand) =>
              cand.geomType === 'circle' &&
              cand.center().distanceTo(selected[idx].center()) < 1e-2 &&
              Math.abs(cand.length - selected[idx].length) < 1e-2,
          );
    if (!edge || edge.geomType !== 'circle') return null;
    try {
      if (edge.convexity !== 'concave') return null;
    } catch {
      return null;
    }
    const adjFaces = [...edge.faces()];
    if (adjFaces.length !== 2) return null;
    const faceP = adjFaces.find((f) => f.geomType === 'plane');
    const faceC = adjFaces.find((f) => f.geomType === 'cylinder');
    if (!faceP || !faceC) return null;

    let rCyl: number;
    let axO: { x: number; y: number; z: number };
    let axD: { x: number; y: number; z: number };
    try {
      rCyl = faceC.radius;
      const ax = faceC.axis;
      axO = ax.origin;
      const lenD = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
      if (!(lenD > 1e-9) || !(rCyl > 1e-3)) return null;
      axD = { x: ax.direction.x / lenD, y: ax.direction.y / lenD, z: ax.direction.z / lenD };
    } catch {
      return null;
    }

    const nP = faceP.normalAt();
    const dotAx = nP.x * axD.x + nP.y * axD.y + nP.z * axD.z;
    if (Math.abs(dotAx) < 0.999) return null;
    // uAxis points from pocket floor out toward pocket opening (along floor outward normal).
    const uAxis = { x: nP.x, y: nP.y, z: nP.z };
    const pOnFloor = facePoint(faceP);
    const floorU = pOnFloor.x * uAxis.x + pOnFloor.y * uAxis.y + pOnFloor.z * uAxis.z;
    // Project cylinder origin onto floor plane so center sits at (u = 0, r = 0).
    const axShift = floorU - (axO.x * uAxis.x + axO.y * uAxis.y + axO.z * uAxis.z);
    const center = {
      x: axO.x + uAxis.x * axShift,
      y: axO.y + uAxis.y * axShift,
      z: axO.z + uAxis.z * axShift,
    };

    // Determine pocket wall height `h` along uAxis from the cylinder face bbox.
    const cb = faceC.bbox();
    let maxU = -Infinity;
    for (const bx of [cb.min.x, cb.max.x]) {
      for (const by of [cb.min.y, cb.max.y]) {
        for (const bz of [cb.min.z, cb.max.z]) {
          const u = (bx - center.x) * uAxis.x + (by - center.y) * uAxis.y + (bz - center.z) * uAxis.z;
          if (u > maxU) maxU = u;
        }
      }
    }
    const h = maxU;
    if (!(h > 1e-4) || !(radius > h + 1e-4)) return null;

    // Pick a radial unit vector perpendicular to uAxis and verify internal pocket wall (solid at r > rCyl).
    const refVec = Math.abs(uAxis.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    const rxRaw = uAxis.y * refVec.z - uAxis.z * refVec.y;
    const ryRaw = uAxis.z * refVec.x - uAxis.x * refVec.z;
    const rzRaw = uAxis.x * refVec.y - uAxis.y * refVec.x;
    const rLen = Math.hypot(rxRaw, ryRaw, rzRaw);
    if (!(rLen > 1e-9)) return null;
    const rAxis = { x: rxRaw / rLen, y: ryRaw / rLen, z: rzRaw / rLen };

    const pt3 = (u: number, r: number): [number, number, number] => [
      center.x + uAxis.x * u + rAxis.x * r,
      center.y + uAxis.y * u + rAxis.y * r,
      center.z + uAxis.z * u + rAxis.z * r,
    ];
    // Confirm internal cylindrical recess (solid outside rCyl at mid-depth, open air inside rCyl).
    const probeEps = Math.min(0.05, h * 0.25, rCyl * 0.1);
    if (!current.contains(pt3(h * 0.5, rCyl + probeEps)) || current.contains(pt3(h * 0.5, rCyl - probeEps))) {
      return null;
    }

    const drSq = radius * radius - (radius - h) * (radius - h);
    if (!(drSq > 1e-8)) return null;
    const dr = Math.sqrt(drSq);
    const r0 = rCyl - dr;
    if (!(r0 > 1e-3)) return null;

    const theta = Math.asin(Math.min(1, dr / radius));
    const uMid = radius - radius * Math.cos(theta * 0.5);
    const rMid = r0 + radius * Math.sin(theta * 0.5);
    const sink = Math.min(0.05, h * 0.25, r0 * 0.25);

    try {
      const pFloor = pt3(0, r0);
      const pArcMid = pt3(uMid, rMid);
      const pRim = pt3(h, rCyl);
      const pRimIn = pt3(h - sink * 0.5, rCyl + sink);
      const pBaseOut = pt3(-sink, rCyl + sink);
      const pBaseIn = pt3(-sink, r0);
      const wire = new smlib.Wire([
        smlib.ThreePointArc(pFloor, pArcMid, pRim),
        smlib.Line(pRim, pRimIn),
        smlib.Line(pRimIn, pBaseOut),
        smlib.Line(pBaseOut, pBaseIn),
        smlib.Line(pBaseIn, pFloor),
      ]);
      const ring = wire
        .toSketch()
        .revolve(new smlib.Axis([center.x, center.y, center.z], [uAxis.x, uAxis.y, uAxis.z]), 360);
      const rb = ring.bbox();
      const focus = expandFocusBox(
        { min: [rb.min.x, rb.min.y, rb.min.z], max: [rb.max.x, rb.max.y, rb.max.z] },
        1,
      );
      const fused = mergeSmoothSplits(current.fuse(ring), focus);
      if (!fused.isValid() || !(fused.volume > current.volume)) return null;
      const b0 = current.bbox();
      const b1 = fused.bbox();
      if (
        b1.min.x < b0.min.x - 0.05 ||
        b1.max.x > b0.max.x + 0.05 ||
        b1.min.y < b0.min.y - 0.05 ||
        b1.max.y > b0.max.y + 0.05 ||
        b1.min.z < b0.min.z - 0.05 ||
        b1.max.z > b0.max.z + 0.05
      ) {
        return null;
      }
      current = fused;
    } catch {
      return null;
    }
  }
  return current;
}

/**
 * Exact analytic rolling-ball fillet cutter for convex 90° `Cylinder × Plane` circular arc edges.
 * When SMLib's corner solver fails at a three-way boundary vertex (e.g. an outer cylinder rim
 * clipped by oblique planar side walls), revolve the exact quarter-round cutout profile along
 * each arc's span — extending only ends that exit into open air so flat corner walls cut cleanly
 * without leaving slivers — and subtract it from the solid.
 */
/**
 * When a multi-edge convex fillet stops at an open convex corner where one adjacent planar face
 * continues past the edge endpoint (leaving an un-blended R x R square protruding at the corner),
 * revolve the R quarter-round profile 90° around the corner normal to blend the corner smoothly.
 */
function applyConvexCornerRolloverCaps(
  smlib: typeof import('@classcad/smlibwasm'),
  before: SmlibPart,
  after: SmlibPart,
  selected: Edge[],
  radius: number,
): SmlibPart {
  if (!(radius > 1e-4)) return after;
  type V3 = [number, number, number];
  const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: V3, b: V3): V3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const norm = (a: V3): V3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const toV3 = (v: { x: number; y: number; z: number }): V3 => [v.x, v.y, v.z];

  let cur = after;
  const rc = radius - Math.min(0.002, radius * 4e-4);
  const pad = Math.max(1.0, radius * 0.2);
  const k = Math.SQRT1_2;
  const appliedCorners: V3[] = [];

  for (const e of selected) {
    if (e.geomType !== 'line' || e.convexity !== 'convex' || e.length < 1e-2) continue;
    const fs = [...e.faces()];
    if (fs.length !== 2 || !fs[0]!.isPlanar || !fs[1]!.isPlanar) continue;
    const n0 = norm(toV3(fs[0]!.normalAt()));
    const n1 = norm(toV3(fs[1]!.normalAt()));
    if (Math.abs(dot(n0, n1)) > 0.05) continue;
    const p0 = toV3(e.start);
    const p1 = toV3(e.end);
    const u = norm(sub(p1, p0));

    for (const [ep, outDir] of [
      [p0, mul(u, -1)] as const,
      [p1, u] as const,
    ]) {
      if (appliedCorners.some((c) => Math.hypot(c[0] - ep[0], c[1] - ep[1], c[2] - ep[2]) < 0.2)) continue;
      // Check if `ep` still exists as an un-rounded corner vertex on `cur`.
      let hasCornerVert = false;
      for (const ce of cur.edges()) {
        const s = ce.start;
        const en = ce.end;
        if (
          Math.hypot(s.x - ep[0], s.y - ep[1], s.z - ep[2]) < 0.05 ||
          Math.hypot(en.x - ep[0], en.y - ep[1], en.z - ep[2]) < 0.05
        ) {
          hasCornerVert = true;
          break;
        }
      }
      if (!hasCornerVert) continue;

      // Test both orientations (fA = top continuing face, fB = side face that ends at ep).
      for (const [nA, nB] of [
        [n0, n1] as const,
        [n1, n0] as const,
      ]) {
        const inB = mul(nB, -1); // into the solid from fB
        const inA = mul(nA, -1); // into the solid from fA
        const probeSquare = add(ep, add(mul(outDir, radius * 0.2), add(mul(inB, radius * 0.2), mul(inA, radius * 0.1))));
        const probeSquareFar = add(ep, add(mul(outDir, radius * 0.6), add(mul(inB, radius * 0.6), mul(inA, radius * 0.1))));
        const probeAbove = add(ep, add(mul(outDir, radius * 0.5), add(mul(inB, radius * 0.5), mul(nA, radius * 0.1))));
        const probeFilleted = add(ep, add(mul(outDir, -radius * 0.5), add(mul(inB, radius * 0.2), mul(inA, radius * 0.2))));
        const probeAir = add(ep, add(mul(outDir, radius * 0.2), add(mul(nB, radius * 0.2), mul(inA, Math.min(0.05, radius * 0.02)))));
        if (!cur.contains(probeSquare, 1e-3)) continue;
        if (!cur.contains(probeSquareFar, 1e-3)) continue;
        if (cur.contains(probeAbove, 1e-3)) continue;
        if (cur.contains(probeFilleted, 1e-3)) continue;
        if (cur.contains(probeAir, 1e-3)) continue;
        // Also ensure the corner square was present in `before` and `fB` ended into open air past `ep`.
        if (!before.contains(probeSquare, 1e-3)) continue;
        if (before.contains(probeAir, 1e-3)) continue;

        // Build 90° quarter-revolve of the R fillet profile around axis (ep, axisDir)
        // sweeping from `inB` (at 0°) to `outDir` (at 90°).
        const uDir = inB;
        const pn = norm(cross(uDir, nA));
        // Right-hand revolve around `axisDir = cross(inB, outDir)` maps `inB` -> `outDir`.
        const axisDir = norm(cross(inB, outDir));
        const pl = new smlib.Plane(ep, uDir, pn);
        const wire = new smlib.Wire([
          smlib.ThreePointArc([0, -rc, 0], [rc * (1 - k), -rc * (1 - k), 0], [rc, 0, 0]),
          smlib.Line([rc, 0, 0], [rc, pad, 0]),
          smlib.Line([rc, pad, 0], [0, pad, 0]),
          smlib.Line([0, pad, 0], [0, -rc, 0]),
        ]);
        try {
          const cap = wire.toSketch().on(pl).revolve(new smlib.Axis(ep, axisDir), 90);
          const next = cur.cut(cap);
          if (
            next.isValid({ strict: true }) &&
            [...next.solids()].length === [...cur.solids()].length &&
            next.volume < cur.volume - 1e-3
          ) {
            cur = next;
            appliedCorners.push(ep);
            break;
          }
        } catch {
          // leave corner untouched if cut fails
        }
      }
    }
  }
  return cur;
}

/**
 * Concave straight-edge fillet builder that clips each quarter-round prism flush with angled
 * planar cutout walls at the edge's endpoints, preventing flat 90° end caps and overhanging
 * floor shelves when concave floor-wall edges meet angled drain slots or pockets.
 */
function tryConcaveAngledEndFillet(
  smlib: typeof import('@classcad/smlibwasm'),
  work: SmlibPart,
  selected: Edge[],
  radius: number,
  fuseOp?: (target: SmlibPart, tool: SmlibPart) => SmlibPart,
): SmlibPart | null {
  if (!(radius > 1e-4) || selected.length === 0) return null;
  type V3 = [number, number, number];
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: V3, b: V3): V3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const norm = (a: V3): V3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const toV3 = (v: { x: number; y: number; z: number }): V3 => [v.x, v.y, v.z];

  // Require all selected edges to be straight concave lines between two planar faces,
  // and require at least one endpoint to meet an angled (non-90°) planar cutout wall.
  const allFaces = [...work.faces()];
  const edgeSpecs: Array<{
    e: Edge;
    fA: Face;
    fB: Face;
    nA: V3;
    nB: V3;
    p0: V3;
    p1: V3;
    len: number;
    u: V3;
  }> = [];
  let hasAngledCutoutWall = false;

  type EndCyl = {
    origin: V3;
    dir: V3;
    radius: number;
    isConvex: boolean;
    crescentLen: number;
  };
  type EndConcaveCap = {
    cylOrigin: V3;
    cylDir: V3;
    cylRadius: number;
    floorPt: V3;
    floorN: V3;
    wallN: V3;
  };
  type EndWall = {
    clipN: V3;
    isAngled: boolean;
    isSolidWall: boolean;
    cyl?: EndCyl;
    concaveCap?: EndConcaveCap;
  };

  const findEndWall = (pt: V3, outDir: V3, fA: Face, fB: Face): EndWall => {
    const idA = (fA as unknown as { _f?: unknown })._f ?? fA;
    const idB = (fB as unknown as { _f?: unknown })._f ?? fB;
    const cands = allFaces.filter((f) => {
      if (!f.isPlanar) return false;
      const fid = (f as unknown as { _f?: unknown })._f ?? f;
      if (fid === idA || fid === idB) return false;
      const bb = f.bbox();
      if (
        pt[0] < bb.min.x - 0.05 || pt[0] > bb.max.x + 0.05 ||
        pt[1] < bb.min.y - 0.05 || pt[1] > bb.max.y + 0.05 ||
        pt[2] < bb.min.z - 0.05 || pt[2] > bb.max.z + 0.05
      ) {
        return false;
      }
      const fn = norm(toV3(f.normalAt()));
      const fo = toV3(f.center());
      if (Math.abs(dot(sub(pt, fo), fn)) > 0.05) return false;
      return Math.abs(dot(fn, outDir)) > 0.15;
    });
    const cutoutWall = cands.find((f) => dot(norm(toV3(f.normalAt())), outDir) > 0.15);
    if (cutoutWall) {
      const fn = norm(toV3(cutoutWall.normalAt()));
      const d = dot(fn, outDir);
      return { clipN: fn, isAngled: d > 0.15 && d < 0.985, isSolidWall: false };
    }
    const solidWall = cands.find((f) => dot(norm(toV3(f.normalAt())), outDir) < -0.15);
    if (solidWall) {
      const fn = mul(norm(toV3(solidWall.normalAt())), -1);
      const d = dot(fn, outDir);
      return { clipN: fn, isAngled: d > 0.15 && d < 0.985, isSolidWall: true };
    }
    // Check for a tangent/near-tangent cylindrical cutout face extending past `pt` along `outDir`
    // (e.g. a floor-wall edge meeting a circular cutout tangent to the wall).
    for (const f of allFaces) {
      if (f.geomType !== 'cylinder') continue;
      const fid = (f as unknown as { _f?: unknown })._f ?? f;
      if (fid === idA || fid === idB) continue;
      const bb = f.bbox();
      if (
        pt[0] < bb.min.x - 0.15 || pt[0] > bb.max.x + 0.15 ||
        pt[1] < bb.min.y - 0.15 || pt[1] > bb.max.y + 0.15 ||
        pt[2] < bb.min.z - 0.15 || pt[2] > bb.max.z + 0.15
      ) {
        continue;
      }
      const ax = f.axis;
      const rad = f.radius;
      if (!ax || !(rad > 1e-4)) continue;
      const axDir = norm(toV3(ax.direction));
      if (Math.abs(dot(axDir, outDir)) > 0.05) continue;
      const axOrig = toV3(ax.origin);
      const rel = sub(pt, axOrig);
      const proj = dot(rel, axDir);
      const radial = sub(rel, mul(axDir, proj));
      const distToAxis = Math.hypot(radial[0], radial[1], radial[2]);
      if (Math.abs(distToAxis - rad) > 0.2) continue;
      const cn = norm(toV3(f.normalAt(pt)));
      const isConvex = dot(cn, radial) > 0;
      // Check for a concave fillet cylinder running along fA or fB and curving down into
      // an end floor/cap plane facing `outDir` (e.g. a vertical concave fillet meeting a
      // horizontal floor-wall fillet so it doesn't extrude a shelf above the floor).
      if (!isConvex) {
        const nAf = norm(toV3(fA.normalAt()));
        const nBf = norm(toV3(fB.normalAt()));
        const pAf = toV3(fA.center());
        const pBf = toV3(fB.center());
        const wallN =
          Math.abs(dot(nAf, axDir)) < 0.05 && Math.abs(dot(sub(axOrig, pAf), nAf) - rad) < 0.1
            ? nAf
            : Math.abs(dot(nBf, axDir)) < 0.05 && Math.abs(dot(sub(axOrig, pBf), nBf) - rad) < 0.1
              ? nBf
              : null;
        if (wallN) {
          for (const nb of f.neighbors()) {
            if (!nb.isPlanar) continue;
            const nbid = (nb as unknown as { _f?: unknown })._f ?? nb;
            if (nbid === idA || nbid === idB) continue;
            const flN = norm(toV3(nb.normalAt()));
            if (dot(flN, outDir) < 0.95) continue;
            const flP = toV3(nb.center());
            if (Math.abs(dot(sub(axOrig, flP), flN) - rad) < 0.1) {
              return {
                clipN: outDir,
                isAngled: true,
                isSolidWall: false,
                concaveCap: {
                  cylOrigin: axOrig,
                  cylDir: axDir,
                  cylRadius: rad,
                  floorPt: flP,
                  floorN: flN,
                  wallN,
                },
              };
            }
          }
        }
      }
      if (!(rad > radius)) continue;
      const fc = toV3(f.center());
      if (dot(sub(fc, pt), outDir) <= 0.1) continue;
      const crescentLen = Math.sqrt(Math.max(0, 2 * rad * radius)) + radius * 2;
      return {
        clipN: outDir,
        isAngled: true,
        isSolidWall: false,
        cyl: { origin: axOrig, dir: axDir, radius: rad, isConvex, crescentLen },
      };
    }
    return { clipN: outDir, isAngled: false, isSolidWall: false };
  };

  for (const e of selected) {
    if (e.geomType !== 'line' || e.convexity !== 'concave') return null;
    const fs = [...e.faces()];
    if (fs.length !== 2 || !fs[0]!.isPlanar || !fs[1]!.isPlanar) return null;
    const fA = fs[0]!;
    const fB = fs[1]!;
    const nA = norm(toV3(fA.normalAt()));
    const nB = norm(toV3(fB.normalAt()));
    const p0 = toV3(e.start);
    const p1 = toV3(e.end);
    const len = e.length;
    if (len < 1e-3) return null;
    const u = norm(sub(p1, p0));
    if (findEndWall(p0, mul(u, -1), fA, fB).isAngled || findEndWall(p1, u, fA, fB).isAngled) {
      hasAngledCutoutWall = true;
    }
    edgeSpecs.push({ e, fA, fB, nA, nB, p0, p1, len, u });
  }
  if (!hasAngledCutoutWall) return null;

  const beforeVol = work.volume;
  const sink = Math.min(0.05, radius * 0.1);
  const margin = radius * 3;
  const clipHalf = Math.max(radius * 20, 40);
  const clipWire = new smlib.Wire([
    smlib.Line([-clipHalf, -clipHalf, 0], [clipHalf, -clipHalf, 0]),
    smlib.Line([clipHalf, -clipHalf, 0], [clipHalf, clipHalf, 0]),
    smlib.Line([clipHalf, clipHalf, 0], [-clipHalf, clipHalf, 0]),
    smlib.Line([-clipHalf, clipHalf, 0], [-clipHalf, -clipHalf, 0]),
  ]);

  let cur = work;
  for (const { fA, fB, nA, nB, p0, p1, len, u } of edgeSpecs) {
    const end0 = findEndWall(p0, mul(u, -1), fA, fB);
    const end1 = findEndWall(p1, u, fA, fB);
    const edgeMargin = Math.max(margin, end0.cyl?.crescentLen ?? 0, end1.cyl?.crescentLen ?? 0);
    const cosPhi = Math.max(-0.999, Math.min(0.999, dot(nA, nB)));
    const halfPhi = Math.acos(cosPhi) * 0.5;
    const tanHalf = Math.tan(halfPhi);
    if (tanHalf < 1e-4) return null;
    let tA = norm(cross(u, nA));
    if (dot(tA, nB) < 0) tA = mul(tA, -1);
    let tB = norm(cross(u, nB));
    if (dot(tB, nA) < 0) tB = mul(tB, -1);
    const setback = radius * tanHalf;
    const qA = add(p0, mul(tA, setback));
    const qB = add(p0, mul(tB, setback));
    const cBall = add(qA, mul(nA, radius));
    const bis = norm(add(nA, nB));
    const arcMid = sub(cBall, mul(bis, radius));
    const pCorner = sub(p0, mul(add(nA, nB), sink));
    const qAs = sub(qA, mul(nA, sink));
    const qBs = sub(qB, mul(nB, sink));

    const startPt = sub(p0, mul(u, edgeMargin));
    const shift = sub(startPt, p0);
    const wire = new smlib.Wire([
      smlib.ThreePointArc(add(qA, shift), add(arcMid, shift), add(qB, shift)),
      smlib.Line(add(qB, shift), add(qBs, shift)),
      smlib.Line(add(qBs, shift), add(pCorner, shift)),
      smlib.Line(add(pCorner, shift), add(qAs, shift)),
      smlib.Line(add(qAs, shift), add(qA, shift)),
    ]);

    try {
      let prism = wire.toSketch().extrude(len + 2 * edgeMargin);
      const pbb = prism.bbox();
      const midEdge = mul(add(p0, p1), 0.5);
      if (
        midEdge[0] < pbb.min.x - 1 || midEdge[0] > pbb.max.x + 1 ||
        midEdge[1] < pbb.min.y - 1 || midEdge[1] > pbb.max.y + 1 ||
        midEdge[2] < pbb.min.z - 1 || midEdge[2] > pbb.max.z + 1
      ) {
        prism = wire.toSketch().extrude(-(len + 2 * edgeMargin));
      }
      for (const [endPt, outDir, endWall] of [
        [p0, mul(u, -1), end0] as const,
        [p1, u, end1] as const,
      ]) {
        const { clipN, cyl, concaveCap } = endWall;
        const ref: V3 = Math.abs(clipN[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const cu = norm(cross(clipN, ref));
        const cPl = new smlib.Plane(endPt, cu, clipN);
        const halfSpace = clipWire.toSketch().on(cPl).extrude(clipHalf);
        if (concaveCap) {
          // Clip above `endPt`, inside the concave fillet cylinder, and above the floor
          // plane beyond the cylinder axis so the fillet blends cleanly into the floor-wall
          // fillet without protruding a shelf above the floor.
          prism = prism.cut(halfSpace);
          const ccRef: V3 = Math.abs(concaveCap.cylDir[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
          const ccU = norm(cross(concaveCap.cylDir, ccRef));
          const ccStart = sub(concaveCap.cylOrigin, mul(concaveCap.cylDir, clipHalf));
          const ccPl = new smlib.Plane(ccStart, ccU, concaveCap.cylDir);
          const ccSolid = smlib.Circle(concaveCap.cylRadius).on(ccPl).extrude(clipHalf * 2);
          prism = prism.cut(ccSolid);
          const flRef: V3 = Math.abs(concaveCap.floorN[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
          const flU = norm(cross(concaveCap.floorN, flRef));
          const floorHalf = clipWire.toSketch().on(new smlib.Plane(concaveCap.floorPt, flU, concaveCap.floorN)).extrude(clipHalf);
          const wnRef: V3 = Math.abs(concaveCap.wallN[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
          const wnU = norm(cross(concaveCap.wallN, wnRef));
          const pastAxisHalf = clipWire.toSketch().on(new smlib.Plane(concaveCap.cylOrigin, wnU, concaveCap.wallN)).extrude(clipHalf);
          prism = prism.cut(floorHalf.intersect(pastAxisHalf));
        } else if (cyl) {
          const cylRef: V3 = Math.abs(cyl.dir[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
          const cylU = norm(cross(cyl.dir, cylRef));
          const cylStart = sub(cyl.origin, mul(cyl.dir, clipHalf));
          const cylPl = new smlib.Plane(cylStart, cylU, cyl.dir);
          const cylSolid = smlib.Circle(cyl.radius).on(cylPl).extrude(clipHalf * 2);
          const clipper = cyl.isConvex ? halfSpace.cut(cylSolid) : halfSpace.intersect(cylSolid);
          prism = prism.cut(clipper);
          if (!cyl.isConvex) {
            const capPt = add(endPt, mul(outDir, cyl.crescentLen - radius));
            const capPl = new smlib.Plane(capPt, cu, outDir);
            prism = prism.cut(clipWire.toSketch().on(capPl).extrude(clipHalf));
          }
        } else {
          prism = prism.cut(halfSpace);
        }
      }
      cur = fuseOp ? fuseOp(cur, prism) : cur.fuse(prism);
    } catch {
      return null;
    }
  }
  if (!cur.isValid() || cur.volume <= beforeVol + 1e-4) return null;
  return cur;
}

/**
 * Lofted rolling-ball fillet fallback for convex curved edges (e.g. torus ∩ plane or bspline ∩ plane)
 * that lie on planar faces when native SMLib fails at corner/tangent transitions.
 * Groups edges sharing the same planar face, lofts a smooth non-rational spline rolling-ball cutter
 * along parallel cross-sections perpendicular to the side's span axis, cuts cleanly across corners,
 * and discards any tiny detached corner-sliver micro-lumps (< 0.01 mm³).
 */
function tryConvexCurvedPlaneLoftFillet(
  smlib: typeof import('@classcad/smlibwasm'),
  work: SmlibPart,
  selected: Edge[],
  radius: number,
  cutOp?: (target: SmlibPart, tool: SmlibPart) => SmlibPart,
  allowCircle = false,
): SmlibPart | null {
  if (!(radius > 1e-4) || selected.length === 0) return null;
  const hasCurved = selected.some(
    (e) => e.geomType === 'bspline' || e.geomType === 'ellipse' || (allowCircle && e.geomType === 'circle'),
  );
  if (!hasCurved) return null;

  type V3 = [number, number, number];
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: V3, b: V3): V3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const norm = (a: V3): V3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const toV3 = (v: { x: number; y: number; z: number }): V3 => [v.x, v.y, v.z];

  const byPlaneFace = new Map<unknown, { fPlane: Face; edges: { edge: Edge; fOther: Face }[] }>();
  for (const e of selected) {
    if (e.convexity !== 'convex') return null;
    // Closed 360° circle edges are surfaces of revolution; sorting samples along a linear
    // span axis collapses opposite halves of the circle and carves a V-notch through the hole.
    if (e.geomType === 'circle' && e.start.sub(e.end).length <= 1e-3) return null;
    const fs = [...e.faces()];
    if (fs.length !== 2) return null;
    const fPlane = fs.find((f) => f.isPlanar);
    const fOther = fs.find((f) => f !== fPlane);
    if (!fPlane || !fOther || fOther.isPlanar) return null;
    const key = (fPlane as unknown as { _f?: unknown })._f ?? fPlane;
    let group = byPlaneFace.get(key);
    if (!group) {
      group = { fPlane, edges: [] };
      byPlaneFace.set(key, group);
    }
    group.edges.push({ edge: e, fOther });
  }
  if (byPlaneFace.size === 0) return null;

  const beforeVol = work.volume;
  const beforeSolidCount = [...work.solids()].length;
  const pad = Math.max(radius * 1.2, 1.0);
  const extMargin = Math.max(radius * 0.9, 0.6);
  let cur = work;

  for (const { fPlane, edges } of byPlaneFace.values()) {
    const nPlane = norm(toV3(fPlane.normalAt()));
    // Collect raw samples to determine the dominant span axis in fPlane (works for any orientation).
    const rawPts: { p: V3; nB: V3 }[] = [];
    for (const { edge, fOther } of edges) {
      const N = 8;
      for (let i = 0; i <= N; i += 1) {
        const p = toV3(edge.pointAt(i / N));
        const nB = norm(toV3(fOther.normalAt(p)));
        rawPts.push({ p, nB });
      }
    }
    if (rawPts.length < 2) return null;

    // Pick the pair of sample points with maximum distance projected onto fPlane to define sideDir.
    let bestDir: V3 | null = null;
    let bestDist2 = 0;
    for (let i = 0; i < rawPts.length; i += 1) {
      for (let j = i + 1; j < rawPts.length; j += 1) {
        const d = sub(rawPts[j]!.p, rawPts[i]!.p);
        const inPlane = sub(d, mul(nPlane, dot(d, nPlane)));
        const d2 = dot(inPlane, inPlane);
        if (d2 > bestDist2) {
          bestDist2 = d2;
          bestDir = inPlane;
        }
      }
    }
    if (!bestDir || bestDist2 < 1e-6) return null;
    const sideDir = norm(bestDir);

    const sorted = rawPts
      .map((item) => ({ s: dot(item.p, sideDir), p: item.p, nA: nPlane, nB: item.nB }))
      .sort((a, b) => a.s - b.s);

    const dedup: typeof sorted = [];
    for (let i = 0; i < sorted.length; i += 1) {
      const item = sorted[i]!;
      if (dedup.length === 0 || item.s - dedup[dedup.length - 1]!.s >= 0.05) {
        dedup.push(item);
      }
    }
    if (dedup.length < 2) return null;

    // If two edges on the same planar face meet across a small flat bridge (e.g. 0.1..0.5 mm
    // at the apex of two symmetric corner bevels), keep both endpoints and insert a symmetric
    // midpoint station so the loft never pinches or creates an asymmetric crease at the center.
    const balanced: typeof dedup = [];
    for (let i = 0; i < dedup.length; i += 1) {
      balanced.push(dedup[i]!);
      if (i + 1 < dedup.length) {
        const a = dedup[i]!;
        const b = dedup[i + 1]!;
        const gap = b.s - a.s;
        if (gap >= 0.08 && gap <= 0.45 && Math.hypot(a.nB[0] - b.nB[0], a.nB[1] - b.nB[1], a.nB[2] - b.nB[2]) > 1e-3) {
          const midP = mul(add(a.p, b.p), 0.5);
          const midNB = norm(add(a.nB, b.nB));
          balanced.push({ s: 0.5 * (a.s + b.s), p: midP, nA: a.nA, nB: midNB });
        }
      }
    }

    const extendEnd = (a: (typeof dedup)[number], b: (typeof dedup)[number], dist: number) => {
      const dir = norm(sub(a.p, b.p));
      const p = add(a.p, mul(dir, dist));
      return { s: dot(p, sideDir), p, nA: a.nA, nB: a.nB };
    };
    const stations = [
      extendEnd(balanced[0]!, balanced[1]!, extMargin),
      ...balanced,
      extendEnd(balanced[balanced.length - 1]!, balanced[balanced.length - 2]!, extMargin),
    ];

    const wires: InstanceType<typeof smlib.Wire>[] = [];
    for (const st of stations) {
      const { p, nA, nB } = st;
      const nBpar = sub(nB, mul(sideDir, dot(nB, sideDir)));
      if (Math.hypot(nBpar[0], nBpar[1], nBpar[2]) < 1e-4) continue;
      const nBp = norm(nBpar);
      let tA = norm(cross(sideDir, nA));
      if (dot(tA, nBp) > 0) tA = mul(tA, -1);
      let tB = norm(cross(sideDir, nBp));
      if (dot(tB, nA) > 0) tB = mul(tB, -1);

      const cosPhi = Math.max(-0.999, Math.min(0.999, dot(nA, nBp)));
      const halfPhi = Math.acos(cosPhi) * 0.5;
      const tanHalf = Math.tan(halfPhi);
      if (tanHalf < 1e-4) continue;
      // Use the true rolling-ball radius R in the section plane so the fillet never over-bulges
      // or under-cuts when the adjacent curved face slopes away from the planar wall.
      const setback = radius * tanHalf;
      const qA = add(p, mul(tA, setback));
      const qB = add(p, mul(tB, setback));
      const cBall = sub(qA, mul(nA, radius));
      const bis = norm(add(nA, nBp));
      const arcMid = add(cBall, mul(bis, radius));
      const rA = norm(sub(qA, cBall));
      const rB = norm(sub(qB, cBall));
      const arc25 = add(cBall, mul(norm(add(mul(rA, 0.75), mul(rB, 0.25))), radius));
      const arc75 = add(cBall, mul(norm(add(mul(rA, 0.25), mul(rB, 0.75))), radius));
      const pOut = add(p, mul(bis, pad * 1.4));

      wires.push(
        new smlib.Wire([
          smlib.Spline([qA, arc25, arcMid, arc75, qB]),
          smlib.Line(qB, pOut),
          smlib.Line(pOut, qA),
        ]),
      );
    }
    if (wires.length < 2) return null;

    try {
      const cutter = smlib.loft(wires, { ruled: false }) as SmlibPart;
      if (typeof cutter.isValid !== 'function' || !cutter.isValid()) return null;
      cur = cutOp ? cutOp(cur, cutter) : cur.cut(cutter);
    } catch {
      return null;
    }
  }

  // Drop tiny detached corner-sliver micro-lumps (< 0.01 mm³) severed by rolling past corner needles.
  const lumps = [...cur.solids()];
  if (lumps.length > beforeSolidCount && lumps.length > 1) {
    lumps.sort((a, b) => b.volume - a.volume);
    const mainVol = lumps[0]!.volume;
    const minKeep = Math.max(1e-2, mainVol * 1e-4);
    const kept = lumps.filter((l) => l.volume >= minKeep);
    if (kept.length === beforeSolidCount && kept.length === 1) {
      cur = kept[0]!;
    }
  }

  if (!cur.isValid()) return null;
  const afterVol = cur.volume;
  if (!(afterVol < beforeVol - 1e-4 && afterVol > beforeVol * 0.5)) return null;
  return cur;
}

/**
 * Exact revolved torus-spandrel fallback for closed 360° convex circular hole edges on a planar
 * face when native/Forge tangent cuts fail (e.g. rolling past the flat face into adjacent outer
 * fillets). A 2–5 µm axial sink breaks SMLib's tangent-plane Boolean singularity cleanly.
 */
function tryConvexFullCircleHoleFillet(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  radius: number,
  cutOp?: (target: SmlibPart, tool: SmlibPart) => SmlibPart,
): SmlibPart | null {
  if (selected.length === 0 || !(radius > 1e-4)) return null;
  type HoleSpec = {
    center: InstanceType<typeof smlib.Vector>;
    ax: InstanceType<typeof smlib.Vector>;
    rEdge: number;
  };
  const specs: HoleSpec[] = [];
  for (const edge of selected) {
    if (edge.geomType !== 'circle' || edge.convexity !== 'convex') return null;
    if (edge.start.sub(edge.end).length > 1e-3) return null;
    const faces = [...edge.faces()];
    if (faces.length !== 2) return null;
    const cylFace = faces.find((f) => f.geomType === 'cylinder');
    const planeFace = faces.find((f) => f.isPlanar);
    if (!cylFace || !planeFace) return null;

    const p0 = edge.pointAt(0);
    const p1 = edge.pointAt(0.25);
    const p2 = edge.pointAt(0.5);
    // Circumcenter of 3 points on the circle (p0 and p2 are diametrically opposite for a full circle).
    const center = new smlib.Vector((p0.x + p2.x) * 0.5, (p0.y + p2.y) * 0.5, (p0.z + p2.z) * 0.5);
    const rEdge = p0.sub(center).length;
    if (!(rEdge > 1e-3)) return null;
    if (Math.abs(p1.sub(center).length - rEdge) > 1e-2) return null;

    const ax = planeFace.normalAt(p0).normalized();
    const nCyl = cylFace.normalAt(p0).normalized();
    // Cylinder must be perpendicular to the plane face and concave (inward normal = hole).
    if (Math.abs(ax.dot(nCyl)) > 1e-2) return null;
    const radOut = p0.sub(center).normalized();
    if (radOut.dot(nCyl) > -0.98) return null;

    // Guard against concave walls rising out of planeFace inside the fillet's radial reach.
    const rReach = rEdge + radius;
    for (const g of planeFace.edges()) {
      if (g.convexity !== 'concave') continue;
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        try {
          const pt = g.pointAt(t);
          const d = pt.sub(center);
          const proj = d.sub(ax.mul(d.dot(ax)));
          if (proj.length > rEdge + 1e-3 && proj.length < rReach - 1e-3) return null;
        } catch {
          // ignore
        }
      }
    }
    specs.push({ center, ax, rEdge });
  }
  if (specs.length === 0) return null;

  const beforeSolids = [...solid.solids()].length;
  const k = Math.SQRT1_2;
  let cur = solid;
  for (const { center, ax, rEdge } of specs) {
    const pad = Math.max(radius * 0.6, 1.0);
    const rInner = Math.max(1e-3, rEdge - Math.min(pad, rEdge * 0.5));
    const ref = Math.abs(ax.x) < 0.9 ? new smlib.Vector(1, 0, 0) : new smlib.Vector(0, 1, 0);
    const u0 = ax.cross(ref).normalized();
    const v0 = ax.cross(u0).normalized();
    let next: SmlibPart | null = null;
    for (const dz of [-2e-3, -5e-3]) {
      for (const ang of [0.4, 1.1]) {
        const radial = u0.mul(Math.cos(ang)).add(v0.mul(Math.sin(ang))).normalized();
        const plane = new smlib.Plane(center, radial, radial.cross(ax));
        const rOut = rEdge + radius;
        const arcStart: [number, number] = [rEdge, -radius + dz];
        const arcMid: [number, number] = [rEdge + radius * (1 - k), -radius * (1 - k) + dz];
        const arcEnd: [number, number] = [rOut, dz];
        const p1: [number, number] = [rOut, pad];
        const p2: [number, number] = [rInner, pad];
        const p3: [number, number] = [rInner, -radius + dz];
        try {
          const sk = new smlib.Profile(arcStart)
            .arcTo(arcEnd, { through: arcMid })
            .lineTo(p1)
            .lineTo(p2)
            .lineTo(p3)
            .close();
          const cutter = sk.on(plane).revolve(new smlib.Axis(center, ax.neg()), 360);
          const cutRes = cutOp ? cutOp(cur, cutter) : cur.cut(cutter);
          if (
            cutRes.isValid() &&
            cutRes.volume < cur.volume - 1e-2 &&
            [...cutRes.solids()].length === beforeSolids
          ) {
            next = cutRes;
            break;
          }
        } catch {
          // Try next seam angle / axial sink.
        }
      }
      if (next) break;
    }
    if (!next) return null;
    cur = next;
  }
  return cur;
}

function tryConvexArcPlaneFillet(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  radius: number,
  cutOp?: (target: SmlibPart, tool: SmlibPart) => SmlibPart,
): SmlibPart | null {
  if (selected.length === 0 || !(radius > 1e-4)) return null;
  type ArcSpec = {
    center: [number, number, number];
    nPlane: [number, number, number];
    b1: [number, number, number];
    b2: [number, number, number];
    bigR: number;
    angStart: number;
    angEnd: number;
    isConcaveCyl: boolean;
    pStart: [number, number, number];
    pEnd: [number, number, number];
  };
  const twoPi = Math.PI * 2;
  const specs: ArcSpec[] = [];

  for (const edge of selected) {
    if (edge.geomType !== 'circle') return null;
    const faces = [...edge.faces()];
    if (faces.length !== 2) return null;
    const cylFace = faces.find((f) => f.geomType === 'cylinder');
    const planeFace = faces.find((f) => f.isPlanar);
    if (!cylFace || !planeFace) return null;

    const p0 = edge.start;
    const p2 = edge.end;
    // Closed 360° circle edges are handled directly by SMLib.
    if (Math.hypot(p2.x - p0.x, p2.y - p0.y, p2.z - p0.z) <= 1e-3) return null;
    const p1 = edge.pointAt(0.5);

    const ax = p1.x - p0.x, ay = p1.y - p0.y, az = p1.z - p0.z;
    const bx = p2.x - p0.x, by = p2.y - p0.y, bz = p2.z - p0.z;
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    const cLen2 = cx * cx + cy * cy + cz * cz;
    if (!(cLen2 > 1e-10)) return null;
    const a2 = ax * ax + ay * ay + az * az;
    const b2Len = bx * bx + by * by + bz * bz;
    const cxaX = cy * az - cz * ay, cxaY = cz * ax - cx * az, cxaZ = cx * ay - cy * ax;
    const bxcX = by * cz - bz * cy, bxcY = bz * cx - bx * cz, bxcZ = bx * cy - by * cx;
    const inv2c2 = 1 / (2 * cLen2);
    const center: [number, number, number] = [
      p0.x + (b2Len * cxaX + a2 * bxcX) * inv2c2,
      p0.y + (b2Len * cxaY + a2 * bxcY) * inv2c2,
      p0.z + (b2Len * cxaZ + a2 * bxcZ) * inv2c2,
    ];
    const bigR = Math.hypot(p0.x - center[0], p0.y - center[1], p0.z - center[2]);
    if (!(bigR > 1e-3) || !(bigR - radius > 0.2)) return null;

    const nPlaneRaw = planeFace.normalAt(p1);
    const nPlaneLen = Math.hypot(nPlaneRaw.x, nPlaneRaw.y, nPlaneRaw.z) || 1;
    const nPlane: [number, number, number] = [
      nPlaneRaw.x / nPlaneLen,
      nPlaneRaw.y / nPlaneLen,
      nPlaneRaw.z / nPlaneLen,
    ];
    const nCylRaw = cylFace.normalAt(p1);
    const nCylLen = Math.hypot(nCylRaw.x, nCylRaw.y, nCylRaw.z) || 1;
    const nCyl: [number, number, number] = [
      nCylRaw.x / nCylLen,
      nCylRaw.y / nCylLen,
      nCylRaw.z / nCylLen,
    ];
    // Cylinder must be perpendicular to plane, either convex (radDot > 0.98) or concave (radDot < -0.98),
    // and lie on the -nPlane side of the plane face.
    if (Math.abs(nPlane[0] * nCyl[0] + nPlane[1] * nCyl[1] + nPlane[2] * nCyl[2]) > 1e-2) return null;
    const radDot =
      ((p1.x - center[0]) * nCyl[0] + (p1.y - center[1]) * nCyl[1] + (p1.z - center[2]) * nCyl[2]) / bigR;
    if (Math.abs(radDot) < 0.98) return null;
    const isConcaveCyl = radDot < 0;
    const cylCenter = cylFace.center();
    const cylSide =
      (cylCenter.x - p1.x) * nPlane[0] +
      (cylCenter.y - p1.y) * nPlane[1] +
      (cylCenter.z - p1.z) * nPlane[2];
    if (cylSide >= -1e-4) return null;

    // Build orthonormal basis (b1, b2) in the plane with b1 x b2 = nPlane.
    const ref: [number, number, number] = Math.abs(nPlane[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const rx = ref[1] * nPlane[2] - ref[2] * nPlane[1];
    const ry = ref[2] * nPlane[0] - ref[0] * nPlane[2];
    const rz = ref[0] * nPlane[1] - ref[1] * nPlane[0];
    const rLen = Math.hypot(rx, ry, rz) || 1;
    const b1: [number, number, number] = [rx / rLen, ry / rLen, rz / rLen];
    const b2: [number, number, number] = [
      nPlane[1] * b1[2] - nPlane[2] * b1[1],
      nPlane[2] * b1[0] - nPlane[0] * b1[2],
      nPlane[0] * b1[1] - nPlane[1] * b1[0],
    ];
    const angOf = (pt: { x: number; y: number; z: number }) => {
      const dx = pt.x - center[0];
      const dy = pt.y - center[1];
      const dz = pt.z - center[2];
      return Math.atan2(dx * b2[0] + dy * b2[1] + dz * b2[2], dx * b1[0] + dy * b1[1] + dz * b1[2]);
    };
    const a0 = angOf(p0);
    const am = angOf(p1);
    const a1 = angOf(p2);
    const dMid = ((am - a0) % twoPi + twoPi) % twoPi;
    const dEnd = ((a1 - a0) % twoPi + twoPi) % twoPi;
    const angStart = dMid < dEnd ? a0 : a1;
    const angEnd = dMid < dEnd ? a0 + dEnd : a1 + (twoPi - dEnd);
    if (!(angEnd - angStart > 1e-4) || angEnd - angStart >= twoPi - 1e-3) return null;

    specs.push({
      center,
      nPlane,
      b1,
      b2,
      bigR,
      angStart,
      angEnd,
      isConcaveCyl,
      pStart: [p0.x, p0.y, p0.z],
      pEnd: [p2.x, p2.y, p2.z],
    });
  }

  const inputStrict = solid.isValid({ strict: true });
  const baseSolids = [...solid.solids()].length;
  const clsOf = (part: SmlibPart, pt: [number, number, number]) => {
    const c = part.classify(pt);
    return Array.isArray(c) ? c[0] : c;
  };
  const eps = Math.max(0.05, Math.min(0.2, radius * 0.05));
  const rArc = radius + Math.min(5e-4, radius * 5e-4);
  let cur = solid;

  try {
    // Coaxial full-ring fast path: when every convex Cylinder x Plane arc on a shared
    // (center, nPlane, bigR) circle is selected, revolve ONE 360° quarter-round cutter with
    // its seam centered in the longest empty-air angular gap so all corners cut simultaneously
    // without radial end-cap collisions or extra seam splits.
    const first = specs[0]!;
    const allCoaxial = !first.isConcaveCyl && specs.every(
      (s) =>
        !s.isConcaveCyl &&
        Math.hypot(
          s.center[0] - first.center[0],
          s.center[1] - first.center[1],
          s.center[2] - first.center[2],
        ) <= 0.05 &&
        Math.abs(s.bigR - first.bigR) <= 0.05 &&
        s.nPlane[0] * first.nPlane[0] +
          s.nPlane[1] * first.nPlane[1] +
          s.nPlane[2] * first.nPlane[2] >=
          0.99,
    );
    if (allCoaxial) {
      const { center, nPlane, b1, b2, bigR } = first;
      const isSelected = (cand: Edge) => selected.some((se) => se.equals(cand));
      const hasUnselectedRimEdge = [...solid.edges()].some((cand) => {
        if (cand.geomType !== 'circle' || isSelected(cand)) return false;
        const pts = [cand.start, cand.pointAt(0.5), cand.end];
        const onCircle = pts.every((pt) => {
          const dx = pt.x - center[0];
          const dy = pt.y - center[1];
          const dz = pt.z - center[2];
          const h = dx * nPlane[0] + dy * nPlane[1] + dz * nPlane[2];
          if (Math.abs(h) > 0.05) return false;
          const rad = Math.hypot(dx - h * nPlane[0], dy - h * nPlane[1], dz - h * nPlane[2]);
          return Math.abs(rad - bigR) <= 0.05;
        });
        if (!onCircle) return false;
        const cfs = [...cand.faces()];
        if (cfs.length !== 2) return false;
        const cf = cfs.find((f) => f.geomType === 'cylinder');
        const pf = cfs.find((f) => f.isPlanar);
        if (!cf || !pf) return false;
        const midPt = cand.pointAt(0.5);
        const fn = pf.normalAt(midPt);
        const cn = cf.normalAt(midPt);
        const fnLen = Math.hypot(fn.x, fn.y, fn.z) || 1;
        const cnLen = Math.hypot(cn.x, cn.y, cn.z) || 1;
        return Math.abs((fn.x * cn.x + fn.y * cn.y + fn.z * cn.z) / (fnLen * cnLen)) <= 0.05;
      });
      if (!hasUnselectedRimEdge) {
        const samples = 32;
        const isEmpty = new Array<boolean>(samples);
        for (let i = 0; i < samples; i += 1) {
          const ang = (i * twoPi) / samples;
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const radX = ca * b1[0] + sa * b2[0];
          const radY = ca * b1[1] + sa * b2[1];
          const radZ = ca * b1[2] + sa * b2[2];
          isEmpty[i] = [0.15, 0.5, 0.85].every((frac) => {
            const rProbe = bigR - radius * frac;
            const hProbe = -radius * 0.5;
            return (
              clsOf(solid, [
                center[0] + radX * rProbe + nPlane[0] * hProbe,
                center[1] + radY * rProbe + nPlane[1] * hProbe,
                center[2] + radZ * rProbe + nPlane[2] * hProbe,
              ]) === 'outside'
            );
          });
        }
        let bestRun = 0;
        let bestStart = 0;
        for (let i = 0; i < samples; i += 1) {
          if (!isEmpty[i]) continue;
          let run = 0;
          while (run < samples && isEmpty[(i + run) % samples]) run += 1;
          if (run > bestRun) {
            bestRun = run;
            bestStart = i;
          }
        }
        const seamIdx = bestRun > 0 ? (bestStart + (bestRun - 1) * 0.5) : 0;
        const seamAng = (seamIdx * twoPi) / samples;
        const buildRing = (startA: number, deg: number): SmlibPart => {
          const cs = Math.cos(startA);
          const ss = Math.sin(startA);
          const uDir: [number, number, number] = [
            cs * b1[0] + ss * b2[0],
            cs * b1[1] + ss * b2[1],
            cs * b1[2] + ss * b2[2],
          ];
          const pn: [number, number, number] = [
            uDir[1] * nPlane[2] - uDir[2] * nPlane[1],
            uDir[2] * nPlane[0] - uDir[0] * nPlane[2],
            uDir[0] * nPlane[1] - uDir[1] * nPlane[0],
          ];
          const revolvePlane = new smlib.Plane(center, uDir, pn);
          const cx = bigR - radius;
          const cy = -radius;
          const aStart: [number, number, number] = [cx + rArc, cy, 0];
          const aMid: [number, number, number] = [
            cx + rArc * Math.SQRT1_2,
            cy + rArc * Math.SQRT1_2,
            0,
          ];
          const aEnd: [number, number, number] = [cx, cy + rArc, 0];
          const wire = new smlib.Wire([
            smlib.Line([cx, eps, 0], [bigR + eps, eps, 0]),
            smlib.Line([bigR + eps, eps, 0], [bigR + eps, cy, 0]),
            smlib.Line([bigR + eps, cy, 0], aStart),
            smlib.ThreePointArc(aStart, aMid, aEnd),
            smlib.Line(aEnd, [cx, eps, 0]),
          ]);
          return wire.toSketch().on(revolvePlane).revolve(new smlib.Axis(center, nPlane), deg);
        };
        const isSevereRingCheck = (c: { message: string }) =>
          /bad orientation|bInsideOut|zero area|self-intersect/i.test(c.message);
        const checkRing = (prev: SmlibPart, cand: SmlibPart): boolean => {
          if (
            !cand.isValid() ||
            [...cand.solids()].length !== baseSolids ||
            !Number.isFinite(cand.volume) ||
            !(cand.volume < prev.volume - 1e-4)
          ) {
            return false;
          }
          if (inputStrict && !cand.isValid({ strict: true })) {
            const severe = cand.check().filter(isSevereRingCheck);
            if (severe.length > 0) return false;
          }
          const b0 = prev.bbox();
          const b1Box = cand.bbox();
          return !(
            b1Box.min.x < b0.min.x - 0.05 ||
            b1Box.max.x > b0.max.x + 0.05 ||
            b1Box.min.y < b0.min.y - 0.05 ||
            b1Box.max.y > b0.max.y + 0.05 ||
            b1Box.min.z < b0.min.z - 0.05 ||
            b1Box.max.z > b0.max.z + 0.05
          );
        };
        const applyRingCut = (prev: SmlibPart, tool: SmlibPart): SmlibPart | null => {
          try {
            const cand = prev.cut(tool);
            if (checkRing(prev, cand)) return cand;
          } catch {
            // Try cutOp below.
          }
          if (cutOp) {
            try {
              const cand = cutOp(prev, tool);
              if (checkRing(prev, cand)) return cand;
            } catch {
              // Return null.
            }
          }
          return null;
        };
        // Prefer two non-periodic 180° half-rings (split at seamAng / seamAng+π in open air)
        // because SMLib can silently drop one half when cutting a closed 360° torus against
        // symmetric features.
        let ringCut: SmlibPart | null = null;
        try {
          const h1 = buildRing(seamAng, 180);
          const h2 = buildRing(seamAng + Math.PI, 180);
          const c1 = applyRingCut(solid, h1);
          if (c1) {
            const c2 = applyRingCut(c1, h2);
            if (c2) ringCut = c2;
          }
        } catch {
          ringCut = null;
        }
        if (!ringCut) {
          try {
            ringCut = applyRingCut(solid, buildRing(seamAng, 360));
          } catch {
            ringCut = null;
          }
        }
        if (ringCut) {
          const merged = mergeSmoothSplits(ringCut, undefined, 1e-4);
          if (merged.isValid() && (!inputStrict || merged.isValid({ strict: true }))) {
            return merged;
          }
          return ringCut;
        }
      }
    }

    for (const sp of specs) {
      const { center, nPlane, b1, b2, bigR, angStart, angEnd, isConcaveCyl, pStart, pEnd } = sp;
      if (isConcaveCyl) {
        const sink = Math.min(0.002, radius * 5e-4);
        const pad = Math.max(1.0, radius * 0.25);
        const k = Math.SQRT1_2;
        const extRad = (0.5 * Math.PI) / 180;
        const rStart = angStart - extRad;
        const rEnd = angEnd + extRad;
        const sDeg = ((rEnd - rStart) * 180) / Math.PI;
        if (!(sDeg > 0.01) || sDeg >= 359.9) return null;
        const cs = Math.cos(rStart);
        const ss = Math.sin(rStart);
        const uDir: [number, number, number] = [
          cs * b1[0] + ss * b2[0],
          cs * b1[1] + ss * b2[1],
          cs * b1[2] + ss * b2[2],
        ];
        const pn: [number, number, number] = [
          uDir[1] * nPlane[2] - uDir[2] * nPlane[1],
          uDir[2] * nPlane[0] - uDir[0] * nPlane[2],
          uDir[0] * nPlane[1] - uDir[1] * nPlane[0],
        ];
        const revolvePlane = new smlib.Plane(center, uDir, pn);
        const r0 = bigR - sink;
        const r1 = bigR + radius;
        const wire = new smlib.Wire([
          smlib.ThreePointArc([r0, -radius, 0], [r1 - radius * k, -radius * (1 - k) + sink, 0], [r1, sink, 0]),
          smlib.Line([r1, sink, 0], [r1, pad, 0]),
          smlib.Line([r1, pad, 0], [r0 - pad, pad, 0]),
          smlib.Line([r0 - pad, pad, 0], [r0 - pad, -radius, 0]),
          smlib.Line([r0 - pad, -radius, 0], [r0, -radius, 0]),
        ]);
        let cutter = wire.toSketch().on(revolvePlane).revolve(new smlib.Axis(center, nPlane), sDeg);
        // Clip the revolved cutter flush against any planar side walls at `pStart` / `pEnd`
        // so the tilted radial end of the torus never carves a notch past the inner side wall.
        const midPt: [number, number, number] = [
          (pStart[0] + pEnd[0]) * 0.5,
          (pStart[1] + pEnd[1]) * 0.5,
          (pStart[2] + pEnd[2]) * 0.5,
        ];
        const clipHalf = Math.max(radius * 12, 30);
        const clipRect = new smlib.Wire([
          smlib.Line([-clipHalf, -clipHalf, 0], [clipHalf, -clipHalf, 0]),
          smlib.Line([clipHalf, -clipHalf, 0], [clipHalf, clipHalf, 0]),
          smlib.Line([clipHalf, clipHalf, 0], [-clipHalf, clipHalf, 0]),
          smlib.Line([-clipHalf, clipHalf, 0], [-clipHalf, -clipHalf, 0]),
        ]);
        const curFaces = [...cur.faces()];
        for (const ep of [pStart, pEnd]) {
          const outDx = ep[0] - midPt[0];
          const outDy = ep[1] - midPt[1];
          const outDz = ep[2] - midPt[2];
          const outLen = Math.hypot(outDx, outDy, outDz) || 1;
          const ox = outDx / outLen, oy = outDy / outLen, oz = outDz / outLen;
          const wall = curFaces.find((f) => {
            if (!f.isPlanar) return false;
            const fn = f.normalAt();
            if (Math.abs(fn.x * nPlane[0] + fn.y * nPlane[1] + fn.z * nPlane[2]) > 0.1) return false;
            if (Math.abs(fn.x * ox + fn.y * oy + fn.z * oz) < 0.7) return false;
            const fc = f.center();
            const pd = Math.abs((ep[0] - fc.x) * fn.x + (ep[1] - fc.y) * fn.y + (ep[2] - fc.z) * fn.z);
            return pd < 0.1;
          });
          if (wall) {
            const fn = wall.normalAt();
            const sign = fn.x * ox + fn.y * oy + fn.z * oz > 0 ? 1 : -1;
            const cn: [number, number, number] = [fn.x * sign, fn.y * sign, fn.z * sign];
            const cref: [number, number, number] = Math.abs(cn[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
            const cuX = cn[1] * cref[2] - cn[2] * cref[1];
            const cuY = cn[2] * cref[0] - cn[0] * cref[2];
            const cuZ = cn[0] * cref[1] - cn[1] * cref[0];
            const cuLen = Math.hypot(cuX, cuY, cuZ) || 1;
            const cPl = new smlib.Plane(ep, [cuX / cuLen, cuY / cuLen, cuZ / cuLen], cn);
            const wallClip = clipRect.toSketch().on(cPl).extrude(clipHalf);
            try {
              cutter = cutter.cut(wallClip);
            } catch {
              // keep unclipped if wall clip fails
            }
          }
        }
        const next = cur.cut(cutter);
        if (!next.isValid() || [...next.solids()].length !== baseSolids || !(next.volume < cur.volume - 1e-4)) {
          return null;
        }
        cur = next;
        continue;
      }
      const exitsToOpenAir = (ang: number): boolean => {
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const radX = ca * b1[0] + sa * b2[0];
        const radY = ca * b1[1] + sa * b2[1];
        const radZ = ca * b1[2] + sa * b2[2];
        const rProbe = bigR - radius * 0.5;
        return [0.25, 0.5, 0.85].every((frac) => {
          const h = -radius * frac;
          return (
            clsOf(solid, [
              center[0] + radX * rProbe + nPlane[0] * h,
              center[1] + radY * rProbe + nPlane[1] * h,
              center[2] + radZ * rProbe + nPlane[2] * h,
            ]) === 'outside'
          );
        });
      };
      const maxPad = Math.min(0.25, Math.atan2(radius * 1.5, bigR));
      const startPad = exitsToOpenAir(angStart - 0.02) ? maxPad : 0;
      const endPad = exitsToOpenAir(angEnd + 0.02) ? maxPad : 0;
      const buildCutter = (rStart: number, rEnd: number): SmlibPart | null => {
        const sDeg = (rEnd - rStart) * (180 / Math.PI);
        if (!(sDeg > 0.01) || sDeg >= 359.9) return null;
        const cs = Math.cos(rStart);
        const ss = Math.sin(rStart);
        const uDir: [number, number, number] = [
          cs * b1[0] + ss * b2[0],
          cs * b1[1] + ss * b2[1],
          cs * b1[2] + ss * b2[2],
        ];
        // planeN = uDir x nPlane so local Y = nPlane and right-handed revolve around nPlane advances revStart -> angEnd.
        const pn: [number, number, number] = [
          uDir[1] * nPlane[2] - uDir[2] * nPlane[1],
          uDir[2] * nPlane[0] - uDir[0] * nPlane[2],
          uDir[0] * nPlane[1] - uDir[1] * nPlane[0],
        ];
        const revolvePlane = new smlib.Plane(center, uDir, pn);
        const cx = bigR - radius;
        const cy = -radius;
        const aStart: [number, number, number] = [cx + rArc, cy, 0];
        const aMid: [number, number, number] = [
          cx + rArc * Math.SQRT1_2,
          cy + rArc * Math.SQRT1_2,
          0,
        ];
        const aEnd: [number, number, number] = [cx, cy + rArc, 0];
        const wire = new smlib.Wire([
          smlib.Line([cx, eps, 0], [bigR + eps, eps, 0]),
          smlib.Line([bigR + eps, eps, 0], [bigR + eps, cy, 0]),
          smlib.Line([bigR + eps, cy, 0], aStart),
          smlib.ThreePointArc(aStart, aMid, aEnd),
          smlib.Line(aEnd, [cx, eps, 0]),
        ]);
        const prof = wire.toSketch().on(revolvePlane);
        return prof.revolve(new smlib.Axis(center, nPlane), sDeg);
      };
      const isGoodCut = (cand: SmlibPart): boolean => {
        if (
          !cand.isValid() ||
          (inputStrict && !cand.isValid({ strict: true })) ||
          [...cand.solids()].length !== baseSolids ||
          !Number.isFinite(cand.volume) ||
          !(cand.volume < cur.volume - 1e-4)
        ) {
          return false;
        }
        const b0 = cur.bbox();
        const b1Box = cand.bbox();
        return !(
          b1Box.min.x < b0.min.x - 0.05 ||
          b1Box.max.x > b0.max.x + 0.05 ||
          b1Box.min.y < b0.min.y - 0.05 ||
          b1Box.max.y > b0.max.y + 0.05 ||
          b1Box.min.z < b0.min.z - 0.05 ||
          b1Box.max.z > b0.max.z + 0.05
        );
      };
      const tryCutWith = (rStart: number, rEnd: number): SmlibPart | null => {
        const cutter = buildCutter(rStart, rEnd);
        if (!cutter) return null;
        try {
          const cand = cur.cut(cutter);
          if (isGoodCut(cand)) return cand;
        } catch {
          // Fall through to cutFlush fallback below.
        }
        if (cutOp) {
          try {
            const cand = cutOp(cur, cutter);
            if (isGoodCut(cand)) return cand;
          } catch {
            // Fall through to angular cap retry.
          }
        }
        return null;
      };
      const revStart = angStart - startPad;
      const revEnd = angEnd + endPad;
      let next = tryCutWith(revStart, revEnd);
      if (!next && (startPad === 0 || endPad === 0)) {
        const capNudge = 1e-3;
        const nudges: [number, number][] = [
          [startPad === 0 ? revStart - capNudge : revStart, endPad === 0 ? revEnd + capNudge : revEnd],
          [startPad === 0 ? revStart + capNudge : revStart, endPad === 0 ? revEnd - capNudge : revEnd],
        ];
        for (const [rs, re] of nudges) {
          next = tryCutWith(rs, re);
          if (next) break;
        }
      }
      if (!next) return null;
      cur = next;
    }
    const merged = mergeSmoothSplits(cur, undefined, 1e-4);
    if (merged.isValid() && (!inputStrict || merged.isValid({ strict: true }))) {
      return merged;
    }
    return cur;
  } catch {
    return null;
  }
}

function tryConcaveLinearFillet(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  radius: number,
): SmlibPart | null {
  if (selected.length === 0 || !(radius > 1e-4)) return null;
  let current = solid;
  for (let idx = 0; idx < selected.length; idx += 1) {
    const orig = selected[idx]!;
    // Build each concave fillet wedge against the original solid's exact untouched edge
    // geometry (so earlier wedges shortening an adjacent meeting edge never drop it) and
    // fuse into the running result.
    const next =
      tryConcaveArcPlaneFillet(smlib, solid, [orig], radius, current) ??
      tryConcavePlanePlaneFillet(smlib, solid, [orig], radius, current) ??
      (() => {
        const edge =
          idx === 0
            ? orig
            : [...current.edges()].find(
                (cand) =>
                  cand.geomType === orig.geomType &&
                  cand.center().distanceTo(orig.center()) < 1e-2 &&
                  Math.abs(cand.length - orig.length) < 1e-2,
              );
        if (!edge) return null;
        return (
          tryConcaveCylinderPlaneFillet(smlib, current, [edge], radius) ??
          tryConcaveCylinderCylinderFillet(smlib, current, [edge], radius)
        );
      })();
    if (!next) return null;
    current = next;
  }
  return current;
}

/**
 * Exact concave fillet along a circular-arc edge where a cylindrical face meets a
 * perpendicular planar face (e.g. a divider wall meeting a curved scoop cylinder):
 * sweeps the exact quarter-round concave wedge along the arc edge and fuses it.
 */
function tryConcaveArcPlaneFillet(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  radius: number,
  fuseInto: SmlibPart = solid,
): SmlibPart | null {
  if (selected.length !== 1 || !(radius > 1e-4)) return null;
  const edge = selected[0]!;
  if (edge.geomType === 'line' || !(edge.length > 1e-4)) return null;
  const faces = [...edge.faces()];
  if (faces.length !== 2) return null;
  const planeFace = faces.find((f) => f.isPlanar);
  const cylFace = faces.find((f) => !f.isPlanar);
  if (!planeFace || !cylFace) return null;

  const p0 = edge.start;
  const mid = edge.pointAt(0.5);
  const nP = planeFace.normalAt(mid);
  const nC0 = cylFace.normalAt(p0);
  // Require perpendicular plane and cylinder (90-degree concave corner)
  const dotNC = nP.x * nC0.x + nP.y * nC0.y + nP.z * nC0.z;
  if (Math.abs(dotNC) > 0.05) return null;

  // Check concavity: at a true 90° concave corner, the diagonal mid + (nP + nC) * d lies
  // outside the solid in open air, while stepping along either wall (+nP - nC or -nP + nC)
  // enters solid material. (On a convex corner, all three points lie outside.)
  const nCMid = cylFace.normalAt(mid);
  const probeD = Math.min(0.1, radius * 0.2);
  try {
    const clsOf = (pt: [number, number, number]) => {
      const c = solid.classify(pt);
      return Array.isArray(c) ? c[0] : c;
    };
    const diag = clsOf([
      mid.x + (nP.x + nCMid.x) * probeD,
      mid.y + (nP.y + nCMid.y) * probeD,
      mid.z + (nP.z + nCMid.z) * probeD,
    ]);
    const wallP = clsOf([
      mid.x + (nP.x - nCMid.x) * probeD,
      mid.y + (nP.y - nCMid.y) * probeD,
      mid.z + (nP.z - nCMid.z) * probeD,
    ]);
    const wallC = clsOf([
      mid.x + (-nP.x + nCMid.x) * probeD,
      mid.y + (-nP.y + nCMid.y) * probeD,
      mid.z + (-nP.z + nCMid.z) * probeD,
    ]);
    if (diag !== 'outside' || wallP !== 'inside' || wallC !== 'inside') return null;
  } catch {
    return null;
  }

  // Build exact concave quarter-round profile at p0 in the plane spanned by (nP, nC0)
  const t0 = edge.tangentAt(0);
  const tLen = Math.hypot(t0.x, t0.y, t0.z);
  if (tLen < 1e-6) return null;
  const tUnit: [number, number, number] = [t0.x / tLen, t0.y / tLen, t0.z / tLen];
  // Construct orthonormal (uAxis = nP, vAxis = cross(tUnit, uAxis)) so the plane normal is tUnit
  const uAxis: [number, number, number] = [nP.x, nP.y, nP.z];
  const vRaw: [number, number, number] = [
    tUnit[1] * uAxis[2] - tUnit[2] * uAxis[1],
    tUnit[2] * uAxis[0] - tUnit[0] * uAxis[2],
    tUnit[0] * uAxis[1] - tUnit[1] * uAxis[0],
  ];
  const vLen = Math.hypot(vRaw[0], vRaw[1], vRaw[2]);
  if (vLen < 1e-6) return null;
  const vAxis: [number, number, number] = [vRaw[0] / vLen, vRaw[1] / vLen, vRaw[2] / vLen];
  const vSign = vAxis[0] * nC0.x + vAxis[1] * nC0.y + vAxis[2] * nC0.z >= 0 ? 1 : -1;

  const eps = Math.min(0.01, radius * 0.01);
  const r = radius;
  const s = vSign;
  const k = 1 - Math.SQRT1_2; // 1 - cos(45°)
  const profilePlane = new smlib.Plane([p0.x, p0.y, p0.z], uAxis, tUnit);
  try {
    const w = new smlib.Wire([
      smlib.Line([-eps, -eps * s, 0], [r, -eps * s, 0]),
      smlib.Line([r, -eps * s, 0], [r, 0, 0]),
      smlib.ThreePointArc([r, 0, 0], [r * k, r * k * s, 0], [0, r * s, 0]),
      smlib.Line([0, r * s, 0], [-eps, r * s, 0]),
      smlib.Line([-eps, r * s, 0], [-eps, -eps * s, 0]),
    ]);
    const prof = w.toSketch().on(profilePlane);
    const swept = smlib.sweep(prof, edge);
    const fused = fuseInto.fuse(swept);
    if (!fused.isValid() || !(fused.volume > fuseInto.volume + 1e-6)) return null;
    const b0 = fuseInto.bbox();
    const b1 = fused.bbox();
    if (
      b1.min.x < b0.min.x - 0.05 ||
      b1.max.x > b0.max.x + 0.05 ||
      b1.min.y < b0.min.y - 0.05 ||
      b1.max.y > b0.max.y + 0.05 ||
      b1.min.z < b0.min.z - 0.05 ||
      b1.max.z > b0.max.z + 0.05
    ) {
      return null;
    }
    return fused;
  } catch {
    return null;
  }
  return null;
}

function tryConcaveCylinderPlaneFillet(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  radius: number,
): SmlibPart | null {
  if (selected.length === 0 || !(radius > 1e-4)) return null;
  let current = solid;
  for (let idx = 0; idx < selected.length; idx += 1) {
    const edge = idx === 0
      ? selected[0]
      : [...current.edges()].find((cand) => cand.center().distanceTo(selected[idx].center()) < 1e-2 && Math.abs(cand.length - selected[idx].length) < 1e-2);
    if (!edge || edge.geomType !== 'line' || !(edge.length > 1e-4)) return null;
    const faces = [...edge.faces()];
    if (faces.length !== 2) return null;
    const faceP = faces.find((f) => f.isPlanar);
    const faceC = faces.find((f) => f.geomType === 'cylinder');
    if (!faceP || !faceC) return null;

    let rCyl: number;
    let axO: { x: number; y: number; z: number };
    let axD: { x: number; y: number; z: number };
    try {
      rCyl = faceC.radius;
      const ax = faceC.axis;
      axO = ax.origin;
      const alen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
      if (!(rCyl > 1e-5) || alen < 1e-9) return null;
      axD = { x: ax.direction.x / alen, y: ax.direction.y / alen, z: ax.direction.z / alen };
    } catch {
      return null;
    }

    const verts = edge.vertices();
    if (verts.length < 2) return null;
    const pStart = verts[0];
    const pEnd = verts[verts.length - 1];
    const len = Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y, pEnd.z - pStart.z);
    if (!(len > 1e-4)) return null;
    const eDir = {
      x: (pEnd.x - pStart.x) / len,
      y: (pEnd.y - pStart.y) / len,
      z: (pEnd.z - pStart.z) / len,
    };
    if (Math.abs(eDir.x * axD.x + eDir.y * axD.y + eDir.z * axD.z) < 0.999) return null;

    const mid = edge.center();
    const ipC = faceC.interiorPoint();
    const nCInt = faceC.normalAt(ipC);
    const dpInt = {
      x: ipC.x - axO.x - ((ipC.x - axO.x) * axD.x + (ipC.y - axO.y) * axD.y + (ipC.z - axO.z) * axD.z) * axD.x,
      y: ipC.y - axO.y - ((ipC.x - axO.x) * axD.x + (ipC.y - axO.y) * axD.y + (ipC.z - axO.z) * axD.z) * axD.y,
      z: ipC.z - axO.z - ((ipC.x - axO.x) * axD.x + (ipC.y - axO.y) * axD.y + (ipC.z - axO.z) * axD.z) * axD.z,
    };
    const dpDotN = dpInt.x * nCInt.x + dpInt.y * nCInt.y + dpInt.z * nCInt.z;
    if (Math.abs(dpDotN) < 1e-6) return null;
    const cylSign = dpDotN > 0 ? 1 : -1; // +1 = convex outer cylinder, -1 = concave inner cylinder
    const targetR = rCyl + cylSign * radius;
    if (!(targetR > 1e-3)) return null;

    const nP = faceP.normalAt(mid);
    const ux0 = eDir.y * nP.z - eDir.z * nP.y;
    const uy0 = eDir.z * nP.x - eDir.x * nP.z;
    const uz0 = eDir.x * nP.y - eDir.y * nP.x;
    const ul0 = Math.hypot(ux0, uy0, uz0);
    if (ul0 < 1e-6) return null;
    const candPos = { x: ux0 / ul0, y: uy0 / ul0, z: uz0 / ul0 };
    const probeDist = Math.min(0.25, rCyl * 0.1);
    const dPos = faceP.distanceTo([mid.x + candPos.x * probeDist, mid.y + candPos.y * probeDist, mid.z + candPos.z * probeDist]);
    const dNeg = faceP.distanceTo([mid.x - candPos.x * probeDist, mid.y - candPos.y * probeDist, mid.z - candPos.z * probeDist]);
    const uSign = dPos <= dNeg ? 1 : -1;
    const uDir = { x: candPos.x * uSign, y: candPos.y * uSign, z: candPos.z * uSign };

    const Q = {
      x: pStart.x + nP.x * radius,
      y: pStart.y + nP.y * radius,
      z: pStart.z + nP.z * radius,
    };
    const qAxProj = (Q.x - axO.x) * axD.x + (Q.y - axO.y) * axD.y + (Q.z - axO.z) * axD.z;
    const q0 = {
      x: Q.x - axO.x - qAxProj * axD.x,
      y: Q.y - axO.y - qAxProj * axD.y,
      z: Q.z - axO.z - qAxProj * axD.z,
    };
    const lAxProj = uDir.x * axD.x + uDir.y * axD.y + uDir.z * axD.z;
    const l0 = {
      x: uDir.x - lAxProj * axD.x,
      y: uDir.y - lAxProj * axD.y,
      z: uDir.z - lAxProj * axD.z,
    };
    const a = l0.x * l0.x + l0.y * l0.y + l0.z * l0.z;
    const b = q0.x * l0.x + q0.y * l0.y + q0.z * l0.z;
    const cCoef = q0.x * q0.x + q0.y * q0.y + q0.z * q0.z - targetR * targetR;
    const disc = b * b - a * cCoef;
    if (!(a > 1e-8) || disc < 0) return null;

    const sqrtD = Math.sqrt(disc);
    const sCandidates = [(-b - sqrtD) / a, (-b + sqrtD) / a].filter((v) => v > 1e-4).sort((x, y) => x - y);
    let C: { x: number; y: number; z: number } | null = null;
    let s = 0;
    for (const sc of sCandidates) {
      const candC = { x: Q.x + uDir.x * sc, y: Q.y + uDir.y * sc, z: Q.z + uDir.z * sc };
      if (!current.contains([candC.x + eDir.x * (len * 0.5), candC.y + eDir.y * (len * 0.5), candC.z + eDir.z * (len * 0.5)])) {
        C = candC;
        s = sc;
        break;
      }
    }
    if (!C) return null;

    let tp: [number, number, number] = [C.x - nP.x * radius, C.y - nP.y * radius, C.z - nP.z * radius];
    let pinnedToEdge = false;
    const tpMid: [number, number, number] = [
      tp[0] + eDir.x * (len * 0.5),
      tp[1] + eDir.y * (len * 0.5),
      tp[2] + eDir.z * (len * 0.5),
    ];
    if (faceP.distanceTo(tpMid) > 0.05) {
      // Shelf boundary reached: pin the arc endpoint at the outer shelf edge and keep
      // growing the circle tangent to the cylinder so larger radii flatten smoothly.
      let lo = 0;
      let hi = s;
      for (let iter = 0; iter < 20; iter += 1) {
        const m = 0.5 * (lo + hi);
        const d = faceP.distanceTo([mid.x + uDir.x * m, mid.y + uDir.y * m, mid.z + uDir.z * m]);
        if (d <= 0.02) lo = m;
        else hi = m;
      }
      if (!(lo > 0.1)) return null;
      tp = [pStart.x + uDir.x * lo, pStart.y + uDir.y * lo, pStart.z + uDir.z * lo];
      const tpAxProj = (tp[0] - axO.x) * axD.x + (tp[1] - axO.y) * axD.y + (tp[2] - axO.z) * axD.z;
      const axAtStart = {
        x: axO.x + tpAxProj * axD.x,
        y: axO.y + tpAxProj * axD.y,
        z: axO.z + tpAxProj * axD.z,
      };
      const dx = tp[0] - axAtStart.x;
      const dy = tp[1] - axAtStart.y;
      const dz = tp[2] - axAtStart.z;
      const L = Math.hypot(dx, dy, dz);
      if (!(L > rCyl + 1e-3)) return null;
      const uAx = { x: dx / L, y: dy / L, z: dz / L };
      const pRaw = {
        x: eDir.y * uAx.z - eDir.z * uAx.y,
        y: eDir.z * uAx.x - eDir.x * uAx.z,
        z: eDir.x * uAx.y - eDir.y * uAx.x,
      };
      const pSign = pRaw.x * nP.x + pRaw.y * nP.y + pRaw.z * nP.z >= 0 ? 1 : -1;
      const pAx = { x: pRaw.x * pSign, y: pRaw.y * pSign, z: pRaw.z * pSign };
      const dAlong = (targetR * targetR - radius * radius + L * L) / (2 * L);
      const hSq = targetR * targetR - dAlong * dAlong;
      if (!(hSq > 1e-8)) return null;
      const hPerp = Math.sqrt(hSq);
      C = {
        x: axAtStart.x + uAx.x * dAlong + pAx.x * hPerp,
        y: axAtStart.y + uAx.y * dAlong + pAx.y * hPerp,
        z: axAtStart.z + uAx.z * dAlong + pAx.z * hPerp,
      };
      if (current.contains([C.x + eDir.x * (len * 0.5), C.y + eDir.y * (len * 0.5), C.z + eDir.z * (len * 0.5)])) {
        return null;
      }
      pinnedToEdge = true;
    }

    const cAxProj = (C.x - axO.x) * axD.x + (C.y - axO.y) * axD.y + (C.z - axO.z) * axD.z;
    const radVec = {
      x: C.x - axO.x - cAxProj * axD.x,
      y: C.y - axO.y - cAxProj * axD.y,
      z: C.z - axO.z - cAxProj * axD.z,
    };
    const radLen = Math.hypot(radVec.x, radVec.y, radVec.z);
    if (radLen < 1e-8) return null;
    const rUnit = { x: radVec.x / radLen, y: radVec.y / radLen, z: radVec.z / radLen };
    const tc: [number, number, number] = [
      C.x - cylSign * rUnit.x * radius,
      C.y - cylSign * rUnit.y * radius,
      C.z - cylSign * rUnit.z * radius,
    ];
    if (
      faceC.distanceTo([
        tc[0] + eDir.x * (len * 0.5),
        tc[1] + eDir.y * (len * 0.5),
        tc[2] + eDir.z * (len * 0.5),
      ]) > 0.05
    ) {
      return null;
    }
    const v1 = { x: (tp[0] - C.x) / radius, y: (tp[1] - C.y) / radius, z: (tp[2] - C.z) / radius };
    const v2 = { x: (tc[0] - C.x) / radius, y: (tc[1] - C.y) / radius, z: (tc[2] - C.z) / radius };
    const mDirRaw = { x: v1.x + v2.x, y: v1.y + v2.y, z: v1.z + v2.z };
    const mLen = Math.hypot(mDirRaw.x, mDirRaw.y, mDirRaw.z);
    if (mLen < 1e-6) return null;
    const mf: [number, number, number] = [
      C.x + (mDirRaw.x / mLen) * radius,
      C.y + (mDirRaw.y / mLen) * radius,
      C.z + (mDirRaw.z / mLen) * radius,
    ];

    const sink = Math.min(0.5, rCyl * 0.1, s * 0.25);
    let tpBase: [number, number, number] = [tp[0] - nP.x * sink, tp[1] - nP.y * sink, tp[2] - nP.z * sink];
    if (
      pinnedToEdge &&
      !current.contains([
        tpBase[0] + eDir.x * (len * 0.5),
        tpBase[1] + eDir.y * (len * 0.5),
        tpBase[2] + eDir.z * (len * 0.5),
      ])
    ) {
      tpBase = [
        tp[0] - nP.x * sink - uDir.x * sink,
        tp[1] - nP.y * sink - uDir.y * sink,
        tp[2] - nP.z * sink - uDir.z * sink,
      ];
    }
    // Choose an interior point strictly inside solid near the corner edge.
    const edgeRadProj = (pStart.x - axO.x) * axD.x + (pStart.y - axO.y) * axD.y + (pStart.z - axO.z) * axD.z;
    const edgeRad = {
      x: pStart.x - axO.x - edgeRadProj * axD.x,
      y: pStart.y - axO.y - edgeRadProj * axD.y,
      z: pStart.z - axO.z - edgeRadProj * axD.z,
    };
    const erl = Math.hypot(edgeRad.x, edgeRad.y, edgeRad.z) || 1;
    const innerPt: [number, number, number] = [
      pStart.x - nP.x * sink - cylSign * (edgeRad.x / erl) * sink,
      pStart.y - nP.y * sink - cylSign * (edgeRad.y / erl) * sink,
      pStart.z - nP.z * sink - cylSign * (edgeRad.z / erl) * sink,
    ];
    if (!current.contains([innerPt[0] + eDir.x * (len * 0.5), innerPt[1] + eDir.y * (len * 0.5), innerPt[2] + eDir.z * (len * 0.5)])) {
      return null;
    }

    try {
      const wire = new smlib.Wire([
        smlib.Line(innerPt, tpBase),
        smlib.Line(tpBase, tp),
        smlib.ThreePointArc(tp, mf, tc),
        smlib.Line(tc, innerPt),
      ]);
      const wedge = wire.toSketch().extrude(len, { direction: [eDir.x, eDir.y, eDir.z] });
      const wb = wedge.bbox();
      const focus = expandFocusBox(
        { min: [wb.min.x, wb.min.y, wb.min.z], max: [wb.max.x, wb.max.y, wb.max.z] },
        1,
      );
      const fused = mergeSmoothSplits(current.fuse(wedge), focus);
      if (!fused.isValid() || !(fused.volume > current.volume)) return null;
      current = fused;
    } catch {
      return null;
    }
  }
  return current;
}

function tryConcaveCylinderCylinderFillet(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  radius: number,
): SmlibPart | null {
  if (selected.length === 0 || !(radius > 1e-4)) return null;
  let current = solid;
  for (let idx = 0; idx < selected.length; idx += 1) {
    const edge = idx === 0
      ? selected[0]
      : [...current.edges()].find(
          (cand) =>
            cand.center().distanceTo(selected[idx].center()) < 1e-2 &&
            Math.abs(cand.length - selected[idx].length) < 1e-2,
        );
    if (!edge || edge.geomType !== 'line' || !(edge.length > 1e-4)) return null;
    const faces = [...edge.faces()];
    if (faces.length !== 2 || faces[0].geomType !== 'cylinder' || faces[1].geomType !== 'cylinder') return null;

    const verts = edge.vertices();
    if (verts.length < 2) return null;
    const pStart = verts[0];
    const pEnd = verts[verts.length - 1];
    const len = Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y, pEnd.z - pStart.z);
    if (!(len > 1e-4)) return null;
    const eDir = {
      x: (pEnd.x - pStart.x) / len,
      y: (pEnd.y - pStart.y) / len,
      z: (pEnd.z - pStart.z) / len,
    };

    const readCyl = (fc: Face) => {
      try {
        const r = fc.radius;
        const ax = fc.axis;
        const alen = Math.hypot(ax.direction.x, ax.direction.y, ax.direction.z);
        if (!(r > 1e-5) || alen < 1e-9) return null;
        const axD = { x: ax.direction.x / alen, y: ax.direction.y / alen, z: ax.direction.z / alen };
        if (Math.abs(eDir.x * axD.x + eDir.y * axD.y + eDir.z * axD.z) < 0.999) return null;
        const ip = fc.interiorPoint();
        const nInt = fc.normalAt(ip);
        const proj = (ip.x - ax.origin.x) * eDir.x + (ip.y - ax.origin.y) * eDir.y + (ip.z - ax.origin.z) * eDir.z;
        const rad = {
          x: ip.x - ax.origin.x - proj * eDir.x,
          y: ip.y - ax.origin.y - proj * eDir.y,
          z: ip.z - ax.origin.z - proj * eDir.z,
        };
        const dot = rad.x * nInt.x + rad.y * nInt.y + rad.z * nInt.z;
        if (Math.abs(dot) < 1e-6) return null;
        const sign = dot > 0 ? 1 : -1;
        // Project cylinder axis onto the cross-section plane through pStart.
        const pProj = (pStart.x - ax.origin.x) * eDir.x + (pStart.y - ax.origin.y) * eDir.y + (pStart.z - ax.origin.z) * eDir.z;
        const A = {
          x: ax.origin.x + pProj * eDir.x,
          y: ax.origin.y + pProj * eDir.y,
          z: ax.origin.z + pProj * eDir.z,
        };
        const targetR = r + sign * radius;
        if (!(targetR > 1e-3)) return null;
        return { fc, r, sign, A, targetR };
      } catch {
        return null;
      }
    };

    const c1 = readCyl(faces[0]);
    const c2 = readCyl(faces[1]);
    if (!c1 || !c2) return null;

    const dx = c2.A.x - c1.A.x;
    const dy = c2.A.y - c1.A.y;
    const dz = c2.A.z - c1.A.z;
    const D = Math.hypot(dx, dy, dz);
    if (!(D > 1e-5)) return null;
    const u = { x: dx / D, y: dy / D, z: dz / D };
    const v = {
      x: eDir.y * u.z - eDir.z * u.y,
      y: eDir.z * u.x - eDir.x * u.z,
      z: eDir.x * u.y - eDir.y * u.x,
    };
    const a = (c1.targetR * c1.targetR - c2.targetR * c2.targetR + D * D) / (2 * D);
    const hSq = c1.targetR * c1.targetR - a * a;
    if (!(hSq > 1e-8)) return null;
    const h = Math.sqrt(hSq);

    const candA = { x: c1.A.x + a * u.x + h * v.x, y: c1.A.y + a * u.y + h * v.y, z: c1.A.z + a * u.z + h * v.z };
    const candB = { x: c1.A.x + a * u.x - h * v.x, y: c1.A.y + a * u.y - h * v.y, z: c1.A.z + a * u.z - h * v.z };
    const cands = [candA, candB].sort(
      (p, q) =>
        Math.hypot(p.x - pStart.x, p.y - pStart.y, p.z - pStart.z) -
        Math.hypot(q.x - pStart.x, q.y - pStart.y, q.z - pStart.z),
    );
    const C = cands.find(
      (cand) =>
        !current.contains([cand.x + eDir.x * (len * 0.5), cand.y + eDir.y * (len * 0.5), cand.z + eDir.z * (len * 0.5)]),
    );
    if (!C) return null;

    const unitFrom = (from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }) => {
      const vx = to.x - from.x;
      const vy = to.y - from.y;
      const vz = to.z - from.z;
      const l = Math.hypot(vx, vy, vz) || 1;
      return { x: vx / l, y: vy / l, z: vz / l };
    };
    const r1U = unitFrom(c1.A, C);
    const r2U = unitFrom(c2.A, C);
    const t1: [number, number, number] = [
      C.x - c1.sign * r1U.x * radius,
      C.y - c1.sign * r1U.y * radius,
      C.z - c1.sign * r1U.z * radius,
    ];
    const t2: [number, number, number] = [
      C.x - c2.sign * r2U.x * radius,
      C.y - c2.sign * r2U.y * radius,
      C.z - c2.sign * r2U.z * radius,
    ];
    if (
      c1.fc.distanceTo([t1[0] + eDir.x * (len * 0.5), t1[1] + eDir.y * (len * 0.5), t1[2] + eDir.z * (len * 0.5)]) > 0.05 ||
      c2.fc.distanceTo([t2[0] + eDir.x * (len * 0.5), t2[1] + eDir.y * (len * 0.5), t2[2] + eDir.z * (len * 0.5)]) > 0.05
    ) {
      return null;
    }

    const v1 = { x: (t1[0] - C.x) / radius, y: (t1[1] - C.y) / radius, z: (t1[2] - C.z) / radius };
    const v2 = { x: (t2[0] - C.x) / radius, y: (t2[1] - C.y) / radius, z: (t2[2] - C.z) / radius };
    const mRaw = { x: v1.x + v2.x, y: v1.y + v2.y, z: v1.z + v2.z };
    const mLen = Math.hypot(mRaw.x, mRaw.y, mRaw.z);
    if (mLen < 1e-6) return null;
    const mf: [number, number, number] = [
      C.x + (mRaw.x / mLen) * radius,
      C.y + (mRaw.y / mLen) * radius,
      C.z + (mRaw.z / mLen) * radius,
    ];

    const sink = Math.min(0.35, c1.r * 0.15, c2.r * 0.15, radius * 0.15);
    const e1U = unitFrom(c1.A, pStart);
    const e2U = unitFrom(c2.A, pStart);
    const innerPt: [number, number, number] = [
      pStart.x - (c1.sign * e1U.x + c2.sign * e2U.x) * sink,
      pStart.y - (c1.sign * e1U.y + c2.sign * e2U.y) * sink,
      pStart.z - (c1.sign * e1U.z + c2.sign * e2U.z) * sink,
    ];
    if (
      !current.contains([
        innerPt[0] + eDir.x * (len * 0.5),
        innerPt[1] + eDir.y * (len * 0.5),
        innerPt[2] + eDir.z * (len * 0.5),
      ])
    ) {
      return null;
    }

    try {
      const wire = new smlib.Wire([
        smlib.Line(innerPt, t1),
        smlib.ThreePointArc(t1, mf, t2),
        smlib.Line(t2, innerPt),
      ]);
      const wedge = wire.toSketch().extrude(len, { direction: [eDir.x, eDir.y, eDir.z] });
      const wb = wedge.bbox();
      const focus = expandFocusBox(
        { min: [wb.min.x, wb.min.y, wb.min.z], max: [wb.max.x, wb.max.y, wb.max.z] },
        1,
      );
      const fused = mergeSmoothSplits(current.fuse(wedge), focus);
      if (!fused.isValid() || !(fused.volume > current.volume)) return null;
      current = fused;
    } catch {
      return null;
    }
  }
  return current;
}

function inwardFaceTangent(
  face: Face,
  mid: { x: number; y: number; z: number },
  eDir: { x: number; y: number; z: number },
  normal: { x: number; y: number; z: number },
  probeDist: number,
): { x: number; y: number; z: number } | null {
  const ux0 = eDir.y * normal.z - eDir.z * normal.y;
  const uy0 = eDir.z * normal.x - eDir.x * normal.z;
  const uz0 = eDir.x * normal.y - eDir.y * normal.x;
  const ul0 = Math.hypot(ux0, uy0, uz0);
  if (ul0 < 1e-6) return null;
  const cand = { x: ux0 / ul0, y: uy0 / ul0, z: uz0 / ul0 };
  const dPos = face.distanceTo([mid.x + cand.x * probeDist, mid.y + cand.y * probeDist, mid.z + cand.z * probeDist]);
  const dNeg = face.distanceTo([mid.x - cand.x * probeDist, mid.y - cand.y * probeDist, mid.z - cand.z * probeDist]);
  const sign = dPos <= dNeg ? 1 : -1;
  return { x: cand.x * sign, y: cand.y * sign, z: cand.z * sign };
}

function tryConcavePlanePlaneFillet(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  radius: number,
  fuseInto: SmlibPart = solid,
): SmlibPart | null {
  if (selected.length === 0 || !(radius > 1e-4)) return null;
  let current = fuseInto;
  for (let idx = 0; idx < selected.length; idx += 1) {
    const edge =
      idx === 0
        ? selected[0]
        : [...current.edges()].find(
            (cand) =>
              cand.center().distanceTo(selected[idx].center()) < 1e-2 &&
              Math.abs(cand.length - selected[idx].length) < 1e-2,
          );
    if (!edge || edge.geomType !== 'line' || !(edge.length > 1e-4)) return null;
    const faces = [...edge.faces()];
    if (faces.length !== 2 || !faces[0].isPlanar || !faces[1].isPlanar) return null;
    const [f1, f2] = faces;

    const verts = edge.vertices();
    if (verts.length < 2) return null;
    const pStart = verts[0];
    const pEnd = verts[verts.length - 1];
    const len = Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y, pEnd.z - pStart.z);
    if (!(len > 1e-4)) return null;
    const eDir = {
      x: (pEnd.x - pStart.x) / len,
      y: (pEnd.y - pStart.y) / len,
      z: (pEnd.z - pStart.z) / len,
    };
    const mid = edge.center();
    const n1 = f1.normalAt(mid);
    const n2 = f2.normalAt(mid);
    const probeDist = Math.min(0.25, radius * 0.1);
    const u1 = inwardFaceTangent(f1, mid, eDir, n1, probeDist);
    const u2 = inwardFaceTangent(f2, mid, eDir, n2, probeDist);
    if (!u1 || !u2) return null;

    // Must be a concave corner: each face lies on the outward-normal side of the other.
    if (!(u1.x * n2.x + u1.y * n2.y + u1.z * n2.z > 1e-3 && u2.x * n1.x + u2.y * n1.y + u2.z * n1.z > 1e-3)) {
      return null;
    }

    const bisRaw = { x: u1.x + u2.x, y: u1.y + u2.y, z: u1.z + u2.z };
    const bisLen = Math.hypot(bisRaw.x, bisRaw.y, bisRaw.z);
    if (bisLen < 1e-6) return null;
    const bis = { x: bisRaw.x / bisLen, y: bisRaw.y / bisLen, z: bisRaw.z / bisLen };
    const cosTheta = Math.max(-0.9999, Math.min(0.9999, u1.x * u2.x + u1.y * u2.y + u1.z * u2.z));
    const sinHalf = Math.sqrt(Math.max(1e-8, (1 - cosTheta) * 0.5));
    const cosHalf = Math.sqrt(Math.max(1e-8, (1 + cosTheta) * 0.5));
    const t = (radius * cosHalf) / sinHalf;
    if (!(t > 1e-4)) return null;

    // A concave fillet adds material between f1 and f2 — it can never extend
    // past either face's span into open air.
    const maxFaceSpan = (face: Face, dir: { x: number; y: number; z: number }): number => {
      let best = 0;
      for (const g of face.edges()) {
        for (const pt of [g.start, g.center(), g.end]) {
          const proj = (pt.x - mid.x) * dir.x + (pt.y - mid.y) * dir.y + (pt.z - mid.z) * dir.z;
          if (proj > best) best = proj;
        }
      }
      return best;
    };
    if (!(t < maxFaceSpan(f1, u1) - 1e-4 && t < maxFaceSpan(f2, u2) - 1e-4)) return null;

    const cDist = radius / sinHalf;
    const C = { x: pStart.x + bis.x * cDist, y: pStart.y + bis.y * cDist, z: pStart.z + bis.z * cDist };
    if (current.contains([C.x + eDir.x * (len * 0.5), C.y + eDir.y * (len * 0.5), C.z + eDir.z * (len * 0.5)])) {
      return null;
    }
    const t1: [number, number, number] = [pStart.x + u1.x * t, pStart.y + u1.y * t, pStart.z + u1.z * t];
    const t2: [number, number, number] = [pStart.x + u2.x * t, pStart.y + u2.y * t, pStart.z + u2.z * t];
    if (
      f1.distanceTo([t1[0] + eDir.x * (len * 0.5), t1[1] + eDir.y * (len * 0.5), t1[2] + eDir.z * (len * 0.5)]) > 0.05 ||
      f2.distanceTo([t2[0] + eDir.x * (len * 0.5), t2[1] + eDir.y * (len * 0.5), t2[2] + eDir.z * (len * 0.5)]) > 0.05
    ) {
      return null;
    }
    const mf: [number, number, number] = [C.x - bis.x * radius, C.y - bis.y * radius, C.z - bis.z * radius];

    const sink = Math.min(0.35, radius * 0.15, t * 0.25);
    const t1Base: [number, number, number] = [t1[0] - n1.x * sink, t1[1] - n1.y * sink, t1[2] - n1.z * sink];
    const t2Base: [number, number, number] = [t2[0] - n2.x * sink, t2[1] - n2.y * sink, t2[2] - n2.z * sink];
    const innerPt: [number, number, number] = [
      pStart.x - (n1.x + n2.x) * sink,
      pStart.y - (n1.y + n2.y) * sink,
      pStart.z - (n1.z + n2.z) * sink,
    ];
    if (
      !current.contains([
        innerPt[0] + eDir.x * (len * 0.5),
        innerPt[1] + eDir.y * (len * 0.5),
        innerPt[2] + eDir.z * (len * 0.5),
      ])
    ) {
      return null;
    }

    try {
      const wire = new smlib.Wire([
        smlib.Line(innerPt, t1Base),
        smlib.Line(t1Base, t1),
        smlib.ThreePointArc(t1, mf, t2),
        smlib.Line(t2, t2Base),
        smlib.Line(t2Base, innerPt),
      ]);
      const wedge = wire.toSketch().extrude(len, { direction: [eDir.x, eDir.y, eDir.z] });
      const wb = wedge.bbox();
      const focus = expandFocusBox(
        { min: [wb.min.x, wb.min.y, wb.min.z], max: [wb.max.x, wb.max.y, wb.max.z] },
        1,
      );
      const fused = mergeSmoothSplits(current.fuse(wedge), focus);
      if (!fused.isValid() || !(fused.volume > current.volume)) return null;
      current = fused;
    } catch {
      return null;
    }
  }
  return current;
}

/**
 * Analytical conical chamfer for a convex cylinder-to-plane circular arc edge when the
 * planar chamfer distance (`dPlane`) exceeds both adjacent side edges of the arc's sector,
 * so the bevel cone extends past the local sector across the shared planar face (matching
 * Parasolid/ASM conical bevel behavior instead of SMLib's localized sector wedge with
 * artificial cliff walls).
 */
function tryConvexConicalArcChamfer(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  distance1: number,
  distance2: number,
  refFaces: Set<Face> | null,
): SmlibPart | null {
  if (selected.length === 0 || !(distance1 > 1e-4) || !(distance2 > 1e-4)) return null;
  let sharedAxisOrigin: [number, number, number] | null = null;
  let sharedOutN: [number, number, number] | null = null;
  let sharedRadius = 0;
  let sharedDCyl = 0;
  let sharedDPlane = 0;
  let anySectorOverflow = false;

  const radialDist = (
    p: { x: number; y: number; z: number },
    origin: [number, number, number],
    axisN: [number, number, number],
  ): number => {
    const dx = p.x - origin[0];
    const dy = p.y - origin[1];
    const dz = p.z - origin[2];
    const along = dx * axisN[0] + dy * axisN[1] + dz * axisN[2];
    const rx = dx - along * axisN[0];
    const ry = dy - along * axisN[1];
    const rz = dz - along * axisN[2];
    return Math.hypot(rx, ry, rz);
  };

  for (const edge of selected) {
    if (edge.geomType !== 'circle') return null;
    const faces = [...edge.faces()];
    if (faces.length !== 2) return null;
    const cylFace = faces.find((f) => f.geomType === 'cylinder');
    const planeFace = faces.find((f) => f.isPlanar);
    if (!cylFace || !planeFace) return null;

    const p0 = edge.start;
    const p2 = edge.end;
    // Closed 360° circle edges are handled directly by SMLib.
    if (Math.hypot(p2.x - p0.x, p2.y - p0.y, p2.z - p0.z) <= 1e-3) return null;
    const p1 = edge.pointAt(0.5);

    // Exact 3D circumcenter of (p0, p1, p2)
    const ax = p1.x - p0.x, ay = p1.y - p0.y, az = p1.z - p0.z;
    const bx = p2.x - p0.x, by = p2.y - p0.y, bz = p2.z - p0.z;
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    const cLen2 = cx * cx + cy * cy + cz * cz;
    if (!(cLen2 > 1e-10)) return null;
    const a2 = ax * ax + ay * ay + az * az;
    const b2 = bx * bx + by * by + bz * bz;
    const cxaX = cy * az - cz * ay, cxaY = cz * ax - cx * az, cxaZ = cx * ay - cy * ax;
    const bxcX = by * cz - bz * cy, bxcY = bz * cx - bx * cz, bxcZ = bx * cy - by * cx;
    const inv2c2 = 1 / (2 * cLen2);
    const center: [number, number, number] = [
      p0.x + (b2 * cxaX + a2 * bxcX) * inv2c2,
      p0.y + (b2 * cxaY + a2 * bxcY) * inv2c2,
      p0.z + (b2 * cxaZ + a2 * bxcZ) * inv2c2,
    ];
    const radius = Math.hypot(p0.x - center[0], p0.y - center[1], p0.z - center[2]);
    if (!(radius > 1e-3)) return null;

    const nPlaneRaw = planeFace.normalAt(p1);
    const nPlaneLen = Math.hypot(nPlaneRaw.x, nPlaneRaw.y, nPlaneRaw.z) || 1;
    const nPlane: [number, number, number] = [
      nPlaneRaw.x / nPlaneLen,
      nPlaneRaw.y / nPlaneLen,
      nPlaneRaw.z / nPlaneLen,
    ];
    const nCylRaw = cylFace.normalAt(p1);
    const nCylLen = Math.hypot(nCylRaw.x, nCylRaw.y, nCylRaw.z) || 1;
    const nCyl: [number, number, number] = [
      nCylRaw.x / nCylLen,
      nCylRaw.y / nCylLen,
      nCylRaw.z / nCylLen,
    ];
    // Cylinder must be perpendicular to plane and convex (outward normal points away from axis).
    if (Math.abs(nPlane[0] * nCyl[0] + nPlane[1] * nCyl[1] + nPlane[2] * nCyl[2]) > 1e-2) return null;
    const radDot =
      ((p1.x - center[0]) * nCyl[0] + (p1.y - center[1]) * nCyl[1] + (p1.z - center[2]) * nCyl[2]) / radius;
    if (radDot < 0.98) return null;

    // Cylinder must extend into the solid (along -nPlane) from the plane face.
    const cylCenter = cylFace.center();
    const cylSide =
      (cylCenter.x - p1.x) * nPlane[0] +
      (cylCenter.y - p1.y) * nPlane[1] +
      (cylCenter.z - p1.z) * nPlane[2];
    if (cylSide >= -1e-4) return null;

    let dCyl = distance1;
    let dPlane = distance2;
    if (refFaces && refFaces.size > 0) {
      const refIsCyl = [...refFaces].some((f) => f.equals(cylFace));
      const refIsPlane = [...refFaces].some((f) => f.equals(planeFace));
      if (refIsPlane && !refIsCyl) {
        dCyl = distance2;
        dPlane = distance1;
      }
    }
    const rIn = radius - dPlane;
    if (!(rIn > 0.2)) return null;

    // Check whether the inner chamfer circle r = rIn passes strictly past the inner ends of
    // BOTH adjacent edges on planeFace incident to p0 and p2 (sector overflow).
    const planeEdges = [...planeFace.edges()];
    const findIncident = (pt: { x: number; y: number; z: number }) =>
      planeEdges.find((cand) => {
        if (cand.equals(edge)) return false;
        const ds = Math.hypot(cand.start.x - pt.x, cand.start.y - pt.y, cand.start.z - pt.z);
        const de = Math.hypot(cand.end.x - pt.x, cand.end.y - pt.y, cand.end.z - pt.z);
        return ds < 1e-2 || de < 1e-2;
      });
    const eStart = findIncident(p0);
    const eEnd = findIncident(p2);
    if (eStart && eEnd) {
      const otherEnd = (cand: Edge, pt: { x: number; y: number; z: number }) => {
        const ds = Math.hypot(cand.start.x - pt.x, cand.start.y - pt.y, cand.start.z - pt.z);
        return ds < 1e-2 ? cand.end : cand.start;
      };
      const rStartOther = radialDist(otherEnd(eStart, p0), center, nPlane);
      const rEndOther = radialDist(otherEnd(eEnd, p2), center, nPlane);
      // Both adjacent edges must actually travel INWARD from the rim (not another coaxial arc
      // of the same circle on top of a small cylindrical boss/pin).
      const bothGoInward = rStartOther < radius - 0.5 && rEndOther < radius - 0.5;
      if (bothGoInward && rIn < Math.max(rStartOther, rEndOther) - 0.1) {
        anySectorOverflow = true;
      }
    }

    if (!sharedAxisOrigin) {
      sharedAxisOrigin = center;
      sharedOutN = nPlane;
      sharedRadius = radius;
      sharedDCyl = dCyl;
      sharedDPlane = dPlane;
    } else {
      // All edges in the batch must be coaxial with the same plane, radius, and chamfer distances.
      if (
        Math.hypot(
          center[0] - sharedAxisOrigin[0],
          center[1] - sharedAxisOrigin[1],
          center[2] - sharedAxisOrigin[2],
        ) > 0.05 ||
        Math.abs(radius - sharedRadius) > 0.05 ||
        Math.abs(dCyl - sharedDCyl) > 1e-3 ||
        Math.abs(dPlane - sharedDPlane) > 1e-3
      ) {
        return null;
      }
    }
  }

  if (!anySectorOverflow || !sharedAxisOrigin || !sharedOutN) return null;

  try {
    const rIn = sharedRadius - sharedDPlane;
    // Only extend slightly past the arc's own cylinder radius (never across unrelated outer geometry).
    const outerR = sharedRadius + 0.5;
    const hOuter = -((outerR - rIn) * (sharedDCyl / sharedDPlane));

    // Build orthonormal basis (b1, b2) perpendicular to sharedOutN, then choose the
    // revolve seam direction uDir in empty air (outside the solid) so the 360° revolve
    // seam never splits a conical face or edge on the part.
    const ref: [number, number, number] =
      Math.abs(sharedOutN[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const b1x = ref[1] * sharedOutN[2] - ref[2] * sharedOutN[1];
    const b1y = ref[2] * sharedOutN[0] - ref[0] * sharedOutN[2];
    const b1z = ref[0] * sharedOutN[1] - ref[1] * sharedOutN[0];
    const b1Len = Math.hypot(b1x, b1y, b1z) || 1;
    const b1: [number, number, number] = [b1x / b1Len, b1y / b1Len, b1z / b1Len];
    const b2: [number, number, number] = [
      sharedOutN[1] * b1[2] - sharedOutN[2] * b1[1],
      sharedOutN[2] * b1[0] - sharedOutN[0] * b1[2],
      sharedOutN[0] * b1[1] - sharedOutN[1] * b1[0],
    ];
    const slope = sharedDCyl / sharedDPlane;
    let uDir: [number, number, number] = b1;
    let bestEmpty = -1;
    for (let k = 0; k < 16; k += 1) {
      const ang = (k * Math.PI * 2) / 16;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const cand: [number, number, number] = [
        ca * b1[0] + sa * b2[0],
        ca * b1[1] + sa * b2[1],
        ca * b1[2] + sa * b2[2],
      ];
      let emptyCount = 0;
      for (const frac of [0.15, 0.5, 0.85]) {
        const rProbe = rIn + frac * (sharedRadius - rIn);
        const hProbe = -(rProbe - rIn) * slope - 0.1;
        const pt: [number, number, number] = [
          sharedAxisOrigin[0] + cand[0] * rProbe + sharedOutN[0] * hProbe,
          sharedAxisOrigin[1] + cand[1] * rProbe + sharedOutN[1] * hProbe,
          sharedAxisOrigin[2] + cand[2] * rProbe + sharedOutN[2] * hProbe,
        ];
        if (!solid.contains(pt)) emptyCount += 1;
      }
      if (emptyCount > bestEmpty) {
        bestEmpty = emptyCount;
        uDir = cand;
        if (emptyCount === 3) break;
      }
    }
    // planeN = uDir x sharedOutN so that planeN x uDir = sharedOutN (local Y = sharedOutN)
    const pnX = uDir[1] * sharedOutN[2] - uDir[2] * sharedOutN[1];
    const pnY = uDir[2] * sharedOutN[0] - uDir[0] * sharedOutN[2];
    const pnZ = uDir[0] * sharedOutN[1] - uDir[1] * sharedOutN[0];
    const revolvePlane = new smlib.Plane(sharedAxisOrigin, uDir, [pnX, pnY, pnZ]);
    const profile = smlib.Polygon([
      [rIn, 0],
      [outerR, hOuter],
      [outerR, 0],
    ]).on(revolvePlane);
    const cutter = profile.revolve(new smlib.Axis(sharedAxisOrigin, sharedOutN), 360);
    const cutPart = solid.cut(cutter);
    const origVol = solid.volume;
    const newVol = cutPart.volume;
    if (Number.isFinite(newVol) && newVol > 1e-4 && newVol < origVol - 1e-4) {
      return cutPart;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Exact analytic countersink chamfer for concave/hole `Cylinder x Plane` circular arc edges.
 * SMLib's native `Part.chamfer()` can silently merge unrelated G1-tangent planes and extrusions
 * across the body when beveling a partial hole rim; cutting a local revolved cone keeps every
 * unrelated face intact.
 */
function tryConcaveConicalArcChamfer(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  distance1: number,
  distance2: number,
  refFaces: Set<Face> | null,
): SmlibPart | null {
  if (selected.length === 0 || !(distance1 > 1e-4) || !(distance2 > 1e-4)) return null;
  let sharedAxisOrigin: [number, number, number] | null = null;
  let sharedOutN: [number, number, number] | null = null;
  let sharedRadius = 0;
  let sharedDCyl = 0;
  let sharedDPlane = 0;
  let sampleDir: [number, number, number] | null = null;

  for (const edge of selected) {
    if (edge.geomType !== 'circle') return null;
    const faces = [...edge.faces()];
    if (faces.length !== 2) return null;
    const cylFace = faces.find((f) => f.geomType === 'cylinder');
    const planeFace = faces.find((f) => f.isPlanar);
    if (!cylFace || !planeFace) return null;

    const p0 = edge.start;
    const p2 = edge.end;
    if (Math.hypot(p2.x - p0.x, p2.y - p0.y, p2.z - p0.z) <= 1e-3) return null;
    const p1 = edge.pointAt(0.5);

    const ax = p1.x - p0.x, ay = p1.y - p0.y, az = p1.z - p0.z;
    const bx = p2.x - p0.x, by = p2.y - p0.y, bz = p2.z - p0.z;
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    const cLen2 = cx * cx + cy * cy + cz * cz;
    if (!(cLen2 > 1e-10)) return null;
    const a2 = ax * ax + ay * ay + az * az;
    const b2 = bx * bx + by * by + bz * bz;
    const cxaX = cy * az - cz * ay, cxaY = cz * ax - cx * az, cxaZ = cx * ay - cy * ax;
    const bxcX = by * cz - bz * cy, bxcY = bz * cx - bx * cz, bxcZ = bx * cy - by * cx;
    const inv2c2 = 1 / (2 * cLen2);
    const center: [number, number, number] = [
      p0.x + (b2 * cxaX + a2 * bxcX) * inv2c2,
      p0.y + (b2 * cxaY + a2 * bxcY) * inv2c2,
      p0.z + (b2 * cxaZ + a2 * bxcZ) * inv2c2,
    ];
    const radius = Math.hypot(p0.x - center[0], p0.y - center[1], p0.z - center[2]);
    if (!(radius > 1e-3)) return null;

    const nPlaneRaw = planeFace.normalAt(p1);
    const nPlaneLen = Math.hypot(nPlaneRaw.x, nPlaneRaw.y, nPlaneRaw.z) || 1;
    const nPlane: [number, number, number] = [
      nPlaneRaw.x / nPlaneLen,
      nPlaneRaw.y / nPlaneLen,
      nPlaneRaw.z / nPlaneLen,
    ];
    const nCylRaw = cylFace.normalAt(p1);
    const nCylLen = Math.hypot(nCylRaw.x, nCylRaw.y, nCylRaw.z) || 1;
    const nCyl: [number, number, number] = [
      nCylRaw.x / nCylLen,
      nCylRaw.y / nCylLen,
      nCylRaw.z / nCylLen,
    ];
    if (Math.abs(nPlane[0] * nCyl[0] + nPlane[1] * nCyl[1] + nPlane[2] * nCyl[2]) > 1e-2) return null;
    const radDot =
      ((p1.x - center[0]) * nCyl[0] + (p1.y - center[1]) * nCyl[1] + (p1.z - center[2]) * nCyl[2]) / radius;
    // Must be concave (hole wall normal points inward toward the cylinder axis).
    if (radDot > -0.98) return null;

    const cylCenter = cylFace.center();
    const cylSide =
      (cylCenter.x - p1.x) * nPlane[0] +
      (cylCenter.y - p1.y) * nPlane[1] +
      (cylCenter.z - p1.z) * nPlane[2];
    if (cylSide >= -1e-4) return null;

    let dCyl = distance1;
    let dPlane = distance2;
    if (refFaces && refFaces.size > 0) {
      const refIsCyl = [...refFaces].some((f) => f.equals(cylFace));
      const refIsPlane = [...refFaces].some((f) => f.equals(planeFace));
      if (refIsPlane && !refIsCyl) {
        dCyl = distance2;
        dPlane = distance1;
      }
    }

    if (!sharedAxisOrigin) {
      sharedAxisOrigin = center;
      sharedOutN = nPlane;
      sharedRadius = radius;
      sharedDCyl = dCyl;
      sharedDPlane = dPlane;
      sampleDir = [
        (p1.x - center[0]) / radius,
        (p1.y - center[1]) / radius,
        (p1.z - center[2]) / radius,
      ];
    } else if (
      Math.hypot(
        center[0] - sharedAxisOrigin[0],
        center[1] - sharedAxisOrigin[1],
        center[2] - sharedAxisOrigin[2],
      ) > 0.05 ||
      Math.abs(radius - sharedRadius) > 0.05 ||
      Math.abs(dCyl - sharedDCyl) > 1e-3 ||
      Math.abs(dPlane - sharedDPlane) > 1e-3
    ) {
      return null;
    }
  }

  if (!sharedAxisOrigin || !sharedOutN || !sampleDir) return null;

  try {
    const rIn = Math.max(0.2, sharedRadius - 0.5);
    const probePt: [number, number, number] = [
      sharedAxisOrigin[0] + sampleDir[0] * rIn - sharedOutN[0] * (0.5 * sharedDCyl),
      sharedAxisOrigin[1] + sampleDir[1] * rIn - sharedOutN[1] * (0.5 * sharedDCyl),
      sharedAxisOrigin[2] + sampleDir[2] * rIn - sharedOutN[2] * (0.5 * sharedDCyl),
    ];
    if (solid.contains(probePt)) return null;

    const slope = sharedDCyl / sharedDPlane;
    const padTop = 0.5;
    const rTop = sharedRadius + sharedDPlane + padTop / slope;
    const hTop = padTop;

    const ref: [number, number, number] = Math.abs(sharedOutN[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const b1x = ref[1] * sharedOutN[2] - ref[2] * sharedOutN[1];
    const b1y = ref[2] * sharedOutN[0] - ref[0] * sharedOutN[2];
    const b1z = ref[0] * sharedOutN[1] - ref[1] * sharedOutN[0];
    const b1Len = Math.hypot(b1x, b1y, b1z) || 1;
    const b1: [number, number, number] = [b1x / b1Len, b1y / b1Len, b1z / b1Len];
    const b2: [number, number, number] = [
      sharedOutN[1] * b1[2] - sharedOutN[2] * b1[1],
      sharedOutN[2] * b1[0] - sharedOutN[0] * b1[2],
      sharedOutN[0] * b1[1] - sharedOutN[1] * b1[0],
    ];
    const numSamples = 32;
    const isEmptyAngle: boolean[] = [];
    const sampleEmptyCount: number[] = [];
    for (let k = 0; k < numSamples; k += 1) {
      const ang = (k * Math.PI * 2) / numSamples;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const cand: [number, number, number] = [
        ca * b1[0] + sa * b2[0],
        ca * b1[1] + sa * b2[1],
        ca * b1[2] + sa * b2[2],
      ];
      let emptyCount = 0;
      for (const frac of [0.2, 0.5, 0.8]) {
        const rProbe = sharedRadius + frac * sharedDPlane;
        const hProbe = -0.5 * sharedDCyl;
        const pt: [number, number, number] = [
          sharedAxisOrigin[0] + cand[0] * rProbe + sharedOutN[0] * hProbe,
          sharedAxisOrigin[1] + cand[1] * rProbe + sharedOutN[1] * hProbe,
          sharedAxisOrigin[2] + cand[2] * rProbe + sharedOutN[2] * hProbe,
        ];
        if (!solid.contains(pt)) emptyCount += 1;
      }
      isEmptyAngle.push(emptyCount === 3);
      sampleEmptyCount.push(emptyCount);
    }
    let bestStart = -1;
    let bestLen = 0;
    for (let k = 0; k < numSamples; k += 1) {
      if (!isEmptyAngle[k]) continue;
      if (isEmptyAngle[(k - 1 + numSamples) % numSamples]) continue;
      let len = 0;
      while (len < numSamples && isEmptyAngle[(k + len) % numSamples]) len += 1;
      if (len > bestLen) {
        bestLen = len;
        bestStart = k;
      }
    }
    let seamAng: number;
    if (bestLen > 0) {
      seamAng = (((bestStart + (bestLen - 1) * 0.5) % numSamples) * Math.PI * 2) / numSamples;
    } else {
      let bestK = 0;
      for (let k = 1; k < numSamples; k += 1) {
        if (sampleEmptyCount[k] > sampleEmptyCount[bestK]) bestK = k;
      }
      seamAng = (bestK * Math.PI * 2) / numSamples;
    }
    const uDir: [number, number, number] = [
      Math.cos(seamAng) * b1[0] + Math.sin(seamAng) * b2[0],
      Math.cos(seamAng) * b1[1] + Math.sin(seamAng) * b2[1],
      Math.cos(seamAng) * b1[2] + Math.sin(seamAng) * b2[2],
    ];
    const pnX = uDir[1] * sharedOutN[2] - uDir[2] * sharedOutN[1];
    const pnY = uDir[2] * sharedOutN[0] - uDir[0] * sharedOutN[2];
    const pnZ = uDir[0] * sharedOutN[1] - uDir[1] * sharedOutN[0];
    const revolvePlane = new smlib.Plane(sharedAxisOrigin, uDir, [pnX, pnY, pnZ]);
    const profile = smlib.Polygon([
      [rIn, hTop],
      [rTop, hTop],
      [sharedRadius, -sharedDCyl],
      [rIn, -sharedDCyl],
    ]).on(revolvePlane);
    const cutter = profile.revolve(new smlib.Axis(sharedAxisOrigin, sharedOutN), 360);
    const cutPart = solid.cut(cutter);
    const origSolids = [...solid.solids()].length;
    const origVol = solid.volume;
    const newVol = cutPart.volume;
    if (
      cutPart.isValid() &&
      [...cutPart.solids()].length === origSolids &&
      Number.isFinite(newVol) &&
      newVol > 1e-4 &&
      newVol < origVol - 1e-4
    ) {
      return cutPart;
    }
  } catch {
    return null;
  }
  return null;
}

function tryConvexPlanarChamfer(
  smlib: typeof import('@classcad/smlibwasm'),
  solid: SmlibPart,
  selected: Edge[],
  distance: number,
): SmlibPart | null {
  if (selected.length === 0 || !(distance > 1e-4)) return null;
  let current = solid;
  for (let idx = 0; idx < selected.length; idx += 1) {
    const edge = idx === 0
      ? selected[0]
      : [...current.edges()].find(
          (cand) =>
            cand.center().distanceTo(selected[idx].center()) < 1e-2 &&
            Math.abs(cand.length - selected[idx].length) < 1e-2,
        );
    if (!edge || edge.geomType !== 'line' || !(edge.length > 1e-4)) return null;
    const faces = [...edge.faces()];
    if (faces.length !== 2 || !faces[0].isPlanar || !faces[1].isPlanar) return null;
    const [f1, f2] = faces;

    const verts = edge.vertices();
    if (verts.length < 2) return null;
    const pStart = verts[0];
    const pEnd = verts[verts.length - 1];
    const len = Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y, pEnd.z - pStart.z);
    if (!(len > 1e-4)) return null;
    const eDir = {
      x: (pEnd.x - pStart.x) / len,
      y: (pEnd.y - pStart.y) / len,
      z: (pEnd.z - pStart.z) / len,
    };
    const mid = edge.center();
    const n1 = f1.normalAt(mid);
    const n2 = f2.normalAt(mid);
    const probeDist = Math.min(0.25, distance * 0.2);
    const u1 = inwardFaceTangent(f1, mid, eDir, n1, probeDist);
    const u2 = inwardFaceTangent(f2, mid, eDir, n2, probeDist);
    if (!u1 || !u2) return null;

    // Must be a convex corner: each face goes into the interior side of the other.
    if (!(u1.x * n2.x + u1.y * n2.y + u1.z * n2.z < -1e-3 && u2.x * n1.x + u2.y * n1.y + u2.z * n1.z < -1e-3)) {
      return null;
    }

    const t1: [number, number, number] = [pStart.x + u1.x * distance, pStart.y + u1.y * distance, pStart.z + u1.z * distance];
    const t2: [number, number, number] = [pStart.x + u2.x * distance, pStart.y + u2.y * distance, pStart.z + u2.z * distance];
    const fracs = [0.05, 0.25, 0.5, 0.75, 0.95];
    const hasSupport = (f: Face, pt: [number, number, number]) =>
      fracs.some((frac) => f.distanceTo([pt[0] + eDir.x * (len * frac), pt[1] + eDir.y * (len * frac), pt[2] + eDir.z * (len * frac)]) <= 0.05);
    if (!hasSupport(f1, t1) || !hasSupport(f2, t2)) {
      return null;
    }

    const pad = Math.min(0.5, distance * 0.5);
    const o1: [number, number, number] = [t1[0] + n1.x * pad, t1[1] + n1.y * pad, t1[2] + n1.z * pad];
    const o2: [number, number, number] = [t2[0] + n2.x * pad, t2[1] + n2.y * pad, t2[2] + n2.z * pad];
    const o0: [number, number, number] = [
      pStart.x + (n1.x + n2.x) * pad,
      pStart.y + (n1.y + n2.y) * pad,
      pStart.z + (n1.z + n2.z) * pad,
    ];

    const bisInRaw = { x: u1.x + u2.x, y: u1.y + u2.y, z: u1.z + u2.z };
    const bisInLen = Math.hypot(bisInRaw.x, bisInRaw.y, bisInRaw.z) || 1;
    const bisIn = { x: bisInRaw.x / bisInLen, y: bisInRaw.y / bisInLen, z: bisInRaw.z / bisInLen };
    const startOpen = !current.contains([
      pStart.x - eDir.x * 0.05 + bisIn.x * 0.05,
      pStart.y - eDir.y * 0.05 + bisIn.y * 0.05,
      pStart.z - eDir.z * 0.05 + bisIn.z * 0.05,
    ]);
    const endOpen = !current.contains([
      pEnd.x + eDir.x * 0.05 + bisIn.x * 0.05,
      pEnd.y + eDir.y * 0.05 + bisIn.y * 0.05,
      pEnd.z + eDir.z * 0.05 + bisIn.z * 0.05,
    ]);
    const startPad = startOpen ? 0.05 : 0;
    const endPad = endOpen ? 0.05 : 0;
    const shift = (pt: [number, number, number]): [number, number, number] => [
      pt[0] - eDir.x * startPad,
      pt[1] - eDir.y * startPad,
      pt[2] - eDir.z * startPad,
    ];

    try {
      const wire = new smlib.Wire([
        smlib.Line(shift(t1), shift(t2)),
        smlib.Line(shift(t2), shift(o2)),
        smlib.Line(shift(o2), shift(o0)),
        smlib.Line(shift(o0), shift(o1)),
        smlib.Line(shift(o1), shift(t1)),
      ]);
      const cutter = wire.toSketch().extrude(len + startPad + endPad, { direction: [eDir.x, eDir.y, eDir.z] });
      const next = current.cut(cutter);
      if (!next.isValid() || !(next.volume < current.volume)) return null;
      current = next;
    } catch {
      return null;
    }
  }
  return current;
}

export function edgeNameFromFaces(edge: Edge): string | null {
  const names = edge.faces().map((face) => face.name).filter((name): name is string => !!name);
  if (names.length < 2) return null;
  return makeEdgeName(names[0], names[1]);
}


/**
 * Kernel face names, in mesh order.
 * A face the kernel did not name stays unnamed.
 * A copied name is not given a suffix. The name table records the collision.
 */
export function uniqueFaceLabels(names: (string | null | undefined)[]): string[] {
  return names.map((name) => (name && name.length > 0 ? name : ''));
}

let fastIndexDepth = 0;

/**
 * Patches smlibwasm's internal quick-check `_kernelProps` and `_checkVolumeChange` once:
 * 1. Caches `_kernelProps` on each Part's BrepHandle (`_h._gcadQuickProps`) and caps the
 *    plausibility-check accuracy to 1e-3 (11 ms vs 73 ms at 1e-6, within 0.005% of exact).
 *    Exact `part.volume` / `part.massProperties()` use `_measured()`, so they remain untouched.
 * 2. During live drag previews (`fastIndexDepth > 0`), skips the redundant double volume
 *    integration in `_checkVolumeChange` and runs only the instant topology/validity checks.
 */
function installFastKernelPropsOptimization(smlib: typeof import('@classcad/smlibwasm')): void {
  const partCtor = (smlib as unknown as { Part?: { prototype?: Record<string, unknown> } }).Part;
  const proto = partCtor?.prototype;
  if (!proto || proto.__gcadFastPropsPatched) return;
  proto.__gcadFastPropsPatched = true;

  // Note: Do NOT override `proto.bbox` with `_looseBox` during preview (`fastIndexDepth > 0`).
  // `_looseBox` returns the untrimmed surface control-point box (often 50-100mm oversized after
  // booleans), which causes `vertexForge`, `mergeCoplanar`, and `Kernos Forge` to clip/focus
  // differently in preview vs committed solids (e.g. leaving extra zero-area rim slivers).

  const origCheckVolumeChange = proto._checkVolumeChange as
    | ((
        result: { _shapeProblem: () => string | null; _solidProblem: (v?: number | null, gaps?: boolean) => string | null },
        edges: unknown,
        what: string,
        sizes: number[],
        shape: string,
        cornerVolume?: number,
        nearLimit?: boolean,
      ) => void)
    | undefined;
  if (typeof origCheckVolumeChange === 'function') {
    proto._checkVolumeChange = function (
      this: unknown,
      result: { _shapeProblem: () => string | null; _solidProblem: (v?: number | null, gaps?: boolean) => string | null },
      edges: unknown,
      what: string,
      sizes: number[],
      shape: string,
      cornerVolume = 0,
      nearLimit = false,
    ) {
      if (fastIndexDepth > 0) {
        const problem = result._shapeProblem() ?? (nearLimit ? result._solidProblem(null, true) : null);
        if (problem !== null) {
          throw new smlib.KernelError(what, `kernel result is ${problem}`);
        }
        return;
      }
      return origCheckVolumeChange.call(this, result, edges, what, sizes, shape, cornerVolume, nearLimit);
    };
  }
}

const partBboxCache = new WeakMap<
  SmlibPart,
  { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }
>();

export function indexPart(part: SmlibPart, fast = fastIndexDepth > 0): NameTable {
  const nameTable = createEmptyNameTable();
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const face of part.faces()) {
    const signature = fast ? fastFaceSignature(face) : faceSignature(face);
    if (!fast) {
      const b = signature.bbox;
      if (b[0] < minX) minX = b[0];
      if (b[1] < minY) minY = b[1];
      if (b[2] < minZ) minZ = b[2];
      if (b[3] > maxX) maxX = b[3];
      if (b[4] > maxY) maxY = b[4];
      if (b[5] > maxZ) maxZ = b[5];
    }
    if (!face.name) {
      nameTable.unnamedFaces.push({ name: '', signature });
      continue;
    }
    const existing = nameTable.faces.get(face.name);
    if (existing) {
      existing.copies = [...(existing.copies ?? []), signature];
      continue;
    }
    nameTable.faces.set(face.name, { name: face.name, signature });
  }
  if (!fast && Number.isFinite(minX) && Number.isFinite(maxX)) {
    partBboxCache.set(part, {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
    });
  }
  for (const { edge, edgeName } of clickableEdges(part)) {
    nameTable.edges.set(edgeName, {
      name: edgeName,
      signature: fast ? fastEdgeSignature(edge) : edgeSignature(edge),
    });
  }
  return nameTable;
}

function fastFaceSignature(face: Face): GeomSignature {
  const c = safeFaceCenter(face);
  return {
    entity: 'face',
    geomType: face.geomType as GeomSignature['geomType'],
    frame: [c.x, c.y, c.z, 0, 0, 1],
    centroid: [c.x, c.y, c.z],
    size: 0,
    bbox: [c.x - 1, c.y - 1, c.z - 1, c.x + 1, c.y + 1, c.z + 1],
    neighborNames: [],
  };
}

function fastEdgeSignature(edge: Edge): GeomSignature {
  const c = edgeMidpointFast(edge);
  return {
    entity: 'edge',
    geomType: edge.geomType as GeomSignature['geomType'],
    frame: [c.x, c.y, c.z],
    centroid: [c.x, c.y, c.z],
    size: 0,
    bbox: [c.x - 1, c.y - 1, c.z - 1, c.x + 1, c.y + 1, c.z + 1],
    neighborNames: [],
  };
}

function faceBox(face: Face, center: { x: number; y: number; z: number }): GeomSignature['bbox'] {
  try {
    if (face.geomType === 'plane') {
      const edges = face.edges();
      let allLines = edges.length >= 3;
      if (allLines) {
        for (let i = 0; i < edges.length; i += 1) {
          if (edges[i]!.geomType !== 'line') {
            allLines = false;
            break;
          }
        }
      }
      if (allLines) {
        const verts = face.vertices();
        if (verts.length >= 3) {
          let minX = Infinity, minY = Infinity, minZ = Infinity;
          let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
          for (let i = 0; i < verts.length; i += 1) {
            const p = verts[i]!.point;
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.z < minZ) minZ = p.z;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
            if (p.z > maxZ) maxZ = p.z;
          }
          if (Number.isFinite(minX)) {
            return [minX, minY, minZ, maxX, maxY, maxZ];
          }
        }
      }
    }
    const box = face.bbox();
    return [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];
  } catch {
    return [center.x - 1, center.y - 1, center.z - 1, center.x + 1, center.y + 1, center.z + 1];
  }
}

function faceNeighbors(face: Face): string[] {
  try {
    return [...face.neighbors()].map((item) => item.name).filter((name): name is string => !!name);
  } catch {
    return [];
  }
}

function computeMeshVolume(faces: ReadonlyArray<TessellatedFaceMesh>): number {
  let vol6 = 0;
  for (let f = 0; f < faces.length; f += 1) {
    const pos = faces[f]!.positions;
    const idx = faces[f]!.indices;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i]! * 3;
      const b = idx[i + 1]! * 3;
      const c = idx[i + 2]! * 3;
      const ax = pos[a]!, ay = pos[a + 1]!, az = pos[a + 2]!;
      const bx = pos[b]!, by = pos[b + 1]!, bz = pos[b + 2]!;
      const cx = pos[c]!, cy = pos[c + 1]!, cz = pos[c + 2]!;
      vol6 +=
        ax * (by * cz - bz * cy) +
        ay * (bz * cx - bx * cz) +
        az * (bx * cy - by * cx);
    }
  }
  return Math.abs(vol6) / 6;
}

type CachedFaceSigGeom = Omit<GeomSignature, 'neighborNames'>;
const faceSigGeomCache = new Map<string, CachedFaceSigGeom>();
const MAX_FACE_SIG_GEOM_CACHE = 4096;

function faceSignature(face: Face): GeomSignature {
  const fp = faceGeomFingerprint(face);
  if (fp) {
    const hit = faceSigGeomCache.get(fp);
    if (hit) {
      return {
        ...hit,
        neighborNames: faceNeighbors(face),
      };
    }
  }
  const c = safeFaceCenter(face);
  const n = safeFaceNormal(face, c);
  let area = 0;
  try {
    area = face.area;
  } catch {
    area = 0;
  }
  const geom: CachedFaceSigGeom = {
    entity: 'face',
    geomType: face.geomType as GeomSignature['geomType'],
    frame: [c.x, c.y, c.z, n.x, n.y, n.z],
    centroid: [c.x, c.y, c.z],
    size: area,
    bbox: faceBox(face, c),
  };
  if (fp) {
    if (faceSigGeomCache.size >= MAX_FACE_SIG_GEOM_CACHE) {
      faceSigGeomCache.clear();
    }
    faceSigGeomCache.set(fp, geom);
  }
  return {
    ...geom,
    neighborNames: faceNeighbors(face),
  };
}

function edgeMidpointFast(edge: Edge): { x: number; y: number; z: number } {
  const gt = edge.geomType;
  if (gt === 'line') {
    const s = edge.start;
    const e = edge.end;
    return { x: 0.5 * (s.x + e.x), y: 0.5 * (s.y + e.y), z: 0.5 * (s.z + e.z) };
  }
  if (gt === 'bspline' || gt === 'circle') {
    const nurbs = edgeNurbsData(edge);
    if (nurbs) {
      const u0 = nurbs.knots[nurbs.degree]!;
      const u1 = nurbs.knots[nurbs.points.length]!;
      const STEPS = 16;
      const cumLen = new Float64Array(STEPS + 1);
      let prev = evaluateNurbsPoint(nurbs, u0);
      for (let i = 1; i <= STEPS; i += 1) {
        const u = u0 + (u1 - u0) * (i / STEPS);
        const cur = evaluateNurbsPoint(nurbs, u);
        cumLen[i] = cumLen[i - 1]! + Math.hypot(cur.x - prev.x, cur.y - prev.y, cur.z - prev.z);
        prev = cur;
      }
      const total = cumLen[STEPS]!;
      if (total > 1e-12) {
        const half = total * 0.5;
        for (let i = 1; i <= STEPS; i += 1) {
          if (cumLen[i]! >= half) {
            const seg = cumLen[i]! - cumLen[i - 1]!;
            const frac = seg > 1e-12 ? (half - cumLen[i - 1]!) / seg : 0.5;
            const uHalf = u0 + (u1 - u0) * ((i - 1 + frac) / STEPS);
            return evaluateNurbsPoint(nurbs, uHalf);
          }
        }
      }
      return evaluateNurbsPoint(nurbs, 0.5 * (u0 + u1));
    }
  }
  try {
    const bb = edge.bbox();
    const diag = Math.hypot(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z);
    if (diag < 1e-4) {
      return {
        x: 0.5 * (bb.min.x + bb.max.x),
        y: 0.5 * (bb.min.y + bb.max.y),
        z: 0.5 * (bb.min.z + bb.max.z),
      };
    }
  } catch {
    // Fall through to WASM center.
  }
  return edge.center();
}

type CachedEdgeSigGeom = Omit<GeomSignature, 'neighborNames'>;
const edgeSigGeomCache = new Map<string, CachedEdgeSigGeom>();
const MAX_EDGE_SIG_GEOM_CACHE = 8192;

function edgeSignature(edge: Edge): GeomSignature {
  const fp = edgeCurveFingerprint(edge);
  if (fp) {
    const hit = edgeSigGeomCache.get(fp);
    if (hit) {
      return {
        ...hit,
        neighborNames: edge.faces().map((face) => face.name).filter((name): name is string => !!name),
      };
    }
  }
  const c = edgeMidpointFast(edge);
  const geom: CachedEdgeSigGeom = {
    entity: 'edge',
    geomType: edge.geomType as GeomSignature['geomType'],
    frame: [c.x, c.y, c.z],
    centroid: [c.x, c.y, c.z],
    size: edgeLengthFast(edge),
    bbox: [c.x - 1, c.y - 1, c.z - 1, c.x + 1, c.y + 1, c.z + 1],
  };
  if (fp) {
    if (edgeSigGeomCache.size >= MAX_EDGE_SIG_GEOM_CACHE) {
      edgeSigGeomCache.clear();
    }
    edgeSigGeomCache.set(fp, geom);
  }
  return {
    ...geom,
    neighborNames: edge.faces().map((face) => face.name).filter((name): name is string => !!name),
  };
}

/**
 * When a boolean tool is intentionally ultra-thin (e.g. a 0.001 mm grip stripe or paintable emboss
 * thinner than 0.02 mm), cap mergeCoplanarFaces's step threshold to 25% of that thickness so
 * coplanar healing never flattens the intentional micro-feature while keeping the default 0.05 mm
 * hairline tolerance for normal extrudes.
 */
function toolMergeStepLimit(toolPart: SmlibPart): number | undefined {
  try {
    const bb = toolPart.bbox();
    const minDim = Math.min(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z);
    if (minDim > 1e-6 && minDim < 0.02) {
      return Math.max(1e-5, minDim * 0.25);
    }
  } catch {
    // Use default PLANE_MM threshold.
  }
  return undefined;
}
