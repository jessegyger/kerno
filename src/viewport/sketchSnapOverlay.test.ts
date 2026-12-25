import { describe, expect, it } from 'vitest';
import { createNewDocument } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { toPlaneUv } from './planes';
import {
  arcNodesOnPlane,
  circleCentersOnPlane,
  collectSketchCurveSnaps,
  perpRotationNow,
  placeOnPlane,
  placeOnPlaneForDrag,
  segmentsOnPlane,
} from './sketchSnapOverlay';
import { buildExtensionGuides, snapSketchUv } from '../sketch/snaps';
import { useSketchStore } from '../sketch/store';
import * as THREE from 'three';

describe('collectSketchCurveSnaps', () => {
  it('exposes circle centers and polygon construction-circle centers for draw snaps', () => {
    const doc = createNewDocument('SnapCenters');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy' as const,
          lines: [],
          circles: [
            { id: 'cir1', center: [40, 30] as [number, number], radius: '15' },
            {
              id: 'poly_c',
              center: [10, 10] as [number, number],
              radius: '20',
              construction: true,
            },
          ],
        },
        refs: {},
      },
    ];

    const { ends, arcs } = collectSketchCurveSnaps(doc, 'xy', null);
    expect(arcs).toHaveLength(2);
    expect(arcs.every((a) => a.closed)).toBe(true);

    const centers = arcs.map((a) => toPlaneUv(new THREE.Vector3(...a.center), 'xy', null));
    expect(centers.some((c) => Math.hypot(c[0] - 40, c[1] - 30) < 1e-6)).toBe(true);
    expect(centers.some((c) => Math.hypot(c[0] - 10, c[1] - 10) < 1e-6)).toBe(true);

    const endUv = ends.map((p) => toPlaneUv(new THREE.Vector3(...p), 'xy', null));
    expect(endUv.some((c) => Math.hypot(c[0] - 40, c[1] - 30) < 1e-6)).toBe(true);
    expect(endUv.some((c) => Math.hypot(c[0] - 10, c[1] - 10) < 1e-6)).toBe(true);

    const arcUv = arcs.map((arc) => ({
      center: toPlaneUv(new THREE.Vector3(...arc.center), 'xy', null),
      a: toPlaneUv(new THREE.Vector3(...arc.a), 'xy', null),
      b: toPlaneUv(new THREE.Vector3(...arc.b), 'xy', null),
      mid: toPlaneUv(new THREE.Vector3(...arc.mid), 'xy', null),
      radius: arc.radius,
      closed: arc.closed,
    }));

    const toCircle = snapSketchUv([40.4, 29.6], [], 1, null, [], [], [], arcUv);
    expect(toCircle.kind).toBe('center');
    expect(toCircle.uv[0]).toBeCloseTo(40);
    expect(toCircle.uv[1]).toBeCloseTo(30);

    const toPolygon = snapSketchUv([10.3, 9.7], [], 1, [0, 0], [], [], [], arcUv);
    expect(toPolygon.kind).toBe('center');
    expect(toPolygon.uv[0]).toBeCloseTo(10);
    expect(toPolygon.uv[1]).toBeCloseTo(10);
  });
});

describe('segmentsOnPlane', () => {
  it('lets only straight lines grow guides, never tessellated curves', () => {
    const doc = createNewDocument('Segments');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy' as const,
          lines: [{ id: 'l1', start: [0, 0] as [number, number], length: '10 mm', angle: '0 deg' }],
          circles: [{ id: 'c1', center: [50, 0] as [number, number], radius: '10 mm' }],
        },
      },
    ];
    useDocumentStore.setState({ document: doc });

    const segments = segmentsOnPlane('xy');
    const straight = segments.filter((segment) => !segment.noGuide);
    const curves = segments.filter((segment) => segment.noGuide);
    expect(straight).toHaveLength(1);
    // The circle is tessellated, so it is many chords, all marked no-guide.
    expect(curves.length).toBeGreaterThan(16);
    expect(buildExtensionGuides(curves, [40, 20], 0.2)).toEqual([]);

    // The straight line still rides out past its end.
    const guides = buildExtensionGuides(straight, [14, 0.2], 0.2);
    expect(guides).toHaveLength(1);
  });
});

