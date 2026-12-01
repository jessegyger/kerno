import { describe, it, expect } from 'vitest';
import { useDocumentStore } from '../../core/commands/store';
import { signatureFromOrigin, topoFaceRef } from '../../core/naming/topoRef';
import { documentLoops } from '../../sketch/loops';
import { useSketchStore } from '../../sketch/store';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';
import { faceOutlineUv } from '../../viewport/faceOutline';
import { placementOnFace } from '../../sketch/placement';
import { toPlaneUv } from '../../viewport/planes';
import * as THREE from 'three';

describe('spike repro test', () => {
  it('reproduces circle cut overlapping cylindrical cut', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // 1. Box 100x100x20
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([0, 0, 0]);
    store.addPoint([100, 0, 0]);
    store.addPoint([100, 100, 0]);
    store.addPoint([0, 100, 0]);
    store.addPoint([0, 0, 0]);

    const doc1 = useDocumentStore.getState().document;
    const boxLoops = documentLoops(doc1);

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: boxLoops[0].sketchId, lines: boxLoops[0].lineIds }],
        distance: '20',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Box' },
    });

    const res1 = regenerateDocument(useDocumentStore.getState().document, adapter);
    const boxSolid = res1.solids[0];

    // 2. Cut a large cylinder at corner (100, 100) with radius 50
    store.finishSketch();
    store.pickFace([50, 50, 20], [0, 0, 1], [
      [[0, 0], [100, 0], [100, 100], [0, 100]]
    ], topoFaceRef(boxSolid.bodyId, 'box/xy.cap.end', signatureFromOrigin([50, 50, 20])));

    store.startCircle();
    store.addPoint([100, 100, 20]);
    store.addPoint([50, 100, 20]); // r = 50

    const doc2 = useDocumentStore.getState().document;
    const loops2 = documentLoops(doc2);
    console.log('loops2 count:', loops2.length, loops2.map(l => ({ key: l.key, uvLen: l.uv.length })));
    // loops2[3] is the corner piece bounded by x=50, y=50, and the circle arc at (50, 50) in UV
    const cutLoop1 = loops2[3];
    expect(cutLoop1).toBeDefined();

    function circumcircle(
      a: [number, number],
      b: [number, number],
      c: [number, number],
    ): { center: [number, number]; r: number } | null {
      const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
      if (Math.abs(d) < 1e-8) return null;
      const a2 = a[0] * a[0] + a[1] * a[1];
      const b2 = b[0] * b[0] + b[1] * b[1];
      const c2 = c[0] * c[0] + c[1] * c[1];
      const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
      const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
      const r = Math.hypot(ux - a[0], uy - a[1]);
      if (r < 1e-4 || !Number.isFinite(r)) return null;
      return { center: [ux, uy], r };
    }

    function customLoopToEdges(
      smlib: any,
      uv: [number, number][],
    ) {
      const { Line, ThreePointArc } = smlib;
      const N = uv.length;
      if (N < 6) return null;

      // Find an offset where circumcircles do not match (a corner or junction)
      let startOffset = 0;
      for (let k = 0; k < N; k++) {
        const p0 = uv[k];
        const p1 = uv[(k + 1) % N];
        const p2 = uv[(k + 2) % N];
        const p3 = uv[(k + 3) % N];
        const c1 = circumcircle(p0, p1, p2);
        const c2 = circumcircle(p1, p2, p3);
        if (!c1 || !c2 || Math.abs(c1.r - c2.r) > 0.05 * c1.r || Math.hypot(c1.center[0] - c2.center[0], c1.center[1] - c2.center[1]) > 0.05 * c1.r) {
          startOffset = (k + 1) % N;
          break;
        }
      }

      const ordered: [number, number][] = [];
      for (let k = 0; k < N; k++) {
        ordered.push(uv[(startOffset + k) % N]);
      }

      const edges: any[] = [];
      let i = 0;
      let hasArcs = false;

      while (i < N) {
        let foundArc = false;
        if (i + 6 <= N) {
          const p0 = ordered[i];
          const p1 = ordered[i + 1];
          const p2 = ordered[i + 2];
          const p3 = ordered[i + 3];
          const seg1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
          const seg2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
          const seg3 = Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
          const c1 = circumcircle(p0, p1, p2);
          const c2 = circumcircle(p1, p2, p3);
          if (
            c1 && c2 &&
            c1.r >= 0.2 && c1.r <= 1e5 &&
            Math.abs(c1.r - c2.r) <= Math.max(0.05 * c1.r, 0.1) &&
            Math.hypot(c1.center[0] - c2.center[0], c1.center[1] - c2.center[1]) <= Math.max(0.05 * c1.r, 0.1) &&
            Math.abs(seg1 - seg2) <= Math.max(0.35 * seg1, 0.1) &&
            Math.abs(seg2 - seg3) <= Math.max(0.35 * seg2, 0.1)
          ) {
            const circle = c1;
            let count = 4;
            while (i + count < N) {
              const prev = ordered[i + count - 1];
              const curr = ordered[i + count];
              const seg = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
              if (Math.abs(seg - seg2) > Math.max(0.35 * seg2, 0.2)) break;
              const dist = Math.abs(Math.hypot(curr[0] - circle.center[0], curr[1] - circle.center[1]) - circle.r);
              if (dist > 0.08 * circle.r && dist > 0.08) break;
              count++;
            }
            if (count >= 6) {
              const endIndex = i + count - 1;
              const midIndex = i + Math.floor(count / 2);
              const pStart: [number, number, number] = [ordered[i][0], ordered[i][1], 0];
              const pMid: [number, number, number] = [ordered[midIndex][0], ordered[midIndex][1], 0];
              const pEnd: [number, number, number] = [ordered[endIndex][0], ordered[endIndex][1], 0];
              try {
                edges.push(ThreePointArc(pStart, pMid, pEnd));
                hasArcs = true;
                foundArc = true;
                i = endIndex;
              } catch {}
            }
          }
        }
        if (!foundArc) {
          const next = (i + 1) % N;
          const pA: [number, number, number] = [ordered[i][0], ordered[i][1], 0];
          const pB: [number, number, number] = [ordered[next][0], ordered[next][1], 0];
          if (Math.hypot(pB[0] - pA[0], pB[1] - pA[1]) > 1e-4) {
            edges.push(Line(pA, pB));
          }
          i++;
        }
      }

      if (!hasArcs) return null;
      return edges;
    }

    // @ts-ignore
    const customEdges = customLoopToEdges(adapter.smlib, cutLoop1!.uv);
    console.log('customLoopToEdges result:', customEdges);

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{
          sketch: cutLoop1!.sketchId,
          lines: cutLoop1!.lineIds,
          plane: cutLoop1!.plane,
          ...(cutLoop1!.placement ? { placement: cutLoop1!.placement } : {}),
        }],
        distance: '-30',
        span: 'one',
        operation: 'cut',
        body: boxSolid.bodyId,
      },
      meta: { source: 'test', label: 'Cut 1' },
    });

    const res2 = regenerateDocument(useDocumentStore.getState().document, adapter);
    const cut1Solid = res2.solids[0];
    console.log('Cut1 solid faces:', cut1Solid.faces.length);
    console.log('Cut1 face types:', cut1Solid.faces.map(f => f.geomType));

    // 3. Now pick the front face (normal [0, 0, 1] or front face)
    // Wait, in image.png, the solid is shown with front face having the curved cut.
    // If box was extruded along Z, the cap has normal [0, 0, 1].
    // Let's find the face with normal [0, 0, 1] or the front face.
    console.log('cut1Solid.faces:', cut1Solid.faces.map(f => ({ name: f.faceName, normal: f.normals.slice(0, 3) })));
    const topFace = cut1Solid.faces.find((f) => f.normals[2] > 0.9) ?? cut1Solid.faces[0];
    expect(topFace).toBeDefined();

    // Compute outline of this face from its mesh
    const built = placementOnFace([50, 50, 20], [0, 0, 1]);
    const faceOutline = faceOutlineUv(topFace!.positions, topFace!.indices, (x, y, z) => {
      const uv = toPlaneUv(new THREE.Vector3(x, y, z), built.plane, built.placement);
      return [uv[0], uv[1]];
    });

    console.log('Face outline loops:', faceOutline.length, faceOutline.map(l => l.length));

    // 4. Sketch a second circle overlapping the curved cut boundary
    store.finishSketch();
    store.pickFace(
      [50, 50, 20],
      [0, 0, 1],
      faceOutline,
      topoFaceRef(cut1Solid.bodyId, topFace!.faceName, topFace!.signature ?? signatureFromOrigin([50, 50, 20])),
    );

    store.startCircle();
    store.addPoint([60, 60, 20]);
    store.addPoint([85, 60, 20]); // r = 25, center (60, 60), overlaps the boundary at radius 50 from (100, 100)!
    // Distance from (100, 100) to (60, 60) is sqrt(40^2 + 40^2) = 56.57.
    // Cylinder boundary is at distance 50 from (100, 100).
    // Circle boundary reaches 56.57 - 25 = 31.57 to 56.57 + 25 = 81.57 from (100, 100).
    // So the circle definitely crosses the curved cylinder cut boundary!

    const doc3 = useDocumentStore.getState().document;
    const loops3 = documentLoops(doc3);
    console.log('Loops3 count:', loops3.length);
    for (const l of loops3) {
      console.log('Loop key:', l.key, 'uv length:', l.uv.length, 'lineIds count:', l.lineIds.length);
    }

    // Find the loop inside the solid face
    // Center of circle is (60, 60), which in plane coordinates:
    const uvCenter = toPlaneUv(new THREE.Vector3(60, 60, 20), built.plane, built.placement);
    void uvCenter;
    // Find loop containing a point just inside the face
    const crescentLoop = loops3.find((l) => l.lineIds.some(id => id.startsWith('face:')));
    console.log('Crescent loop uv length:', crescentLoop?.uv.length);

    if (crescentLoop) {
      useDocumentStore.getState().dispatch({
        type: 'solid.extrude',
        version: 1,
        params: {
          profiles: [{
            sketch: crescentLoop.sketchId,
            lines: crescentLoop.lineIds,
            plane: crescentLoop.plane,
            ...(crescentLoop.placement ? { placement: crescentLoop.placement } : {}),
          }],
          distance: '-30',
          span: 'one',
          operation: 'cut',
          body: cut1Solid.bodyId,
        },
        meta: { source: 'test', label: 'Cut 2' },
      });

      const res3 = regenerateDocument(useDocumentStore.getState().document, adapter);
      const cut2Solid = res3.solids[0];
      console.log('Cut2 solid faces count:', cut2Solid.faces.length);
      console.log('Cut2 face types:', cut2Solid.faces.map(f => f.geomType));
    }
  }, 20000);
});
