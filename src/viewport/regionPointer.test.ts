import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createNewDocument } from '../core/document/types';
import { sketchInk } from '../sketch/model';
import { documentLoops, loopAt } from '../sketch/loops';
import { placementOnFace } from '../sketch/placement';
import { regionKeysOf, useSelectionStore } from '../session/selection';
import { nearestStroke } from './marquee';
import { fromPlaneUv } from './planes';
import { meetingGaps } from './pointerMath';
import {
  EDGE_OVER_FACE_PX,
  edgeAllowedOverFace,
  loopUnderPointer,
  pickProfileTarget,
  projectToScreen,
  rayThroughPixel,
  STROKE_PICK_PX,
} from './regionPointer';

function cornerSketch() {
  const place = placementOnFace([15, 15, 10], [0, 0, 1]);
  const doc = createNewDocument('Corner');
  doc.features = [
    {
      id: 'face_sk',
      type: 'sketch',
      typeVersion: 1,
      name: 'OnFace',
      suppressed: false,
      params: {
        plane: place.plane,
        placement: place.placement,
        lines: [],
        circles: [{ id: 'c1', center: [15, 15], radius: '10 mm' }],
        outline: [[[-15, -15], [15, -15], [15, 15], [-15, 15]]],
      },
      refs: {},
    },
  ];
  return { doc, place };
}

describe('corner circle pointer', () => {
  beforeEach(() => {
    useSelectionStore.getState().clearRegions();
  });

  it('keeps the on-face quarter selected while the pointer moves inside it', () => {
    const { doc, place } = cornerSketch();
    const loops = documentLoops(doc);
    const quarter = loopAt(loops, place.plane, [10, 10], place.placement);
    expect(quarter).toBeTruthy();
    useSelectionStore.getState().clickRegion(quarter!.key, false);

    const width = 480;
    const height = 480;
    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 2000);
    camera.up.set(0, 1, 0);
    camera.position.set(25, 25, 55);
    camera.lookAt(25, 25, 10);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    const strokes: { item: string; points: { x: number; y: number }[] }[] = [];
    for (const ink of sketchInk(doc)) {
      const points = ink.points.map((point) => projectToScreen(new THREE.Vector3(...point), camera, width, height));
      if (points.some((point) => point.behind)) continue;
      strokes.push({ item: ink.lineId, points });
    }
    const face = [
      [0, 0, 10],
      [30, 0, 10],
      [30, 30, 10],
      [0, 30, 10],
    ] as [number, number, number][];
    for (let i = 0; i < face.length; i += 1) {
      const a = projectToScreen(new THREE.Vector3(...face[i]), camera, width, height);
      const b = projectToScreen(new THREE.Vector3(...face[(i + 1) % face.length]), camera, width, height);
      strokes.push({ item: `edge-${i}`, points: [a, b] });
    }

    let samples = 0;
    let besideStroke = 0;
    for (let u = 6; u <= 14.7; u += 0.45) {
      for (let v = 6; v <= 14.7; v += 0.45) {
        if (Math.hypot(u - 15, v - 15) >= 9.6) continue;
        const world = fromPlaneUv([u, v], place.plane, place.placement);
        const screen = projectToScreen(world, camera, width, height);
        expect(screen.behind).toBe(false);
        const raycaster = rayThroughPixel(camera, screen.x, screen.y, width, height);
        const region = loopUnderPointer(raycaster, loops);
        const stroke = nearestStroke(screen.x, screen.y, strokes, STROKE_PICK_PX);
        const target = pickProfileTarget({ region, stroke, faceCloser: false, preferLoop: true });
        if (target?.kind === 'region') useSelectionStore.getState().hoverRegion(target.loop.key);
        else useSelectionStore.getState().hoverRegion(null);
        if (target?.kind === 'region') useSelectionStore.getState().clickRegion(target.loop.key, false);
        samples += 1;
        if (stroke) besideStroke += 1;
        expect(target?.kind).toBe('region');
        expect(target?.kind === 'region' ? target.loop.key : null).toBe(quarter!.key);
        expect(useSelectionStore.getState().hoveredRegion).toBe(quarter!.key);
        expect(regionKeysOf(useSelectionStore.getState().items)).toEqual([quarter!.key]);
      }
    }
    expect(samples).toBeGreaterThan(40);
    expect(besideStroke).toBeGreaterThan(0);
  });
});

