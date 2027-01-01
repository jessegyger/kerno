/**
 * Fast `manifold-3d` evaluator for Mesh-Mode (`renderMode: 'mesh'`) declarative plugins
 * (`src/plugins/pluginMeshEval.ts`).
 *
 * Runs inside the Geometry Worker (and Node/Vitest) so Mesh-Mode plugins produce real
 * watertight `TessellatedSolid` bodies in the viewport, Appearances, Simulate, 3D Print
 * Workspace, STL, and Multi-Color 3MF — with zero SMLib NURBS overhead until converted to B-Rep.
 */
import type { Manifold, ManifoldToplevel, Mat4, Vec2 } from 'manifold-3d';
import type { DocumentModel, FeatureNode } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import { angleDeg, lengthMm, type ExpressionInput } from '../core/expressions/parameters';
import { resolveDocumentConstructionPlanes } from '../construction/planes';
import { resolveBodyPrintProfile } from '../print/printProfiles';
import { getWorkerPluginDef } from './pluginEval';
import { encodeQrMatrix, traceQrIslands } from './qrEncode';
import type {
  PluginBooleanOp,
  PluginBuildApi,
  PluginBuildOutput,
  PluginPlaneValue,
  PluginPointValue,
  PluginPrintProfileInfo,
  PluginShapeHandle,
  PluginVec3,
} from './types';

export interface EvaluatedPluginManifoldPart {
  bodyId: string;
  manifold: Manifold;
  operation?: 'new_body' | 'join';
  targetBodyId?: string;
}

export type EvaluatedPluginManifoldResult =
  | {
      ok: true;
      operation: PluginBooleanOp;
      targetBodyId?: string;
      parts: EvaluatedPluginManifoldPart[];
    }
  | { ok: false; error: string };

