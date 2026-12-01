import React, { useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import * as THREE from 'three';
import type { MeasureEntity, MeasureOverlayVisual, MeasureResult, Vec3 } from '../measure/measureMath';
import { useMeasureStore } from '../measure/measureSession';
import { cssVar } from '../ui/theme';
import { subscribeCameraFrame } from './camera';
import { toScreen } from './sketchSnapOverlay';

interface MeasureOverlayProps {
  camera: THREE.Camera | null;
  containerRef: React.RefObject<HTMLDivElement | null>;
}

export interface MeasureOverlayViewProps extends MeasureOverlayProps {
  active: boolean;
  selections: MeasureEntity[];
  hovered: MeasureEntity | null;
  result: MeasureResult | null;
  copyValue: (value: string, label?: string) => void;
  externalStamp?: string | number;
  insetTop?: number;
  insetBottom?: number;
}

interface Pt2 {
  x: number;
  y: number;
}

const PICK_COLOR_1 = '#38bdf8';
const PICK_COLOR_2 = '#2dd4bf';
const HOVER_COLOR = '#7dd3fc';

function project3(
  pt: Vec3,
  camera: THREE.Camera,
  width: number,
  height: number,
): (Pt2 & { behind: boolean }) {
  const v = new THREE.Vector3(pt[0], pt[1], pt[2]);
  return toScreen(v, camera, width, height);
}

function makeExtSeg(a: Pt2, b: Pt2, gap = 4, overshoot = 5): { x1: number; y1: number; x2: number; y2: number } | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 3) return null;
  const ux = dx / len;
  const uy = dy / len;
  const g = Math.min(gap, len * 0.3);
  return {
    x1: a.x + ux * g,
    y1: a.y + uy * g,
    x2: b.x + ux * overshoot,
    y2: b.y + uy * overshoot,
  };
}

function arrowPolygon(tipX: number, tipY: number, backX: number, backY: number, len = 8.5, halfW = 3.1): string {
  const px = -backY;
  const py = backX;
  const p1x = tipX + backX * len + px * halfW;
  const p1y = tipY + backY * len + py * halfW;
  const p2x = tipX + backX * len - px * halfW;
  const p2y = tipY + backY * len - py * halfW;
  return `${tipX.toFixed(1)},${tipY.toFixed(1)} ${p1x.toFixed(1)},${p1y.toFixed(1)} ${p2x.toFixed(1)},${p2y.toFixed(1)}`;
}

function circleOverlaySegments(entity: Extract<MeasureEntity, { kind: 'circle' }>, steps = 48): Vec3[] {
  const [nx, ny, nz] = entity.normal;
  const nl = Math.hypot(nx, ny, nz) || 1;
  const n: Vec3 = [nx / nl, ny / nl, nz / nl];
  const seed: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const ux = seed[1] * n[2] - seed[2] * n[1];
  const uy = seed[2] * n[0] - seed[0] * n[2];
  const uz = seed[0] * n[1] - seed[1] * n[0];
  const ul = Math.hypot(ux, uy, uz) || 1;
  const u: Vec3 = [ux / ul, uy / ul, uz / ul];
  const v: Vec3 = [
    n[1] * u[2] - n[2] * u[1],
    n[2] * u[0] - n[0] * u[2],
    n[0] * u[1] - n[1] * u[0],
  ];

  const out: Vec3[] = [];
  if (!entity.isArc || !entity.start || !entity.end) {
    for (let i = 0; i <= steps; i += 1) {
      const ang = (i / steps) * Math.PI * 2;
      const c = Math.cos(ang) * entity.radius;
      const s = Math.sin(ang) * entity.radius;
      out.push([
        entity.center[0] + u[0] * c + v[0] * s,
        entity.center[1] + u[1] * c + v[1] * s,
        entity.center[2] + u[2] * c + v[2] * s,
      ]);
    }
    return out;
  }

  const rs: Vec3 = [entity.start[0] - entity.center[0], entity.start[1] - entity.center[1], entity.start[2] - entity.center[2]];
  const re: Vec3 = [entity.end[0] - entity.center[0], entity.end[1] - entity.center[1], entity.end[2] - entity.center[2]];
  const a0 = Math.atan2(rs[0] * v[0] + rs[1] * v[1] + rs[2] * v[2], rs[0] * u[0] + rs[1] * u[1] + rs[2] * u[2]);
  let sweep = Math.atan2(re[0] * v[0] + re[1] * v[1] + re[2] * v[2], re[0] * u[0] + re[1] * u[1] + re[2] * u[2]) - a0;
  while (sweep < 0) sweep += Math.PI * 2;
  if (entity.mid) {
    const rm: Vec3 = [entity.mid[0] - entity.center[0], entity.mid[1] - entity.center[1], entity.mid[2] - entity.center[2]];
    let am = Math.atan2(rm[0] * v[0] + rm[1] * v[1] + rm[2] * v[2], rm[0] * u[0] + rm[1] * u[1] + rm[2] * u[2]) - a0;
    while (am < 0) am += Math.PI * 2;
    if (am > sweep) sweep -= Math.PI * 2;
  }
  for (let i = 0; i <= steps; i += 1) {
    const ang = a0 + (sweep * i) / steps;
    const c = Math.cos(ang) * entity.radius;
    const s = Math.sin(ang) * entity.radius;
    out.push([
      entity.center[0] + u[0] * c + v[0] * s,
      entity.center[1] + u[1] * c + v[1] * s,
      entity.center[2] + u[2] * c + v[2] * s,
    ]);
  }
  return out;
}