describe('placeOnPlane circle quadrants', () => {
  it('snaps a line onto a circle quadrant, from the center or from anywhere, and only for the line tool', () => {
    const doc = createNewDocument('Quadrant');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy' as const,
          lines: [],
          circles: [{ id: 'c1', center: [40, 30] as [number, number], radius: '15 mm' }],
        },
      },
    ];
    useDocumentStore.setState({ document: doc });
    const camera = lookDownCamera();
    const nearTop = new THREE.Vector3(42.2, 46.2, 0);
    useSketchStore.setState({
      mode: 'draw',
      tool: 'line',
      plane: 'xy',
      sketchId: 'sk1',
      placement: null,
      draft: [[40, 30, 0]],
      tracked: [],
      lockAngle: null,
      lockLength: null,
    });
    const line = placeOnPlane(nearTop, 'xy', camera, 800);
    expect(line.kind).toBe('endpoint');
    expect(line.uv[0]).toBeCloseTo(40, 5);
    expect(line.uv[1]).toBeCloseTo(45, 5);

    useSketchStore.setState({ draft: [[0, 0, 0]] });
    const fromElsewhere = placeOnPlane(nearTop, 'xy', camera, 800);
    expect(fromElsewhere.kind).toBe('endpoint');
    expect(fromElsewhere.uv[0]).toBeCloseTo(40, 5);
    expect(fromElsewhere.uv[1]).toBeCloseTo(45, 5);

    useSketchStore.setState({ tool: 'rectangle' });
    const rect = placeOnPlane(nearTop, 'xy', camera, 800);
    expect(rect.uv[1]).not.toBeCloseTo(45, 1);
  });
});

describe('placeOnPlane with a locked line angle', () => {
  it('catches the line the locked ray crosses, not just the point under the pointer', () => {
    const doc = createNewDocument('LockedAngle');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy' as const,
          lines: [
            { id: 'l1', start: [-50, 30] as [number, number], length: '150 mm', angle: '0 deg' },
            { id: 'l2', start: [-50, -30] as [number, number], length: '150 mm', angle: '0 deg' },
          ],
          circles: [],
        },
      },
    ];
    useDocumentStore.setState({ document: doc });
    // A line started at the origin, its angle typed as 90 degrees. Only the length
    // follows the pointer, so the ray can cross the line at y = 30.
    useSketchStore.setState({
      mode: 'draw',
      tool: 'line',
      plane: 'xy',
      sketchId: 'sk1',
      draft: [[0, 0, 0]],
      lockAngle: 90,
      lockLength: null,
      tracked: [],
      placement: null,
    });

    const camera = new THREE.PerspectiveCamera(50, 1, 1, 2000);
    camera.position.set(0, 0, 300);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const snapped = placeOnPlane(new THREE.Vector3(1, 31, 0), 'xy', camera, 800);
    expect(snapped.uv[0]).toBeCloseTo(0, 5);
    expect(snapped.uv[1]).toBeCloseTo(30, 5);

    // Pulling opposite (toward -90° / y = -30) snaps to a crossing line in the reversed direction too
    const revSnapped = placeOnPlane(new THREE.Vector3(1, -31, 0), 'xy', camera, 800);
    expect(revSnapped.uv[0]).toBeCloseTo(0, 5);
    expect(revSnapped.uv[1]).toBeCloseTo(-30, 5);
  });
});

