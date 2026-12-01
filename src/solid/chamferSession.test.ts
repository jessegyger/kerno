import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { createEmptyNameTable } from '../core/naming/names';
import { useKernelStore } from '../kernel/client';
import { setCommitProbe } from '../kernel/commitGate';
import { curvesOf, useSelectionStore } from '../session/selection';
import { chamferEdgeRef } from './chamfer';
import { chamferGesture } from './chamferGesture';
import { useChamferStore } from './chamferSession';
import './chamferTool';
import { bindDraggedInput } from '../ui/dragInput';
import type { ToolGestureHost } from '../sketch/gesture';
import type { ExtrudeArrow } from '../viewport/loopFill';

function dummyEdge(name = 'E{box.cap.end | box.side.front}') {
  return chamferEdgeRef('body_main', name, {
    entity: 'edge',
    geomType: 'line',
    frame: [0, 0, 0],
    centroid: [10, 20, 20],
    size: 20,
    bbox: [0, 20, 20, 20, 20, 20],
    neighborNames: [],
  });
}

function makeArrow(side: 1 | 2, origin: THREE.Vector3, dir: THREE.Vector3): ExtrudeArrow {
  const unit = dir.clone().normalize();
  const root = new THREE.Group();
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(4, 4, 4),
    new THREE.MeshBasicMaterial(),
  );
  mesh.position.copy(origin).addScaledVector(unit, 5);
  root.add(mesh);
  root.updateMatrixWorld(true);
  return {
    root,
    plane: 'xy',
    origin: origin.clone(),
    direction: unit,
    normal: new THREE.Vector3(0, 0, 1),
    travel: 0,
    a: origin.clone(),
    b: origin.clone().addScaledVector(unit, 10),
    side,
    convex: true,
  };
}

