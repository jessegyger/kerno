/**
 * Pure 2D evaluator for `kind: 'sketch'` Kerno plugins (`src/plugins/sketchPluginEval.ts`).
 *
 * Runs synchronously on the main thread (and in Node/Vitest) so sketch plugins
 * get 60 FPS live 2D previews on the active sketch plane and commit native
 * lines, arcs, circles, and splines via `sketch.addCurvesBatch`.
 */
import type { DocumentModel } from '../core/document/types';
import { angleDeg, lengthMm, parameterContext, type ExpressionInput } from '../core/expressions/parameters';
import { matchesPluginCondition } from './condition';
import { encodeQrMatrix, traceQrIslands } from './qrEncode';
import type {
  KernoPluginDef,
  PluginPlaneValue,
  PluginVec3,
  SketchBuildApi,
  SketchPluginArc,
  SketchPluginCircle,
  SketchPluginCurves,
  SketchPluginLine,
  SketchPluginSpline,
} from './types';

function rot2(pt: [number, number], center: [number, number], rad: number): [number, number] {
  if (Math.abs(rad) < 1e-12) return pt;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = pt[0] - center[0];
  const dy = pt[1] - center[1];
  return [center[0] + dx * c - dy * s, center[1] + dx * s + dy * c];
}

export function evaluateSketchPlugin(
  def: KernoPluginDef,
  values: Record<string, unknown>,
  doc: DocumentModel,
): SketchPluginCurves | null {
  if (def.kind !== 'sketch') return null;
  const runner = def.buildSketch ?? (def.build as unknown as KernoPluginDef['buildSketch']);
  if (typeof runner !== 'function') return null;

  const ctx = parameterContext(doc);
  const evalInputs: Record<string, unknown> = {};

  for (const inp of def.inputs) {
    if ('visibleWhen' in inp && inp.visibleWhen && !matchesPluginCondition(inp.visibleWhen, values)) {
      continue;
    }
    const raw = values[inp.id];
    if ((inp.type === 'plane' || inp.type === 'point') && !inp.optional && !raw) {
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

  const lines: SketchPluginLine[] = [];
  const circles: SketchPluginCircle[] = [];
  const arcs: SketchPluginArc[] = [];
  const splines: SketchPluginSpline[] = [];

  const cleanPt = (p: readonly [number, number]): [number, number] => [
    Number(p[0]) || 0,
    Number(p[1]) || 0,
  ];

  const api: SketchBuildApi = {
    line(a, b, options) {
      const p0 = cleanPt(a);
      const p1 = cleanPt(b);
      if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 1e-6) return;
      lines.push({ start: p0, end: p1, ...(options?.construction ? { construction: true } : {}) });
    },
    circle(center, diameter, options) {
      const r = Math.abs(Number(diameter)) * 0.5;
      if (!(r > 1e-5)) return;
      circles.push({
        center: cleanPt(center),
        radius: r,
        ...(options?.construction ? { construction: true } : {}),
      });
    },
    arc(center, radius, startDeg, endDeg, options) {
      const r = Math.abs(Number(radius));
      if (!(r > 1e-5)) return;
      const c = cleanPt(center);
      const a0 = (Number(startDeg) * Math.PI) / 180;
      const a1 = (Number(endDeg) * Math.PI) / 180;
      if (Math.abs(a1 - a0) < 1e-6) return;
      const am = (a0 + a1) * 0.5;
      arcs.push({
        start: [c[0] + Math.cos(a0) * r, c[1] + Math.sin(a0) * r],
        mid: [c[0] + Math.cos(am) * r, c[1] + Math.sin(am) * r],
        end: [c[0] + Math.cos(a1) * r, c[1] + Math.sin(a1) * r],
        ...(options?.construction ? { construction: true } : {}),
      });
    },
    arc3(start, mid, end, options) {
      arcs.push({
        start: cleanPt(start),
        mid: cleanPt(mid),
        end: cleanPt(end),
        ...(options?.construction ? { construction: true } : {}),
      });
    },
    rect(center, width, height, options) {
      const hw = Math.abs(Number(width)) * 0.5;
      const hh = Math.abs(Number(height)) * 0.5;
      if (!(hw > 1e-5) || !(hh > 1e-5)) return;
      const c = cleanPt(center);
      const rad = ((Number(options?.angleDeg) || 0) * Math.PI) / 180;
      const r = Math.max(0, Math.min(Number(options?.cornerRadius) || 0, hw - 1e-4, hh - 1e-4));
      const con = Boolean(options?.construction);
      if (r < 1e-3) {
        const pts: [number, number][] = [
          rot2([c[0] - hw, c[1] - hh], c, rad),
          rot2([c[0] + hw, c[1] - hh], c, rad),
          rot2([c[0] + hw, c[1] + hh], c, rad),
          rot2([c[0] - hw, c[1] + hh], c, rad),
        ];
        api.polyline(pts, { closed: true, construction: con });
        return;
      }
      const tr = (p: [number, number]) => rot2(p, c, rad);
      // 4 straight sides + 4 true circular corner arcs
      api.line(tr([c[0] - hw + r, c[1] - hh]), tr([c[0] + hw - r, c[1] - hh]), { construction: con });
      api.line(tr([c[0] + hw, c[1] - hh + r]), tr([c[0] + hw, c[1] + hh - r]), { construction: con });
      api.line(tr([c[0] + hw - r, c[1] + hh]), tr([c[0] - hw + r, c[1] + hh]), { construction: con });
      api.line(tr([c[0] - hw, c[1] + hh - r]), tr([c[0] - hw, c[1] - hh + r]), { construction: con });
      const cornerSpecs: Array<[[number, number], number, number]> = [
        [[c[0] + hw - r, c[1] - hh + r], -90, 0],
        [[c[0] + hw - r, c[1] + hh - r], 0, 90],
        [[c[0] - hw + r, c[1] + hh - r], 90, 180],
        [[c[0] - hw + r, c[1] - hh + r], 180, 270],
      ];
      const degOff = Number(options?.angleDeg) || 0;
      for (const [cc, sDeg, eDeg] of cornerSpecs) {
        api.arc(tr(cc), r, sDeg + degOff, eDeg + degOff, { construction: con });
      }
    },
    polygon(center, radius, sides, options) {
      const n = Math.max(3, Math.min(128, Math.round(Number(sides) || 6)));
      const rawR = Math.abs(Number(radius));
      if (!(rawR > 1e-5)) return;
      const r = options?.inscribed === false ? rawR / Math.cos(Math.PI / n) : rawR;
      const c = cleanPt(center);
      const aOff = ((Number(options?.angleDeg) || 0) * Math.PI) / 180;
      const pts: [number, number][] = [];
      for (let i = 0; i < n; i += 1) {
        const a = aOff + (i / n) * Math.PI * 2;
        pts.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
      }
      api.polyline(pts, { closed: true, construction: options?.construction });
    },
    polyline(points, options) {
      if (!Array.isArray(points) || points.length < 2) return;
      const con = Boolean(options?.construction);
      for (let i = 0; i < points.length - 1; i += 1) {
        api.line(points[i]!, points[i + 1]!, { construction: con });
      }
      if (options?.closed && points.length >= 3) {
        api.line(points[points.length - 1]!, points[0]!, { construction: con });
      }
    },
    spline(points, options) {
      if (!Array.isArray(points) || points.length < 2) return;
      splines.push({
        points: points.map(cleanPt),
        ...(options?.closed ? { closed: true } : {}),
        ...(options?.construction ? { construction: true } : {}),
      });
    },
    qrMatrix(text, options) {
      return encodeQrMatrix(String(text ?? ''), options);
    },
    qrIslands(modules, moduleSizeMm, options) {
      return traceQrIslands(modules, moduleSizeMm, options);
    },
  };

  try {
    runner(evalInputs, api);
  } catch {
    return null;
  }

  if (lines.length === 0 && circles.length === 0 && arcs.length === 0 && splines.length === 0) {
    return null;
  }
  return { lines, circles, arcs, splines };
}

/** Sample 2D sketch plugin curves into 3D polylines on `plane` for crisp 60 FPS viewport preview. */
export function sampleSketchCurvesToWorld(
  curves: SketchPluginCurves,
  plane: Pick<PluginPlaneValue, 'origin' | 'x' | 'y'>,
): Array<{ points: PluginVec3[]; construction: boolean }> {
  const toWorld = (u: number, v: number): PluginVec3 => [
    plane.origin[0] + plane.x[0] * u + plane.y[0] * v,
    plane.origin[1] + plane.x[1] * u + plane.y[1] * v,
    plane.origin[2] + plane.x[2] * u + plane.y[2] * v,
  ];
  const out: Array<{ points: PluginVec3[]; construction: boolean }> = [];

  for (const ln of curves.lines) {
    out.push({
      points: [toWorld(ln.start[0], ln.start[1]), toWorld(ln.end[0], ln.end[1])],
      construction: Boolean(ln.construction),
    });
  }
  for (const c of curves.circles) {
    const pts: PluginVec3[] = [];
    const segs = 40;
    for (let i = 0; i <= segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(toWorld(c.center[0] + Math.cos(a) * c.radius, c.center[1] + Math.sin(a) * c.radius));
    }
    out.push({ points: pts, construction: Boolean(c.construction) });
  }
  for (const arc of curves.arcs) {
    // 3-point circular arc through start, mid, end
    const [x1, y1] = arc.start;
    const [x2, y2] = arc.mid;
    const [x3, y3] = arc.end;
    const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
    if (Math.abs(d) < 1e-8) {
      out.push({
        points: [toWorld(x1, y1), toWorld(x2, y2), toWorld(x3, y3)],
        construction: Boolean(arc.construction),
      });
      continue;
    }
    const a1 = x1 * x1 + y1 * y1;
    const a2 = x2 * x2 + y2 * y2;
    const a3 = x3 * x3 + y3 * y3;
    const cx = (a1 * (y2 - y3) + a2 * (y3 - y1) + a3 * (y1 - y2)) / d;
    const cy = (a1 * (x3 - x2) + a2 * (x1 - x3) + a3 * (x2 - x1)) / d;
    const r = Math.hypot(x1 - cx, y1 - cy);
    const t1 = Math.atan2(y1 - cy, x1 - cx);
    const t2 = Math.atan2(y2 - cy, x2 - cx);
    const t3 = Math.atan2(y3 - cy, x3 - cx);
    const normAng = (a: number) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const d12 = normAng(t2 - t1);
    const d13 = normAng(t3 - t1);
    const sweep = d12 <= d13 ? d13 : d13 - Math.PI * 2;
    const segs = 24;
    const pts: PluginVec3[] = [];
    for (let i = 0; i <= segs; i += 1) {
      const ang = t1 + (sweep * i) / segs;
      pts.push(toWorld(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r));
    }
    out.push({ points: pts, construction: Boolean(arc.construction) });
  }
  for (const sp of curves.splines) {
    const pts = sp.points.map(([u, v]) => toWorld(u, v));
    if (sp.closed && pts.length >= 2) pts.push(pts[0]!);
    out.push({ points: pts, construction: Boolean(sp.construction) });
  }
  return out;
}