function lookDownCamera() {
  const camera = new THREE.PerspectiveCamera(50, 1, 1, 2000);
  camera.position.set(0, 0, 300);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

describe('placeOnPlane perpendicular to the line a stroke starts on', () => {
  const angled = {
    id: 'sk1',
    type: 'sketch' as const,
    typeVersion: 1,
    name: 'Sketch1',
    suppressed: false,
    refs: {},
    params: {
      plane: 'xy' as const,
      lines: [{ id: 'l1', start: [0, 0] as [number, number], length: '40 mm', angle: '20 deg' }],
      circles: [],
    },
  };

  it('locks a line in progress to 90° off the line it starts on', () => {
    const doc = createNewDocument('ConnectedPerp');
    doc.features = [angled];
    useDocumentStore.setState({ document: doc });
    const ang = (20 * Math.PI) / 180;
    const end: [number, number, number] = [Math.cos(ang) * 40, Math.sin(ang) * 40, 0];
    const perp = ang + Math.PI / 2;
    const aim = perp - (2 * Math.PI) / 180;
    const reach = 24;
    useSketchStore.setState({
      mode: 'draw',
      tool: 'line',
      plane: 'xy',
      sketchId: 'sk1',
      draft: [end],
      lockAngle: null,
      lockLength: null,
      tracked: [],
      placement: null,
    });

    const snapped = placeOnPlane(
      new THREE.Vector3(end[0] + Math.cos(aim) * reach, end[1] + Math.sin(aim) * reach, 0),
      'xy',
      lookDownCamera(),
      800,
    );
    expect(snapped.kind).toBe('perpendicular');
    expect(snapped.uv[0]).toBeCloseTo(end[0] + Math.cos(perp) * reach, 4);
    expect(snapped.uv[1]).toBeCloseTo(end[1] + Math.sin(perp) * reach, 4);
  });

  it('does not lock a circle or a rectangle, or a line that has not started', () => {
    const doc = createNewDocument('ConnectedPerpOff');
    doc.features = [angled];
    useDocumentStore.setState({ document: doc });
    const ang = (20 * Math.PI) / 180;
    const end: [number, number, number] = [Math.cos(ang) * 40, Math.sin(ang) * 40, 0];
    const perp = ang + Math.PI / 2;
    const aim = perp - (2 * Math.PI) / 180;
    const reach = 24;
    const hit = new THREE.Vector3(end[0] + Math.cos(aim) * reach, end[1] + Math.sin(aim) * reach, 0);
    const camera = lookDownCamera();
    for (const tool of ['circle', 'rectangle'] as const) {
      useSketchStore.setState({
        mode: 'draw',
        tool,
        plane: 'xy',
        sketchId: 'sk1',
        draft: [end],
        lockAngle: null,
        lockLength: null,
        tracked: [],
        placement: null,
      });
      expect(placeOnPlane(hit, 'xy', camera, 800).kind).not.toBe('perpendicular');
    }
    useSketchStore.setState({
      mode: 'draw',
      tool: 'line',
      plane: 'xy',
      sketchId: 'sk1',
      draft: [],
      lockAngle: null,
      lockLength: null,
      tracked: [],
      placement: null,
    });
    expect(placeOnPlane(hit, 'xy', camera, 800).kind).not.toBe('perpendicular');
  });

  it('turns the perpendicular mark with the line the stroke starts on', () => {
    const doc = createNewDocument('ConnectedPerpMark');
    doc.features = [
      {
        ...angled,
        params: {
          ...angled.params,
          lines: [{ id: 'l1', start: [0, 0] as [number, number], length: '40 mm', angle: '0 deg' }],
        },
      },
    ];
    useDocumentStore.setState({ document: doc });
    useSketchStore.setState({
      mode: 'draw',
      tool: 'line',
      plane: 'xy',
      sketchId: 'sk1',
      placement: null,
      draft: [[0, 0, 0]],
      cursor: [0, 30, 0],
      snapKind: 'perpendicular',
    });
    const rotation = perpRotationNow(useSketchStore.getState(), lookDownCamera());
    expect(Number.isFinite(rotation)).toBe(true);
    expect(rotation).not.toBe(0);
  });

  it('ignores a collinear edge whose extension passes through the perpendicular foot instead of rotating 45°', () => {
    // Mirrors drawing horizontally left from a rectangle corner (collinear with its horizontal bottom edge)
    // onto a vertical wall on the left: the horizontal edge comes first in `lines`, so without a
    // perpendicularity filter its infinite extension matches `foot` and collapses the mark to -45°.
    const doc = createNewDocument('CollinearPerpMark');
    doc.features = [
      {
        ...angled,
        params: {
          ...angled.params,
          lines: [
            { id: 'horiz', start: [20, 0] as [number, number], length: '30 mm', angle: '0 deg' },
            { id: 'vert', start: [0, -20] as [number, number], length: '60 mm', angle: '90 deg' },
          ],
        },
      },
    ];
    useDocumentStore.setState({ document: doc });
    useSketchStore.setState({
      mode: 'draw',
      tool: 'line',
      plane: 'xy',
      sketchId: 'sk1',
      placement: null,
      draft: [[20, 0, 0]],
      cursor: [0, 0, 0],
      snapKind: 'perpendicular',
    });
    const rotation = perpRotationNow(useSketchStore.getState(), lookDownCamera());
    // Must be an axis-aligned 90° multiple (0, ±pi/2, ±pi), never a 45° chevron (±pi/4).
    const mod90 = Math.abs(rotation % (Math.PI / 2));
    expect(Math.min(mod90, Math.PI / 2 - mod90)).toBeLessThan(1e-4);
  });
});

describe('arcNodesOnPlane', () => {
  it('offers the rim midpoint of a circle, never its centre', () => {
    const doc = createNewDocument('Nodes');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy' as const,
          lines: [],
          circles: [{ id: 'c1', center: [40, 0] as [number, number], radius: '15 mm' }],
        },
      },
    ];
    useDocumentStore.setState({ document: doc });

    const nodes = arcNodesOnPlane('xy');
    expect(nodes.length).toBeGreaterThan(0);
    for (const node of nodes) {
      expect(Math.hypot(node[0] - 40, node[1])).toBeCloseTo(15, 1);
    }
    expect(nodes.some((node) => Math.hypot(node[0] - 40, node[1]) < 1e-6)).toBe(false);
  });

  it('offers a closed circle’s center to the line tool, with its radius', () => {
    const doc = createNewDocument('Centers');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy' as const,
          lines: [],
          circles: [{ id: 'c1', center: [40, 30] as [number, number], radius: '15 mm' }],
          arcs: [
            {
              id: 'a1',
              start: [10, 0] as [number, number],
              end: [0, 10] as [number, number],
              mid: [7, 7] as [number, number],
            },
          ],
        },
      },
    ];
    useDocumentStore.setState({ document: doc });
    useSketchStore.setState({ placement: null });

    const centers = circleCentersOnPlane('xy');
    expect(centers).toEqual([{ at: [40, 30], radius: 15 }]);
  });
});

