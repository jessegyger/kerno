/**
 * Fast mesh-stage boolean engine backed by manifold-3d (Apache-2.0).
 *
 * Used for Mesh-mode features (such as `solid.text` with `representation: 'mesh'`)
 * so complex font/SVG geometry can be joined or cut against tessellated B-Rep
 * solids in milliseconds without adding hundreds of NURBS faces to SMLib.
 */
import Module, { type Manifold, type ManifoldToplevel, type Mesh } from 'manifold-3d';
import manifoldWasmUrl from 'manifold-3d/manifold.wasm?url';
import type { DocumentModel, FeatureNode, GeomSignature } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm, type ExpressionInput } from '../core/expressions/parameters';
import { createEmptyNameTable } from '../core/naming/names';
import type { TessellatedEdgeWire, TessellatedFaceMesh, TessellatedSolid } from './adapter';
import type { FeatureReport } from './regen';
import { evaluatePluginFeatureToManifolds } from '../plugins/pluginMeshEval';
import { classifyTextContours, type SketchText } from '../sketch/text';
import { simplifyTextContours } from '../sketch/textSimplify';
import type { PlaneId, SketchPlacement } from '../sketch/placement';
import { loopsForProfiles, type ExtrudeProfile } from '../solid/extrude';
import { extrudeSpanRange, type ExtrudeOperation, type ExtrudeSpan } from '../solid/span';
import {
  buildCornerFillMesh,
  buildSmoothGeodesicGrid,
  buildUnfoldedFaceCharts,
  mergeIntervals1D,
  polyArea2D,
  ringsStayOnSeedChart,
} from '../solid/bodySurfaceWrap';
import {
  buildConformalCurvedGlyphMeshes,
  buildSurfaceTextPreviewGeometry,
  seedFrameNormal,
  usesBodySurfaceWrap,
  uvToSurface,
  type SolidWrapMode,
  type SurfaceTextFrame,
  type Vec3,
  type ViewPlaneFrame,
} from '../solid/surfaceText';

let manifoldInstance: ManifoldToplevel | null = null;
let manifoldPromise: Promise<ManifoldToplevel> | null = null;

function isNodeRuntime(): boolean {
  return (
    typeof process !== 'undefined' &&
    typeof process.versions === 'object' &&
    typeof process.versions.node === 'string'
  );
}

/** Initialize manifold-3d WASM once (safe to call from Web Worker or Node/Vitest). */
export async function ensureManifold(): Promise<ManifoldToplevel> {
  if (manifoldInstance) return manifoldInstance;
  if (!manifoldPromise) {
    const config = isNodeRuntime()
      ? undefined
      : {
          locateFile: () => manifoldWasmUrl,
        };
    manifoldPromise = Module(config)
      .then((wasm) => {
        wasm.setup();
        manifoldInstance = wasm;
        return wasm;
      })
      .catch((err) => {
        manifoldPromise = null;
        throw err;
      });
  }
  return manifoldPromise;
}

/** Synchronous accessor once `ensureManifold()` has completed. */
export function getManifold(): ManifoldToplevel | null {
  return manifoldInstance;
}

export interface MeshTextFeatureSpec {
  kind: 'solid.text';
  featureId: string;
  bodyId: string;
  frame: SurfaceTextFrame;
  text: SketchText;
  depth: number;
  wrapMode: SolidWrapMode;
  viewFrame?: ViewPlaneFrame;
}

export interface MeshExtrudeGroup {
  origin: Vec3;
  uDir: Vec3;
  vDir: Vec3;
  normal: Vec3;
  loops: { outer: [number, number][]; holes: [number, number][][] }[];
}

export interface MeshExtrudeFeatureSpec {
  kind: 'solid.extrude';
  featureId: string;
  bodyId: string;
  explicitBodies: string[] | null;
  onlyBody: boolean;
  operation: ExtrudeOperation;
  zStart: number;
  zEnd: number;
  groups: MeshExtrudeGroup[];
}

export type MeshFeatureSpec = MeshTextFeatureSpec | MeshExtrudeFeatureSpec;

const DATUM_FRAME: Record<PlaneId, { origin: Vec3; x: Vec3; normal: Vec3 }> = {
  xy: { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
  xz: { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, -1, 0] },
  yz: { origin: [0, 0, 0], x: [0, 1, 0], normal: [1, 0, 0] },
};

function extrudeProfileFrame(
  plane: PlaneId,
  placement: SketchPlacement | null,
  startOffset: number,
): { origin: Vec3; uDir: Vec3; vDir: Vec3; normal: Vec3 } {
  const base = placement
    ? {
        origin: [placement.origin[0], placement.origin[1], placement.origin[2]] as Vec3,
        x: [placement.x[0], placement.x[1], placement.x[2]] as Vec3,
        normal: [placement.normal[0], placement.normal[1], placement.normal[2]] as Vec3,
      }
    : DATUM_FRAME[plane];
  const normal = norm3(base.normal) ?? [0, 0, 1];
  const uDir = norm3(base.x) ?? [1, 0, 0];
  const vDir = norm3(cross3(normal, uDir)) ?? [0, 1, 0];
  const origin: Vec3 =
    Math.abs(startOffset) > 1e-4
      ? [
          base.origin[0] + normal[0] * startOffset,
          base.origin[1] + normal[1] * startOffset,
          base.origin[2] + normal[2] * startOffset,
        ]
      : base.origin;
  return { origin, uDir, vDir, normal };
}

/** Extract active mesh-mode `solid.text` specs from a feature list. */
export function collectMeshSolidTextSpecs(
  features: readonly FeatureNode[],
  limit: number,
  ctx: EvalContext,
): MeshTextFeatureSpec[] {
  const specs: MeshTextFeatureSpec[] = [];
  const end = Math.min(limit, features.length);
  for (let i = 0; i < end; i += 1) {
    const f = features[i];
    if (!f || f.suppressed || f.type !== 'solid.text') continue;
    if (f.params.representation !== 'mesh') continue;
    const bodyId = String(f.params.bodyId ?? '');
    const frame = f.params.frame as SurfaceTextFrame | undefined;
    const text = f.params.text as SketchText | undefined;
    if (!bodyId || !frame || !text || !Array.isArray(text.contours) || text.contours.length === 0) {
      continue;
    }
    const depth = lengthMm((f.params.depth as ExpressionInput | undefined) ?? '2', ctx);
    if (!Number.isFinite(depth) || Math.abs(depth) < 1e-5) continue;
    const rawMode = f.params.wrapMode;
    const wrapMode: SolidWrapMode =
      rawMode === 'view' || rawMode === 'flat' || rawMode === 'curved' || rawMode === 'plane' ? rawMode : 'flat';
    const viewFrame = f.params.viewFrame as ViewPlaneFrame | undefined;
    specs.push({
      kind: 'solid.text',
      featureId: f.id,
      bodyId,
      frame,
      text,
      depth,
      wrapMode,
      viewFrame,
    });
  }
  return specs;
}

/** Collect all active Mesh-mode features (`solid.text` and profile `solid.extrude`) in timeline order. */
export function collectMeshFeatureSpecs(
  doc: DocumentModel,
  limit: number,
  ctx: EvalContext,
): MeshFeatureSpec[] {
  const specs: MeshFeatureSpec[] = [];
  const end = Math.min(limit, doc.features.length);
  for (let i = 0; i < end; i += 1) {
    const f = doc.features[i];
    if (!f || f.suppressed) continue;
    if (f.params.representation !== 'mesh') continue;

    if (f.type === 'solid.text') {
      const bodyId = String(f.params.bodyId ?? '');
      const frame = f.params.frame as SurfaceTextFrame | undefined;
      const text = f.params.text as SketchText | undefined;
      if (!bodyId || !frame || !text || !Array.isArray(text.contours) || text.contours.length === 0) {
        continue;
      }
      const depth = lengthMm((f.params.depth as ExpressionInput | undefined) ?? '2', ctx);
      if (!Number.isFinite(depth) || Math.abs(depth) < 1e-5) continue;
      const rawMode = f.params.wrapMode;
      const wrapMode: SolidWrapMode =
        rawMode === 'view' || rawMode === 'flat' || rawMode === 'curved' || rawMode === 'plane' ? rawMode : 'flat';
      const viewFrame = f.params.viewFrame as ViewPlaneFrame | undefined;
      specs.push({
        kind: 'solid.text',
        featureId: f.id,
        bodyId,
        frame,
        text,
        depth,
        wrapMode,
        viewFrame,
      });
      continue;
    }

    if (f.type === 'solid.extrude') {
      const rawProfiles = f.params.profiles;
      if (!Array.isArray(rawProfiles) || rawProfiles.length === 0) continue;
      let loops;
      try {
        loops = loopsForProfiles(doc, rawProfiles as ExtrudeProfile[]);
      } catch {
        continue;
      }
      if (loops.length === 0) continue;

      const distance = lengthMm((f.params.distance as ExpressionInput | undefined) ?? '0', ctx);
      const distance2 = lengthMm((f.params.distance2 as ExpressionInput | undefined) ?? '0', ctx);
      const span = (f.params.span as ExtrudeSpan) || 'one';
      const operation = (f.params.operation as ExtrudeOperation) || 'new';
      const { start: rawStart, end: rawEnd } = extrudeSpanRange(span, distance, distance2);
      if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || Math.abs(rawEnd - rawStart) < 1e-6) {
        continue;
      }
      const startOffset =
        typeof f.params.startOffset === 'number' && Number.isFinite(f.params.startOffset)
          ? f.params.startOffset
          : 0;

      // Small root overlap on start plane for join/cut prevents coplanar z-fighting during boolean.
      // Scale overlap proportionally for very shallow cuts (e.g. 0.01–0.02 mm) while keeping at least 0.005 mm.
      let zStart = Math.min(rawStart, rawEnd);
      let zEnd = Math.max(rawStart, rawEnd);
      const rawSpan = zEnd - zStart;
      if (operation === 'join' || operation === 'cut') {
        const rootPad = Math.max(0.005, Math.min(0.05, rawSpan * 0.5));
        if (Math.abs(zStart) < 1e-4 && zEnd > 0) zStart = -rootPad;
        else if (Math.abs(zEnd) < 1e-4 && zStart < 0) zEnd = rootPad;
      }

      const byPlane = new Map<string, MeshExtrudeGroup>();
      for (const loop of loops) {
        const place = loop.placement;
        const key = place ? `${loop.plane}|${place.origin.join(',')}|${place.normal.join(',')}` : loop.plane;
        let group = byPlane.get(key);
        if (!group) {
          const fr = extrudeProfileFrame(loop.plane, place, startOffset);
          group = { ...fr, loops: [] };
          byPlane.set(key, group);
        }
        if (loop.uv.length >= 3) {
          group.loops.push({
            outer: loop.uv.map(([u, v]) => [u, v] as [number, number]),
            holes: loop.holes
              .filter((h) => h.length >= 3)
              .map((h) => h.map(([u, v]) => [u, v] as [number, number])),
          });
        }
      }
      const groups = [...byPlane.values()].filter((g) => g.loops.length > 0);
      if (groups.length === 0) continue;

      const bodyId = typeof f.params.body === 'string' && f.params.body ? f.params.body : `body_${f.id}`;
      const explicitBodies =
        Array.isArray(f.params.bodies) && f.params.bodies.length > 0
          ? f.params.bodies.filter((id): id is string => typeof id === 'string' && id.length > 0)
          : null;
      specs.push({
        kind: 'solid.extrude',
        featureId: f.id,
        bodyId,
        explicitBodies,
        onlyBody: f.params.onlyBody === true,
        operation,
        zStart,
        zEnd,
        groups,
      });
    }
  }
  return specs;
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function norm3(a: Vec3): Vec3 | null {
  const L = Math.hypot(a[0], a[1], a[2]);
  if (L < 1e-12) return null;
  return [a[0] / L, a[1] / L, a[2] / L];
}

/** Build a 4x4 column-major transform matrix mapping local (u, v, z) to world space. */
function frameMat4(
  origin: Vec3,
  uDir: Vec3,
  vDir: Vec3,
  normal: Vec3,
): [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
] {
  return [
    uDir[0], uDir[1], uDir[2], 0,
    vDir[0], vDir[1], vDir[2], 0,
    normal[0], normal[1], normal[2], 0,
    origin[0], origin[1], origin[2], 1,
  ];
}

/**
 * Weld vertices from a list of triangle meshes into a single indexed Manifold `Mesh`
 * with per-triangle `faceID`s and a single `runOriginalID`.
 */
