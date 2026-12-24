import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import './extrudeTool';
import './extrudeEval';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext, toExpression } from '../core/expressions/parameters';
import { lineUv, readSketch } from '../sketch/model';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { useSelectionStore } from '../session/selection';
import { useChamferStore } from './chamferSession';
import { effectiveFaceBinding, useExtrudeStore } from './session';
import { loopsForProfiles } from './extrude';
import type { ExtrudeProfile } from './extrude';
import { canSketchEdgeMove, findFaceBinding, solveSketchForFaceDrag } from './sketchFaceLink';

/**
 * Build a K-like sketch with:
 * - Left vertical stem: (0,0)-(25,0)-(25,100)-(0,100)
 * - Upper-right 45° arm: left wall (25,55)->(70,100), top (70,100)->(95,100), right wall (95,100)->(45,50)
 * Optionally constrain the two tops collinear, or lock the arm top with a driving dimension.
 */
function buildKDocument(opts: { collinearTops?: boolean; lockHeightDim?: boolean } = {}) {
  const { dispatch } = useDocumentStore.getState();
  dispatch({
    type: 'sketch.create',
    version: 1,
    params: { id: 'sk_k', plane: 'xy' },
    meta: { source: 'test' },
  });

  const pts: [number, number][] = [
    [0, 0],
    [25, 0],
    [25, 45],
    [70, 0],
    [95, 0],
    [45, 50],
    [95, 100],
    [70, 100],
    [25, 55],
    [25, 100],
    [0, 100],
  ];

  const lineIds: string[] = [];
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: 'sk_k',
        plane: 'xy',
        start: a,
        length: `${len.toFixed(6)} mm`,
        angle: `${deg.toFixed(6)} deg`,
      },
      meta: { source: 'test' },
    });
    const sk = readSketch(useDocumentStore.getState().document.features[0])!;
    lineIds.push(sk.lines[sk.lines.length - 1].id);
  }

  // Coincident loop corners + keep base fixed + horizontal tops + vertical stem walls
  const constraints: Record<string, { id: string; kind: string; refs: string[] }> = {};
  for (let i = 0; i < lineIds.length; i += 1) {
    const cur = lineIds[i];
    const next = lineIds[(i + 1) % lineIds.length];
    constraints[`c_coinc_${i}`] = { id: `c_coinc_${i}`, kind: 'coincident', refs: [`${cur}_p2`, `${next}_p1`] };
  }
  // Fix bottom stem & notch vertices
  constraints.c_fix_0 = { id: 'c_fix_0', kind: 'fix', refs: [`${lineIds[0]}_p1`] };
  constraints.c_fix_1 = { id: 'c_fix_1', kind: 'fix', refs: [`${lineIds[0]}_p2`] };
  constraints.c_fix_notch = { id: 'c_fix_notch', kind: 'fix', refs: [`${lineIds[5]}_p1`] };
  constraints.c_fix_vnotch = { id: 'c_fix_vnotch', kind: 'fix', refs: [`${lineIds[7]}_p2`] };
  // Horizontal arm top (lineIds[6]: (95,100)->(70,100)) and stem top (lineIds[9]: (25,100)->(0,100))
  constraints.c_h_arm = { id: 'c_h_arm', kind: 'horizontal', refs: [lineIds[6]] };
  constraints.c_h_stem = { id: 'c_h_stem', kind: 'horizontal', refs: [lineIds[9]] };
  // Vertical stem walls (lineIds[8]: (25,55)->(25,100), lineIds[10]: (0,100)->(0,0))
  constraints.c_v_stem_r = { id: 'c_v_stem_r', kind: 'vertical', refs: [lineIds[8]] };
  constraints.c_v_stem_l = { id: 'c_v_stem_l', kind: 'vertical', refs: [lineIds[10]] };

  if (opts.collinearTops) {
    constraints.c_col_tops = { id: 'c_col_tops', kind: 'collinear', refs: [lineIds[6], lineIds[9]] };
  }

  const dimensions: Record<string, unknown> = {};
  if (opts.lockHeightDim) {
    dimensions.d_height = {
      id: 'd_height',
      kind: 'distance',
      refs: [lineIds[0], lineIds[6]],
      expr: toExpression('100 mm', 'length'),
      driving: true,
    };
  }

  dispatch({
    type: 'feature.update',
    version: 1,
    params: {
      id: 'sk_k',
      params: {
        constraints,
        ...(opts.lockHeightDim ? { dimensions } : {}),
      },
    },
    meta: { source: 'test' },
  });

  dispatch({
    type: 'solid.extrude',
    version: 1,
    params: {
      profiles: [{ sketch: 'sk_k', lines: lineIds }],
      distance: '20',
      span: 'one',
      operation: 'new',
    },
    meta: { source: 'test' },
  });

  const doc = useDocumentStore.getState().document;
  const extrudeFeat = doc.features[1];
  const bodyId = String(extrudeFeat.params.body);
  return {
    doc,
    bodyId,
    extrudeFeat,
    armTopLineId: lineIds[6],
    stemTopLineId: lineIds[9],
    armTopFace: {
      bodyId,
      faceName: `${extrudeFeat.id}/side.armTop`,
      origin: [82.5, 100, 10] as [number, number, number],
      normal: [0, 1, 0] as [number, number, number],
    },
  };
}

