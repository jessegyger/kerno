/**
 * 120 FPS Main-Thread Three.js Preview Renderer for Declarative Plugins (`src/plugins/fastPreview.ts`).
 *
 * Runs `plugin.build(inputs, fastApi)` synchronously in < 0.1 ms:
 *   - If the plugin only emits primitives/transforms (`box`, `cylinder`, `sphere`, `torus`,
 *     `translate`, `scale`), renders them directly as crisp Three.js preview meshes with
 *     zero Web Worker round-trips (buttery-smooth 120 FPS dragging).
 *   - If the plugin calls a B-Rep boolean (`fuse`, `cut`, `intersect`), returns `null` so
 *     the session falls back to the Geometry Worker's `regeneratePreview`.
 *
 * Also renders native Step 2 point-snap dots and 2D footprint marquee rectangles on the plane.
 */
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { DocumentModel } from '../core/document/types';
import { angleDeg, lengthMm, parameterContext, type ExpressionInput } from '../core/expressions/parameters';
import { SKETCH_CURVE_WIDTH } from '../sketch/style';
import type { TangentCurve2D } from '../sketch/circle';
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
    };

export interface FastPluginPreviewScene {
  primitive: FastPrimitive;
  operation: PluginBooleanOp;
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
  } else {
    [cx, cy, cz] = p.center;
    const r = Math.max(0.01, (p.diameter + p.thickness) * 0.5 - 0.1);
    hx = r;
    hy = r;
    hz = Math.max(0.01, p.thickness * 0.5 - 0.05);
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
  const pad = touchTol * 2;
  const expanded: FastPrimitive =
    p.kind === 'box'
      ? { ...p, length: p.length + pad, width: p.width + pad, height: p.height + pad }
      : p.kind === 'cylinder'
        ? { ...p, diameter: p.diameter + pad, height: p.height + pad }
        : p.kind === 'sphere'
          ? { ...p, diameter: p.diameter + pad }
          : { ...p, thickness: p.thickness + pad };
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

/**
 * Attempt to evaluate `plugin.build()` into a fast 120 FPS Three.js preview descriptor.
 * Returns `null` if the plugin needs the WASM kernel (e.g. uses boolean ops) or inputs are incomplete.
 */
export function tryBuildFastPluginPreview(
  def: KernoPluginDef,
  values: Record<string, unknown>,
  doc: DocumentModel,
): FastPluginPreviewScene | null {
  const ctx = parameterContext(doc);
  const evalInputs: Record<string, unknown> = {};

  for (const inp of def.inputs) {
    const raw = values[inp.id];
    if ((inp.type === 'plane' || inp.type === 'point' || inp.type === 'face') && !inp.optional && !raw) {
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
    fuse() {
      throw new NeedsKernelPreviewError();
    },
    cut() {
      throw new NeedsKernelPreviewError();
    },
    intersect() {
      throw new NeedsKernelPreviewError();
    },
    translate(shape, delta) {
      const s = unwrap(shape);
      const d = asVec3(delta, [0, 0, 0]);
      const next: FastPrimitive = {
        ...s,
        center: [s.center[0] + d[0], s.center[1] + d[1], s.center[2] + d[2]],
      };
      return reg(next);
    },
    scale() {
      throw new NeedsKernelPreviewError();
    },
    printProfile: null,
  };

  try {
    const out = def.build(evalInputs, api);
    if (!out || typeof out !== 'object') return null;
    const primitive = unwrap(out);
    const operation: PluginBooleanOp =
      !('__pluginShape' in out) && out.operation ? out.operation : 'new_body';
    return { primitive, operation };
  } catch {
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
  const isCut = operation === 'cut';
  const isIntersect = operation === 'intersect';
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
  } else {
    geo = new THREE.TorusGeometry(primitive.diameter * 0.5, primitive.thickness * 0.5, 20, 48);
    const axis = new THREE.Vector3(...primitive.axis).normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis);
    mat4.compose(
      new THREE.Vector3(...primitive.center),
      quat,
      new THREE.Vector3(1, 1, 1),
    );
  }

  if (isCut) {
    const solidMeshes = state.solidMeshes ?? [];
    if (solidMeshes.length > 0) {
      // Exact 120 FPS GPU Parity-Stencil CSG for Solid - Primitive (identical to native Box/Cylinder):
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