export function buildWeldedManifold(
  M: ManifoldToplevel,
  groups: { positions: Float32Array; indices?: Uint32Array | null; faceId: number }[],
  originalId: number,
  quantMm = 1e-5,
): Manifold | null {
  const invQ = 1 / quantMm;
  const vertMap = new Map<string, number>();
  const vertCoords: number[] = [];
  const triVertsList: number[] = [];
  const faceIdList: number[] = [];

  const getVert = (x: number, y: number, z: number): number => {
    const qx = Math.round(x * invQ);
    const qy = Math.round(y * invQ);
    const qz = Math.round(z * invQ);
    const key = `${qx},${qy},${qz}`;
    const existing = vertMap.get(key);
    if (existing !== undefined) return existing;
    const idx = vertCoords.length / 3;
    vertMap.set(key, idx);
    vertCoords.push(x, y, z);
    return idx;
  };

  for (const group of groups) {
    const pos = group.positions;
    const idx = group.indices;
    if (idx && idx.length > 0) {
      for (let i = 0; i + 2 < idx.length; i += 3) {
        const a0 = idx[i]! * 3;
        const b0 = idx[i + 1]! * 3;
        const c0 = idx[i + 2]! * 3;
        const va = getVert(pos[a0]!, pos[a0 + 1]!, pos[a0 + 2]!);
        const vb = getVert(pos[b0]!, pos[b0 + 1]!, pos[b0 + 2]!);
        const vc = getVert(pos[c0]!, pos[c0 + 1]!, pos[c0 + 2]!);
        if (va === vb || vb === vc || vc === va) continue;
        triVertsList.push(va, vb, vc);
        faceIdList.push(group.faceId);
      }
    } else {
      const vCount = Math.floor(pos.length / 3);
      for (let i = 0; i + 2 < vCount; i += 3) {
        const a0 = i * 3;
        const b0 = (i + 1) * 3;
        const c0 = (i + 2) * 3;
        const va = getVert(pos[a0]!, pos[a0 + 1]!, pos[a0 + 2]!);
        const vb = getVert(pos[b0]!, pos[b0 + 1]!, pos[b0 + 2]!);
        const vc = getVert(pos[c0]!, pos[c0 + 1]!, pos[c0 + 2]!);
        if (va === vb || vb === vc || vc === va) continue;
        triVertsList.push(va, vb, vc);
        faceIdList.push(group.faceId);
      }
    }
  }

  if (triVertsList.length === 0) return null;

  const mesh = new M.Mesh({
    numProp: 3,
    vertProperties: new Float32Array(vertCoords),
    triVerts: new Uint32Array(triVertsList),
    faceID: new Uint32Array(faceIdList),
    runIndex: new Uint32Array([0, triVertsList.length]),
    runOriginalID: new Uint32Array([originalId]),
  });
  mesh.merge();
  try {
    const manifold = new M.Manifold(mesh);
    if (manifold.status() !== 'NoError' || manifold.isEmpty()) {
      manifold.delete();
      return null;
    }
    return manifold;
  } catch {
    return null;
  }
}

