/**
 * Geometry Worker evaluator for declarative Kerno plugins (`plugin.feature`).
 *
 * Runs inside the Geometry Worker (and headless Node/Vitest) without leaking any
 * `@classcad/smlibwasm` internals to plugin code.
 */
import type { DocumentModel, FeatureNode } from '../core/document/types';
import { angleDeg, lengthMm, type ExpressionInput } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import type { ShapeHandle, SMLibKernelAdapter } from '../kernel/adapter';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import { resolveDocumentConstructionPlanes } from '../construction/planes';
import { resolveBodyPrintProfile } from '../print/printProfiles';
import { reversePipeSegments, totalPathLength } from '../solid/pathPick';
import { applyPrimitiveBoolean } from '../solid/primitiveBoolean';
import type { PrimitiveOperation } from '../solid/sphere';
import { compilePluginSource } from './loader';
import { encodeQrMatrix, traceQrIslands } from './qrEncode';
import { BUILTIN_BOX_PLUGIN_ID, BUILTIN_BOX_PLUGIN_SOURCE } from './builtins/boxPlugin';
import { BUILTIN_COIL_PLUGIN_ID, BUILTIN_COIL_PLUGIN_SOURCE } from './builtins/coilPlugin';
import { BUILTIN_COMBINE_PLUGIN_ID, BUILTIN_COMBINE_PLUGIN_SOURCE } from './builtins/combinePlugin';
import { BUILTIN_CYLINDER_PLUGIN_ID, BUILTIN_CYLINDER_PLUGIN_SOURCE } from './builtins/cylinderPlugin';
import { BUILTIN_DRAFT_PLUGIN_ID, BUILTIN_DRAFT_PLUGIN_SOURCE } from './builtins/draftPlugin';
import { BUILTIN_MIRROR_PLUGIN_ID, BUILTIN_MIRROR_PLUGIN_SOURCE } from './builtins/mirrorPlugin';
import { BUILTIN_PATTERN_RECT_PLUGIN_ID, BUILTIN_PATTERN_RECT_PLUGIN_SOURCE } from './builtins/patternRectPlugin';
import { BUILTIN_PATTERN_CIRC_PLUGIN_ID, BUILTIN_PATTERN_CIRC_PLUGIN_SOURCE } from './builtins/patternCircPlugin';
import { BUILTIN_PATTERN_PATH_PLUGIN_ID, BUILTIN_PATTERN_PATH_PLUGIN_SOURCE } from './builtins/patternPathPlugin';
import { BUILTIN_REVOLVE_PLUGIN_ID, BUILTIN_REVOLVE_PLUGIN_SOURCE } from './builtins/revolvePlugin';
import { BUILTIN_LOFT_PLUGIN_ID, BUILTIN_LOFT_PLUGIN_SOURCE } from './builtins/loftPlugin';
import { BUILTIN_ALIGN_PLUGIN_ID, BUILTIN_ALIGN_PLUGIN_SOURCE } from './builtins/alignPlugin';
import { computeAlignTransform } from '../solid/alignMath';
import { revolveSweepRange } from '../solid/revolveMath';
import type { LoftSectionSpec } from '../kernel/adapter';
import { matchesPluginCondition } from './condition';
import { BUILTIN_PIPE_PLUGIN_ID, BUILTIN_PIPE_PLUGIN_SOURCE } from './builtins/pipePlugin';
import { BUILTIN_QR_CODE_PLUGIN_ID, BUILTIN_QR_CODE_PLUGIN_SOURCE } from './builtins/qrCodePlugin';
import { BUILTIN_SCALE_PLUGIN_ID, BUILTIN_SCALE_PLUGIN_SOURCE } from './builtins/scalePlugin';
import { BUILTIN_SHELL_PLUGIN_ID, BUILTIN_SHELL_PLUGIN_SOURCE } from './builtins/shellPlugin';
import { BUILTIN_SPLIT_BODY_PLUGIN_ID, BUILTIN_SPLIT_BODY_PLUGIN_SOURCE } from './builtins/splitBodyPlugin';
import { BUILTIN_SPHERE_PLUGIN_ID, BUILTIN_SPHERE_PLUGIN_SOURCE } from './builtins/spherePlugin';
import { BUILTIN_SWEEP_PLUGIN_ID, BUILTIN_SWEEP_PLUGIN_SOURCE } from './builtins/sweepPlugin';
import { BUILTIN_TORUS_PLUGIN_ID, BUILTIN_TORUS_PLUGIN_SOURCE } from './builtins/torusPlugin';
import { resolveSweepProfileFrame } from '../solid/sweep';
import type { MirrorFaceRefSpec, MirrorPlaneSpec } from '../kernel/mirror';
import { computeCircPatternAnglesDeg, computePathPatternTransforms, computeRectPatternTranslations, defaultOrthogonalDir, defaultThirdOrthogonalDir, type PatternFaceRefSpec } from '../kernel/pattern';
import { resolveSketchChains3d } from '../solid/splitBodyEval';
import type {
  KernoPluginDef,
  PluginBodyValue,
  PluginBooleanOp,
  PluginBuildApi,
  PluginBuildOutput,
  PluginEdgeValue,
  PluginFaceValue,
  PluginPathValue,
  PluginPlaneValue,
  PluginPointValue,
  PluginPrintProfileInfo,
  PluginShapeHandle,
  PluginVec3,
  WorkerPluginPayload,
} from './types';

const workerPlugins = new Map<string, KernoPluginDef>();

function ensureBuiltInWorkerPlugins(): void {
  const builtIns = [
    { id: BUILTIN_BOX_PLUGIN_ID, source: BUILTIN_BOX_PLUGIN_SOURCE },
    { id: BUILTIN_COIL_PLUGIN_ID, source: BUILTIN_COIL_PLUGIN_SOURCE },
    { id: BUILTIN_COMBINE_PLUGIN_ID, source: BUILTIN_COMBINE_PLUGIN_SOURCE },
    { id: BUILTIN_CYLINDER_PLUGIN_ID, source: BUILTIN_CYLINDER_PLUGIN_SOURCE },
    { id: BUILTIN_DRAFT_PLUGIN_ID, source: BUILTIN_DRAFT_PLUGIN_SOURCE },
    { id: BUILTIN_MIRROR_PLUGIN_ID, source: BUILTIN_MIRROR_PLUGIN_SOURCE },
    { id: BUILTIN_PATTERN_RECT_PLUGIN_ID, source: BUILTIN_PATTERN_RECT_PLUGIN_SOURCE },
    { id: BUILTIN_PATTERN_CIRC_PLUGIN_ID, source: BUILTIN_PATTERN_CIRC_PLUGIN_SOURCE },
    { id: BUILTIN_PATTERN_PATH_PLUGIN_ID, source: BUILTIN_PATTERN_PATH_PLUGIN_SOURCE },
    { id: BUILTIN_REVOLVE_PLUGIN_ID, source: BUILTIN_REVOLVE_PLUGIN_SOURCE },
    { id: BUILTIN_LOFT_PLUGIN_ID, source: BUILTIN_LOFT_PLUGIN_SOURCE },
    { id: BUILTIN_ALIGN_PLUGIN_ID, source: BUILTIN_ALIGN_PLUGIN_SOURCE },
    { id: BUILTIN_PIPE_PLUGIN_ID, source: BUILTIN_PIPE_PLUGIN_SOURCE },
    { id: BUILTIN_QR_CODE_PLUGIN_ID, source: BUILTIN_QR_CODE_PLUGIN_SOURCE },
    { id: BUILTIN_SCALE_PLUGIN_ID, source: BUILTIN_SCALE_PLUGIN_SOURCE },
    { id: BUILTIN_SHELL_PLUGIN_ID, source: BUILTIN_SHELL_PLUGIN_SOURCE },
    { id: BUILTIN_SPLIT_BODY_PLUGIN_ID, source: BUILTIN_SPLIT_BODY_PLUGIN_SOURCE },
    { id: BUILTIN_SPHERE_PLUGIN_ID, source: BUILTIN_SPHERE_PLUGIN_SOURCE },
    { id: BUILTIN_SWEEP_PLUGIN_ID, source: BUILTIN_SWEEP_PLUGIN_SOURCE },
    { id: BUILTIN_TORUS_PLUGIN_ID, source: BUILTIN_TORUS_PLUGIN_SOURCE },
  ];
  for (const item of builtIns) {
    if (!workerPlugins.has(item.id)) {
      try {
        const def = compilePluginSource(item.source);
        workerPlugins.set(def.id, def);
      } catch {
        // ignore
      }
    }
  }
}

ensureBuiltInWorkerPlugins();

/** Replace the Geometry Worker's active compiled plugin table from main-thread records. */
export function syncWorkerPlugins(plugins: readonly WorkerPluginPayload[]): void {
  workerPlugins.clear();
  for (const item of plugins) {
    try {
      const def = compilePluginSource(item.source);
      workerPlugins.set(def.id, def);
    } catch {
      // Invalid plugin is surfaced on main thread; skip cleanly in worker
    }
  }
}

/** Register a single compiled plugin directly (useful for headless Vitest tests). */
export function registerWorkerPluginDef(def: KernoPluginDef): void {
  workerPlugins.set(def.id, def);
}

export function unregisterWorkerPluginDef(id: string): void {
  workerPlugins.delete(id);
}

