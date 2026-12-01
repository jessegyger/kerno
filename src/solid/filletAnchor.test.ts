import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createEmptyNameTable } from '../core/naming/names';
import { useKernelStore } from '../kernel/client';
import { useSelectionStore } from '../session/selection';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';
import type { TessellatedSolid } from '../kernel/adapter';
import { filletGesture } from './filletGesture';
import { useFilletStore } from './filletSession';
import './fillet';
import './filletTool';

function circleWire(radius: number, y: number, steps = 36): Float32Array {
  const pts = new Float32Array((steps + 1) * 3);
  for (let i = 0; i <= steps; i += 1) {
    const a = (i / steps) * Math.PI * 2;
    pts[i * 3] = Math.cos(a) * radius;
    pts[i * 3 + 1] = y;
    pts[i * 3 + 2] = Math.sin(a) * radius;
  }
  return pts;
}

function solidWithCircle(): TessellatedSolid {
  const edgeName = 'E{a | b}';
  const nameTable = createEmptyNameTable();
  nameTable.edges.set(edgeName, {
    name: edgeName,
    signature: {
      entity: 'edge',
      geomType: 'circle',
      frame: [0, 0, 0],
      centroid: [0, 5, 0],
      size: 20,
      bbox: [-10, 5, -10, 10, 5, 10],
      neighborNames: [],
    },
  });
  return {
    bodyId: 'body1',
    volume: 1,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable,
    faces: [],
    edges: [{ edgeName, points: circleWire(10, 5) }],
  };
}

describe('fillet arrow anchor', () => {
  beforeEach(() => {
    useFilletStore.getState().close();
    useSelectionStore.getState().clear();
    useKernelStore.setState({ solids: [solidWithCircle()] });
  });

  it('parks the arrow at the stored click point when F opens on a selected circle', () => {
    const pick: [number, number, number] = [10, 5, 0];
    useSelectionStore.getState().clickCurve(
      { kind: 'edge', bodyId: 'body1', edgeName: 'E{a | b}' },
      false,
      undefined,
      pick,
    );
    useFilletStore.getState().open();
    const anchor = useFilletStore.getState().anchor;
    expect(anchor).toBeTruthy();
    expect(anchor![0]).toBeCloseTo(10, 1);
    expect(anchor![1]).toBeCloseTo(5, 1);
    expect(anchor![2]).toBeCloseTo(0, 1);
  });

  it('uses the cursor point from edgeAt when clicking inside the fillet tool', () => {
    useFilletStore.getState().open();
    const pointer: ToolPointer = { clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false };
    const host = {
      edgeAt: () => ({ bodyId: 'body1', edgeName: 'E{a | b}', point: [0, 5, 10] as [number, number, number] }),
      solids: useKernelStore.getState().solids,
      raycaster: new THREE.Raycaster(),
      camera: new THREE.PerspectiveCamera(),
      pickHeight: 800,
      viewWidth: 800,
      viewHeight: 800,
      arrows: [],
      markArrow: () => undefined,
      setCursor: () => undefined,
      cursor: () => '',
      loops: [],
      selectedLoopKeys: [],
      solidGroup: new THREE.Group(),
      rememberFace: () => undefined,
    } as unknown as ToolGestureHost;
    filletGesture.fallbackPointerDown?.(pointer, host);
    expect(useFilletStore.getState().anchor).toEqual([0, 5, 10]);
  });
});