/** Build a guaranteed-watertight Manifold for a `solid.text` feature. */
export function buildSolidTextManifold(
  M: ManifoldToplevel,
  spec: MeshTextFeatureSpec,
  hostManifold?: Manifold | null,
): Manifold | null {
  const { frame, text, depth, wrapMode, viewFrame } = spec;
  const isCut = depth < 0;
  const simplified = simplifyTextContours(text.contours);

  // Exact CSG Projected path (`wrapMode === 'view'`):
  // - Emboss (depth > 0): TextBeam ∩ translate(host, +depth * viewNormal)
  // - Cut    (depth < 0): TextBeam \ translate(host,  depth * viewNormal)
  // Guaranteed watertight, razor-sharp across 90° edges, 3-way corners, cylinders, spheres, and organic meshes!
  if (wrapMode === 'view' && viewFrame && hostManifold) {
    const polygons = simplified
      .filter((ring) => ring.length >= 3)
      .map((ring) => ring.map(([u, v]) => [u, v] as [number, number]));
    if (polygons.length === 0) return null;
    const bb = hostManifold.boundingBox();
    const vn = viewFrame.normal;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const cx of [bb.min[0], bb.max[0]]) {
      for (const cy of [bb.min[1], bb.max[1]]) {
        for (const cz of [bb.min[2], bb.max[2]]) {
          const z =
            (cx - viewFrame.origin[0]) * vn[0] +
            (cy - viewFrame.origin[1]) * vn[1] +
            (cz - viewFrame.origin[2]) * vn[2];
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
      }
    }
    if (!Number.isFinite(minZ) || !Number.isFinite(maxZ)) return null;
    const pad = Math.max(2, Math.abs(depth) + 2);
    const zStart = isCut ? minZ + depth - pad : minZ - 1;
    const zEnd = isCut ? maxZ + pad : maxZ + depth + pad;
    const height = zEnd - zStart;
    if (!(height > 1e-4)) return null;

    const cs = new M.CrossSection(polygons, 'EvenOdd');
    try {
      if (cs.isEmpty()) return null;
      const extruded = cs.extrude(height);
      try {
        const shiftedOrigin: Vec3 = [
          viewFrame.origin[0] + vn[0] * zStart,
          viewFrame.origin[1] + vn[1] * zStart,
          viewFrame.origin[2] + vn[2] * zStart,
        ];
        const vOrtho = norm3(cross3(vn, viewFrame.uDir)) ?? viewFrame.vDir;
        const flipV = dot3(vOrtho, viewFrame.vDir) < 0;
        const m4 = frameMat4(
          shiftedOrigin,
          viewFrame.uDir,
          flipV ? scale3(vOrtho, -1) : vOrtho,
          vn,
        );
        const beam = extruded.transform(m4);
        try {
          if (beam.status() !== 'NoError' || beam.isEmpty()) return null;
          const shiftedHost = hostManifold.translate([vn[0] * depth, vn[1] * depth, vn[2] * depth]);
          try {
            const raw = isCut ? beam.subtract(shiftedHost) : beam.intersect(shiftedHost);
            try {
              if (raw.status() !== 'NoError' || raw.isEmpty()) return null;
              return raw.asOriginal();
            } finally {
              raw.delete();
            }
          } finally {
            shiftedHost.delete();
          }
        } finally {
          beam.delete();
        }
      } finally {
        extruded.delete();
      }
    } finally {
      cs.delete();
    }
  }

  // Fast path 1: Smooth curved / compound-fillet / curved↔flat geodesic wrap (zero splits, zero flat facets!)
  const isBodyWrap = usesBodySurfaceWrap(frame, wrapMode) && Boolean(frame.bodyMesh);
  const seedN = seedFrameNormal(frame);
  if (isBodyWrap && frame.bodyMesh) {
    const smoothGrid = buildSmoothGeodesicGrid(
      frame.bodyMesh,
      frame.origin,
      frame.uDir,
      frame.vDir,
      seedN,
      text.bbox.min[0],
      text.bbox.max[0],
      text.bbox.min[1],
      text.bbox.max[1],
    );
    if (smoothGrid) {
      const regions = classifyTextContours(simplified).filter((r) => r.uv.length >= 3);
      if (regions.length > 0) {
        const parts: Manifold[] = [];
        try {
          if (wrapMode === 'curved') {
            const maxEdge = Math.max(0.8, Math.min(1.8, (text.bbox.max[1] - text.bbox.min[1]) * 0.08));
            const zStart = isCut ? depth : -Math.min(1.0, Math.max(0.25, Math.abs(depth) * 0.4));
            const zEnd = isCut ? 0.35 : depth;
            const glyphMeshes = buildConformalCurvedGlyphMeshes(regions, smoothGrid.sample, zStart, zEnd, maxEdge);
            for (const gm of glyphMeshes) {
              const allIdx = new Uint32Array(gm.capIndices.length + gm.wallIndices.length);
              allIdx.set(gm.capIndices, 0);
              allIdx.set(gm.wallIndices, gm.capIndices.length);
              try {
                const gMesh = new M.Mesh({
                  numProp: 3,
                  vertProperties: new Float32Array(gm.positions),
                  triVerts: allIdx,
                });
                const gMan = new M.Manifold(gMesh);
                if (gMan.status() === 'NoError' && !gMan.isEmpty()) parts.push(gMan);
                else gMan.delete();
              } catch {
                // fallback if a degenerate glyph fails direct manifold construction
              }
            }
          } else {
            // Flat letters (`wrapMode === 'flat'`) on curved / compound surface: per-glyph tangent extrusion
            for (const region of regions) {
              let gMinU = Infinity,
                gMaxU = -Infinity,
                gMinV = Infinity,
                gMaxV = -Infinity;
              for (const [u, v] of region.uv) {
                if (u < gMinU) gMinU = u;
                if (u > gMaxU) gMaxU = u;
                if (v < gMinV) gMinV = v;
                if (v > gMaxV) gMaxV = v;
              }
              const cu = (gMinU + gMaxU) * 0.5;
              const cv = (gMinV + gMaxV) * 0.5;
              const at = smoothGrid.sample(cu, cv);
              let sag = 0.25;
              for (const [u, v] of [
                [gMinU, gMinV],
                [gMaxU, gMinV],
                [gMaxU, gMaxV],
                [gMinU, gMaxV],
              ] as [number, number][]) {
                const sp = smoothGrid.sample(u, v).point;
                const drop = dot3(sub3(at.point, sp), at.normal);
                if (drop > sag) sag = drop;
              }
              const sagitta = Math.min(3.5, sag + 0.3);
              const zStart = isCut ? depth : -sagitta;
              const zEnd = isCut ? sagitta : depth;
              const height = zEnd - zStart;
              if (!(height > 1e-5)) continue;
              const rings: [number, number][][] = [
                region.uv.map(([u, v]) => [u - cu, v - cv] as [number, number]),
                ...region.holes
                  .filter((h) => h.length >= 3)
                  .map((h) => h.map(([u, v]) => [u - cu, v - cv] as [number, number])),
              ];
              const cs = new M.CrossSection(rings, 'EvenOdd');
              try {
                if (cs.isEmpty()) continue;
                const extruded = cs.extrude(height);
                try {
                  const shiftedOrigin: Vec3 = [
                    at.point[0] + at.normal[0] * zStart,
                    at.point[1] + at.normal[1] * zStart,
                    at.point[2] + at.normal[2] * zStart,
                  ];
                  const vOrtho = norm3(cross3(at.normal, at.uDir)) ?? at.vDir;
                  const flipV = dot3(vOrtho, at.vDir) < 0;
                  const m4 = frameMat4(
                    shiftedOrigin,
                    at.uDir,
                    flipV ? scale3(vOrtho, -1) : vOrtho,
                    at.normal,
                  );
                  const transformed = extruded.transform(m4);
                  if (transformed.status() === 'NoError' && !transformed.isEmpty()) parts.push(transformed);
                  else transformed.delete();
                } finally {
                  extruded.delete();
                }
              } finally {
                cs.delete();
              }
            }
          }

          if (parts.length > 0) {
            const combined = parts.length === 1 ? parts[0]! : M.Manifold.union(parts);
            if (parts.length > 1) {
              for (const p of parts) p.delete();
            }
            if (combined.status() === 'NoError' && !combined.isEmpty()) {
              const orig = combined.asOriginal();
              combined.delete();
              return orig;
            }
            combined.delete();
          }
        } catch {
          for (const p of parts) p.delete();
        }
      }
    }
  }

  // Fast path 1a: Single planar face (Plane mode, or Wrapped text that fits completely on the starting face).
  const textAnchorUv: [number, number] = [
    (text.bbox.min[0] + text.bbox.max[0]) * 0.5,
    (text.bbox.min[1] + text.bbox.max[1]) * 0.5,
  ];
  const bodyCharts =
    isBodyWrap && frame.bodyMesh
      ? buildUnfoldedFaceCharts(frame.bodyMesh, frame.origin, frame.uDir, frame.vDir, seedN, textAnchorUv)
      : null;
  const seedWasRerooted = Boolean(
    bodyCharts && bodyCharts[0] && dot3(bodyCharts[0].normal, seedN) < 0.999,
  );
  const multiFaceWrap = Boolean(
    bodyCharts &&
      bodyCharts.length > 1 &&
      (seedWasRerooted || !ringsStayOnSeedChart(bodyCharts, simplified)),
  );

  if (
    wrapMode === 'plane' ||
    (frame.kind === 'plane' && wrapMode !== 'view' && !multiFaceWrap)
  ) {
    const polygons = simplified
      .filter((ring) => ring.length >= 3)
      .map((ring) => ring.map(([u, v]) => [u, v] as [number, number]));
    if (polygons.length === 0) return null;
    const zStart = isCut ? depth : -0.25;
    const zEnd = isCut ? 0.25 : depth;
    const height = zEnd - zStart;
    if (!(height > 1e-5)) return null;

    const cs = new M.CrossSection(polygons, 'EvenOdd');
    try {
      if (cs.isEmpty()) return null;
      const extruded = cs.extrude(height);
      try {
        const baseN: Vec3 =
          frame.kind === 'plane' || frame.kind === 'mesh' ? frame.normal : uvToSurface(frame, 0, 0).normal;
        const shiftedOrigin: Vec3 = [
          frame.origin[0] + baseN[0] * zStart,
          frame.origin[1] + baseN[1] * zStart,
          frame.origin[2] + baseN[2] * zStart,
        ];
        // Ensure right-handed frame so Manifold winding stays positive.
        const vOrtho = norm3(cross3(baseN, frame.uDir)) ?? frame.vDir;
        const flipV = dot3(vOrtho, frame.vDir) < 0;
        const m4 = frameMat4(
          shiftedOrigin,
          frame.uDir,
          flipV ? scale3(vOrtho, -1) : vOrtho,
          baseN,
        );
        const transformed = extruded.transform(m4);
        if (transformed.status() !== 'NoError' || transformed.isEmpty()) {
          transformed.delete();
          return null;
        }
        const orig = transformed.asOriginal();
        transformed.delete();
        return orig;
      } finally {
        extruded.delete();
      }
    } finally {
      cs.delete();
    }
  }

  // Fast path 1b: Multi-face polyhedral body wrap (cubes, chamfers, angled faces, 3-way corners).
  // Unfolds on the body surface, extrudes each clipped face piece along its face normal,
  // bridges every convex crease with a sharp miter (default) or radius-`depth` fillet (`Curved letters`),
  // and fills covered 3-way corner vertices cleanly.
  if (multiFaceWrap && bodyCharts) {
    const polygons = simplified
      .filter((ring) => ring.length >= 3)
      .map((ring) => ring.map(([u, v]) => [u, v] as [number, number]));
    if (polygons.length === 0) return null;
    const zStart = isCut ? depth : -0.25;
    const zEnd = isCut ? 0.25 : depth;
    const height = zEnd - zStart;
    if (!(height > 1e-5)) return null;

    const textCS = new M.CrossSection(polygons, 'EvenOdd');
    if (textCS.isEmpty()) {
      textCS.delete();
      return null;
    }

    const clipCreaseAgainstPolygons = (
      a2D: [number, number],
      b2D: [number, number],
    ): Array<[number, number]> => {
      const dx = b2D[0] - a2D[0];
      const dy = b2D[1] - a2D[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-5) return [];
      const ex = dx / len;
      const ey = dy / len;
      const spans: Array<[number, number]> = [];
      for (const yOff of [-1e-3, 1e-3]) {
        const xs: number[] = [];
        for (const ring of polygons) {
          const rn = ring.length;
          for (let i = 0; i < rn; i += 1) {
            const p0 = ring[i]!;
            const p1 = ring[(i + 1) % rn]!;
            const r0x = p0[0] - a2D[0];
            const r0y = p0[1] - a2D[1];
            const r1x = p1[0] - a2D[0];
            const r1y = p1[1] - a2D[1];
            const y0 = -r0x * ey + r0y * ex - yOff;
            const y1 = -r1x * ey + r1y * ex - yOff;
            if ((y0 > 0) !== (y1 > 0)) {
              const s = -y0 / (y1 - y0);
              const x0 = r0x * ex + r0y * ey;
              const x1 = r1x * ex + r1y * ey;
              xs.push((x0 + (x1 - x0) * s) / len);
            }
          }
        }
        xs.sort((u, v) => u - v);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const t0 = Math.max(0, xs[k]!);
          const t1 = Math.min(1, xs[k + 1]!);
          if (t1 - t0 > 1e-4) spans.push([t0, t1]);
        }
      }
      return mergeIntervals1D(spans);
    };

    const parts: Manifold[] = [];
    try {
      for (const chart of bodyCharts) {
        const triPolys: [number, number][][] = [];
        for (const t of chart.triangles2D) {
          const ccw = polyArea2D(t) >= 0 ? t : ([t[0], t[2], t[1]] as typeof t);
          triPolys.push([
            [ccw[0][0], ccw[0][1]],
            [ccw[1][0], ccw[1][1]],
            [ccw[2][0], ccw[2][1]],
          ]);
        }
        if (triPolys.length === 0) continue;
        const chartCS = new M.CrossSection(triPolys, 'NonZero');
        let clipped: ReturnType<typeof textCS.intersect> | null = null;
        try {
          if (chartCS.isEmpty()) continue;
          clipped = textCS.intersect(chartCS);
          if (clipped.isEmpty()) continue;
          const extruded = clipped.extrude(height);
          try {
            const shiftedOrigin: Vec3 = [
              chart.worldOriginAtUv0[0] + chart.normal[0] * zStart,
              chart.worldOriginAtUv0[1] + chart.normal[1] * zStart,
              chart.worldOriginAtUv0[2] + chart.normal[2] * zStart,
            ];
            const vOrtho = norm3(cross3(chart.normal, chart.uDir)) ?? chart.vDir;
            const flipV = dot3(vOrtho, chart.vDir) < 0;
            const m4 = frameMat4(
              shiftedOrigin,
              chart.uDir,
              flipV ? scale3(vOrtho, -1) : vOrtho,
              chart.normal,
            );
            const transformed = extruded.transform(m4);
            if (transformed.status() === 'NoError' && !transformed.isEmpty()) {
              parts.push(transformed);
            } else {
              transformed.delete();
            }
          } finally {
            extruded.delete();
          }
        } finally {
          clipped?.delete();
          chartCS.delete();
        }
      }

      // Add convex 2-face crease bridges + 3-way corner vertex fills (emboss only)
      if (!isCut && depth > 1e-4) {
        const curvedCorners = wrapMode === 'curved';
        const ptKey = (p: Vec3) =>
          `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)},${Math.round(p[2] * 100)}`;
        const seenCrease = new Set<string>();
        const cornerMap = new Map<string, { pos: Vec3; normals: Vec3[]; touchCount: number }>();
        const recordCornerTouch = (pos: Vec3, nA: Vec3, nB: Vec3) => {
          const k = ptKey(pos);
          let entry = cornerMap.get(k);
          if (!entry) {
            entry = { pos, normals: [nA], touchCount: 0 };
            cornerMap.set(k, entry);
          } else if (entry.normals.every((e) => dot3(e, nA) < 0.985)) {
            entry.normals.push(nA);
          }
          if (entry.normals.every((e) => dot3(e, nB) < 0.985)) {
            entry.normals.push(nB);
          }
          entry.touchCount += 1;
        };

        for (const chart of bodyCharts) {
          for (const crease of chart.creaseEdges) {
            if (!crease.convex) continue;
            const kA = ptKey(crease.a3D);
            const kB = ptKey(crease.b3D);
            const ck = kA < kB ? `${kA}|${kB}` : `${kB}|${kA}`;
            if (seenCrease.has(ck)) continue;
            seenCrease.add(ck);

            const spans = clipCreaseAgainstPolygons(crease.a2D, crease.b2D);
            if (spans.length === 0) continue;

            const edgeVec = sub3(crease.b3D, crease.a3D);
            const fullLen = Math.hypot(edgeVec[0], edgeVec[1], edgeVec[2]);
            if (fullLen < 1e-4) continue;
            const zAxis = scale3(edgeVec, 1 / fullLen);
            const nA = chart.normal;
            const nB = crease.neighborNormal;
            const xAxis = norm3(sub3(nA, scale3(zAxis, dot3(nA, zAxis))));
            if (!xAxis) continue;
            const yAxis = norm3(cross3(zAxis, xAxis));
            if (!yAxis) continue;
            const bx = dot3(nB, xAxis) * depth;
            const by = dot3(nB, yAxis) * depth;
            if (Math.abs(by) < 1e-4) continue;

            // Tiny inward embed along the inward bisector so union with host & face pieces is non-coplanar
            const embed = 0.02;
            const bis = norm3([nA[0] + nB[0], nA[1] + nB[1], nA[2] + nB[2]]) ?? xAxis;
            const ox = -dot3(bis, xAxis) * embed;
            const oy = -dot3(bis, yAxis) * embed;

            let section: [number, number][];
            if (!curvedCorners) {
              // Crisp 45° chamfer connecting depth*nA straight to depth*nB (starts right at the plane!)
              section = [
                [ox, oy],
                [depth, 0],
                [bx, by],
              ];
            } else {
              const endAng = Math.atan2(by, bx);
              const arcSteps = 12;
              section = [[ox, oy]];
              for (let k = 0; k <= arcSteps; k += 1) {
                const a = (endAng * k) / arcSteps;
                section.push([Math.cos(a) * depth, Math.sin(a) * depth]);
              }
            }
            if (polyArea2D(section) < 0) section.reverse();

            const secCS = new M.CrossSection([section], 'NonZero');
            try {
              if (secCS.isEmpty()) continue;
              for (const [t0, t1] of spans) {
                const segLen = (t1 - t0) * fullLen;
                if (segLen < 1e-4) continue;
                const ext = secCS.extrude(segLen);
                try {
                  const start3D: Vec3 = [
                    crease.a3D[0] + edgeVec[0] * t0,
                    crease.a3D[1] + edgeVec[1] * t0,
                    crease.a3D[2] + edgeVec[2] * t0,
                  ];
                  const t = ext.transform(frameMat4(start3D, xAxis, yAxis, zAxis));
                  if (t.status() === 'NoError' && !t.isEmpty()) parts.push(t);
                  else t.delete();
                } finally {
                  ext.delete();
                }
                if (t0 <= 0.02) recordCornerTouch(crease.a3D, nA, nB);
                if (t1 >= 0.98) recordCornerTouch(crease.b3D, nA, nB);
              }
            } finally {
              secCS.delete();
            }
          }
        }

        // Fill every 3-way corner vertex where >= 2 convex crease bridges meet
        for (const entry of cornerMap.values()) {
          if (entry.touchCount < 2 || entry.normals.length < 3) continue;
          const fill = buildCornerFillMesh(entry.pos, entry.normals, depth, curvedCorners, 0.02);
          if (!fill) continue;
          try {
            const cMesh = new M.Mesh({
              numProp: 3,
              vertProperties: new Float32Array(fill.positions),
              triVerts: new Uint32Array(fill.indices),
            });
            const cMan = new M.Manifold(cMesh);
            if (cMan.status() === 'NoError' && !cMan.isEmpty()) parts.push(cMan);
            else cMan.delete();
          } catch {
            // ignore degenerate corner
          }
        }
      }

      if (parts.length === 0) return null;
      const combined: Manifold = parts.length === 1 ? parts[0]! : M.Manifold.union(parts);
      if (parts.length > 1) {
        for (const p of parts) p.delete();
      }
      if (combined.status() !== 'NoError' || combined.isEmpty()) {
        combined.delete();
        return null;
      }

      const orig = combined.asOriginal();
      combined.delete();
      return orig;
    } catch {
      for (const p of parts) p.delete();
      return null;
    } finally {
      textCS.delete();
    }
  }

  // Fast path 2: Flat-wrapped glyphs on curved surface — per-glyph tangent CrossSection.extrude.
  if (wrapMode === 'flat' && frame.kind !== 'plane') {
    const regions = classifyTextContours(simplified).filter((r) => r.uv.length >= 3);
    if (regions.length === 0) return null;
    const parts: Manifold[] = [];
    try {
      for (const region of regions) {
        let minU = Infinity;
        let maxU = -Infinity;
        let minV = Infinity;
        let maxV = -Infinity;
        for (const [u, v] of region.uv) {
          if (u < minU) minU = u;
          if (u > maxU) maxU = u;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
        const cu = (minU + maxU) * 0.5;
        const cv = (minV + maxV) * 0.5;
        const halfSpan = Math.max(maxU - minU, maxV - minV) * 0.5;
        const sagitta =
          frame.kind === 'cylinder' || frame.kind === 'sphere'
            ? Math.min(
                frame.radius * 0.85,
                Math.max(
                  0.4,
                  frame.radius - Math.sqrt(Math.max(0, frame.radius * frame.radius - halfSpan * halfSpan)) + 0.35,
                ),
              )
            : Math.max(0.45, Math.min(3, halfSpan * 0.3));
        const at = uvToSurface(frame, cu, cv);
        const ahead = uvToSurface(frame, cu + 0.1, cv);
        const xRaw = sub3(ahead.point, at.point);
        const xAxis = norm3(sub3(xRaw, scale3(at.normal, dot3(xRaw, at.normal)))) ?? frame.uDir;
        const yAxis = norm3(cross3(at.normal, xAxis)) ?? frame.vDir;
        const zStart = isCut ? depth : -sagitta;
        const zEnd = isCut ? sagitta : depth;
        const height = zEnd - zStart;
        if (!(height > 1e-5)) continue;

        const polys: [number, number][][] = [
          region.uv.map(([u, v]) => [u - cu, v - cv]),
          ...region.holes.map((h) => h.map(([u, v]) => [u - cu, v - cv] as [number, number])),
        ];
        const cs = new M.CrossSection(polys, 'EvenOdd');
        try {
          if (cs.isEmpty()) continue;
          const ext = cs.extrude(height);
          try {
            const shiftedOrigin: Vec3 = [
              at.point[0] + at.normal[0] * zStart,
              at.point[1] + at.normal[1] * zStart,
              at.point[2] + at.normal[2] * zStart,
            ];
            const placed = ext.transform(frameMat4(shiftedOrigin, xAxis, yAxis, at.normal));
            if (placed.status() === 'NoError' && !placed.isEmpty()) {
              parts.push(placed);
            } else {
              placed.delete();
            }
          } finally {
            ext.delete();
          }
        } finally {
          cs.delete();
        }
      }
      if (parts.length === 0) return null;
      const combined = parts.length === 1 ? parts[0]! : M.Manifold.union(parts);
      if (parts.length > 1) {
        for (const p of parts) p.delete();
      }
      const orig = combined.asOriginal();
      combined.delete();
      return orig;
    } catch {
      for (const p of parts) p.delete();
      return null;
    }
  }

  // Curved / View-projected path: build subdivided surface mesh and weld into a Manifold.
  const geom = buildSurfaceTextPreviewGeometry(frame, text, depth, {
    wrapMode,
    viewFrame: viewFrame ?? null,
  });
  try {
    const posAttr = geom.getAttribute('position');
    if (!posAttr || posAttr.count < 3) return null;
    const positions = new Float32Array(posAttr.array as ArrayLike<number>);
    const origId = M.Manifold.reserveIDs(1);
    const m =
      buildWeldedManifold(M, [{ positions, faceId: 1 }], origId, 1e-4) ??
      buildWeldedManifold(M, [{ positions, faceId: 1 }], origId, 5e-4);
    if (!m) return null;
    const orig = m.asOriginal();
    m.delete();
    return orig;
  } finally {
    geom.dispose();
  }
}