function asVec3(raw: unknown, fallback: PluginVec3): PluginVec3 {
  if (Array.isArray(raw) && raw.length >= 3) {
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    const z = Number(raw[2]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
  }
  return fallback;
}

function norm3(v: PluginVec3): PluginVec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross3(a: PluginVec3, b: PluginVec3): PluginVec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function orthonormalBasis(n: PluginVec3): { x: PluginVec3; y: PluginVec3; normal: PluginVec3 } {
  const nz = norm3(n);
  const ref: PluginVec3 = Math.abs(nz[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const x = norm3(cross3(ref, nz));
  const y = cross3(nz, x);
  return { x, y, normal: nz };
}

/** Column-major 4x4 affine matrix mapping local (x, y, z) -> origin + x*xAxis + y*yAxis + z*zAxis. */
function frameMat4(origin: PluginVec3, x: PluginVec3, y: PluginVec3, z: PluginVec3): Mat4 {
  return [
    x[0], x[1], x[2], 0,
    y[0], y[1], y[2], 0,
    z[0], z[1], z[2], 0,
    origin[0], origin[1], origin[2], 1,
  ];
}

function signedArea2D(pts: readonly [number, number][]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

function ensureOrientation(pts: readonly [number, number][], ccw: boolean): Vec2[] {
  const area = signedArea2D(pts);
  const wantFlip = ccw ? area < 0 : area > 0;
  const arr = wantFlip ? pts.slice().reverse() : pts.slice();
  return arr.map(([x, y]) => [x, y] as Vec2);
}

function buildPrintProfileInfo(doc: DocumentModel, bodyId?: string): PluginPrintProfileInfo | null {
  const resolved = resolveBodyPrintProfile(doc, bodyId ?? '');
  if (!resolved) return null;
  const p = resolved.profile;
  return {
    printerName: p.printer.name,
    nozzleMm: p.nozzleMm ?? p.printer.nozzleMm ?? 0.4,
    layerHeightMm: p.layerHeightMm ?? p.printer.layerHeightMm ?? 0.2,
    maxOverhangDeg: p.printer.maxOverhangDeg ?? 45,
    bedX: p.printer.bedX,
    bedY: p.printer.bedY,
    bedZ: p.printer.bedZ,
    clearanceSnugMm: p.material.clearanceSnugMm ?? 0.15,
    clearanceStandardMm: p.material.clearanceStandardMm ?? 0.25,
    clearanceLooseMm: p.material.clearanceLooseMm ?? 0.4,
  };
}

/**
 * Evaluate a Mesh-Mode `plugin.feature` directly into `manifold-3d` `Manifold` solid(s).
 * Caller takes ownership of returned `Manifold` instances and must `.delete()` them.
 */
export function evaluatePluginFeatureToManifolds(
  M: ManifoldToplevel,
  doc: DocumentModel,
  feature: FeatureNode,
  ctx: EvalContext,
): EvaluatedPluginManifoldResult | null {
  if (feature.type !== 'plugin.feature' || feature.suppressed || feature.params.renderMode !== 'mesh') {
    return null;
  }
  const pluginId = typeof feature.params.pluginId === 'string' ? feature.params.pluginId : '';
  const def = getWorkerPluginDef(pluginId);
  if (!def) {
    return { ok: false, error: `Plugin "${pluginId}" is not installed.` };
  }

  const rawValues =
    feature.params.values && typeof feature.params.values === 'object'
      ? (feature.params.values as Record<string, unknown>)
      : {};

  const evaluatedInputs: Record<string, unknown> = {};
  let firstHostBodyId: string | undefined;

  for (const inp of def.inputs) {
    const raw = rawValues[inp.id];
    switch (inp.type) {
      case 'length': {
        try {
          const mm = lengthMm((raw ?? inp.default ?? '20') as ExpressionInput, ctx);
          if (!Number.isFinite(mm)) return { ok: false, error: `Invalid length for "${inp.label}".` };
          evaluatedInputs[inp.id] = mm;
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : `Invalid length for "${inp.label}".` };
        }
        break;
      }
      case 'angle': {
        try {
          const deg = angleDeg((raw ?? inp.default ?? '0') as ExpressionInput, ctx);
          if (!Number.isFinite(deg)) return { ok: false, error: `Invalid angle for "${inp.label}".` };
          evaluatedInputs[inp.id] = deg;
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : `Invalid angle for "${inp.label}".` };
        }
        break;
      }
      case 'number': {
        const n = Number(raw ?? inp.default ?? 0);
        if (!Number.isFinite(n)) return { ok: false, error: `Invalid number for "${inp.label}".` };
        evaluatedInputs[inp.id] = inp.integer ? Math.round(n) : n;
        break;
      }
      case 'text':
        evaluatedInputs[inp.id] = String(raw ?? inp.default ?? '');
        break;
      case 'color': {
        const c = String(raw ?? inp.default ?? '#18181b').trim();
        evaluatedInputs[inp.id] = /^#[0-9a-fA-F]{6}$/.test(c) ? c : '#18181b';
        break;
      }
      case 'boolean':
        evaluatedInputs[inp.id] = raw === undefined ? Boolean(inp.default) : Boolean(raw);
        break;
      case 'select':
        evaluatedInputs[inp.id] = String(raw ?? inp.default ?? inp.options[0]?.value ?? '');
        break;
      case 'plane': {
        const stored = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<PluginPlaneValue>) : null;
        if (!stored) {
          if (!inp.optional) return { ok: false, error: `Select a plane for "${inp.label}".` };
          evaluatedInputs[inp.id] = null;
          break;
        }
        let planeVal: PluginPlaneValue = {
          kind: stored.kind ?? 'datum',
          datum: stored.datum,
          constructionId: stored.constructionId,
          body: stored.body,
          faceName: stored.faceName,
          origin: asVec3(stored.origin, [0, 0, 0]),
          x: asVec3(stored.x, [1, 0, 0]),
          y: asVec3(stored.y, [0, 1, 0]),
          normal: asVec3(stored.normal, [0, 0, 1]),
        };
        if (planeVal.kind === 'construction' && planeVal.constructionId) {
          const live = resolveDocumentConstructionPlanes(doc).find((p) => p.id === planeVal.constructionId);
          if (live) {
            planeVal = { ...planeVal, origin: live.origin, x: live.x, y: live.y, normal: live.normal };
          }
        }
        if (planeVal.body && !firstHostBodyId) firstHostBodyId = planeVal.body;
        evaluatedInputs[inp.id] = planeVal;
        break;
      }
      case 'point': {
        const stored = raw && typeof raw === 'object' ? (raw as Partial<PluginPointValue>) : null;
        if (!stored) {
          if (!inp.optional) return { ok: false, error: `Pick a point for "${inp.label}".` };
          evaluatedInputs[inp.id] = null;
          break;
        }
        const uv: [number, number] =
          Array.isArray(stored.uv) && stored.uv.length >= 2
            ? [Number(stored.uv[0]) || 0, Number(stored.uv[1]) || 0]
            : [0, 0];
        const point = Array.isArray(stored.point) ? asVec3(stored.point, [0, 0, 0]) : ([0, 0, 0] as PluginVec3);
        evaluatedInputs[inp.id] = { point, uv } satisfies PluginPointValue;
        break;
      }
      default:
        evaluatedInputs[inp.id] = raw ?? null;
        break;
    }
  }

  const shapes = new Map<string, Manifold>();
  let nextIdx = 0;
  const reg = (m: Manifold): PluginShapeHandle => {
    const id = `pm_${nextIdx++}`;
    shapes.set(id, m);
    return { __pluginShape: true, id };
  };
  const unwrap = (item: PluginBuildOutput | PluginShapeHandle): Manifold => {
    const handle = '__pluginShape' in item ? item : item?.shape;
    const found = handle ? shapes.get(handle.id) : undefined;
    if (!found) throw new Error('Expected a valid plugin shape handle.');
    return found;
  };
  const disposeAllExcept = (keepIds: ReadonlySet<string>) => {
    for (const [id, m] of shapes.entries()) {
      if (!keepIds.has(id)) {
        try { m.delete(); } catch { /* ignore */ }
      }
    }
  };

  const unsupported = (name: string): never => {
    throw new Error(`api.${name}() is not supported in Mesh Mode; switch this feature to B-Rep.`);
  };

  const api: PluginBuildApi = {
    box(length, width, height, options) {
      const absL = Math.abs(length);
      const absW = Math.abs(width);
      const absH = Math.abs(height);
      if (!(absL > 1e-4) || !(absW > 1e-4) || !(absH > 1e-4)) {
        throw new Error('Box dimensions must be greater than zero.');
      }
      const normal = norm3(asVec3(options?.normal, [0, 0, 1]));
      const basis =
        options?.x && options?.y
          ? { x: norm3(asVec3(options.x, [1, 0, 0])), y: norm3(asVec3(options.y, [0, 1, 0])), normal }
          : orthonormalBasis(normal);
      const center = asVec3(options?.center, [0, 0, 0]);
      const base = M.Manifold.cube([absL, absW, absH], true);
      const transformed = base.transform(frameMat4(center, basis.x, basis.y, basis.normal));
      base.delete();
      return {
        shape: reg(transformed),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    cylinder(diameter, height, options) {
      const r = Math.abs(diameter) * 0.5;
      const absH = Math.abs(height);
      if (!(r > 1e-4) || !(absH > 1e-4)) throw new Error('Cylinder diameter and height must be greater than zero.');
      const axis = norm3(asVec3(options?.axis, [0, 0, 1]));
      const basis = orthonormalBasis(axis);
      const center = asVec3(options?.center, [0, 0, 0]);
      const base = M.Manifold.cylinder(absH, r, r, 36, true);
      const transformed = base.transform(frameMat4(center, basis.x, basis.y, basis.normal));
      base.delete();
      return {
        shape: reg(transformed),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    sphere(diameter, options) {
      const r = Math.abs(diameter) * 0.5;
      if (!(r > 1e-4)) throw new Error('Sphere diameter must be greater than zero.');
      const center = asVec3(options?.center, [0, 0, 0]);
      const base = M.Manifold.sphere(r, 32);
      const moved = base.translate(center);
      base.delete();
      return {
        shape: reg(moved),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    torus() { return unsupported('torus'); },
    coil() { return unsupported('coil'); },
    pipe() { return unsupported('pipe'); },
    extrude(points2D, height, options) {
      if (!Array.isArray(points2D) || points2D.length < 3 || !(Math.abs(height) > 1e-5)) {
        throw new Error('Extrude requires a closed 2D polygon and non-zero height.');
      }
      const absH = Math.abs(height);
      const sign = height < 0 ? -1 : 1;
      const origin = asVec3(options?.origin, [0, 0, 0]);
      const rawNormal = norm3(asVec3(options?.normal, [0, 0, 1]));
      const basis =
        options?.x && options?.y
          ? { x: norm3(asVec3(options.x, [1, 0, 0])), y: norm3(asVec3(options.y, [0, 1, 0])), normal: rawNormal }
          : orthonormalBasis(rawNormal);
      const contours: Vec2[][] = [ensureOrientation(points2D, true)];
      if (Array.isArray(options?.holes)) {
        for (const h of options.holes) {
          if (Array.isArray(h) && h.length >= 3) {
            contours.push(ensureOrientation(h, false));
          }
        }
      }
      const cs = new M.CrossSection(contours, 'EvenOdd');
      const rawExtruded = M.Manifold.extrude(cs, absH);
      cs.delete();
      const shiftOrigin: PluginVec3 =
        sign < 0
          ? [
              origin[0] - basis.normal[0] * absH,
              origin[1] - basis.normal[1] * absH,
              origin[2] - basis.normal[2] * absH,
            ]
          : origin;
      const transformed = rawExtruded.transform(frameMat4(shiftOrigin, basis.x, basis.y, basis.normal));
      rawExtruded.delete();
      return {
        shape: reg(transformed),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    extrudeRegions(regions, height, options) {
      const valid = Array.isArray(regions)
        ? regions.filter((r) => r && Array.isArray(r.outer) && r.outer.length >= 3)
        : [];
      if (valid.length === 0 || !(Math.abs(height) > 1e-5)) {
        throw new Error('extrudeRegions requires at least one closed 2D region and non-zero height.');
      }
      const absH = Math.abs(height);
      const sign = height < 0 ? -1 : 1;
      const origin = asVec3(options?.origin, [0, 0, 0]);
      const rawNormal = norm3(asVec3(options?.normal, [0, 0, 1]));
      const basis =
        options?.x && options?.y
          ? { x: norm3(asVec3(options.x, [1, 0, 0])), y: norm3(asVec3(options.y, [0, 1, 0])), normal: rawNormal }
          : orthonormalBasis(rawNormal);
      const contours: Vec2[][] = [];
      for (const r of valid) {
        contours.push(ensureOrientation(r.outer, true));
        if (Array.isArray(r.holes)) {
          for (const h of r.holes) {
            if (Array.isArray(h) && h.length >= 3) contours.push(ensureOrientation(h, false));
          }
        }
      }
      const cs = new M.CrossSection(contours, 'EvenOdd');
      const rawExtruded = M.Manifold.extrude(cs, absH);
      cs.delete();
      const shiftOrigin: PluginVec3 =
        sign < 0
          ? [
              origin[0] - basis.normal[0] * absH,
              origin[1] - basis.normal[1] * absH,
              origin[2] - basis.normal[2] * absH,
            ]
          : origin;
      const transformed = rawExtruded.transform(frameMat4(shiftOrigin, basis.x, basis.y, basis.normal));
      rawExtruded.delete();
      return {
        shape: reg(transformed),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },
    fuse(a, b) {
      return reg(unwrap(a).add(unwrap(b)));
    },
    cut(a, b) {
      return reg(unwrap(a).subtract(unwrap(b)));
    },
    intersect(a, b) {
      return reg(unwrap(a).intersect(unwrap(b)));
    },
    translate(shape, delta) {
      return reg(unwrap(shape).translate(asVec3(delta, [0, 0, 0])));
    },
    rotate(shape, anglesDeg, pivot) {
      const a = asVec3(anglesDeg, [0, 0, 0]);
      if (pivot) {
        const p = asVec3(pivot, [0, 0, 0]);
        const s1 = unwrap(shape).translate([-p[0], -p[1], -p[2]]);
        const s2 = s1.rotate(a);
        s1.delete();
        const s3 = s2.translate(p);
        s2.delete();
        return reg(s3);
      }
      return reg(unwrap(shape).rotate(a));
    },
    scale(shape, factor, center) {
      const f: PluginVec3 = Array.isArray(factor)
        ? asVec3(factor, [1, 1, 1])
        : [Number(factor) || 1, Number(factor) || 1, Number(factor) || 1];
      if (center) {
        const c = asVec3(center, [0, 0, 0]);
        const s1 = unwrap(shape).translate([-c[0], -c[1], -c[2]]);
        const s2 = s1.scale(f);
        s1.delete();
        const s3 = s2.translate(c);
        s2.delete();
        return reg(s3);
      }
      return reg(unwrap(shape).scale(f));
    },
    mirror(shape, plane) {
      const p = asVec3(plane.origin, [0, 0, 0]);
      const n = norm3(asVec3(plane.normal, [1, 0, 0]));
      const s1 = unwrap(shape).translate([-p[0], -p[1], -p[2]]);
      const s2 = s1.mirror(n);
      s1.delete();
      const s3 = s2.translate(p);
      s2.delete();
      return reg(s3);
    },
    fillet() { return unsupported('fillet'); },
    chamfer() { return unsupported('chamfer'); },
    shell() { return unsupported('shell'); },
    splitBody() { return unsupported('splitBody'); },
    mirrorSolid() { return unsupported('mirrorSolid'); },
    scaleBodies() { return unsupported('scaleBodies'); },
    draftSolid() { return unsupported('draftSolid'); },
    combineBodies() { return unsupported('combineBodies'); },
    patternRect() { return unsupported('patternRect'); },
    patternCirc() { return unsupported('patternCirc'); },
    patternPath() { return unsupported('patternPath'); },
    sweep() { return unsupported('sweep'); },
    revolve() { return unsupported('revolve'); },
    loft() { return unsupported('loft'); },
    align() { return unsupported('align'); },
    qrMatrix(text, options) {
      return encodeQrMatrix(String(text ?? ''), options);
    },
    qrIslands(modules, moduleSizeMm, options) {
      return traceQrIslands(modules, moduleSizeMm, options);
    },
    multiBody(parts) {
      const outputBodies: NonNullable<PluginBuildOutput['outputBodies']> = [];
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        if (!part || !part.shape) continue;
        const suffix = String(part.id || `part${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_');
        const handle = '__pluginShape' in part.shape ? part.shape : part.shape.shape;
        if (!handle || !handle.__pluginShape) continue;
        outputBodies.push({
          bodyId: `body_${feature.id}_${suffix}`,
          shape: handle,
          ...(part.name ? { name: part.name } : {}),
          ...(part.color ? { color: part.color } : {}),
          ...(part.operation ? { operation: part.operation } : {}),
          ...(part.targetBodyId ? { targetBodyId: part.targetBodyId } : {}),
        });
      }
      return { operation: 'addBodies', outputBodies };
    },
    printProfile: buildPrintProfileInfo(doc, firstHostBodyId),
  };

  try {
    if (typeof def.build !== 'function') {
      return { ok: false, error: `Plugin "${def.name}" does not define a 3D build() function.` };
    }
    const out = def.build(evaluatedInputs, api);
    if (!out || typeof out !== 'object') {
      disposeAllExcept(new Set());
      return { ok: false, error: `Plugin "${def.name}" returned no geometry.` };
    }
    const rawOp: PluginBooleanOp =
      !('__pluginShape' in out) && out.operation ? out.operation : 'new_body';

    if (rawOp === 'addBodies' && !('__pluginShape' in out) && Array.isArray(out.outputBodies)) {
      const keepIds = new Set<string>();
      const parts: EvaluatedPluginManifoldPart[] = [];
      for (const item of out.outputBodies) {
        const m = shapes.get(item.shape.id);
        if (!m || m.isEmpty()) continue;
        const extra = {
          ...(item.operation ? { operation: item.operation } : {}),
          ...(item.targetBodyId ? { targetBodyId: item.targetBodyId } : {}),
        };
        if (keepIds.has(item.shape.id)) {
          // Duplicate handle reference — clone via zero-translate so each body owns its Manifold
          parts.push({ bodyId: item.bodyId, manifold: m.translate([0, 0, 0]), ...extra });
        } else {
          keepIds.add(item.shape.id);
          parts.push({ bodyId: item.bodyId, manifold: m, ...extra });
        }
      }
      disposeAllExcept(keepIds);
      return { ok: true, operation: 'addBodies', parts };
    }

    const handle = '__pluginShape' in out ? out : out.shape;
    const m = handle ? shapes.get(handle.id) : undefined;
    if (!m || m.isEmpty()) {
      disposeAllExcept(new Set());
      return { ok: false, error: `Plugin "${def.name}" produced empty geometry.` };
    }
    disposeAllExcept(new Set([handle!.id]));
    const bodyId =
      typeof feature.params.body === 'string' && feature.params.body
        ? feature.params.body
        : `body_${feature.id}`;
    const targetBodyId =
      !('__pluginShape' in out) && out.targetBodyId ? out.targetBodyId : firstHostBodyId;
    return {
      ok: true,
      operation: rawOp,
      targetBodyId,
      parts: [{ bodyId, manifold: m }],
    };
  } catch (err) {
    disposeAllExcept(new Set());
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
