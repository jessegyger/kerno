import React, { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronRight, PenTool } from 'lucide-react';
import { useT } from '../i18n';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { cssVar } from './theme';

interface SketchCurve2D {
  kind?: string;
  start?: [number, number];
  mid?: [number, number];
  end?: [number, number];
  center?: [number, number];
  radius?: number;
  majorRadius?: number;
  minorRadius?: number;
  majorAxis?: [number, number];
  fitPoints?: [number, number][];
  samplePoints?: [number, number][];
  construction?: boolean;
}

interface ParsedSketch {
  id: string;
  name: string;
  curves: SketchCurve2D[];
  constraintCount: number;
  dimensionCount: number;
  profileCount: number;
}

function extractSketchesFromExport(raw: unknown): ParsedSketch[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;

  // v2 dump.json
  if (obj.kind === 'kerno-fusion-dump') {
    const rawSketches = Array.isArray(obj.sketches) ? obj.sketches : [];
    const fromDump: ParsedSketch[] = rawSketches
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s, idx) => ({
        id: String(s.id ?? `sk_${idx}`),
        name: String(s.name ?? `Sketch${idx + 1}`),
        curves: Array.isArray(s.curves) ? (s.curves as SketchCurve2D[]) : [],
        constraintCount: Array.isArray(s.constraints) ? s.constraints.length : 0,
        dimensionCount: Array.isArray(s.dimensions) ? s.dimensions.length : 0,
        profileCount: Array.isArray(s.profiles) ? s.profiles.length : 0,
      }));
    if (fromDump.length > 0) return fromDump;
    if (obj.replayManifest) return extractSketchesFromExport(obj.replayManifest);
    return [];
  }

  // v1 manifest.json
  const steps = Array.isArray(obj.steps) ? obj.steps : [];
  const out: ParsedSketch[] = [];
  for (let i = 0; i < steps.length; i += 1) {
    const st = steps[i] as Record<string, unknown> | undefined;
    if (!st || st.kind !== 'sketch') continue;
    out.push({
      id: String(st.id ?? `sk_${i}`),
      name: String(st.name ?? `Sketch${out.length + 1}`),
      curves: Array.isArray(st.curves) ? (st.curves as SketchCurve2D[]) : [],
      constraintCount: 0,
      dimensionCount: 0,
      profileCount: 0,
    });
  }
  return out;
}

function sampleArc3Pt(
  s: [number, number],
  m: [number, number],
  e: [number, number],
  steps = 20,
): [number, number][] {
  const ax = s[0], ay = s[1];
  const bx = m[0], by = m[1];
  const cx = e[0], cy = e[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-8) return [s, m, e];
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy);
  if (!Number.isFinite(r) || r < 1e-6) return [s, m, e];

  const aStart = Math.atan2(ay - uy, ax - ux);
  const aMid = Math.atan2(by - uy, bx - ux);
  const aEnd = Math.atan2(cy - uy, cx - ux);
  const norm = (ang: number) => {
    let v = ang % (Math.PI * 2);
    if (v < 0) v += Math.PI * 2;
    return v;
  };
  const ccwMid = norm(aMid - aStart);
  const ccwEnd = norm(aEnd - aStart);
  const sweep = ccwMid <= ccwEnd ? ccwEnd : ccwEnd - Math.PI * 2;

  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = aStart + (sweep * i) / steps;
    pts.push([ux + r * Math.cos(t), uy + r * Math.sin(t)]);
  }
  return pts;
}