/** Compute a GeomSignature with true area-weighted centroid and bbox for a Mesh-mode face. */
function computeMeshFaceSignature(
  geomType: string,
  positions: Float32Array,
  indices: Uint32Array,
): GeomSignature {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let totalArea = 0;
  let cx = 0, cy = 0, cz = 0;
  let nx = 0, ny = 0, nz = 0;

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const ia = indices[i]! * 3;
    const ib = indices[i + 1]! * 3;
    const ic = indices[i + 2]! * 3;
    const ax = positions[ia]!, ay = positions[ia + 1]!, az = positions[ia + 2]!;
    const bx = positions[ib]!, by = positions[ib + 1]!, bz = positions[ib + 2]!;
    const cx0 = positions[ic]!, cy0 = positions[ic + 1]!, cz0 = positions[ic + 2]!;
    if (ax < minX) minX = ax; if (ax > maxX) maxX = ax;
    if (ay < minY) minY = ay; if (ay > maxY) maxY = ay;
    if (az < minZ) minZ = az; if (az > maxZ) maxZ = az;
    if (bx < minX) minX = bx; if (bx > maxX) maxX = bx;
    if (by < minY) minY = by; if (by > maxY) maxY = by;
    if (bz < minZ) minZ = bz; if (bz > maxZ) maxZ = bz;
    if (cx0 < minX) minX = cx0; if (cx0 > maxX) maxX = cx0;
    if (cy0 < minY) minY = cy0; if (cy0 > maxY) maxY = cy0;
    if (cz0 < minZ) minZ = cz0; if (cz0 > maxZ) maxZ = cz0;

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx0 - ax, acy = cy0 - ay, acz = cz0 - az;
    const tx = aby * acz - abz * acy;
    const ty = abz * acx - abx * acz;
    const tz = abx * acy - aby * acx;
    const area2 = Math.hypot(tx, ty, tz);
    if (area2 > 1e-12) {
      const area = area2 * 0.5;
      totalArea += area;
      cx += ((ax + bx + cx0) / 3) * area;
      cy += ((ay + by + cy0) / 3) * area;
      cz += ((az + bz + cz0) / 3) * area;
      nx += tx;
      ny += ty;
      nz += tz;
    }
  }

  if (totalArea > 1e-12) {
    cx /= totalArea;
    cy /= totalArea;
    cz /= totalArea;
  } else if (minX <= maxX) {
    cx = (minX + maxX) * 0.5;
    cy = (minY + maxY) * 0.5;
    cz = (minZ + maxZ) * 0.5;
  }
  const nLen = Math.hypot(nx, ny, nz) || 1;
  return {
    entity: 'face',
    geomType: (geomType === 'plane' ? 'plane' : 'freeform') as GeomSignature['geomType'],
    frame: [cx, cy, cz, nx / nLen, ny / nLen, nz / nLen],
    centroid: [cx, cy, cz],
    size: totalArea,
    bbox: minX <= maxX ? [minX, minY, minZ, maxX, maxY, maxZ] : [0, 0, 0, 0, 0, 0],
    neighborNames: [],
  };
}

/**
 * Split a mesh feature's triangles into individual CAD-like faces (flood-filled across
 * shared edges with dihedral angle <= creaseAngleDeg), so every disconnected letter/SVG
 * island, every flat cap/floor, and every side wall is its own individually pickable and
 * colorable `TessellatedFaceMesh` — identical to B-Rep.
 */
function splitTrianglesIntoIndividualFaces(
  bodyId: string,
  featureId: string,
  vertProperties: Float32Array,
  numProp: number,
  triList: [number, number, number][],
  creaseAngleDeg = 32,
): TessellatedFaceMesh[] {
  const triCount = triList.length;
  if (triCount === 0) return [];
  const cosLimit = Math.cos((creaseAngleDeg * Math.PI) / 180);

  // Compute unit triangle normals
  const triNormals = new Float32Array(triCount * 3);
  const edgeToTris = new Map<string, number[]>();
  for (let t = 0; t < triCount; t += 1) {
    const [ia, ib, ic] = triList[t]!;
    const ax = vertProperties[ia * numProp]!;
    const ay = vertProperties[ia * numProp + 1]!;
    const az = vertProperties[ia * numProp + 2]!;
    const bx = vertProperties[ib * numProp]!;
    const by = vertProperties[ib * numProp + 1]!;
    const bz = vertProperties[ib * numProp + 2]!;
    const cx = vertProperties[ic * numProp]!;
    const cy = vertProperties[ic * numProp + 1]!;
    const cz = vertProperties[ic * numProp + 2]!;
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz) || 1;
    triNormals[t * 3] = nx / len;
    triNormals[t * 3 + 1] = ny / len;
    triNormals[t * 3 + 2] = nz / len;

    const verts = [ia, ib, ic];
    for (let e = 0; e < 3; e += 1) {
      const u = verts[e]!;
      const v = verts[(e + 1) % 3]!;
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      let arr = edgeToTris.get(key);
      if (!arr) {
        arr = [t];
        edgeToTris.set(key, arr);
      } else {
        arr.push(t);
      }
    }
  }

  // Flood-fill connected smooth patches
  const visited = new Uint8Array(triCount);
  const faces: TessellatedFaceMesh[] = [];
  let patchIdx = 0;

  for (let start = 0; start < triCount; start += 1) {
    if (visited[start]) continue;
    visited[start] = 1;
    const queue = [start];
    const patchTris: [number, number, number][] = [];
    const n0x = triNormals[start * 3]!;
    const n0y = triNormals[start * 3 + 1]!;
    const n0z = triNormals[start * 3 + 2]!;
    let allCoplanar = true;

    for (let q = 0; q < queue.length; q += 1) {
      const t = queue[q]!;
      const tri = triList[t]!;
      patchTris.push(tri);
      const tnx = triNormals[t * 3]!;
      const tny = triNormals[t * 3 + 1]!;
      const tnz = triNormals[t * 3 + 2]!;
      if (tnx * n0x + tny * n0y + tnz * n0z < 0.999) allCoplanar = false;

      for (let e = 0; e < 3; e += 1) {
        const u = tri[e]!;
        const v = tri[(e + 1) % 3]!;
        const key = u < v ? `${u}:${v}` : `${v}:${u}`;
        const adj = edgeToTris.get(key);
        if (!adj) continue;
        for (const nt of adj) {
          if (visited[nt]) continue;
          const nnx = triNormals[nt * 3]!;
          const nny = triNormals[nt * 3 + 1]!;
          const nnz = triNormals[nt * 3 + 2]!;
          if (tnx * nnx + tny * nny + tnz * nnz >= cosLimit) {
            visited[nt] = 1;
            queue.push(nt);
          }
        }
      }
    }

    const bufs = buildCrispFaceBuffers(vertProperties, numProp, patchTris, creaseAngleDeg);
    const geomType = allCoplanar ? 'plane' : 'mesh';
    faces.push({
      faceName: `${featureId}/mesh`,
      pickToken: `${bodyId}::${featureId}/mesh#${patchIdx++}`,
      signature: computeMeshFaceSignature(geomType, bufs.positions, bufs.indices),
      geomType,
      isMeshFeature: true,
      positions: bufs.positions,
      normals: bufs.normals,
      indices: bufs.indices,
    });
  }

  return faces;
}

/**
 * Compute crisp crease-aware vertex normals and split vertices across sharp creases
 * (> creaseAngleDeg) so flat faces have exact flat shading and curved faces stay smooth.
 */
function buildCrispFaceBuffers(
  vertProperties: Float32Array,
  numProp: number,
  triList: [number, number, number][],
  creaseAngleDeg = 32,
): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const cosLimit = Math.cos((creaseAngleDeg * Math.PI) / 180);
  const triCount = triList.length;
  const triNormals = new Float32Array(triCount * 3);
  const vertTris = new Map<number, number[]>();

  for (let t = 0; t < triCount; t += 1) {
    const [ia, ib, ic] = triList[t]!;
    const ax = vertProperties[ia * numProp]!;
    const ay = vertProperties[ia * numProp + 1]!;
    const az = vertProperties[ia * numProp + 2]!;
    const bx = vertProperties[ib * numProp]!;
    const by = vertProperties[ib * numProp + 1]!;
    const bz = vertProperties[ib * numProp + 2]!;
    const cx = vertProperties[ic * numProp]!;
    const cy = vertProperties[ic * numProp + 1]!;
    const cz = vertProperties[ic * numProp + 2]!;
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz) || 1;
    triNormals[t * 3] = nx / len;
    triNormals[t * 3 + 1] = ny / len;
    triNormals[t * 3 + 2] = nz / len;

    for (const vi of [ia, ib, ic]) {
      let arr = vertTris.get(vi);
      if (!arr) {
        arr = [];
        vertTris.set(vi, arr);
      }
      arr.push(t);
    }
  }

  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);
  const indices = new Uint32Array(triCount * 3);

  for (let t = 0; t < triCount; t += 1) {
    const tri = triList[t]!;
    const tnx = triNormals[t * 3]!;
    const tny = triNormals[t * 3 + 1]!;
    const tnz = triNormals[t * 3 + 2]!;
    for (let k = 0; k < 3; k += 1) {
      const vi = tri[k]!;
      const outV = t * 3 + k;
      positions[outV * 3] = vertProperties[vi * numProp]!;
      positions[outV * 3 + 1] = vertProperties[vi * numProp + 1]!;
      positions[outV * 3 + 2] = vertProperties[vi * numProp + 2]!;

      let sx = tnx;
      let sy = tny;
      let sz = tnz;
      const neighbors = vertTris.get(vi);
      if (neighbors && neighbors.length > 1) {
        for (const nt of neighbors) {
          if (nt === t) continue;
          const nnx = triNormals[nt * 3]!;
          const nny = triNormals[nt * 3 + 1]!;
          const nnz = triNormals[nt * 3 + 2]!;
          if (tnx * nnx + tny * nny + tnz * nnz >= cosLimit) {
            sx += nnx;
            sy += nny;
            sz += nnz;
          }
        }
      }
      const slen = Math.hypot(sx, sy, sz) || 1;
      normals[outV * 3] = sx / slen;
      normals[outV * 3 + 1] = sy / slen;
      normals[outV * 3 + 2] = sz / slen;
      indices[outV] = outV;
    }
  }

  return { positions, normals, indices };
}

/**
 * Extract crisp CAD edge polylines for mesh-mode text features:
 * finds edges touching at least one mesh-text triangle that are either a sharp crease
 * (> creaseAngleDeg) or a seam between a mesh-text triangle and a host body triangle,
 * then chains connected edges into clean polylines so Three.js `THREE.Line` never
 * draws jump-lines across disconnected segments.
 */
