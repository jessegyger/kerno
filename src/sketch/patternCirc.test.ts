import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createAngleGizmo, type AngleGizmoHandle } from '../construction/angleGizmo';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { useSelectionStore } from '../session/selection';
import { frameVectors, fromPlaneUv } from '../viewport/planes';
import { toScreen } from '../viewport/sketchSnapOverlay';
import { runToolPointer, type ToolGestureHost, type ToolPointer } from './gesture';
import { sketchById } from './model';
import {
  applySketchPatternCirc,
  computePatternCircAngles,
  computePatternCircPreview,
} from './patternCirc';
import {
  applyPatternCircMarquee,
  resolveCurveCenterUv,
  syncSelectedCircularCenterHover,
} from './patternCircTool';
import { originalSourceIds, selectPatternGeometry } from './patternRelation';
import { useSketchStore } from './store';

describe('2D Sketch Circular Pattern (patternCirc)', () => {
  beforeEach(() => {
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clearCurves();
  });

  it('computes rotation angles for Full, Angle (partial), and Symmetric modes', () => {
    // Full (360 deg): 4 items -> 90, 180, 270 deg in radians
    const full = computePatternCircAngles(4, 'full', 360, false);
    expect(full).toHaveLength(3);
    expect((full[0] * 180) / Math.PI).toBeCloseTo(90, 5);
    expect((full[1] * 180) / Math.PI).toBeCloseTo(180, 5);
    expect((full[2] * 180) / Math.PI).toBeCloseTo(270, 5);

    // Partial (Angle): 3 items across 90 deg CCW -> 45, 90 deg
    const partialCcw = computePatternCircAngles(3, 'partial', 90, false);
    expect(partialCcw).toHaveLength(2);
    expect((partialCcw[0] * 180) / Math.PI).toBeCloseTo(45, 5);
    expect((partialCcw[1] * 180) / Math.PI).toBeCloseTo(90, 5);

    // Partial flipped CW -> -45, -90 deg
    const partialCw = computePatternCircAngles(3, 'partial', 90, true);
    expect(partialCw).toHaveLength(2);
    expect((partialCw[0] * 180) / Math.PI).toBeCloseTo(-45, 5);
    expect((partialCw[1] * 180) / Math.PI).toBeCloseTo(-90, 5);

    // Symmetric: 3 items across 60 deg -> -30, +30 deg
    const sym = computePatternCircAngles(3, 'symmetric', 60, false);
    expect(sym).toHaveLength(2);
    const degs = sym.map((r) => (r * 180) / Math.PI).sort((a, b) => a - b);
    expect(degs[0]).toBeCloseTo(-30, 5);
    expect(degs[1]).toBeCloseTo(30, 5);
  });

  it('clones and rotates a circle around the origin in Full 360 mode', () => {
    const sketch = useSketchStore.getState();
    sketch.startCircle();
    sketch.pickPlane('xy');
    sketch.addPoint([20, 0, 0]);
    sketch.addPoint([25, 0, 0]);

    const doc0 = useDocumentStore.getState().document;
    const sk0 = sketchById(doc0, useSketchStore.getState().sketchId!)!;
    expect(sk0.circles).toHaveLength(1);
    const circleId = sk0.circles[0].id;

    const ctx = parameterContext(doc0);
    const { preview } = computePatternCircPreview(
      sk0,
      [circleId],
      {
        center: [0, 0],
        count: 4,
        type: 'full',
        angle: 360,
        flip: false,
      },
      ctx,
    );
    expect(preview.circles).toHaveLength(3);
    expect(preview.circles[0].center[0]).toBeCloseTo(0, 4);
    expect(preview.circles[0].center[1]).toBeCloseTo(20, 4);
    expect(preview.circles[1].center[0]).toBeCloseTo(-20, 4);
    expect(preview.circles[1].center[1]).toBeCloseTo(0, 4);
    expect(preview.circles[2].center[0]).toBeCloseTo(0, 4);
    expect(preview.circles[2].center[1]).toBeCloseTo(-20, 4);

    const applied = applySketchPatternCirc(
      sk0,
      [circleId],
      {
        center: [0, 0],
        count: 4,
        type: 'full',
        angle: 360,
        flip: false,
      },
      ctx,
    );
    expect(applied.params.circles).toHaveLength(4);
  });

  it('preserves connected rectangle corners when rotated 90 degrees without horizontal/vertical fighting the solver', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([10, -2, 0]);
    sketch.addPoint([20, 2, 0]);

    const doc0 = useDocumentStore.getState().document;
    const sk0 = sketchById(doc0, useSketchStore.getState().sketchId!)!;
    expect(sk0.lines).toHaveLength(4);
    const rectIds = sk0.lines.map((l) => l.id);

    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(rectIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');

    const ok = useSketchStore.getState().confirmPatternCirc();
    expect(ok).toBe(true);

    const doc1 = useDocumentStore.getState().document;
    const sk1 = sketchById(doc1, sk0.id)!;
    expect(sk1.lines).toHaveLength(16);

    // Single-step undo restores original 4 rectangle lines
    useDocumentStore.getState().undo();
    const skUndo = sketchById(useDocumentStore.getState().document, sk0.id)!;
    expect(skUndo.lines).toHaveLength(4);

    // Redo restores all 16 lines
    useDocumentStore.getState().redo();
    const skRedo = sketchById(useDocumentStore.getState().document, sk0.id)!;
    expect(skRedo.lines).toHaveLength(16);
  });

  it('keeps object-pick mode after marquee/multi-select and click toggles; only Center Point advances', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([10, 0, 0]);
    sketch.addPoint([10, 0, 0]);
    sketch.addPoint([10, 10, 0]);
    sketch.addPoint([20, 0, 0]);
    sketch.addPoint([30, 0, 0]);

    const skId = useSketchStore.getState().sketchId!;
    const sk0 = sketchById(useDocumentStore.getState().document, skId)!;
    const [lineA, lineB, lineC] = sk0.lines;
    expect(sk0.lines.length).toBeGreaterThanOrEqual(3);

    useSketchStore.getState().startPatternCirc();
    expect(useSketchStore.getState().patternCircPick).toBe('objects');

    // Click-toggle must select without advancing
    useSketchStore.getState().togglePatternCircObject(lineA.id);
    expect(useSketchStore.getState().patternCircObjectIds).toEqual([lineA.id]);
    expect(useSketchStore.getState().patternCircPick).toBe('objects');

    // Marquee / setPatternCircObjectIds must select without advancing
    useSketchStore.getState().setPatternCircObjectIds([lineA.id, lineB.id], false);
    expect(useSketchStore.getState().patternCircObjectIds).toEqual([lineA.id, lineB.id]);
    expect(useSketchStore.getState().patternCircPick).toBe('objects');

    // Additive marquee still stays on objects
    useSketchStore.getState().setPatternCircObjectIds([lineC.id], true);
    expect(useSketchStore.getState().patternCircObjectIds).toEqual([lineA.id, lineB.id, lineC.id]);
    expect(useSketchStore.getState().patternCircPick).toBe('objects');

    // A marquee that is not editing an existing pattern still replaces the objects
    applyPatternCircMarquee([lineC.id], false);
    expect(useSketchStore.getState().patternCircObjectIds).toEqual([lineC.id]);
    expect(useSketchStore.getState().patternCircPick).toBe('objects');

    // Explicit toolbox control advances to center pick
    useSketchStore.getState().setPatternCircPick('center');
    expect(useSketchStore.getState().patternCircPick).toBe('center');
  });

  it('pre-seeds selected curves, auto-advances to center pick, and resolves circle center when picking a circle', () => {
    const sketch = useSketchStore.getState();
    sketch.startCircle();
    sketch.pickPlane('xy');
    // Hub circle centered at (15, 25)
    sketch.addPoint([15, 25, 0]);
    sketch.addPoint([25, 25, 0]);
    // Satellite circle centered at (35, 25)
    sketch.addPoint([35, 25, 0]);
    sketch.addPoint([38, 25, 0]);

    const skId = useSketchStore.getState().sketchId!;
    const sk0 = sketchById(useDocumentStore.getState().document, skId)!;
    expect(sk0.circles).toHaveLength(2);
    const [hubCircle, satCircle] = sk0.circles;

    // Resolve center UV from the hub circle curve ID
    const resolvedCenter = resolveCurveCenterUv(sk0, hubCircle.id);
    expect(resolvedCenter).toEqual([15, 25]);

    // Pre-select the satellite circle in useSelectionStore
    useSelectionStore.getState().clickCurve(
      { kind: 'line', sketchId: skId, lineId: satCircle.id },
      false,
    );

    // Starting Circular Pattern pre-seeds satCircle and switches pick mode to 'center'
    useSketchStore.getState().startPatternCirc();
    expect(useSketchStore.getState().patternCircObjectIds).toEqual([satCircle.id]);
    expect(useSketchStore.getState().patternCircPick).toBe('center');

    // Picking the hub circle's center sets patternCircCenter and switches pick mode to 'objects'
    useSketchStore.getState().setPatternCircCenter(resolvedCenter);
    expect(useSketchStore.getState().patternCircCenter).toEqual([15, 25]);
    expect(useSketchStore.getState().patternCircPick).toBe('objects');

    useSketchStore.getState().setPatternCircCount(6);
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);

    const sk1 = sketchById(useDocumentStore.getState().document, skId)!;
    // 1 hub circle + 6 satellite circles = 7 circles
    expect(sk1.circles).toHaveLength(7);
  });

  it('highlights the center dot while a circular pattern can be grabbed', () => {
    const { sketchId, circ } = commitPartialPattern();
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    selectPatternGeometry(sketch, circ);
    const camera = patternCamera();
    const centerScreen = toScreen(fromPlaneUv([0, 0], 'xy', sketch.placement), camera, 800, 600);
    const over = pointerAt(centerScreen, 0);
    const host = patternHost(camera, [0, 0]);
    expect(syncSelectedCircularCenterHover(over, host)).toBe(true);
    expect(useSketchStore.getState().patternCircCenterHover).toEqual([0, 0]);

    const away = pointerAt(toScreen(fromPlaneUv([80, 80], 'xy', sketch.placement), camera, 800, 600), 0);
    expect(syncSelectedCircularCenterHover(away, patternHost(camera, [80, 80]))).toBe(false);
    expect(useSketchStore.getState().patternCircCenterHover).toBeNull();

    expect(useSketchStore.getState().editPattern(sketchId, circ.id)).toBe(true);
    expect(
      runToolPointer('pointerMove', over, host),
    ).toBe(true);
    expect(useSketchStore.getState().patternCircCenterHover).toEqual([0, 0]);
    expect(useSketchStore.getState().editingPatternId).toBe(circ.id);
    expect(runToolPointer('pointerMove', away, patternHost(camera, [80, 80]))).toBe(false);
    expect(useSketchStore.getState().patternCircCenterHover).toBeNull();
    expect(useSketchStore.getState().editingPatternId).toBe(circ.id);
  });

  it('keeps the circular pattern edit open when a marquee misses the center', () => {
    const { sketchId, circ } = commitPartialPattern();
    expect(useSketchStore.getState().editPattern(sketchId, circ.id)).toBe(true);
    const ids = [...useSketchStore.getState().patternCircObjectIds];
    expect(ids.length).toBeGreaterThan(0);

    applyPatternCircMarquee([], false);
    expect(useSketchStore.getState().editingPatternId).toBe(circ.id);
    expect(useSketchStore.getState().tool).toBe('patternCirc');
    expect(useSketchStore.getState().mode).toBe('draw');
    expect(useSketchStore.getState().patternCircObjectIds).toEqual(ids);

    useSketchStore.getState().setPatternCircPick('center');
    useSketchStore.getState().setPatternCircCenter([4, 2]);
    expect(useSketchStore.getState().patternCircCenter).toEqual([4, 2]);
    expect(useSketchStore.getState().editingPatternId).toBe(circ.id);
    expect(useSketchStore.getState().tool).toBe('patternCirc');
  });

  it('spins the angle wheel to set the circular pattern angle', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([10, 0, 0]);
    sketch.addPoint([16, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(sourceIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircType('partial');
    useSketchStore.getState().setPatternCircAngle('90');

    const camera = patternCamera();
    const gizmo = createAngleGizmo();
    try {
      const placement = useSketchStore.getState().placement;
      const frame = frameVectors('xy', placement);
      const origin = fromPlaneUv([0, 0], 'xy', placement);
      gizmo.setFrame(
        [origin.x, origin.y, origin.z],
        [frame.x.x, frame.x.y, frame.x.z],
        [frame.y.x, frame.y.y, frame.y.z],
        [frame.normal.x, frame.normal.y, frame.normal.z],
      );
      gizmo.setAngleDeg(90);
      gizmo.pose(camera, 600);
      const startWorld = wheelWorld(gizmo, 90);
      const nextWorld = wheelWorld(gizmo, 150);
      const startScreen = toScreen(startWorld, camera, 800, 600);
      const nextScreen = toScreen(nextWorld, camera, 800, 600);
      const downHost = wheelHost(camera, startWorld, gizmo);
      expect(runToolPointer('pointerDown', pointerAt(startScreen, 1), downHost)).toBe(true);
      const moveHost = wheelHost(camera, nextWorld, gizmo);
      expect(runToolPointer('pointerMove', pointerAt(nextScreen, 1), moveHost)).toBe(true);
      expect(Number(useSketchStore.getState().patternCircAngle)).toBeCloseTo(150, 3);
      expect(useSketchStore.getState().patternCircType).toBe('partial');
      runToolPointer('pointerUp', pointerAt(nextScreen, 0), moveHost);
    } finally {
      gizmo.dispose();
    }
  });

  it('copies sketch text around the center the same way it copies a line', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');
    sketch.addPoint([30, 0, 0]);
    sketch.addPoint([36, 0, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const text = {
      id: 'txt_a',
      origin: [10, 0] as [number, number],
      content: 'A',
      fontId: 'inter',
      fontFamily: 'Inter',
      fontUrl: '/fonts/inter.ttf',
      sizeMm: 8,
      bold: false,
      italic: false,
      tracking: 0,
      lineHeight: 1.2,
      scaleY: 1,
      angle: 0,
      contours: [[[10, 0], [18, 0], [18, 8], [10, 8], [10, 0]] as [number, number][]],
      bbox: { min: [10, 0] as [number, number], max: [18, 8] as [number, number] },
    };
    useDocumentStore.getState().dispatch({
      type: 'sketch.addText',
      version: 1,
      params: { sketch: sketchId, text },
    });
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const lineId = before.lines[0]!.id;
    expect(originalSourceIds(before, [text.id])).toEqual([text.id]);
    expect(originalSourceIds(before, [lineId])).toEqual([lineId]);

    const ctx = parameterContext(useDocumentStore.getState().document);
    const { preview, selectionOrigin } = computePatternCircPreview(
      before,
      [text.id],
      { center: [0, 0], count: 4, type: 'full', angle: 360, flip: false },
      ctx,
    );
    expect(preview.texts).toHaveLength(3);
    expect(preview.lines).toHaveLength(0);
    expect(selectionOrigin[0]).toBeGreaterThan(0);
    const spun = preview.texts![0]!.contours[0]![0]!;
    expect(spun[0]).toBeCloseTo(0, 4);
    expect(spun[1]).toBeCloseTo(10, 4);

    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds([text.id]);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);

    const patterned = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(patterned.texts).toHaveLength(4);
    expect(patterned.texts?.some((item) => item.id === text.id)).toBe(true);
    expect(patterned.lines).toHaveLength(1);
    const copy = patterned.texts?.find((item) => item.id.startsWith('pcopy_'));
    expect(copy).toBeTruthy();
    expect(copy!.origin[0]).toBeCloseTo(0, 4);
    expect(copy!.origin[1]).toBeCloseTo(10, 4);
    expect(copy!.angle).toBeCloseTo(Math.PI / 2, 4);
    expect(patterned.patterns?.[0]?.sourceIds).toEqual([text.id]);

    useDocumentStore.getState().undo();
    const undone = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(undone.texts).toHaveLength(1);
    expect(undone.lines).toHaveLength(1);

    useDocumentStore.getState().dispatch({
      type: 'sketch.patternCirc',
      version: 1,
      params: {
        sketch: sketchId,
        entityIds: [lineId],
        center: [0, 0],
        count: 4,
        type: 'full',
        angle: 360,
        flip: false,
      },
    });
    const linesOnly = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(linesOnly.lines.length).toBeGreaterThan(1);
    expect(linesOnly.texts).toHaveLength(1);
    expect(linesOnly.texts?.[0]?.id).toBe(text.id);
  });
});