export const MeasureOverlay: React.FC<MeasureOverlayProps> = ({ camera, containerRef }) => {
  const active = useMeasureStore((s) => s.active);
  const selections = useMeasureStore((s) => s.selections);
  const hovered = useMeasureStore((s) => s.hovered);
  const result = useMeasureStore((s) => s.result);
  const copyValue = useMeasureStore((s) => s.copyValue);
  return (
    <MeasureOverlayView
      camera={camera}
      containerRef={containerRef}
      active={active}
      selections={selections}
      hovered={hovered}
      result={result}
      copyValue={copyValue}
    />
  );
};

export const MeasureOverlayView: React.FC<MeasureOverlayViewProps> = ({
  camera,
  containerRef,
  active,
  selections,
  hovered,
  result,
  copyValue,
  externalStamp,
  insetTop = 66,
  insetBottom = 115,
}) => {
  const [camStamp, setCamStamp] = useState('');

  useEffect(() => {
    if (!camera || !active || externalStamp !== undefined) return;
    let prev = '';
    const check = (sync: boolean) => {
      const el = containerRef.current;
      const w = el?.clientWidth ?? window.innerWidth;
      const h = el?.clientHeight ?? window.innerHeight;
      const m = camera.matrixWorld.elements;
      const p = camera.projectionMatrix.elements;
      const next = `${w}x${h}:${m[0].toFixed(4)},${m[1].toFixed(4)},${m[2].toFixed(4)},${m[4].toFixed(4)},${m[5].toFixed(4)},${m[6].toFixed(4)},${m[12].toFixed(3)},${m[13].toFixed(3)},${m[14].toFixed(3)}:${p[0].toFixed(5)},${p[5].toFixed(5)}`;
      if (next !== prev) {
        prev = next;
        if (sync) {
          flushSync(() => setCamStamp(next));
        } else {
          setCamStamp(next);
        }
      }
    };
    check(false);
    return subscribeCameraFrame(() => check(true));
  }, [camera, containerRef, active, externalStamp]);

  const projected = useMemo(() => {
    void camStamp;
    void externalStamp;
    if (!active || !camera) return null;
    const el = containerRef.current;
    const width = el?.clientWidth || window.innerWidth || 1280;
    const height = el?.clientHeight || window.innerHeight || 800;

    const proj = (pt: Vec3) => project3(pt, camera, width, height);

    const renderEntityHighlight = (entity: MeasureEntity, color: string, isHover: boolean) => {
      if (entity.kind === 'point') {
        const s = proj(entity.point);
        if (s.behind) return null;
        return { kind: 'point' as const, key: `${isHover ? 'h' : 's'}:${entity.id}`, pt: s, color, isHover };
      }
      if (entity.kind === 'line') {
        const sa = proj(entity.a);
        const sb = proj(entity.b);
        if (sa.behind && sb.behind) return null;
        return {
          kind: 'line' as const,
          key: `${isHover ? 'h' : 's'}:${entity.id}`,
          a: sa,
          b: sb,
          color,
          isHover,
        };
      }
      if (entity.kind === 'circle') {
        const pts3 = circleOverlaySegments(entity);
        const pts2 = pts3.map(proj).filter((p) => !p.behind);
        const ctr = proj(entity.center);
        return {
          kind: 'polyline' as const,
          key: `${isHover ? 'h' : 's'}:${entity.id}`,
          pts: pts2,
          center: ctr.behind ? null : ctr,
          color,
          isHover,
        };
      }
      if (entity.kind === 'curve') {
        const pts2 = entity.points.map(proj).filter((p) => !p.behind);
        return {
          kind: 'polyline' as const,
          key: `${isHover ? 'h' : 's'}:${entity.id}`,
          pts: pts2,
          center: null,
          color,
          isHover,
        };
      }
      // Face
      const segs: { x1: number; y1: number; x2: number; y2: number }[] = [];
      if (entity.boundarySegments) {
        for (const [a, b] of entity.boundarySegments) {
          const sa = proj(a);
          const sb = proj(b);
          if (sa.behind || sb.behind) continue;
          segs.push({ x1: sa.x, y1: sa.y, x2: sb.x, y2: sb.y });
        }
      }
      const ctr = proj(entity.centroid);
      return {
        kind: 'face' as const,
        key: `${isHover ? 'h' : 's'}:${entity.id}`,
        segs,
        center: ctr.behind ? null : ctr,
        color,
        isHover,
      };
    };

    const highlights: NonNullable<ReturnType<typeof renderEntityHighlight>>[] = [];
    if (selections[0]) {
      const h = renderEntityHighlight(selections[0], PICK_COLOR_1, false);
      if (h) highlights.push(h);
    }
    if (selections[1]) {
      const h = renderEntityHighlight(selections[1], PICK_COLOR_2, false);
      if (h) highlights.push(h);
    }
    if (hovered && !selections.some((s) => s.id === hovered.id)) {
      const h = renderEntityHighlight(hovered, HOVER_COLOR, true);
      if (h) highlights.push(h);
    }

    const visualsOut: Array<{
      extLines: { x1: number; y1: number; x2: number; y2: number }[];
      dimLines: { x1: number; y1: number; x2: number; y2: number }[];
      arcPts: Pt2[];
      arrows: { tipX: number; tipY: number; backX: number; backY: number }[];
      dots: Pt2[];
      badge: { x: number; y: number; text: string; copyValue: string } | null;
      secondary?: { x1: number; y1: number; x2: number; y2: number; mid: Pt2; label: string };
    }> = [];

    const isSingleLine = result?.mode === 'single' && selections[0]?.kind === 'line';

    for (const vis of result?.visuals ?? ([] as MeasureOverlayVisual[])) {
      const extLines: { x1: number; y1: number; x2: number; y2: number }[] = [];
      const dimLines: { x1: number; y1: number; x2: number; y2: number }[] = [];
      const arrows: { tipX: number; tipY: number; backX: number; backY: number }[] = [];
      const dots: Pt2[] = [];
      let arcPts: Pt2[] = [];
      let badge: { x: number; y: number; text: string; copyValue: string } | null = null;
      let secondary: { x1: number; y1: number; x2: number; y2: number; mid: Pt2; label: string } | undefined;

      if (vis.kind === 'angular' && vis.arc) {
        const sCenter = proj(vis.arc.center);
        const sArc = vis.arc.points.map(proj).filter((p) => !p.behind);
        arcPts = sArc;
        if (sArc.length >= 2) {
          const pStart = sArc[0];
          const pNext = sArc[1];
          const lStart = Math.hypot(pNext.x - pStart.x, pNext.y - pStart.y) || 1;
          arrows.push({
            tipX: pStart.x,
            tipY: pStart.y,
            backX: (pNext.x - pStart.x) / lStart,
            backY: (pNext.y - pStart.y) / lStart,
          });
          const pEnd = sArc[sArc.length - 1];
          const pPrev = sArc[sArc.length - 2];
          const lEnd = Math.hypot(pPrev.x - pEnd.x, pPrev.y - pEnd.y) || 1;
          arrows.push({
            tipX: pEnd.x,
            tipY: pEnd.y,
            backX: (pPrev.x - pEnd.x) / lEnd,
            backY: (pPrev.y - pEnd.y) / lEnd,
          });

          if (vis.arc.startAnchor) {
            const sA = proj(vis.arc.startAnchor);
            if (!sA.behind) {
              const ext = makeExtSeg(sA, pStart);
              if (ext) extLines.push(ext);
              dots.push(sA);
            }
          }
          if (vis.arc.endAnchor) {
            const sB = proj(vis.arc.endAnchor);
            if (!sB.behind) {
              const ext = makeExtSeg(sB, pEnd);
              if (ext) extLines.push(ext);
              dots.push(sB);
            }
          }
        }
        const sText = proj(vis.textAnchor);
        if (!sText.behind) {
          let bx = sText.x;
          let by = sText.y;
          // Nudge degree badge slightly radially outward from vertex so it never overlaps the curved arrow
          if (!sCenter.behind) {
            const rx = bx - sCenter.x;
            const ry = by - sCenter.y;
            const rl = Math.hypot(rx, ry);
            if (rl > 4) {
              bx += (rx / rl) * 18;
              by += (ry / rl) * 18;
            }
          }
          badge = {
            x: Math.max(48, Math.min(width - 48, bx)),
            y: Math.max(insetTop, Math.min(height - insetBottom, by)),
            text: vis.primaryLabel,
            copyValue: result!.primaryCopyValue,
          };
        }
        if (vis.secondaryCallout) {
          const s1 = proj(vis.secondaryCallout.p1);
          const s2 = proj(vis.secondaryCallout.p2);
          if (!s1.behind && !s2.behind) {
            secondary = {
              x1: s1.x,
              y1: s1.y,
              x2: s2.x,
              y2: s2.y,
              mid: { x: (s1.x + s2.x) * 0.5, y: (s1.y + s2.y) * 0.5 },
              label: vis.secondaryCallout.label,
            };
          }
        }
      } else if (vis.kind === 'point' || vis.kind === 'face') {
        const sT = proj(vis.textAnchor);
        if (!sT.behind) {
          dots.push(sT);
          const bx = Math.max(56, Math.min(width - 56, sT.x));
          const by = Math.max(insetTop, Math.min(height - insetBottom, sT.y - 24));
          extLines.push({ x1: sT.x, y1: sT.y - 4, x2: bx, y2: by + 10 });
          badge = {
            x: bx,
            y: by,
            text: vis.primaryLabel,
            copyValue: result!.primaryCopyValue,
          };
        }
      } else {
        // linear / radial / diameter
        const sp1 = proj(vis.dimP1 ?? vis.p1);
        const sp2 = proj(vis.dimP2 ?? vis.p2);
        const sa1 = proj(vis.anchor1 ?? vis.p1);
        const sa2 = proj(vis.anchor2 ?? vis.p2);
        const sText = proj(vis.textAnchor);

        if (!sp1.behind && !sp2.behind) {
          let d1: Pt2 = { x: sp1.x, y: sp1.y };
          let d2: Pt2 = { x: sp2.x, y: sp2.y };

          // Offset single-line dimension slightly off the line in screen space for clean CAD readability
          if (isSingleLine && vis.kind === 'linear') {
            const dx = d2.x - d1.x;
            const dy = d2.y - d1.y;
            const len = Math.hypot(dx, dy) || 1;
            let nx = -dy / len;
            let ny = dx / len;
            // Prefer upper-right offset
            if (ny > 0.35 || (Math.abs(ny) <= 0.35 && nx < 0)) {
              nx = -nx;
              ny = -ny;
            }
            const off = 22;
            d1 = { x: sp1.x + nx * off, y: sp1.y + ny * off };
            d2 = { x: sp2.x + nx * off, y: sp2.y + ny * off };
            const e1 = makeExtSeg(sp1, d1);
            const e2 = makeExtSeg(sp2, d2);
            if (e1) extLines.push(e1);
            if (e2) extLines.push(e2);
          } else {
            if (!sa1.behind) {
              const e1 = makeExtSeg(sa1, d1);
              if (e1) extLines.push(e1);
              dots.push(sa1);
            }
            if (!sa2.behind) {
              const e2 = makeExtSeg(sa2, d2);
              if (e2) extLines.push(e2);
              dots.push(sa2);
            }
          }

          const dx = d2.x - d1.x;
          const dy = d2.y - d1.y;
          const dist = Math.hypot(dx, dy);
          if (dist >= 2) {
            const ux = dx / dist;
            const uy = dy / dist;
            if (vis.kind === 'radial') {
              dimLines.push({ x1: d1.x, y1: d1.y, x2: d2.x, y2: d2.y });
              arrows.push({ tipX: d2.x, tipY: d2.y, backX: -ux, backY: -uy });
              dots.push(d1);
            } else if (dist >= 22) {
              dimLines.push({ x1: d1.x, y1: d1.y, x2: d2.x, y2: d2.y });
              arrows.push({ tipX: d1.x, tipY: d1.y, backX: ux, backY: uy });
              arrows.push({ tipX: d2.x, tipY: d2.y, backX: -ux, backY: -uy });
            } else {
              // Outward arrowheads for tight spaces
              dimLines.push({
                x1: d1.x - ux * 16,
                y1: d1.y - uy * 16,
                x2: d2.x + ux * 16,
                y2: d2.y + uy * 16,
              });
              arrows.push({ tipX: d1.x, tipY: d1.y, backX: -ux, backY: -uy });
              arrows.push({ tipX: d2.x, tipY: d2.y, backX: ux, backY: uy });
            }
          }

          const midScreen = { x: (d1.x + d2.x) * 0.5, y: (d1.y + d2.y) * 0.5 };
          const baseBadge = isSingleLine ? midScreen : sText.behind ? midScreen : { x: sText.x, y: sText.y };
          // Offset badge slightly off dimension line when very short so it doesn't cover the arrowheads
          const badgeOffsetY = dist < 44 ? -20 : 0;
          badge = {
            x: Math.max(48, Math.min(width - 48, baseBadge.x)),
            y: Math.max(insetTop, Math.min(height - insetBottom, baseBadge.y + badgeOffsetY)),
            text: vis.primaryLabel,
            copyValue: result!.primaryCopyValue,
          };
        }
      }

      visualsOut.push({ extLines, dimLines, arcPts, arrows, dots, badge, secondary });
    }

    return { highlights, visualsOut, width, height };
  }, [active, camera, containerRef, camStamp, externalStamp, selections, hovered, result, insetTop, insetBottom]);

  if (!active || !projected) return null;

  return (
    <div
      data-testid="measure-overlay"
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 60,
        overflow: 'hidden',
      }}
    >
      <svg
        width={projected.width}
        height={projected.height}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          overflow: 'visible',
        }}
      >
        {/* Entity selection & hover highlights (visible even through solids) */}
        {projected.highlights.map((h) => {
          if (h.kind === 'point') {
            return (
              <g key={h.key}>
                <circle
                  cx={h.pt.x}
                  cy={h.pt.y}
                  r={h.isHover ? 6.5 : 5.5}
                  fill={h.color}
                  fillOpacity={h.isHover ? 0.25 : 0.9}
                  stroke="#0b1220"
                  strokeWidth={1.6}
                />
                {!h.isHover && (
                  <circle
                    cx={h.pt.x}
                    cy={h.pt.y}
                    r={9}
                    fill="none"
                    stroke={h.color}
                    strokeWidth={1.5}
                    strokeOpacity={0.65}
                  />
                )}
              </g>
            );
          }
          if (h.kind === 'line') {
            return (
              <g key={h.key}>
                <line
                  x1={h.a.x}
                  y1={h.a.y}
                  x2={h.b.x}
                  y2={h.b.y}
                  stroke={h.color}
                  strokeWidth={h.isHover ? 2.5 : 3}
                  strokeOpacity={h.isHover ? 0.75 : 0.9}
                  strokeDasharray={h.isHover ? '5,3' : undefined}
                  strokeLinecap="round"
                />
                {!h.isHover && (
                  <>
                    <circle cx={h.a.x} cy={h.a.y} r={3.2} fill={h.color} />
                    <circle cx={h.b.x} cy={h.b.y} r={3.2} fill={h.color} />
                  </>
                )}
              </g>
            );
          }
          if (h.kind === 'polyline') {
            return (
              <g key={h.key}>
                {h.pts.length >= 2 && (
                  <polyline
                    fill="none"
                    stroke={h.color}
                    strokeWidth={h.isHover ? 2.5 : 3}
                    strokeOpacity={h.isHover ? 0.75 : 0.9}
                    strokeDasharray={h.isHover ? '5,3' : undefined}
                    points={h.pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
                  />
                )}
                {h.center && (
                  <g>
                    <line
                      x1={h.center.x - 5}
                      y1={h.center.y}
                      x2={h.center.x + 5}
                      y2={h.center.y}
                      stroke={h.color}
                      strokeWidth={1.5}
                    />
                    <line
                      x1={h.center.x}
                      y1={h.center.y - 5}
                      x2={h.center.x}
                      y2={h.center.y + 5}
                      stroke={h.color}
                      strokeWidth={1.5}
                    />
                  </g>
                )}
              </g>
            );
          }
          // Face outline
          return (
            <g key={h.key}>
              {h.segs.map((s, idx) => (
                <line
                  key={idx}
                  x1={s.x1}
                  y1={s.y1}
                  x2={s.x2}
                  y2={s.y2}
                  stroke={h.color}
                  strokeWidth={h.isHover ? 1.5 : 2}
                  strokeOpacity={h.isHover ? 0.45 : 0.6}
                  strokeDasharray={h.isHover ? '4,3' : undefined}
                />
              ))}
              {h.center && !h.isHover && (
                <circle
                  cx={h.center.x}
                  cy={h.center.y}
                  r={4}
                  fill={h.color}
                  stroke="#0b1220"
                  strokeWidth={1.3}
                />
              )}
            </g>
          );
        })}

        {/* Dimension lines, extension lines, curved angle arrows */}
        {projected.visualsOut.map((vis, idx) => (
          <g key={`vis:${idx}`}>
            {vis.extLines.map((seg, i) => (
              <g key={`ext:${i}`}>
                <line
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke="#0b1220"
                  strokeWidth={3.2}
                  strokeOpacity={0.5}
                />
                <line
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke={PICK_COLOR_1}
                  strokeWidth={1.4}
                  strokeOpacity={0.85}
                />
              </g>
            ))}

            {vis.dimLines.map((seg, i) => (
              <g key={`dim:${i}`}>
                <line
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke="#0b1220"
                  strokeWidth={4}
                  strokeOpacity={0.55}
                />
                <line
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke="#ffffff"
                  strokeWidth={1.9}
                />
              </g>
            ))}

            {vis.arcPts.length >= 2 && (
              <g>
                <polyline
                  fill="none"
                  stroke="#0b1220"
                  strokeWidth={4.4}
                  strokeOpacity={0.55}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={vis.arcPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
                />
                <polyline
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth={2.1}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={vis.arcPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
                />
              </g>
            )}

            {vis.arrows.map((ar, i) => (
              <g key={`arr:${i}`}>
                <polygon
                  points={arrowPolygon(ar.tipX, ar.tipY, ar.backX, ar.backY, 9.5, 3.6)}
                  fill="#0b1220"
                  fillOpacity={0.6}
                />
                <polygon
                  points={arrowPolygon(ar.tipX, ar.tipY, ar.backX, ar.backY, 8.5, 3.0)}
                  fill="#ffffff"
                />
              </g>
            ))}

            {vis.dots.map((d, i) => (
              <circle
                key={`dot:${i}`}
                cx={d.x}
                cy={d.y}
                r={3.2}
                fill={PICK_COLOR_1}
                stroke="#0b1220"
                strokeWidth={1.2}
              />
            ))}

            {vis.secondary && (
              <line
                x1={vis.secondary.x1}
                y1={vis.secondary.y1}
                x2={vis.secondary.x2}
                y2={vis.secondary.y2}
                stroke={PICK_COLOR_2}
                strokeWidth={1.6}
                strokeDasharray="4,3"
              />
            )}
          </g>
        ))}
      </svg>

      {/* Always-visible floating dimension readout badges */}
      {projected.visualsOut.map((vis, idx) => (
        <React.Fragment key={`badges:${idx}`}>
          {vis.badge && (
            <button
              type="button"
              data-testid="measure-readout-badge"
              title="Click to copy value"
              onContextMenu={(e) => e.preventDefault()}
              onWheel={(e) => {
                const canvas = containerRef.current?.querySelector('canvas');
                if (!canvas) return;
                e.preventDefault();
                e.stopPropagation();
                canvas.dispatchEvent(
                  new WheelEvent('wheel', {
                    deltaX: e.deltaX,
                    deltaY: e.deltaY,
                    deltaZ: e.deltaZ,
                    deltaMode: e.deltaMode,
                    clientX: e.clientX,
                    clientY: e.clientY,
                    ctrlKey: e.ctrlKey,
                    shiftKey: e.shiftKey,
                    altKey: e.altKey,
                    metaKey: e.metaKey,
                    bubbles: true,
                    cancelable: true,
                  }),
                );
              }}
              onPointerDown={(e) => {
                if (e.button !== 0 || e.shiftKey || e.pointerType === 'touch') {
                  const canvas = containerRef.current?.querySelector('canvas');
                  if (canvas) {
                    e.preventDefault();
                    e.stopPropagation();
                    canvas.dispatchEvent(
                      new PointerEvent('pointerdown', {
                        pointerId: e.pointerId,
                        pointerType: e.pointerType,
                        isPrimary: e.isPrimary,
                        button: e.button,
                        buttons: e.buttons,
                        clientX: e.clientX,
                        clientY: e.clientY,
                        ctrlKey: e.ctrlKey,
                        shiftKey: e.shiftKey,
                        altKey: e.altKey,
                        metaKey: e.metaKey,
                        bubbles: true,
                        cancelable: true,
                      }),
                    );
                  }
                  return;
                }
                e.stopPropagation();
              }}
              onClick={(e) => {
                if (e.button !== 0 || e.shiftKey) return;
                e.stopPropagation();
                copyValue(vis.badge!.copyValue, result?.summaryTitle);
              }}
              style={{
                position: 'absolute',
                left: vis.badge.x,
                top: vis.badge.y,
                transform: 'translate(-50%, -50%)',
                pointerEvents: 'auto',
                cursor: 'pointer',
                padding: '4px 9px',
                borderRadius: 7,
                background: cssVar('surface-solid'),
                border: `1.5px solid ${cssVar('palette-analysis')}`,
                color: cssVar('text'),
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 12.5,
                fontWeight: 600,
                boxShadow: '0 4px 14px rgba(0,0,0,0.45)',
                whiteSpace: 'nowrap',
                userSelect: 'none',
              }}
            >
              {vis.badge.text}
            </button>
          )}
          {vis.secondary && (
            <div
              style={{
                position: 'absolute',
                left: vis.secondary.mid.x,
                top: vis.secondary.mid.y - 14,
                transform: 'translate(-50%, -50%)',
                pointerEvents: 'none',
                padding: '2px 6px',
                borderRadius: 5,
                background: cssVar('surface-solid'),
                border: `1px solid ${PICK_COLOR_2}`,
                color: PICK_COLOR_2,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 11,
                fontWeight: 600,
                whiteSpace: 'nowrap',
              }}
            >
              Gap {vis.secondary.label}
            </div>
          )}
        </React.Fragment>
      ))}
    </div>
  );
};