function extractMeshFeatureEdges(
  outMesh: Mesh,
  triOwner: (number | string)[],
  creaseAngleDeg = 38,
): Map<string, Float32Array[]> {
  const cosLimit = Math.cos((creaseAngleDeg * Math.PI) / 180);
  const { vertProperties, triVerts, numProp } = outMesh;
  const triCount = Math.floor(triVerts.length / 3);
  const triNormals = new Float32Array(triCount * 3);

  for (let t = 0; t < triCount; t += 1) {
    const ia = triVerts[t * 3]!;
    const ib = triVerts[t * 3 + 1]!;
    const ic = triVerts[t * 3 + 2]!;
    const ax = vertProperties[ia * numProp]!;
    const ay = vertProperties[ia * numProp + 1]!;
    const az = vertProperties[ia * numProp + 2]!;
    const bx = vertProperties[ib * numProp]!;
    const by = vertProperties[ib * numProp + 1]!;
    const bz = vertProperties[ib * numProp + 2]!;
    const cx = vertProperties[ic * numProp]!;
    const cy = vertProperties[ic * numProp + 1]!;
    const cz = vertProperties[ic * numProp + 2]!;
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz) || 1;
    triNormals[t * 3] = nx / len;
    triNormals[t * 3 + 1] = ny / len;
    triNormals[t * 3 + 2] = nz / len;
  }

  // Map undirected edge (lo, hi) -> adjacent triangles
  const edgeMap = new Map<string, [number, number, number[]]>();
  for (let t = 0; t < triCount; t += 1) {
    const verts = [triVerts[t * 3]!, triVerts[t * 3 + 1]!, triVerts[t * 3 + 2]!];
    for (let e = 0; e < 3; e += 1) {
      const a = verts[e]!;
      const b = verts[(e + 1) % 3]!;
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = `${lo}:${hi}`;
      let entry = edgeMap.get(key);
      if (!entry) {
        entry = [lo, hi, [t]];
        edgeMap.set(key, entry);
      } else {
        entry[2].push(t);
      }
    }
  }

  // Collect undirected graph edges per featureId
  const edgesByFeature = new Map<string, [number, number][]>();
  for (const [lo, hi, tris] of edgeMap.values()) {
    let textFeat: string | null = null;
    for (const t of tris) {
      const owner = triOwner[t];
      if (typeof owner === 'string') {
        textFeat = owner;
        break;
      }
    }
    if (!textFeat) continue;

    let isFeatureEdge = tris.length !== 2;
    if (!isFeatureEdge) {
      const t0 = tris[0]!;
      const t1 = tris[1]!;
      const o0 = triOwner[t0];
      const o1 = triOwner[t1];
      if (o0 !== o1) {
        isFeatureEdge = true;
      } else {
        const d =
          triNormals[t0 * 3]! * triNormals[t1 * 3]! +
          triNormals[t0 * 3 + 1]! * triNormals[t1 * 3 + 1]! +
          triNormals[t0 * 3 + 2]! * triNormals[t1 * 3 + 2]!;
        if (d < cosLimit) isFeatureEdge = true;
      }
    }
    if (!isFeatureEdge) continue;

    let list = edgesByFeature.get(textFeat);
    if (!list) {
      list = [];
      edgesByFeature.set(textFeat, list);
    }
    list.push([lo, hi]);
  }

  // Chain connected segments into continuous polylines (stopping at degree != 2 junctions).
  const result = new Map<string, Float32Array[]>();
  for (const [featId, edges] of edgesByFeature) {
    const adj = new Map<number, number[]>();
    for (let i = 0; i < edges.length; i += 1) {
      const [u, v] = edges[i]!;
      let lu = adj.get(u);
      if (!lu) {
        lu = [];
        adj.set(u, lu);
      }
      lu.push(i);
      let lv = adj.get(v);
      if (!lv) {
        lv = [];
        adj.set(v, lv);
      }
      lv.push(i);
    }

    const used = new Uint8Array(edges.length);
    const polylines: Float32Array[] = [];

    const toFloat32 = (chain: number[]): Float32Array => {
      const arr = new Float32Array(chain.length * 3);
      for (let i = 0; i < chain.length; i += 1) {
        const vi = chain[i]!;
        arr[i * 3] = vertProperties[vi * numProp]!;
        arr[i * 3 + 1] = vertProperties[vi * numProp + 1]!;
        arr[i * 3 + 2] = vertProperties[vi * numProp + 2]!;
      }
      return arr;
    };

    const walkFrom = (startVert: number, firstEdgeIdx: number): number[] => {
      used[firstEdgeIdx] = 1;
      const [eu, ev] = edges[firstEdgeIdx]!;
      let cur = eu === startVert ? ev : eu;
      const chain = [startVert, cur];
      while (true) {
        if (cur === startVert) break; // closed loop
        const inc = adj.get(cur);
        if (!inc || inc.length !== 2) break; // endpoint or junction
        const nextEdgeIdx = used[inc[0]!] ? (used[inc[1]!] ? -1 : inc[1]!) : inc[0]!;
        if (nextEdgeIdx < 0) break;
        used[nextEdgeIdx] = 1;
        const [nu, nv] = edges[nextEdgeIdx]!;
        cur = nu === cur ? nv : nu;
        chain.push(cur);
      }
      return chain;
    };

    // Pass 1: start from junctions / endpoints (degree != 2) so open chains trace completely.
    for (const [v, inc] of adj) {
      if (inc.length === 2) continue;
      for (const eIdx of inc) {
        if (used[eIdx]) continue;
        polylines.push(toFloat32(walkFrom(v, eIdx)));
      }
    }
    // Pass 2: remaining unused edges belong to pure closed loops (every vertex has degree 2).
    for (let eIdx = 0; eIdx < edges.length; eIdx += 1) {
      if (used[eIdx]) continue;
      const [u] = edges[eIdx]!;
      polylines.push(toFloat32(walkFrom(u, eIdx)));
    }

    if (polylines.length > 0) result.set(featId, polylines);
  }
  return result;
}

/**
 * Apply one or more Mesh-mode `solid.text` features onto a tessellated B-Rep solid.
 * Preserves every original B-Rep face's identity and adds crisp faces + edges for each text feature.
 */
export function applyMeshSolidTextToSolid(
  M: ManifoldToplevel,
  solid: TessellatedSolid,
  specs: readonly MeshTextFeatureSpec[],
): { solid: TessellatedSolid; errors: Map<string, string> } {
  const errors = new Map<string, string>();
  if (specs.length === 0) return { solid, errors };

  const bodyOrigId = M.Manifold.reserveIDs(1);
  const faceGroups = solid.faces.map((f, idx) => ({
    positions: f.positions,
    indices: f.indices,
    faceId: idx + 1,
  }));

  const initial =
    buildWeldedManifold(M, faceGroups, bodyOrigId, 1e-5) ??
    buildWeldedManifold(M, faceGroups, bodyOrigId, 1e-4);

  if (!initial) {
    // Fallback for non-manifold imported meshes: report error for cuts, append raw mesh for joins.
    const extraFaces: TessellatedFaceMesh[] = [];
    for (const spec of specs) {
      if (spec.depth < 0) {
        errors.set(spec.featureId, 'Host body mesh is not watertight for mesh-mode cut.');
        continue;
      }
      const geom = buildSurfaceTextPreviewGeometry(spec.frame, spec.text, spec.depth, {
        wrapMode: spec.wrapMode,
        viewFrame: spec.viewFrame ?? null,
      });
      const posAttr = geom.getAttribute('position');
      const nrmAttr = geom.getAttribute('normal');
      if (posAttr && nrmAttr && posAttr.count >= 3) {
        const indices = new Uint32Array(posAttr.count);
        for (let i = 0; i < posAttr.count; i += 1) indices[i] = i;
        extraFaces.push({
          faceName: `${spec.featureId}/mesh`,
          pickToken: `${solid.bodyId}::${spec.featureId}/mesh`,
          geomType: 'mesh',
          isMeshFeature: true,
          positions: new Float32Array(posAttr.array as ArrayLike<number>),
          normals: new Float32Array(nrmAttr.array as ArrayLike<number>),
          indices,
        });
      }
      geom.dispose();
    }
    return {
      solid: extraFaces.length > 0 ? { ...solid, faces: [...solid.faces, ...extraFaces] } : solid,
      errors,
    };
  }

  let current: Manifold = initial;

  const origIdToFeature = new Map<number, string>();
  let appliedAny = false;

  try {
    for (const spec of specs) {
      const tool = buildSolidTextManifold(M, spec, current);
      if (!tool) {
        errors.set(spec.featureId, 'Could not build watertight mesh for text contours.');
        continue;
      }
      const toolOrigId = tool.originalID();
      origIdToFeature.set(toolOrigId, spec.featureId);
      try {
        const next = spec.depth < 0 ? current.subtract(tool) : current.add(tool);
        if (next.status() !== 'NoError' || next.isEmpty()) {
          next.delete();
          errors.set(spec.featureId, 'Mesh boolean failed for text feature.');
        } else {
          current.delete();
          current = next;
          appliedAny = true;
        }
      } catch (err) {
        errors.set(
          spec.featureId,
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        tool.delete();
      }
    }

    if (!appliedAny) return { solid, errors };

    const outMesh = current.getMesh();
    const { vertProperties, triVerts, numProp, runIndex, runOriginalID, faceID } = outMesh;
    const triCount = Math.floor(triVerts.length / 3);
    const triOwner: (number | string)[] = new Array(triCount);

    // Group output triangles by original B-Rep face index OR mesh text featureId.
    const origFaceTris = new Map<number, [number, number, number][]>();
    const textFeatTris = new Map<string, [number, number, number][]>();

    for (let r = 0; r < runOriginalID.length; r += 1) {
      const origId = runOriginalID[r]!;
      const triStart = Math.floor(runIndex[r]! / 3);
      const triEnd = Math.floor(runIndex[r + 1]! / 3);
      const textFeatId = origIdToFeature.get(origId);

      for (let t = triStart; t < triEnd; t += 1) {
        const tri: [number, number, number] = [
          triVerts[t * 3]!,
          triVerts[t * 3 + 1]!,
          triVerts[t * 3 + 2]!,
        ];
        if (textFeatId) {
          triOwner[t] = textFeatId;
          let list = textFeatTris.get(textFeatId);
          if (!list) {
            list = [];
            textFeatTris.set(textFeatId, list);
          }
          list.push(tri);
        } else {
          const fIdx = (faceID[t] ?? 1) - 1;
          const clampedIdx = fIdx >= 0 && fIdx < solid.faces.length ? fIdx : 0;
          triOwner[t] = clampedIdx;
          let list = origFaceTris.get(clampedIdx);
          if (!list) {
            list = [];
            origFaceTris.set(clampedIdx, list);
          }
          list.push(tri);
        }
      }
    }

    const nextFaces: TessellatedFaceMesh[] = [];
    for (let fIdx = 0; fIdx < solid.faces.length; fIdx += 1) {
      const tris = origFaceTris.get(fIdx);
      if (!tris || tris.length === 0) continue;
      const src = solid.faces[fIdx]!;
      const isCurved = src.geomType !== 'plane';
      const bufs = buildCrispFaceBuffers(vertProperties, numProp, tris, isCurved ? 65 : 35);
      // For analytic cylinders, compute exact radial normals so the surface stays mirror-smooth.
      if (src.cylinder) {
        const { origin: co, axis: ca } = src.cylinder;
        const axLen = Math.hypot(ca[0], ca[1], ca[2]) || 1;
        const ax = ca[0] / axLen;
        const ay = ca[1] / axLen;
        const az = ca[2] / axLen;
        for (let vi = 0; vi < bufs.positions.length; vi += 3) {
          const rx = bufs.positions[vi]! - co[0];
          const ry = bufs.positions[vi + 1]! - co[1];
          const rz = bufs.positions[vi + 2]! - co[2];
          const proj = rx * ax + ry * ay + rz * az;
          let nx = rx - proj * ax;
          let ny = ry - proj * ay;
          let nz = rz - proj * az;
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen > 1e-6) {
            nx /= nLen;
            ny /= nLen;
            nz /= nLen;
            // Preserve inward vs outward orientation from triangle normal
            const dotOrig = nx * bufs.normals[vi]! + ny * bufs.normals[vi + 1]! + nz * bufs.normals[vi + 2]!;
            const sign = dotOrig < 0 ? -1 : 1;
            bufs.normals[vi] = nx * sign;
            bufs.normals[vi + 1] = ny * sign;
            bufs.normals[vi + 2] = nz * sign;
          }
        }
      }
      nextFaces.push({
        ...src,
        kernelFaceIndex: undefined,
        positions: bufs.positions,
        normals: bufs.normals,
        indices: bufs.indices,
      });
    }

    for (const [featId, tris] of textFeatTris) {
      if (tris.length === 0) continue;
      nextFaces.push(
        ...splitTrianglesIntoIndividualFaces(solid.bodyId, featId, vertProperties, numProp, tris, 38),
      );
    }

    const edgePolylines = extractMeshFeatureEdges(outMesh, triOwner, 38);
    const nextEdges: TessellatedEdgeWire[] = solid.edges.slice();
    for (const [featId, polylines] of edgePolylines) {
      for (let i = 0; i < polylines.length; i += 1) {
        nextEdges.push({
          edgeName: `${featId}/mesh_edge_${i}`,
          points: polylines[i]!,
        });
      }
    }

    return {
      solid: {
        ...solid,
        faces: nextFaces,
        edges: nextEdges,
        volume: current.volume(),
      },
      errors,
    };
  } finally {
    current.delete();
  }
}

/**
 * Apply Mesh-mode `solid.text` features directly to a 3D Print mesh `{ positions, indices }`
 * so STL/3MF export produces a watertight manifold mesh without needing B-Rep conversion.
 */
export function applyMeshSolidTextToPrintMesh(
  M: ManifoldToplevel,
  mesh: { positions: Float32Array; indices: Uint32Array },
  specs: readonly MeshTextFeatureSpec[],
): { positions: Float32Array; indices: Uint32Array } {
  if (specs.length === 0) return mesh;
  const origId = M.Manifold.reserveIDs(1);
  const initial =
    buildWeldedManifold(M, [{ positions: mesh.positions, indices: mesh.indices, faceId: 1 }], origId, 1e-5) ??
    buildWeldedManifold(M, [{ positions: mesh.positions, indices: mesh.indices, faceId: 1 }], origId, 1e-4);
  if (!initial) return mesh;
  let current: Manifold = initial;

  let appliedAny = false;
  try {
    for (const spec of specs) {
      const tool = buildSolidTextManifold(M, spec, current);
      if (!tool) continue;
      try {
        const next = spec.depth < 0 ? current.subtract(tool) : current.add(tool);
        if (next.status() === 'NoError' && !next.isEmpty()) {
          current.delete();
          current = next;
          appliedAny = true;
        } else {
          next.delete();
        }
      } catch {
        // Skip failed tool, keep current manifold intact
      } finally {
        tool.delete();
      }
    }
    if (!appliedAny) return mesh;
    const out = current.getMesh();
    const vCount = Math.floor(out.vertProperties.length / out.numProp);
    const positions = new Float32Array(vCount * 3);
    if (out.numProp === 3) {
      positions.set(out.vertProperties);
    } else {
      for (let i = 0; i < vCount; i += 1) {
        positions[i * 3] = out.vertProperties[i * out.numProp]!;
        positions[i * 3 + 1] = out.vertProperties[i * out.numProp + 1]!;
        positions[i * 3 + 2] = out.vertProperties[i * out.numProp + 2]!;
      }
    }
    const indices = new Uint32Array(out.triVerts);
    return { positions, indices };
  } finally {
    current.delete();
  }
}