describe('Push / Pull modes (Auto, Constrained, New Offset) and Extrude switch', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clearRegions();
    useSelectionStore.getState().setFace(null);
    useExtrudeStore.getState().close();
  });

  it('slides free 45° K-arm walls cleanly and moves collinear stem top together in Auto mode', () => {
    const { doc, armTopFace, armTopLineId, stemTopLineId } = buildKDocument({ collinearTops: true });
    const ctx = parameterContext(doc);
    const binding = findFaceBinding(doc, armTopFace);
    expect(binding?.kind).toBe('sketch-curve');
    if (!binding || binding.kind !== 'sketch-curve') return;

    expect(canSketchEdgeMove(binding, ctx)).toBe(true);
    const { solvedParams, result } = solveSketchForFaceDrag(binding, 28, ctx, {
      allowDimensionEdit: false,
      slideAlongAdjacent: true,
    });
    expect(result.status === 'ok' || result.status === 'redundant').toBe(true);

    const armLine = solvedParams.lines!.find((l) => l.id === armTopLineId)!;
    const stemLine = solvedParams.lines!.find((l) => l.id === stemTopLineId)!;
    const armUv = lineUv(armLine, ctx);
    const stemUv = lineUv(stemLine, ctx);

    // Arm top moved up by +28 mm AND slid right by +28 mm along 45° walls: (95,100)->(123,128), (70,100)->(98,128)
    expect(armUv.start[0]).toBeCloseTo(123, 0);
    expect(armUv.start[1]).toBeCloseTo(128, 0);
    expect(armUv.end[0]).toBeCloseTo(98, 0);
    expect(armUv.end[1]).toBeCloseTo(128, 0);
    // Collinear left stem top came up to y = 128 too!
    expect(stemUv.start[1]).toBeCloseTo(128, 0);
    expect(stemUv.end[1]).toBeCloseTo(128, 0);
  });

  it('auto-breaks away to tip Offset Face when the sketch edge is locked by a dimension', () => {
    const { doc, armTopFace } = buildKDocument({ lockHeightDim: true });
    const binding = findFaceBinding(doc, armTopFace);
    expect(binding?.kind).toBe('sketch-curve');
    if (!binding || binding.kind !== 'sketch-curve') return;
    expect(canSketchEdgeMove(binding, parameterContext(doc))).toBe(false);

    useSelectionStore.getState().clickFace(armTopFace, false);
    useExtrudeStore.getState().open();
    const s = useExtrudeStore.getState();
    expect(s.pullMode).toBe('push-pull');
    expect(s.offsetType).toBe('auto');
    expect(s.sketchFreeToMove).toBe(false);
    // Auto breaks away -> effectiveFaceBinding is null (tip-level Offset Face)
    expect(effectiveFaceBinding(s)).toBeNull();

    // Switching explicitly to Constrained drives the sketch & dimension
    s.setOffsetType('constrained');
    expect(effectiveFaceBinding(useExtrudeStore.getState())?.kind).toBe('sketch-curve');

    // Switching to New Offset forces tip-level Offset Face
    useExtrudeStore.getState().setOffsetType('new-offset');
    expect(effectiveFaceBinding(useExtrudeStore.getState())).toBeNull();

    // Switching to Extrude forces straight face extrusion
    useExtrudeStore.getState().setPullMode('extrude');
    expect(effectiveFaceBinding(useExtrudeStore.getState())).toBeNull();
  });

  it('commits Extrude mode on a slanted face as a straight prism (creating a step, not sliding walls)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const kProfile: [number, number][] = [
      [0, 0],
      [25, 0],
      [25, 45],
      [70, 0],
      [95, 0],
      [45, 50],
      [95, 100],
      [70, 100],
      [25, 55],
      [25, 100],
      [0, 100],
    ];
    const base = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: kProfile, holes: [] }],
      { start: 0, end: 20, both: false },
    );
    const baseTable = adapter.index(base);
    const baseTess = adapter.tessellateSolid('body_k', base, baseTable);
    const armTop = baseTess.faces.find((f) => {
      const p = f.positions;
      let cx = 0;
      let cy = 0;
      for (let i = 0; i + 2 < p.length; i += 3) {
        cx += p[i];
        cy += p[i + 1];
      }
      const n = p.length / 3;
      return f.normals[1] > 0.99 && cy / n > 99 && cx / n > 60;
    });
    expect(armTop).toBeDefined();

    // Straight extrusion along normal (0, 1, 0) by +28 mm keeps maxX at 95 (straight up, NOT sliding to 123!)
    const tool = adapter.extrudeNamedFace(base, armTop!.faceName ?? '', 28, [82.5, 100, 10]);
    const joined = adapter.fuseFlush(base, tool);
    const joinedTess = adapter.tessellateSolid('body_k', joined, adapter.index(joined));
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const f of joinedTess.faces) {
      for (let i = 0; i + 2 < f.positions.length; i += 3) {
        if (f.positions[i] > maxX) maxX = f.positions[i];
        if (f.positions[i + 1] > maxY) maxY = f.positions[i + 1];
      }
    }
    expect(maxY).toBeCloseTo(128, 1);
    expect(maxX).toBeCloseTo(95, 1);
  });

  it('opens full Edit Extrude by default on cap face with 1-click switch to New Offset or New Extrude', () => {
    const { bodyId, extrudeFeat } = buildKDocument();
    const capFace = {
      bodyId,
      faceName: `${extrudeFeat.id}/xy.cap.end`,
      origin: [10, 50, 20] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    useSelectionStore.getState().clickFace(capFace, false);
    useExtrudeStore.getState().open();

    const s = useExtrudeStore.getState();
    // Default: opens full Edit Extrude with the previous distance (20) already populated!
    expect(s.active).toBe(true);
    expect(s.editingId).toBe(extrudeFeat.id);
    expect(s.distance).toBe('20');
    expect(s.editOriginFace).not.toBeNull();

    // 1-click switch to New Extrude exits Edit Extrude and creates a brand-new extrusion off that face
    s.branchFromEdit('extrude');
    const branched = useExtrudeStore.getState();
    expect(branched.active).toBe(true);
    expect(branched.editingId).toBeNull();
    expect(branched.pullMode).toBe('extrude');
    branched.setOperation('new');
    branched.setDistance('10', 'type');
    branched.commit();

    const docAfterNew = useDocumentStore.getState().document;
    expect(docAfterNew.features).toHaveLength(3);
    expect(docAfterNew.features[2].params.faceMode).toBe('extrude');
    expect(docAfterNew.features[2].params.operation).toBe('new');
  });

  it('does NOT open Edit Extrude or bind cap when pressing Q on the fixed sketch-plane cap (e.g. spandrel .cap.start)', () => {
    const { doc, bodyId, extrudeFeat } = buildKDocument();
    // Positive one-sided extrude (distance = +20 along +Z):
    // .cap.start sits on the fixed sketch plane (z = 0, normal = -Z) and does not move when Extrude distance changes.
    const fixedStartCap = {
      bodyId,
      faceName: `${extrudeFeat.id}/xy.cap.start`,
      origin: [10, 50, 0] as [number, number, number],
      normal: [0, 0, -1] as [number, number, number],
    };
    expect(findFaceBinding(doc, fixedStartCap)).toBeNull();

    useSelectionStore.getState().clickFace(fixedStartCap, false);
    useExtrudeStore.getState().open();

    const s = useExtrudeStore.getState();
    expect(s.active).toBe(true);
    expect(s.editingId).toBeNull();
    expect(s.faceBinding).toBeNull();
    expect(s.face?.faceName).toBe(fixedStartCap.faceName);
  });

  it('matches .cap.start (not .cap.end) as the moving cap when a one-sided extrude has negative distance', () => {
    const { bodyId, extrudeFeat } = buildKDocument();
    // Flip extrude to negative distance (-20 along -Z): .cap.start is now the moving end cap, .cap.end is fixed at z=0.
    useDocumentStore.getState().dispatch({
      type: 'feature.update',
      version: 1,
      params: { id: extrudeFeat.id, params: { distance: '-20' } },
      meta: { source: 'test' },
    });
    const doc = useDocumentStore.getState().document;

    const fixedEndCap = {
      bodyId,
      faceName: `${extrudeFeat.id}/xy.cap.end`,
      origin: [10, 50, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    expect(findFaceBinding(doc, fixedEndCap)).toBeNull();
    useSelectionStore.getState().clickFace(fixedEndCap, false);
    useExtrudeStore.getState().open();
    expect(useExtrudeStore.getState().editingId).toBeNull();
    expect(useExtrudeStore.getState().face?.faceName).toBe(fixedEndCap.faceName);
    useExtrudeStore.getState().close();

    const movingStartCap = {
      bodyId,
      faceName: `${extrudeFeat.id}/xy.cap.start`,
      origin: [10, 50, -20] as [number, number, number],
      normal: [0, 0, -1] as [number, number, number],
    };
    expect(findFaceBinding(doc, movingStartCap)?.kind).toBe('cap');
    useSelectionStore.getState().clickFace(movingStartCap, false);
    useExtrudeStore.getState().open();
    expect(useExtrudeStore.getState().editingId).toBe(extrudeFeat.id);
    expect(useExtrudeStore.getState().distance).toBe('-20');
  });

  it('auto-routes to tip New Offset once downstream features exist on the body, while Constrained still drives the sketch', () => {
    const { bodyId, extrudeFeat, armTopFace } = buildKDocument();

    // Without downstream features, Auto on a free wall drives the tip sketch directly
    useSelectionStore.getState().clickFace(armTopFace, false);
    useExtrudeStore.getState().open();
    expect(useExtrudeStore.getState().bindingAtTip).toBe(true);
    expect(effectiveFaceBinding(useExtrudeStore.getState())?.kind).toBe('sketch-curve');
    useExtrudeStore.getState().close();

    // Add a downstream Chamfer on the same body
    const chamferId = 'feat_chamfer_after';
    useDocumentStore.setState((state) => ({
      document: {
        ...state.document,
        features: [
          ...state.document.features,
          {
            id: chamferId,
            type: 'solid.chamfer',
            typeVersion: 1,
            name: 'Chamfer 1',
            suppressed: false,
            params: {
              body: bodyId,
              distance1: { expr: '2 mm', unit: 'length' },
              mode: 'equal',
              edges: [{ body: bodyId, edge: `E{${extrudeFeat.id}/xy.cap.end | ${extrudeFeat.id}/xy.side.posY}` }],
            },
            refs: {},
            status: 'ok',
            outputs: { bodies: [bodyId] },
          },
        ],
      },
    }));

    // 1. Pulling the earlier extrude side wall in Auto now routes to tip New Offset (never jumps back in time)
    useSelectionStore.getState().clickFace(armTopFace, false);
    useExtrudeStore.getState().open();
    const afterChamfer = useExtrudeStore.getState();
    expect(afterChamfer.active).toBe(true);
    expect(afterChamfer.offsetType).toBe('auto');
    expect(afterChamfer.bindingAtTip).toBe(false);
    expect(afterChamfer.faceBinding?.kind).toBe('sketch-curve');
    expect(effectiveFaceBinding(afterChamfer)).toBeNull();

    // Explicitly switching to Constrained still lets the user drive the originating sketch
    afterChamfer.setOffsetType('constrained');
    expect(effectiveFaceBinding(useExtrudeStore.getState())?.kind).toBe('sketch-curve');
    useExtrudeStore.getState().close();

    // 2. Pressing Q on the Chamfer face opens tip Push/Pull instead of rolling back into Edit Chamfer
    const chamferFace = {
      bodyId,
      faceName: `${chamferId}/blend(${extrudeFeat.id}/xy.cap.end+${extrudeFeat.id}/xy.side.posY)`,
      origin: [50, 99, 19] as [number, number, number],
      normal: [0, 0.7071, 0.7071] as [number, number, number],
    };
    useSelectionStore.getState().clickFace(chamferFace, false);
    useExtrudeStore.getState().open();
    expect(useChamferStore.getState().active).toBe(false);
    expect(useExtrudeStore.getState().active).toBe(true);
    expect(useExtrudeStore.getState().editingId).toBeNull();
    expect(useExtrudeStore.getState().face?.faceName).toBe(chamferFace.faceName);
  });

  it('preserves geometrically touching sketch corners (no explicit coincident constraint) during Push/Pull face drag', () => {
    const { dispatch } = useDocumentStore.getState();
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_l', plane: 'xy' },
      meta: { source: 'test' },
    });

    // L-shape whose inner corner (0, 30) and bottom split (0, 0) touch geometrically
    // without explicit coincident constraints (e.g. after Trim on overlapping rectangles).
    const segs: [[number, number], [number, number]][] = [
      [[0, 0], [40, 0]],
      [[40, 0], [40, 100]],
      [[40, 100], [0, 100]],
      [[0, 100], [0, 30]],
      [[0, 30], [-60, 30]],
      [[-60, 30], [-60, 0]],
      [[-60, 0], [0, 0]],
    ];
    const ids: string[] = [];
    for (const [a, b] of segs) {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: {
          sketch: 'sk_l',
          plane: 'xy',
          start: a,
          length: `${len} mm`,
          angle: `${deg} deg`,
        },
        meta: { source: 'test' },
      });
      const sk = readSketch(useDocumentStore.getState().document.features[0])!;
      ids.push(sk.lines[sk.lines.length - 1].id);
    }

    // Add horizontal/vertical + coincident constraints everywhere EXCEPT the trimmed corners
    // (ids[3]_p2 <-> ids[4]_p1 at (0, 30) and ids[6]_p2 <-> ids[0]_p1 at (0, 0)).
    const constraints: Record<string, { id: string; kind: string; refs: string[] }> = {
      c_h0: { id: 'c_h0', kind: 'horizontal', refs: [ids[0]] },
      c_v1: { id: 'c_v1', kind: 'vertical', refs: [ids[1]] },
      c_h2: { id: 'c_h2', kind: 'horizontal', refs: [ids[2]] },
      c_h4: { id: 'c_h4', kind: 'horizontal', refs: [ids[4]] },
      c_v5: { id: 'c_v5', kind: 'vertical', refs: [ids[5]] },
      c_h6: { id: 'c_h6', kind: 'horizontal', refs: [ids[6]] },
      c_01: { id: 'c_01', kind: 'coincident', refs: [`${ids[0]}_p2`, `${ids[1]}_p1`] },
      c_12: { id: 'c_12', kind: 'coincident', refs: [`${ids[1]}_p2`, `${ids[2]}_p1`] },
      c_23: { id: 'c_23', kind: 'coincident', refs: [`${ids[2]}_p2`, `${ids[3]}_p1`] },
      c_45: { id: 'c_45', kind: 'coincident', refs: [`${ids[4]}_p2`, `${ids[5]}_p1`] },
      c_56: { id: 'c_56', kind: 'coincident', refs: [`${ids[5]}_p2`, `${ids[6]}_p1`] },
    };
    const skParams = useDocumentStore.getState().document.features[0].params as Record<string, unknown>;
    dispatch({
      type: 'feature.update',
      version: 1,
      params: { id: 'sk_l', params: { ...skParams, constraints } },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk_l', plane: 'xy', lines: ids, at: [-20, 15] }],
        distance: '50 mm',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });

    const doc = useDocumentStore.getState().document;
    const extrudeFeat = doc.features[1];
    const bodyId = extrudeFeat.outputs?.bodies?.[0] ?? 'body_1';
    const ctx = parameterContext(doc);

    // Pick the inner shelf face (ids[4]: y=30, normal +Y) and push it down by -5 mm
    const binding = findFaceBinding(doc, {
      bodyId,
      faceName: `${extrudeFeat.id}/xy.side.posY`,
      origin: [-30, 30, 25],
      normal: [0, 1, 0],
    });
    expect(binding?.kind).toBe('sketch-curve');
    if (binding?.kind !== 'sketch-curve') return;

    expect(canSketchEdgeMove(binding, ctx)).toBe(true);
    const { solvedParams, result } = solveSketchForFaceDrag(binding, -5, ctx, {
      allowDimensionEdit: false,
      slideAlongAdjacent: true,
    });
    expect(result.status === 'ok' || result.status === 'redundant').toBe(true);

    // Temporary coincident constraints must not leak into saved constraints
    expect(Object.keys(solvedParams.constraints ?? {}).some((k) => k.startsWith('__faceDrag_'))).toBe(false);

    // Both the dragged shelf (ids[4]) AND the adjacent untied riser endpoint (ids[3]_p2) must move to y = 25
    const shelfUv = lineUv(solvedParams.lines!.find((l) => l.id === ids[4])!, ctx);
    const riserUv = lineUv(solvedParams.lines!.find((l) => l.id === ids[3])!, ctx);
    expect(shelfUv.start[1]).toBeCloseTo(25, 3);
    expect(shelfUv.end[1]).toBeCloseTo(25, 3);
    expect(riserUv.end[0]).toBeCloseTo(0, 3);
    expect(riserUv.end[1]).toBeCloseTo(25, 3);

    // The extruded profile must remain a single closed loop
    const solvedDoc = {
      ...doc,
      rollbackIndex: null,
      features: doc.features.map((f) =>
        f.id === 'sk_l' ? { ...f, params: { ...f.params, ...(solvedParams as unknown as Record<string, unknown>) } } : f,
      ),
    };
    const loops = loopsForProfiles(solvedDoc, extrudeFeat.params.profiles as ExtrudeProfile[]);
    expect(loops.length).toBe(1);
  });

  it('extrudeNamedFace supports taper with positive flaring outward and negative tapering inward', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const box = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [20, 0], [20, 20], [0, 20]], holes: [] }],
      { start: 0, end: 10, both: false },
    );
    const table = adapter.index(box);
    const tess = adapter.tessellateSolid('b', box, table);
    const topFace = tess.faces.find((f) => f.normals[2] > 0.99);
    expect(topFace).toBeDefined();

    const straight = adapter.extrudeNamedFace(box, topFace!.faceName ?? '', 10, [10, 10, 10], 0, 0);
    const inward = adapter.extrudeNamedFace(box, topFace!.faceName ?? '', 10, [10, 10, 10], 0, -15);
    const outward = adapter.extrudeNamedFace(box, topFace!.faceName ?? '', 10, [10, 10, 10], 0, 15);

    const vStraight = adapter.volume(straight);
    const vInward = adapter.volume(inward);
    const vOutward = adapter.volume(outward);
    expect(vStraight).toBeCloseTo(4000, 0);
    expect(vInward).toBeLessThan(vStraight - 500);
    expect(vOutward).toBeGreaterThan(vStraight + 500);
  });
});
