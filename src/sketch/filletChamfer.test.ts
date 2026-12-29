import * as THREE from 'three';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { useSelectionStore } from '../session/selection';
import { bindDraggedInput } from '../ui/dragInput';
import { syncMultiArrows } from '../viewport/loopFill';
import './commands';
import './lineTool';
import './fillet2dTool';
import './chamferTool';
import { collectSwipedCorners } from './cornerToolShared';
import { runToolPointer, type ToolGestureHost } from './gesture';
import { findNodeTwoCurveCorner, findNodeTwoLineCorner, previewChamferCorners, previewFilletCorners } from './filletChamfer';
import { ORIGIN_POINT_ID } from './constraints';
import { documentLoops } from './loops';
import { sketchById, solveSketchParams } from './model';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';

describe('sketch fillet and chamfer', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().finishSketch();
  });

  function makeConstrainedRect(id = 'sk_1', w = 20, h = 10, anchorOrigin = true) {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id, plane: 'xy' } });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: id,
        id: 'l1',
        plane: 'xy',
        start: [0, 0],
        length: `${w} mm`,
        angle: '0 deg',
        constraints: [
          { kind: 'horizontal', refs: ['l1'] },
          ...(anchorOrigin ? [{ kind: 'coincident' as const, refs: ['l1_p1', ORIGIN_POINT_ID] }] : []),
        ],
      },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: id,
        id: 'l2',
        plane: 'xy',
        start: [w, 0],
        length: `${h} mm`,
        angle: '90 deg',
        constraints: [
          { kind: 'vertical', refs: ['l2'] },
          { kind: 'coincident', refs: ['l1_p2', 'l2_p1'] },
        ],
      },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: id,
        id: 'l3',
        plane: 'xy',
        start: [w, h],
        length: `${w} mm`,
        angle: '180 deg',
        constraints: [
          { kind: 'horizontal', refs: ['l3'] },
          { kind: 'coincident', refs: ['l2_p2', 'l3_p1'] },
        ],
      },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: id,
        id: 'l4',
        plane: 'xy',
        start: [0, h],
        length: `${h} mm`,
        angle: '270 deg',
        constraints: [
          { kind: 'vertical', refs: ['l4'] },
          { kind: 'coincident', refs: ['l3_p2', 'l4_p1'] },
          { kind: 'coincident', refs: ['l4_p2', 'l1_p1'] },
        ],
        dimensions: [
          { kind: 'distance', refs: ['l1'], expr: `${w} mm` },
          { kind: 'distance', refs: ['l4'], expr: `${h} mm` },
        ],
      },
    });
    return sketchById(useDocumentStore.getState().document, id)!;
  }

  function arcRadius(sk: ReturnType<typeof sketchById> & object, arcId: string): number {
    const s = sk.solved[arcId];
    if (s && s.length >= 3) return s[2];
    const arc = sk.arcs.find((a) => a.id === arcId)!;
    const mid = arc.mid;
    const chordX = (arc.start[0] + arc.end[0]) * 0.5;
    const chordY = (arc.start[1] + arc.end[1]) * 0.5;
    const h = Math.hypot(mid[0] - chordX, mid[1] - chordY);
    const halfChord = Math.hypot(arc.end[0] - arc.start[0], arc.end[1] - arc.start[1]) * 0.5;
    return (halfChord * halfChord + h * h) / (2 * h);
  }

  function legLength(sk: ReturnType<typeof sketchById> & object, lineId: string, ctx: ReturnType<typeof parameterContext>): number {
    const ent = sk.entities[lineId];
    if (ent?.kind === 'line') {
      const p1 = sk.solved[ent.p1];
      const p2 = sk.solved[ent.p2];
      if (p1 && p2 && p1.length >= 2 && p2.length >= 2) {
        return Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      }
    }
    const ln = sk.lines.find((l) => l.id === lineId)!;
    return lengthMm(ln.length, ctx);
  }

  function solveRecord(sk: NonNullable<ReturnType<typeof sketchById>>, ctx: ReturnType<typeof parameterContext>) {
    return solveSketchParams({ ...sk, placement: sk.placement ?? undefined, host: sk.host ?? undefined }, ctx);
  }

  it('detects 2-line corner nodes in CCW order and rejects 3-line or arc junctions', () => {
    const sk = makeConstrainedRect('sk_1', 20, 10);
    const ctx = parameterContext(useDocumentStore.getState().document);

    const pick = findNodeTwoLineCorner(sk, 'l1_p2', [20, 0], ctx);
    expect(pick).toEqual({ line1Id: 'l2', line2Id: 'l1' });

    // Ignore construction line meeting at the same node
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l_const', plane: 'xy', start: [20, 0], length: '10 mm', angle: '45 deg', construction: true },
    });
    const skWithConst = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(findNodeTwoLineCorner(skWithConst, 'l1_p2', [20, 0], parameterContext(useDocumentStore.getState().document))).toEqual({
      line1Id: 'l2',
      line2Id: 'l1',
    });

    // Adding a 3rd non-construction straight line at (20, 0) disables 1-click node corner
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l_branch', plane: 'xy', start: [20, 0], length: '10 mm', angle: '45 deg' },
    });
    const sk3 = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(findNodeTwoLineCorner(sk3, 'l1_p2', [20, 0], parameterContext(useDocumentStore.getState().document))).toBeNull();

    // 2 lines + non-construction arc meeting at (0, 0) disables 1-click node corner
    const skArcTest = makeConstrainedRect('sk_arc', 20, 10);
    useDocumentStore.getState().dispatch({
      type: 'sketch.addArc',
      version: 1,
      params: { sketch: 'sk_arc', id: 'a1', plane: 'xy', start: [0, 0], end: [6, 6], mid: [1, 4] },
    });
    const skArcAfter = sketchById(useDocumentStore.getState().document, 'sk_arc')!;
    expect(findNodeTwoLineCorner(skArcAfter, 'l1_p1', [0, 0], parameterContext(useDocumentStore.getState().document))).toBeNull();
    void skArcTest;
  });

  it('fillets 4 rectangle corners parametrically, closes the loop, links via equal, and edits all 4 together', () => {
    makeConstrainedRect('sk_1', 30, 20, true);
    const store = useDocumentStore.getState();

    store.dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: 'sk_1',
        corners: [
          { line1Id: 'l1', line2Id: 'l2' },
          { line1Id: 'l2', line2Id: 'l3' },
          { line1Id: 'l3', line2Id: 'l4' },
          { line1Id: 'l4', line2Id: 'l1' },
        ],
        radius: 2,
      },
    });

    let doc = useDocumentStore.getState().document;
    let sk = sketchById(doc, 'sk_1')!;
    expect(sk.arcs).toHaveLength(4);
    expect(sk.lines).toHaveLength(4);

    // Must solve cleanly
    const ctx = parameterContext(doc);
    const solveCheck = solveRecord(sk, ctx);
    expect(solveCheck.result.status).toBe('ok');
    expect(solveCheck.result.conflicting).toEqual([]);

    // The recipe owns the radius. No equal constraint and no radius dimension on the copies.
    expect(sk.cornerRelations).toHaveLength(1);
    expect(sk.cornerRelations![0].kind).toBe('fillet');
    expect(sk.cornerRelations![0].radius).toBeCloseTo(2, 4);
    expect(Object.values(sk.constraints).filter((c) => c.kind === 'equal')).toHaveLength(0);
    expect(Object.values(sk.dimensions).filter((d) => d.kind === 'radius')).toHaveLength(0);
    for (const arc of sk.arcs) {
      expect(arcRadius(sk, arc.id)).toBeCloseTo(2, 2);
    }

    // Closed loop check
    const loops = documentLoops(doc);
    expect(loops).toHaveLength(1);
    expect(loops[0].uv.length).toBeGreaterThanOrEqual(20);

    // Edit the recipe from 2 mm -> 5 mm: ALL 4 arcs must become radius 5 mm
    store.dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: 'sk_1',
        cornerId: sk.cornerRelations![0].id,
        corners: sk.cornerRelations![0].corners,
        radius: 5,
      },
    });

    doc = useDocumentStore.getState().document;
    sk = sketchById(doc, 'sk_1')!;
    const afterEditSolve = solveRecord(sk, parameterContext(doc));
    expect(afterEditSolve.result.status).toBe('ok');
    for (const arc of sk.arcs) {
      expect(arcRadius(sk, arc.id)).toBeCloseTo(5, 2);
    }
    expect(documentLoops(doc)).toHaveLength(1);

    // Undo restores sharp 4-line rectangle
    store.undo();
    store.undo();
    sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(sk.arcs).toHaveLength(0);
    expect(sk.lines).toHaveLength(4);
  });

  it('chamfers 4 corners in Equal mode with closed loop and linked parametric resize', () => {
    makeConstrainedRect('sk_1', 30, 20, true);
    const store = useDocumentStore.getState();

    store.dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: 'sk_1',
        corners: [
          { line1Id: 'l1', line2Id: 'l2' },
          { line1Id: 'l2', line2Id: 'l3' },
          { line1Id: 'l3', line2Id: 'l4' },
          { line1Id: 'l4', line2Id: 'l1' },
        ],
        mode: 'equal',
        distance1: 2,
      },
    });

    let doc = useDocumentStore.getState().document;
    let sk = sketchById(doc, 'sk_1')!;
    // 4 original lines + 4 bevel lines. The recipe replaces the construction legs.
    expect(sk.lines).toHaveLength(8);
    expect(sk.lines.filter((l) => l.construction)).toHaveLength(0);
    expect(sk.cornerRelations).toHaveLength(1);
    expect(sk.cornerRelations![0].distance1).toBeCloseTo(2, 4);
    const solveCheck = solveRecord(sk, parameterContext(doc));
    expect(solveCheck.result.status).toBe('ok');

    // Closed octagon loop
    const loops = documentLoops(doc);
    expect(loops).toHaveLength(1);
    expect(loops[0].uv).toHaveLength(8);
    const ctx = parameterContext(doc);
    expect(legLength(sk, 'l1', ctx)).toBeCloseTo(26, 2);
    expect(legLength(sk, 'l2', ctx)).toBeCloseTo(16, 2);

    // Edit the recipe from 2 mm -> 5 mm (all chamfers resize together)
    store.dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: 'sk_1',
        cornerId: sk.cornerRelations![0].id,
        corners: sk.cornerRelations![0].corners,
        mode: 'equal',
        distance1: 5,
      },
    });

    doc = useDocumentStore.getState().document;
    sk = sketchById(doc, 'sk_1')!;
    const ctxAfter = parameterContext(doc);
    expect(solveRecord(sk, ctxAfter).result.status).toBe('ok');
    expect(legLength(sk, 'l1', ctxAfter)).toBeCloseTo(20, 2);
    expect(legLength(sk, 'l2', ctxAfter)).toBeCloseTo(10, 2);
    expect(sk.lines.filter((l) => l.construction)).toHaveLength(0);
    expect(documentLoops(doc)).toHaveLength(1);
  });

  it('chamfers in Two Distances mode (2 x 4 mm), supports Swap, and links both legs parametrically', () => {
    makeConstrainedRect('sk_1', 30, 20, true);
    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startChamfer();

    const skStore = useSketchStore.getState();
    skStore.setChamferMode('twoDistance');
    skStore.setChamferDist1('2', 'type');
    skStore.setChamferDist2('4', 'type');
    skStore.clickCornerLine('l1');
    skStore.clickCornerLine('l2');
    skStore.clickCornerLine('l3');
    expect(useSketchStore.getState().cornerPicks).toEqual([
      { line1Id: 'l1', line2Id: 'l2' },
      { line1Id: 'l2', line2Id: 'l3' },
    ]);

    // Test Swap button action: 2 x 4 -> 4 x 2
    useSketchStore.getState().swapChamferDistances();
    expect(useSketchStore.getState().chamferDist1).toBe('4');
    expect(useSketchStore.getState().chamferDist2).toBe('2');

    expect(useSketchStore.getState().confirmChamfer()).toBe(true);

    let doc = useDocumentStore.getState().document;
    let sk = sketchById(doc, 'sk_1')!;
    const ctx = parameterContext(doc);
    expect(solveRecord(sk, ctx).result.status).toBe('ok');
    expect(documentLoops(doc)).toHaveLength(1);

    const relation = sk.cornerRelations![0];
    expect(relation.mode).toBe('twoDistance');
    expect(relation.distance1).toBeCloseTo(4, 4);
    expect(relation.distance2).toBeCloseTo(2, 4);
    expect(sk.lines.filter((l) => l.construction)).toHaveLength(0);
    expect(legLength(sk, 'l1', ctx)).toBeCloseTo(26, 2);

    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: 'sk_1',
        cornerId: relation.id,
        corners: relation.corners,
        mode: 'twoDistance',
        distance1: 6,
        distance2: 2,
      },
    });

    doc = useDocumentStore.getState().document;
    sk = sketchById(doc, 'sk_1')!;
    const ctx2 = parameterContext(doc);
    expect(solveRecord(sk, ctx2).result.status).toBe('ok');
    expect(legLength(sk, 'l1', ctx2)).toBeCloseTo(24, 2);
    expect(sk.lines.filter((l) => l.construction)).toHaveLength(0);
    expect(documentLoops(doc)).toHaveLength(1);
  });

  it('chains corners via pointer clicks, toggles 2-line node corners, and focuses HUD inputs on arrow drag', () => {
    makeConstrainedRect('sk_1', 30, 20, true);
    const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    // Test Sketch Fillet tool interaction + arrow drag focus
    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startSketchFillet();

    let focusedFillet = false;
    let selectedFillet = false;
    const unbindFillet = bindDraggedInput('sketch-fillet-radius', () => ({
      focus: () => { focusedFillet = true; },
      select: () => { selectedFillet = true; },
    }));

    const arrowGroup = new THREE.Group();
    let currentLine: string = 'l1';
    let currentNode: { sketchId: string; pointId: string; uv: [number, number] } | null = null;
    const host = (rayOrigin: [number, number]): ToolGestureHost => {
      const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
      const preview = previewFilletCorners(
        sk,
        useSketchStore.getState().cornerPicks,
        Number(useSketchStore.getState().sketchFilletRadius),
        parameterContext(useDocumentStore.getState().document),
      );
      const arrows = syncMultiArrows(
        arrowGroup,
        preview.arrows.map((a) => ({
          id: a.id,
          origin: new THREE.Vector3(a.origin[0], a.origin[1], 0),
          direction: new THREE.Vector3(a.axis[0], a.axis[1], 0),
          normal: new THREE.Vector3(0, 0, 1),
          travel: a.travel,
        })),
      );
      return {
        raycaster: new THREE.Raycaster(new THREE.Vector3(rayOrigin[0], rayOrigin[1], 50), new THREE.Vector3(0, 0, -1)),
        camera,
        pickHeight: 600,
        viewWidth: 800,
        viewHeight: 600,
        arrows: [],
        sketchEditArrows: arrows,
        markArrow: () => {},
        setCursor: () => {},
        cursor: () => 'default',
        loops: [],
        selectedLoopKeys: [],
        solids: [],
        solidGroup: new THREE.Group(),
        rememberFace: () => {},
        sketchCurveAt: () => ({ sketchId: 'sk_1', lineId: currentLine }),
        sketchNodeAt: () => currentNode,
      };
    };

    const ptr = { clientX: 400, clientY: 300, shiftKey: false, ctrlKey: false, metaKey: false };
    // Chain all 4 corners of rectangle in 5 consecutive line clicks
    for (const id of ['l1', 'l2', 'l3', 'l4', 'l1']) {
      currentLine = id;
      expect(runToolPointer('pointerDown', ptr, host([15, 0]))).toBe(true);
    }
    expect(useSketchStore.getState().cornerPicks).toHaveLength(4);

    // 1-click node toggles an already-picked corner off, then back on
    currentNode = { sketchId: 'sk_1', pointId: 'l1_p2', uv: [30, 0] };
    expect(runToolPointer('pointerDown', ptr, host([30, 0]))).toBe(true);
    expect(useSketchStore.getState().cornerPicks).toHaveLength(3);
    expect(runToolPointer('pointerDown', ptr, host([30, 0]))).toBe(true);
    expect(useSketchStore.getState().cornerPicks).toHaveLength(4);
    currentNode = null;

    // Oversized radius reports helpful error + invalid lines, AND still keeps drag arrow visible
    const skNow = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const bigPreview = previewFilletCorners(
      skNow,
      useSketchStore.getState().cornerPicks,
      50,
      parameterContext(useDocumentStore.getState().document),
    );
    expect(bigPreview.valid).toBe(false);
    expect(bigPreview.error).toBeTruthy();
    expect(bigPreview.invalidLineIds.length).toBeGreaterThan(0);
    expect(bigPreview.arrows).toHaveLength(1);

    // Pointer down on fillet arrow triggers focus + select on 'sketch-fillet-radius'
    const hArrow = host([0, 0]);
    const arrowTip = hArrow.sketchEditArrows![0].a.clone().add(hArrow.sketchEditArrows![0].direction.clone().multiplyScalar(0.5));
    expect(runToolPointer('pointerDown', ptr, host([arrowTip.x, arrowTip.y]))).toBe(true);
    expect(focusedFillet).toBe(true);
    expect(selectedFillet).toBe(true);
    runToolPointer('pointerUp', ptr, hArrow);
    unbindFillet();

    // Test Chamfer Two-Distance arrow focus for both arrow 1 and arrow 2
    useSketchStore.getState().startChamfer();
    useSketchStore.getState().setChamferMode('twoDistance');
    useSketchStore.getState().clickCornerLine('l1');
    useSketchStore.getState().clickCornerLine('l2');

    let focusedD1 = false;
    let focusedD2 = false;
    const unbindD1 = bindDraggedInput('sketch-chamfer-d1', () => ({ focus: () => { focusedD1 = true; }, select: () => {} }));
    const unbindD2 = bindDraggedInput('sketch-chamfer-d2', () => ({ focus: () => { focusedD2 = true; }, select: () => {} }));

    const chPreview = previewChamferCorners(
      skNow,
      useSketchStore.getState().cornerPicks,
      'twoDistance',
      2,
      4,
      parameterContext(useDocumentStore.getState().document),
    );
    expect(chPreview.arrows).toHaveLength(2);
    const chArrows = syncMultiArrows(
      arrowGroup,
      chPreview.arrows.map((a) => ({
        id: a.id,
        origin: new THREE.Vector3(a.origin[0], a.origin[1], 0),
        direction: new THREE.Vector3(a.axis[0], a.axis[1], 0),
        normal: new THREE.Vector3(0, 0, 1),
        travel: a.travel,
        convex: a.convex,
      })),
    );
    const chHost = (rayOrigin: [number, number]): ToolGestureHost => ({
      raycaster: new THREE.Raycaster(new THREE.Vector3(rayOrigin[0], rayOrigin[1], 50), new THREE.Vector3(0, 0, -1)),
      camera,
      pickHeight: 600,
      viewWidth: 800,
      viewHeight: 600,
      arrows: [],
      sketchEditArrows: chArrows,
      markArrow: () => {},
      setCursor: () => {},
      cursor: () => 'default',
      loops: [],
      selectedLoopKeys: [],
      solids: [],
      solidGroup: new THREE.Group(),
      rememberFace: () => {},
      sketchCurveAt: () => null,
      sketchNodeAt: () => null,
    });

    const p1 = chArrows[0].a.clone().lerp(chArrows[0].b, 0.5);
    expect(runToolPointer('pointerDown', ptr, chHost([p1.x, p1.y]))).toBe(true);
    expect(focusedD1).toBe(true);
    runToolPointer('pointerUp', ptr, chHost([p1.x, p1.y]));

    const p2 = chArrows[1].a.clone().lerp(chArrows[1].b, 0.5);
    expect(runToolPointer('pointerDown', ptr, chHost([p2.x, p2.y]))).toBe(true);
    expect(focusedD2).toBe(true);
    runToolPointer('pointerUp', ptr, chHost([p2.x, p2.y]));

    unbindD1();
    unbindD2();
  });

  it('places arrows outside corner pointing inward, clips trimmedLines without guides, and supports re-click deselection', () => {
    makeConstrainedRect('sk_1', 30, 20, true);
    const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const ctx = parameterContext(useDocumentStore.getState().document);

    // 1. Preview Fillet: convex arrow, clipped remaining lines, zero old-corner guides/red stubs
    const fPrev = previewFilletCorners(sk, [{ line1Id: 'l1', line2Id: 'l2' }], 3, ctx);
    expect(fPrev.valid).toBe(true);
    expect(fPrev.guides).toEqual([]);
    expect(fPrev.trimmedEndSegments).toEqual([]);
    expect(fPrev.trimmedLines.l1.a[0]).toBeCloseTo(0, 4);
    expect(fPrev.trimmedLines.l1.a[1]).toBeCloseTo(0, 4);
    expect(fPrev.trimmedLines.l1.b[0]).toBeCloseTo(27, 4);
    expect(fPrev.trimmedLines.l1.b[1]).toBeCloseTo(0, 4);
    expect(fPrev.trimmedLines.l2.a[0]).toBeCloseTo(30, 4);
    expect(fPrev.trimmedLines.l2.a[1]).toBeCloseTo(3, 4);
    expect(fPrev.trimmedLines.l2.b[0]).toBeCloseTo(30, 4);
    expect(fPrev.trimmedLines.l2.b[1]).toBeCloseTo(20, 4);
    expect(fPrev.arrows[0].convex).toBe(true);
    expect(fPrev.arrows[0].origin).toEqual([30, 0]);
    expect(fPrev.arrows[0].axis[0]).toBeLessThan(0);
    expect(fPrev.arrows[0].axis[1]).toBeGreaterThan(0);

    // 2. Deselect by re-clicking line pair & clicking bevel/arc directly via pointer
    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startSketchFillet();
    const skStore = useSketchStore.getState();
    skStore.clickCornerLine('l1');
    skStore.clickCornerLine('l2');
    expect(useSketchStore.getState().cornerPicks).toHaveLength(1);

    // Clicking active line ('l2') clears anchor cleanly, then clicking 'l2' -> 'l1' removes corner
    skStore.clickCornerLine('l2');
    expect(useSketchStore.getState().cornerActiveLineId).toBeNull();
    skStore.clickCornerLine('l2');
    skStore.clickCornerLine('l1');
    expect(useSketchStore.getState().cornerPicks).toHaveLength(0);

    // Add (l1, l2) back then deselect by clicking right on the fillet arc curve
    skStore.clickCornerLine('l1');
    skStore.clickCornerLine('l2');
    expect(useSketchStore.getState().cornerPicks).toHaveLength(1);

    const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    // Arc point on 3 mm fillet at (30, 0) has radius center (27, 3), so arc midpoint is near (27 + 3*cos(-pi/4), 3 + 3*sin(-pi/4)) ≈ (29.12, 0.88)
    const arcShape = fPrev.shapes[0];
    expect(arcShape.kind).toBe('polyline');
    const midPt = arcShape.kind === 'polyline' ? arcShape.points[Math.floor(arcShape.points.length / 2)] : [29.12, 0.88];
    const deselectHost: ToolGestureHost = {
      raycaster: new THREE.Raycaster(new THREE.Vector3(midPt[0], midPt[1], 50), new THREE.Vector3(0, 0, -1)),
      camera,
      pickHeight: 600,
      viewWidth: 800,
      viewHeight: 600,
      arrows: [],
      sketchEditArrows: [],
      markArrow: () => {},
      setCursor: () => {},
      cursor: () => 'default',
      loops: [],
      selectedLoopKeys: [],
      solids: [],
      solidGroup: new THREE.Group(),
      rememberFace: () => {},
      sketchCurveAt: () => null,
      sketchNodeAt: () => null,
    };
    expect(runToolPointer('pointerDown', { clientX: 400, clientY: 300, shiftKey: false, ctrlKey: false, metaKey: false }, deselectHost)).toBe(true);
    expect(useSketchStore.getState().cornerPicks).toHaveLength(0);
  });

  it('supports per-corner swap badges alongside global Swap in Two-Distance chamfer mode and preserves parametric links', () => {
    makeConstrainedRect('sk_1', 30, 20, true);
    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startChamfer();

    const skStore = useSketchStore.getState();
    skStore.setChamferMode('twoDistance');
    skStore.setChamferDist1('2', 'type');
    skStore.setChamferDist2('5', 'type');
    skStore.clickCornerLine('l1');
    skStore.clickCornerLine('l2');
    skStore.clickCornerLine('l3');

    // Flip only corner 1 (l2 <-> l3); corner 0 stays (2 on l1, 5 on l2), corner 1 becomes (5 on l2, 2 on l3)
    useSketchStore.getState().toggleCornerSwap(1);
    const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const prev = previewChamferCorners(sk, useSketchStore.getState().cornerPicks, 'twoDistance', 2, 5, ctx);
    expect(prev.valid).toBe(true);
    expect(prev.cornerBadges).toHaveLength(2);
    expect(prev.cornerBadges![0].swapped).toBe(false);
    expect(prev.cornerBadges![1].swapped).toBe(true);
    // Corner 0 sets l1 back by 2 mm -> ends at x = 28; Corner 1 sets l2 back by 5 mm on top AND Corner 0 took 5 mm on bottom -> remaining l2 is [5, 15]
    expect(prev.trimmedLines.l1.b[0]).toBeCloseTo(28, 3);
    expect(prev.trimmedLines.l2.a[1]).toBeCloseTo(5, 3);
    expect(prev.trimmedLines.l2.b[1]).toBeCloseTo(15, 3);
    expect(prev.trimmedLines.l3.a[0]).toBeCloseTo(28, 3);

    // Both arrows should be convex (outside pointing in) and reflect corner 1's swapped orientation
    expect(prev.arrows.every((a) => a.convex)).toBe(true);

    // Commit and verify parametric edit of D1 (2 mm -> 3 mm) updates corner 0's l1 leg AND corner 1's swapped l3 leg!
    expect(useSketchStore.getState().confirmChamfer()).toBe(true);
    let doc = useDocumentStore.getState().document;
    let committedSk = sketchById(doc, 'sk_1')!;
    const cCtx = parameterContext(doc);
    expect(solveRecord(committedSk, cCtx).result.status).toBe('ok');

    const relation = committedSk.cornerRelations![0];
    expect(relation.corners[1]?.swapped).toBe(true);
    expect(relation.distance1).toBeCloseTo(2, 4);
    expect(relation.distance2).toBeCloseTo(5, 4);
    expect(legLength(committedSk, 'l1', cCtx)).toBeCloseTo(28, 2);
    expect(legLength(committedSk, 'l2', cCtx)).toBeCloseTo(10, 2);

    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: 'sk_1',
        cornerId: relation.id,
        corners: relation.corners,
        mode: 'twoDistance',
        distance1: 3,
        distance2: 5,
      },
    });

    doc = useDocumentStore.getState().document;
    committedSk = sketchById(doc, 'sk_1')!;
    const afterCtx = parameterContext(doc);
    expect(solveRecord(committedSk, afterCtx).result.status).toBe('ok');
    expect(legLength(committedSk, 'l1', afterCtx)).toBeCloseTo(27, 2);
    expect(legLength(committedSk, 'l3', afterCtx)).toBeCloseTo(27, 2);
    expect(legLength(committedSk, 'l2', afterCtx)).toBeCloseTo(10, 2);
    expect(committedSk.lines.filter((l) => l.construction)).toHaveLength(0);
  });

  it('fillets and chamfers a Line + Arc corner and detects 2-curve node corners on arcs', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', name: 'Sketch1', plane: 'xy' } });
    // Line from (0,0) to (20,0), plus quarter-circle arc from (20,0) to (0,20) centered at (0,0), plus vertical line (0,20)->(0,0)
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [0, 0], length: '20 mm', angle: '0 deg' },
    });
    store.dispatch({
      type: 'sketch.addArc',
      version: 1,
      params: {
        sketch: 'sk_1',
        id: 'a1',
        plane: 'xy',
        start: [20, 0],
        end: [0, 20],
        mid: [20 * Math.SQRT1_2, 20 * Math.SQRT1_2],
      },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l2', plane: 'xy', start: [0, 20], length: '20 mm', angle: '-90 deg' },
    });

    const sk0 = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const ctx0 = parameterContext(useDocumentStore.getState().document);
    // Node at (20, 0) has exactly 2 curves (l1 and a1) -> valid 1-click node corner!
    const nodeCorner = findNodeTwoCurveCorner(sk0, 'l1_p2', [20, 0], ctx0);
    expect(nodeCorner).not.toBeNull();
    expect(new Set([nodeCorner!.line1Id, nodeCorner!.line2Id])).toEqual(new Set(['l1', 'a1']));

    // Fillet the Line-Arc corner (l1 + a1) with radius 3 mm
    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startSketchFillet();
    useSketchStore.getState().setSketchFilletRadius('3', 'type');
    useSketchStore.getState().clickCornerLine('l1', [10, 0]);
    useSketchStore.getState().clickCornerLine('a1', [18, 8]);
    expect(useSketchStore.getState().cornerPicks).toHaveLength(1);
    expect(useSketchStore.getState().confirmSketchFillet()).toBe(true);

    let doc = useDocumentStore.getState().document;
    let sk = sketchById(doc, 'sk_1')!;
    let ctx = parameterContext(doc);
    expect(solveRecord(sk, ctx).result.status).toBe('ok');
    expect(sk.arcs).toHaveLength(2);
    expect(documentLoops(doc)).toHaveLength(1);

    // Also test Chamfer on the other Line-Arc corner (a1 + l2)
    useSketchStore.getState().startChamfer();
    useSketchStore.getState().setChamferDist1('2.5', 'type');
    useSketchStore.getState().clickCornerLine('a1', [8, 18]);
    useSketchStore.getState().clickCornerLine('l2', [0, 10]);
    expect(useSketchStore.getState().confirmChamfer()).toBe(true);

    doc = useDocumentStore.getState().document;
    sk = sketchById(doc, 'sk_1')!;
    ctx = parameterContext(doc);
    expect(solveRecord(sk, ctx).result.status).toBe('ok');
    expect(documentLoops(doc)).toHaveLength(1);
  });

  it('fillets and chamfers an Arc + Arc corner', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', name: 'Sketch1', plane: 'xy' } });
    // Two arcs meeting at (10, 0)
    store.dispatch({
      type: 'sketch.addArc',
      version: 1,
      params: { sketch: 'sk_1', id: 'a1', plane: 'xy', start: [0, 0], end: [10, 0], mid: [5, -3] },
    });
    store.dispatch({
      type: 'sketch.addArc',
      version: 1,
      params: { sketch: 'sk_1', id: 'a2', plane: 'xy', start: [10, 0], end: [20, 10], mid: [17, 3] },
    });

    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startSketchFillet();
    useSketchStore.getState().setSketchFilletRadius('2', 'type');
    useSketchStore.getState().clickCornerLine('a1', [5, -2.5]);
    useSketchStore.getState().clickCornerLine('a2', [16, 4]);
    expect(useSketchStore.getState().cornerPicks).toHaveLength(1);
    expect(useSketchStore.getState().confirmSketchFillet()).toBe(true);

    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, 'sk_1')!;
    const ctx = parameterContext(doc);
    expect(solveRecord(sk, ctx).result.status).toBe('ok');
    expect(sk.arcs).toHaveLength(3);

    // Chamfer an Arc + Arc corner on a fresh sketch
    useDocumentStore.getState().reset();
    useDocumentStore.getState().dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_2', name: 'Sketch2', plane: 'xy' } });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addArc',
      version: 1,
      params: { sketch: 'sk_2', id: 'a1', plane: 'xy', start: [0, 0], end: [10, 0], mid: [5, -3] },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addArc',
      version: 1,
      params: { sketch: 'sk_2', id: 'a2', plane: 'xy', start: [10, 0], end: [20, 10], mid: [17, 3] },
    });
    useSketchStore.getState().openSketch('sk_2');
    useSketchStore.getState().startChamfer();
    useSketchStore.getState().setChamferDist1('2', 'type');
    useSketchStore.getState().clickCornerLine('a1', [5, -2.5]);
    useSketchStore.getState().clickCornerLine('a2', [16, 4]);
    expect(useSketchStore.getState().confirmChamfer()).toBe(true);
    const sk2 = sketchById(useDocumentStore.getState().document, 'sk_2')!;
    expect(sk2.lines).toHaveLength(1);
    expect(sk2.arcs).toHaveLength(2);
  });

  it('fillets and chamfers a Line + Circle intersection, converting the trimmed circle into an arc', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', name: 'Sketch1', plane: 'xy' } });
    // Circle centered at (0, 0) with radius 10, intersected by horizontal line at y = 0 from (0, 0) to (25, 0)
    store.dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: { sketch: 'sk_1', id: 'c1', plane: 'xy', center: [0, 0], radius: '10 mm' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [0, 0], length: '25 mm', angle: '0 deg' },
    });

    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startSketchFillet();
    useSketchStore.getState().setSketchFilletRadius('2', 'type');
    // Click upper half of circle near (8, 6) and right half of line near (18, 0)
    useSketchStore.getState().clickCornerLine('c1', [8, 6]);
    useSketchStore.getState().clickCornerLine('l1', [18, 0]);
    expect(useSketchStore.getState().cornerPicks).toHaveLength(1);
    expect(useSketchStore.getState().confirmSketchFillet()).toBe(true);

    let doc = useDocumentStore.getState().document;
    let sk = sketchById(doc, 'sk_1')!;
    expect(sk.circles).toHaveLength(0);
    expect(sk.arcs).toHaveLength(2); // converted circle arc + fillet arc
    expect(solveRecord(sk, parameterContext(doc)).result.status).toBe('ok');

    // Also verify Line + Circle Chamfer
    useDocumentStore.getState().reset();
    useDocumentStore.getState().dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_2', name: 'Sketch2', plane: 'xy' } });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: { sketch: 'sk_2', id: 'c1', plane: 'xy', center: [0, 0], radius: '10 mm' },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_2', id: 'l1', plane: 'xy', start: [0, 0], length: '25 mm', angle: '0 deg' },
    });
    useSketchStore.getState().openSketch('sk_2');
    useSketchStore.getState().startChamfer();
    useSketchStore.getState().setChamferDist1('2', 'type');
    useSketchStore.getState().clickCornerLine('c1', [8, 6]);
    useSketchStore.getState().clickCornerLine('l1', [18, 0]);
    expect(useSketchStore.getState().confirmChamfer()).toBe(true);
    doc = useDocumentStore.getState().document;
    sk = sketchById(doc, 'sk_2')!;
    expect(sk.circles).toHaveLength(0);
    expect(sk.arcs).toHaveLength(1);
    expect(sk.lines).toHaveLength(2); // trimmed line + chamfer bevel
  });

  it('fillets and chamfers Spline corners (Line + Spline and Arc + Spline)', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', name: 'Sketch1', plane: 'xy' } });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [0, 0], length: '20 mm', angle: '0 deg' },
    });
    store.dispatch({
      type: 'sketch.addSpline',
      version: 1,
      params: {
        sketch: 'sk_1',
        id: 'sp1',
        plane: 'xy',
        points: [
          [20, 0],
          [22, 10],
          [16, 20],
        ],
      },
    });

    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startSketchFillet();
    useSketchStore.getState().setSketchFilletRadius('2.5', 'type');
    useSketchStore.getState().clickCornerLine('l1', [10, 0]);
    useSketchStore.getState().clickCornerLine('sp1', [21, 10]);
    expect(useSketchStore.getState().cornerPicks).toHaveLength(1);
    expect(useSketchStore.getState().confirmSketchFillet()).toBe(true);

    let doc = useDocumentStore.getState().document;
    let sk = sketchById(doc, 'sk_1')!;
    expect(sk.arcs).toHaveLength(1);
    expect(sk.splines).toHaveLength(1);
    // Spline start point moved away from (20, 0) to the fillet tangent point
    expect(Math.hypot(sk.splines[0].points[0][0] - 20, sk.splines[0].points[0][1])).toBeGreaterThan(1);

    // Arc + Spline Chamfer
    useDocumentStore.getState().reset();
    useDocumentStore.getState().dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_2', name: 'Sketch2', plane: 'xy' } });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addArc',
      version: 1,
      params: { sketch: 'sk_2', id: 'a1', plane: 'xy', start: [0, 0], end: [15, 0], mid: [7.5, -4] },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addSpline',
      version: 1,
      params: {
        sketch: 'sk_2',
        id: 'sp1',
        plane: 'xy',
        points: [
          [15, 0],
          [18, 8],
          [12, 18],
        ],
      },
    });

    useSketchStore.getState().openSketch('sk_2');
    useSketchStore.getState().startChamfer();
    useSketchStore.getState().setChamferDist1('2', 'type');
    useSketchStore.getState().clickCornerLine('a1', [7.5, -4]);
    useSketchStore.getState().clickCornerLine('sp1', [16, 8]);
    expect(useSketchStore.getState().confirmChamfer()).toBe(true);

    doc = useDocumentStore.getState().document;
    sk = sketchById(doc, 'sk_2')!;
    expect(sk.lines).toHaveLength(1);
    expect(sk.arcs).toHaveLength(1);
    expect(sk.splines).toHaveLength(1);
    expect(Math.hypot(sk.splines[0].points[0][0] - 15, sk.splines[0].points[0][1])).toBeGreaterThan(1.5);
  });

  it('locks a center rectangle to the origin (or free center) so dragging one side expands symmetrically without sliding', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startRectangle();
    store.setRectMode('center');
    store.setCursor([0, 0, 0], 'center');
    store.addPoint([0, 0, 0]);
    store.addPoint([42, 26.7, 0]);

    const skId = useSketchStore.getState().sketchId!;
    let sk = sketchById(useDocumentStore.getState().document, skId)!;
    expect(sk.lines).toHaveLength(4);
    const centerPt = Object.values(sk.entities).find((e) => e.kind === 'point' && !e.ownerId);
    expect(centerPt).toBeDefined();
    expect(
      Object.values(sk.constraints).some(
        (c) => c.kind === 'coincident' && c.refs.includes(centerPt!.id) && c.refs.includes(ORIGIN_POINT_ID),
      ),
    ).toBe(true);
    expect(
      Object.values(sk.constraints).some((c) => c.kind === 'symmetric' && c.refs[2] === centerPt!.id),
    ).toBe(true);

    // Exit rectangle draw tool (Esc / Select) and drag the right vertical side (+x) outward by 10 mm
    // -> left side must move -10 mm symmetrically, center stays [0,0]
    useSketchStore.getState().cancel();
    const rightLine = sk.lines[1];
    expect(useSketchStore.getState().startDragEntity(skId, rightLine.id, [42, 0])).toBe(true);
    useSketchStore.getState().updateDragEntity([52, 0]);
    useSketchStore.getState().commitDragEntity();

    sk = sketchById(useDocumentStore.getState().document, skId)!;
    const xs = sk.lines.flatMap((l) => [sk.solved[`${l.id}_p1`][0], sk.solved[`${l.id}_p2`][0]]);
    expect(Math.min(...xs)).toBeCloseTo(-52, 2);
    expect(Math.max(...xs)).toBeCloseTo(52, 2);
    expect(sk.solved[centerPt!.id][0]).toBeCloseTo(0, 3);
    expect(sk.solved[centerPt!.id][1]).toBeCloseTo(0, 3);

    // Delete all 4 lines -> center point and origin constraint clean up too
    useDocumentStore.getState().dispatch({
      type: 'sketch.removeLines',
      version: 1,
      params: { sketch: skId, lines: sk.lines.map((l) => l.id) },
    });
    sk = sketchById(useDocumentStore.getState().document, skId)!;
    expect(sk.lines).toHaveLength(0);
    expect(Object.values(sk.entities).filter((e) => e.kind === 'point')).toHaveLength(0);
    expect(Object.values(sk.constraints)).toHaveLength(0);

    // Free center rectangle at [20, 15]: side drag keeps center pinned; dragging center translates rigidly
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().setRectMode('center');
    useSketchStore.getState().setCursor([20, 15, 0], null);
    useSketchStore.getState().addPoint([20, 15, 0]);
    useSketchStore.getState().addPoint([30, 20, 0]);
    sk = sketchById(useDocumentStore.getState().document, skId)!;
    const freeCenter = Object.values(sk.entities).find((e) => e.kind === 'point' && !e.ownerId)!;
    useSketchStore.getState().cancel();

    expect(useSketchStore.getState().startDragEntity(skId, sk.lines[1].id, [30, 15])).toBe(true);
    useSketchStore.getState().updateDragEntity([35, 15]);
    useSketchStore.getState().commitDragEntity();
    sk = sketchById(useDocumentStore.getState().document, skId)!;
    const freeXs = sk.lines.flatMap((l) => [sk.solved[`${l.id}_p1`][0], sk.solved[`${l.id}_p2`][0]]);
    expect(Math.min(...freeXs)).toBeCloseTo(5, 2);
    expect(Math.max(...freeXs)).toBeCloseTo(35, 2);
    expect(sk.solved[freeCenter.id][0]).toBeCloseTo(20, 2);
    expect(sk.solved[freeCenter.id][1]).toBeCloseTo(15, 2);

    expect(useSketchStore.getState().startDragEntity(skId, freeCenter.id, [20, 15])).toBe(true);
    expect(useSketchStore.getState().dragSession?.isPointDrag).toBe(true);
    useSketchStore.getState().updateDragEntity([24, 0], 'onCurve');
    useSketchStore.getState().commitDragEntity();
    sk = sketchById(useDocumentStore.getState().document, skId)!;
    const transXs = sk.lines.flatMap((l) => [sk.solved[`${l.id}_p1`][0], sk.solved[`${l.id}_p2`][0]]);
    const transYs = sk.lines.flatMap((l) => [sk.solved[`${l.id}_p1`][1], sk.solved[`${l.id}_p2`][1]]);
    expect(sk.solved[freeCenter.id][0]).toBeCloseTo(24, 2);
    expect(sk.solved[freeCenter.id][1]).toBeCloseTo(0, 2);
    expect(Math.max(...transXs) - Math.min(...transXs)).toBeCloseTo(30, 2);
    expect(Math.max(...transYs) - Math.min(...transYs)).toBeCloseTo(10, 2);
    expect(
      Object.values(sk.constraints).some(
        (c) => c.kind === 'pointOnCurve' && c.refs.includes(freeCenter.id) && c.refs.includes('axis_u'),
      ),
    ).toBe(true);

    // Drag along X axis to Origin [0, 0] -> slides all 4 corners to center at Origin and locks coincident
    expect(useSketchStore.getState().startDragEntity(skId, freeCenter.id, [24, 0])).toBe(true);
    expect(useSketchStore.getState().dragSession?.isPointDrag).toBe(true);
    useSketchStore.getState().updateDragEntity([0, 0], 'center');
    useSketchStore.getState().commitDragEntity();
    sk = sketchById(useDocumentStore.getState().document, skId)!;
    expect(sk.solved[freeCenter.id][0]).toBeCloseTo(0, 2);
    expect(sk.solved[freeCenter.id][1]).toBeCloseTo(0, 2);
    expect(
      Object.values(sk.constraints).some(
        (c) => c.kind === 'coincident' && c.refs.includes(freeCenter.id) && c.refs.includes(ORIGIN_POINT_ID),
      ),
    ).toBe(true);
  });

  it('preserves 84 x 53.4 mm outer rectangle dimensions and center lock when filleting all 4 corners by 8 mm', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startRectangle();
    store.setRectMode('center');
    store.setCursor([0, 0, 0], 'center');
    store.addPoint([0, 0, 0]);
    store.setLockLength(84);
    store.setLockAngle(53.4);
    store.addPoint([42, 26.7, 0]);

    const skId = useSketchStore.getState().sketchId!;
    let sk = sketchById(useDocumentStore.getState().document, skId)!;
    expect(sk.lines).toHaveLength(4);
    expect(Object.values(sk.dimensions)).toHaveLength(2);

    // Fillet all 4 corners by 8 mm
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: skId,
        corners: [
          { line1Id: sk.lines[0].id, line2Id: sk.lines[1].id },
          { line1Id: sk.lines[1].id, line2Id: sk.lines[2].id },
          { line1Id: sk.lines[2].id, line2Id: sk.lines[3].id },
          { line1Id: sk.lines[3].id, line2Id: sk.lines[0].id },
        ],
        radius: 8,
      },
    });

    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    sk = sketchById(doc, skId)!;
    const check = solveRecord(sk, ctx);
    expect(check.result.status).toBe('ok');
    expect(sk.arcs).toHaveLength(4);
    for (const arc of sk.arcs) {
      expect(arcRadius(sk, arc.id)).toBeCloseTo(8, 2);
    }

    // Outer bounds MUST stay [-42, +42] x [-26.7, +26.7] (84 x 53.4 mm), NOT 100 x 69.4 mm!
    const lineXs = sk.lines.flatMap((l) => [sk.solved[`${l.id}_p1`][0], sk.solved[`${l.id}_p2`][0]]);
    const lineYs = sk.lines.flatMap((l) => [sk.solved[`${l.id}_p1`][1], sk.solved[`${l.id}_p2`][1]]);
    expect(Math.min(...lineXs)).toBeCloseTo(-42, 2);
    expect(Math.max(...lineXs)).toBeCloseTo(42, 2);
    expect(Math.min(...lineYs)).toBeCloseTo(-26.7, 2);
    expect(Math.max(...lineYs)).toBeCloseTo(26.7, 2);

    // Remaining straight legs are 84 - 16 = 68 mm (horizontal) and 53.4 - 16 = 37.4 mm (vertical)
    expect(legLength(sk, sk.lines[0].id, ctx)).toBeCloseTo(68, 2);
    expect(legLength(sk, sk.lines[1].id, ctx)).toBeCloseTo(37.4, 2);

    // Editing the radius from 8 mm to 5 mm keeps outer bounds 84 x 53.4 mm and grows straight legs to 74 x 43.4 mm
    const relation = sk.cornerRelations![0];
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: skId,
        cornerId: relation.id,
        corners: relation.corners,
        radius: 5,
      },
    });
    const docAfter = useDocumentStore.getState().document;
    sk = sketchById(docAfter, skId)!;
    const ctxAfter = parameterContext(docAfter);
    expect(legLength(sk, sk.lines[0].id, ctxAfter)).toBeCloseTo(74, 2);
    expect(legLength(sk, sk.lines[1].id, ctxAfter)).toBeCloseTo(43.4, 2);
  });

  it('preserves 84 x 53.4 mm outer rectangle dimensions when chamfering all 4 corners by 8 mm', () => {
    const skInitial = makeConstrainedRect('sk_ch', 84, 53.4, true);
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: 'sk_ch',
        corners: [
          { line1Id: 'l1', line2Id: 'l2' },
          { line1Id: 'l2', line2Id: 'l3' },
          { line1Id: 'l3', line2Id: 'l4' },
          { line1Id: 'l4', line2Id: 'l1' },
        ],
        mode: 'equal',
        distance1: 8,
      },
    });
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    const sk = sketchById(doc, 'sk_ch')!;
    expect(solveRecord(sk, ctx).result.status).toBe('ok');
    expect(legLength(sk, 'l1', ctx)).toBeCloseTo(68, 2);
    expect(legLength(sk, 'l2', ctx)).toBeCloseTo(37.4, 2);
    void skInitial;
  });

  it('seeds all 4 corners when pre-selecting all 4 edges of a rectangle and starting sketch fillet', () => {
    makeConstrainedRect('sk_rect4', 40, 30, true);
    useSketchStore.getState().openSketch('sk_rect4');
    useSelectionStore.setState({
      items: [
        { kind: 'sketchEntity', sketch: 'sk_rect4', entity: 'l1' },
        { kind: 'sketchEntity', sketch: 'sk_rect4', entity: 'l2' },
        { kind: 'sketchEntity', sketch: 'sk_rect4', entity: 'l3' },
        { kind: 'sketchEntity', sketch: 'sk_rect4', entity: 'l4' },
      ],
    });
    useSketchStore.getState().startSketchFillet();
    expect(useSketchStore.getState().cornerPicks).toHaveLength(4);
    expect(useSketchStore.getState().confirmSketchFillet()).toBe(true);
    const sk = sketchById(useDocumentStore.getState().document, 'sk_rect4')!;
    expect(sk.arcs).toHaveLength(4);
  });

  it('toggles between sketch fillet and chamfer while preserving selected corners and size', () => {
    makeConstrainedRect('sk_toggle', 40, 30, true);
    useSketchStore.getState().openSketch('sk_toggle');
    useSketchStore.getState().startSketchFillet();
    useSketchStore.getState().clickCornerLine('l1');
    useSketchStore.getState().clickCornerLine('l2');
    useSketchStore.getState().setSketchFilletRadius('4.5', 'type');
    expect(useSketchStore.getState().cornerPicks).toHaveLength(1);

    useSketchStore.getState().switchCornerTool('chamfer');
    expect(useSketchStore.getState().tool).toBe('chamfer');
    expect(useSketchStore.getState().cornerPicks).toHaveLength(1);
    expect(useSketchStore.getState().chamferDist1).toBe('4.5');

    useSketchStore.getState().setChamferDist1('3', 'type');
    useSketchStore.getState().switchCornerTool('sketchFillet');
    expect(useSketchStore.getState().tool).toBe('sketchFillet');
    expect(useSketchStore.getState().cornerPicks).toHaveLength(1);
    expect(useSketchStore.getState().sketchFilletRadius).toBe('3');
  });

  it('snips corners when swiping across both legs or through a vertex without double-toggling', () => {
    makeConstrainedRect('sk_swipe', 40, 30, true);
    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, 'sk_swipe')!;
    const ctx = parameterContext(doc);

    // Swipe diagonally across the (40, 0) corner legs l1 (y=0) and l2 (x=40)
    const crossedIds: string[] = [];
    const crossedUv = new Map<string, [number, number]>();
    const swipedKeys = new Set<string>();
    const hit1 = collectSwipedCorners(sk, [35, -3], [43, 5], ctx, 1.5, crossedIds, crossedUv, swipedKeys);
    expect(hit1).toHaveLength(1);
    expect([hit1[0].line1Id, hit1[0].line2Id].sort()).toEqual(['l1', 'l2']);

    // Continuing the same stroke over the same corner does not double-toggle it
    const hitRepeat = collectSwipedCorners(sk, [43, 5], [36, -2], ctx, 1.5, crossedIds, crossedUv, swipedKeys);
    expect(hitRepeat).toHaveLength(0);

    // Swiping directly across the (0, 30) vertex snips the (l3, l4) corner
    const hit2 = collectSwipedCorners(sk, [-2, 28], [2, 32], ctx, 2, crossedIds, crossedUv, swipedKeys);
    expect(hit2).toHaveLength(1);
    expect([hit2[0].line1Id, hit2[0].line2Id].sort()).toEqual(['l3', 'l4']);
  });

  it('supports 2-Distance, Chord, G2, G3, Custom, and Printable sketch fillet profiles with closed loops and re-editing', () => {
    // 1. 2-Distance fillet (asymmetric smooth spline + closed loop + editCorner round-trip)
    makeConstrainedRect('sk_2d', 40, 30, true);
    useSketchStore.getState().openSketch('sk_2d');
    useSketchStore.getState().startSketchFillet();
    useSketchStore.getState().clickCornerLine('l1');
    useSketchStore.getState().clickCornerLine('l2');
    useSketchStore.getState().setSketchFilletType('twoDistances');
    useSketchStore.getState().setSketchFilletRadius('3', 'type');
    useSketchStore.getState().setSketchFilletDist2('7', 'type');
    expect(useSketchStore.getState().confirmSketchFillet()).toBe(true);

    let doc = useDocumentStore.getState().document;
    let sk = sketchById(doc, 'sk_2d')!;
    expect(sk.splines).toHaveLength(1);
    expect(sk.arcs).toHaveLength(0);
    expect(documentLoops(doc).filter((l) => l.sketchId === 'sk_2d').length).toBeGreaterThanOrEqual(1);
    const relId = sk.cornerRelations![0].id;
    expect(useSketchStore.getState().editCorner('sk_2d', relId)).toBe(true);
    expect(useSketchStore.getState().sketchFilletType).toBe('twoDistances');
    expect(useSketchStore.getState().sketchFilletRadius).toBe('3');
    expect(useSketchStore.getState().sketchFilletDist2).toBe('7');
    useSketchStore.getState().cancel();

    // 2. G2, G3, Custom spline profiles + Chord length
    for (const continuity of ['G2', 'G3', 'custom'] as const) {
      useDocumentStore.getState().reset();
      useSketchStore.getState().finishSketch();
      const id = `sk_${continuity}`;
      makeConstrainedRect(id, 40, 30, true);
      useSketchStore.getState().openSketch(id);
      useSketchStore.getState().startSketchFillet();
      useSketchStore.getState().clickCornerLine('l1');
      useSketchStore.getState().clickCornerLine('l2');
      useSketchStore.getState().setSketchFilletType('chordLength');
      useSketchStore.getState().setSketchFilletRadius('6', 'type');
      useSketchStore.getState().setSketchFilletContinuity(continuity);
      if (continuity === 'custom') {
        useSketchStore.getState().setSketchFilletFullness(1.3);
        useSketchStore.getState().setSketchFilletSkew(0.2);
      }
      expect(useSketchStore.getState().confirmSketchFillet()).toBe(true);
      doc = useDocumentStore.getState().document;
      sk = sketchById(doc, id)!;
      expect(sk.splines).toHaveLength(1);
      expect(documentLoops(doc).filter((l) => l.sketchId === id).length).toBeGreaterThanOrEqual(1);
    }

    // 3. Printable profile: 1 straight chamfer line + 1 tangent circular arc, supports Flip & Angle, and restores cleanly on edit
    useDocumentStore.getState().reset();
    useSketchStore.getState().finishSketch();
    makeConstrainedRect('sk_print', 40, 30, true);
    useSketchStore.getState().openSketch('sk_print');
    useSketchStore.getState().startSketchFillet();
    useSketchStore.getState().clickCornerLine('l1');
    useSketchStore.getState().clickCornerLine('l2');
    useSketchStore.getState().setSketchFilletRadius('5', 'type');
    useSketchStore.getState().setSketchFilletContinuity('print');
    useSketchStore.getState().setSketchFilletPrintAngle(45);
    useSketchStore.getState().toggleSketchFilletPrintFlip();
    expect(useSketchStore.getState().confirmSketchFillet()).toBe(true);

    doc = useDocumentStore.getState().document;
    sk = sketchById(doc, 'sk_print')!;
    expect(sk.arcs).toHaveLength(1);
    // Original 4 rectangle lines + 1 printable chamfer lead-in line = 5 lines
    expect(sk.lines).toHaveLength(5);
    expect(documentLoops(doc).filter((l) => l.sketchId === 'sk_print').length).toBeGreaterThanOrEqual(1);

    // Re-editing restores cleanly and switches back to circular without leftover chamfer line
    const printRelId = sk.cornerRelations![0].id;
    expect(useSketchStore.getState().editCorner('sk_print', printRelId)).toBe(true);
    expect(useSketchStore.getState().sketchFilletContinuity).toBe('print');
    expect(useSketchStore.getState().sketchFilletPrintFlip).toBe(true);
    useSketchStore.getState().setSketchFilletContinuity('circular');
    expect(useSketchStore.getState().confirmSketchFillet()).toBe(true);
    doc = useDocumentStore.getState().document;
    sk = sketchById(doc, 'sk_print')!;
    expect(sk.arcs).toHaveLength(1);
    expect(sk.lines).toHaveLength(4);
  });
});