/** Build a guaranteed-watertight Manifold for a Mesh-mode `solid.extrude` feature. */
export function buildExtrudeManifold(
  M: ManifoldToplevel,
  spec: MeshExtrudeFeatureSpec,
): Manifold | null {
  const height = spec.zEnd - spec.zStart;
  if (!(height > 1e-6)) return null;
  const parts: Manifold[] = [];
  try {
    for (const group of spec.groups) {
      if (group.loops.length === 0) continue;
      // Build each selected loop (outer + its own holes) independently and union them,
      // so adjacent or nested selected SVG loops never XOR-cancel each other under EvenOdd.
      const loopSections: ReturnType<typeof M.CrossSection.union>[] = [];
      try {
        for (const loop of group.loops) {
          const polys: [number, number][][] = [loop.outer, ...loop.holes];
          const ls = new M.CrossSection(polys, 'EvenOdd');
          if (!ls.isEmpty()) {
            loopSections.push(ls);
          } else {
            ls.delete();
          }
        }
        if (loopSections.length === 0) continue;
        const cs = loopSections.length === 1 ? loopSections[0]! : M.CrossSection.union(loopSections);
        if (loopSections.length > 1) {
          for (const ls of loopSections) ls.delete();
        }
        try {
          if (cs.isEmpty()) continue;
          const ext = cs.extrude(height);
          try {
            const shiftedOrigin: Vec3 = [
              group.origin[0] + group.normal[0] * spec.zStart,
              group.origin[1] + group.normal[1] * spec.zStart,
              group.origin[2] + group.normal[2] * spec.zStart,
            ];
            const placed = ext.transform(frameMat4(shiftedOrigin, group.uDir, group.vDir, group.normal));
            if (placed.status() === 'NoError' && !placed.isEmpty()) {
              parts.push(placed);
            } else {
              placed.delete();
            }
          } finally {
            ext.delete();
          }
        } finally {
          cs.delete();
        }
      } catch {
        for (const ls of loopSections) ls.delete();
      }
    }
    if (parts.length === 0) return null;
    const combined = parts.length === 1 ? parts[0]! : M.Manifold.union(parts);
    if (parts.length > 1) {
      for (const p of parts) p.delete();
    }
    const orig = combined.asOriginal();
    combined.delete();
    return orig;
  } catch {
    for (const p of parts) p.delete();
    return null;
  }
}

/** Convert a standalone Manifold into a complete TessellatedSolid with crisp normals and chained CAD edges. */
function buildStandaloneMeshSolid(
  bodyId: string,
  featureId: string,
  manifold: Manifold,
): TessellatedSolid {
  const outMesh = manifold.getMesh();
  const { vertProperties, triVerts, numProp } = outMesh;
  const triCount = Math.floor(triVerts.length / 3);
  const tris: [number, number, number][] = new Array(triCount);
  const triOwner: (number | string)[] = new Array(triCount);
  for (let t = 0; t < triCount; t += 1) {
    tris[t] = [triVerts[t * 3]!, triVerts[t * 3 + 1]!, triVerts[t * 3 + 2]!];
    triOwner[t] = featureId;
  }
  const faces = splitTrianglesIntoIndividualFaces(bodyId, featureId, vertProperties, numProp, tris, 38);
  const edgePolylines = extractMeshFeatureEdges(outMesh, triOwner, 38).get(featureId) ?? [];
  const edges: TessellatedEdgeWire[] = edgePolylines.map((points, i) => ({
    edgeName: `${featureId}/mesh_edge_${i}`,
    points,
  }));
  return {
    bodyId,
    faces,
    edges,
    volume: manifold.volume(),
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: createEmptyNameTable(),
  };
}

function solidBbox(solid: TessellatedSolid): { min: Vec3; max: Vec3 } | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let any = false;
  for (const f of solid.faces) {
    const p = f.positions;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i]!;
      const y = p[i + 1]!;
      const z = p[i + 2]!;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
      any = true;
    }
  }
  return any ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
}

function boxesOverlap(a: { min: Vec3; max: Vec3 }, b: { min: Vec3; max: Vec3 }, pad = 1e-3): boolean {
  return (
    a.min[0] <= b.max[0] + pad &&
    a.max[0] >= b.min[0] - pad &&
    a.min[1] <= b.max[1] + pad &&
    a.max[1] >= b.min[1] - pad &&
    a.min[2] <= b.max[2] + pad &&
    a.max[2] >= b.min[2] - pad
  );
}

/** Apply a single Manifold boolean (`add` or `subtract`) onto a TessellatedSolid, preserving B-Rep faces & smooth normals. */
export function applySingleManifoldOpToSolid(
  M: ManifoldToplevel,
  solid: TessellatedSolid,
  featureId: string,
  tool: Manifold,
  op: 'add' | 'subtract',
): { solid: TessellatedSolid; error?: string } {
  const bodyOrigId = M.Manifold.reserveIDs(1);
  const faceGroups = solid.faces.map((f, idx) => ({
    positions: f.positions,
    indices: f.indices,
    faceId: idx + 1,
  }));
  const current =
    buildWeldedManifold(M, faceGroups, bodyOrigId, 1e-5) ??
    buildWeldedManifold(M, faceGroups, bodyOrigId, 1e-4) ??
    buildWeldedManifold(M, faceGroups, bodyOrigId, 1e-3);
  if (!current) {
    return { solid, error: 'Host body mesh is not watertight for mesh-mode boolean.' };
  }

  const toolOrigId = tool.originalID();
  let result: Manifold | null = null;
  try {
    result = op === 'subtract' ? current.subtract(tool) : current.add(tool);
    if (result.status() !== 'NoError' || result.isEmpty()) {
      result.delete();
      result = null;
      return { solid, error: 'Mesh boolean produced an empty or invalid solid.' };
    }

    const outMesh = result.getMesh();
    const { vertProperties, triVerts, numProp, runIndex, runOriginalID, faceID } = outMesh;
    const triCount = Math.floor(triVerts.length / 3);
    const triOwner: (number | string)[] = new Array(triCount);
    const origFaceTris = new Map<number, [number, number, number][]>();
    const featTris: [number, number, number][] = [];

    for (let r = 0; r < runOriginalID.length; r += 1) {
      const origId = runOriginalID[r]!;
      const triStart = Math.floor(runIndex[r]! / 3);
      const triEnd = Math.floor(runIndex[r + 1]! / 3);
      const isTool = origId === toolOrigId;
      for (let t = triStart; t < triEnd; t += 1) {
        const tri: [number, number, number] = [
          triVerts[t * 3]!,
          triVerts[t * 3 + 1]!,
          triVerts[t * 3 + 2]!,
        ];
        if (isTool) {
          triOwner[t] = featureId;
          featTris.push(tri);
        } else {
          const fIdx = (faceID[t] ?? 1) - 1;
          const clampedIdx = fIdx >= 0 && fIdx < solid.faces.length ? fIdx : 0;
          triOwner[t] = clampedIdx;
          let list = origFaceTris.get(clampedIdx);
          if (!list) {
            list = [];
            origFaceTris.set(clampedIdx, list);
          }
          list.push(tri);
        }
      }
    }

    const nextFaces: TessellatedFaceMesh[] = [];
    for (let fIdx = 0; fIdx < solid.faces.length; fIdx += 1) {
      const tris = origFaceTris.get(fIdx);
      if (!tris || tris.length === 0) continue;
      const src = solid.faces[fIdx]!;
      const isCurved = src.geomType !== 'plane';
      const bufs = buildCrispFaceBuffers(vertProperties, numProp, tris, isCurved ? 65 : 35);
      if (src.cylinder) {
        const { origin: co, axis: ca } = src.cylinder;
        const axLen = Math.hypot(ca[0], ca[1], ca[2]) || 1;
        const ax = ca[0] / axLen;
        const ay = ca[1] / axLen;
        const az = ca[2] / axLen;
        for (let vi = 0; vi < bufs.positions.length; vi += 3) {
          const rx = bufs.positions[vi]! - co[0];
          const ry = bufs.positions[vi + 1]! - co[1];
          const rz = bufs.positions[vi + 2]! - co[2];
          const proj = rx * ax + ry * ay + rz * az;
          let nx = rx - proj * ax;
          let ny = ry - proj * ay;
          let nz = rz - proj * az;
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen > 1e-6) {
            nx /= nLen;
            ny /= nLen;
            nz /= nLen;
            const dotOrig = nx * bufs.normals[vi]! + ny * bufs.normals[vi + 1]! + nz * bufs.normals[vi + 2]!;
            const sign = dotOrig < 0 ? -1 : 1;
            bufs.normals[vi] = nx * sign;
            bufs.normals[vi + 1] = ny * sign;
            bufs.normals[vi + 2] = nz * sign;
          }
        }
      }
      nextFaces.push({
        ...src,
        kernelFaceIndex: undefined,
        positions: bufs.positions,
        normals: bufs.normals,
        indices: bufs.indices,
      });
    }

    if (featTris.length > 0) {
      nextFaces.push(
        ...splitTrianglesIntoIndividualFaces(solid.bodyId, featureId, vertProperties, numProp, featTris, 38),
      );
    }

    const polylines = extractMeshFeatureEdges(outMesh, triOwner, 38).get(featureId) ?? [];
    const nextEdges: TessellatedEdgeWire[] = solid.edges.slice();
    for (let i = 0; i < polylines.length; i += 1) {
      nextEdges.push({
        edgeName: `${featureId}/mesh_edge_${i}`,
        points: polylines[i]!,
      });
    }

    return {
      solid: {
        ...solid,
        faces: nextFaces,
        edges: nextEdges,
        volume: result.volume(),
      },
    };
  } catch (err) {
    return { solid, error: err instanceof Error ? err.message : String(err) };
  } finally {
    result?.delete();
    current.delete();
  }
}

/**
 * Planar 2D fallback for Mesh-mode `solid.extrude` when the host B-Rep solid's display
 * tessellation has T-junctions (e.g. heavily chamfered/filleted multi-hundred-face parts)
 * that reject whole-body 3D Manifold construction.
 *
 * - For `join`: appends the watertight extruded boss directly onto the solid with crisp edges.
 * - For `cut`: punches exact 2D Clipper2 holes out of any coplanar planar host faces,
 *   and inserts the inward-facing cavity walls + bottom floor + crisp chained CAD edges.
 */