describe('placeOnPlaneForDrag', () => {
  it('snaps dragged nodes to origin center lines (X/Y axes) and origin even with gridSnap disabled', () => {
    const doc = createNewDocument('DragAxes');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy' as const,
          lines: [
            { id: 'l1', start: [20, 15] as [number, number], length: '10 mm', angle: '0 deg' },
          ],
          circles: [],
        },
      },
    ];
    useDocumentStore.setState({ document: doc });
    useSketchStore.setState({ gridSnap: false });

    const cam = lookDownCamera();
    const snapX = placeOnPlaneForDrag(new THREE.Vector3(25, 0.25, 0), 'xy', cam, 800, doc, 'sk1', 'l1_p1');
    expect(snapX.kind).toBe('onCurve');
    expect(snapX.uv[0]).toBeCloseTo(25, 4);
    expect(snapX.uv[1]).toBeCloseTo(0, 4);

    const snapY = placeOnPlaneForDrag(new THREE.Vector3(-0.25, 32, 0), 'xy', cam, 800, doc, 'sk1', 'l1_p1');
    expect(snapY.kind).toBe('onCurve');
    expect(snapY.uv[0]).toBeCloseTo(0, 4);
    expect(snapY.uv[1]).toBeCloseTo(32, 4);

    const snapOrigin = placeOnPlaneForDrag(new THREE.Vector3(0.2, -0.2, 0), 'xy', cam, 800, doc, 'sk1', 'l1_p1');
    expect(snapOrigin.kind).toBe('center');
    expect(snapOrigin.uv[0]).toBeCloseTo(0, 4);
    expect(snapOrigin.uv[1]).toBeCloseTo(0, 4);
  });

  it('does not shoot ambient extension guides from unrelated lines or rectangle corners during drag', () => {
    const doc = createNewDocument('DragQuietGuides');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy' as const,
          lines: [
            // Left rectangle (y top = 20)
            { id: 'a1', start: [-40, 0] as [number, number], length: '20 mm', angle: '0 deg' },
            { id: 'a2', start: [-20, 0] as [number, number], length: '20 mm', angle: '90 deg' },
            { id: 'a3', start: [-20, 20] as [number, number], length: '20 mm', angle: '180 deg' },
            { id: 'a4', start: [-40, 20] as [number, number], length: '20 mm', angle: '270 deg' },
            // Right rectangle being dragged at its top-left corner [10, 20]
            { id: 'b1', start: [10, 0] as [number, number], length: '30 mm', angle: '0 deg' },
            { id: 'b2', start: [40, 0] as [number, number], length: '20 mm', angle: '90 deg' },
            { id: 'b3', start: [40, 20] as [number, number], length: '30 mm', angle: '180 deg' },
            { id: 'b4', start: [10, 20] as [number, number], length: '20 mm', angle: '270 deg' },
          ],
          circles: [],
          constraints: {
            c_tl: { id: 'c_tl', kind: 'coincident', refs: ['b3_p2', 'b4_p1'] },
          },
        },
      },
    ];
    useDocumentStore.setState({ document: doc });
    useSketchStore.setState({ gridSnap: false });

    const cam = lookDownCamera();
    // Near [10, 20], aligned with both own corner edges AND the left rectangle's top edge at y=20.
    // Without hover-arming any endpoint (`tracked = []`), no crosshair or ambient guide shoots across.
    const nearCorner = placeOnPlaneForDrag(
      new THREE.Vector3(10.1, 20.1, 0),
      'xy',
      cam,
      800,
      doc,
      'sk1',
      'b3_p2',
      null,
      ['b3_p2', 'b4_p1'],
    );
    expect(nearCorner.guides).toEqual([]);

    // Even sliding further along one edge of the corner does not fire ambient guides until hovered.
    const slidRight = placeOnPlaneForDrag(
      new THREE.Vector3(18, 20.1, 0),
      'xy',
      cam,
      800,
      doc,
      'sk1',
      'b3_p2',
      null,
      ['b3_p2', 'b4_p1'],
    );
    expect(slidRight.guides).toEqual([]);

    // Once the user explicitly arms the reference endpoint [-20, 20] into `tracked`, its guide draws.
    const withArmed = placeOnPlaneForDrag(
      new THREE.Vector3(10.1, 20.1, 0),
      'xy',
      cam,
      800,
      doc,
      'sk1',
      'b3_p2',
      null,
      ['b3_p2', 'b4_p1'],
      [{ at: [-20, 20] }],
    );
    expect(withArmed.guides).toHaveLength(1);
    expect(withArmed.guides[0][0][0]).toBeCloseTo(-20, 3);
    expect(withArmed.guides[0][0][1]).toBeCloseTo(20, 3);
  });

  it('keeps a single collinear extension guide when sliding one open line endpoint', () => {
    const doc = createNewDocument('DragSingleLine');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy' as const,
          lines: [{ id: 'l1', start: [0, 0] as [number, number], length: '20 mm', angle: '0 deg' }],
          circles: [],
        },
      },
    ];
    useDocumentStore.setState({ document: doc });
    useSketchStore.setState({ gridSnap: false });

    const cam = lookDownCamera();
    const res = placeOnPlaneForDrag(new THREE.Vector3(25, 0.1, 0), 'xy', cam, 800, doc, 'sk1', 'l1_p2');
    expect(res.guides).toHaveLength(1);
  });

  it('returns closed world polyline targets when placeOnPlane snaps to a circle', () => {
    const doc = createNewDocument('Circle Target');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy' as const,
          lines: [],
          circles: [{ id: 'c1', center: [30, 0] as [number, number], radius: '10 mm' }],
        },
      },
    ];
    useDocumentStore.setState({ document: doc });
    useSketchStore.setState({ mode: 'draw', tool: 'line', plane: 'xy', sketchId: 'sk1', draft: [], gridSnap: false });

    const cam = lookDownCamera();
    const snapped = placeOnPlane(new THREE.Vector3(40.1, 0, 0), 'xy', cam, 800);
    expect(snapped.kind).toBe('endpoint');
    expect(snapped.targets).toHaveLength(1);
    expect(snapped.targets[0].kind).toBe('polyline');
    if (snapped.targets[0].kind === 'polyline') {
      expect(snapped.targets[0].points.length).toBeGreaterThanOrEqual(64);
      expect(snapped.targets[0].points[0]).toEqual(snapped.targets[0].points[snapped.targets[0].points.length - 1]);
    }
  });
});


