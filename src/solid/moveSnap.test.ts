import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import {
  collectMoveSnapTargets,
  pickBestSnapPoint,
  snapAxisTranslation,
  snapRotationAngle,
  type MoveSnapSolid,
} from './moveSnap';
import { useMoveStore } from './moveSession';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { moveGesture } from './moveGesture';
import { createMoveGizmo } from './moveGizmo';

function boxSolid(bodyId: string, ox: number, oy: number, oz: number, size: number): MoveSnapSolid {
  const x0 = ox, x1 = ox + size;
  const y0 = oy, y1 = oy + size;
  const z0 = oz, z1 = oz + size;
  return {
    bodyId,
    faces: [
      {
        positions: new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0]),
        normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      {
        positions: new Float32Array([x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
    ],
    edges: [
      { edgeName: 'e1', points: new Float32Array([x0, y0, z0, x1, y0, z0]) },
      { edgeName: 'e2', points: new Float32Array([x0, y0, z1, x1, y0, z1]) },
    ],
  };
}

describe('moveSnap', () => {
  it('collects origin, endpoints, midpoints, face centers, circle centers, and bounds', () => {
    const circlePts: number[] = [];
    for (let i = 0; i <= 16; i += 1) {
      const a = (i / 16) * Math.PI * 2;
      circlePts.push(25 + Math.cos(a) * 5, 10 + Math.sin(a) * 5, 4);
    }
    const solids: MoveSnapSolid[] = [
      boxSolid('body_1', 0, 0, 0, 10),
      {
        bodyId: 'body_hole',
        faces: [],
        edges: [{ edgeName: 'circle1', points: new Float32Array(circlePts) }],
      },
    ];
    const targets = collectMoveSnapTargets(solids, true);
    expect(targets.bounds).toHaveLength(1);
    expect(targets.bounds[0].max).toEqual([10, 10, 10]);
    expect(targets.points.some((p) => p.label === 'Origin' && p.point[0] === 0)).toBe(true);
    expect(targets.points.some((p) => p.kind === 'endpoint' && p.point[0] === 10 && p.point[2] === 10)).toBe(true);
    expect(targets.points.some((p) => p.kind === 'midpoint' && p.point[0] === 5 && p.point[2] === 0)).toBe(true);
    expect(
      targets.points.some(
        (p) =>
          p.bodyId === 'body_hole' &&
          p.kind === 'center' &&
          Math.abs(p.point[0] - 25) < 1e-2 &&
          Math.abs(p.point[1] - 10) < 1e-2 &&
          Math.abs(p.point[2] - 4) < 1e-2,
      ),
    ).toBe(true);
  });

  it('picks nearest projected snap point and filters excluded body when snapping target', () => {
    const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, -100, 100);
    camera.position.set(0, 0, 50);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const targets = collectMoveSnapTargets([boxSolid('b1', 0, 0, 0, 10), boxSolid('b2', 30, 0, 0, 10)], true);
    // Project [10, 0, 10] in camera space: x=10 in [-50, 50] => 0.6 * 100 = 60px
    const hitSelf = pickBestSnapPoint(60, 50, camera, { left: 0, top: 0, width: 100, height: 100 }, targets, {
      snapEnabled: true,
    });
    expect(hitSelf?.snapped).toBe(true);
    expect(hitSelf?.kind).toBe('endpoint');
    expect(hitSelf?.point).toEqual([10, 0, 10]);

    // When excluding b1 in Snap To mode (with Origin enabled), it snaps onto Origin (50px vs 60px -> 10px <= 14px)
    const snapOrigin = pickBestSnapPoint(60, 50, camera, { left: 0, top: 0, width: 100, height: 100 }, targets, {
      snapEnabled: true,
      excludeBodyId: 'b1',
      fallbackPoint: [10, 0, 0],
      fallbackBodyId: null,
    });
    expect(snapOrigin?.snapped).toBe(true);
    expect(snapOrigin?.label).toBe('Origin');

    // Without Origin, excluding b1 (while b2 is 20px away at x=30) falls back cleanly
    const targetsNoOrigin = collectMoveSnapTargets([boxSolid('b1', 0, 0, 0, 10), boxSolid('b2', 30, 0, 0, 10)], false);
    const excl = pickBestSnapPoint(60, 50, camera, { left: 0, top: 0, width: 100, height: 100 }, targetsNoOrigin, {
      snapEnabled: true,
      excludeBodyId: 'b1',
      fallbackPoint: [10, 0, 0],
      fallbackBodyId: null,
    });
    expect(excl?.snapped).toBe(false);
  });

  it('snaps axis translation to other bodies and source body during Copy', () => {
    const targets = collectMoveSnapTargets([boxSolid('b1', 0, 0, 0, 10), boxSolid('b2', 30, 0, 0, 10)], true);
    // Moving b1 (pivot at x=10) toward b2's x=30 plane: rawDelta = 19.4 => snapped to 20
    const aligned = snapAxisTranslation({
      axis: 0,
      rawDelta: 19.4,
      pivotOrigin: [10, 5, 5],
      targets,
      snapEnabled: true,
      worldUnitsPerPixel: 0.2,
      movingBodyId: 'b1',
      isCopy: false,
    });
    expect(aligned.snapped).toBe(true);
    expect(aligned.delta).toBe(20);

    // Moving copy of b1 from pivot x=0 toward b1's x=10 edge: allowed when isCopy=true
    const copySnap = snapAxisTranslation({
      axis: 0,
      rawDelta: 9.6,
      pivotOrigin: [0, 5, 5],
      targets,
      snapEnabled: true,
      worldUnitsPerPixel: 0.2,
      movingBodyId: 'b1',
      isCopy: true,
    });
    expect(copySnap.snapped).toBe(true);
    expect(copySnap.delta).toBe(10);

    // Bypass when snap is disabled
    const free = snapAxisTranslation({
      axis: 0,
      rawDelta: 19.4,
      pivotOrigin: [10, 5, 5],
      targets,
      snapEnabled: false,
      worldUnitsPerPixel: 0.2,
      movingBodyId: 'b1',
      isCopy: false,
    });
    expect(free.snapped).toBe(false);
    expect(free.delta).toBe(19.4);
  });

  it('snaps rotation angles magnetically to 90, 45, and 15 degrees', () => {
    expect(snapRotationAngle(87.2, true)).toEqual({ angleDeg: 90, snapped: true });
    expect(snapRotationAngle(43.1, true)).toEqual({ angleDeg: 45, snapped: true });
    expect(snapRotationAngle(14.1, true)).toEqual({ angleDeg: 15, snapped: true });
    expect(snapRotationAngle(23.4, true)).toEqual({ angleDeg: 23.4, snapped: false });
    expect(snapRotationAngle(89.5, false)).toEqual({ angleDeg: 89.5, snapped: false });
  });

  it('commits edited move via feature.update without error', () => {
    const doc = createNewDocument('EditMove');
    doc.bodies.b1 = { id: 'b1', name: 'Body1', color: '#ded8ce', visible: true, opacity: 1 };
    doc.features = [
      {
        id: 'm1',
        type: 'solid.move',
        typeVersion: 1,
        name: 'Move 1',
        suppressed: false,
        params: {
          body: 'b1',
          tx: { expr: '10 mm', unit: 'length' },
          ty: { expr: '0 mm', unit: 'length' },
          tz: { expr: '0 mm', unit: 'length' },
          rx: { expr: '0 deg', unit: 'angle' },
          ry: { expr: '0 deg', unit: 'angle' },
          rz: { expr: '0 deg', unit: 'angle' },
          pivot: [0, 0, 0],
        },
        refs: {},
      },
    ];
    useDocumentStore.getState().reset(doc);
    useMoveStore.getState().edit(doc.features[0]);
    useMoveStore.getState().setCopy(true);
    useMoveStore.getState().setDelta({ tx: '25' }, 'type');
    useMoveStore.getState().commit();

    const updatedDoc = useDocumentStore.getState().document;
    expect(updatedDoc.features[0].params.tx).toEqual({ expr: '25', unit: 'length' });
    expect(updatedDoc.features[0].params.copy).toBe(true);
    const outBodies = updatedDoc.features[0].outputs?.bodies ?? [];
    expect(outBodies).toHaveLength(1);
    expect(updatedDoc.bodies[outBodies[0]]).toBeDefined();
  });
});

function makeBoxMesh(bodyId: string, faceName: string, min: [number, number, number], max: [number, number, number]): THREE.Mesh {
  const geom = new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  geom.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial());
  mesh.userData = { bodyId, faceName, pickToken: `${bodyId}:${faceName}` };
  mesh.updateMatrixWorld();
  return mesh;
}