function applyPlanarExtrudeFallbackToSolid(
  M: ManifoldToplevel,
  solid: TessellatedSolid,
  spec: MeshExtrudeFeatureSpec,
  tool: Manifold,
): { solid: TessellatedSolid; error?: string } {
  if (spec.operation === 'join') {
    const boss = buildStandaloneMeshSolid(solid.bodyId, spec.featureId, tool);
    return {
      solid: {
        ...solid,
        faces: [...solid.faces, ...boss.faces],
        edges: [...solid.edges, ...boss.edges],
        volume: solid.volume + boss.volume,
      },
    };
  }

  // Cut fallback: punch exact 2D holes in coplanar planar host faces & insert inward cavity.
  const nextFaces = solid.faces.slice();
  const nextEdges = solid.edges.slice();
  let cutVolume = 0;
  let cutAnyFace = false;

  for (const group of spec.groups) {
    if (group.loops.length === 0) continue;
    const { origin, uDir, vDir, normal } = group;
    const planeD = dot3(origin, normal);

    // Build combined 2D CrossSection of this group's selected loops
    const loopSections: ReturnType<typeof M.CrossSection.union>[] = [];
    let cutCS: ReturnType<typeof M.CrossSection.union> | null = null;
    try {
      for (const loop of group.loops) {
        const ls = new M.CrossSection([loop.outer, ...loop.holes], 'EvenOdd');
        if (!ls.isEmpty()) loopSections.push(ls);
        else ls.delete();
      }
      if (loopSections.length === 0) continue;
      cutCS = loopSections.length === 1 ? loopSections[0]! : M.CrossSection.union(loopSections);
      if (loopSections.length > 1) {
        for (const ls of loopSections) ls.delete();
      }
      if (cutCS.isEmpty()) continue;

      // Determine cavity depth into the host face along -normal (or +normal depending on cut direction).
      // Entry plane is at z=0 in group frame; cavity spans from entry plane to the deeper end.
      const cutIntoNeg = spec.zStart < -1e-6;
      const depthEnd = cutIntoNeg ? spec.zStart : spec.zEnd;
      const absDepth = Math.abs(depthEnd);
      if (!(absDepth > 1e-6)) continue;

      const toUv = (x: number, y: number, z: number): [number, number] => {
        const dx = x - origin[0];
        const dy = y - origin[1];
        const dz = z - origin[2];
        return [
          dx * uDir[0] + dy * uDir[1] + dz * uDir[2],
          dx * vDir[0] + dy * vDir[1] + dz * vDir[2],
        ];
      };
      const fromUvZ = (u: number, v: number, z: number): Vec3 => [
        origin[0] + uDir[0] * u + vDir[0] * v + normal[0] * z,
        origin[1] + uDir[1] * u + vDir[1] * v + normal[1] * z,
        origin[2] + uDir[2] * u + vDir[2] * v + normal[2] * z,
      ];

      // Find coplanar planar host faces on `solid` and punch exact 2D holes out of them.
      for (let fIdx = 0; fIdx < nextFaces.length; fIdx += 1) {
        const face = nextFaces[fIdx]!;
        if (face.geomType !== 'plane' || face.isMeshFeature) continue;
        if (face.positions.length < 9 || face.indices.length < 3) continue;
        // Check face normal alignment and coplanarity
        const fnx = face.normals[0]!;
        const fny = face.normals[1]!;
        const fnz = face.normals[2]!;
        const nDot = fnx * normal[0] + fny * normal[1] + fnz * normal[2];
        if (Math.abs(nDot) < 0.999) continue;
        const fx0 = face.positions[0]!;
        const fy0 = face.positions[1]!;
        const fz0 = face.positions[2]!;
        if (Math.abs(fx0 * normal[0] + fy0 * normal[1] + fz0 * normal[2] - planeD) > 0.004) continue;

        // Extract exact 2D boundary loops of the planar host face from its triangle mesh
        // (half-edges that appear only once form the exact outer + inner hole contours).
        const pos = face.positions;
        const idx = face.indices;
        const invQ = 1e4;
        const vMap = new Map<string, number>();
        const uvs: [number, number][] = [];
        const getV = (vi: number): number => {
          const [u, v] = toUv(pos[vi * 3]!, pos[vi * 3 + 1]!, pos[vi * 3 + 2]!);
          const key = `${Math.round(u * invQ)},${Math.round(v * invQ)}`;
          const hit = vMap.get(key);
          if (hit !== undefined) return hit;
          const id = uvs.length;
          vMap.set(key, id);
          uvs.push([u, v]);
          return id;
        };
        const dirEdges = new Set<string>();
        const edgeList: [number, number][] = [];
        for (let t = 0; t + 2 < idx.length; t += 3) {
          let a = getV(idx[t]!);
          let b = getV(idx[t + 1]!);
          let c = getV(idx[t + 2]!);
          if (a === b || b === c || c === a) continue;
          // Ensure CCW in 2D (u, v)
          const area2 =
            (uvs[b]![0] - uvs[a]![0]) * (uvs[c]![1] - uvs[a]![1]) -
            (uvs[b]![1] - uvs[a]![1]) * (uvs[c]![0] - uvs[a]![0]);
          if (area2 < 0) {
            const tmp = b;
            b = c;
            c = tmp;
          }
          const triE: [number, number][] = [[a, b], [b, c], [c, a]];
          for (const [u, v] of triE) {
            const rev = `${v}:${u}`;
            if (dirEdges.has(rev)) {
              dirEdges.delete(rev);
            } else {
              dirEdges.add(`${u}:${v}`);
            }
          }
        }
        for (const k of dirEdges) {
          const sep = k.indexOf(':');
          edgeList.push([Number(k.slice(0, sep)), Number(k.slice(sep + 1))]);
        }
        // Chain boundary directed edges into closed polygons
        const nextMap = new Map<number, number[]>();
        for (const [u, v] of edgeList) {
          let arr = nextMap.get(u);
          if (!arr) {
            arr = [];
            nextMap.set(u, arr);
          }
          arr.push(v);
        }
        const hostPolys: [number, number][][] = [];
        const visitedEdges = new Set<string>();
        for (const [startU, startV] of edgeList) {
          const eKey = `${startU}:${startV}`;
          if (visitedEdges.has(eKey)) continue;
          const poly: [number, number][] = [uvs[startU]!];
          visitedEdges.add(eKey);
          let cur = startV;
          let guard = 0;
          while (cur !== startU && guard < 20000) {
            guard += 1;
            poly.push(uvs[cur]!);
            const outs = nextMap.get(cur);
            if (!outs || outs.length === 0) break;
            let nextV = -1;
            for (const cand of outs) {
              if (!visitedEdges.has(`${cur}:${cand}`)) {
                nextV = cand;
                break;
              }
            }
            if (nextV < 0) break;
            visitedEdges.add(`${cur}:${nextV}`);
            cur = nextV;
          }
          if (poly.length >= 3) hostPolys.push(poly);
        }
        if (hostPolys.length === 0) continue;

        const hostCS = new M.CrossSection(hostPolys, 'EvenOdd');
        try {
          if (hostCS.isEmpty()) continue;
          const overlapCS = hostCS.intersect(cutCS);
          const overlapArea = overlapCS.area();
          if (overlapArea <= 1e-6) {
            overlapCS.delete();
            continue;
          }
          const punchedCS = hostCS.subtract(cutCS);
          try {
            const punchedPolys = punchedCS.toPolygons();
            const tris = M.triangulate(punchedPolys);
            const flatPts: [number, number][] = [];
            for (const p of punchedPolys) {
              for (const pt of p) flatPts.push(pt);
            }
            if (tris.length > 0 && flatPts.length >= 3) {
              const flipTri = nDot < 0;
              const newPos = new Float32Array(flatPts.length * 3);
              const newNrm = new Float32Array(flatPts.length * 3);
              const nSign = flipTri ? -1 : 1;
              for (let vi = 0; vi < flatPts.length; vi += 1) {
                const w = fromUvZ(flatPts[vi]![0], flatPts[vi]![1], 0);
                newPos[vi * 3] = w[0];
                newPos[vi * 3 + 1] = w[1];
                newPos[vi * 3 + 2] = w[2];
                newNrm[vi * 3] = normal[0] * nSign;
                newNrm[vi * 3 + 1] = normal[1] * nSign;
                newNrm[vi * 3 + 2] = normal[2] * nSign;
              }
              const newIdx = new Uint32Array(tris.length * 3);
              for (let t = 0; t < tris.length; t += 1) {
                const [a, b, c] = tris[t]!;
                newIdx[t * 3] = a;
                newIdx[t * 3 + 1] = flipTri ? c : b;
                newIdx[t * 3 + 2] = flipTri ? b : c;
              }
              nextFaces[fIdx] = {
                ...face,
                kernelFaceIndex: undefined,
                positions: newPos,
                normals: newNrm,
                indices: newIdx,
              };
            }

            // Build individual cavity floor face per disconnected island (so each SVG ray/letter
            // is independently pickable and colorable in Appearance, identical to B-Rep!), plus
            // side walls and crisp rim/floor edge polylines.
            const floorNormalSign = cutIntoNeg ? 1 : -1;
            const flipFloor = floorNormalSign < 0;
            const islands = overlapCS.decompose();
            let edgeCounter = nextEdges.filter((e) => e.edgeName.startsWith(`${spec.featureId}/`)).length;
            let patchCounter = nextFaces.filter((f) => f.faceName === `${spec.featureId}/mesh`).length;
            try {
              for (const island of islands) {
                const islandPolys = island.toPolygons();
                const floorTris = M.triangulate(islandPolys);
                const floorPts: [number, number][] = [];
                for (const p of islandPolys) {
                  for (const pt of p) floorPts.push(pt);
                }
                if (floorTris.length > 0 && floorPts.length >= 3) {
                  const fPos = new Float32Array(floorPts.length * 3);
                  const fNrm = new Float32Array(floorPts.length * 3);
                  for (let vi = 0; vi < floorPts.length; vi += 1) {
                    const w = fromUvZ(floorPts[vi]![0], floorPts[vi]![1], depthEnd);
                    fPos[vi * 3] = w[0];
                    fPos[vi * 3 + 1] = w[1];
                    fPos[vi * 3 + 2] = w[2];
                    fNrm[vi * 3] = normal[0] * floorNormalSign;
                    fNrm[vi * 3 + 1] = normal[1] * floorNormalSign;
                    fNrm[vi * 3 + 2] = normal[2] * floorNormalSign;
                  }
                  const fIdxArr = new Uint32Array(floorTris.length * 3);
                  for (let t = 0; t < floorTris.length; t += 1) {
                    const [a, b, c] = floorTris[t]!;
                    fIdxArr[t * 3] = a;
                    fIdxArr[t * 3 + 1] = flipFloor ? c : b;
                    fIdxArr[t * 3 + 2] = flipFloor ? b : c;
                  }
                  nextFaces.push({
                    faceName: `${spec.featureId}/mesh`,
                    pickToken: `${solid.bodyId}::${spec.featureId}/mesh#${patchCounter++}`,
                    signature: computeMeshFaceSignature('plane', fPos, fIdxArr),
                    geomType: 'plane',
                    isMeshFeature: true,
                    positions: fPos,
                    normals: fNrm,
                    indices: fIdxArr,
                  });
                }

                // Side walls + top rim & bottom edge polylines for each contour in this island
                const wallPos: number[] = [];
                const wallNrm: number[] = [];
                const wallIdx: number[] = [];
                for (const ring of islandPolys) {
                  if (ring.length < 3) continue;
                  const rimCoords = new Float32Array((ring.length + 1) * 3);
                  const botCoords = new Float32Array((ring.length + 1) * 3);
                  for (let i = 0; i < ring.length; i += 1) {
                    const a = ring[i]!;
                    const b = ring[(i + 1) % ring.length]!;
                    const aTop = fromUvZ(a[0], a[1], 0);
                    const bTop = fromUvZ(b[0], b[1], 0);
                    const aBot = fromUvZ(a[0], a[1], depthEnd);
                    const bBot = fromUvZ(b[0], b[1], depthEnd);

                    rimCoords[i * 3] = aTop[0];
                    rimCoords[i * 3 + 1] = aTop[1];
                    rimCoords[i * 3 + 2] = aTop[2];
                    botCoords[i * 3] = aBot[0];
                    botCoords[i * 3 + 1] = aBot[1];
                    botCoords[i * 3 + 2] = aBot[2];

                    // Side quad facing inward into the carved cavity
                    const e1 = sub3(bTop, aTop);
                    const e2 = sub3(aBot, aTop);
                    const wn = norm3(cross3(e2, e1)) ?? normal;
                    const wBase = wallPos.length / 3;
                    wallPos.push(
                      aTop[0], aTop[1], aTop[2],
                      bTop[0], bTop[1], bTop[2],
                      bBot[0], bBot[1], bBot[2],
                      aBot[0], aBot[1], aBot[2],
                    );
                    for (let k = 0; k < 4; k += 1) wallNrm.push(wn[0], wn[1], wn[2]);
                    wallIdx.push(wBase, wBase + 2, wBase + 1, wBase, wBase + 3, wBase + 2);
                  }
                  rimCoords[ring.length * 3] = rimCoords[0]!;
                  rimCoords[ring.length * 3 + 1] = rimCoords[1]!;
                  rimCoords[ring.length * 3 + 2] = rimCoords[2]!;
                  botCoords[ring.length * 3] = botCoords[0]!;
                  botCoords[ring.length * 3 + 1] = botCoords[1]!;
                  botCoords[ring.length * 3 + 2] = botCoords[2]!;
                  nextEdges.push({
                    edgeName: `${spec.featureId}/mesh_edge_${edgeCounter++}`,
                    points: rimCoords,
                  });
                  nextEdges.push({
                    edgeName: `${spec.featureId}/mesh_edge_${edgeCounter++}`,
                    points: botCoords,
                  });
                }
                if (wallIdx.length > 0) {
                  const wPosArr = new Float32Array(wallPos);
                  const wIdxArr = new Uint32Array(wallIdx);
                  nextFaces.push({
                    faceName: `${spec.featureId}/mesh`,
                    pickToken: `${solid.bodyId}::${spec.featureId}/mesh#${patchCounter++}`,
                    signature: computeMeshFaceSignature('mesh', wPosArr, wIdxArr),
                    geomType: 'mesh',
                    isMeshFeature: true,
                    positions: wPosArr,
                    normals: new Float32Array(wallNrm),
                    indices: wIdxArr,
                  });
                }
              }
            } finally {
              for (const island of islands) island.delete();
            }

            cutVolume += overlapArea * absDepth;
            cutAnyFace = true;
          } finally {
            punchedCS.delete();
            overlapCS.delete();
          }
        } finally {
          hostCS.delete();
        }
      }
    } finally {
      cutCS?.delete();
    }
  }

  if (!cutAnyFace) {
    return { solid, error: 'Host body mesh is not watertight for mesh-mode boolean.' };
  }

  return {
    solid: {
      ...solid,
      faces: nextFaces,
      edges: nextEdges,
      volume: Math.max(0, solid.volume - cutVolume),
    },
  };
}

/**
 * Apply all active Mesh-mode features (`solid.text` and profile `solid.extrude`) in timeline order
 * onto the tessellated solids array, updating `reports` in place.
 */
