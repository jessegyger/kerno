import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../solid/revolve';
import '../solid/revolveEval';
import '../solid/import';
import '../solid/importEval';
import { useDocumentStore } from '../core/commands/store';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { drawnModelEdge, SMLibKernelAdapter, type TessellatedSolid } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { nearestStrokeHit } from './marquee';
import { setRaycasterFromCamera } from './planes';
import { solidFaceUserData } from './pointerMath';
import { edgeAllowedOverFace, STROKE_PICK_PX } from './regionPointer';
import { curveVisible, pointVisible, toScreen } from './sketchSnapOverlay';

function addPedestalSketch(id: string) {
  const { dispatch } = useDocumentStore.getState();
  dispatch({ type: 'sketch.create', version: 1, params: { id, plane: 'xy' }, meta: { source: 'test' } });
  // Shaft r=8, base r=20 — same shoulder circles users try to fillet on a revolve.
  const segs = [
    { start: [0, 0], length: '20', angle: '0 deg' },
    { start: [20, 0], length: '10', angle: '90 deg' },
    { start: [20, 10], length: '12', angle: '180 deg' },
    { start: [8, 10], length: '30', angle: '90 deg' },
    { start: [8, 40], length: '8', angle: '180 deg' },
    { start: [0, 40], length: '40', angle: '270 deg' },
  ];
  for (const seg of segs) {
    dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: id, plane: 'xy', ...seg },
      meta: { source: 'test' },
    });
  }
  const sk = useDocumentStore.getState().document.features.find((f) => f.id === id)!;
  return (sk.params.lines as { id: string }[]).map((l) => l.id);
}

function solidMeshes(solid: TessellatedSolid): THREE.Group {
  const group = new THREE.Group();
  for (const face of solid.faces) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(face.normals, 3));
    geom.setIndex(new THREE.BufferAttribute(face.indices, 1));
    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial());
    mesh.userData = { faceName: face.faceName, bodyId: solid.bodyId, pickToken: face.pickToken };
    group.add(mesh);
  }
  return group;
}

function edgePoints(edge: { points: Float32Array }): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i + 2 < edge.points.length; i += 3) {
    pts.push(new THREE.Vector3(edge.points[i], edge.points[i + 1], edge.points[i + 2]));
  }
  return pts;
}