function curvePolylines(c: SketchCurve2D): [number, number][] {
  if (c.kind === 'line' && c.start && c.end) return [c.start, c.end];
  if (c.kind === 'arc' && c.start && c.mid && c.end) return sampleArc3Pt(c.start, c.mid, c.end, 20);
  if (c.kind === 'circle' && c.center && typeof c.radius === 'number' && c.radius > 0) {
    const pts: [number, number][] = [];
    const n = 32;
    for (let i = 0; i <= n; i += 1) {
      const a = (Math.PI * 2 * i) / n;
      pts.push([c.center[0] + c.radius * Math.cos(a), c.center[1] + c.radius * Math.sin(a)]);
    }
    return pts;
  }
  if (c.kind === 'ellipse' && c.center && c.majorRadius && c.minorRadius) {
    const ang = c.majorAxis ? Math.atan2(c.majorAxis[1], c.majorAxis[0]) : 0;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const pts: [number, number][] = [];
    const n = 32;
    for (let i = 0; i <= n; i += 1) {
      const t = (Math.PI * 2 * i) / n;
      const lx = c.majorRadius * Math.cos(t);
      const ly = c.minorRadius * Math.sin(t);
      pts.push([c.center[0] + lx * ca - ly * sa, c.center[1] + lx * sa + ly * ca]);
    }
    return pts;
  }
  if (Array.isArray(c.samplePoints) && c.samplePoints.length >= 2) return c.samplePoints;
  if (Array.isArray(c.fitPoints) && c.fitPoints.length >= 2) return c.fitPoints;
  return [];
}

