/**
 * Fast Main-Thread Three.js Preview Renderer for Declarative Plugins (`src/plugins/fastPreview.ts`).
 *
 * Runs `plugin.build(inputs, fastApi)` synchronously in < 0.1 ms:
 *   - If the plugin only emits primitives/transforms (`box`, `cylinder`, `sphere`, `torus`,
 *     `translate`, `scale`), renders them directly as crisp Three.js preview meshes with
 *     zero Web Worker round-trips (smooth, responsive live dragging).
 *   - If the plugin calls a B-Rep boolean (`fuse`, `cut`, `intersect`), returns `null` so
 *     the session falls back to the Geometry Worker's `regeneratePreview`.
 *
 * Also renders native Step 2 point-snap dots and 2D footprint marquee rectangles on the plane.
 */
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { buildLoftPreviewGeometry } from '../viewport/loftPreviewMesh';
import { computeAlignTransform } from '../solid/alignMath';
import type { DocumentModel } from '../core/document/types';
import { angleDeg, lengthMm, parameterContext, type ExpressionInput } from '../core/expressions/parameters';
import { SKETCH_CURVE_WIDTH, SKETCH_HIGHLIGHT_WIDTH, sketchHighlightColor } from '../sketch/style';
import type { TangentCurve2D } from '../sketch/circle';
import { totalPathLength, trimPolylineByLength } from '../solid/pathPick';
import { encodeQrMatrix, traceQrIslands } from './qrEncode';
import { evaluateSketchPlugin, sampleSketchCurvesToWorld } from './sketchPluginEval';
import { themeColor } from '../ui/theme';
import {
  attachPrimitivePreviewEdges,
  buildUnifiedCutPreviewGroup,
  createPrimitivePreviewMaterial,
} from '../viewport/primitivePreviewStyle';
import type {
  KernoPluginDef,
  PluginBooleanOp,
  PluginBuildApi,
  PluginBuildOutput,
  PluginPathValue,
  PluginPlaneValue,
  PluginShapeHandle,
  PluginVec3,
} from './types';

class NeedsKernelPreviewError extends Error {
  constructor() {
    super('NEEDS_KERNEL_PREVIEW');
  }
}

type FastPrimitive =
  | {
      kind: 'box';
      length: number;
      width: number;
      height: number;
      center: PluginVec3;
      x: PluginVec3;
      y: PluginVec3;
      normal: PluginVec3;
    }
  | {
      kind: 'cylinder';
      diameter: number;
      height: number;
      center: PluginVec3;
      axis: PluginVec3;
    }
  | {
      kind: 'sphere';
      diameter: number;
      center: PluginVec3;
    }
  | {
      kind: 'torus';
      diameter: number;
      thickness: number;
      center: PluginVec3;
      axis: PluginVec3;
    }
  | {
      kind: 'coil';
      diameter: number;
      height: number;
      revolutions: number;
      sectionSize: number;
      section: 'circular' | 'polygon' | 'square' | 'triangular';
      sides: number;
      polygonMode: 'inscribed' | 'circumscribed';
      flatEnds: boolean;
      angleDeg: number;
      center: PluginVec3;
      x: PluginVec3;
      y: PluginVec3;
      normal: PluginVec3;
    }
  | {
      kind: 'pipe';
      path: PluginPathValue;
      sectionSize: number;
      startDistance: number;
      distance: number;
      flip: boolean;
      section: 'circular' | 'polygon' | 'square' | 'triangular';
      sides: number;
      polygonMode: 'inscribed' | 'circumscribed';
      hollow: boolean;
      wallThickness: number;
    }
  | {
      kind: 'mesh';
      solids: THREE.BufferGeometry[];
      cutters: THREE.BufferGeometry[];
      bbox: { min: PluginVec3; max: PluginVec3 };
    }
  | {
      kind: 'multi-mesh';
      parts: Array<{
        id: string;
        name?: string;
        color?: string;
        operation?: 'new_body' | 'join';
        solids: THREE.BufferGeometry[];
        cutters: THREE.BufferGeometry[];
      }>;
      bbox: { min: PluginVec3; max: PluginVec3 };
    }
  | {
      kind: 'scale-transform';
      bodyIds: string[];
      sx: number;
      sy: number;
      sz: number;
      anchor: 'center' | 'origin' | PluginVec3;
    }
  | {
      kind: 'draft-preview';
      bodyId: string;
      draftType: 'fixedPlane' | 'partingLine';
      faceNames: string[];
      faceTargets: { faceName: string; origin: PluginVec3; normal: PluginVec3 }[];
      leadFaceOrigin: PluginVec3;
      leadFaceNormal: PluginVec3;
      pullOrigin: PluginVec3;
      pullNormal: PluginVec3;
      partingOrigin: PluginVec3 | null;
      fixedEdgeNames: string[];
      flipPullDirection: boolean;
      angleDeg: number;
      angle2Deg: number;
      direction: 'oneSide' | 'twoSides' | 'symmetric';
      angleMode: 'relative' | 'absolute';
      tangentChain: boolean;
    }
  | {
      kind: 'pattern-rect-preview';
      bodyIds: string[];
    }
  | {
      kind: 'pattern-circ-preview';
      bodyIds: string[];
    }
  | {
      kind: 'pattern-path-preview';
      bodyIds: string[];
    }
  | {
      kind: 'sweep-preview';
    }
  | {
      kind: 'align-transform';
      bodyId: string;
      matrix: number[];
    }
  | {
      kind: 'revolve-preview';
    }
  | {
      kind: 'sketch-curves';
      polylines: Array<{ points: PluginVec3[]; construction: boolean }>;
    };

export interface FastPluginPreviewScene {
  primitive: FastPrimitive;
  operation: PluginBooleanOp;
  color?: string;
  bodyAppearances?: Array<{ id: string; name?: string; color: string }>;
}

/**
 * Fast overlap check between a plugin's fast-preview primitive and existing scene solids
 * (used to auto-switch Operation -> Cut when placing/dragging a primitive inside a body).
 */
export function fastPreviewOverlapsAnySolid(
  scene: FastPluginPreviewScene | null,
  solids: readonly { faces: readonly { positions: Float32Array; indices: Uint32Array }[] }[],
): boolean {
  if (!scene || solids.length === 0) return false;
  const p = scene.primitive;
  if (p.kind === 'scale-transform' || p.kind === 'draft-preview' || p.kind === 'pattern-rect-preview' || p.kind === 'pattern-circ-preview' || p.kind === 'pattern-path-preview' || p.kind === 'sweep-preview' || p.kind === 'revolve-preview' || p.kind === 'align-transform' || p.kind === 'sketch-curves') return false;

  // Compute oriented box / bounding extents of the primitive
  let cx: number, cy: number, cz: number;
  let xx = 1, xy = 0, xz = 0;
  let yx = 0, yy = 1, yz = 0;
  let zx = 0, zy = 0, zz = 1;
  let hx: number, hy: number, hz: number;

  if (p.kind === 'box') {
    [cx, cy, cz] = p.center;
    [xx, xy, xz] = p.x;
    [yx, yy, yz] = p.y;
    [zx, zy, zz] = p.normal;
    const margin = Math.min(0.1, p.length * 0.05, p.width * 0.05, p.height * 0.05);
    hx = p.length * 0.5 - margin;
    hy = p.width * 0.5 - margin;
    hz = p.height * 0.5 - margin;
  } else if (p.kind === 'cylinder') {
    [cx, cy, cz] = p.center;
    const b = orthonormalBasis(p.axis);
    [xx, xy, xz] = b.x;
    [yx, yy, yz] = b.y;
    [zx, zy, zz] = b.normal;
    const r = p.diameter * 0.5;
    const absH = Math.abs(p.height);
    const margin = Math.min(0.1, r * 0.05, absH * 0.05);
    hx = r - margin;
    hy = r - margin;
    hz = absH * 0.5 - margin;
  } else if (p.kind === 'sphere') {
    [cx, cy, cz] = p.center;
    const r = Math.max(0.01, p.diameter * 0.5 - Math.min(0.1, p.diameter * 0.025));
    hx = r;
    hy = r;
    hz = r;
  } else if (p.kind === 'torus') {
    [cx, cy, cz] = p.center;
    const r = Math.max(0.01, (p.diameter + p.thickness) * 0.5 - 0.1);
    hx = r;
    hy = r;
    hz = Math.max(0.01, p.thickness * 0.5 - 0.05);
  } else if (p.kind === 'coil') {
    const absH = Math.abs(p.height);
    const radius = p.diameter * 0.5;
    const secR = p.sectionSize * 0.5;
    const clamped = Math.max(-60, Math.min(60, p.angleDeg));
    const endR = Math.max(p.sectionSize * 0.55 + 0.1, radius + absH * Math.tan((clamped * Math.PI) / 180));
    const maxR = Math.max(radius, endR) + secR;
    [xx, xy, xz] = p.x;
    [yx, yy, yz] = p.y;
    [zx, zy, zz] = p.normal;
    cx = p.center[0] + zx * (p.height * 0.5);
    cy = p.center[1] + zy * (p.height * 0.5);
    cz = p.center[2] + zz * (p.height * 0.5);
    hx = Math.max(0.01, maxR - 0.1);
    hy = Math.max(0.01, maxR - 0.1);
    hz = p.flatEnds
      ? Math.max(0.01, absH * 0.5 - 0.1)
      : Math.max(0.01, absH * 0.5 + secR - 0.1);
  } else if (p.kind === 'mesh' || p.kind === 'multi-mesh') {
    cx = (p.bbox.min[0] + p.bbox.max[0]) * 0.5;
    cy = (p.bbox.min[1] + p.bbox.max[1]) * 0.5;
    cz = (p.bbox.min[2] + p.bbox.max[2]) * 0.5;
    hx = Math.max(0.01, (p.bbox.max[0] - p.bbox.min[0]) * 0.5 - 0.1);
    hy = Math.max(0.01, (p.bbox.max[1] - p.bbox.min[1]) * 0.5 - 0.1);
    hz = Math.max(0.01, (p.bbox.max[2] - p.bbox.min[2]) * 0.5 - 0.1);
  } else {
    if (p.path.kind === 'edge') return true;
    const pts = p.path.points;
    if (pts.length < 2) return false;
    let pMinX = Infinity, pMinY = Infinity, pMinZ = Infinity;
    let pMaxX = -Infinity, pMaxY = -Infinity, pMaxZ = -Infinity;
    for (const pt of pts) {
      if (pt[0] < pMinX) pMinX = pt[0];
      if (pt[1] < pMinY) pMinY = pt[1];
      if (pt[2] < pMinZ) pMinZ = pt[2];
      if (pt[0] > pMaxX) pMaxX = pt[0];
      if (pt[1] > pMaxY) pMaxY = pt[1];
      if (pt[2] > pMaxZ) pMaxZ = pt[2];
    }
    const r = p.sectionSize * 0.5;
    cx = (pMinX + pMaxX) * 0.5;
    cy = (pMinY + pMaxY) * 0.5;
    cz = (pMinZ + pMaxZ) * 0.5;
    hx = Math.max(0.01, (pMaxX - pMinX) * 0.5 + r - 0.1);
    hy = Math.max(0.01, (pMaxY - pMinY) * 0.5 + r - 0.1);
    hz = Math.max(0.01, (pMaxZ - pMinZ) * 0.5 + r - 0.1);
  }
  if (!(hx > 0) || !(hy > 0) || !(hz > 0)) return false;

  const ex = Math.abs(xx) * hx + Math.abs(yx) * hy + Math.abs(zx) * hz;
  const ey = Math.abs(xy) * hx + Math.abs(yy) * hy + Math.abs(zy) * hz;
  const ez = Math.abs(xz) * hx + Math.abs(yz) * hy + Math.abs(zz) * hz;

  for (const solid of solids) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let hasVerts = false;
    for (const face of solid.faces) {
      const pos = face.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const x = pos[i]!, y = pos[i + 1]!, z = pos[i + 2]!;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
        hasVerts = true;
      }
    }
    if (!hasVerts) continue;
    if (
      maxX < cx - ex || minX > cx + ex ||
      maxY < cy - ey || minY > cy + ey ||
      maxZ < cz - ez || minZ > cz + ez
    ) {
      continue;
    }

    for (const face of solid.faces) {
      const pos = face.positions;
      const idx = face.indices;
      for (let i = 0; i + 2 < idx.length; i += 3) {
        const ia = idx[i]! * 3, ib = idx[i + 1]! * 3, ic = idx[i + 2]! * 3;
        const ax = pos[ia]!, ay = pos[ia + 1]!, az = pos[ia + 2]!;
        const bx = pos[ib]!, by = pos[ib + 1]!, bz = pos[ib + 2]!;
        const cx0 = pos[ic]!, cy0 = pos[ic + 1]!, cz0 = pos[ic + 2]!;
        const samples: [number, number, number][] = [
          [ax, ay, az],
          [bx, by, bz],
          [cx0, cy0, cz0],
          [(ax + bx + cx0) / 3, (ay + by + cy0) / 3, (az + bz + cz0) / 3],
          [(ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5],
          [(bx + cx0) * 0.5, (by + cy0) * 0.5, (bz + cz0) * 0.5],
          [(cx0 + ax) * 0.5, (cy0 + ay) * 0.5, (cz0 + az) * 0.5],
        ];
        for (const [px, py, pz] of samples) {
          const rx = px - cx, ry = py - cy, rz = pz - cz;
          if (p.kind === 'sphere') {
            if (rx * rx + ry * ry + rz * rz < hx * hx) return true;
          } else if (p.kind === 'cylinder') {
            const lx = rx * xx + ry * xy + rz * xz;
            const ly = rx * yx + ry * yy + rz * yz;
            const lz = rx * zx + ry * zy + rz * zz;
            if (lx * lx + ly * ly < hx * hx && Math.abs(lz) < hz) return true;
          } else if (
            Math.abs(rx * xx + ry * xy + rz * xz) < hx &&
            Math.abs(rx * yx + ry * yy + rz * yz) < hy &&
            Math.abs(rx * zx + ry * zy + rz * zz) < hz
          ) {
            return true;
          }
        }
      }
    }

    // Also test primitive center inside solid via a skewed ray parity test (skewed direction
    // avoids hitting axis-aligned quad diagonals/edges which double-count crossings!).
    if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY && cz >= minZ && cz <= maxZ) {
      const rdx = 0.95579, rdy = 0.13122, rdz = 0.26245;
      let crossings = 0;
      for (const face of solid.faces) {
        const pos = face.positions;
        const idx = face.indices;
        for (let i = 0; i + 2 < idx.length; i += 3) {
          const ia = idx[i]! * 3, ib = idx[i + 1]! * 3, ic = idx[i + 2]! * 3;
          const ax = pos[ia]!, ay = pos[ia + 1]!, az = pos[ia + 2]!;
          const bx = pos[ib]!, by = pos[ib + 1]!, bz = pos[ib + 2]!;
          const cx0 = pos[ic]!, cy0 = pos[ic + 1]!, cz0 = pos[ic + 2]!;
          const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
          const e2x = cx0 - ax, e2y = cy0 - ay, e2z = cz0 - az;
          const hx0 = rdy * e2z - rdz * e2y;
          const hy0 = rdz * e2x - rdx * e2z;
          const hz0 = rdx * e2y - rdy * e2x;
          const det = e1x * hx0 + e1y * hy0 + e1z * hz0;
          if (Math.abs(det) < 1e-10) continue;
          const invDet = 1 / det;
          const sx = cx - ax, sy = cy - ay, sz = cz - az;
          const u = (sx * hx0 + sy * hy0 + sz * hz0) * invDet;
          if (u < 0 || u > 1) continue;
          const qx = sy * e1z - sz * e1y;
          const qy = sz * e1x - sx * e1z;
          const qz = sx * e1y - sy * e1x;
          const v = (rdx * qx + rdy * qy + rdz * qz) * invDet;
          if (v < 0 || u + v > 1) continue;
          const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
          if (t > 1e-6) crossings += 1;
        }
      }
      if (crossings % 2 === 1) return true;
    }
  }
  return false;
}