describe('curveVisible', () => {
  beforeEach(() => useDocumentStore.getState().reset());

  it('keeps revolved shoulder circles pickable when the polyline midpoint is on the back', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const lines = addPedestalSketch('sk');
    useDocumentStore.getState().dispatch({
      type: 'solid.revolve',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk', lines, plane: 'xy' }],
        axis: { kind: 'datum', id: 'dat_axis_y' },
        angle: '360 deg',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });
    const res = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(res.features.filter((f) => f.status === 'error')).toEqual([]);
    const solid = res.solids[0];
    const group = solidMeshes(solid);
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
    camera.position.set(60, 55, 60);
    camera.lookAt(0, 15, 0);
    camera.updateMatrixWorld();

    const circles = solid.edges.map((edge) => {
      const pts = edgePoints(edge);
      let minY = Infinity;
      let minR = Infinity;
      for (const p of pts) {
        minY = Math.min(minY, p.y);
        minR = Math.min(minR, Math.hypot(p.x, p.z));
      }
      const mid = pts[Math.floor(pts.length / 2)];
      return {
        minY,
        minR,
        midVisible: pointVisible(mid, camera, group),
        curveVisible: curveVisible(pts, camera, group),
      };
    });

    // The two shoulder circles (y≈10): outer r=20 and inner r=8.
    const shoulders = circles.filter((c) => Math.abs(c.minY - 10) < 0.5);
    expect(shoulders).toHaveLength(2);
    // Midpoint-only visibility fails on at least the concave inner shoulder from this view.
    expect(shoulders.some((c) => !c.midVisible)).toBe(true);
    // Sampling around the circle keeps every shoulder selectable.
    expect(shoulders.every((c) => c.curveVisible)).toBe(true);
    expect(circles.every((c) => c.curveVisible)).toBe(true);
  });

  it('rejects hidden points behind a face in OrthographicCamera (negative near) and keeps front points', () => {
    const geom = new THREE.BoxGeometry(20, 20, 20);
    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial());
    mesh.userData = { faceName: '', pickToken: 'session:b1:0', bodyId: 'b1' };
    const group = new THREE.Group();
    group.add(mesh);

    const ortho = new THREE.OrthographicCamera(-50, 50, 50, -50, -10000, 10000);
    ortho.position.set(40, 40, 40);
    ortho.lookAt(0, 0, 0);
    ortho.updateMatrixWorld();

    // Front corner and front-top edge midpoint are visible
    expect(pointVisible(new THREE.Vector3(10, 10, 10), ortho, group)).toBe(true);
    expect(pointVisible(new THREE.Vector3(0, 10, 10), ortho, group)).toBe(true);
    // Rear bottom edge midpoint is occluded by the front faces
    expect(pointVisible(new THREE.Vector3(0, -10, -10), ortho, group)).toBe(false);
    // Point on the back half of a diagonal view-occluded edge is hidden
    expect(pointVisible(new THREE.Vector3(-10, -10, -5), ortho, group)).toBe(false);
  });

  it('never lets rear/lower edges steal face picks on an imported STEP plate, while keeping front edges pickable', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const plate = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [100, 0], [100, 80], [0, 80]], holes: [] }],
      { start: 0, end: 10, both: false },
    );
    const boss = adapter.extrudeProfiles(
      { origin: [0, 0, 10], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[40, 30], [60, 35], [55, 55], [35, 50]] }],
      { start: 0, end: 8, both: false },
    );
    const cutter = adapter.extrudeProfiles(
      { origin: [70, 55, 10], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-12, -8], [12, -8], [12, 8], [-12, 8]] }],
      { start: -5, end: 0, both: false },
    );
    const pocketed = adapter.cut(adapter.fuseSmooth(plate, boss), cutter);
    const step = adapter.exportShapesToFile([pocketed], 'busy.step', { unit: 'mm', name: 'busy' });
    const doc = globalCommandRegistry.execute(createNewDocument('STEP Sweep'), {
      type: 'solid.import',
      version: 1,
      params: { filename: 'busy.step', dataBase64: Buffer.from(step as string, 'utf8').toString('base64') },
    });
    const res = regenerateDocument(doc, adapter);
    const solid = res.solids[0];
    const group = solidMeshes(solid);
    const width = 800;
    const height = 600;
    const asp = width / height;
    const frustum = 140;
    const ortho = new THREE.OrthographicCamera((-frustum * asp) / 2, (frustum * asp) / 2, frustum / 2, -frustum / 2, -10000, 10000);
    ortho.up.set(0, 0, 1);
    ortho.position.set(160, -80, 140);
    ortho.lookAt(50, 40, 8);
    ortho.updateMatrixWorld();
    ortho.updateProjectionMatrix();

    const curves = solid.edges
      .filter((edge) => drawnModelEdge(edge))
      .map((edge) => ({ edgeName: edge.edgeName, points: edgePoints(edge) }))
      .filter((c) => c.points.length >= 2);

    let facePixels = 0;
    let rearEdgeSteals = 0;
    let frontDirect = 0;
    let frontPicked = 0;

    for (let x = 150; x <= 650; x += 12) {
      for (let y = 100; y <= 500; y += 12) {
        const raycaster = new THREE.Raycaster();
        setRaycasterFromCamera(
          raycaster,
          new THREE.Vector2((x / width) * 2 - 1, -((y / height) * 2 - 1)),
          ortho,
        );
        const centerFace = raycaster
          .intersectObjects(group.children, true)
          .find((h) => solidFaceUserData(h.object.userData));

        let pickedEdge: { edgeName: string; dist: number; worldPt: THREE.Vector3 } | null = null;
        let hasFrontDirect = false;

        for (const c of curves) {
          const spts = c.points.map((p) => toScreen(p, ortho, width, height));
          const h = nearestStrokeHit(x, y, [{ item: c.edgeName, points: spts }], STROKE_PICK_PX);
          if (!h) continue;
          const worldPt = new THREE.Vector3().lerpVectors(c.points[h.seg], c.points[h.seg + 1], h.t);
          if (!pointVisible(worldPt, ortho, group)) continue;
          const along = worldPt.clone().sub(raycaster.ray.origin).dot(raycaster.ray.direction);
          if (h.dist <= 2.5 && (!centerFace || along <= centerFace.distance + 0.15)) {
            hasFrontDirect = true;
          }
          if (
            !edgeAllowedOverFace({
              edgeWorld: worldPt,
              edgeDistPx: h.dist,
              cursorRay: raycaster.ray,
              centerFaceDistance: centerFace?.distance ?? null,
            })
          ) {
            continue;
          }
          if (!pickedEdge || h.dist < pickedEdge.dist) {
            pickedEdge = { edgeName: c.edgeName, dist: h.dist, worldPt };
          }
        }
        if (hasFrontDirect) {
          frontDirect++;
          if (pickedEdge) frontPicked++;
        }
        if (centerFace) {
          facePixels++;
          if (pickedEdge) {
            const along = pickedEdge.worldPt.clone().sub(raycaster.ray.origin).dot(raycaster.ray.direction);
            if (along > centerFace.distance + 0.15) rearEdgeSteals++;
          }
        }
      }
    }
    expect(facePixels).toBeGreaterThan(200);
    expect(rearEdgeSteals).toBe(0);
    expect(frontDirect).toBeGreaterThan(10);
    expect(frontPicked).toBe(frontDirect);
  });

  it('ignores hidden solid face meshes and honors custom visibility slack for inner edges', () => {
    const geom = new THREE.BoxGeometry(20, 20, 20);
    const hiddenFront = new THREE.Mesh(geom, new THREE.MeshBasicMaterial());
    hiddenFront.userData = { faceName: 'front', pickToken: 'p1', bodyId: 'b1' };
    hiddenFront.visible = false;
    const group = new THREE.Group();
    group.add(hiddenFront);

    const ortho = new THREE.OrthographicCamera(-50, 50, 50, -50, -10000, 10000);
    ortho.position.set(0, 0, 100);
    ortho.lookAt(0, 0, 0);
    ortho.updateMatrixWorld();

    // Point at z = -10 behind a hidden mesh must still be visible
    expect(pointVisible(new THREE.Vector3(0, 0, -10), ortho, group)).toBe(true);

    // Visible mesh at z = +10: point 0.5mm behind front face fails strict 0.15mm slack, passes 0.8mm slack,
    // while point 5mm behind fails both
    hiddenFront.visible = true;
    expect(pointVisible(new THREE.Vector3(0, 0, 9.5), ortho, group, undefined, 0.15)).toBe(false);
    expect(pointVisible(new THREE.Vector3(0, 0, 9.5), ortho, group, undefined, 0.8)).toBe(true);
    expect(pointVisible(new THREE.Vector3(0, 0, 5), ortho, group, undefined, 0.8)).toBe(false);
  });
});