function makeGestureHost(solidGroup: THREE.Group, solids: MoveSnapSolid[], camera: THREE.Camera, clientX: number, clientY: number): { host: ToolGestureHost; pointer: ToolPointer } {
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2((clientX / 100) * 2 - 1, -(clientY / 100) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const host: ToolGestureHost = {
    raycaster,
    camera,
    pickHeight: 100,
    viewWidth: 100,
    viewHeight: 100,
    arrows: [],
    markArrow: () => {},
    setCursor: () => {},
    cursor: () => '',
    loops: [],
    selectedLoopKeys: [],
    solids: solids as ToolGestureHost['solids'],
    solidGroup,
    rememberFace: () => {},
    moveGizmo: createMoveGizmo([0, 0, 0]),
    dom: null,
  };
  const pointer: ToolPointer = { clientX, clientY, shiftKey: false, ctrlKey: false, metaKey: false };
  return { host, pointer };
}

describe('moveGesture face-to-face snap', () => {
  it('snaps along active axis when clicking a face on a second body after starting a move', () => {
    const doc = createNewDocument('MoveFaceSnap');
    useDocumentStore.getState().reset(doc);
    useMoveStore.getState().open();

    // Box 1: x=[0, 10], y=[0, 10], z=[0, 10]
    // Box 2: x=[30, 40], y=[0, 10], z=[0, 10]
    const b1 = boxSolid('b1', 0, 0, 0, 10);
    const b2 = boxSolid('b2', 30, 0, 0, 10);
    const solidGroup = new THREE.Group();
    solidGroup.add(makeBoxMesh('b1', 'f1', [0, 0, 0], [10, 10, 10]));
    solidGroup.add(makeBoxMesh('b2', 'f2', [30, 0, 0], [40, 10, 10]));

    const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, -100, 100);
    camera.position.set(0, 0, 50);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    // Step 1: Set body b1 with pivot on right face x=10, y=5, z=5
    useMoveStore.getState().setBody('b1', [10, 5, 5]);
    // Step 2: Start moving along X (simulate dragging X arrow or picking X axis)
    useMoveStore.getState().setActiveAxis('tx');
    useMoveStore.getState().setLastDragKind('axis');
    useMoveStore.getState().setDelta({ tx: '5' }, 'drag');

    // Step 3: Click middle of Box 2 at x=35 (or left edge x=30 => clientX = (30+50)/100*100 = 80, y=5 => clientY=45)
    // With snap enabled and Box 2 corners at x=30, y=0/10, z=0/10, click at x=35, y=5 => center x=35 or hit on b2 face!
    // Click on left edge face of Box 2: x=30.2 => clientX = 80.2, y=5 => clientY = 45
    const { host, pointer } = makeGestureHost(solidGroup, [b1, b2], camera, 80.2, 45);
    moveGesture.fallbackPointerDown!(pointer, host);

    const state = useMoveStore.getState();
    // Near x=30 edge corner/midpoint on b2: tx = 30 - 10 = 20 (moves b1's x=10 face flush to b2's x=30 face!)
    expect(Number(state.tx)).toBeCloseTo(20, 1);
    expect(state.ty).toBe('0');
    expect(state.tz).toBe('0');
    useMoveStore.getState().close();
  });

  it('snaps all 3 axes to clicked face point after free move drag', () => {
    const doc = createNewDocument('MoveFreeFaceSnap');
    useDocumentStore.getState().reset(doc);
    useMoveStore.getState().open();

    const b1 = boxSolid('b1', 0, 0, 0, 10);
    const b2 = boxSolid('b2', 30, 10, 0, 10);
    const solidGroup = new THREE.Group();
    solidGroup.add(makeBoxMesh('b1', 'f1', [0, 0, 0], [10, 10, 10]));
    solidGroup.add(makeBoxMesh('b2', 'f2', [30, 10, 0], [40, 20, 10]));

    const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, -100, 100);
    camera.position.set(0, 0, 50);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    useMoveStore.getState().setBody('b1', [10, 0, 10]);
    useMoveStore.getState().setLastDragKind('free');
    useMoveStore.getState().setDelta({ tx: '3', ty: '2' }, 'drag');

    // Click near b2 corner [30, 10, 10] => clientX = 80, clientY = 40
    const { host, pointer } = makeGestureHost(solidGroup, [b1, b2], camera, 80, 40);
    moveGesture.fallbackPointerDown!(pointer, host);

    const state = useMoveStore.getState();
    expect(Number(state.tx)).toBeCloseTo(20, 1);
    expect(Number(state.ty)).toBeCloseTo(10, 1);
    expect(Number(state.tz)).toBeCloseTo(0, 1);
    useMoveStore.getState().close();
  });

  it('mates parallel planar faces flush along normal even when offset in Y/Z', () => {
    const doc = createNewDocument('ParallelFaceMate');
    useDocumentStore.getState().reset(doc);
    useMoveStore.getState().open();

    // Box 1 at x=[0, 10], y=[0, 10], z=[0, 10]; Box 2 offset in Y/Z at x=[30, 40], y=[100, 120], z=[100, 120]
    const b1 = boxSolid('b1', 0, 0, 0, 10);
    const b2 = boxSolid('b2', 30, 100, 100, 20);
    const solidGroup = new THREE.Group();
    const mesh1 = makeBoxMesh('b1', 'f1', [0, 0, 0], [10, 10, 10]);
    mesh1.userData.geomType = 'plane';
    const mesh2 = makeBoxMesh('b2', 'f2', [30, 100, 100], [50, 120, 120]);
    mesh2.userData.geomType = 'plane';
    solidGroup.add(mesh1, mesh2);

    // Oblique orthographic camera looking toward b2's x=30 face (from x=10, y=110, z=110 looking at [30, 110, 110])
    const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, -200, 200);
    camera.position.set(10, 110, 110);
    camera.lookAt(30, 110, 110);
    camera.updateMatrixWorld();

    // Plant on b1's +X planar face (x=10)
    useMoveStore.getState().setBody('b1', [10, 5, 5], {
      face: { bodyId: 'b1', faceName: 'f1', origin: [10, 5, 5], normal: [1, 0, 0] },
      hit: [10, 5, 5],
      snapKind: 'free',
    });
    // Start move in free or Z direction
    useMoveStore.getState().setLastDragKind('free');
    useMoveStore.getState().setDelta({ tz: '4' }, 'drag');

    // Click right on the center of b2's -X face ([30, 110, 110] projects to center clientX=50, clientY=50)
    const { host, pointer } = makeGestureHost(solidGroup, [b1, b2], camera, 50, 50);
    moveGesture.fallbackPointerDown!(pointer, host);

    const state = useMoveStore.getState();
    // Flush face-to-face mate translates ONLY along normal (+20 along X), keeping Y/Z unchanged at 0!
    expect(Number(state.tx)).toBeCloseTo(20, 3);
    expect(state.ty).toBe('0');
    expect(state.tz).toBe('0');
    expect(state.activeEdit?.kind).toBe('translate');
    expect(state.activeEdit?.value).toBeCloseTo(20, 3);
    expect(state.activeEdit?.dragging).toBe(false);
    useMoveStore.getState().close();
  });

  it('supports Faces mode multi-face toggling, clearPicks, single activeEdit math, and Bodies Copy body checkbox', () => {
    const doc = createNewDocument('MoveFacesAndCopy');
    doc.bodies.b1 = { id: 'b1', name: 'Body1', color: '#ded8ce', visible: true, opacity: 1 };
    doc.bodies.b2 = { id: 'b2', name: 'Body2', color: '#ded8ce', visible: true, opacity: 1 };
    useDocumentStore.getState().reset(doc);
    useMoveStore.getState().open();

    // Switch to Faces mode and pick two faces
    useMoveStore.getState().setTarget('faces');
    expect(useMoveStore.getState().copy).toBe(false);

    useMoveStore.getState().toggleFacePick({
      bodyId: 'b1',
      faceName: 'b1/f1',
      pickToken: 'tok1',
      at: [0, 0, 10],
      normal: [0, 0, 1],
    });
    useMoveStore.getState().toggleFacePick({
      bodyId: 'b1',
      faceName: 'b1/f2',
      pickToken: 'tok2',
      at: [10, 0, 10],
      normal: [0, 0, 1],
    });
    expect(useMoveStore.getState().faces).toHaveLength(2);
    expect(useMoveStore.getState().pivot).toEqual([5, 0, 10]);

    // Toggling one off removes it
    useMoveStore.getState().toggleFacePick({
      bodyId: 'b1',
      faceName: 'b1/f1',
      pickToken: 'tok1',
      at: [0, 0, 10],
      normal: [0, 0, 1],
    });
    expect(useMoveStore.getState().faces).toHaveLength(1);

    // applyActiveEditValue preserves orthogonal translation
    useMoveStore.getState().setDelta({ tx: '5', ty: '0', tz: '2' });
    const edit = { kind: 'translate' as const, axis: 1 as const, value: 0, dragging: false };
    useMoveStore.getState().setActiveEdit(edit, '0');
    useMoveStore.getState().setEditText('12');
    expect(Number(useMoveStore.getState().tx)).toBeCloseTo(5, 3);
    expect(Number(useMoveStore.getState().ty)).toBeCloseTo(12, 3);
    expect(Number(useMoveStore.getState().tz)).toBeCloseTo(2, 3);

    // Clear picks (`×` button behavior) resets count to 0
    useMoveStore.getState().clearPicks();
    expect(useMoveStore.getState().faces).toHaveLength(0);
    expect(useMoveStore.getState().pivot).toBeNull();

    // Bodies mode multi-pick + Copy body commits copies
    useMoveStore.getState().setTarget('body');
    useMoveStore.getState().toggleBodyPick('b1', true, [5, 5, 5]);
    useMoveStore.getState().toggleBodyPick('b2', true, [25, 5, 5]);
    expect(useMoveStore.getState().bodyIds).toEqual(['b1', 'b2']);
    useMoveStore.getState().setCopy(true);
    useMoveStore.getState().setDelta({ tx: '15' }, 'type');
    useMoveStore.getState().commit();

    const updatedDoc = useDocumentStore.getState().document;
    expect(updatedDoc.features).toHaveLength(1);
    expect(updatedDoc.features[0].params.copy).toBe(true);
    expect(updatedDoc.features[0].outputs?.bodies).toHaveLength(2);
  });
});