const SketchSvgPreview: React.FC<{
  curves: SketchCurve2D[];
  width: number;
  height: number;
  strokeWidth?: number;
}> = ({ curves, width, height, strokeWidth = 1.6 }) => {
  const t = useT();
  const { paths, viewBox, dims } = useMemo(() => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const built: Array<{ d: string; construction: boolean }> = [];

    for (const c of curves) {
      const pts = curvePolylines(c);
      if (pts.length < 2) continue;
      for (const [x, y] of pts) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      const d = pts
        .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(3)},${(-y).toFixed(3)}`)
        .join(' ');
      built.push({ d, construction: Boolean(c.construction) });
    }

    if (!Number.isFinite(minX)) {
      return { paths: [], viewBox: '0 0 100 100', dims: null };
    }
    const w = Math.max(1e-3, maxX - minX);
    const h = Math.max(1e-3, maxY - minY);
    const pad = Math.max(w, h) * 0.12;
    const vb = `${(minX - pad).toFixed(3)} ${(-maxY - pad).toFixed(3)} ${(w + pad * 2).toFixed(3)} ${(h + pad * 2).toFixed(3)}`;
    return { paths: built, viewBox: vb, dims: { w, h } };
  }, [curves]);

  if (paths.length === 0) {
    return (
      <div
        style={{
          width,
          height,
          borderRadius: 5,
          border: `1px solid ${cssVar('border')}`,
          background: cssVar('app-bg'),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 10,
          color: cssVar('text-faint'),
          flex: 'none',
        }}
      >
        {t('paf.fusionSketches.empty')}
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', width, height, flex: 'none' }}>
      <svg
        width={width}
        height={height}
        viewBox={viewBox}
        preserveAspectRatio="xMidYMid meet"
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          borderRadius: 5,
          border: `1px solid ${cssVar('border')}`,
          background: cssVar('app-bg'),
        }}
      >
        {paths.map((p, idx) => (
          <path
            key={idx}
            d={p.d}
            fill="none"
            stroke={p.construction ? cssVar('palette-construction') : cssVar('accent')}
            strokeWidth={strokeWidth}
            vectorEffect="non-scaling-stroke"
            strokeDasharray={p.construction ? '4 3' : undefined}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={p.construction ? 0.65 : 0.95}
          />
        ))}
      </svg>
      {dims && width >= 180 && (
        <div
          style={{
            position: 'absolute',
            right: 6,
            bottom: 4,
            fontSize: 10,
            color: cssVar('text-muted'),
            background: cssVar('chrome'),
            padding: '1px 5px',
            borderRadius: 4,
            border: `1px solid ${cssVar('border')}`,
          }}
        >
          {dims.w.toFixed(1)} × {dims.h.toFixed(1)} mm
        </div>
      )}
    </div>
  );
};

export const FusionSketchesCard: React.FC<{
  designKey: string;
  hasDump?: boolean;
  hasManifest?: boolean;
  cardStyle: CSSProperties;
  defaultOpen?: boolean;
}> = ({ designKey, hasDump, hasManifest, cardStyle, defaultOpen = false }) => {
  const t = useT();
  const loadFileBytes = useFusionLibraryStore((s) => s.loadFileBytes);
  const [open, setOpen] = useState(defaultOpen);
  const [loading, setLoading] = useState(false);
  const [sketches, setSketches] = useState<ParsedSketch[] | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    setSketches(null);
    setExpandedId(null);
  }, [designKey]);

  useEffect(() => {
    if (!open || sketches !== null || (!hasDump && !hasManifest)) return;
    let cancelled = false;
    setLoading(true);
    const load = async () => {
      try {
        let bytes: Uint8Array | null = null;
        if (hasDump) {
          try {
            bytes = await loadFileBytes(designKey, 'dump.json');
          } catch {
            bytes = null;
          }
        }
        if (!bytes && hasManifest) {
          try {
            bytes = await loadFileBytes(designKey, 'manifest.json');
          } catch {
            bytes = null;
          }
        }
        if (!cancelled) {
          if (bytes) {
            const parsed = JSON.parse(new TextDecoder().decode(bytes));
            setSketches(extractSketchesFromExport(parsed));
          } else {
            setSketches([]);
          }
        }
      } catch {
        if (!cancelled) setSketches([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [open, sketches, designKey, hasDump, hasManifest, loadFileBytes]);

  if (!hasDump && !hasManifest) return null;

  return (
    <div style={cardStyle}>
      <div
        onClick={() => setOpen((v) => !v)}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          cursor: 'pointer',
          userSelect: 'none',
          marginBottom: open ? 8 : 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11.5,
            fontWeight: 600,
            color: cssVar('text-muted'),
          }}
        >
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <PenTool size={12} />
          <span>
            {t('paf.fusionSketches.heading')}
            {sketches ? ` (${sketches.length})` : ''}
          </span>
        </div>
        <span style={{ fontSize: 10.5, color: cssVar('text-faint') }}>
          {open ? t('paf.fusionSketches.clickToEnlarge') : t('paf.fusionSketches.previews2d')}
        </span>
      </div>

      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {loading && (
            <div style={{ fontSize: 11.5, color: cssVar('text-muted'), padding: '6px 0' }}>
              {t('paf.fusionSketches.loading')}
            </div>
          )}
          {!loading && sketches && sketches.length === 0 && (
            <div style={{ fontSize: 11.5, color: cssVar('text-muted'), padding: '6px 0' }}>
              {t('paf.fusionSketches.noneRecorded')}
            </div>
          )}
          {!loading &&
            sketches &&
            sketches.map((sk) => {
              const isExpanded = expandedId === sk.id;
              return (
                <div
                  key={sk.id}
                  onClick={() => setExpandedId(isExpanded ? null : sk.id)}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: 6,
                    borderRadius: 7,
                    border: `1px solid ${isExpanded ? cssVar('accent-border-strong') : cssVar('border')}`,
                    background: isExpanded ? cssVar('accent-soft') : cssVar('surface'),
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <SketchSvgPreview curves={sk.curves} width={52} height={38} strokeWidth={1.5} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          color: cssVar('text'),
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {sk.name}
                      </div>
                      <div style={{ fontSize: 10.5, color: cssVar('text-muted') }}>
                        {sk.curves.length === 1
                          ? t('paf.fusionSketches.curveOne')
                          : t('paf.fusionSketches.curveMany', { count: sk.curves.length })}
                        {sk.constraintCount > 0 ? t('paf.fusionSketches.constr', { count: sk.constraintCount }) : ''}
                        {sk.dimensionCount > 0 ? t('paf.fusionSketches.dim', { count: sk.dimensionCount }) : ''}
                      </div>
                    </div>
                  </div>
                  {isExpanded && (
                    <SketchSvgPreview curves={sk.curves} width={280} height={190} strokeWidth={1.8} />
                  )}
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
};