export function getWorkerPluginDef(id: string): KernoPluginDef | undefined {
  return workerPlugins.get(id);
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

function orthonormalBasisFromNormal(n: PluginVec3): { x: PluginVec3; y: PluginVec3; normal: PluginVec3 } {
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

function resolveFaceInputValue(
  adapter: SMLibKernelAdapter,
  feature: FeatureNode,
  bodies: BuiltBody[],
  inputId: string,
  rawVal: unknown,
): { face: PluginFaceValue | null; warning?: string } {
  const refEntry = feature.refs[`face:${inputId}`];
  const faceRef =
    refEntry && !Array.isArray(refEntry) && refEntry.kind === 'topo'
      ? (refEntry as TopoRef)
      : null;

  const stored = rawVal && typeof rawVal === 'object' ? (rawVal as Partial<PluginFaceValue>) : null;
  if (faceRef && faceRef.name) {
    const host = bodies.find((b) => b.bodyId === faceRef.body);
    if (host) {
      const resolved = resolveTopoRef(faceRef.name, faceRef.signature, faceRef.policy, host.nameTable);
      if (resolved.status !== 'error' && resolved.entities.length > 0) {
        const entity = resolved.entities[0]!;
        const live = adapter.faceFrame(host.shape, entity.name);
        const origin: PluginVec3 = live
          ? live.center
          : asVec3(stored?.origin, entity.signature.centroid as PluginVec3);
        const normal: PluginVec3 = live
          ? live.normal
          : asVec3(stored?.normal, [0, 0, 1]);
        const basis = orthonormalBasisFromNormal(normal);
        return {
          face: {
            bodyId: host.bodyId,
            faceName: entity.name,
            origin,
            normal: basis.normal,
            x: stored?.x ? asVec3(stored.x, basis.x) : basis.x,
            y: stored?.y ? asVec3(stored.y, basis.y) : basis.y,
            faceRef,
          },
          ...(resolved.status === 'warning'
            ? { warning: resolved.message || 'Placement face was split; using best match.' }
            : {}),
        };
      }
    }
  }

  if (stored && stored.bodyId && (stored.faceName || Array.isArray(stored.origin))) {
    const normal = asVec3(stored.normal, [0, 0, 1]);
    const basis = orthonormalBasisFromNormal(normal);
    return {
      face: {
        bodyId: stored.bodyId,
        faceName: stored.faceName ?? '',
        origin: asVec3(stored.origin, [0, 0, 0]),
        normal: basis.normal,
        x: asVec3(stored.x, basis.x),
        y: asVec3(stored.y, basis.y),
      },
    };
  }
  return { face: null };
}

registerFeatureEvaluator('plugin.feature', (adapter, doc, feature, bodies, ctx, featureHistory) => {
  const pluginId = typeof feature.params.pluginId === 'string' ? feature.params.pluginId : '';
  const pluginName =
    typeof feature.params.pluginName === 'string' && feature.params.pluginName
      ? feature.params.pluginName
      : pluginId || 'Plugin';

  const def =
    workerPlugins.get(pluginId) ??
    (pluginId === 'sample-box' ? workerPlugins.get(BUILTIN_BOX_PLUGIN_ID) : undefined);
  if (!def) {
    // Graceful missing-plugin fallback: keep existing geometry intact and surface a clear warning.
    return {
      kind: 'pass',
      status: 'warning',
      statusMessage: `Plugin "${pluginName}" (${pluginId}) is not installed. Load it in Settings → Plugins to rebuild or edit.`,
    };
  }

  // Deferred Mesh Mode (like Mesh-mode Threads): stays a zero-lag Three.js mesh in the viewport
  // without running heavy NURBS booleans during design edits.
  if (feature.params.renderMode === 'mesh') {
    return { kind: 'pass', status: 'ok' };
  }

  const rawValues =
    feature.params.values && typeof feature.params.values === 'object'
      ? (feature.params.values as Record<string, unknown>)
      : {};

  const evaluatedInputs: Record<string, unknown> = {};
  let firstHostBodyId: string | undefined;
  let faceWarning: string | undefined;

  const isVisible = (inp: KernoPluginDef['inputs'][number]): boolean => {
    if ('visibleWhen' in inp && inp.visibleWhen) {
      return matchesPluginCondition(inp.visibleWhen, evaluatedInputs);
    }
    return true;
  };

  for (const inp of def.inputs) {
    const raw = rawValues[inp.id];
    switch (inp.type) {
      case 'length': {
        const exprInput = (raw ?? inp.default ?? '20') as ExpressionInput;
        const mm = lengthMm(exprInput, ctx);
        if (!Number.isFinite(mm)) throw new Error(`Invalid length expression for "${inp.label}".`);
        evaluatedInputs[inp.id] = mm;
        break;
      }
      case 'angle': {
        const exprInput = (raw ?? inp.default ?? '0') as ExpressionInput;
        const deg = angleDeg(exprInput, ctx);
        if (!Number.isFinite(deg)) throw new Error(`Invalid angle expression for "${inp.label}".`);
        evaluatedInputs[inp.id] = deg;
        break;
      }
      case 'number': {
        const num = Number(raw ?? inp.default ?? 0);
        if (!Number.isFinite(num)) throw new Error(`Invalid number for "${inp.label}".`);
        evaluatedInputs[inp.id] = inp.integer ? Math.round(num) : num;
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
      case 'face': {
        const resolved = resolveFaceInputValue(adapter, feature, bodies, inp.id, raw);
        if (!resolved.face && !inp.optional && isVisible(inp)) {
          throw new Error(`Select a face for "${inp.label}".`);
        }
        evaluatedInputs[inp.id] = resolved.face;
        if (resolved.face && !firstHostBodyId) firstHostBodyId = resolved.face.bodyId;
        if (resolved.warning && !faceWarning) faceWarning = resolved.warning;
        break;
      }
      case 'body': {
        const stored = raw && typeof raw === 'object' ? (raw as { bodyId?: string; origin?: PluginVec3; normal?: PluginVec3; x?: PluginVec3; y?: PluginVec3 }) : null;
        if (!stored?.bodyId) {
          evaluatedInputs[inp.id] = null;
          break;
        }
        evaluatedInputs[inp.id] = {
          bodyId: stored.bodyId,
          origin: asVec3(stored.origin, [0, 0, 0]),
          normal: asVec3(stored.normal, [0, 0, 1]),
          x: asVec3(stored.x, [1, 0, 0]),
          y: asVec3(stored.y, [0, 1, 0]),
        };
        if (!firstHostBodyId) firstHostBodyId = stored.bodyId;
        break;
      }
      case 'bodies': {
        const rawList = Array.isArray(raw) ? (raw as Array<Partial<PluginBodyValue> | string>) : [];
        const out: PluginBodyValue[] = [];
        const seen = new Set<string>();
        for (const item of rawList) {
          const bid = typeof item === 'string' ? item : item?.bodyId;
          if (!bid || seen.has(bid)) continue;
          seen.add(bid);
          out.push({
            bodyId: bid,
            origin: typeof item === 'object' ? asVec3(item?.origin, [0, 0, 0]) : [0, 0, 0],
            normal: typeof item === 'object' ? asVec3(item?.normal, [0, 0, 1]) : [0, 0, 1],
            x: typeof item === 'object' ? asVec3(item?.x, [1, 0, 0]) : [1, 0, 0],
            y: typeof item === 'object' ? asVec3(item?.y, [0, 1, 0]) : [0, 1, 0],
          });
          if (!firstHostBodyId) firstHostBodyId = bid;
        }
        evaluatedInputs[inp.id] = out;
        break;
      }
      case 'features': {
        const rawList = Array.isArray(raw) ? raw : [];
        const out: string[] = [];
        const seen = new Set<string>();
        for (const item of rawList) {
          const fid = typeof item === 'string' ? item : '';
          if (!fid || seen.has(fid)) continue;
          seen.add(fid);
          out.push(fid);
        }
        evaluatedInputs[inp.id] = out;
        break;
      }
      case 'plane': {
        const resolveSinglePlane = (stored: Partial<PluginPlaneValue>, refKey: string): PluginPlaneValue => {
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
            ...(stored.kind === 'sketchCurve'
              ? {
                  sketchId: stored.sketchId,
                  lineIds: Array.isArray(stored.lineIds) ? stored.lineIds : [],
                  sketchPlane: stored.sketchPlane,
                  sketchPlacement: stored.sketchPlacement ?? null,
                }
              : {}),
          };
          if (planeVal.kind === 'face') {
            const refEntry = feature.refs[refKey];
            const faceRef =
              refEntry && !Array.isArray(refEntry) && refEntry.kind === 'topo'
                ? (refEntry as TopoRef)
                : null;
            if (faceRef) {
              const host = bodies.find((b) => b.bodyId === faceRef.body);
              if (host) {
                const resolved = resolveTopoRef(faceRef.name, faceRef.signature, faceRef.policy, host.nameTable);
                if (resolved.status !== 'error' && resolved.entities.length > 0) {
                  const entity = resolved.entities[0]!;
                  const live = adapter.resolveFacePlane(host.shape, entity.name, planeVal.origin);
                  if (live) {
                    planeVal = {
                      ...planeVal,
                      body: host.bodyId,
                      faceName: entity.name,
                      origin: live.origin,
                      normal: live.normal,
                    };
                  } else {
                    planeVal = { ...planeVal, body: host.bodyId, faceName: entity.name };
                  }
                  if (resolved.status === 'warning' && !faceWarning) {
                    faceWarning = resolved.message || 'Placement face was split; using best match.';
                  }
                }
              }
            }
            if (planeVal.body && !firstHostBodyId) firstHostBodyId = planeVal.body;
          } else if (planeVal.kind === 'construction' && planeVal.constructionId) {
            const live = resolveDocumentConstructionPlanes(doc).find((p) => p.id === planeVal.constructionId);
            if (live) {
              planeVal = {
                ...planeVal,
                origin: live.origin,
                x: live.x,
                y: live.y,
                normal: live.normal,
              };
            }
          }
          return planeVal;
        };

        if (Array.isArray(raw)) {
          const list = (raw as Partial<PluginPlaneValue>[])
            .filter((item) => item && typeof item === 'object')
            .map((item, idx) => resolveSinglePlane(item, `face:${inp.id}:${idx}`));
          if (list.length === 0 && !inp.optional) {
            throw new Error(`Select a plane for "${inp.label}".`);
          }
          evaluatedInputs[inp.id] = list;
          break;
        }
        const stored = raw && typeof raw === 'object' ? (raw as Partial<PluginPlaneValue>) : null;
        if (!stored) {
          if (!inp.optional) throw new Error(`Select a plane for "${inp.label}".`);
          evaluatedInputs[inp.id] = inp.multiple ? [] : null;
          break;
        }
        const single = resolveSinglePlane(stored, `face:${inp.id}`);
        evaluatedInputs[inp.id] = inp.multiple ? [single] : single;
        break;
      }
      case 'point': {
        const stored = raw && typeof raw === 'object' ? (raw as Partial<PluginPointValue>) : null;
        if (!stored) {
          if (!inp.optional && isVisible(inp)) throw new Error(`Pick a point for "${inp.label}".`);
          evaluatedInputs[inp.id] = null;
          break;
        }
        const uv: [number, number] =
          Array.isArray(stored.uv) && stored.uv.length >= 2
            ? [Number(stored.uv[0]) || 0, Number(stored.uv[1]) || 0]
            : [0, 0];
        const refPlane = inp.on ? (evaluatedInputs[inp.on] as PluginPlaneValue | null | undefined) : null;
        const storedWorld = Array.isArray(stored.point) ? asVec3(stored.point, [0, 0, 0]) : null;
        let point: PluginVec3;
        if (refPlane && refPlane.kind === 'face' && storedWorld) {
          // Project the stored world point onto the live face plane so moving the host face
          // carries the point along the normal without shifting it by (liveCenter - pickOrigin)!
          const dx = storedWorld[0] - refPlane.origin[0];
          const dy = storedWorld[1] - refPlane.origin[1];
          const dz = storedWorld[2] - refPlane.origin[2];
          const alongN =
            dx * refPlane.normal[0] + dy * refPlane.normal[1] + dz * refPlane.normal[2];
          point = [
            storedWorld[0] - refPlane.normal[0] * alongN,
            storedWorld[1] - refPlane.normal[1] * alongN,
            storedWorld[2] - refPlane.normal[2] * alongN,
          ];
        } else if (refPlane) {
          point = [
            refPlane.origin[0] + refPlane.x[0] * uv[0] + refPlane.y[0] * uv[1],
            refPlane.origin[1] + refPlane.x[1] * uv[0] + refPlane.y[1] * uv[1],
            refPlane.origin[2] + refPlane.x[2] * uv[0] + refPlane.y[2] * uv[1],
          ];
        } else {
          point = storedWorld ?? [0, 0, 0];
        }
        evaluatedInputs[inp.id] = { point, uv } satisfies PluginPointValue;
        break;
      }
      case 'pointPair': {
        const stored = raw && typeof raw === 'object' ? (raw as { start?: unknown; end?: unknown }) : null;
        if (!stored || !Array.isArray(stored.start) || !Array.isArray(stored.end)) {
          if (!inp.optional && isVisible(inp)) {
            throw new Error(`Pick start and end points for "${inp.label}".`);
          }
          evaluatedInputs[inp.id] = null;
          break;
        }
        evaluatedInputs[inp.id] = {
          start: asVec3(stored.start, [0, 0, 0]),
          end: asVec3(stored.end, [0, 0, 0]),
        };
        break;
      }
      case 'axis': {
        const stored = raw && typeof raw === 'object' ? (raw as { origin?: unknown; direction?: unknown; kind?: string; datum?: string }) : null;
        if (!stored || !Array.isArray(stored.direction)) {
          if (inp.defaultDatum) {
            const d = inp.defaultDatum;
            const dir: PluginVec3 = d === 'x' ? [1, 0, 0] : d === 'y' ? [0, 1, 0] : [0, 0, 1];
            evaluatedInputs[inp.id] = { kind: 'datum', datum: d, origin: [0, 0, 0], direction: dir };
          } else if (!inp.optional && isVisible(inp)) {
            throw new Error(`Select an axis for "${inp.label}".`);
          } else {
            evaluatedInputs[inp.id] = null;
          }
          break;
        }
        const dir = asVec3(stored.direction, [1, 0, 0]);
        const len = Math.hypot(dir[0], dir[1], dir[2]);
        evaluatedInputs[inp.id] = {
          ...stored,
          origin: asVec3(stored.origin, [0, 0, 0]),
          direction: len > 1e-9 ? [dir[0] / len, dir[1] / len, dir[2] / len] : [1, 0, 0],
        };
        break;
      }
      case 'path': {
        const pathVal = raw && typeof raw === 'object' ? (raw as PluginPathValue) : null;
        if (!pathVal || !Array.isArray(pathVal.segments) || pathVal.segments.length === 0) {
          if (!inp.optional && isVisible(inp)) {
            throw new Error(`Plugin "${pluginName}" requires "${inp.label}" to be selected.`);
          }
          evaluatedInputs[inp.id] = null;
        } else {
          evaluatedInputs[inp.id] = pathVal;
        }
        break;
      }
      case 'profile': {
        if (inp.multiple) {
          const list = Array.isArray(raw) ? raw.filter((p) => p && typeof p === 'object' && Array.isArray((p as { uv?: unknown[] }).uv) && (p as { uv: unknown[] }).uv.length >= 3) : [];
          if (list.length === 0 && !inp.optional && isVisible(inp)) {
            throw new Error(`Plugin "${pluginName}" requires "${inp.label}" to be selected.`);
          }
          evaluatedInputs[inp.id] = list;
        } else {
          const profVal = raw && typeof raw === 'object' ? (raw as { uv?: unknown[] }) : null;
          if (!profVal || !Array.isArray(profVal.uv) || profVal.uv.length < 3) {
            if (!inp.optional && isVisible(inp)) {
              throw new Error(`Plugin "${pluginName}" requires "${inp.label}" to be selected.`);
            }
            evaluatedInputs[inp.id] = null;
          } else {
            evaluatedInputs[inp.id] = profVal;
          }
        }
        break;
      }
      case 'faces': {
        const rawList = Array.isArray(raw) ? (raw as Partial<PluginFaceValue>[]) : [];
        const refListRaw = feature.refs[`faces:${inp.id}`];
        const refList = Array.isArray(refListRaw) ? refListRaw : refListRaw ? [refListRaw] : [];
        const resolvedFaces: PluginFaceValue[] = [];
        const count = Math.max(rawList.length, refList.length);
        for (let fi = 0; fi < count; fi += 1) {
          const rEntry = refList[fi];
          const fRef = rEntry && rEntry.kind === 'topo' ? (rEntry as TopoRef) : null;
          const stored = rawList[fi] ?? null;
          if (fRef && fRef.name) {
            const host = bodies.find((b) => b.bodyId === fRef.body);
            if (host) {
              const res = resolveTopoRef(fRef.name, fRef.signature, fRef.policy, host.nameTable);
              if (res.status !== 'error' && res.entities.length > 0) {
                for (const ent of res.entities) {
                  const live = adapter.faceFrame(host.shape, ent.name);
                  const storedOrigin = stored?.origin ? asVec3(stored.origin, [0, 0, 0]) : null;
                  const liveMatchesStored =
                    live &&
                    (!storedOrigin ||
                      Math.hypot(
                        live.center[0] - storedOrigin[0],
                        live.center[1] - storedOrigin[1],
                        live.center[2] - storedOrigin[2],
                      ) < 1.0);
                  const normal = liveMatchesStored
                    ? live.normal
                    : asVec3(stored?.normal, live ? live.normal : [0, 0, 1]);
                  const basis = orthonormalBasisFromNormal(normal);
                  resolvedFaces.push({
                    bodyId: host.bodyId,
                    faceName: ent.name,
                    origin: liveMatchesStored
                      ? live.center
                      : storedOrigin ?? (ent.signature.centroid as PluginVec3),
                    normal: basis.normal,
                    x: basis.x,
                    y: basis.y,
                    faceRef: fRef,
                  });
                }
                if (!firstHostBodyId) firstHostBodyId = host.bodyId;
                continue;
              }
            }
          }
          if (stored && stored.bodyId && (stored.faceName || Array.isArray(stored.origin))) {
            const normal = asVec3(stored.normal, [0, 0, 1]);
            const basis = orthonormalBasisFromNormal(normal);
            resolvedFaces.push({
              bodyId: stored.bodyId,
              faceName: stored.faceName ?? '',
              origin: asVec3(stored.origin, [0, 0, 0]),
              normal: basis.normal,
              x: basis.x,
              y: basis.y,
            });
            if (!firstHostBodyId) firstHostBodyId = stored.bodyId;
          }
        }
        evaluatedInputs[inp.id] = resolvedFaces;
        break;
      }
      case 'edges': {
        const rawList = Array.isArray(raw) ? (raw as Partial<PluginEdgeValue>[]) : [];
        const refListRaw = feature.refs[`edges:${inp.id}`];
        const refList = Array.isArray(refListRaw) ? refListRaw : refListRaw ? [refListRaw] : [];
        const resolvedEdges: PluginEdgeValue[] = [];
        const count = Math.max(rawList.length, refList.length);
        for (let ei = 0; ei < count; ei += 1) {
          const rEntry = refList[ei];
          const eRef = rEntry && rEntry.kind === 'topo' ? (rEntry as TopoRef) : null;
          const stored = rawList[ei] ?? null;
          if (eRef && eRef.name) {
            const host = bodies.find((b) => b.bodyId === eRef.body);
            if (host) {
              const res = resolveTopoRef(eRef.name, eRef.signature, eRef.policy, host.nameTable);
              if (res.status !== 'error' && res.entities.length > 0) {
                for (const ent of res.entities) {
                  resolvedEdges.push({ bodyId: host.bodyId, edgeName: ent.name, ref: eRef });
                }
                if (!firstHostBodyId) firstHostBodyId = host.bodyId;
                continue;
              }
            }
          }
          if (stored && stored.bodyId && stored.edgeName) {
            resolvedEdges.push({ bodyId: stored.bodyId, edgeName: stored.edgeName });
            if (!firstHostBodyId) firstHostBodyId = stored.bodyId;
          }
        }
        evaluatedInputs[inp.id] = resolvedEdges;
        break;
      }
    }
  }

  // Track kernel handles created during `build(inputs, api)` so plugin code never sees raw handles.
  const shapeRegistry = new Map<string, { shape: ShapeHandle; nameTable: BuiltBody['nameTable'] }>();
  let nextShapeIdx = 0;

  const registerShape = (built: {
    shape: ShapeHandle;
    nameTable: BuiltBody['nameTable'];
  }): PluginShapeHandle => {
    const id = `ps_${nextShapeIdx++}`;
    shapeRegistry.set(id, built);
    return { __pluginShape: true, id };
  };

  const unwrapShape = (input: PluginBuildOutput | PluginShapeHandle): {
    shape: ShapeHandle;
    nameTable: BuiltBody['nameTable'];
  } => {
    const handle = '__pluginShape' in input ? input : input?.shape;
    if (!handle || !handle.__pluginShape) {
      throw new Error('Expected a valid shape returned from `api.*` inside plugin `build()`.');
    }
    const found = shapeRegistry.get(handle.id);
    if (!found) {
      throw new Error(`Unknown plugin shape handle "${handle.id}".`);
    }
    return found;
  };

  const stampId = (suffix: string) => `${feature.id}.${suffix}`;

  const api: PluginBuildApi = {
    box(length, width, height, options) {
      const absL = Math.abs(length);
      const absW = Math.abs(width);
      const absH = Math.abs(height);
      if (!(absL > 1e-4) || !(absW > 1e-4) || !(absH > 1e-4)) {
        throw new Error('Box dimensions must all be greater than zero.');
      }
      const center = asVec3(options?.center, [0, 0, 0]);
      const normal = asVec3(options?.normal, [0, 0, 1]);
      const basis =
        options?.x && options?.y
          ? {
              x: asVec3(options.x, [1, 0, 0]),
              y: asVec3(options.y, [0, 1, 0]),
              normal,
            }
          : orthonormalBasisFromNormal(normal);
      const built = adapter.createOrientedBox(
        nextShapeIdx === 0 ? feature.id : stampId(`box${nextShapeIdx}`),
        center,
        basis.x,
        basis.y,
        basis.normal,
        absL,
        absW,
        absH,
      );
      return {
        shape: registerShape(built),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },

    cylinder(diameter, height, options) {
      const radius = Math.abs(diameter) * 0.5;
      const absH = Math.abs(height);
      if (!(radius > 1e-4) || !(absH > 1e-4)) {
        throw new Error('Cylinder diameter and height must be greater than zero.');
      }
      const axis = asVec3(options?.axis, [0, 0, 1]);
      const aLen = Math.hypot(axis[0], axis[1], axis[2]) || 1;
      const dir: PluginVec3 = [axis[0] / aLen, axis[1] / aLen, axis[2] / aLen];
      const center = asVec3(options?.center, [0, 0, 0]);
      // `createCylinder` takes baseCenter and extends positive `absH` along axisDir.
      const baseCenter: PluginVec3 = [
        center[0] - dir[0] * (absH * 0.5),
        center[1] - dir[1] * (absH * 0.5),
        center[2] - dir[2] * (absH * 0.5),
      ];
      const built = adapter.createCylinder(
        nextShapeIdx === 0 ? feature.id : stampId(`cyl${nextShapeIdx}`),
        baseCenter,
        dir,
        radius,
        absH,
      );
      return {
        shape: registerShape(built),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },

    sphere(diameter, options) {
      const radius = Math.abs(diameter) * 0.5;
      if (!(radius > 1e-4)) throw new Error('Sphere diameter must be greater than zero.');
      const center = asVec3(options?.center, [0, 0, 0]);
      const built = adapter.createSphere(
        nextShapeIdx === 0 ? feature.id : stampId(`sph${nextShapeIdx}`),
        center,
        radius,
      );
      return {
        shape: registerShape(built),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },

    torus(diameter, thickness, options) {
      const majorR = Math.abs(diameter) * 0.5;
      const minorR = Math.abs(thickness) * 0.5;
      if (!(majorR > 1e-4) || !(minorR > 1e-4) || minorR >= majorR) {
        throw new Error('Torus diameter must be larger than its thickness.');
      }
      const center = asVec3(options?.center, [0, 0, 0]);
      const axis = asVec3(options?.axis, [0, 0, 1]);
      const built = adapter.createTorus(
        nextShapeIdx === 0 ? feature.id : stampId(`tor${nextShapeIdx}`),
        center,
        axis,
        majorR,
        minorR,
      );
      return {
        shape: registerShape(built),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },

    coil(diameter, height, revolutions, sectionSize, options) {
      const radius = Math.abs(diameter) * 0.5;
      const absH = Math.abs(height);
      const sec = Math.abs(sectionSize);
      const rev = Number.isFinite(revolutions) && revolutions > 0 ? revolutions : 3;
      const angleDegVal = Number.isFinite(options?.angle ?? 0)
        ? Math.max(-60, Math.min(60, options?.angle ?? 0))
        : 0;
      const section = options?.section ?? 'circular';
      const sides = Math.max(3, Math.min(64, Math.round(options?.sides ?? 6)));
      const polygonMode = options?.polygonMode ?? 'circumscribed';
      const flatEnds = Boolean(options?.flatEnds);
      if (!(radius > 1e-4) || !(absH > 1e-4) || !(sec > 1e-4)) {
        throw new Error('Coil diameter, height, and section size must be non-zero.');
      }
      const center = asVec3(options?.center, [0, 0, 0]);
      const axis = asVec3(options?.axis, [0, 0, 1]);
      const xAxis = options?.x ? asVec3(options.x, [1, 0, 0]) : undefined;
      const built = adapter.createCoil(
        nextShapeIdx === 0 ? feature.id : stampId(`coil${nextShapeIdx}`),
        center,
        axis,
        radius,
        height,
        rev,
        sec,
        section,
        angleDegVal,
        sides,
        polygonMode,
        flatEnds,
        xAxis,
      );
      return {
        shape: registerShape(built),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },

    pipe(path, sectionSize, options) {
      if (!path || !Array.isArray(path.segments) || path.segments.length === 0) {
        throw new Error('Pipe requires a valid path.');
      }
      const secSize = Math.abs(sectionSize);
      if (!(secSize > 1e-4)) throw new Error('Pipe section size must be greater than zero.');
      const hollow = Boolean(options?.hollow);
      const wall = hollow ? Math.abs(options?.wallThickness ?? 2) : 0;
      if (hollow && (!(wall > 0) || wall * 2 >= secSize * 0.96)) {
        throw new Error('Wall thickness must be greater than 0 and less than half the section size.');
      }
      const section = options?.section ?? 'circular';
      const sides = Math.max(3, Math.min(64, Math.round(options?.sides ?? 6)));
      const polygonMode = options?.polygonMode ?? 'circumscribed';
      const flip = Boolean(options?.flip);
      const rawStart = options?.startDistance ?? 0;
      const startRatio = Number.isFinite(rawStart) ? Math.max(0, Math.min(0.98, rawStart)) : 0;
      const rawDist = options?.distance ?? 1;
      const endRatio = Number.isFinite(rawDist) ? Math.max(startRatio + 0.01, Math.min(1, rawDist)) : 1;
      const totalLen = totalPathLength(path.points, Boolean(path.closed));
      const isOpenCut = options?.operation === 'cut' && !path.closed;
      // When cutting along an open edge/sketch flush with front/back faces, extend the cutting
      // tool by 0.05 mm past open endpoints so SMLib punches cleanly through with zero slivers.
      const cutExtStart = isOpenCut && startRatio <= 0.001 ? -0.05 : 0;
      const cutExtEnd = isOpenCut && endRatio >= 0.999 ? 0.05 : 0;
      const startOffset =
        startRatio > 0.001 && totalLen > 1e-4 ? startRatio * totalLen : cutExtStart;
      const spanRatio = endRatio - startRatio;
      const lengthLimit =
        totalLen > 1e-4 && (spanRatio < 0.999 || cutExtEnd > 0)
          ? Math.max(0.01, spanRatio) * totalLen + cutExtEnd
          : undefined;
      const segments = flip ? reversePipeSegments(path.segments) : path.segments;
      const built = adapter.createPipe(
        nextShapeIdx === 0 ? feature.id : stampId(`pipe${nextShapeIdx}`),
        segments,
        secSize,
        section,
        hollow,
        wall,
        lengthLimit,
        startOffset,
        sides,
        polygonMode,
      );
      return {
        shape: registerShape(built),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId ?? path.bodyId,
      };
    },

    fuse(a, b) {
      const sa = unwrapShape(a);
      const sb = unwrapShape(b);
      const res = adapter.combineBodies({
        operation: 'join',
        targets: [{ id: 'a', shape: sa.shape }],
        tools: [{ id: 'b', shape: sb.shape }],
      });
      if (!res[0]) throw new Error('Plugin boolean fuse produced no geometry.');
      return registerShape(res[0]);
    },

    cut(a, b) {
      const sa = unwrapShape(a);
      const sb = unwrapShape(b);
      const res = adapter.combineBodies({
        operation: 'cut',
        targets: [{ id: 'a', shape: sa.shape }],
        tools: [{ id: 'b', shape: sb.shape }],
      });
      if (!res[0]) throw new Error('Plugin boolean cut produced no geometry.');
      return registerShape(res[0]);
    },

    intersect(a, b) {
      const sa = unwrapShape(a);
      const sb = unwrapShape(b);
      const res = adapter.combineBodies({
        operation: 'intersect',
        targets: [{ id: 'a', shape: sa.shape }],
        tools: [{ id: 'b', shape: sb.shape }],
      });
      if (!res[0]) throw new Error('Plugin boolean intersect produced no geometry.');
      return registerShape(res[0]);
    },

    translate(shape, delta) {
      const s = unwrapShape(shape);
      const d = asVec3(delta, [0, 0, 0]);
      const built = adapter.transformBody(s.shape, {
        tx: d[0],
        ty: d[1],
        tz: d[2],
        rxDeg: 0,
        ryDeg: 0,
        rzDeg: 0,
        pivot: [0, 0, 0],
        copy: true,
      });
      return registerShape(built);
    },

    scale(shape, factor, center) {
      const s = unwrapShape(shape);
      const built = adapter.scaleSolid(s.shape, factor, center ?? 'center');
      return registerShape(built);
    },

    extrude(points2D, height, options) {
      if (!Array.isArray(points2D) || points2D.length < 3) {
        throw new Error('api.extrude requires at least 3 2D points.');
      }
      if (!(Math.abs(height) > 1e-4)) {
        throw new Error('api.extrude height must be non-zero.');
      }
      const origin = asVec3(options?.origin, [0, 0, 0]);
      const normal = asVec3(options?.normal, [0, 0, 1]);
      const basis =
        options?.x && options?.y
          ? {
              x: asVec3(options.x, [1, 0, 0]),
              y: asVec3(options.y, [0, 1, 0]),
              normal,
            }
          : orthonormalBasisFromNormal(normal);
      const range =
        height >= 0
          ? { start: 0, end: height, both: false }
          : { start: height, end: 0, both: false };
      const fid = nextShapeIdx === 0 ? feature.id : stampId(`ext${nextShapeIdx}`);
      const handle = adapter.extrudeProfiles(
        { origin, x: basis.x, normal: basis.normal },
        [{ uv: points2D, ...(options?.holes ? { holes: options.holes } : {}) }],
        range,
        { featureId: fid, planeTag: 'plugin' },
        { polygonOnly: true },
      );
      const nameTable = adapter.index(handle);
      return {
        shape: registerShape({ shape: handle, nameTable }),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },

    extrudeRegions(regions, height, options) {
      const valid = Array.isArray(regions)
        ? regions.filter((r) => r && Array.isArray(r.outer) && r.outer.length >= 3)
        : [];
      if (valid.length === 0) {
        throw new Error('api.extrudeRegions requires at least one closed 2D region.');
      }
      if (!(Math.abs(height) > 1e-4)) {
        throw new Error('api.extrudeRegions height must be non-zero.');
      }
      const origin = asVec3(options?.origin, [0, 0, 0]);
      const normal = asVec3(options?.normal, [0, 0, 1]);
      const basis =
        options?.x && options?.y
          ? {
              x: asVec3(options.x, [1, 0, 0]),
              y: asVec3(options.y, [0, 1, 0]),
              normal,
            }
          : orthonormalBasisFromNormal(normal);
      const range =
        height >= 0
          ? { start: 0, end: height, both: false }
          : { start: height, end: 0, both: false };
      const fid = nextShapeIdx === 0 ? feature.id : stampId(`extr${nextShapeIdx}`);
      const handle = adapter.extrudeProfiles(
        { origin, x: basis.x, normal: basis.normal },
        valid.map((r) => ({ uv: r.outer, ...(r.holes && r.holes.length > 0 ? { holes: r.holes } : {}) })),
        range,
        { featureId: fid, planeTag: 'plugin' },
        { polygonOnly: true },
      );
      const nameTable = adapter.index(handle);
      return {
        shape: registerShape({ shape: handle, nameTable }),
        operation: options?.operation,
        targetBodyId: options?.targetBodyId,
      };
    },

    rotate(shape, anglesDeg, pivot) {
      const s = unwrapShape(shape);
      const a = asVec3(anglesDeg, [0, 0, 0]);
      const p = asVec3(pivot, [0, 0, 0]);
      const built = adapter.transformBody(s.shape, {
        tx: 0,
        ty: 0,
        tz: 0,
        rxDeg: a[0],
        ryDeg: a[1],
        rzDeg: a[2],
        pivot: p,
        copy: true,
      });
      return registerShape(built);
    },

    mirror(shape, plane) {
      const s = unwrapShape(shape);
      const origin = asVec3(plane?.origin, [0, 0, 0]);
      const normal = asVec3(plane?.normal, [0, 0, 1]);
      const res = adapter.mirrorBodies({
        featureId: stampId(`mir${nextShapeIdx}`),
        operation: 'newBody',
        sources: [{ id: 'a', shape: s.shape }],
        allBodies: [],
        plane: { kind: 'construction', id: 'plugin_mirror', origin, normal },
      });
      const first = res.bodies[0];
      if (!first) throw new Error('Plugin mirror produced no geometry.');
      return registerShape({ shape: first.shape, nameTable: first.nameTable });
    },

    fillet(shape, radius) {
      const s = unwrapShape(shape);
      if (!(radius > 1e-4)) throw new Error('Fillet radius must be greater than zero.');
      const edgeNames = [...s.nameTable.edges.keys()];
      if (edgeNames.length === 0) return registerShape(s);
      const built = adapter.filletNamedEdges(
        s.shape,
        radius,
        edgeNames,
        stampId(`fil${nextShapeIdx}`),
      );
      return registerShape(built);
    },

    chamfer(shape, distance) {
      const s = unwrapShape(shape);
      if (!(distance > 1e-4)) throw new Error('Chamfer distance must be greater than zero.');
      const edgeNames = [...s.nameTable.edges.keys()];
      if (edgeNames.length === 0) return registerShape(s);
      const built = adapter.chamferNamedEdges(s.shape, {
        distance1: distance,
        mode: 'equal',
        edgeNames,
        featureId: stampId(`chm${nextShapeIdx}`),
      });
      return registerShape(built);
    },

    shell(target, thickness, options) {
      if (!bodies.length) throw new Error('A shell needs a solid before it.');
      const t = Math.abs(thickness);
      if (!(t > 0)) throw new Error('Shell thickness must be greater than zero.');
      const faceList = Array.isArray(target) ? target : [];
      const targetBodyObj =
        !Array.isArray(target) && target && typeof target === 'object' && 'bodyId' in target
          ? target
          : null;
      const bodyId = options?.bodyId || targetBodyObj?.bodyId || faceList[0]?.bodyId || '';
      const host =
        bodies.find((b) => b.bodyId === bodyId) ??
        (bodies.length === 1 ? bodies[0] : undefined);
      if (!host) throw new Error('Select a solid face or body to shell.');
      const openingNames: string[] = [];
      for (const f of faceList) {
        if (f.bodyId === host.bodyId && f.faceName && !openingNames.includes(f.faceName)) {
          openingNames.push(f.faceName);
        }
      }
      const built = adapter.shellSolid(host.shape, t, openingNames, feature.id, {
        straight: Boolean(options?.straight),
        angle: options?.angle,
      });
      return {
        shape: registerShape(built),
        operation: 'replace',
        targetBodyId: host.bodyId,
      };
    },

    splitBody(targetsInput, toolsInput, options) {
      if (!bodies.length) throw new Error('Split Body requires at least one solid body.');
      const targetList = Array.isArray(targetsInput)
        ? targetsInput
        : targetsInput && typeof targetsInput === 'object' && 'bodyId' in targetsInput
          ? [targetsInput]
          : [];
      const targetIds: string[] = [];
      const byId = new Map(bodies.map((b) => [b.bodyId, b]));
      let currentPieces: Array<{ id: string; sourceBodyId: string; wasSplit: boolean; shape: ShapeHandle; nameTable: BuiltBody['nameTable'] }> = [];
      for (const item of targetList) {
        if (!item?.bodyId || targetIds.includes(item.bodyId)) continue;
        const found = byId.get(item.bodyId);
        if (found) {
          targetIds.push(found.bodyId);
          currentPieces.push({
            id: found.bodyId,
            sourceBodyId: found.bodyId,
            wasSplit: false,
            shape: found.shape,
            nameTable: found.nameTable,
          });
        }
      }
      if (currentPieces.length === 0) {
        throw new Error('Select at least one target body to split.');
      }
      const toolList: PluginPlaneValue[] = Array.isArray(toolsInput)
        ? (toolsInput as readonly PluginPlaneValue[]).filter(
            (t): t is PluginPlaneValue => Boolean(t && typeof t === 'object'),
          )
        : toolsInput && typeof toolsInput === 'object'
          ? [toolsInput as PluginPlaneValue]
          : [];
      if (toolList.length === 0) {
        throw new Error('Select a splitting plane, face, or sketch curve.');
      }
      const extendTool = options?.extendTool !== false;
      const allExistingIds = new Set(bodies.map((b) => b.bodyId));

      for (let ti = 0; ti < toolList.length; ti += 1) {
        const tool = toolList[ti]!;
        let adapterTool: Parameters<SMLibKernelAdapter['splitBodies']>[0]['tool'];
        if (tool.kind === 'sketchCurve' && tool.sketchId && tool.lineIds && tool.lineIds.length > 0) {
          const resolved = resolveSketchChains3d(
            doc,
            {
              kind: 'sketchCurve',
              sketchId: tool.sketchId,
              lineIds: tool.lineIds,
              plane: tool.sketchPlane ?? 'xy',
              placement: tool.sketchPlacement ?? null,
            },
            ctx,
          );
          adapterTool = {
            kind: 'sketchSheet',
            chains3d: resolved.chains3d,
            normal: resolved.normal,
          };
        } else if (tool.kind === 'face' && tool.body && tool.faceName) {
          const toolBody = byId.get(tool.body);
          if (toolBody) {
            adapterTool = {
              kind: 'face',
              shape: toolBody.shape,
              faceName: tool.faceName,
              at: asVec3(tool.origin, [0, 0, 0]),
            };
          } else {
            adapterTool = {
              kind: 'plane',
              origin: asVec3(tool.origin, [0, 0, 0]),
              normal: asVec3(tool.normal, [0, 0, 1]),
            };
          }
        } else {
          adapterTool = {
            kind: 'plane',
            origin: asVec3(tool.origin, [0, 0, 0]),
            normal: asVec3(tool.normal, [0, 0, 1]),
          };
        }

        const nextPieces = adapter.splitBodies({
          featureId: toolList.length > 1 ? `${feature.id}_${ti}` : feature.id,
          targets: currentPieces.map((p) => ({ id: p.id, shape: p.shape })),
          existingBodyIds: [...allExistingIds],
          extendTool,
          tool: adapterTool,
        });
        for (const p of nextPieces) allExistingIds.add(p.id);
        currentPieces = nextPieces;
      }

      return {
        operation: 'replaceBodies',
        replacedTargetIds: targetIds,
        outputBodies: currentPieces.map((piece) => ({
          bodyId: piece.id,
          shape: registerShape({ shape: piece.shape, nameTable: piece.nameTable }),
          wasSplit: piece.wasSplit,
        })),
      };
    },

    mirrorSolid(targets, planeVal, options) {
      if (!planeVal || typeof planeVal !== 'object') {
        throw new Error('Select a mirror plane.');
      }
      let planeSpec: MirrorPlaneSpec;
      if (planeVal.kind === 'datum') {
        planeSpec = { kind: 'datum', datum: planeVal.datum ?? 'xy' };
      } else if (planeVal.kind === 'construction' && planeVal.constructionId) {
        planeSpec = {
          kind: 'construction',
          id: planeVal.constructionId,
          origin: asVec3(planeVal.origin, [0, 0, 0]),
          normal: asVec3(planeVal.normal, [0, 0, 1]),
          xDir: asVec3(planeVal.x, [1, 0, 0]),
        };
      } else if (planeVal.kind === 'face' && planeVal.body) {
        planeSpec = {
          kind: 'face',
          body: planeVal.body,
          faceName: planeVal.faceName ?? '',
          at: asVec3(planeVal.origin, [0, 0, 0]),
          normal: asVec3(planeVal.normal, [0, 0, 1]),
        };
      } else {
        planeSpec = {
          kind: 'construction',
          id: 'plugin_mirror_plane',
          origin: asVec3(planeVal.origin, [0, 0, 0]),
          normal: asVec3(planeVal.normal, [0, 0, 1]),
        };
      }

      const operation = options?.operation === 'newBody' ? 'newBody' : 'join';
      const allBodies = bodies.map((b) => ({ id: b.bodyId, shape: b.shape }));
      const allBodyIds = bodies.map((b) => b.bodyId);

      if (targets.type === 'faces') {
        const faceList = Array.isArray(targets.faces) ? targets.faces : [];
        if (faceList.length === 0) throw new Error('Select at least one face to mirror.');
        const byBody = new Map<string, MirrorFaceRefSpec[]>();
        for (const f of faceList) {
          if (!f.bodyId) continue;
          const list = byBody.get(f.bodyId) ?? [];
          list.push({ faceName: f.faceName || '', at: asVec3(f.origin, [0, 0, 0]) });
          byBody.set(f.bodyId, list);
        }
        const faceGroups = [...byBody.entries()].map(([bodyId, faces]) => ({ bodyId, faces }));
        const res = adapter.mirrorFaces({
          featureId: feature.id,
          operation,
          faceGroups,
          allBodies,
          plane: planeSpec,
        });
        const touchedSet = new Set(res.touched);
        return {
          operation: 'replaceBodies',
          replacedTargetIds: allBodyIds,
          outputBodies: res.bodies.map((b) => ({
            bodyId: b.id,
            shape: registerShape({ shape: b.shape, nameTable: b.nameTable }),
            wasSplit: touchedSet.has(b.id),
          })),
        };
      }

      if (targets.type === 'features') {
        const featIds = Array.isArray(targets.features) ? targets.features.filter(Boolean) : [];
        if (featIds.length === 0) throw new Error('Select at least one feature to mirror.');
        const featureDeltas = featIds.map((featId) => {
          const snap = featureHistory?.get(featId);
          if (!snap) {
            throw new Error(`Feature '${featId}' history snapshot is not available to mirror.`);
          }
          return {
            featureId: featId,
            before: snap.before.map((b) => ({ id: b.bodyId, shape: b.shape })),
            after: snap.after.map((b) => ({ id: b.bodyId, shape: b.shape })),
            ...(snap.toolDeltas?.length ? { toolDeltas: snap.toolDeltas } : {}),
          };
        });
        const res = adapter.mirrorFeatures({
          featureId: feature.id,
          operation,
          featureDeltas,
          allBodies,
          plane: planeSpec,
        });
        const touchedSet = new Set(res.touched);
        return {
          operation: 'replaceBodies',
          replacedTargetIds: allBodyIds,
          outputBodies: res.bodies.map((b) => ({
            bodyId: b.id,
            shape: registerShape({ shape: b.shape, nameTable: b.nameTable }),
            wasSplit: touchedSet.has(b.id),
          })),
        };
      }

      // Default: bodies mode (supports Join, New Body, and Split & Mirror Half!)
      const bodyVals = Array.isArray(targets.bodies) ? targets.bodies : [];
      const sourceIds = bodyVals.map((b) => b.bodyId).filter(Boolean);
      const sources = sourceIds
        .map((id) => bodies.find((b) => b.bodyId === id))
        .filter((b): b is BuiltBody => Boolean(b))
        .map((b) => ({ id: b.bodyId, shape: b.shape }));
      if (sources.length === 0) throw new Error('Select at least one body to mirror.');

      const res = adapter.mirrorBodies({
        featureId: feature.id,
        operation,
        sources,
        allBodies,
        plane: planeSpec,
        ...(options?.halfMode ? { halfMode: true, halfSide: options.halfSide === -1 ? -1 : 1 } : {}),
      });
      const touchedSet = new Set(res.touched);
      return {
        operation: 'replaceBodies',
        replacedTargetIds: allBodyIds,
        outputBodies: res.bodies.map((item) => ({
          bodyId: item.id,
          shape: registerShape({ shape: item.shape, nameTable: item.nameTable }),
          wasSplit: touchedSet.has(item.id),
        })),
      };
    },

    scaleBodies(targetsInput, factor, options) {
      if (!bodies.length) throw new Error('Scale needs at least one solid body.');
      const targetList = Array.isArray(targetsInput)
        ? targetsInput
        : targetsInput && typeof targetsInput === 'object' && 'bodyId' in targetsInput
          ? [targetsInput]
          : [];
      const targetIds: string[] = [];
      for (const item of targetList) {
        if (item?.bodyId && !targetIds.includes(item.bodyId)) {
          targetIds.push(item.bodyId);
        }
      }
      if (targetIds.length === 0) {
        throw new Error('Select at least one body to scale.');
      }
      if (Array.isArray(factor)) {
        if (!(factor[0] > 1e-4 && factor[1] > 1e-4 && factor[2] > 1e-4)) {
          throw new Error('Scale X, Y, and Z factors must be greater than zero.');
        }
      } else if (!(factor > 1e-4)) {
        throw new Error('Scale factor must be greater than zero.');
      }
      const anchor = options?.anchor ?? 'center';
      const byId = new Map(bodies.map((b) => [b.bodyId, b]));
      const replacedTargetIds: string[] = [];
      const outputBodies: Array<{ bodyId: string; shape: PluginShapeHandle; wasSplit?: boolean }> = [];
      for (const bid of targetIds) {
        const host = byId.get(bid);
        if (!host) continue;
        const built = adapter.scaleSolid(host.shape, factor, anchor);
        replacedTargetIds.push(host.bodyId);
        outputBodies.push({
          bodyId: host.bodyId,
          shape: registerShape({ shape: built.shape, nameTable: built.nameTable }),
          wasSplit: true,
        });
      }
      if (outputBodies.length === 0) {
        throw new Error('Selected body was not found.');
      }
      return {
        operation: 'replaceBodies',
        replacedTargetIds,
        outputBodies,
      };
    },

    draftSolid(pullPlane, facesInput, angleDegVal, options) {
      if (!bodies.length) throw new Error('A draft needs a solid before it.');
      if (!pullPlane || typeof pullPlane !== 'object') {
        throw new Error('Select a pull direction plane or face.');
      }
      const faceList = Array.isArray(facesInput) ? facesInput : [];
      if (faceList.length === 0) throw new Error('Select at least one face to draft.');
      const hostBodyId = faceList[0]?.bodyId || firstHostBodyId || '';
      const host =
        bodies.find((b) => b.bodyId === hostBodyId) ??
        (bodies.length === 1 ? bodies[0] : undefined);
      if (!host) throw new Error('Select a solid body to draft.');

      const draftType = options?.draftType === 'partingLine' ? 'partingLine' : 'fixedPlane';
      const angleMode = options?.angleMode === 'absolute' ? 'absolute' : 'relative';
      const direction =
        options?.direction === 'twoSides'
          ? 'twoSides'
          : options?.direction === 'symmetric'
            ? 'symmetric'
            : 'oneSide';
      const partingLineType = options?.partingLineType === 'fixed' ? 'fixed' : 'move';
      const tangentChain = options?.tangentChain !== false;
      const flipPullDirection = options?.flipPullDirection === true;

      const pullOrigin = asVec3(pullPlane.origin, [0, 0, 0]);
      const pullNormal = asVec3(pullPlane.normal, [0, 0, 1]);
      let neutralOrigin: PluginVec3 = pullOrigin;
      if (draftType === 'partingLine' && options?.partingTool && typeof options.partingTool === 'object') {
        neutralOrigin = asVec3(options.partingTool.origin, pullOrigin);
      }
      const pullDir: PluginVec3 = flipPullDirection
        ? [-pullNormal[0], -pullNormal[1], -pullNormal[2]]
        : [pullNormal[0], pullNormal[1], pullNormal[2]];

      const faceNames: string[] = [];
      const faceTargets: { faceName: string; origin: PluginVec3; normal: PluginVec3 }[] = [];
      for (const f of faceList) {
        if (f.bodyId !== host.bodyId) continue;
        faceTargets.push({
          faceName: f.faceName ?? '',
          origin: asVec3(f.origin, [0, 0, 0]),
          normal: asVec3(f.normal, [1, 0, 0]),
        });
        if (f.faceName && !faceNames.includes(f.faceName)) {
          faceNames.push(f.faceName);
        }
      }
      if (faceTargets.length === 0) throw new Error('Select at least one face to draft.');

      const fixedEdgeNames: string[] = [];
      if (draftType === 'partingLine' && Array.isArray(options?.fixedEdges)) {
        for (const e of options.fixedEdges) {
          if (e.bodyId === host.bodyId && e.edgeName && !fixedEdgeNames.includes(e.edgeName)) {
            fixedEdgeNames.push(e.edgeName);
          }
        }
      }

      const angle1 = Number.isFinite(angleDegVal) ? angleDegVal : 0;
      const angle2 =
        direction === 'twoSides' && Number.isFinite(options?.angle2Deg)
          ? (options!.angle2Deg as number)
          : angle1;

      const built = adapter.draftSolid(host.shape, {
        draftType,
        faceNames,
        faceTargets,
        neutralOrigin,
        pullDirection: pullDir,
        angleDeg: angle1,
        angle2Deg: angle2,
        direction,
        angleMode,
        tangentChain,
        partingLineType,
        fixedEdgeNames,
        featureId: feature.id,
      });

      return {
        shape: registerShape(built),
        operation: 'replace',
        targetBodyId: host.bodyId,
      };
    },

    combineBodies(targetInput, toolsInput, options) {
      const targetId = targetInput?.bodyId ?? '';
      if (!targetId) throw new Error('Combine needs at least one target body.');
      const toolList = Array.isArray(toolsInput) ? toolsInput : [];
      const toolIds: string[] = [];
      for (const item of toolList) {
        if (item?.bodyId && !toolIds.includes(item.bodyId)) {
          toolIds.push(item.bodyId);
        }
      }
      if (toolIds.length === 0) throw new Error('Combine needs at least one tool body.');
      if (toolIds.includes(targetId)) {
        throw new Error(`Body cannot be both target and tool: ${targetId}.`);
      }

      const byId = new Map(bodies.map((b) => [b.bodyId, b]));
      const targetBody = byId.get(targetId);
      if (!targetBody) throw new Error(`Target body '${targetId}' was not found.`);
      const toolBodies = toolIds.map((id) => {
        const found = byId.get(id);
        if (!found) throw new Error(`Tool body '${id}' was not found.`);
        return found;
      });

      const operation =
        options?.operation === 'cut' || options?.operation === 'intersect' ? options.operation : 'join';
      const keepTools = Boolean(options?.keepTools);
      const clearance = operation === 'cut' ? Number(options?.clearance ?? 0) : 0;
      if (clearance < 0) throw new Error('Cut clearance cannot be negative.');
      const clearanceScope = operation === 'cut' && options?.clearanceScope === 'faces' ? 'faces' : 'all';

      const clearanceFacesByBody = new Map<string, string[]>();
      if (operation === 'cut' && clearance > 1e-6 && clearanceScope === 'faces' && Array.isArray(options?.clearanceFaces)) {
        for (const f of options.clearanceFaces) {
          if (!f?.bodyId || !toolIds.includes(f.bodyId)) continue;
          const hostTool = byId.get(f.bodyId);
          if (!hostTool) continue;
          let resolvedName = f.faceName ?? '';
          if (!resolvedName && hostTool.nameTable?.faces) {
            let bestDist = Infinity;
            for (const [name, ent] of hostTool.nameTable.faces.entries()) {
              const c = ent.signature?.centroid;
              if (!c) continue;
              const d = Math.hypot(c[0] - f.origin[0], c[1] - f.origin[1], c[2] - f.origin[2]);
              if (d < bestDist) {
                bestDist = d;
                resolvedName = name;
              }
            }
          }
          if (!resolvedName) continue;
          const list = clearanceFacesByBody.get(f.bodyId) ?? [];
          if (!list.includes(resolvedName)) list.push(resolvedName);
          clearanceFacesByBody.set(f.bodyId, list);
        }
      }

      const surviving = adapter.combineBodies({
        operation,
        targets: [{ id: targetBody.bodyId, shape: targetBody.shape }],
        tools: toolBodies.map((b) => ({
          id: b.bodyId,
          shape: b.shape,
          clearance: operation === 'cut' ? clearance : 0,
          clearanceFaceNames:
            operation === 'cut' && clearanceScope === 'faces'
              ? (clearanceFacesByBody.get(b.bodyId) ?? [])
              : undefined,
        })),
      });

      const updatedTarget = surviving.find((s) => s.id === targetBody.bodyId);
      const outputBodies: Array<{ bodyId: string; shape: PluginShapeHandle; wasSplit?: boolean }> = [];
      if (updatedTarget) {
        outputBodies.push({
          bodyId: updatedTarget.id,
          shape: registerShape({ shape: updatedTarget.shape, nameTable: updatedTarget.nameTable }),
          wasSplit: true,
        });
      }

      return {
        operation: 'replaceBodies',
        replacedTargetIds: keepTools ? [targetBody.bodyId] : [targetBody.bodyId, ...toolIds],
        outputBodies,
      };
    },

    patternRect(targets, options) {
      const dir1 = asVec3(options?.axis1, [1, 0, 0]);
      const dir2 = options?.axis2 ? asVec3(options.axis2, [0, 1, 0]) : defaultOrthogonalDir(dir1);
      const dir3 = options?.axis3 ? asVec3(options.axis3, [0, 0, 1]) : defaultThirdOrthogonalDir(dir1, dir2);
      const count1 = Math.max(1, Math.min(100, Math.round(Number(options?.count1 ?? 3) || 1)));
      const count2 = Math.max(1, Math.min(100, Math.round(Number(options?.count2 ?? 1) || 1)));
      const count3 = Math.max(1, Math.min(100, Math.round(Number(options?.count3 ?? 1) || 1)));
      const distance1 = Number(options?.distance1 ?? 30) || 0;
      const distance2 = Number(options?.distance2 ?? 0) || 0;
      const distance3 = Number(options?.distance3 ?? 0) || 0;
      const spacingType1 = options?.spacingType1 === 'extent' ? 'extent' : 'spacing';
      const spacingType2 = options?.spacingType2 === 'extent' ? 'extent' : 'spacing';
      const spacingType3 = options?.spacingType3 === 'extent' ? 'extent' : 'spacing';
      const directionType1 = options?.directionType1 === 'symmetric' ? 'symmetric' : 'oneSide';
      const directionType2 = options?.directionType2 === 'symmetric' ? 'symmetric' : 'oneSide';
      const directionType3 = options?.directionType3 === 'symmetric' ? 'symmetric' : 'oneSide';
      const operation = options?.operation === 'join' ? 'join' : 'newBody';
      const outputIds = feature.outputs?.bodies ?? [];

      const translations = computeRectPatternTranslations({
        dir1,
        count1,
        distance1,
        spacingType1,
        directionType1,
        dir2,
        count2,
        distance2,
        spacingType2,
        directionType2,
        dir3,
        count3,
        distance3,
        spacingType3,
        directionType3,
      });

      const allBodies = bodies.map((b) => ({ id: b.bodyId, shape: b.shape }));
      const allBodyIds = bodies.map((b) => b.bodyId);

      if (targets.type === 'faces') {
        const faceList = Array.isArray(targets.faces) ? targets.faces : [];
        if (faceList.length === 0) {
          throw new Error('Rectangular pattern faces needs at least one selected face.');
        }
        const byBody = new Map<string, PatternFaceRefSpec[]>();
        for (const f of faceList) {
          if (!f?.bodyId) continue;
          const list = byBody.get(f.bodyId) ?? [];
          list.push({ faceName: f.faceName ?? '', at: asVec3(f.origin, [0, 0, 0]) });
          byBody.set(f.bodyId, list);
        }
        const faceGroups = [...byBody.entries()].map(([bodyId, faces]) => ({ bodyId, faces }));
        const res = adapter.patternRectFaces({
          featureId: feature.id,
          operation,
          faceGroups,
          allBodies,
          translations,
          outputIds,
        });
        const touchedSet = new Set(res.touched);
        return {
          operation: 'replaceBodies',
          replacedTargetIds: allBodyIds,
          outputBodies: res.bodies.map((b) => ({
            bodyId: b.id,
            shape: registerShape({ shape: b.shape, nameTable: b.nameTable }),
            wasSplit: touchedSet.has(b.id),
          })),
        };
      }

      const bodyVals = Array.isArray(targets.bodies) ? targets.bodies : [];
      const sourceIds = bodyVals.map((b) => b?.bodyId).filter((id): id is string => Boolean(id));
      const sources = sourceIds
        .map((id) => bodies.find((b) => b.bodyId === id))
        .filter((b): b is BuiltBody => Boolean(b))
        .map((b) => ({ id: b.bodyId, shape: b.shape }));
      if (sources.length === 0) {
        throw new Error('Rectangular pattern needs at least one body.');
      }
      const res = adapter.patternRectBodies({
        featureId: feature.id,
        operation,
        sources,
        allBodies,
        translations,
        outputIds,
      });
      const touchedSet = new Set(res.touched);
      return {
        operation: 'replaceBodies',
        replacedTargetIds: allBodyIds,
        outputBodies: res.bodies.map((b) => ({
          bodyId: b.id,
          shape: registerShape({ shape: b.shape, nameTable: b.nameTable }),
          wasSplit: touchedSet.has(b.id),
        })),
      };
    },

    patternCirc(targets, options) {
      const axisOrigin = asVec3(options?.axisOrigin, [0, 0, 0]);
      const rawDir = asVec3(options?.axisDirection, [0, 0, 1]);
      const len = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
      const axisDir: PluginVec3 = len > 1e-9 ? [rawDir[0] / len, rawDir[1] / len, rawDir[2] / len] : [0, 0, 1];
      const count = Math.max(2, Math.min(100, Math.round(Number(options?.count ?? 4) || 4)));
      const patternType =
        options?.patternType === 'partial'
          ? 'partial'
          : options?.patternType === 'symmetric'
            ? 'symmetric'
            : 'full';
      const angle = Number(options?.angle ?? 180);
      const flip = Boolean(options?.flip);
      const operation = options?.operation === 'join' ? 'join' : 'newBody';
      const outputIds = feature.outputs?.bodies ?? [];
      const axis = { origin: axisOrigin, direction: axisDir };
      const anglesDeg = computeCircPatternAnglesDeg(count, patternType, Number.isFinite(angle) ? angle : 180, flip);

      const allBodies = bodies.map((b) => ({ id: b.bodyId, shape: b.shape }));
      const allBodyIds = bodies.map((b) => b.bodyId);

      if (targets.type === 'faces') {
        const faceList = Array.isArray(targets.faces) ? targets.faces : [];
        if (faceList.length === 0) {
          throw new Error('Circular pattern faces needs at least one selected face.');
        }
        const byBody = new Map<string, PatternFaceRefSpec[]>();
        for (const f of faceList) {
          if (!f?.bodyId) continue;
          const list = byBody.get(f.bodyId) ?? [];
          list.push({ faceName: f.faceName ?? '', at: asVec3(f.origin, [0, 0, 0]) });
          byBody.set(f.bodyId, list);
        }
        const faceGroups = [...byBody.entries()].map(([bodyId, faces]) => ({ bodyId, faces }));
        const res = adapter.patternCircFaces({
          featureId: feature.id,
          operation,
          faceGroups,
          allBodies,
          axis,
          anglesDeg,
          outputIds,
        });
        const touchedSet = new Set(res.touched);
        return {
          operation: 'replaceBodies',
          replacedTargetIds: allBodyIds,
          outputBodies: res.bodies.map((b) => ({
            bodyId: b.id,
            shape: registerShape({ shape: b.shape, nameTable: b.nameTable }),
            wasSplit: touchedSet.has(b.id),
          })),
        };
      }

      const bodyVals = Array.isArray(targets.bodies) ? targets.bodies : [];
      const sourceIds = bodyVals.map((b) => b?.bodyId).filter((id): id is string => Boolean(id));
      const sources = sourceIds
        .map((id) => bodies.find((b) => b.bodyId === id))
        .filter((b): b is BuiltBody => Boolean(b))
        .map((b) => ({ id: b.bodyId, shape: b.shape }));
      if (sources.length === 0) {
        throw new Error('Circular pattern needs at least one body.');
      }
      const res = adapter.patternCircBodies({
        featureId: feature.id,
        operation,
        sources,
        allBodies,
        axis,
        anglesDeg,
        outputIds,
      });
      const touchedSet = new Set(res.touched);
      return {
        operation: 'replaceBodies',
        replacedTargetIds: allBodyIds,
        outputBodies: res.bodies.map((b) => ({
          bodyId: b.id,
          shape: registerShape({ shape: b.shape, nameTable: b.nameTable }),
          wasSplit: touchedSet.has(b.id),
        })),
      };
    },

    patternPath(targets, options) {
      const path = options?.path;
      if (!path || !Array.isArray(path.points) || path.points.length < 2) {
        throw new Error('Pattern along path requires a valid path.');
      }
      const count = Math.max(2, Math.min(100, Math.round(Number(options?.count ?? 4) || 4)));
      const distance = Number(options?.distance ?? 0);
      const spacingType = options?.spacingType === 'spacing' ? 'spacing' : 'extent';
      const directionType = options?.directionType === 'symmetric' ? 'symmetric' : 'oneSide';
      const orientation =
        options?.orientation === 'pathDirection'
          ? 'pathDirection'
          : options?.orientation === 'keepOrientation'
            ? 'keepOrientation'
            : 'identical';
      const rawStart = Number(options?.startPoint ?? 0);
      const startPoint = Number.isFinite(rawStart) ? Math.max(0, Math.min(1, rawStart)) : 0;
      const flip = Boolean(options?.flip);
      const operation = options?.operation === 'join' ? 'join' : 'newBody';
      const outputIds = feature.outputs?.bodies ?? [];

      const allBodies = bodies.map((b) => ({ id: b.bodyId, shape: b.shape }));
      const allBodyIds = bodies.map((b) => b.bodyId);

      // Compute source object center for 'keepOrientation' so copies keep their offset relative to the path frame without rotating.
      let objectCenter: PluginVec3 | undefined;
      if (orientation === 'keepOrientation') {
        if (targets.type === 'faces') {
          const faceList = Array.isArray(targets.faces) ? targets.faces : [];
          if (faceList.length > 0) {
            let sx = 0;
            let sy = 0;
            let sz = 0;
            for (const f of faceList) {
              const o = asVec3(f?.origin, [0, 0, 0]);
              sx += o[0];
              sy += o[1];
              sz += o[2];
            }
            objectCenter = [sx / faceList.length, sy / faceList.length, sz / faceList.length];
          }
        } else {
          const bodyVals = Array.isArray(targets.bodies) ? targets.bodies : [];
          const sourceIds = bodyVals.map((b) => b?.bodyId).filter((id): id is string => Boolean(id));
          let minX = Infinity;
          let minY = Infinity;
          let minZ = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          let maxZ = -Infinity;
          for (const b of bodies) {
            if (!sourceIds.includes(b.bodyId)) continue;
            for (const ent of b.nameTable.faces.values()) {
              const bb = ent.signature.bbox;
              if (bb[0] < minX) minX = bb[0];
              if (bb[1] < minY) minY = bb[1];
              if (bb[2] < minZ) minZ = bb[2];
              if (bb[3] > maxX) maxX = bb[3];
              if (bb[4] > maxY) maxY = bb[4];
              if (bb[5] > maxZ) maxZ = bb[5];
            }
          }
          if (Number.isFinite(minX)) {
            objectCenter = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
          }
        }
      }

      const transforms = computePathPatternTransforms({
        points: path.points,
        closed: Boolean(path.closed),
        count,
        distance: Number.isFinite(distance) ? distance : 0,
        spacingType,
        directionType,
        orientation,
        ...(objectCenter ? { objectCenter } : {}),
        startPoint,
        flip,
      });

      if (targets.type === 'faces') {
        const faceList = Array.isArray(targets.faces) ? targets.faces : [];
        if (faceList.length === 0) {
          throw new Error('Pattern along path faces needs at least one selected face.');
        }
        const byBody = new Map<string, PatternFaceRefSpec[]>();
        for (const f of faceList) {
          if (!f?.bodyId) continue;
          const list = byBody.get(f.bodyId) ?? [];
          list.push({ faceName: f.faceName ?? '', at: asVec3(f.origin, [0, 0, 0]) });
          byBody.set(f.bodyId, list);
        }
        const faceGroups = [...byBody.entries()].map(([bodyId, faces]) => ({ bodyId, faces }));
        const res = adapter.patternPathFaces({
          featureId: feature.id,
          operation,
          faceGroups,
          allBodies,
          transforms,
          outputIds,
        });
        const touchedSet = new Set(res.touched);
        return {
          operation: 'replaceBodies',
          replacedTargetIds: allBodyIds,
          outputBodies: res.bodies.map((b) => ({
            bodyId: b.id,
            shape: registerShape({ shape: b.shape, nameTable: b.nameTable }),
            wasSplit: touchedSet.has(b.id),
          })),
        };
      }

      const bodyVals = Array.isArray(targets.bodies) ? targets.bodies : [];
      const sourceIds = bodyVals.map((b) => b?.bodyId).filter((id): id is string => Boolean(id));
      const sources = sourceIds
        .map((id) => bodies.find((b) => b.bodyId === id))
        .filter((b): b is BuiltBody => Boolean(b))
        .map((b) => ({ id: b.bodyId, shape: b.shape }));
      if (sources.length === 0) {
        throw new Error('Pattern along path needs at least one body.');
      }
      const res = adapter.patternPathBodies({
        featureId: feature.id,
        operation,
        sources,
        allBodies,
        transforms,
        outputIds,
      });
      const touchedSet = new Set(res.touched);
      return {
        operation: 'replaceBodies',
        replacedTargetIds: allBodyIds,
        outputBodies: res.bodies.map((b) => ({
          bodyId: b.id,
          shape: registerShape({ shape: b.shape, nameTable: b.nameTable }),
          wasSplit: touchedSet.has(b.id),
        })),
      };
    },

    sweep(profile, path, options) {
      if (!profile || !Array.isArray(profile.uv) || profile.uv.length < 3) {
        throw new Error('Sweep requires a closed profile.');
      }
      if (!path || !Array.isArray(path.segments) || path.segments.length === 0) {
        throw new Error('Sweep requires a path.');
      }
      const rawDist = Number(options?.distance ?? 1);
      const distance = Number.isFinite(rawDist) ? Math.max(0.01, Math.min(1, rawDist)) : 1;
      const rawTwist = Number(options?.twist ?? 0);
      const twistDeg = Number.isFinite(rawTwist) ? rawTwist : 0;
      const rawTaper = Number(options?.taperAngle ?? 0);
      const taperDeg = Number.isFinite(rawTaper) ? Math.max(-60, Math.min(60, rawTaper)) : 0;
      const profileFrame = resolveSweepProfileFrame(doc, profile);
      const built = adapter.createSweep(
        nextShapeIdx === 0 ? feature.id : stampId(`swp${nextShapeIdx}`),
        profile.uv,
        profile.holes ?? [],
        path.segments,
        distance,
        twistDeg,
        taperDeg,
        profileFrame,
      );
      return {
        shape: registerShape(built),
        operation: options?.operation ?? 'new_body',
        targetBodyId: options?.targetBodyId ?? profile.bodyId ?? path.bodyId,
      };
    },

    revolve(profilesInput, axisInput, options) {
      const list = Array.isArray(profilesInput)
        ? profilesInput
        : profilesInput
          ? [profilesInput]
          : [];
      if (list.length === 0) {
        throw new Error('Revolve needs a closed profile or a planar face.');
      }
      if (!axisInput || !Array.isArray(axisInput.direction)) {
        throw new Error('Revolve needs an axis.');
      }
      const rawDir = asVec3(axisInput.direction, [0, 0, 1]);
      const dLen = Math.hypot(rawDir[0], rawDir[1], rawDir[2]);
      const dir: PluginVec3 = dLen > 1e-9 ? [rawDir[0] / dLen, rawDir[1] / dLen, rawDir[2] / dLen] : [0, 0, 1];
      const axisSpec = { origin: asVec3(axisInput.origin, [0, 0, 0]), dir };
      const span = options?.span === 'two' ? 'two' : 'one';
      const angleVal = Number.isFinite(options?.angle) ? (options!.angle as number) : 360;
      const angle2Val = span === 'two' && Number.isFinite(options?.angle2) ? (options!.angle2 as number) : 0;
      const { startAngleDeg, sweepAngleDeg } = revolveSweepRange(span, angleVal, angle2Val);
      if (Math.abs(sweepAngleDeg) < 1e-4) {
        throw new Error('Revolve angle must not be zero.');
      }
      const op =
        options?.operation === 'join' ||
        options?.operation === 'cut' ||
        options?.operation === 'intersect'
          ? options.operation
          : 'new';
      const pluginOp: PluginBooleanOp = op === 'new' ? 'new_body' : op;
      const fid = nextShapeIdx === 0 ? feature.id : stampId(`rev${nextShapeIdx}`);
      const first = list[0]!;
      let handle: ShapeHandle | null = null;
      if (list.length === 1 && first.kind === 'face' && first.bodyId && first.faceName) {
        const host = bodies.find((b) => b.bodyId === first.bodyId);
        if (host) {
          handle = adapter.revolveNamedFace(
            host.shape,
            first.faceName,
            first.frame?.origin,
            axisSpec,
            startAngleDeg,
            sweepAngleDeg,
            { featureId: fid, planeTag: 'face' },
          );
        }
      }
      if (!handle) {
        const frame = resolveSweepProfileFrame(doc, first) ?? {
          origin: [0, 0, 0] as PluginVec3,
          x: [1, 0, 0] as PluginVec3,
          y: [0, 1, 0] as PluginVec3,
          normal: [0, 0, 1] as PluginVec3,
        };
        const profs = list.map((p) => ({ uv: p.uv, holes: p.holes ?? [] }));
        const prepared =
          op === 'cut' && bodies.length > 0
            ? adapter.prepareCutRevolve(
                bodies.map((b) => b.shape),
                { origin: frame.origin, x: frame.x, normal: frame.normal },
                profs,
                axisSpec,
                startAngleDeg,
                sweepAngleDeg,
              )
            : profs;
        handle = adapter.revolveProfiles(
          { origin: frame.origin, x: frame.x, normal: frame.normal },
          prepared,
          axisSpec,
          startAngleDeg,
          sweepAngleDeg,
          { featureId: fid, planeTag: 'plugin' },
        );
      }
      const nameTable = adapter.index(handle);
      return {
        shape: registerShape({ shape: handle, nameTable }),
        operation: pluginOp,
        targetBodyId: options?.targetBodyId ?? first.bodyId,
      };
    },

    loft(sectionsInput, options) {
      const list = Array.isArray(sectionsInput) ? sectionsInput : [];
      if (list.length < 2) {
        throw new Error('Loft needs at least two profiles.');
      }
      const specs: LoftSectionSpec[] = list.map((sec, idx) => {
        const label = sec.label || `Profile ${idx + 1}`;
        let twistDeg = 0;
        if (sec.twist !== undefined && String(sec.twist).trim()) {
          try {
            twistDeg = angleDeg(String(sec.twist) as ExpressionInput, ctx);
          } catch {
            const parsed = Number.parseFloat(String(sec.twist));
            twistDeg = Number.isFinite(parsed) ? parsed : 0;
          }
        }
        if (sec.kind === 'face' && sec.bodyId && sec.faceName) {
          const host = bodies.find((b) => b.bodyId === sec.bodyId);
          if (host) {
            return {
              kind: 'face',
              label,
              shape: host.shape,
              faceName: sec.faceName,
              ...(sec.frame?.origin ? { at: sec.frame.origin } : {}),
              ...(twistDeg ? { twistDeg } : {}),
            };
          }
        }
        const frame = resolveSweepProfileFrame(doc, sec) ?? {
          origin: [0, 0, 0] as PluginVec3,
          x: [1, 0, 0] as PluginVec3,
          y: [0, 1, 0] as PluginVec3,
          normal: [0, 0, 1] as PluginVec3,
        };
        return {
          kind: 'loop',
          label,
          frame: { origin: frame.origin, x: frame.x, normal: frame.normal },
          uv: sec.uv,
          holes: sec.holes ?? [],
          ...(twistDeg ? { twistDeg } : {}),
        };
      });
      const closed = Boolean(options?.closed) && specs.length >= 3;
      const ruled = options?.transition === 'ruled';
      const start = options?.start === 'direction' || options?.start === 'tangent' ? options.start : 'free';
      const end = options?.end === 'direction' || options?.end === 'tangent' ? options.end : 'free';
      const op =
        options?.operation === 'join' ||
        options?.operation === 'cut' ||
        options?.operation === 'intersect'
          ? options.operation
          : 'new';
      const pluginOp: PluginBooleanOp = op === 'new' ? 'new_body' : op;
      const fid = nextShapeIdx === 0 ? feature.id : stampId(`lft${nextShapeIdx}`);
      const handle = adapter.loftSections(specs, {
        start,
        end,
        closed,
        ruled,
        featureId: fid,
      });
      const nameTable = adapter.index(handle);
      return {
        shape: registerShape({ shape: handle, nameTable }),
        operation: pluginOp,
        targetBodyId: options?.targetBodyId,
      };
    },

    align(from, to, options) {
      if (!from || !to) {
        throw new Error(!from ? 'Select a From face, edge, or corner first.' : 'Select a To target.');
      }
      const transform = computeAlignTransform(from, to, {
        flip: Boolean(options?.flip),
        angleDeg: typeof options?.angleDeg === 'number' && Number.isFinite(options.angleDeg) ? options.angleDeg : 0,
      });
      if (!transform) throw new Error('Unable to compute align transform.');
      const host = bodies.find((b) => b.bodyId === transform.bodyId);
      if (!host) throw new Error(`Target body '${transform.bodyId}' was not found.`);
      const built = adapter.transformBody(host.shape, {
        tx: transform.tx,
        ty: transform.ty,
        tz: transform.tz,
        rxDeg: transform.rxDeg,
        ryDeg: transform.ryDeg,
        rzDeg: transform.rzDeg,
        pivot: transform.pivot,
        copy: false,
      });
      return {
        shape: registerShape({ shape: built.shape, nameTable: built.nameTable }),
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
      return {
        operation: 'addBodies',
        outputBodies,
      };
    },

    printProfile: buildPrintProfileInfo(doc, firstHostBodyId),
  };

  if (typeof def.build !== 'function') {
    throw new Error(`Plugin "${def.name}" does not define a 3D build() function.`);
  }
  const result = def.build(evaluatedInputs, api);
  if (!result || typeof result !== 'object') {
    throw new Error(`Plugin "${def.name}" build() must return a shape from api.*`);
  }

  const rawOp: PluginBooleanOp =
    !('__pluginShape' in result) && result.operation ? result.operation : 'new_body';

  if (
    rawOp === 'replaceBodies' &&
    !('__pluginShape' in result) &&
    Array.isArray(result.outputBodies) &&
    Array.isArray(result.replacedTargetIds)
  ) {
    const targetSet = new Set(result.replacedTargetIds);
    const next: BuiltBody[] = [];
    const touched: string[] = [];
    let inserted = false;
    for (const body of bodies) {
      if (!targetSet.has(body.bodyId)) {
        next.push(body);
        continue;
      }
      if (!inserted) {
        inserted = true;
        for (const out of result.outputBodies) {
          const built = unwrapShape(out.shape);
          next.push({
            bodyId: out.bodyId,
            shape: built.shape,
            nameTable: built.nameTable,
          });
          if (out.wasSplit) touched.push(out.bodyId);
        }
      }
    }
    return {
      kind: 'solid',
      bodies: next,
      touched,
      ...(faceWarning ? { warning: faceWarning } : {}),
    };
  }

  if (
    rawOp === 'addBodies' &&
    !('__pluginShape' in result) &&
    Array.isArray(result.outputBodies)
  ) {
    let next = bodies.slice();
    const touched: string[] = [];
    for (const out of result.outputBodies) {
      const built = unwrapShape(out.shape);
      if (out.operation === 'join' && out.targetBodyId) {
        const joined = applyPrimitiveBoolean(
          adapter,
          feature,
          next,
          built,
          'join',
          out.targetBodyId,
          faceWarning,
        );
        if (joined.kind === 'solid') {
          next = joined.bodies;
          touched.push(...joined.touched);
          continue;
        }
      }
      next.push({
        bodyId: out.bodyId,
        shape: built.shape,
        nameTable: built.nameTable,
      });
      touched.push(out.bodyId);
    }
    return {
      kind: 'solid',
      bodies: next,
      touched,
      ...(faceWarning ? { warning: faceWarning } : {}),
    };
  }

  const finalShape = unwrapShape(result);
  const targetBodyId =
    !('__pluginShape' in result) && result.targetBodyId
      ? result.targetBodyId
      : firstHostBodyId;

  if (rawOp === 'replace') {
    const idx = bodies.findIndex((b) => b.bodyId === targetBodyId);
    if (idx >= 0) {
      const next = bodies.slice();
      next[idx] = {
        bodyId: bodies[idx]!.bodyId,
        shape: finalShape.shape,
        nameTable: finalShape.nameTable,
      };
      return {
        kind: 'solid',
        bodies: next,
        touched: [bodies[idx]!.bodyId],
        ...(faceWarning ? { warning: faceWarning } : {}),
      };
    }
  }

  return applyPrimitiveBoolean(
    adapter,
    feature,
    bodies,
    finalShape,
    (rawOp === 'replace' || rawOp === 'replaceBodies' ? 'new_body' : rawOp) as PrimitiveOperation,
    targetBodyId,
    faceWarning,
  );
});