describe('chamferSession and chamferGesture', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useChamferStore.getState().close();
    useKernelStore.setState({
      solids: [],
      previewSolids: null,
      previewError: null,
      previewCommitHeld: false,
    });
  });

  it('opens, switches between equal and twoDistance, swaps, and commits solid.chamfer', () => {
    const store = useChamferStore.getState();
    store.open();
    expect(useChamferStore.getState().active).toBe(true);
    expect(useChamferStore.getState().mode).toBe('equal');

    const e1 = dummyEdge('E{a | b}');
    const e2 = dummyEdge('E{a | c}');
    useChamferStore.getState().toggleEdgeChain([e1, e2]);
    expect(useChamferStore.getState().edges).toHaveLength(2);
    expect(useChamferStore.getState().swapped).toEqual([false, false]);

    useChamferStore.getState().setDistance1('3', 'type');
    useChamferStore.getState().setMode('twoDistance');
    expect(useChamferStore.getState().distance2).toBe('3');
    useChamferStore.getState().setDistance2('6', 'type');
    useChamferStore.getState().swapDistances();
    expect(useChamferStore.getState().distance1).toBe('6');
    expect(useChamferStore.getState().distance2).toBe('3');

    useChamferStore.getState().toggleEdgeSwap(1);
    expect(useChamferStore.getState().swapped).toEqual([false, true]);

    useChamferStore.getState().commit();
    const feats = useDocumentStore.getState().document.features;
    expect(feats).toHaveLength(1);
    expect(feats[0].type).toBe('solid.chamfer');
    expect(feats[0].params.mode).toBe('twoDistance');
    expect(feats[0].params.distance1).toEqual({ expr: '6mm', unit: 'length' });
    expect(feats[0].params.distance2).toEqual({ expr: '3mm', unit: 'length' });
    expect(feats[0].params.swapped).toEqual([false, true]);
  });

  it('persists swap changes when editing an existing chamfer (swap and unswap)', () => {
    const e1 = dummyEdge('E{a | b}');
    useDocumentStore.getState().dispatch({
      type: 'solid.chamfer',
      version: 1,
      params: {
        id: 'ch_edit',
        mode: 'twoDistance',
        distance1: '2mm',
        distance2: '6mm',
        swapped: [true],
        edges: [e1],
      },
      meta: { source: 'test' },
    });

    const feat = useDocumentStore.getState().document.features[0];
    useChamferStore.getState().edit(feat);
    expect(useChamferStore.getState().swapped).toEqual([true]);

    // Unswap the edge and commit -> swapped must be cleared from params, not preserved as [true]
    useChamferStore.getState().toggleEdgeSwap(0);
    expect(useChamferStore.getState().swapped).toEqual([false]);
    useChamferStore.getState().swapDistances();
    expect(useChamferStore.getState().distance1).toBe('6mm');
    expect(useChamferStore.getState().distance2).toBe('2mm');
    expect(useChamferStore.getState().d1Typed).toBe(true);
    useChamferStore.getState().commit();

    const updated = useDocumentStore.getState().document.features[0];
    expect(updated.params.distance1).toEqual({ expr: '6mm', unit: 'length' });
    expect(updated.params.distance2).toEqual({ expr: '2mm', unit: 'length' });
    expect(updated.params.swapped).toBeUndefined();
  });

  it('drags chamfer arrows 1 and 2 and focuses matching HUD inputs', () => {
    useChamferStore.getState().open();
    useChamferStore.getState().setMode('twoDistance');
    useChamferStore.getState().toggleEdge(dummyEdge());

    const d1Field = { focus: vi.fn(), select: vi.fn() };
    const d2Field = { focus: vi.fn(), select: vi.fn() };
    const u1 = bindDraggedInput('chamfer-d1', () => d1Field);
    const u2 = bindDraggedInput('chamfer-d2', () => d2Field);

    try {
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
      camera.position.set(0, -50, 50);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();

      const a1 = makeArrow(1, new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0));
      const a2 = makeArrow(2, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0));

      const raycaster = new THREE.Raycaster();
      // Point ray straight at a2's mesh center (0, 5, 0)
      raycaster.ray.set(new THREE.Vector3(0, 5, 20), new THREE.Vector3(0, 0, -1));

      const host: ToolGestureHost = {
        raycaster,
        camera,
        pickHeight: 600,
        viewWidth: 800,
        viewHeight: 600,
        arrows: [],
        chamferArrows: [a1, a2],
        markArrow: vi.fn(),
        setCursor: vi.fn(),
        cursor: () => '',
        loops: [],
        selectedLoopKeys: [],
        solids: [],
        solidGroup: new THREE.Group(),
        rememberFace: vi.fn(),
        poseArrow: vi.fn(),
        nameTable: createEmptyNameTable(),
      } as unknown as ToolGestureHost;

      const claimed = chamferGesture.claimPointerDown!(
        { clientX: 400, clientY: 300, shiftKey: false, ctrlKey: false, metaKey: false },
        host,
      );
      expect(claimed).toBe(true);
      expect(d2Field.focus).toHaveBeenCalled();
      expect(d2Field.select).toHaveBeenCalled();

      // Drag along +Y by 4mm
      raycaster.ray.set(new THREE.Vector3(0, 9, 20), new THREE.Vector3(0, 0, -1));
      chamferGesture.claimPointerMove!(
        { clientX: 400, clientY: 260, shiftKey: false, ctrlKey: false, metaKey: false },
        host,
      );
      expect(Number(useChamferStore.getState().distance2)).toBeCloseTo(4, 1);

      chamferGesture.pointerUp!(
        { clientX: 400, clientY: 260, shiftKey: false, ctrlKey: false, metaKey: false },
        host,
      );
    } finally {
      u1();
      u2();
    }
  });

  it('stays open with selected edges and distances intact when commit fails, allowing adjustment and retry', async () => {
    let fail = true;
    setCommitProbe(async (doc) => ({
      features: doc.features.map((f) => ({
        id: f.id,
        status: fail ? 'error' : 'ok',
        statusMessage: fail ? 'Chamfer distance too large.' : undefined,
      })),
    }));
    try {
      const e = dummyEdge('E{box.top | box.front}');
      useChamferStore.getState().open();
      useChamferStore.getState().setMode('twoDistance');
      useChamferStore.getState().setDistance1('12', 'type');
      useChamferStore.getState().setDistance2('8', 'type');
      useChamferStore.getState().toggleEdge(e);

      useChamferStore.getState().commit();
      await new Promise((r) => setTimeout(r, 0));

      const afterErr = useChamferStore.getState();
      expect(afterErr.active).toBe(true);
      expect(afterErr.error).toBe('Chamfer distance too large.');
      expect(afterErr.mode).toBe('twoDistance');
      expect(afterErr.distance1).toBe('12');
      expect(afterErr.distance2).toBe('8');
      expect(afterErr.edges).toHaveLength(1);
      expect(curvesOf(useSelectionStore.getState().items)).toHaveLength(1);
      expect(useDocumentStore.getState().document.features).toHaveLength(0);

      // Adjust distance1 and retry — clears error and succeeds
      fail = false;
      useChamferStore.getState().setDistance1('2', 'type');
      expect(useChamferStore.getState().error).toBeNull();
      expect(useKernelStore.getState().commitError).toBeNull();

      useChamferStore.getState().commit();
      await new Promise((r) => setTimeout(r, 0));

      expect(useChamferStore.getState().active).toBe(false);
      expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.chamfer')).toBe(true);
    } finally {
      setCommitProbe(null);
    }
  });
});