/**
 * Check whether a primitive's outer boundary touches/butts flush against any existing solid
 * (expanded by `touchTol` mm) — used to auto-select `Join` when building off an existing body.
 */
export function fastPreviewTouchesAnySolid(
  scene: FastPluginPreviewScene | null,
  solids: readonly { faces: readonly { positions: Float32Array; indices: Uint32Array }[] }[],
  touchTol = 0.2,
): boolean {
  if (!scene || solids.length === 0) return false;
  const p = scene.primitive;
  if (p.kind === 'scale-transform' || p.kind === 'draft-preview' || p.kind === 'pattern-rect-preview' || p.kind === 'pattern-circ-preview' || p.kind === 'pattern-path-preview' || p.kind === 'sweep-preview' || p.kind === 'revolve-preview' || p.kind === 'align-transform' || p.kind === 'sketch-curves') return false;
  const pad = touchTol * 2;
  const expanded: FastPrimitive =
    p.kind === 'box'
      ? { ...p, length: p.length + pad, width: p.width + pad, height: p.height + pad }
      : p.kind === 'cylinder'
        ? { ...p, diameter: p.diameter + pad, height: p.height + pad }
        : p.kind === 'sphere'
          ? { ...p, diameter: p.diameter + pad }
          : p.kind === 'torus'
            ? { ...p, thickness: p.thickness + pad }
            : p.kind === 'mesh' || p.kind === 'multi-mesh'
              ? {
                  ...p,
                  bbox: {
                    min: [p.bbox.min[0] - touchTol, p.bbox.min[1] - touchTol, p.bbox.min[2] - touchTol],
                    max: [p.bbox.max[0] + touchTol, p.bbox.max[1] + touchTol, p.bbox.max[2] + touchTol],
                  },
                }
              : { ...p, sectionSize: p.sectionSize + pad };
  return fastPreviewOverlapsAnySolid({ primitive: expanded, operation: scene.operation }, solids);
}