function commitPartialPattern() {
  const sketch = useSketchStore.getState();
  sketch.startRectangle();
  sketch.pickPlane('xy');
  sketch.addPoint([10, 0, 0]);
  sketch.addPoint([16, 4, 0]);
  const sketchId = useSketchStore.getState().sketchId!;
  const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
  useSketchStore.getState().startPatternCirc();
  useSketchStore.getState().setPatternCircObjectIds(sourceIds);
  useSketchStore.getState().setPatternCircCenter([0, 0]);
  useSketchStore.getState().setPatternCircCount(3);
  useSketchStore.getState().setPatternCircType('partial');
  useSketchStore.getState().setPatternCircAngle('90');
  expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);
  const made = sketchById(useDocumentStore.getState().document, sketchId)!;
  const circ = made.patterns![0]!;
  return { sketchId, circ };
}

function patternCamera() {
  const camera = new THREE.PerspectiveCamera(50, 800 / 600, 1, 2000);
  camera.position.set(0, 0, 300);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

function pointerAt(screen: { x: number; y: number }, buttons: number): ToolPointer {
  return {
    clientX: screen.x,
    clientY: screen.y,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    buttons,
  };
}

function patternHost(camera: THREE.PerspectiveCamera, uv: [number, number]): ToolGestureHost {
  const raycaster = new THREE.Raycaster();
  const world = fromPlaneUv(uv, 'xy', useSketchStore.getState().placement);
  const ndc = world.clone().project(camera);
  raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
  return gestureHost(camera, raycaster);
}

function wheelHost(
  camera: THREE.PerspectiveCamera,
  world: THREE.Vector3,
  gizmo: AngleGizmoHandle,
): ToolGestureHost {
  const raycaster = new THREE.Raycaster();
  const ndc = world.clone().project(camera);
  raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
  return {
    ...gestureHost(camera, raycaster),
    patternCircAngleGizmo: gizmo,
    dom: {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
        right: 800,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON() {
          return {};
        },
      }),
    } as HTMLElement,
  };
}

function gestureHost(camera: THREE.PerspectiveCamera, raycaster: THREE.Raycaster): ToolGestureHost {
  return {
    raycaster,
    camera,
    pickHeight: 600,
    viewWidth: 800,
    viewHeight: 600,
    arrows: [],
    markArrow: () => {},
    setCursor: () => {},
    cursor: () => 'default',
    loops: [],
    selectedLoopKeys: [],
    solids: [],
    solidGroup: new THREE.Group(),
    rememberFace: () => {},
  };
}

function wheelWorld(gizmo: AngleGizmoHandle, angleDeg: number): THREE.Vector3 {
  gizmo.group.updateMatrixWorld(true);
  const ring = gizmo.group.children[0];
  const radius = Math.max(...ring.children.map((child) => child.position.length()));
  const rad = (angleDeg * Math.PI) / 180;
  return ring.localToWorld(new THREE.Vector3(Math.cos(rad) * radius, Math.sin(rad) * radius, 0));
}
