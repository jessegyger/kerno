import React, { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import * as THREE from 'three';
import { subscribeCameraFrame } from './camera';
import type { ChamferSwapBadgeAnchor } from './chamferMesh';

interface Props {
  camera: THREE.Camera | null;
  containerRef: React.RefObject<HTMLDivElement | null>;
  badges: ChamferSwapBadgeAnchor[];
  active: boolean;
  onSwap: (index: number) => void;
}

interface ScreenBadge {
  index: number;
  x: number;
  y: number;
  swapped: boolean;
}

export const SolidChamferSwapBadges: React.FC<Props> = ({
  camera,
  containerRef,
  badges,
  active,
  onSwap,
}) => {
  const [camTick, setCamTick] = useState(0);

  useEffect(() => {
    if (!active || !camera || badges.length === 0) return;
    let prev = '';
    const check = (sync: boolean) => {
      const el = containerRef.current;
      const w = el?.clientWidth ?? window.innerWidth;
      const h = el?.clientHeight ?? window.innerHeight;
      const m = camera.matrixWorld.elements;
      const p = camera.projectionMatrix.elements;
      const key = `${w}x${h}:${m[0].toFixed(4)},${m[4].toFixed(4)},${m[12].toFixed(3)},${m[13].toFixed(3)},${m[14].toFixed(3)}:${p[0].toFixed(5)}`;
      if (key !== prev) {
        prev = key;
        if (sync) {
          flushSync(() => setCamTick((t) => t + 1));
        } else {
          setCamTick((t) => t + 1);
        }
      }
    };
    check(false);
    return subscribeCameraFrame(() => check(true));
  }, [active, camera, containerRef, badges.length]);

  if (!active || !camera || badges.length === 0) return null;
  const container = containerRef.current;
  if (!container) return null;
  const width = container.clientWidth;
  const height = container.clientHeight;
  if (width < 1 || height < 1) return null;

  void camTick;
  const v = new THREE.Vector3();
  const screenBadges: ScreenBadge[] = [];
  for (const b of badges) {
    v.set(b.worldPos[0], b.worldPos[1], b.worldPos[2]).project(camera);
    if (v.z < -1 || v.z > 1) continue;
    const x = (v.x * 0.5 + 0.5) * width;
    const y = (-v.y * 0.5 + 0.5) * height;
    screenBadges.push({
      index: b.index,
      x,
      y: y - 22,
      swapped: b.swapped,
    });
  }

  return (
    <div
      aria-hidden={false}
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 25,
      }}
    >
      {screenBadges.map((b) => (
        <button
          key={`solid-chamfer-swap:${b.index}`}
          type="button"
          data-testid={`solid-chamfer-swap-${b.index}`}
          aria-label={`Swap chamfer edge ${b.index + 1}`}
          title="Swap D1 / D2 for this edge"
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
          }}
          onMouseDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
          }}
          onClick={(e) => {
            e.stopPropagation();
            e.currentTarget.blur();
            onSwap(b.index);
          }}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            transform: `translate3d(${b.x}px, ${b.y}px, 0) translate(-50%, -50%)`,
            willChange: 'transform',
            width: 20,
            height: 20,
            padding: 0,
            borderRadius: 999,
            border: '1px solid rgba(34, 197, 94, 0.85)',
            background: 'rgba(15, 23, 20, 0.9)',
            color: '#4ade80',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            pointerEvents: 'auto',
            outline: 'none',
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.45)',
          }}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 5.5h10M10.5 3 13 5.5 10.5 8" />
            <path d="M13 10.5H3M5.5 8 3 10.5 5.5 13" />
          </svg>
        </button>
      ))}
    </div>
  );
};