function asVec3(raw: unknown, fallback: PluginVec3): PluginVec3 {
  if (Array.isArray(raw) && raw.length >= 3) {
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    const z = Number(raw[2]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
  }
  return fallback;
}

function orthonormalBasis(n: PluginVec3): { x: PluginVec3; y: PluginVec3; normal: PluginVec3 } {
  const nLen = Math.hypot(n[0], n[1], n[2]) || 1;
  const nz: PluginVec3 = [n[0] / nLen, n[1] / nLen, n[2] / nLen];
  const ref: PluginVec3 = Math.abs(nz[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const cx = ref[1] * nz[2] - ref[2] * nz[1];
  const cy = ref[2] * nz[0] - ref[0] * nz[2];
  const cz = ref[0] * nz[1] - ref[1] * nz[0];
  const cLen = Math.hypot(cx, cy, cz) || 1;
  const x: PluginVec3 = [cx / cLen, cy / cLen, cz / cLen];
  const y: PluginVec3 = [
    nz[1] * x[2] - nz[2] * x[1],
    nz[2] * x[0] - nz[0] * x[2],
    nz[0] * x[1] - nz[1] * x[0],
  ];
  return { x, y, normal: nz };
}

function computeMeshBbox(geoms: readonly THREE.BufferGeometry[]): { min: PluginVec3; max: PluginVec3 } {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const g of geoms) {
    const pos = g.getAttribute('position');
    if (!pos) continue;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX)) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function flipGeometryWinding(geo: THREE.BufferGeometry): void {
  const idx = geo.getIndex();
  if (idx) {
    const arr = idx.array as Uint16Array | Uint32Array;
    for (let i = 0; i + 2 < arr.length; i += 3) {
      const tmp = arr[i + 1]!;
      arr[i + 1] = arr[i + 2]!;
      arr[i + 2] = tmp;
    }
    idx.needsUpdate = true;
  } else {
    const pos = geo.getAttribute('position');
    if (pos) {
      for (let i = 0; i + 2 < pos.count; i += 3) {
        const x1 = pos.getX(i + 1), y1 = pos.getY(i + 1), z1 = pos.getZ(i + 1);
        pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
        pos.setXYZ(i + 2, x1, y1, z1);
      }
      pos.needsUpdate = true;
    }
  }
  geo.computeVertexNormals();
}

function bakePrimitiveToMesh(p: FastPrimitive): { solids: THREE.BufferGeometry[]; cutters: THREE.BufferGeometry[] } {
  if (p.kind === 'mesh') {
    return {
      solids: p.solids.map((g) => g.clone()),
      cutters: p.cutters.map((g) => g.clone()),
    };
  }
  if (p.kind === 'multi-mesh') {
    return {
      solids: p.parts.flatMap((part) => part.solids.map((g) => g.clone())),
      cutters: p.parts.flatMap((part) => part.cutters.map((g) => g.clone())),
    };
  }
  let geo: THREE.BufferGeometry;
  const mat4 = new THREE.Matrix4();
  if (p.kind === 'scale-transform' || p.kind === 'draft-preview' || p.kind === 'pattern-rect-preview' || p.kind === 'pattern-circ-preview' || p.kind === 'pattern-path-preview' || p.kind === 'sweep-preview' || p.kind === 'revolve-preview' || p.kind === 'align-transform' || p.kind === 'sketch-curves') throw new NeedsKernelPreviewError();
  if (p.kind === 'box') {
    geo = new THREE.BoxGeometry(p.length, p.width, p.height);
    const xv = new THREE.Vector3(...p.x).normalize();
    const yv = new THREE.Vector3(...p.y).normalize();
    const nv = new THREE.Vector3(...p.normal).normalize();
    mat4.makeBasis(xv, yv, nv);
    mat4.setPosition(p.center[0], p.center[1], p.center[2]);
  } else if (p.kind === 'cylinder') {
    geo = new THREE.CylinderGeometry(Math.abs(p.diameter) * 0.5, Math.abs(p.diameter) * 0.5, Math.abs(p.height), 28);
    const axis = new THREE.Vector3(...p.axis).normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    mat4.compose(new THREE.Vector3(...p.center), quat, new THREE.Vector3(1, 1, 1));
  } else if (p.kind === 'sphere') {
    geo = new THREE.SphereGeometry(p.diameter * 0.5, 24, 18);
    mat4.makeTranslation(p.center[0], p.center[1], p.center[2]);
  } else if (p.kind === 'torus') {
    geo = new THREE.TorusGeometry(p.diameter * 0.5, p.thickness * 0.5, 16, 36);
    const axis = new THREE.Vector3(...p.axis).normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis);
    mat4.compose(new THREE.Vector3(...p.center), quat, new THREE.Vector3(1, 1, 1));
  } else if (p.kind === 'coil') {
    geo = buildCoilPreviewGeometry(
      new THREE.Vector3(...p.center),
      new THREE.Vector3(...p.x).normalize(),
      new THREE.Vector3(...p.y).normalize(),
      new THREE.Vector3(...p.normal).normalize(),
      p.diameter * 0.5,
      p.height,
      p.revolutions,
      p.sectionSize,
      p.section,
      p.angleDeg,
      p.sides,
      p.polygonMode,
      p.flatEnds,
    );
  } else {
    const rawPts = p.flip ? p.path.points.slice().reverse() : p.path.points;
    const trimmed = trimPipePointsRange(rawPts, Boolean(p.path.closed), p.startDistance, p.distance);
    geo = buildPipePreviewGeometry(
      trimmed.points,
      trimmed.closed,
      p.sectionSize,
      p.section,
      p.sides,
      p.polygonMode,
      p.hollow,
      p.wallThickness,
    );
  }
  geo.applyMatrix4(mat4);
  return { solids: [geo], cutters: [] };
}

function makeMeshPrim(solids: THREE.BufferGeometry[], cutters: THREE.BufferGeometry[]): FastPrimitive {
  return {
    kind: 'mesh',
    solids,
    cutters,
    bbox: computeMeshBbox(solids),
  };
}

function disposeMeshPrim(p: FastPrimitive): void {
  if (p.kind === 'mesh') {
    for (const g of p.solids) g.dispose();
    for (const g of p.cutters) g.dispose();
  } else if (p.kind === 'multi-mesh') {
    for (const part of p.parts) {
      for (const g of part.solids) g.dispose();
      for (const g of part.cutters) g.dispose();
    }
  }
}

/**
 * Attempt to evaluate `plugin.build()` into a fast main-thread Three.js preview descriptor.
 * Supports single primitives, `api.extrude`, transforms (`translate`/`rotate`/`scale`/`mirror`),
 * and multi-part `fuse`/`cut`/`intersect` compositions automatically on the main thread!
 */
export function tryBuildFastPluginPreview(
  def: KernoPluginDef,
  values: Record<string, unknown>,
  doc: DocumentModel,
): FastPluginPreviewScene | null {
  if (def.kind === 'sketch') {
    const curves = evaluateSketchPlugin(def, values, doc);
    if (!curves) return null;
    const planeInp = def.inputs.find((i) => i.type === 'plane');
    const rawPlane = planeInp ? (values[planeInp.id] as PluginPlaneValue | null | undefined) : null;
    const plane: Pick<PluginPlaneValue, 'origin' | 'x' | 'y'> =
      rawPlane && Array.isArray(rawPlane.origin) && Array.isArray(rawPlane.x) && Array.isArray(rawPlane.y)
        ? rawPlane
        : { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] };
    return {
      primitive: {
        kind: 'sketch-curves',
        polylines: sampleSketchCurvesToWorld(curves, plane),
      },
      operation: 'new_body',
    };
  }
  if (typeof def.build !== 'function') return null;
  const ctx = parameterContext(doc);
  const evalInputs: Record<string, unknown> = {};

  for (const inp of def.inputs) {
    const raw = values[inp.id];
    if ((inp.type === 'plane' || inp.type === 'point' || inp.type === 'face' || inp.type === 'path' || inp.type === 'profile' || inp.type === 'alignPick') && !inp.optional && !raw) {
      return null;
    }
    switch (inp.type) {
      case 'length': {
        try {
          const mm = lengthMm(String(raw ?? inp.default ?? '20') as ExpressionInput, ctx);
          if (!Number.isFinite(mm)) return null;
          evalInputs[inp.id] = mm;
        } catch {
          return null;
        }
        break;
      }
      case 'angle': {
        try {
          const deg = angleDeg(String(raw ?? inp.default ?? '0') as ExpressionInput, ctx);
          if (!Number.isFinite(deg)) return null;
          evalInputs[inp.id] = deg;
        } catch {
          return null;
        }
        break;
      }
      case 'number': {
        const n = Number(raw ?? inp.default ?? 0);
        if (!Number.isFinite(n)) return null;
        evalInputs[inp.id] = inp.integer ? Math.round(n) : n;
        break;
      }
      case 'text':
        evalInputs[inp.id] = String(raw ?? inp.default ?? '');
        break;
      case 'color': {
        const c = String(raw ?? inp.default ?? '#18181b').trim();
        evalInputs[inp.id] = /^#[0-9a-fA-F]{6}$/.test(c) ? c : '#18181b';
        break;
      }
      case 'boolean':
        evalInputs[inp.id] = raw === undefined ? Boolean(inp.default) : Boolean(raw);
        break;
      case 'select':
        evalInputs[inp.id] = String(raw ?? inp.default ?? inp.options[0]?.value ?? '');
        break;
      default:
        evalInputs[inp.id] = raw ?? null;
        break;
    }
  }

  const shapes = new Map<string, FastPrimitive>();
  let nextId = 0;
  const reg = (prim: FastPrimitive): PluginShapeHandle => {
    const id = `fp_${nextId++}`;
    shapes.set(id, prim);
    return { __pluginShape: true, id };
  };
  const unwrap = (item: PluginBuildOutput | PluginShapeHandle): FastPrimitive => {
    const handle = '__pluginShape' in item ? item : item?.shape;
    const found = handle ? shapes.get(handle.id) : undefined;
    if (!found) throw new NeedsKernelPreviewError();
    return found;
  };

  const api: PluginBuildApi = {
    box(length, width, height, options) {
      const absL = Math.abs(length);
      const absW = Math.abs(width);
      const absH = Math.abs(height);
      if (!(absL > 1e-4) || !(absW > 1e-4) || !(absH > 1e-4)) {
        throw new Error('Zero box dimension');
      }
      const normal = asVec3(options?.normal, [0, 0, 1]);
      const basis =
        options?.x && options?.y
          ? { x: asVec3(options.x, [1, 0, 0]), y: asVec3(options.y, [0, 1, 0]), normal }
          : orthonormalBasis(normal);
      return {
        shape: reg({
          kind: 'box',
          length: absL,
          width: absW,
          height: absH,
          center: asVec3(options?.center, [0, 0, 0]),
          x: basis.x,
          y: basis.y,
          normal: basis.normal,
        }),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    cylinder(diameter, height, options) {
      if (!(Math.abs(diameter) > 1e-4) || !(Math.abs(height) > 1e-4)) {
        throw new Error('Zero cylinder dimension');
      }
      return {
        shape: reg({
          kind: 'cylinder',
          diameter: Math.abs(diameter),
          height: Math.abs(height),
          center: asVec3(options?.center, [0, 0, 0]),
          axis: asVec3(options?.axis, [0, 0, 1]),
        }),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    sphere(diameter, options) {
      if (!(Math.abs(diameter) > 1e-4)) throw new Error('Zero sphere diameter');
      return {
        shape: reg({
          kind: 'sphere',
          diameter: Math.abs(diameter),
          center: asVec3(options?.center, [0, 0, 0]),
        }),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    torus(diameter, thickness, options) {
      if (!(Math.abs(diameter) > 1e-4) || !(Math.abs(thickness) > 1e-4)) {
        throw new Error('Zero torus dimension');
      }
      return {
        shape: reg({
          kind: 'torus',
          diameter: Math.abs(diameter),
          thickness: Math.abs(thickness),
          center: asVec3(options?.center, [0, 0, 0]),
          axis: asVec3(options?.axis, [0, 0, 1]),
        }),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    coil(diameter, height, revolutions, sectionSize, options) {
      if (!(Math.abs(diameter) > 1e-4) || !(Math.abs(height) > 1e-4) || !(Math.abs(sectionSize) > 1e-4)) {
        throw new Error('Zero coil dimension');
      }
      const axis = asVec3(options?.axis, [0, 0, 1]);
      const basis =
        options?.x && options?.y
          ? {
              x: asVec3(options.x, [1, 0, 0]),
              y: asVec3(options.y, [0, 1, 0]),
              normal: axis,
            }
          : orthonormalBasis(axis);
      return {
        shape: reg({
          kind: 'coil',
          diameter: Math.abs(diameter),
          height,
          revolutions: Math.max(0.25, Math.min(100, Number(revolutions) || 3)),
          sectionSize: Math.abs(sectionSize),
          section: options?.section ?? 'circular',
          sides: Math.max(3, Math.min(64, Math.round(Number(options?.sides ?? 6) || 6))),
          polygonMode: options?.polygonMode ?? 'circumscribed',
          flatEnds: Boolean(options?.flatEnds),
          angleDeg: Math.max(-60, Math.min(60, Number(options?.angle) || 0)),
          center: asVec3(options?.center, [0, 0, 0]),
          x: basis.x,
          y: basis.y,
          normal: basis.normal,
        }),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    pipe(path, sectionSize, options) {
      if (!path || !Array.isArray(path.points) || path.points.length < 2 || !(Math.abs(sectionSize) > 1e-4)) {
        throw new Error('Invalid pipe preview input');
      }
      const startDist = Math.max(0, Math.min(0.95, Number(options?.startDistance ?? 0) || 0));
      const endDist = Math.max(startDist + 0.01, Math.min(1, Number(options?.distance ?? 1) || 1));
      return {
        shape: reg({
          kind: 'pipe',
          path,
          sectionSize: Math.abs(sectionSize),
          startDistance: startDist,
          distance: endDist,
          flip: Boolean(options?.flip),
          section: options?.section ?? 'circular',
          sides: Math.max(3, Math.min(64, Math.round(Number(options?.sides ?? 6) || 6))),
          polygonMode: options?.polygonMode ?? 'circumscribed',
          hollow: Boolean(options?.hollow),
          wallThickness: Math.max(0, Math.abs(Number(options?.wallThickness ?? 0) || 0)),
        }),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId ?? path.bodyId,
      };
    },
    fuse(a, b) {
      const ma = bakePrimitiveToMesh(unwrap(a));
      const mb = bakePrimitiveToMesh(unwrap(b));
      return reg(makeMeshPrim([...ma.solids, ...mb.solids], [...ma.cutters, ...mb.cutters]));
    },
    cut(target, tool) {
      const ma = bakePrimitiveToMesh(unwrap(target));
      const mb = bakePrimitiveToMesh(unwrap(tool));
      return reg(makeMeshPrim(ma.solids, [...ma.cutters, ...mb.solids]));
    },
    intersect(a, b) {
      const ma = bakePrimitiveToMesh(unwrap(a));
      const mb = bakePrimitiveToMesh(unwrap(b));
      return reg(makeMeshPrim([...ma.solids, ...mb.solids], [...ma.cutters, ...mb.cutters]));
    },
    translate(shape, delta) {
      const s = unwrap(shape);
      if (s.kind === 'scale-transform' || s.kind === 'draft-preview' || s.kind === 'pattern-rect-preview' || s.kind === 'pattern-circ-preview' || s.kind === 'pattern-path-preview' || s.kind === 'sweep-preview' || s.kind === 'revolve-preview' || s.kind === 'align-transform' || s.kind === 'sketch-curves') throw new NeedsKernelPreviewError();
      const d = asVec3(delta, [0, 0, 0]);
      if (s.kind === 'mesh' || s.kind === 'multi-mesh') {
        const m = bakePrimitiveToMesh(s);
        for (const g of m.solids) g.translate(d[0], d[1], d[2]);
        for (const g of m.cutters) g.translate(d[0], d[1], d[2]);
        return reg(makeMeshPrim(m.solids, m.cutters));
      }
      if (s.kind === 'pipe') {
        const m = bakePrimitiveToMesh(s);
        for (const g of m.solids) g.translate(d[0], d[1], d[2]);
        return reg(makeMeshPrim(m.solids, m.cutters));
      }
      const next: FastPrimitive = {
        ...s,
        center: [s.center[0] + d[0], s.center[1] + d[1], s.center[2] + d[2]],
      };
      return reg(next);
    },
    scale(shape, factor, center) {
      const f = Number(factor);
      if (!Number.isFinite(f) || !(Math.abs(f) > 1e-4)) throw new Error('Invalid scale factor');
      const c = asVec3(center, [0, 0, 0]);
      const m = bakePrimitiveToMesh(unwrap(shape));
      const mat = new THREE.Matrix4()
        .makeTranslation(c[0], c[1], c[2])
        .multiply(new THREE.Matrix4().makeScale(f, f, f))
        .multiply(new THREE.Matrix4().makeTranslation(-c[0], -c[1], -c[2]));
      for (const g of m.solids) {
        g.applyMatrix4(mat);
        if (f < 0) flipGeometryWinding(g);
      }
      for (const g of m.cutters) {
        g.applyMatrix4(mat);
        if (f < 0) flipGeometryWinding(g);
      }
      return reg(makeMeshPrim(m.solids, m.cutters));
    },
    extrude(points2D, height, options) {
      if (!Array.isArray(points2D) || points2D.length < 3 || !(Math.abs(height) > 1e-4)) {
        throw new Error('Invalid extrude input');
      }
      const shape = new THREE.Shape();
      shape.moveTo(points2D[0]![0], points2D[0]![1]);
      for (let i = 1; i < points2D.length; i += 1) {
        shape.lineTo(points2D[i]![0], points2D[i]![1]);
      }
      shape.closePath();
      if (Array.isArray(options?.holes)) {
        for (const hole of options.holes) {
          if (!Array.isArray(hole) || hole.length < 3) continue;
          const path = new THREE.Path();
          path.moveTo(hole[0]![0], hole[0]![1]);
          for (let i = 1; i < hole.length; i += 1) {
            path.lineTo(hole[i]![0], hole[i]![1]);
          }
          path.closePath();
          shape.holes.push(path);
        }
      }
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: Math.abs(height),
        bevelEnabled: false,
        curveSegments: 8,
      });
      if (height < 0) geo.translate(0, 0, height);
      const origin = asVec3(options?.origin, [0, 0, 0]);
      const normal = asVec3(options?.normal, [0, 0, 1]);
      const basis =
        options?.x && options?.y
          ? { x: asVec3(options.x, [1, 0, 0]), y: asVec3(options.y, [0, 1, 0]), normal }
          : orthonormalBasis(normal);
      const mat4 = new THREE.Matrix4()
        .makeBasis(
          new THREE.Vector3(...basis.x).normalize(),
          new THREE.Vector3(...basis.y).normalize(),
          new THREE.Vector3(...basis.normal).normalize(),
        )
        .setPosition(origin[0], origin[1], origin[2]);
      geo.applyMatrix4(mat4);
      return {
        shape: reg(makeMeshPrim([geo], [])),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    extrudeRegions(regions, height, options) {
      const valid = Array.isArray(regions)
        ? regions.filter((r) => r && Array.isArray(r.outer) && r.outer.length >= 3)
        : [];
      if (valid.length === 0 || !(Math.abs(height) > 1e-4)) {
        throw new Error('Invalid extrudeRegions input');
      }
      const absH = Math.abs(height);
      const origin = asVec3(options?.origin, [0, 0, 0]);
      const normal = asVec3(options?.normal, [0, 0, 1]);
      const basis =
        options?.x && options?.y
          ? { x: asVec3(options.x, [1, 0, 0]), y: asVec3(options.y, [0, 1, 0]), normal }
          : orthonormalBasis(normal);
      const xv = new THREE.Vector3(...basis.x).normalize();
      const yv = new THREE.Vector3(...basis.y).normalize();
      const nv = new THREE.Vector3(...basis.normal).normalize();
      const mat4 = new THREE.Matrix4().makeBasis(xv, yv, nv);
      mat4.setPosition(origin[0], origin[1], origin[2]);
      const geos: THREE.BufferGeometry[] = [];
      for (const r of valid) {
        const shape = new THREE.Shape(
          r.outer.map(([px, py]: [number, number]) => new THREE.Vector2(px, py)),
        );
        if (Array.isArray(r.holes)) {
          for (const hole of r.holes) {
            if (Array.isArray(hole) && hole.length >= 3) {
              shape.holes.push(
                new THREE.Path(hole.map(([hx, hy]: [number, number]) => new THREE.Vector2(hx, hy))),
              );
            }
          }
        }
        const geo = new THREE.ExtrudeGeometry(shape, { depth: absH, bevelEnabled: false, curveSegments: 1 });
        if (height < 0) geo.translate(0, 0, height);
        geo.applyMatrix4(mat4);
        geos.push(geo);
      }
      return {
        shape: reg(makeMeshPrim(geos, [])),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    rotate(shape, anglesDeg, pivot) {
      const a = asVec3(anglesDeg, [0, 0, 0]);
      const p = asVec3(pivot, [0, 0, 0]);
      const m = bakePrimitiveToMesh(unwrap(shape));
      const rot = new THREE.Matrix4().makeRotationFromEuler(
        new THREE.Euler(
          (a[0] * Math.PI) / 180,
          (a[1] * Math.PI) / 180,
          (a[2] * Math.PI) / 180,
          'XYZ',
        ),
      );
      const mat = new THREE.Matrix4()
        .makeTranslation(p[0], p[1], p[2])
        .multiply(rot)
        .multiply(new THREE.Matrix4().makeTranslation(-p[0], -p[1], -p[2]));
      for (const g of m.solids) g.applyMatrix4(mat);
      for (const g of m.cutters) g.applyMatrix4(mat);
      return reg(makeMeshPrim(m.solids, m.cutters));
    },
    mirror(shape, plane) {
      const orig = asVec3(plane?.origin, [0, 0, 0]);
      const nVec = new THREE.Vector3(...asVec3(plane?.normal, [0, 0, 1])).normalize();
      const nx = nVec.x, ny = nVec.y, nz = nVec.z;
      const refl = new THREE.Matrix4().set(
        1 - 2 * nx * nx, -2 * nx * ny, -2 * nx * nz, 0,
        -2 * ny * nx, 1 - 2 * ny * ny, -2 * ny * nz, 0,
        -2 * nz * nx, -2 * nz * ny, 1 - 2 * nz * nz, 0,
        0, 0, 0, 1,
      );
      const mat = new THREE.Matrix4()
        .makeTranslation(orig[0], orig[1], orig[2])
        .multiply(refl)
        .multiply(new THREE.Matrix4().makeTranslation(-orig[0], -orig[1], -orig[2]));
      const m = bakePrimitiveToMesh(unwrap(shape));
      for (const g of m.solids) {
        g.applyMatrix4(mat);
        flipGeometryWinding(g);
      }
      for (const g of m.cutters) {
        g.applyMatrix4(mat);
        flipGeometryWinding(g);
      }
      return reg(makeMeshPrim(m.solids, m.cutters));
    },
    fillet(shape) {
      // Pass baked mesh through smoothly during preview; exact NURBS fillet runs on commit.
      const m = bakePrimitiveToMesh(unwrap(shape));
      return reg(makeMeshPrim(m.solids, m.cutters));
    },
    chamfer(shape) {
      const m = bakePrimitiveToMesh(unwrap(shape));
      return reg(makeMeshPrim(m.solids, m.cutters));
    },
    shell() {
      throw new NeedsKernelPreviewError();
    },
    splitBody() {
      throw new NeedsKernelPreviewError();
    },
    mirrorSolid() {
      throw new NeedsKernelPreviewError();
    },
    scaleBodies(targetsInput, factor, options) {
      const targetList = Array.isArray(targetsInput)
        ? targetsInput
        : targetsInput && typeof targetsInput === 'object' && 'bodyId' in targetsInput
          ? [targetsInput]
          : [];
      const bodyIds = targetList
        .map((item) => (typeof item === 'string' ? item : item?.bodyId ?? ''))
        .filter(Boolean);
      if (bodyIds.length === 0) throw new NeedsKernelPreviewError();
      const [sx, sy, sz]: [number, number, number] = Array.isArray(factor)
        ? [Math.max(0.01, Number(factor[0]) || 1), Math.max(0.01, Number(factor[1]) || 1), Math.max(0.01, Number(factor[2]) || 1)]
        : [Math.max(0.01, Number(factor) || 1), Math.max(0.01, Number(factor) || 1), Math.max(0.01, Number(factor) || 1)];
      const anchor = options?.anchor ?? 'center';
      return {
        shape: reg({
          kind: 'scale-transform',
          bodyIds,
          sx,
          sy,
          sz,
          anchor,
        }),
        operation: 'replaceBodies',
      };
    },
    draftSolid(pullPlane, facesInput, angleDegVal, options) {
      if (!pullPlane || typeof pullPlane !== 'object') throw new NeedsKernelPreviewError();
      const faceList = Array.isArray(facesInput) ? facesInput : [];
      if (faceList.length === 0) throw new NeedsKernelPreviewError();
      const bodyId = faceList[0]?.bodyId ?? '';
      if (!bodyId) throw new NeedsKernelPreviewError();
      const draftType = options?.draftType === 'partingLine' ? 'partingLine' : 'fixedPlane';
      const partingTool = options?.partingTool && typeof options.partingTool === 'object' ? options.partingTool : null;
      const fixedEdges = Array.isArray(options?.fixedEdges) ? options.fixedEdges : [];
      if (draftType === 'partingLine' && !partingTool && fixedEdges.length === 0) {
        throw new NeedsKernelPreviewError();
      }
      const bodyFaces = faceList.filter((f) => f && f.bodyId === bodyId);
      if (bodyFaces.length === 0) throw new NeedsKernelPreviewError();
      const faceNames = bodyFaces.map((f) => f.faceName ?? '').filter(Boolean);
      const faceTargets = bodyFaces.map((f) => ({
        faceName: f.faceName ?? '',
        origin: asVec3(f.origin, [0, 0, 0]),
        normal: asVec3(f.normal, [1, 0, 0]),
      }));
      const lead = bodyFaces[0]!;
      const angle1 = Number.isFinite(angleDegVal) ? angleDegVal : 0;
      const angle2 =
        options?.direction === 'twoSides' && Number.isFinite(options?.angle2Deg)
          ? (options.angle2Deg as number)
          : angle1;
      return {
        shape: reg({
          kind: 'draft-preview',
          bodyId,
          draftType,
          faceNames,
          faceTargets,
          leadFaceOrigin: asVec3(lead.origin, [0, 0, 0]),
          leadFaceNormal: asVec3(lead.normal, [1, 0, 0]),
          pullOrigin: asVec3(pullPlane.origin, [0, 0, 0]),
          pullNormal: asVec3(pullPlane.normal, [0, 0, 1]),
          partingOrigin: partingTool ? asVec3(partingTool.origin, [0, 0, 0]) : null,
          fixedEdgeNames: fixedEdges
            .filter((e) => e && e.bodyId === bodyId && e.edgeName)
            .map((e) => e.edgeName),
          flipPullDirection: Boolean(options?.flipPullDirection),
          angleDeg: angle1,
          angle2Deg: angle2,
          direction:
            options?.direction === 'twoSides'
              ? 'twoSides'
              : options?.direction === 'symmetric'
                ? 'symmetric'
                : 'oneSide',
          angleMode: options?.angleMode === 'absolute' ? 'absolute' : 'relative',
          tangentChain: options?.tangentChain !== false,
        }),
        operation: 'replace',
        targetBodyId: bodyId,
      };
    },
    combineBodies() {
      throw new NeedsKernelPreviewError();
    },
    patternRect(targets) {
      if (targets?.type === 'faces') throw new NeedsKernelPreviewError();
      const bodyIds = Array.isArray(targets?.bodies)
        ? targets.bodies.map((b) => b?.bodyId ?? '').filter(Boolean)
        : [];
      return {
        shape: reg({ kind: 'pattern-rect-preview', bodyIds }),
        operation: 'replaceBodies',
      };
    },
    patternCirc(targets) {
      if (targets?.type === 'faces') throw new NeedsKernelPreviewError();
      const bodyIds = Array.isArray(targets?.bodies)
        ? targets.bodies.map((b) => b?.bodyId ?? '').filter(Boolean)
        : [];
      return {
        shape: reg({ kind: 'pattern-circ-preview', bodyIds }),
        operation: 'replaceBodies',
      };
    },
    patternPath(targets) {
      if (targets?.type === 'faces') throw new NeedsKernelPreviewError();
      const bodyIds = Array.isArray(targets?.bodies)
        ? targets.bodies.map((b) => b?.bodyId ?? '').filter(Boolean)
        : [];
      return {
        shape: reg({ kind: 'pattern-path-preview', bodyIds }),
        operation: 'replaceBodies',
      };
    },
    sweep(_profile, _path, options) {
      return {
        shape: reg({ kind: 'sweep-preview' }),
        operation: options?.operation ?? 'new_body',
        targetBodyId: options?.targetBodyId,
      };
    },
    revolve(_profiles, _axis, options) {
      const op =
        options?.operation === 'join' || options?.operation === 'cut' || options?.operation === 'intersect'
          ? options.operation
          : 'new_body';
      return {
        shape: reg({ kind: 'revolve-preview' }),
        operation: op,
        targetBodyId: options?.targetBodyId,
      };
    },
    loft(sections, options) {
      const list = Array.isArray(sections) ? sections : [];
      if (list.length < 2) throw new NeedsKernelPreviewError();
      const geo = buildLoftPreviewGeometry(list, options, doc, ctx);
      if (!geo) throw new NeedsKernelPreviewError();
      const op =
        options?.operation === 'join' || options?.operation === 'cut' || options?.operation === 'intersect'
          ? options.operation
          : 'new_body';
      return {
        shape: reg(makeMeshPrim([geo], [])),
        operation: op,
        targetBodyId: options?.targetBodyId,
      };
    },
    align(from, to, options) {
      if (!from || !to) throw new Error('Align requires both From and To picks.');
      const transform = computeAlignTransform(from, to, {
        flip: Boolean(options?.flip),
        angleDeg: typeof options?.angleDeg === 'number' && Number.isFinite(options.angleDeg) ? options.angleDeg : 0,
      });
      if (!transform) throw new Error('Unable to compute align transform.');
      return {
        shape: reg({
          kind: 'align-transform',
          bodyId: transform.bodyId,
          matrix: transform.matrix.toArray(),
        }),
        operation: 'replace',
        targetBodyId: transform.bodyId,
      };
    },
    qrMatrix(text, options) {
      return encodeQrMatrix(String(text ?? ''), options);
    },
    qrIslands(modules, moduleSizeMm, options) {
      return traceQrIslands(modules, moduleSizeMm, options);
    },
    multiBody(parts) {
      const bakedParts: Array<{
        id: string;
        name?: string;
        color?: string;
        operation?: 'new_body' | 'join';
        solids: THREE.BufferGeometry[];
        cutters: THREE.BufferGeometry[];
      }> = [];
      const allSolids: THREE.BufferGeometry[] = [];
      const outputBodies: NonNullable<PluginBuildOutput['outputBodies']> = [];
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        if (!part || !part.shape) continue;
        const baked = bakePrimitiveToMesh(unwrap(part.shape));
        const suffix = String(part.id || `part${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_');
        bakedParts.push({
          id: suffix,
          ...(part.name ? { name: part.name } : {}),
          ...(part.color ? { color: part.color } : {}),
          ...(part.operation ? { operation: part.operation } : {}),
          solids: baked.solids,
          cutters: baked.cutters,
        });
        allSolids.push(...baked.solids);
        const h = '__pluginShape' in part.shape ? part.shape : part.shape.shape;
        if (h) {
          outputBodies.push({
            bodyId: suffix,
            shape: h,
            ...(part.name ? { name: part.name } : {}),
            ...(part.color ? { color: part.color } : {}),
          });
        }
      }
      const handle = reg({
        kind: 'multi-mesh',
        parts: bakedParts,
        bbox: computeMeshBbox(allSolids),
      });
      return {
        shape: handle,
        operation: 'addBodies',
        outputBodies,
      };
    },
    printProfile: null,
  };

  try {
    const out = def.build(evalInputs, api);
    if (!out || typeof out !== 'object') {
      for (const p of shapes.values()) disposeMeshPrim(p);
      return null;
    }
    const outHandle = '__pluginShape' in out ? out : out.shape;
    const primitive = outHandle ? shapes.get(outHandle.id) : undefined;
    if (!primitive) {
      for (const p of shapes.values()) disposeMeshPrim(p);
      return null;
    }
    for (const [id, p] of shapes.entries()) {
      if (id !== outHandle!.id) disposeMeshPrim(p);
    }
    const operation: PluginBooleanOp =
      !('__pluginShape' in out) && out.operation ? out.operation : 'new_body';
    const color = !('__pluginShape' in out) && typeof out.color === 'string' ? out.color : undefined;
    let bodyAppearances: Array<{ id: string; name?: string; color: string }> | undefined;
    if (primitive.kind === 'multi-mesh') {
      const apps = primitive.parts
        .filter(
          (part) =>
            part.operation !== 'join' &&
            typeof part.color === 'string' &&
            /^#[0-9a-fA-F]{6}$/.test(part.color),
        )
        .map((part) => ({ id: part.id, ...(part.name ? { name: part.name } : {}), color: part.color! }));
      if (apps.length > 0) bodyAppearances = apps;
    } else if (color && /^#[0-9a-fA-F]{6}$/.test(color)) {
      bodyAppearances = [{ id: '', color }];
    }
    return {
      primitive,
      operation,
      ...(color ? { color } : {}),
      ...(bodyAppearances ? { bodyAppearances } : {}),
    };
  } catch {
    for (const p of shapes.values()) disposeMeshPrim(p);
    return null;
  }
}

function disposeGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[group.children.length - 1]!;
    group.remove(child);
    child.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.userData?.sharedGeometry && mesh.geometry) mesh.geometry.dispose();
      if (!mesh.userData?.sharedMaterial) {
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      }
    });
  }
}

const pluginStencilParityMat = new THREE.MeshBasicMaterial({
  side: THREE.DoubleSide,
  colorWrite: false,
  depthWrite: false,
  depthTest: true,
  depthFunc: THREE.GreaterDepth,
  stencilWrite: true,
  stencilFunc: THREE.AlwaysStencilFunc,
  stencilFail: THREE.KeepStencilOp,
  stencilZFail: THREE.KeepStencilOp,
  stencilZPass: THREE.InvertStencilOp,
});

export type PluginViewportOverlayState =
  | null
  | {
      mode: 'point-dot';
      plane: PluginPlaneValue;
      point: PluginVec3;
      snappedOrigin?: boolean;
    }
  | {
      mode: 'footprint';
      plane: PluginPlaneValue;
      corner: PluginVec3;
      length: number;
      width: number;
    }
  | {
      mode: 'circle-footprint';
      plane: PluginPlaneValue;
      center: PluginVec3;
      diameter: number;
    }
  | {
      mode: 'path-hover';
      points: PluginVec3[];
      closed?: boolean;
    }
  | {
      mode: 'primitive';
      scene: FastPluginPreviewScene;
      solidMeshes?: THREE.Mesh[];
    };

export interface PluginHelperLineOverlay {
  lines: readonly { a: PluginVec3; b: PluginVec3 }[];
  draft?: { a: PluginVec3; b: PluginVec3 } | null;
  tangentPlane?: PluginPlaneValue | null;
  pickedTangents?: readonly TangentCurve2D[];
  hoveredTangent?: TangentCurve2D | null;
}

function addTangentCurveHighlight(
  group: THREE.Group,
  plane: PluginPlaneValue,
  curve: TangentCurve2D,
  color: string,
  resolution: THREE.Vector2,
): void {
  const toWorld = (uv: [number, number]): [number, number, number] => [
    plane.origin[0] + plane.x[0] * uv[0] + plane.y[0] * uv[1] + plane.normal[0] * 0.05,
    plane.origin[1] + plane.x[1] * uv[0] + plane.y[1] * uv[1] + plane.normal[1] * 0.05,
    plane.origin[2] + plane.x[2] * uv[0] + plane.y[2] * uv[1] + plane.normal[2] * 0.05,
  ];
  const flat: number[] = [];
  if (curve.kind === 'line') {
    const a = toWorld(curve.a);
    const b = toWorld(curve.b);
    flat.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  } else {
    const segs = 48;
    for (let i = 0; i <= segs; i += 1) {
      const ang = (i / segs) * Math.PI * 2;
      const p = toWorld([
        curve.center[0] + Math.cos(ang) * curve.radius,
        curve.center[1] + Math.sin(ang) * curve.radius,
      ]);
      flat.push(p[0], p[1], p[2]);
    }
  }
  const geo = new LineGeometry();
  geo.setPositions(flat);
  const mat = new LineMaterial({
    color,
    linewidth: 3.4,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    toneMapped: false,
    resolution,
  });
  const line = new Line2(geo, mat);
  line.frustumCulled = false;
  line.renderOrder = 226;
  line.raycast = () => null;
  group.add(line);
}

function addDashedHelperLine(
  group: THREE.Group,
  a: PluginVec3,
  b: PluginVec3,
  resolution: THREE.Vector2,
  opacity: number,
): void {
  const va = new THREE.Vector3(a[0], a[1], a[2]);
  const vb = new THREE.Vector3(b[0], b[1], b[2]);
  if (va.distanceTo(vb) < 1e-4) return;
  const geo = new LineGeometry();
  geo.setPositions([a[0], a[1], a[2], b[0], b[1], b[2]]);
  const mat = new LineMaterial({
    color: '#d99b52',
    linewidth: SKETCH_CURVE_WIDTH,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity,
    toneMapped: false,
    resolution,
    dashed: true,
    dashSize: 4,
    gapSize: 2.8,
  });
  const line = new Line2(geo, mat);
  line.frustumCulled = false;
  line.computeLineDistances();
  line.renderOrder = 225;
  line.raycast = () => null;
  group.add(line);
}

function buildCoilPreviewGeometry(
  origin: THREE.Vector3,
  xAxis: THREE.Vector3,
  yAxis: THREE.Vector3,
  normal: THREE.Vector3,
  radius: number,
  height: number,
  revolutions: number,
  sectionSize: number,
  section: 'circular' | 'polygon' | 'square' | 'triangular',
  angleDeg = 0,
  sides = 6,
  polygonMode: 'inscribed' | 'circumscribed' = 'circumscribed',
  flatEnds = false,
): THREE.BufferGeometry {
  const absH = Math.abs(height);
  const sign = height >= 0 ? 1 : -1;
  const axis = normal.clone().multiplyScalar(sign);
  const clamped = Math.max(-60, Math.min(60, Number.isFinite(angleDeg) ? angleDeg : 0));
  const endR = Math.max(
    sectionSize * 0.55 + 0.1,
    radius + absH * Math.tan((clamped * Math.PI) / 180),
  );
  const drDt = endR - radius;
  const omega = revolutions * Math.PI * 2;
  const steps = Math.max(24, Math.min(360, Math.round(revolutions * 36)));
  const spec = pipeSectionSpecs(sectionSize, section, sides, polygonMode);
  const radialSegs = section === 'circular' ? 18 : spec.radialSegs;
  const phaseOffset = spec.phase;
  const profileR = spec.outerR;
  const flatSides = spec.flatSides;

  const positions: number[] = [];
  const vertNormals: number[] = [];
  const indices: number[] = [];
  const ringCount = steps + 1;
  const ringPts: THREE.Vector3[] = [];
  const p = new THREE.Vector3();
  const radial = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const tangent = new THREE.Vector3();

  type ClipVert = { p: [number, number, number]; n: [number, number, number] };
  const clipPolyPlane = (
    poly: ClipVert[],
    evalPlane: (v: [number, number, number]) => number,
  ): ClipVert[] => {
    if (poly.length < 3) return [];
    const out: ClipVert[] = [];
    for (let i = 0; i < poly.length; i += 1) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const da = evalPlane(a.p);
      const db = evalPlane(b.p);
      const aIn = da >= -1e-6;
      const bIn = db >= -1e-6;
      if (aIn) out.push(a);
      if (aIn !== bIn) {
        const denom = da - db;
        const t = Math.abs(denom) > 1e-12 ? da / denom : 0.5;
        const nx = a.n[0] + (b.n[0] - a.n[0]) * t;
        const ny = a.n[1] + (b.n[1] - a.n[1]) * t;
        const nz = a.n[2] + (b.n[2] - a.n[2]) * t;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        out.push({
          p: [
            a.p[0] + (b.p[0] - a.p[0]) * t,
            a.p[1] + (b.p[1] - a.p[1]) * t,
            a.p[2] + (b.p[2] - a.p[2]) * t,
          ],
          n: [nx / nLen, ny / nLen, nz / nLen],
        });
      }
    }
    return out;
  };

  const ringTangents: THREE.Vector3[] = [];
  for (let i = 0; i < ringCount; i += 1) {
    const t = i / steps;
    const angle = t * omega;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const r = radius + drDt * t;

    p.copy(origin)
      .addScaledVector(xAxis, cosA * r)
      .addScaledVector(yAxis, sinA * r)
      .addScaledVector(axis, t * absH);

    radial.copy(xAxis).multiplyScalar(cosA).addScaledVector(yAxis, sinA).normalize();
    tangent
      .copy(xAxis)
      .multiplyScalar(drDt * cosA - r * omega * sinA)
      .addScaledVector(yAxis, drDt * sinA + r * omega * cosA)
      .addScaledVector(axis, absH)
      .normalize();
    binormal.crossVectors(tangent, radial).normalize();

    ringPts.push(p.clone());
    ringTangents.push(tangent.clone());
    for (let j = 0; j < radialSegs; j += 1) {
      const phi = (j / radialSegs) * Math.PI * 2 + phaseOffset;
      const cPhi = Math.cos(phi);
      const sPhi = Math.sin(phi);
      const nx = radial.x * cPhi + binormal.x * sPhi;
      const ny = radial.y * cPhi + binormal.y * sPhi;
      const nz = radial.z * cPhi + binormal.z * sPhi;
      positions.push(p.x + nx * profileR, p.y + ny * profileR, p.z + nz * profileR);
      vertNormals.push(nx, ny, nz);
    }
  }

  for (let i = 0; i < steps; i += 1) {
    const r0 = i * radialSegs;
    const r1 = (i + 1) * radialSegs;
    for (let j = 0; j < radialSegs; j += 1) {
      const jNext = (j + 1) % radialSegs;
      indices.push(r0 + j, r0 + jNext, r1 + jNext, r0 + j, r1 + jNext, r1 + j);
    }
  }

  // Dedicated start & end cap vertices so flat caps never blend normals with tube walls
  const startCapN: [number, number, number] = [
    -ringTangents[0]!.x,
    -ringTangents[0]!.y,
    -ringTangents[0]!.z,
  ];
  const startCapBase = positions.length / 3;
  for (let j = 0; j < radialSegs; j += 1) {
    positions.push(positions[j * 3]!, positions[j * 3 + 1]!, positions[j * 3 + 2]!);
    vertNormals.push(startCapN[0], startCapN[1], startCapN[2]);
  }
  const startCenterIdx = positions.length / 3;
  positions.push(ringPts[0]!.x, ringPts[0]!.y, ringPts[0]!.z);
  vertNormals.push(startCapN[0], startCapN[1], startCapN[2]);
  for (let j = 0; j < radialSegs; j += 1) {
    indices.push(startCenterIdx, startCapBase + ((j + 1) % radialSegs), startCapBase + j);
  }

  const endCapN: [number, number, number] = [
    ringTangents[steps]!.x,
    ringTangents[steps]!.y,
    ringTangents[steps]!.z,
  ];
  const lastRing = steps * radialSegs;
  const endCapBase = positions.length / 3;
  for (let j = 0; j < radialSegs; j += 1) {
    const src = (lastRing + j) * 3;
    positions.push(positions[src]!, positions[src + 1]!, positions[src + 2]!);
    vertNormals.push(endCapN[0], endCapN[1], endCapN[2]);
  }
  const endCenterIdx = positions.length / 3;
  const lastPt = ringPts[ringPts.length - 1]!;
  positions.push(lastPt.x, lastPt.y, lastPt.z);
  vertNormals.push(endCapN[0], endCapN[1], endCapN[2]);
  for (let j = 0; j < radialSegs; j += 1) {
    indices.push(endCenterIdx, endCapBase + j, endCapBase + ((j + 1) % radialSegs));
  }

  if (flatEnds) {
    // Clean 2-plane Sutherland-Hodgman clip preserving smooth interpolated tube normals,
    // PLUS watertight flat ground cap strips on z = 0 and z = absH!
    const clippedPos: number[] = [];
    const clippedNrm: number[] = [];
    const evalLow = (v: [number, number, number]) =>
      (v[0] - origin.x) * axis.x + (v[1] - origin.y) * axis.y + (v[2] - origin.z) * axis.z;
    const evalHigh = (v: [number, number, number]) => absH - evalLow(v);
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const ia = indices[i]! * 3;
      const ib = indices[i + 1]! * 3;
      const ic = indices[i + 2]! * 3;
      const pa: [number, number, number] = [positions[ia]!, positions[ia + 1]!, positions[ia + 2]!];
      const pb: [number, number, number] = [positions[ib]!, positions[ib + 1]!, positions[ib + 2]!];
      const pc: [number, number, number] = [positions[ic]!, positions[ic + 1]!, positions[ic + 2]!];
      let na: [number, number, number] = [vertNormals[ia]!, vertNormals[ia + 1]!, vertNormals[ia + 2]!];
      let nb: [number, number, number] = [vertNormals[ib]!, vertNormals[ib + 1]!, vertNormals[ib + 2]!];
      let nc: [number, number, number] = [vertNormals[ic]!, vertNormals[ic + 1]!, vertNormals[ic + 2]!];
      if (flatSides) {
        const e1x = pb[0] - pa[0], e1y = pb[1] - pa[1], e1z = pb[2] - pa[2];
        const e2x = pc[0] - pa[0], e2y = pc[1] - pa[1], e2z = pc[2] - pa[2];
        const fnx = e1y * e2z - e1z * e2y;
        const fny = e1z * e2x - e1x * e2z;
        const fnz = e1x * e2y - e1y * e2x;
        const fnLen = Math.hypot(fnx, fny, fnz) || 1;
        na = [fnx / fnLen, fny / fnLen, fnz / fnLen];
        nb = na;
        nc = na;
      }
      let poly: ClipVert[] = [
        { p: pa, n: na },
        { p: pb, n: nb },
        { p: pc, n: nc },
      ];
      poly = clipPolyPlane(poly, evalLow);
      if (poly.length < 3) continue;
      poly = clipPolyPlane(poly, evalHigh);
      if (poly.length < 3) continue;
      for (let k = 1; k + 1 < poly.length; k += 1) {
        const v0 = poly[0]!;
        const v1 = poly[k]!;
        const v2 = poly[k + 1]!;
        clippedPos.push(v0.p[0], v0.p[1], v0.p[2], v1.p[0], v1.p[1], v1.p[2], v2.p[0], v2.p[1], v2.p[2]);
        clippedNrm.push(v0.n[0], v0.n[1], v0.n[2], v1.n[0], v1.n[1], v1.n[2], v2.n[0], v2.n[1], v2.n[2]);
      }
    }

    // Cap the flat-ground intersection strips at z = 0 (normal = -axis) and z = absH (normal = +axis)
    const addFlatPlaneCap = (planeZ: number, capNormal: [number, number, number]) => {
      const slices: { a: [number, number, number]; b: [number, number, number] }[] = [];
      for (let i = 0; i < ringCount; i += 1) {
        const base = i * radialSegs;
        const hits: [number, number, number][] = [];
        for (let j = 0; j < radialSegs; j += 1) {
          const jNext = (j + 1) % radialSegs;
          const i0 = (base + j) * 3;
          const i1 = (base + jNext) * 3;
          const p0: [number, number, number] = [positions[i0]!, positions[i0 + 1]!, positions[i0 + 2]!];
          const p1: [number, number, number] = [positions[i1]!, positions[i1 + 1]!, positions[i1 + 2]!];
          const d0 = evalLow(p0) - planeZ;
          const d1 = evalLow(p1) - planeZ;
          if ((d0 <= 0 && d1 > 0) || (d0 >= 0 && d1 < 0)) {
            const t = d0 / (d0 - d1);
            hits.push([
              p0[0] + (p1[0] - p0[0]) * t,
              p0[1] + (p1[1] - p0[1]) * t,
              p0[2] + (p1[2] - p0[2]) * t,
            ]);
          }
        }
        if (hits.length >= 2) {
          // Order [a, b] consistently by radial distance from coil axis (inner -> outer)
          const rDist = (pt: [number, number, number]) => {
            const rx = pt[0] - origin.x, ry = pt[1] - origin.y, rz = pt[2] - origin.z;
            const h = rx * axis.x + ry * axis.y + rz * axis.z;
            return Math.hypot(rx - axis.x * h, ry - axis.y * h, rz - axis.z * h);
          };
          hits.sort((u, v) => rDist(u) - rDist(v));
          slices.push({ a: hits[0]!, b: hits[hits.length - 1]! });
        } else if (slices.length > 0) {
          // Connect consecutive slices into a solid cap strip, then reset
          const pushCapTri = (
            u: [number, number, number],
            v: [number, number, number],
            w: [number, number, number],
          ) => {
            const e1x = v[0] - u[0], e1y = v[1] - u[1], e1z = v[2] - u[2];
            const e2x = w[0] - u[0], e2y = w[1] - u[1], e2z = w[2] - u[2];
            const cx = e1y * e2z - e1z * e2y;
            const cy = e1z * e2x - e1x * e2z;
            const cz = e1x * e2y - e1y * e2x;
            const flipW = cx * capNormal[0] + cy * capNormal[1] + cz * capNormal[2] < 0;
            const pA = u, pB = flipW ? w : v, pC = flipW ? v : w;
            clippedPos.push(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2], pC[0], pC[1], pC[2]);
            clippedNrm.push(
              capNormal[0], capNormal[1], capNormal[2],
              capNormal[0], capNormal[1], capNormal[2],
              capNormal[0], capNormal[1], capNormal[2],
            );
          };
          for (let s = 0; s + 1 < slices.length; s += 1) {
            const s0 = slices[s]!;
            const s1 = slices[s + 1]!;
            pushCapTri(s0.a, s0.b, s1.b);
            pushCapTri(s0.a, s1.b, s1.a);
          }
          slices.length = 0;
        }
      }
      if (slices.length >= 2) {
        const pushCapTri = (
          u: [number, number, number],
          v: [number, number, number],
          w: [number, number, number],
        ) => {
          const e1x = v[0] - u[0], e1y = v[1] - u[1], e1z = v[2] - u[2];
          const e2x = w[0] - u[0], e2y = w[1] - u[1], e2z = w[2] - u[2];
          const cx = e1y * e2z - e1z * e2y;
          const cy = e1z * e2x - e1x * e2z;
          const cz = e1x * e2y - e1y * e2x;
          const flipW = cx * capNormal[0] + cy * capNormal[1] + cz * capNormal[2] < 0;
          const pA = u, pB = flipW ? w : v, pC = flipW ? v : w;
          clippedPos.push(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2], pC[0], pC[1], pC[2]);
          clippedNrm.push(
            capNormal[0], capNormal[1], capNormal[2],
            capNormal[0], capNormal[1], capNormal[2],
            capNormal[0], capNormal[1], capNormal[2],
          );
        };
        for (let s = 0; s + 1 < slices.length; s += 1) {
          const s0 = slices[s]!;
          const s1 = slices[s + 1]!;
          pushCapTri(s0.a, s0.b, s1.b);
          pushCapTri(s0.a, s1.b, s1.a);
        }
      }
    };
    addFlatPlaneCap(0, [-axis.x, -axis.y, -axis.z]);
    addFlatPlaneCap(absH, [axis.x, axis.y, axis.z]);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(clippedPos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(clippedNrm, 3));
    return geo;
  }

  let geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  if (flatSides) {
    const nonIdx = geo.toNonIndexed();
    geo.dispose();
    geo = nonIdx;
    geo.computeVertexNormals();
  } else {
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(vertNormals, 3));
  }
  return geo;
}

function pipeSectionSpecs(
  sectionSize: number,
  section: 'circular' | 'polygon' | 'square' | 'triangular',
  sides: number,
  polygonMode: 'inscribed' | 'circumscribed',
): { radialSegs: number; phase: number; outerR: number; flatSides: boolean } {
  if (section === 'square') {
    return { radialSegs: 4, phase: Math.PI / 4, outerR: sectionSize * 0.70710678, flatSides: true };
  }
  if (section === 'triangular') {
    return { radialSegs: 3, phase: 0, outerR: sectionSize * 0.57735, flatSides: true };
  }
  if (section === 'polygon') {
    const n = Math.max(3, Math.min(64, Math.round(sides || 6)));
    const half = sectionSize * 0.5;
    const outerR = polygonMode === 'inscribed' ? half : half / Math.cos(Math.PI / n);
    return { radialSegs: n, phase: n === 4 ? Math.PI / 4 : 0, outerR, flatSides: n <= 24 };
  }
  return { radialSegs: 28, phase: 0, outerR: sectionSize * 0.5, flatSides: false };
}

function trimPipePointsRange(
  rawPoints: PluginVec3[],
  closed: boolean,
  startDistance: number,
  endDistance: number,
): { points: PluginVec3[]; closed: boolean } {
  const totalLen = totalPathLength(rawPoints, closed);
  if (totalLen <= 1e-4) return { points: rawPoints, closed };
  let pts = rawPoints;
  let isClosed = closed;
  if (startDistance > 0.001) {
    let skip = startDistance * totalLen;
    const count = isClosed ? pts.length : pts.length - 1;
    let sliced: PluginVec3[] | null = null;
    for (let i = 0; i < count; i += 1) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (d < 1e-6) continue;
      if (skip < d - 1e-4) {
        const t = skip / d;
        const startPt: PluginVec3 = [
          a[0] + (b[0] - a[0]) * t,
          a[1] + (b[1] - a[1]) * t,
          a[2] + (b[2] - a[2]) * t,
        ];
        sliced = [startPt, ...pts.slice(i + 1), ...(isClosed ? [pts[0]!] : [])];
        break;
      }
      skip -= d;
    }
    if (sliced && sliced.length >= 2) {
      pts = sliced;
      isClosed = false;
    }
  }
  const spanRatio = Math.max(0.01, endDistance - startDistance);
  if (spanRatio < 0.999) {
    return trimPolylineByLength(pts, isClosed, spanRatio * totalLen);
  }
  return { points: pts, closed: isClosed };
}

function buildPipePreviewGeometry(
  rawPoints: PluginVec3[],
  closed: boolean,
  sectionSize: number,
  section: 'circular' | 'polygon' | 'square' | 'triangular',
  sides: number,
  polygonMode: 'inscribed' | 'circumscribed',
  hollow: boolean,
  wallThickness: number,
): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  for (const p of rawPoints) {
    const v = new THREE.Vector3(p[0], p[1], p[2]);
    if (pts.length === 0 || pts[pts.length - 1]!.distanceToSquared(v) > 1e-8) {
      pts.push(v);
    }
  }
  if (closed && pts.length > 2 && pts[0]!.distanceToSquared(pts[pts.length - 1]!) < 1e-6) {
    pts.pop();
  }
  if (pts.length < 2) return new THREE.BufferGeometry();

  const n = pts.length;
  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = i > 0 ? pts[i - 1]! : closed ? pts[n - 1]! : pts[i]!;
    const next = i < n - 1 ? pts[i + 1]! : closed ? pts[0]! : pts[i]!;
    const t = next.clone().sub(prev);
    if (t.lengthSq() < 1e-10) t.set(0, 0, 1);
    else t.normalize();
    tangents.push(t);
  }

  const normals: THREE.Vector3[] = [];
  const binormals: THREE.Vector3[] = [];
  const t0 = tangents[0]!;
  const ref = Math.abs(t0.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const n0 = new THREE.Vector3().crossVectors(ref, t0).normalize();
  const b0 = new THREE.Vector3().crossVectors(t0, n0).normalize();
  normals.push(n0);
  binormals.push(b0);

  const rotQ = new THREE.Quaternion();
  for (let i = 1; i < n; i += 1) {
    rotQ.setFromUnitVectors(tangents[i - 1]!, tangents[i]!);
    const ni = normals[i - 1]!.clone().applyQuaternion(rotQ).normalize();
    const bi = new THREE.Vector3().crossVectors(tangents[i]!, ni).normalize();
    ni.crossVectors(bi, tangents[i]!).normalize();
    normals.push(ni);
    binormals.push(bi);
  }

  const spec = pipeSectionSpecs(sectionSize, section, sides, polygonMode);
  const { radialSegs, phase, outerR, flatSides } = spec;
  const isHollow = hollow && wallThickness > 0 && wallThickness * 2 < sectionSize * 0.96;
  const innerSpec = isHollow
    ? pipeSectionSpecs(Math.max(0.1, sectionSize - wallThickness * 2), section, sides, polygonMode)
    : null;
  const innerR = innerSpec ? innerSpec.outerR : 0;

  const positions: number[] = [];
  const indices: number[] = [];
  const pushRingAt = (i: number, r: number) => {
    const base = positions.length / 3;
    const p = pts[i]!;
    const ni = normals[i]!;
    const bi = binormals[i]!;
    for (let j = 0; j < radialSegs; j += 1) {
      const phi = (j / radialSegs) * Math.PI * 2 + phase;
      const c = Math.cos(phi) * r;
      const s = Math.sin(phi) * r;
      positions.push(p.x + ni.x * c + bi.x * s, p.y + ni.y * c + bi.y * s, p.z + ni.z * c + bi.z * s);
    }
    return base;
  };
  const pushRings = (r: number) => {
    const baseOffset = positions.length / 3;
    for (let i = 0; i < n; i += 1) pushRingAt(i, r);
    return baseOffset;
  };

  const outerBase = pushRings(outerR);
  const ringCount = closed ? n : n - 1;
  for (let i = 0; i < ringCount; i += 1) {
    const r0 = outerBase + i * radialSegs;
    const r1 = outerBase + ((i + 1) % n) * radialSegs;
    for (let j = 0; j < radialSegs; j += 1) {
      const jNext = (j + 1) % radialSegs;
      indices.push(r0 + j, r0 + jNext, r1 + jNext, r0 + j, r1 + jNext, r1 + j);
    }
  }

  if (isHollow) {
    const innerBase = pushRings(innerR);
    for (let i = 0; i < ringCount; i += 1) {
      const r0 = innerBase + i * radialSegs;
      const r1 = innerBase + ((i + 1) % n) * radialSegs;
      for (let j = 0; j < radialSegs; j += 1) {
        const jNext = (j + 1) % radialSegs;
        indices.push(r0 + j, r1 + jNext, r0 + jNext, r0 + j, r1 + j, r1 + jNext);
      }
    }
    if (!closed) {
      // Dedicated cap vertices so flat annular caps never blend normals with curved tube walls!
      const sOut = pushRingAt(0, outerR);
      const sIn = pushRingAt(0, innerR);
      for (let j = 0; j < radialSegs; j += 1) {
        const jNext = (j + 1) % radialSegs;
        indices.push(sOut + j, sIn + jNext, sOut + jNext, sOut + j, sIn + j, sIn + jNext);
      }
      const eOut = pushRingAt(n - 1, outerR);
      const eIn = pushRingAt(n - 1, innerR);
      for (let j = 0; j < radialSegs; j += 1) {
        const jNext = (j + 1) % radialSegs;
        indices.push(eOut + j, eOut + jNext, eIn + jNext, eOut + j, eIn + jNext, eIn + j);
      }
    }
  } else if (!closed) {
    // Dedicated start & end cap rings so flat caps have crisp planar normals (no pillow shading!)
    const startCapRing = pushRingAt(0, outerR);
    const startCenter = positions.length / 3;
    positions.push(pts[0]!.x, pts[0]!.y, pts[0]!.z);
    for (let j = 0; j < radialSegs; j += 1) {
      indices.push(startCenter, startCapRing + ((j + 1) % radialSegs), startCapRing + j);
    }
    const endCapRing = pushRingAt(n - 1, outerR);
    const endCenter = positions.length / 3;
    positions.push(pts[n - 1]!.x, pts[n - 1]!.y, pts[n - 1]!.z);
    for (let j = 0; j < radialSegs; j += 1) {
      indices.push(endCenter, endCapRing + j, endCapRing + ((j + 1) % radialSegs));
    }
  }

  let geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  if (flatSides) {
    const nonIdx = geo.toNonIndexed();
    geo.dispose();
    geo = nonIdx;
  }
  geo.computeVertexNormals();
  return geo;
}

export function syncPluginFastPreview(
  group: THREE.Group,
  state: PluginViewportOverlayState,
  helpers?: PluginHelperLineOverlay | null,
  resolution?: THREE.Vector2,
): void {
  disposeGroup(group);

  if (helpers) {
    const res =
      resolution ??
      new THREE.Vector2(
        typeof window !== 'undefined' ? window.innerWidth : 1280,
        typeof window !== 'undefined' ? window.innerHeight : 720,
      );
    for (const hl of helpers.lines) {
      addDashedHelperLine(group, hl.a, hl.b, res, 1);
    }
    if (helpers.draft) {
      addDashedHelperLine(group, helpers.draft.a, helpers.draft.b, res, 0.78);
    }
    if (helpers.tangentPlane) {
      const pickedColor = themeColor('palette-primitives') || '#34d399';
      for (const tc of helpers.pickedTangents ?? []) {
        addTangentCurveHighlight(group, helpers.tangentPlane, tc, pickedColor, res);
      }
      if (helpers.hoveredTangent) {
        addTangentCurveHighlight(group, helpers.tangentPlane, helpers.hoveredTangent, '#93c5fd', res);
      }
    }
  }

  if (!state) return;

  if (state.mode === 'point-dot') {
    // Native SnapGlyph in Viewport.tsx renders endpoint squares, midpoint triangles, green X,
    // and Origin snaps automatically via `getPrimitiveSnapIndicator()`.
    return;
  }

  if (state.mode === 'footprint') {
    const { plane, corner, length, width } = state;
    if (!(Math.abs(length) > 1e-4) || !(Math.abs(width) > 1e-4)) return;
    const accentHex = themeColor('palette-primitives') || '#34d399';
    const p0 = new THREE.Vector3(...corner);
    const xVec = new THREE.Vector3(...plane.x).normalize();
    const yVec = new THREE.Vector3(...plane.y).normalize();
    const nVec = new THREE.Vector3(...plane.normal).normalize();
    const p1 = p0.clone().addScaledVector(xVec, length);
    const p2 = p1.clone().addScaledVector(yVec, width);
    const p3 = p0.clone().addScaledVector(yVec, width);
    const lift = nVec.clone().multiplyScalar(0.04);

    const fillGeo = new THREE.BufferGeometry().setFromPoints([
      p0.clone().add(lift),
      p1.clone().add(lift),
      p2.clone().add(lift),
      p0.clone().add(lift),
      p2.clone().add(lift),
      p3.clone().add(lift),
    ]);
    const fillMat = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const fill = new THREE.Mesh(fillGeo, fillMat);
    fill.renderOrder = 219;
    fill.raycast = () => null;
    group.add(fill);

    const outlineGeo = new THREE.BufferGeometry().setFromPoints([
      p0.clone().add(lift),
      p1.clone().add(lift),
      p2.clone().add(lift),
      p3.clone().add(lift),
      p0.clone().add(lift),
    ]);
    const outlineMat = new THREE.LineBasicMaterial({
      color: accentHex,
      depthTest: false,
      transparent: true,
      opacity: 0.98,
    });
    const outline = new THREE.Line(outlineGeo, outlineMat);
    outline.renderOrder = 222;
    outline.raycast = () => null;
    group.add(outline);
    return;
  }

  if (state.mode === 'path-hover') {
    if (state.points.length < 2) return;
    const res =
      resolution ??
      new THREE.Vector2(
        typeof window !== 'undefined' ? window.innerWidth : 1280,
        typeof window !== 'undefined' ? window.innerHeight : 720,
      );
    const flat: number[] = [];
    for (const p of state.points) flat.push(p[0], p[1], p[2]);
    if (state.closed && state.points.length > 2) {
      flat.push(state.points[0]![0], state.points[0]![1], state.points[0]![2]);
    }
    const geo = new LineGeometry();
    geo.setPositions(flat);
    const mat = new LineMaterial({
      color: sketchHighlightColor(),
      linewidth: SKETCH_HIGHLIGHT_WIDTH,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      toneMapped: false,
      resolution: res,
    });
    const line = new Line2(geo, mat);
    line.frustumCulled = false;
    line.renderOrder = 226;
    line.raycast = () => null;
    group.add(line);
    return;
  }

  if (state.mode === 'circle-footprint') {
    const { plane, center, diameter } = state;
    const radius = Math.abs(diameter) * 0.5;
    if (!(radius > 1e-4)) return;
    const accentHex = themeColor('palette-primitives') || '#34d399';
    const c = new THREE.Vector3(...center);
    const xVec = new THREE.Vector3(...plane.x).normalize();
    const yVec = new THREE.Vector3(...plane.y).normalize();
    const nVec = new THREE.Vector3(...plane.normal).normalize();
    const lift = nVec.clone().multiplyScalar(0.04);
    const segs = 48;
    const rim: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      rim.push(
        c
          .clone()
          .addScaledVector(xVec, Math.cos(a) * radius)
          .addScaledVector(yVec, Math.sin(a) * radius)
          .add(lift),
      );
    }
    const fanPts: THREE.Vector3[] = [];
    const cLift = c.clone().add(lift);
    for (let i = 0; i < segs; i += 1) {
      fanPts.push(cLift, rim[i]!, rim[i + 1]!);
    }
    const fillGeo = new THREE.BufferGeometry().setFromPoints(fanPts);
    const fillMat = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const fill = new THREE.Mesh(fillGeo, fillMat);
    fill.renderOrder = 219;
    fill.raycast = () => null;
    group.add(fill);

    const outlineGeo = new THREE.BufferGeometry().setFromPoints(rim);
    const outlineMat = new THREE.LineBasicMaterial({
      color: accentHex,
      depthTest: false,
      transparent: true,
      opacity: 0.98,
    });
    const outline = new THREE.Line(outlineGeo, outlineMat);
    outline.renderOrder = 222;
    outline.raycast = () => null;
    group.add(outline);
    return;
  }

  const { primitive, operation } = state.scene;
  if (primitive.kind === 'sketch-curves') {
    const solidColor = sketchHighlightColor() || '#38bdf8';
    const conColor = '#f59e0b';
    for (const poly of primitive.polylines) {
      if (poly.points.length < 2) continue;
      const flat: number[] = [];
      for (const pt of poly.points) flat.push(pt[0], pt[1], pt[2]);
      const lGeo = new LineGeometry();
      lGeo.setPositions(flat);
      const lMat = new LineMaterial({
        color: poly.construction ? conColor : solidColor,
        linewidth: poly.construction ? SKETCH_CURVE_WIDTH : SKETCH_HIGHLIGHT_WIDTH,
        dashed: poly.construction,
        dashSize: 2.2,
        gapSize: 1.4,
        depthTest: false,
        transparent: true,
        opacity: poly.construction ? 0.8 : 0.96,
      });
      if (typeof window !== 'undefined') {
        lMat.resolution.set(window.innerWidth || 1280, window.innerHeight || 720);
      }
      const line = new Line2(lGeo, lMat);
      if (poly.construction) line.computeLineDistances();
      line.renderOrder = 224;
      line.raycast = () => null;
      group.add(line);
    }
    return;
  }
  if (primitive.kind === 'scale-transform' || primitive.kind === 'draft-preview' || primitive.kind === 'pattern-rect-preview' || primitive.kind === 'pattern-circ-preview' || primitive.kind === 'pattern-path-preview' || primitive.kind === 'sweep-preview' || primitive.kind === 'revolve-preview' || primitive.kind === 'align-transform') return;
  const isCut = operation === 'cut';
  const isIntersect = operation === 'intersect';

  if (primitive.kind === 'multi-mesh') {
    for (const part of primitive.parts) {
      for (const g of part.solids) {
        if (part.color && /^#[0-9a-fA-F]{6}$/.test(part.color)) {
          const mat = new THREE.MeshStandardMaterial({
            color: part.color,
            roughness: 0.58,
            metalness: 0.04,
            transparent: true,
            opacity: 0.92,
            side: THREE.DoubleSide,
          });
          const mesh = new THREE.Mesh(g, mat);
          mesh.renderOrder = 110;
          mesh.raycast = () => null;
          attachPrimitivePreviewEdges(mesh, g, 25);
          group.add(mesh);
        } else {
          const { material, renderOrder } = createPrimitivePreviewMaterial({ isIntersect });
          const mesh = new THREE.Mesh(g, material);
          mesh.renderOrder = renderOrder;
          mesh.raycast = () => null;
          if (!isIntersect) attachPrimitivePreviewEdges(mesh, g, 25);
          group.add(mesh);
        }
      }
      for (const cg of part.cutters) {
        group.add(buildUnifiedCutPreviewGroup(cg, 25));
      }
    }
    return;
  }

  if (primitive.kind === 'mesh') {
    for (const g of primitive.solids) {
      if (isCut) {
        const cutShell = buildUnifiedCutPreviewGroup(g, 25);
        group.add(cutShell);
      } else if (state.scene.color && /^#[0-9a-fA-F]{6}$/.test(state.scene.color)) {
        const mat = new THREE.MeshStandardMaterial({
          color: state.scene.color,
          roughness: 0.58,
          metalness: 0.04,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(g, mat);
        mesh.renderOrder = 110;
        mesh.raycast = () => null;
        attachPrimitivePreviewEdges(mesh, g, 25);
        group.add(mesh);
      } else {
        const { material, renderOrder } = createPrimitivePreviewMaterial({ isIntersect });
        const mesh = new THREE.Mesh(g, material);
        mesh.renderOrder = renderOrder;
        mesh.raycast = () => null;
        if (!isIntersect) attachPrimitivePreviewEdges(mesh, g, 25);
        group.add(mesh);
      }
    }
    for (const cg of primitive.cutters) {
      const cutShell = buildUnifiedCutPreviewGroup(cg, 25);
      group.add(cutShell);
    }
    return;
  }

  let geo: THREE.BufferGeometry;
  const mat4 = new THREE.Matrix4();

  if (primitive.kind === 'box') {
    geo = new THREE.BoxGeometry(primitive.length, primitive.width, primitive.height);
    const xv = new THREE.Vector3(...primitive.x).normalize();
    const yv = new THREE.Vector3(...primitive.y).normalize();
    const nv = new THREE.Vector3(...primitive.normal).normalize();
    mat4.makeBasis(xv, yv, nv);
    mat4.setPosition(primitive.center[0], primitive.center[1], primitive.center[2]);
  } else if (primitive.kind === 'cylinder') {
    geo = new THREE.CylinderGeometry(
      Math.abs(primitive.diameter) * 0.5,
      Math.abs(primitive.diameter) * 0.5,
      Math.abs(primitive.height),
      40,
    );
    const axis = new THREE.Vector3(...primitive.axis).normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    mat4.compose(
      new THREE.Vector3(...primitive.center),
      quat,
      new THREE.Vector3(1, 1, 1),
    );
  } else if (primitive.kind === 'sphere') {
    geo = new THREE.SphereGeometry(primitive.diameter * 0.5, 32, 24);
    mat4.makeTranslation(primitive.center[0], primitive.center[1], primitive.center[2]);
  } else if (primitive.kind === 'torus') {
    geo = new THREE.TorusGeometry(primitive.diameter * 0.5, primitive.thickness * 0.5, 20, 48);
    const axis = new THREE.Vector3(...primitive.axis).normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis);
    mat4.compose(
      new THREE.Vector3(...primitive.center),
      quat,
      new THREE.Vector3(1, 1, 1),
    );
  } else if (primitive.kind === 'coil') {
    geo = buildCoilPreviewGeometry(
      new THREE.Vector3(...primitive.center),
      new THREE.Vector3(...primitive.x).normalize(),
      new THREE.Vector3(...primitive.y).normalize(),
      new THREE.Vector3(...primitive.normal).normalize(),
      primitive.diameter * 0.5,
      primitive.height,
      primitive.revolutions,
      primitive.sectionSize,
      primitive.section,
      primitive.angleDeg,
      primitive.sides,
      primitive.polygonMode,
      primitive.flatEnds,
    );
  } else {
    const rawPts = primitive.flip ? primitive.path.points.slice().reverse() : primitive.path.points;
    const trimmed = trimPipePointsRange(
      rawPts,
      Boolean(primitive.path.closed),
      primitive.startDistance,
      primitive.distance,
    );
    geo = buildPipePreviewGeometry(
      trimmed.points,
      trimmed.closed,
      primitive.sectionSize,
      primitive.section,
      primitive.sides,
      primitive.polygonMode,
      primitive.hollow,
      primitive.wallThickness,
    );
  }

  if (isCut) {
    const solidMeshes = state.solidMeshes ?? [];
    if (solidMeshes.length > 0) {
      // Fast GPU Parity-Stencil CSG for Solid - Primitive (identical to native Box/Cylinder):
      // Pass 1 (130): Write primitive BackSide depth where not occluded by a solid face in front.
      const depthMat = new THREE.MeshBasicMaterial({
        side: THREE.BackSide,
        colorWrite: false,
        depthWrite: true,
        depthTest: true,
      });
      const depthMesh = new THREE.Mesh(geo, depthMat);
      depthMesh.applyMatrix4(mat4);
      depthMesh.renderOrder = 130;
      depthMesh.raycast = () => null;
      group.add(depthMesh);

      // Pass 2 (131): Toggle stencil (0 <-> 255) for every solid face strictly behind primitive BackSide.
      for (const srcMesh of solidMeshes) {
        if (!srcMesh.visible || !srcMesh.geometry) continue;
        const parityProxy = new THREE.Mesh(srcMesh.geometry, pluginStencilParityMat);
        parityProxy.matrixAutoUpdate = false;
        parityProxy.matrix.copy(srcMesh.matrixWorld);
        parityProxy.matrixWorld.copy(srcMesh.matrixWorld);
        parityProxy.renderOrder = 131;
        parityProxy.raycast = () => null;
        parityProxy.userData = { sharedGeometry: true, sharedMaterial: true };
        group.add(parityProxy);
      }

      // Pass 3 (132): Shade carved interior cavity walls where stencil is odd, matching
      // the exact color/material/roughness of the solid being cut.
      const solidFaceHex = themeColor('solid-face') || '#968e82';
      const sampleMat = solidMeshes.find(
        (m) => m.visible && m.material instanceof THREE.MeshStandardMaterial,
      )?.material as THREE.MeshStandardMaterial | undefined;
      const cavityMat = new THREE.MeshStandardMaterial({
        color: sampleMat ? sampleMat.color.clone() : new THREE.Color(solidFaceHex),
        map: sampleMat?.map ?? null,
        roughness: sampleMat ? sampleMat.roughness : 0.62,
        metalness: sampleMat ? sampleMat.metalness : 0.04,
        side: THREE.BackSide,
        depthTest: true,
        depthFunc: THREE.EqualDepth,
        depthWrite: false,
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ZeroStencilOp,
        stencilZFail: THREE.ZeroStencilOp,
        stencilZPass: THREE.ZeroStencilOp,
      });
      const cavityMesh = new THREE.Mesh(geo, cavityMat);
      cavityMesh.applyMatrix4(mat4);
      cavityMesh.renderOrder = 132;
      cavityMesh.raycast = () => null;
      cavityMesh.userData = { sharedGeometry: true };
      group.add(cavityMesh);
    }

    // Pass 4 (140+): Unified vibrant red cutting shell + crisp #ff5247 & x-ray edges (matching Extrude Cut)
    const cutShell = buildUnifiedCutPreviewGroup(geo, 25);
    cutShell.applyMatrix4(mat4);
    group.add(cutShell);
    return;
  }

  const { material, renderOrder } = createPrimitivePreviewMaterial({ isIntersect });
  const mesh = new THREE.Mesh(geo, material);
  mesh.applyMatrix4(mat4);
  mesh.renderOrder = renderOrder;
  mesh.raycast = () => null;
  if (!isIntersect) attachPrimitivePreviewEdges(mesh, geo, 25);
  group.add(mesh);
}

/**
 * Renders committed Mesh-Mode (`renderMode: 'mesh'`) plugin features directly into a
 * Three.js scene group using solid-body shading + crisp edges (0 ms WASM rebuild cost!).
 */
export function syncCommittedPluginMeshes(
  group: THREE.Group,
  scenes: readonly { featureId: string; scene: FastPluginPreviewScene }[],
): void {
  disposeGroup(group);
  if (scenes.length === 0) return;
  const solidHex = themeColor('solid-face') || '#968e82';
  const edgeHex = themeColor('solid-edge') || '#e2e8f0';
  for (const { featureId, scene } of scenes) {
    const baked = bakePrimitiveToMesh(scene.primitive);
    for (const g of baked.solids) {
      const mat = new THREE.MeshStandardMaterial({
        color: solidHex,
        roughness: 0.62,
        metalness: 0.04,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.userData = { pluginMeshFeatureId: featureId };
      mesh.raycast = () => null;
      group.add(mesh);

      const edgesGeo = new THREE.EdgesGeometry(g, 25);
      const edgesMat = new THREE.LineBasicMaterial({
        color: edgeHex,
        transparent: true,
        opacity: 0.65,
      });
      const edges = new THREE.LineSegments(edgesGeo, edgesMat);
      edges.raycast = () => null;
      group.add(edges);
    }
    for (const cg of baked.cutters) cg.dispose();
  }
}