describe('edgeAllowedOverFace', () => {
  const cursorRay = new THREE.Ray(new THREE.Vector3(0, 0, 100), new THREE.Vector3(0, 0, -1));

  it('rejects solid edges deeper than the face under the cursor even when close on screen', () => {
    expect(
      edgeAllowedOverFace({
        edgeWorld: new THREE.Vector3(1, 0, 5), // 5mm behind face at z=10
        edgeDistPx: 1,
        cursorRay,
        centerFaceDistance: 90,
      }),
    ).toBe(false);
  });

  it('rejects loose edge hits beyond EDGE_OVER_FACE_PX over a face so edges do not swallow the face', () => {
    expect(
      edgeAllowedOverFace({
        edgeWorld: new THREE.Vector3(5, 0, 10),
        edgeDistPx: 9.5,
        cursorRay,
        centerFaceDistance: 90,
      }),
    ).toBe(false);
  });

  it('allows front edges right under the pointer on the face', () => {
    expect(
      edgeAllowedOverFace({
        edgeWorld: new THREE.Vector3(2, 0, 10),
        edgeDistPx: 2,
        cursorRay,
        centerFaceDistance: 90,
      }),
    ).toBe(true);
  });

  it('allows full 10px band when no face is directly under the cursor', () => {
    expect(
      edgeAllowedOverFace({
        edgeWorld: new THREE.Vector3(2, 0, -10),
        edgeDistPx: 9,
        cursorRay,
        centerFaceDistance: null,
      }),
    ).toBe(true);
    expect(EDGE_OVER_FACE_PX).toBeLessThan(STROKE_PICK_PX);
  });

  it('allows concave inner pocket edges lying on a sloped pocket wall even when deeper than the cursor face hit', () => {
    // Sloped pocket wall tilting 60 deg toward camera: normal points up/toward camera.
    // Cursor hits wall 3mm closer to camera than the concave bottom corner edge on the same wall.
    const wallNormal = new THREE.Vector3(-Math.sqrt(3) / 2, 0, 0.5).normalize();
    const centerFacePoint = new THREE.Vector3(0, 0, 10); // distance = 90 from z=100
    // Point 3mm deeper along -Z, lying right on the wall plane: (-sqrt(3), 0, -3) · (-sqrt(3)/2, 0, 0.5) = 0
    const edgeOnWall = new THREE.Vector3(-Math.sqrt(3), 0, 7); // distance = 93 > 90 + 0.15!
    expect(edgeOnWall.clone().sub(centerFacePoint).dot(wallNormal)).toBeCloseTo(0, 5);
    expect(
      edgeAllowedOverFace({
        edgeWorld: edgeOnWall,
        edgeDistPx: 3,
        cursorRay,
        centerFaceDistance: 90,
        centerFacePoint,
        centerFaceNormal: wallNormal,
      }),
    ).toBe(true);
  });

  it('still rejects inner pocket edges buried behind a foreground outer chamfer face', () => {
    const chamferNormal = new THREE.Vector3(0, 0, 1);
    const chamferPoint = new THREE.Vector3(0, 0, 10);
    const buriedPocketEdge = new THREE.Vector3(1, 0, 4); // 6mm behind chamfer plane
    expect(
      edgeAllowedOverFace({
        edgeWorld: buriedPocketEdge,
        edgeDistPx: 2,
        cursorRay,
        centerFaceDistance: 90,
        centerFacePoint: chamferPoint,
        centerFaceNormal: chamferNormal,
      }),
    ).toBe(false);
  });
});

describe('meeting a wall that faces the same way', () => {
  it('includes that wall, and the face the pull starts on stays out', () => {
    const face = (normal: [number, number, number], point: [number, number, number]) => ({
      positions: new Float32Array([point[0], point[1], point[2]]),
      normals: new Float32Array([normal[0], normal[1], normal[2]]),
    });
    const gaps = meetingGaps(
      [{ faces: [face([0, 1, 0], [0, 0, 0]), face([0, 1, 0], [0, 12, 0]), face([0, -1, 0], [0, 40, 0])] }],
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 1, 0),
    );
    expect(gaps).toEqual([12, 40]);
  });
});