export function applyMeshFeaturesToSolids(
  M: ManifoldToplevel,
  doc: DocumentModel,
  limit: number,
  ctx: EvalContext,
  solids: TessellatedSolid[],
  reports: FeatureReport[],
): void {
  const specs = collectMeshFeatureSpecs(doc, limit, ctx);
  const endLimit = Math.min(limit, doc.features.length);
  const meshPluginFeatures: FeatureNode[] = [];
  for (let i = 0; i < endLimit; i += 1) {
    const f = doc.features[i];
    if (f && !f.suppressed && f.type === 'plugin.feature' && f.params.renderMode === 'mesh') {
      meshPluginFeatures.push(f);
    }
  }
  if (specs.length === 0 && meshPluginFeatures.length === 0) return;

  const reportById = new Map<string, number>();
  for (let i = 0; i < reports.length; i += 1) {
    reportById.set(reports[i]!.id, i);
  }

  const updateReport = (featureId: string, bodyIds: string[], error?: string) => {
    const idx = reportById.get(featureId);
    if (idx === undefined) return;
    const rep = reports[idx]!;
    if (rep.status === 'error') return;
    if (error) {
      reports[idx] = { ...rep, status: 'warning', statusMessage: error };
      return;
    }
    const prefix = `${featureId}/`;
    const edgeNames: string[] = [];
    for (const bid of bodyIds) {
      const s = solids.find((item) => item.bodyId === bid);
      if (!s) continue;
      for (const e of s.edges) {
        if (e.edgeName.startsWith(prefix)) edgeNames.push(e.edgeName);
      }
    }
    reports[idx] = {
      ...rep,
      faceNames: [`${featureId}/mesh`],
      edgeNames,
      bodyIds,
    };
  };

  for (const spec of specs) {
    if (spec.kind === 'solid.text') {
      const sIdx = solids.findIndex((s) => s.bodyId === spec.bodyId);
      if (sIdx < 0) continue;
      const applied = applyMeshSolidTextToSolid(M, solids[sIdx]!, [spec]);
      solids[sIdx] = applied.solid;
      updateReport(spec.featureId, [spec.bodyId], applied.errors.get(spec.featureId));
      continue;
    }

    // Mesh-mode solid.extrude
    const tool = buildExtrudeManifold(M, spec);
    if (!tool) {
      updateReport(spec.featureId, [], 'Could not build watertight mesh for extrude profiles.');
      continue;
    }

    try {
      const targetIdx = solids.findIndex((s) => s.bodyId === spec.bodyId);
      if (spec.operation === 'new' || (spec.operation === 'join' && targetIdx < 0)) {
        const standalone = buildStandaloneMeshSolid(spec.bodyId, spec.featureId, tool);
        if (targetIdx >= 0) solids[targetIdx] = standalone;
        else solids.push(standalone);
        updateReport(spec.featureId, [spec.bodyId]);
        continue;
      }

      if (spec.operation === 'join') {
        let res = applySingleManifoldOpToSolid(M, solids[targetIdx]!, spec.featureId, tool, 'add');
        if (res.error) {
          res = applyPlanarExtrudeFallbackToSolid(M, solids[targetIdx]!, spec, tool);
        }
        solids[targetIdx] = res.solid;
        updateReport(spec.featureId, [spec.bodyId], res.error);
        continue;
      }

      // operation === 'cut'
      const toolBox = tool.boundingBox();
      const explicitSet = spec.explicitBodies ? new Set(spec.explicitBodies) : null;
      const candidateIndices: number[] = [];
      for (let i = 0; i < solids.length; i += 1) {
        const s = solids[i]!;
        if (explicitSet && !explicitSet.has(s.bodyId)) continue;
        if (!explicitSet && spec.onlyBody && s.bodyId !== spec.bodyId) continue;
        const sb = solidBbox(s);
        if (sb && boxesOverlap(sb, toolBox)) {
          candidateIndices.push(i);
        }
      }
      if (candidateIndices.length === 0 && targetIdx >= 0) {
        candidateIndices.push(targetIdx);
      }
      if (candidateIndices.length === 0) {
        updateReport(spec.featureId, [], 'Cut needs a body.');
        continue;
      }
      const touched: string[] = [];
      let lastErr: string | undefined;
      for (const idx of candidateIndices) {
        let res = applySingleManifoldOpToSolid(M, solids[idx]!, spec.featureId, tool, 'subtract');
        if (res.error) {
          res = applyPlanarExtrudeFallbackToSolid(M, solids[idx]!, spec, tool);
        }
        if (res.error) lastErr = res.error;
        else {
          solids[idx] = res.solid;
          touched.push(res.solid.bodyId);
        }
      }
      updateReport(spec.featureId, touched, touched.length > 0 ? undefined : lastErr);
    } finally {
      tool.delete();
    }
  }

  for (const feat of meshPluginFeatures) {
    const res = evaluatePluginFeatureToManifolds(M, doc, feat, ctx);
    if (!res) continue;
    if (!res.ok) {
      updateReport(feat.id, [], res.error);
      continue;
    }
    try {
      if (res.operation === 'addBodies') {
        const createdIds: string[] = [];
        for (const part of res.parts) {
          if (part.operation === 'join' && part.targetBodyId) {
            const joinIdx = solids.findIndex((s) => s.bodyId === part.targetBodyId);
            if (joinIdx >= 0) {
              const opRes = applySingleManifoldOpToSolid(M, solids[joinIdx]!, feat.id, part.manifold, 'add');
              solids[joinIdx] = opRes.solid;
              createdIds.push(solids[joinIdx]!.bodyId);
              continue;
            }
          }
          const standalone = buildStandaloneMeshSolid(part.bodyId, feat.id, part.manifold);
          const existingIdx = solids.findIndex((s) => s.bodyId === part.bodyId);
          if (existingIdx >= 0) solids[existingIdx] = standalone;
          else solids.push(standalone);
          createdIds.push(part.bodyId);
        }
        updateReport(feat.id, createdIds);
        continue;
      }
      const first = res.parts[0];
      if (!first) continue;
      const targetId = res.targetBodyId ?? first.bodyId;
      const targetIdx = solids.findIndex((s) => s.bodyId === targetId);
      if (res.operation === 'new_body' || (res.operation === 'join' && targetIdx < 0)) {
        const standalone = buildStandaloneMeshSolid(first.bodyId, feat.id, first.manifold);
        const existingIdx = solids.findIndex((s) => s.bodyId === first.bodyId);
        if (existingIdx >= 0) solids[existingIdx] = standalone;
        else solids.push(standalone);
        updateReport(feat.id, [first.bodyId]);
        continue;
      }
      if (res.operation === 'join') {
        const opRes = applySingleManifoldOpToSolid(M, solids[targetIdx]!, feat.id, first.manifold, 'add');
        solids[targetIdx] = opRes.solid;
        updateReport(feat.id, [solids[targetIdx]!.bodyId], opRes.error);
        continue;
      }
      if (res.operation === 'cut') {
        const toolBox = first.manifold.boundingBox();
        const candidateIndices: number[] = [];
        for (let i = 0; i < solids.length; i += 1) {
          const sb = solidBbox(solids[i]!);
          if (sb && boxesOverlap(sb, toolBox)) candidateIndices.push(i);
        }
        if (candidateIndices.length === 0 && targetIdx >= 0) candidateIndices.push(targetIdx);
        const touched: string[] = [];
        let lastErr: string | undefined;
        for (const idx of candidateIndices) {
          const opRes = applySingleManifoldOpToSolid(M, solids[idx]!, feat.id, first.manifold, 'subtract');
          if (opRes.error) lastErr = opRes.error;
          else {
            solids[idx] = opRes.solid;
            touched.push(opRes.solid.bodyId);
          }
        }
        updateReport(feat.id, touched, touched.length > 0 ? undefined : lastErr);
        continue;
      }
      // Fallback: standalone body
      const standalone = buildStandaloneMeshSolid(first.bodyId, feat.id, first.manifold);
      solids.push(standalone);
      updateReport(feat.id, [first.bodyId]);
    } finally {
      for (const part of res.parts) {
        try { part.manifold.delete(); } catch { /* ignore */ }
      }
    }
  }
}

/**
 * Apply all active Mesh-mode features (`solid.text` and profile `solid.extrude`) in timeline order
 * to the 3D Print meshes array (including creating standalone mesh bodies when requested).
 */
export function applyMeshFeaturesToPrintMeshes(
  M: ManifoldToplevel,
  doc: DocumentModel,
  limit: number,
  ctx: EvalContext,
  meshes: { bodyId: string; positions: Float32Array; indices: Uint32Array }[],
  wantedBodyIds: ReadonlySet<string>,
): void {
  const specs = collectMeshFeatureSpecs(doc, limit, ctx);
  const endLimit = Math.min(limit, doc.features.length);
  const meshPluginFeatures: FeatureNode[] = [];
  for (let i = 0; i < endLimit; i += 1) {
    const f = doc.features[i];
    if (f && !f.suppressed && f.type === 'plugin.feature' && f.params.renderMode === 'mesh') {
      meshPluginFeatures.push(f);
    }
  }
  if (specs.length === 0 && meshPluginFeatures.length === 0) return;

  const manifoldToRaw = (m: Manifold): { positions: Float32Array; indices: Uint32Array } => {
    const out = m.getMesh();
    const vCount = Math.floor(out.vertProperties.length / out.numProp);
    const positions = new Float32Array(vCount * 3);
    if (out.numProp === 3) {
      positions.set(out.vertProperties);
    } else {
      for (let i = 0; i < vCount; i += 1) {
        positions[i * 3] = out.vertProperties[i * out.numProp]!;
        positions[i * 3 + 1] = out.vertProperties[i * out.numProp + 1]!;
        positions[i * 3 + 2] = out.vertProperties[i * out.numProp + 2]!;
      }
    }
    return { positions, indices: new Uint32Array(out.triVerts) };
  };

  const applyToolToRaw = (
    raw: { positions: Float32Array; indices: Uint32Array },
    tool: Manifold,
    op: 'add' | 'subtract',
  ): { positions: Float32Array; indices: Uint32Array } => {
    const origId = M.Manifold.reserveIDs(1);
    const current =
      buildWeldedManifold(M, [{ positions: raw.positions, indices: raw.indices, faceId: 1 }], origId, 1e-5) ??
      buildWeldedManifold(M, [{ positions: raw.positions, indices: raw.indices, faceId: 1 }], origId, 1e-4);
    if (!current) return raw;
    let next: Manifold | null = null;
    try {
      next = op === 'subtract' ? current.subtract(tool) : current.add(tool);
      if (next.status() === 'NoError' && !next.isEmpty()) {
        return manifoldToRaw(next);
      }
      return raw;
    } catch {
      return raw;
    } finally {
      next?.delete();
      current.delete();
    }
  };

  for (const spec of specs) {
    if (spec.kind === 'solid.text') {
      const idx = meshes.findIndex((m) => m.bodyId === spec.bodyId);
      if (idx < 0) continue;
      meshes[idx] = {
        bodyId: spec.bodyId,
        ...applyMeshSolidTextToPrintMesh(M, meshes[idx]!, [spec]),
      };
      continue;
    }

    const tool = buildExtrudeManifold(M, spec);
    if (!tool) continue;
    try {
      const targetIdx = meshes.findIndex((m) => m.bodyId === spec.bodyId);
      if (spec.operation === 'new' || (spec.operation === 'join' && targetIdx < 0)) {
        if (wantedBodyIds.has(spec.bodyId)) {
          const raw = manifoldToRaw(tool);
          if (targetIdx >= 0) meshes[targetIdx] = { bodyId: spec.bodyId, ...raw };
          else meshes.push({ bodyId: spec.bodyId, ...raw });
        }
        continue;
      }
      if (spec.operation === 'join') {
        meshes[targetIdx] = {
          bodyId: spec.bodyId,
          ...applyToolToRaw(meshes[targetIdx]!, tool, 'add'),
        };
        continue;
      }
      // cut
      const explicitSet = spec.explicitBodies ? new Set(spec.explicitBodies) : null;
      for (let i = 0; i < meshes.length; i += 1) {
        const m = meshes[i]!;
        if (explicitSet && !explicitSet.has(m.bodyId)) continue;
        if (!explicitSet && spec.onlyBody && m.bodyId !== spec.bodyId) continue;
        meshes[i] = { bodyId: m.bodyId, ...applyToolToRaw(m, tool, 'subtract') };
      }
    } finally {
      tool.delete();
    }
  }

  for (const feat of meshPluginFeatures) {
    const res = evaluatePluginFeatureToManifolds(M, doc, feat, ctx);
    if (!res || !res.ok) continue;
    try {
      if (res.operation === 'addBodies') {
        for (const part of res.parts) {
          if (part.operation === 'join' && part.targetBodyId) {
            const joinIdx = meshes.findIndex((m) => m.bodyId === part.targetBodyId);
            if (joinIdx >= 0) {
              meshes[joinIdx] = {
                bodyId: part.targetBodyId,
                ...applyToolToRaw(meshes[joinIdx]!, part.manifold, 'add'),
              };
              continue;
            }
          }
          if (!wantedBodyIds.has(part.bodyId)) continue;
          const raw = manifoldToRaw(part.manifold);
          const idx = meshes.findIndex((m) => m.bodyId === part.bodyId);
          if (idx >= 0) meshes[idx] = { bodyId: part.bodyId, ...raw };
          else meshes.push({ bodyId: part.bodyId, ...raw });
        }
        continue;
      }
      const first = res.parts[0];
      if (!first) continue;
      const targetId = res.targetBodyId ?? first.bodyId;
      const targetIdx = meshes.findIndex((m) => m.bodyId === targetId);
      if (res.operation === 'new_body' || (res.operation === 'join' && targetIdx < 0)) {
        if (wantedBodyIds.has(first.bodyId)) {
          const raw = manifoldToRaw(first.manifold);
          const idx = meshes.findIndex((m) => m.bodyId === first.bodyId);
          if (idx >= 0) meshes[idx] = { bodyId: first.bodyId, ...raw };
          else meshes.push({ bodyId: first.bodyId, ...raw });
        }
        continue;
      }
      if (res.operation === 'join') {
        meshes[targetIdx] = {
          bodyId: targetId,
          ...applyToolToRaw(meshes[targetIdx]!, first.manifold, 'add'),
        };
        continue;
      }
      if (res.operation === 'cut') {
        for (let i = 0; i < meshes.length; i += 1) {
          const m = meshes[i]!;
          meshes[i] = { bodyId: m.bodyId, ...applyToolToRaw(m, first.manifold, 'subtract') };
        }
      }
    } finally {
      for (const part of res.parts) {
        try { part.manifold.delete(); } catch { /* ignore */ }
      }
    }
  }
}
