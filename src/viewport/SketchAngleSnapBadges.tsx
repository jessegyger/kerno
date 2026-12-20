/**
 * Live purple parallel/perpendicular inference glyphs drawn floating beside the active draft
 * segment and its referenced sketch/host line. Positions are updated directly on the DOM
 * inside `subscribeCameraFrame` so panning or orbiting stays locked to the WebGL frame with
 * zero React re-render lag.
 */
import React, { useEffect, useLayoutEffect, useRef } from 'react';
import * as THREE from 'three';
import { ConstraintIcon } from '../sketch/constraintIcons';
import type { Pt } from '../sketch/store';
import { cssVar } from '../ui/theme';
import { subscribeCameraFrame } from './camera';

export interface SnapTargetLike {
  kind: string;
  a?: Pt;
  b?: Pt;
}

export interface SketchAngleSnapBadgesProps {
  kind: 'parallel' | 'perpendicular';
  fromPt: Pt;
  cursor: Pt;
  snapTargets: readonly SnapTargetLike[];
  camera: THREE.Camera;
  domElement: HTMLElement;
}

const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpMid = new THREE.Vector3();
const GLYPH_OFFSET_PX = 14;

function projectPt(
  pt: Pt,
  out: THREE.Vector3,
  camera: THREE.Camera,
  width: number,
  height: number,
): { x: number; y: number; behind: boolean } {
  out.set(pt[0], pt[1], pt[2]).project(camera);
  return {
    x: (out.x * 0.5 + 0.5) * width,
    y: (-out.y * 0.5 + 0.5) * height,
    behind: out.z > 1,
  };
}

function positionGlyphBesideSegment(
  el: HTMLDivElement | null,
  a: Pt | null,
  b: Pt | null,
  camera: THREE.Camera,
  width: number,
  height: number,
) {
  if (!el) return;
  if (!a || !b || width <= 0 || height <= 0) {
    el.style.display = 'none';
    return;
  }
  const midWorld: Pt = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
  const mid = projectPt(midWorld, tmpMid, camera, width, height);
  if (mid.behind) {
    el.style.display = 'none';
    return;
  }
  const pa = projectPt(a, tmpA, camera, width, height);
  const pb = projectPt(b, tmpB, camera, width, height);
  const dx = pb.x - pa.x;
  const dy = pb.y - pa.y;
  const len = Math.hypot(dx, dy);
  let nx = 0;
  let ny = -1;
  if (len > 1e-2) {
    nx = -dy / len;
    ny = dx / len;
    // Keep the glyph on the upper (or right, for vertical lines) side of the line.
    if (ny > 0.1 || (Math.abs(ny) <= 0.1 && nx < 0)) {
      nx = -nx;
      ny = -ny;
    }
  }
  const x = mid.x + nx * GLYPH_OFFSET_PX;
  const y = mid.y + ny * GLYPH_OFFSET_PX;
  el.style.display = 'inline-flex';
  el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) translate(-50%, -50%)`;
}

export const SketchAngleSnapBadges: React.FC<SketchAngleSnapBadgesProps> = (props) => {
  const { kind } = props;
  const draftElRef = useRef<HTMLDivElement | null>(null);
  const refElRef = useRef<HTMLDivElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const syncPositions = () => {
    const { fromPt, cursor, snapTargets, camera, domElement } = propsRef.current;
    const width = domElement.clientWidth;
    const height = domElement.clientHeight;
    const refLine = snapTargets.find((t) => t.kind === 'line' && t.a && t.b);
    positionGlyphBesideSegment(draftElRef.current, fromPt, cursor, camera, width, height);
    positionGlyphBesideSegment(
      refElRef.current,
      refLine?.a ?? null,
      refLine?.b ?? null,
      camera,
      width,
      height,
    );
  };

  useLayoutEffect(() => {
    syncPositions();
  });

  useEffect(() => {
    return subscribeCameraFrame(syncPositions);
  }, []);

  const floatingGlyphStyle: React.CSSProperties = {
    position: 'absolute',
    left: 0,
    top: 0,
    display: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    border: 'none',
    borderRadius: 0,
    boxShadow: 'none',
    color: cssVar('palette-constraints'),
    willChange: 'transform',
  };

  return (
    <div
      aria-hidden="true"
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 12 }}
    >
      <div ref={draftElRef} style={floatingGlyphStyle}>
        <ConstraintIcon kind={kind} size={15} />
      </div>
      <div ref={refElRef} style={floatingGlyphStyle}>
        <ConstraintIcon kind={kind} size={15} />
      </div>
    </div>
  );
};
