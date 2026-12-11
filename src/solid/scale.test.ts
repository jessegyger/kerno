import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { createNewDocument } from '../core/document/types';
import { globalCommandRegistry } from '../core/commands/registry';
import { useKernelStore } from '../kernel/client';
import '../sketch/commands';
import '../solid/extrudeEval';
import '../solid/scaleEval';
import '../solid/scaleTool';
import type { ToolGestureHost } from '../sketch/gesture';
import { scaleGesture } from './scaleGesture';
import { computeScaleArrowSpecs, resolveScaleFactors, useScaleStore } from './scaleSession';

function runCmd(doc: ReturnType<typeof createNewDocument>, type: string, params: Record<string, unknown>) {
  return globalCommandRegistry.execute(doc, { type, version: 1, params });
}

describe('solid.scale', () => {
  it('scales a solid uniformly (2x) and non-uniformly (2x, 1x, 0.5x) about body center and origin', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Build a 10x10x10 cube at [0..10, 0..10, 0..10] (volume = 1000 mm^3)
    let doc = createNewDocument('Scale test');
    doc = runCmd(doc, 'sketch.create', { id: 'sk_1', plane: 'xy' });
    doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [0, 0], length: '10 mm', angle: '0 deg' });
    doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk_1', id: 'l2', plane: 'xy', start: [10, 0], length: '10 mm', angle: '90 deg' });
    doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk_1', id: 'l3', plane: 'xy', start: [10, 10], length: '10 mm', angle: '180 deg' });
    doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk_1', id: 'l4', plane: 'xy', start: [0, 10], length: '10 mm', angle: '270 deg' });
    doc = runCmd(doc, 'solid.extrude', {
      id: 'ext_1',
      profiles: [{ sketch: 'sk_1', lines: ['l1', 'l2', 'l3', 'l4'] }],
      distance: '10 mm',
      span: 'one',
      operation: 'new',
    });

    const baseRegen = regenerateDocument(doc, adapter);
    expect(baseRegen.solids).toHaveLength(1);
    const bodyId = baseRegen.solids[0].bodyId;
    expect(baseRegen.solids[0].volume).toBeCloseTo(1000, 1);

    // 1. Uniform 2x scale -> volume = 8000 mm^3
    const uniformDoc = runCmd(doc, 'solid.scale', {
      id: 'scale_1',
      bodies: [bodyId],
      mode: 'uniform',
      factor: '2',
      anchor: 'center',
    });
    const uniformRegen = regenerateDocument(uniformDoc, adapter);
    expect(uniformRegen.features.find((f) => f.id === 'scale_1')?.status).toBe('ok');
    expect(uniformRegen.solids[0].volume).toBeCloseTo(8000, 1);

    // 2. Non-uniform [2, 1.5, 0.5] scale -> volume = 1000 * 2 * 1.5 * 0.5 = 1500 mm^3
    const nonUniformDoc = runCmd(doc, 'solid.scale', {
      id: 'scale_2',
      bodies: [bodyId],
      mode: 'nonUniform',
      sx: '2',
      sy: '1.5',
      sz: '0.5',
      anchor: 'origin',
    });
    const nonUniformRegen = regenerateDocument(nonUniformDoc, adapter);
    expect(nonUniformRegen.features.find((f) => f.id === 'scale_2')?.status).toBe('ok');
    expect(nonUniformRegen.solids[0].volume).toBeCloseTo(1500, 1);
  });

  it('resets scale to 1 when switching from Center to Point, snaps refFace accurately after pre-scaling, and exposes 3 XYZ drag arrows', () => {
    const boxSolid = {
      bodyId: 'body_1',
      faces: [
        {
          positions: new Float32Array([
            0, 0, 0,
            10, 0, 0,
            10, 20, 0,
            0, 20, 30,
          ]),
        },
      ],
    };
    useKernelStore.setState({ solids: [boxSolid as unknown as ReturnType<typeof useKernelStore.getState>['solids'][number]] });
    const store = useScaleStore.getState();
    store.close();
    useScaleStore.setState({
      active: true,
      bodies: ['body_1'],
      mode: 'uniform',
      factor: '1.6',
      sx: '1.6',
      sy: '1.2',
      sz: '0.8',
      anchor: 'center',
      anchorPoint: null,
      refFace: null,
      deltaDistance: '5',
      pickStep: 'bodies',
    });

    // 1. Switching from Center -> Point resets scale cleanly back to 1
    useScaleStore.getState().setAnchor('point');
    expect(useScaleStore.getState().anchor).toBe('point');
    expect(useScaleStore.getState().pickStep).toBe('anchorPoint');
    expect(useScaleStore.getState().factor).toBe('1');
    expect(useScaleStore.getState().sx).toBe('1');
    expect(useScaleStore.getState().sy).toBe('1');
    expect(useScaleStore.getState().sz).toBe('1');
    expect(useScaleStore.getState().deltaDistance).toBe('0');

    // Pick origin point at (0, 0, 0), drag factor to 1.4 to test pivot
    useScaleStore.getState().setAnchorPoint([0, 0, 0]);
    useScaleStore.getState().setFactor('1.4', 'drag');

    // 2. Picking a refFace (unscaled starting point x=10, normal=+X) while scaled at 1.4 keeps current visual scale
    //    (delta = +4mm) and snapping to target x=25 yields exact scale = 2.5
    useScaleStore.getState().setRefFace({
      bodyId: 'body_1',
      faceName: 'side_posX',
      point: [10, 10, 15],
      normal: [1, 0, 0],
    });
    expect(useScaleStore.getState().refFace?.baseDist).toBeCloseTo(10, 4);
    expect(Number(useScaleStore.getState().deltaDistance)).toBeCloseTo(4, 3);

    useScaleStore.getState().snapRefFaceToPoint([25, 10, 15]);
    expect(Number(useScaleStore.getState().factor)).toBeCloseTo(2.5, 4);
    expect(Number(useScaleStore.getState().deltaDistance)).toBeCloseTo(15, 3);

    // 3. Non-uniform (X/Y/Z) mode without refFace provides 3 distinct draggable arrows (X, Y, Z)
    useScaleStore.getState().clearRefFace();
    useScaleStore.getState().setMode('nonUniform');
    useScaleStore.getState().setAxisFactor('sx', '2', 'drag');
    useScaleStore.getState().setAxisFactor('sy', '1.5', 'drag');
    useScaleStore.getState().setAxisFactor('sz', '0.5', 'drag');
    expect(resolveScaleFactors(useScaleStore.getState())).toEqual([2, 1.5, 0.5]);

    const specs = computeScaleArrowSpecs(useScaleStore.getState(), [boxSolid]);
    expect(specs).toHaveLength(3);
    expect(specs.map((s) => s.kind)).toEqual(['sx', 'sy', 'sz']);
    expect(specs.map((s) => s.id)).toEqual([1, 2, 3]);
    // X: unscaled face at x=10, anchor=0 -> baseExtent=10, sx=2 -> travel=+10 (face now at x=20)
    expect(specs[0].origin[0]).toBeCloseTo(10, 4);
    expect(specs[0].travel).toBeCloseTo(10, 4);
    // Y: unscaled face at y=20, anchor=0 -> baseExtent=20, sy=1.5 -> travel=+10 (face now at y=30)
    expect(specs[1].origin[1]).toBeCloseTo(20, 4);
    expect(specs[1].travel).toBeCloseTo(10, 4);
    // Z: unscaled face at z=30, anchor=0 -> baseExtent=30, sz=0.5 -> travel=-15 (face now at z=15)
    expect(specs[2].origin[2]).toBeCloseTo(30, 4);
    expect(specs[2].travel).toBeCloseTo(-15, 4);

    // Clean up
    useScaleStore.getState().close();
  });

  it('snaps to corners (endpoint) and true straight-edge midpoints (midpoint) in both Perspective and Orthographic cameras during point pick', () => {
    const edgeSolid = {
      bodyId: 'body_snap',
      faces: [
        {
          faceName: 'top',
          geomType: 'plane',
          positions: new Float32Array([0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
          signature: {
            entity: 'face' as const,
            geomType: 'plane',
            frame: [5, 5, 10, 0, 0, 1],
            centroid: [5, 5, 10] as [number, number, number],
            size: 100,
            bbox: [0, 0, 10, 10, 10, 10] as [number, number, number, number, number, number],
            neighborNames: [],
          },
        },
      ],
      edges: [
        {
          edgeName: 'edge_x',
          points: new Float32Array([0, 0, 10, 10, 0, 10]),
        },
      ],
    };
    useKernelStore.setState({
      solids: [edgeSolid as unknown as ReturnType<typeof useKernelStore.getState>['solids'][number]],
    });
    useScaleStore.setState({
      active: true,
      bodies: ['body_snap'],
      anchor: 'point',
      pickStep: 'anchorPoint',
      factor: '1',
      sx: '1',
      sy: '1',
      sz: '1',
      hoveredSnap: null,
    });

    const solidGroup = new THREE.Group();
    const faceGeom = new THREE.BufferGeometry();
    faceGeom.setAttribute('position', new THREE.BufferAttribute(edgeSolid.faces[0].positions, 3));
    faceGeom.setIndex(new THREE.BufferAttribute(edgeSolid.faces[0].indices, 1));
    const faceMesh = new THREE.Mesh(faceGeom, new THREE.MeshBasicMaterial());
    faceMesh.userData = { bodyId: 'body_snap', faceName: 'top' };
    solidGroup.add(faceMesh);
    solidGroup.updateMatrixWorld(true);

    const persp = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    persp.position.set(25, -25, 35);
    persp.lookAt(5, 5, 10);
    persp.updateMatrixWorld(true);
    persp.updateProjectionMatrix();

    const ortho = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 1000);
    ortho.position.set(25, -25, 35);
    ortho.lookAt(5, 5, 10);
    ortho.updateMatrixWorld(true);
    ortho.updateProjectionMatrix();

    const probeAt = (cam: THREE.Camera, target: [number, number, number]) => {
      const ndc = new THREE.Vector3(...target).project(cam);
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), cam);
      const host = {
        raycaster,
        camera: cam,
        viewWidth: 800,
        viewHeight: 800,
        pickHeight: 800,
        solids: [edgeSolid],
        solidGroup,
        clipPlanes: [],
        setCursor: () => {},
        hoverFace: () => {},
      } as unknown as ToolGestureHost;
      scaleGesture.pointerMove?.({ clientX: 400, clientY: 400, shiftKey: false, button: 0 } as never, host);
      return useScaleStore.getState().hoveredSnap;
    };

    for (const cam of [persp, ortho]) {
      // Corner endpoint (10, 0, 10)
      const cornerSnap = probeAt(cam, [10, 0, 10]);
      expect(cornerSnap?.kind).toBe('endpoint');
      expect(cornerSnap?.point[0]).toBeCloseTo(10, 2);

      // True straight-edge midpoint (5, 0, 10) — previously broken because floor(2/2)=1 picked endpoint!
      const midSnap = probeAt(cam, [5, 0, 10]);
      expect(midSnap?.kind).toBe('midpoint');
      expect(midSnap?.point[0]).toBeCloseTo(5, 2);

      // Face center (5, 5, 10)
      const centerSnap = probeAt(cam, [5, 5, 10]);
      expect(centerSnap?.kind).toBe('center');
      expect(centerSnap?.point[0]).toBeCloseTo(5, 2);
      expect(centerSnap?.point[1]).toBeCloseTo(5, 2);
    }

    useScaleStore.getState().close();
  });
});
