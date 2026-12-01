import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import './polygonTool';
import '../solid/extrude';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { useSelectionStore } from '../session/selection';
import { ORIGIN_POINT_ID } from './constraints';
import { documentLoops } from './loops';
import { lineUv, readSketch, solveSketchParams } from './model';
import {
  clampPolygonSides,
  DEFAULT_POLYGON_SIDES,
  findPolygonForDrag,
  MAX_POLYGON_SIDES,
  MIN_POLYGON_SIDES,
  polygonHasArea,
  polygonLiveDiameter,
  polygonVertices,
} from './polygon';
import { sketchTools } from './registry';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';
import './splineTool';

function activeSketch() {
  const doc = useDocumentStore.getState().document;
  const feature = doc.features.find((f) => f.type === 'sketch');
  return feature ? readSketch(feature) : null;
}

function shoelaceArea(poly: readonly [number, number][]): number {
  let area2 = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area2) * 0.5;
}

describe('sketch polygon tool, solver constraints, and geometry', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useSketchStore.setState({
      mode: 'idle',
      tool: 'line',
      rectMode: 'corner',
      circleMode: 'center',
      polygonMode: 'inscribed',
      polygonSides: DEFAULT_POLYGON_SIDES,
      plane: null,
      sketchId: null,
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
      constraintTool: null,
      constraintSketchId: null,
      constraintPicks: [],
      dimensionPreview: null,
      hoveredPoint: null,
      selectedSplinePoint: null,
      dragSession: null,
      editingDimension: null,
    });
  });

  describe('polygon math', () => {
    it('clamps side count to [3, 64] and defaults invalid values to 6', () => {
      expect(clampPolygonSides(0)).toBe(MIN_POLYGON_SIDES);
      expect(clampPolygonSides(2)).toBe(MIN_POLYGON_SIDES);
      expect(clampPolygonSides(6)).toBe(6);
      expect(clampPolygonSides(6.4)).toBe(6);
      expect(clampPolygonSides(6.6)).toBe(7);
      expect(clampPolygonSides(99)).toBe(MAX_POLYGON_SIDES);
      expect(clampPolygonSides(Number.NaN)).toBe(DEFAULT_POLYGON_SIDES);
      expect(clampPolygonSides(Infinity)).toBe(DEFAULT_POLYGON_SIDES);
    });

    it('computes inscribed vertices on the circle with equal edge lengths', () => {
      const verts = polygonVertices([5, -3], 20, 6, 0, 'inscribed');
      expect(verts).toHaveLength(6);
      expect(verts[0][0]).toBeCloseTo(25, 6);
      expect(verts[0][1]).toBeCloseTo(-3, 6);
      for (let i = 0; i < verts.length; i += 1) {
        expect(Math.hypot(verts[i][0] - 5, verts[i][1] + 3)).toBeCloseTo(20, 6);
        const next = verts[(i + 1) % verts.length];
        expect(Math.hypot(next[0] - verts[i][0], next[1] - verts[i][1])).toBeCloseTo(20, 6);
      }
    });

    it('computes circumscribed polygons with edges tangent to the reference circle', () => {
      const r = 15;
      const verts = polygonVertices([0, 0], r, 4, 0, 'circumscribed');
      expect(verts).toHaveLength(4);
      // 4-sided circumscribed polygon at angle 0 is an axis-aligned square [-15, 15]^2
      for (const v of verts) {
        expect(Math.abs(v[0])).toBeCloseTo(r, 6);
        expect(Math.abs(v[1])).toBeCloseTo(r, 6);
      }

      const hex = polygonVertices([2, 4], 12, 6, 0.3, 'circumscribed');
      const expectedEdge = 2 * 12 * Math.tan(Math.PI / 6);
      for (let i = 0; i < hex.length; i += 1) {
        const a = hex[i];
        const b = hex[(i + 1) % hex.length];
        expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(expectedEdge, 6);
        const mx = (a[0] + b[0]) * 0.5;
        const my = (a[1] + b[1]) * 0.5;
        expect(Math.hypot(mx - 2, my - 4)).toBeCloseTo(12, 6);
      }
    });

    it('checks minimum drag distance and computes live diameter', () => {
      expect(polygonHasArea([0, 0], [0.01, 0])).toBe(false);
      expect(polygonHasArea([0, 0], [1, 0])).toBe(true);
      expect(polygonLiveDiameter([0, 0], [10, 0])).toBeCloseTo(20, 6);
    });
  });

  describe('tool registration & store workflow', () => {
    it('registers polygon tool in the Draw section and supports mode & sides controls', () => {
      const def = sketchTools().find((t) => t.id === 'polygon');
      expect(def).toBeDefined();
      expect(def?.section).toBe('Draw');

      const store = useSketchStore.getState();
      def!.start();
      expect(useSketchStore.getState().tool).toBe('polygon');

      store.setPolygonMode('circumscribed');
      store.setPolygonSides(8);
      expect(useSketchStore.getState().polygonMode).toBe('circumscribed');
      expect(useSketchStore.getState().polygonSides).toBe(8);

      store.setPolygonSides(1);
      expect(useSketchStore.getState().polygonSides).toBe(3);
      store.setPolygonSides(100);
      expect(useSketchStore.getState().polygonSides).toBe(64);
    });

    it('creates a polygon in 2 clicks atomically with undo/redo and origin snap', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startPolygon();

      store.setCursor([0, 0, 0], 'endpoint');
      store.addPoint([0, 0, 0]);
      expect(useSketchStore.getState().draft).toHaveLength(1);

      store.setCursor([20, 0, 0], 'free');
      store.addPoint([20, 0, 0]);
      expect(useSketchStore.getState().draft).toHaveLength(0);
      expect(useSketchStore.getState().mode).toBe('draw');

      const sk = activeSketch()!;
      expect(sk.circles).toHaveLength(1);
      expect(sk.circles[0].construction).toBe(true);
      expect(sk.lines).toHaveLength(6);
      expect(sk.lines.every((l) => !l.construction)).toBe(true);
      expect(
        Object.values(sk.constraints).some(
          (c) => c.kind === 'coincident' && c.refs.includes(ORIGIN_POINT_ID) && c.refs.includes(sk.circles[0].centerId!),
        ),
      ).toBe(true);

      // Single undo removes entire polygon cleanly
      useDocumentStore.getState().undo();
      const undone = activeSketch()!;
      expect(undone.lines).toHaveLength(0);
      expect(undone.circles).toHaveLength(0);
      expect(Object.keys(undone.constraints)).toHaveLength(0);

      // Single redo restores entire polygon cleanly
      useDocumentStore.getState().redo();
      const redone = activeSketch()!;
      expect(redone.lines).toHaveLength(6);
      expect(redone.circles).toHaveLength(1);
    });

    it('supports locked diameter entry and attaches a driving diameter dimension', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startPolygon();
      store.setPolygonMode('circumscribed');
      store.setPolygonSides(5);

      store.setCursor([10, 10, 0], 'free');
      store.addPoint([10, 10, 0]);
      store.setCursor([15, 10, 0], 'free');
      store.setLockLength(40);
      store.commitLockedPoint();

      const sk = activeSketch()!;
      const ctx = parameterContext(useDocumentStore.getState().document);
      expect(sk.lines).toHaveLength(5);
      expect(sk.circles).toHaveLength(1);
      expect(sk.circles[0].construction).toBe(true);
      const dims = Object.values(sk.dimensions);
      expect(dims).toHaveLength(1);
      expect(dims[0].kind).toBe('diameter');
      expect(dims[0].refs).toEqual([sk.circles[0].id]);
      expect(lengthMm(dims[0].expr, ctx)).toBeCloseTo(40, 4);

      // Radius of reference circle = 20mm (diameter 40mm), edge midpoints lie 20mm from center [10, 10]
      for (const ln of sk.lines) {
        const { start, end } = lineUv(ln, ctx);
        const mx = (start[0] + end[0]) * 0.5;
        const my = (start[1] + end[1]) * 0.5;
        expect(Math.hypot(mx - 10, my - 10)).toBeCloseTo(20, 3);
      }
    });
  });

  describe('planegcs solver integrity', () => {
    it.each([
      ['inscribed', 3],
      ['inscribed', 4],
      ['inscribed', 5],
      ['inscribed', 6],
      ['inscribed', 8],
      ['circumscribed', 3],
      ['circumscribed', 4],
      ['circumscribed', 6],
      ['circumscribed', 8],
    ] as const)('solves %s %d-gon cleanly with zero conflicts and exact 4 DOFs', (mode, sides) => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startPolygon();
      store.setPolygonMode(mode);
      store.setPolygonSides(sides);
      store.addPoint([5, 5, 0]);
      store.addPoint([25, 10, 0]);

      const feature = useDocumentStore.getState().document.features.find((f) => f.type === 'sketch')!;
      const sk = readSketch(feature)!;
      const solved = solveSketchParams(
        {
          plane: sk.plane,
          lines: sk.lines,
          circles: sk.circles,
          arcs: sk.arcs,
          splines: sk.splines,
          entities: sk.entities,
          constraints: sk.constraints,
          dimensions: sk.dimensions,
          solved: sk.solved,
        },
        parameterContext(useDocumentStore.getState().document),
      );
      expect(solved.result.status).toBe('ok');
      expect(solved.result.conflicting).toHaveLength(0);
      expect(solved.result.redundant).toHaveLength(0);
      expect(solved.result.dof).toBe(4);
    });

    it('keeps inscribed and circumscribed polygons regular when dragging a vertex or changing diameter', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startPolygon();
      store.setPolygonMode('inscribed');
      store.setPolygonSides(6);
      store.setCursor([0, 0, 0], 'endpoint');
      store.addPoint([0, 0, 0]);
      store.setCursor([20, 0, 0], 'free');
      store.addPoint([20, 0, 0]);

      let sk = activeSketch()!;
      const p0Id = sk.lines[0].p1;
      const cirId = sk.circles[0].id;

      // Drag vertex 0 outward & rotated -> entire hexagon scales & rotates symmetrically around origin
      useDocumentStore.getState().dispatch({
        type: 'sketch.moveEntities',
        version: 1,
        params: {
          sketch: sk.id,
          targets: [{ pointId: p0Id, x: 0, y: 30 }],
        },
        meta: { source: 'test', label: 'Drag Polygon Vertex' },
      });

      sk = activeSketch()!;
      const ctx = parameterContext(useDocumentStore.getState().document);
      const cUv = sk.solved[sk.circles[0].centerId!];
      expect(cUv[0]).toBeCloseTo(0, 4);
      expect(cUv[1]).toBeCloseTo(0, 4);
      for (const ln of sk.lines) {
        const ends = lineUv(ln, ctx);
        expect(Math.hypot(ends.end[0] - ends.start[0], ends.end[1] - ends.start[1])).toBeCloseTo(30, 2);
      }

      // Add and change a driving diameter dimension on the construction circle
      useDocumentStore.getState().dispatch({
        type: 'sketch.addDimension',
        version: 1,
        params: {
          sketch: sk.id,
          kind: 'diameter',
          refs: [cirId],
          expr: '80 mm',
          driving: true,
        },
        meta: { source: 'test', label: 'Set Polygon Diameter' },
      });

      sk = activeSketch()!;
      const ctx2 = parameterContext(useDocumentStore.getState().document);
      for (const ln of sk.lines) {
        const ends = lineUv(ln, ctx2);
        expect(Math.hypot(ends.end[0] - ends.start[0], ends.end[1] - ends.start[1])).toBeCloseTo(40, 2);
      }
    });

    it('keeps circumscribed polygon sides tangent when changing diameter', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startPolygon();
      store.setPolygonMode('circumscribed');
      store.setPolygonSides(6);
      store.setCursor([0, 0, 0], 'endpoint');
      store.addPoint([0, 0, 0]);
      store.setCursor([10, 0, 0], 'free');
      store.addPoint([10, 0, 0]);

      let sk = activeSketch()!;
      const cirId = sk.circles[0].id;
      useDocumentStore.getState().dispatch({
        type: 'sketch.addDimension',
        version: 1,
        params: {
          sketch: sk.id,
          kind: 'diameter',
          refs: [cirId],
          expr: '50 mm',
          driving: true,
        },
        meta: { source: 'test', label: 'Resize Circumscribed Polygon' },
      });

      sk = activeSketch()!;
      const ctx = parameterContext(useDocumentStore.getState().document);
      const expectedSide = 2 * 25 * Math.tan(Math.PI / 6);
      for (const ln of sk.lines) {
        const ends = lineUv(ln, ctx);
        expect(Math.hypot(ends.end[0] - ends.start[0], ends.end[1] - ends.start[1])).toBeCloseTo(expectedSide, 2);
      }
    });

    it('marks internal polygon equal/coincident/pointOnCurve/tangent constraints as hidden while keeping origin snap visible', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startPolygon();
      store.setPolygonMode('inscribed');
      store.setPolygonSides(6);
      store.setCursor([0, 0, 0], 'endpoint');
      store.addPoint([0, 0, 0]);
      store.setCursor([20, 0, 0], 'free');
      store.addPoint([20, 0, 0]);

      const sk = activeSketch()!;
      const cons = Object.values(sk.constraints);
      const originSnap = cons.find((c) => c.refs.includes(ORIGIN_POINT_ID));
      expect(originSnap).toBeDefined();
      expect(originSnap?.hidden).toBeUndefined();

      const internal = cons.filter((c) => !c.refs.includes(ORIGIN_POINT_ID));
      expect(internal.length).toBeGreaterThanOrEqual(6 + 5 + 6);
      expect(internal.every((c) => c.hidden === true)).toBe(true);
    });

    it('expands/contracts without translating or spinning when dragging an outer edge or vertex, and translates when dragging centerpoint', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startPolygon();
      store.setPolygonMode('inscribed');
      store.setPolygonSides(6);
      store.setCursor([10, 10, 0], 'free');
      store.addPoint([10, 10, 0]);
      store.setCursor([30, 10, 0], 'free');
      store.addPoint([30, 10, 0]);
      // Exit draw mode so interactive dragging is active
      store.cancel();

      let sk = activeSketch()!;
      const cirId = sk.circles[0].id;
      const centerId = sk.circles[0].centerId!;
      const edgeId = sk.lines[0].id;
      const p0Id = sk.lines[0].p1!;
      const p1Id = sk.lines[0].p2!;
      const initialV0 = [...sk.solved[p0Id]];
      const initialAngle = Math.atan2(initialV0[1] - 10, initialV0[0] - 10);

      // 1. Drag outer edge (slightly off-angle) -> expands to 2x radius, stays centered at [10, 10], zero spin
      const edgeMid = [
        (sk.solved[p0Id][0] + sk.solved[p1Id][0]) * 0.5,
        (sk.solved[p0Id][1] + sk.solved[p1Id][1]) * 0.5,
      ] as [number, number];
      const dx = edgeMid[0] - 10;
      const dy = edgeMid[1] - 10;
      expect(useSketchStore.getState().startDragEntity(sk.id, edgeId, edgeMid)).toBe(true);
      useSketchStore.getState().updateDragEntity([10 + dx * 2 + 5, 10 + dy * 2 - 4]);
      useSketchStore.getState().commitDragEntity();

      sk = activeSketch()!;
      expect(sk.solved[centerId][0]).toBeCloseTo(10, 3);
      expect(sk.solved[centerId][1]).toBeCloseTo(10, 3);
      expect(sk.solved[cirId][2]).toBeGreaterThan(35);
      const afterEdgeV0 = sk.solved[p0Id];
      expect(Math.atan2(afterEdgeV0[1] - 10, afterEdgeV0[0] - 10)).toBeCloseTo(initialAngle, 3);

      // 2. Drag vertex -> scales without moving center or spinning
      const v0Now: [number, number] = [afterEdgeV0[0], afterEdgeV0[1]];
      expect(useSketchStore.getState().startDragEntity(sk.id, p0Id, v0Now)).toBe(true);
      useSketchStore.getState().updateDragEntity([10 + (v0Now[0] - 10) * 0.5, 10 + (v0Now[1] - 10) * 0.5 + 3]);
      useSketchStore.getState().commitDragEntity();

      sk = activeSketch()!;
      expect(sk.solved[centerId][0]).toBeCloseTo(10, 3);
      expect(sk.solved[centerId][1]).toBeCloseTo(10, 3);
      const afterVertV0 = sk.solved[p0Id];
      expect(Math.atan2(afterVertV0[1] - 10, afterVertV0[0] - 10)).toBeCloseTo(initialAngle, 3);

      // 3. Drag centerpoint -> translates whole polygon without changing size OR orientation
      const rBeforeMove = sk.solved[cirId][2];
      const angleBeforeMove = Math.atan2(sk.solved[p0Id][1] - 10, sk.solved[p0Id][0] - 10);
      const vertexOffsets = sk.lines.map((ln) => {
        const p = sk.solved[ln.p1!];
        return [p[0] - 10, p[1] - 10] as [number, number];
      });
      expect(useSketchStore.getState().startDragEntity(sk.id, centerId, [10, 10])).toBe(true);
      useSketchStore.getState().updateDragEntity([40, -15]);
      useSketchStore.getState().commitDragEntity();

      sk = activeSketch()!;
      expect(sk.solved[centerId][0]).toBeCloseTo(40, 3);
      expect(sk.solved[centerId][1]).toBeCloseTo(-15, 3);
      expect(sk.solved[cirId][2]).toBeCloseTo(rBeforeMove, 2);
      const angleAfterMove = Math.atan2(sk.solved[p0Id][1] - (-15), sk.solved[p0Id][0] - 40);
      expect(angleAfterMove).toBeCloseTo(angleBeforeMove, 3);
      for (let i = 0; i < sk.lines.length; i += 1) {
        const p = sk.solved[sk.lines[i].p1!];
        expect(p[0] - 40).toBeCloseTo(vertexOffsets[i][0], 2);
        expect(p[1] - (-15)).toBeCloseTo(vertexOffsets[i][1], 2);
      }
    });

    it('does not treat an unrelated spline as a polygon scale drag', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startPolygon();
      store.setPolygonMode('inscribed');
      store.setPolygonSides(6);
      store.setCursor([50, 0, 0], 'free');
      store.addPoint([50, 0, 0]);
      store.setCursor([70, 0, 0], 'free');
      store.addPoint([70, 0, 0]);
      store.cancel();

      store.startSpline();
      store.addPoint([-40, -20, 0]);
      store.addPoint([-20, 10, 0]);
      store.addPoint([0, -15, 0]);
      store.addPoint([-30, -25, 0]);
      store.finishSpline();
      store.cancel();

      let sk = activeSketch()!;
      const cirId = sk.circles[0].id;
      const centerId = sk.circles[0].centerId!;
      const splineId = sk.splines[0].id;
      const rBefore = sk.solved[cirId][2];
      const centerBefore = [...sk.solved[centerId]];
      const vertexBefore = sk.lines.map((ln) => [...sk.solved[ln.p1!]] as [number, number]);

      expect(findPolygonForDrag(sk.entities, sk.constraints, splineId)).toBeNull();
      expect(store.startDragEntity(sk.id, splineId, [-20, 10])).toBe(true);
      expect(useSketchStore.getState().dragSession?.polygonDrag).toBeFalsy();
      store.updateDragEntity([-10, 20], null); // +10, +10
      store.commitDragEntity();

      sk = activeSketch()!;
      expect(sk.solved[cirId][2]).toBeCloseTo(rBefore, 3);
      expect(sk.solved[centerId][0]).toBeCloseTo(centerBefore[0], 3);
      expect(sk.solved[centerId][1]).toBeCloseTo(centerBefore[1], 3);
      for (let i = 0; i < sk.lines.length; i += 1) {
        const pid = sk.lines[i].p1!;
        expect(sk.solved[pid][0]).toBeCloseTo(vertexBefore[i][0], 2);
        expect(sk.solved[pid][1]).toBeCloseTo(vertexBefore[i][1], 2);
      }
      expect(sk.splines[0].points[0][0]).toBeCloseTo(-30, 2);
      expect(sk.splines[0].points[0][1]).toBeCloseTo(-10, 2);
    });

    it('findPolygonForDrag returns translate for center and null for foreign entities', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startPolygon();
      store.setPolygonMode('inscribed');
      store.setPolygonSides(6);
      store.addPoint([0, 0, 0]);
      store.addPoint([20, 0, 0]);
      store.cancel();

      store.startSpline();
      store.addPoint([40, 0, 0]);
      store.addPoint([50, 10, 0]);
      store.addPoint([60, 0, 0]);
      store.finishSpline();
      store.cancel();

      const sk = activeSketch()!;
      const cirId = sk.circles[0].id;
      const centerId = sk.circles[0].centerId!;
      const edgeId = sk.lines[0].id;
      const vertexId = sk.lines[0].p1!;
      const splineId = sk.splines[0].id;

      expect(findPolygonForDrag(sk.entities, sk.constraints, centerId)?.motion).toBe('translate');
      expect(findPolygonForDrag(sk.entities, sk.constraints, edgeId)?.motion).toBe('scale');
      expect(findPolygonForDrag(sk.entities, sk.constraints, vertexId)?.motion).toBe('scale');
      expect(findPolygonForDrag(sk.entities, sk.constraints, cirId)?.motion).toBe('scale');
      expect(findPolygonForDrag(sk.entities, sk.constraints, splineId)).toBeNull();
    });
  });

  describe('loops & 3D extrusion', () => {
    it('produces a single closed loop (ignoring construction circle) and extrudes via SMLib', async () => {
      const adapter = new SMLibKernelAdapter();
      await adapter.init();

      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startPolygon();
      store.setPolygonMode('inscribed');
      store.setPolygonSides(6);
      store.addPoint([0, 0, 0]);
      store.addPoint([20, 0, 0]);

      const doc = useDocumentStore.getState().document;
      const loops = documentLoops(doc);
      expect(loops).toHaveLength(1);
      expect(loops[0].lineIds).toHaveLength(6);

      const area2D = shoelaceArea(loops[0].uv);
      // Regular hexagon of circumradius 20 has area (3 * sqrt(3) / 2) * 20^2 = 1039.23
      expect(area2D).toBeCloseTo(((3 * Math.sqrt(3)) / 2) * 400, 1);

      useDocumentStore.getState().dispatch({
        type: 'solid.extrude',
        version: 1,
        params: {
          profiles: [{ sketch: loops[0].sketchId, lines: loops[0].lineIds }],
          distance: '15',
          span: 'one',
          operation: 'new',
        },
        meta: { source: 'test', label: 'Extrude Polygon' },
      });

      const result = regenerateDocument(useDocumentStore.getState().document, adapter);
      expect(result.solids).toHaveLength(1);
      expect(result.solids[0].volume).toBeGreaterThan(0);
      expect(result.solids[0].volume).toBeCloseTo(area2D * 15, -2);
    });
  });
});
