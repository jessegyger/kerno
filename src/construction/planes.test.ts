import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../solid/extrude';
import '../solid/splitBody';
import '../solid/mirror';
import '../kernel/features';
import './planes';
import './constructionPlaneTools';
import { createNewDocument } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { buildDocumentBodies, regenerateDocument } from '../kernel/regen';
import { useSketchStore } from '../sketch/store';
import { useConstructionPlaneStore } from './constructionPlaneSession';
import { createAngleGizmo } from './angleGizmo';
import { anglePlaneGesture, isAngleGizmoDragging } from './constructionPlaneGesture';
import {
  computeAnglePlaneFrame,
  computeMidplaneFrame,
  computeOffsetPlaneFrame,
  computeTangentPlaneFrame,
  computeThreePointsPlaneFrame,
  computeTwoEdgesPlaneFrame,
  defaultConstructionPlaneBounds,
  parseConstructionPlaneBounds,
  resolveDocumentConstructionPlanes,
} from './planes';
import { mirrorGesture } from '../solid/mirrorGesture';
import { useMirrorStore } from '../solid/mirrorSession';
import { splitBodyGesture } from '../solid/splitBodyGesture';
import { useSplitBodyStore } from '../solid/splitBodySession';
import { sectionAnalysisGesture } from '../solid/sectionAnalysisGesture';
import { useSectionAnalysisStore } from '../solid/sectionAnalysisSession';
import * as THREE from 'three';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';

function resetDoc() {
  useConstructionPlaneStore.getState().close();
  useSketchStore.getState().cancel();
  useDocumentStore.getState().reset(createNewDocument());
}

describe('construction planes: offset plane & plane at angle', () => {
  beforeEach(() => {
    resetDoc();
  });

  it('computes offset plane frame and supports flip', () => {
    const f1 = computeOffsetPlaneFrame([0, 0, 0], [0, 0, 1], 25, false);
    expect(f1.origin[2]).toBeCloseTo(25, 5);
    expect(f1.normal).toEqual([0, 0, 1]);

    const f2 = computeOffsetPlaneFrame([0, 0, 0], [0, 0, 1], 25, true);
    expect(f2.origin[2]).toBeCloseTo(-25, 5);
    expect(f2.normal).toEqual([0, 0, -1]);
  });

  it('computes plane at angle using Rodrigues rotation around axis', () => {
    const f0 = computeAnglePlaneFrame([0, 0, 0], [10, 0, 0], [0, 0, 1], 0);
    expect(f0.normal[0]).toBeCloseTo(0, 5);
    expect(f0.normal[1]).toBeCloseTo(0, 5);
    expect(f0.normal[2]).toBeCloseTo(1, 5);

    const f90 = computeAnglePlaneFrame([0, 0, 0], [10, 0, 0], [0, 0, 1], 90);
    expect(f90.normal[0]).toBeCloseTo(0, 5);
    expect(Math.abs(f90.normal[1])).toBeCloseTo(1, 5);
    expect(f90.normal[2]).toBeCloseTo(0, 5);

    const f45 = computeAnglePlaneFrame([0, 0, 0], [10, 0, 0], [0, 0, 1], 45);
    expect(f45.normal[2]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(Math.abs(f45.normal[1])).toBeCloseTo(Math.SQRT1_2, 5);
  });

  it('creates, hides, edits, and deletes an offset plane in the document', () => {
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'construction.offsetPlane.create',
      version: 1,
      params: {
        id: 'cp_offset_1',
        name: 'Offset Plane 1',
        base: { kind: 'datum', id: 'dat_plane_xy' },
        distance: '20',
        flipped: false,
      },
    });

    let doc = useDocumentStore.getState().document;
    expect(doc.datums.cp_offset_1).toBeTruthy();
    expect(doc.datums.cp_offset_1.origin).toEqual([0, 0, 20]);
    expect(doc.datums.cp_offset_1.visible).toBe(true);
    expect(resolveDocumentConstructionPlanes(doc)).toHaveLength(1);

    store.setFeatureVisible('cp_offset_1', false);
    doc = useDocumentStore.getState().document;
    expect(doc.features.find((f) => f.id === 'cp_offset_1')?.visible).toBe(false);
    expect(doc.datums.cp_offset_1.visible).toBe(false);

    store.dispatch({
      type: 'feature.update',
      version: 1,
      params: {
        id: 'cp_offset_1',
        params: {
          distance: { expr: '35', unit: 'length' },
          flipped: true,
        },
      },
    });
    doc = useDocumentStore.getState().document;
    expect(doc.datums.cp_offset_1.origin[2]).toBeCloseTo(-35, 5);
    expect(doc.datums.cp_offset_1.direction[2]).toBeCloseTo(-1, 5);

    store.dispatch({
      type: 'feature.delete',
      version: 1,
      params: { id: 'cp_offset_1' },
    });
    doc = useDocumentStore.getState().document;
    expect(doc.datums.cp_offset_1).toBeUndefined();
    expect(resolveDocumentConstructionPlanes(doc)).toHaveLength(0);
  });

  it('creates a plane at angle around a sketch line and updates downstream sketch placement on regen', () => {
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_base', plane: 'xy' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: 'sk_base',
        plane: 'xy',
        id: 'ln_hinge',
        start: [0, 0],
        length: '40',
        angle: '0',
      },
    });
    store.dispatch({
      type: 'construction.anglePlane.create',
      version: 1,
      params: {
        id: 'cp_angle_1',
        axis: {
          kind: 'sketchLine',
          sketchId: 'sk_base',
          lineId: 'ln_hinge',
          start: [0, 0, 0],
          end: [40, 0, 0],
        },
        refPlane: { kind: 'datum', id: 'dat_plane_xy' },
        angle: '30',
      },
    });

    // Start a sketch on the construction plane via pickDatumPlane
    useSketchStore.getState().pickDatumPlane('cp_angle_1');
    const createdSketchId = useSketchStore.getState().sketchId!;
    expect(createdSketchId).toBeTruthy();

    let doc = useDocumentStore.getState().document;
    const skFeat = doc.features.find((f) => f.id === createdSketchId)!;
    expect(skFeat.refs.plane).toEqual({ kind: 'datum', id: 'cp_angle_1' });

    // Edit angle to 90 deg and regenerate
    store.dispatch({
      type: 'feature.update',
      version: 1,
      params: {
        id: 'cp_angle_1',
        params: { angle: { expr: '90', unit: 'angle' } },
      },
    });
    doc = useDocumentStore.getState().document;
    const adapter = new SMLibKernelAdapter();
    const report = regenerateDocument(doc, adapter);
    expect(report.features.every((f) => f.status === 'ok')).toBe(true);
    expect(doc.datums.cp_angle_1.direction[2]).toBeCloseTo(0, 4);
    expect(Math.abs(doc.datums.cp_angle_1.direction[1])).toBeCloseTo(1, 4);

    // Downstream sketch placement updated parametrically during regen
    const workingDoc = structuredClone(doc);
    buildDocumentBodies(workingDoc, adapter);
    const regenSk = workingDoc.features.find((f) => f.id === createdSketchId)!;
    const placement = regenSk.params.placement as { normal: [number, number, number] };
    expect(placement.normal[2]).toBeCloseTo(0, 4);
    expect(Math.abs(placement.normal[1])).toBeCloseTo(1, 4);
  });

  it('supports interactive session store create, edit, and commit for both tools', () => {
    const session = useConstructionPlaneStore.getState();
    session.openOffset();
    expect(useConstructionPlaneStore.getState().active).toBe(true);
    expect(useConstructionPlaneStore.getState().tool).toBe('offset');

    session.setOffsetWorldPlane('xz');
    session.setOffsetDistance('15', 'type');
    session.flipOffset();
    session.commit();

    let doc = useDocumentStore.getState().document;
    const feat = doc.features.find((f) => f.type === 'construction.offsetPlane')!;
    expect(feat).toBeTruthy();
    expect(doc.datums[feat.id].origin[1]).toBeCloseTo(15, 5);

    // Edit the created plane
    useConstructionPlaneStore.getState().edit(feat);
    expect(useConstructionPlaneStore.getState().editingId).toBe(feat.id);
    useConstructionPlaneStore.getState().setOffsetDistance('42', 'type');
    useConstructionPlaneStore.getState().commit();

    doc = useDocumentStore.getState().document;
    expect(doc.datums[feat.id].origin[1]).toBeCloseTo(42, 5);

    // Angle plane session
    useConstructionPlaneStore.getState().openAngle();
    useConstructionPlaneStore.getState().setAngleWorldAxis('dat_axis_y');
    useConstructionPlaneStore.getState().setAngleValue('45', 'type');
    useConstructionPlaneStore.getState().commit();

    doc = useDocumentStore.getState().document;
    const angleFeat = doc.features.find((f) => f.type === 'construction.anglePlane')!;
    expect(angleFeat).toBeTruthy();
    expect(doc.datums[angleFeat.id].kind).toBe('plane');
  });

  it('computes midplanes for parallel and angled planes and supports create, edit, hide, delete', () => {
    // 1. Opposing parallel faces (e.g. z=0 and z=40)
    const par = computeMidplaneFrame([5, 5, 0], [0, 0, -1], [15, 15, 40], [0, 0, 1]);
    expect(par.origin).toEqual([10, 10, 20]);
    expect(Math.abs(par.normal[2])).toBeCloseTo(1, 5);

    // 2. Perpendicular / angled faces (x=0 face center [0,5,5] and y=0 face center [5,0,5])
    const bis = computeMidplaneFrame([0, 5, 5], [-1, 0, 0], [5, 0, 5], [0, -1, 0]);
    expect(bis.origin[0]).toBeCloseTo(0, 5);
    expect(bis.origin[1]).toBeCloseTo(0, 5);
    // Bisector of x=0 and y=0 between [0,5,5] and [5,0,5] is x = y -> normal ~ (-1, 1, 0)/sqrt(2)
    expect(Math.abs(bis.normal[0])).toBeCloseTo(Math.SQRT1_2, 5);
    expect(Math.abs(bis.normal[1])).toBeCloseTo(Math.SQRT1_2, 5);
    expect(bis.normal[0] * bis.normal[1]).toBeLessThan(0);

    // 3. Session create & edit & regen
    const session = useConstructionPlaneStore.getState();
    session.openMidplane();
    expect(useConstructionPlaneStore.getState().tool).toBe('midplane');
    expect(useConstructionPlaneStore.getState().midplanePick).toBe(1);

    session.pickMidplaneRef({
      kind: 'face',
      body: 'body_1',
      faceName: 'top',
      origin: [0, 0, 30],
      normal: [0, 0, 1],
    });
    // Auto-advances to side 2
    expect(useConstructionPlaneStore.getState().midplanePick).toBe(2);

    session.pickMidplaneRef({
      kind: 'face',
      body: 'body_1',
      faceName: 'bottom',
      origin: [0, 0, -10],
      normal: [0, 0, -1],
    });
    session.commit();

    let doc = useDocumentStore.getState().document;
    const midFeat = doc.features.find((f) => f.type === 'construction.midplane')!;
    expect(midFeat).toBeTruthy();
    expect(doc.datums[midFeat.id].origin[2]).toBeCloseTo(10, 5);
    expect(Math.abs(doc.datums[midFeat.id].direction[2])).toBeCloseTo(1, 5);

    // Edit to pick XY datum plane as side 2 -> midpoint between z=30 and z=0 is z=15
    useConstructionPlaneStore.getState().edit(midFeat);
    expect(useConstructionPlaneStore.getState().editingId).toBe(midFeat.id);
    useConstructionPlaneStore.getState().setMidplaneSide(2, { kind: 'datum', id: 'dat_plane_xy' });
    useConstructionPlaneStore.getState().commit();

    doc = useDocumentStore.getState().document;
    expect(doc.datums[midFeat.id].origin[2]).toBeCloseTo(15, 5);

    // Hide & show & delete
    useDocumentStore.getState().setFeatureVisible(midFeat.id, false);
    doc = useDocumentStore.getState().document;
    expect(doc.datums[midFeat.id].visible).toBe(false);

    useDocumentStore.getState().setFeatureVisible(midFeat.id, true);
    doc = useDocumentStore.getState().document;
    expect(doc.datums[midFeat.id].visible).toBe(true);

    useDocumentStore.getState().dispatch({
      type: 'feature.delete',
      version: 1,
      params: { id: midFeat.id },
    });
    doc = useDocumentStore.getState().document;
    expect(doc.datums[midFeat.id]).toBeUndefined();
  });

  it('tracks hoveredConstructionId in Mirror, Split Body, and Section Analysis gestures', () => {
    const cpGroup = new THREE.Group();
    const quad = new THREE.Mesh(
      new THREE.PlaneGeometry(50, 50),
      new THREE.MeshBasicMaterial(),
    );
    quad.userData = {
      constructionPlaneId: 'cp_hover_1',
      planeOrigin: [0, 0, 10],
      planeNormal: [0, 0, 1],
    };
    quad.updateMatrixWorld();
    cpGroup.add(quad);

    const makeHost = (hitPlane: boolean): ToolGestureHost => {
      const raycaster = new THREE.Raycaster();
      raycaster.ray.origin.set(hitPlane ? 0 : 500, hitPlane ? 0 : 500, 50);
      raycaster.ray.direction.set(0, 0, -1);
      return {
        raycaster,
        camera: new THREE.PerspectiveCamera(),
        viewWidth: 800,
        viewHeight: 600,
        pickHeight: 600,
        solidGroup: new THREE.Group(),
        constructionPlaneGroup: cpGroup,
        solids: [],
        clipPlanes: [],
        arrows: [],
        loops: [],
        selectedLoopKeys: [],
        rememberFace: () => {},
        markArrow: () => {},
        cursor: () => '',
        setCursor: () => {},
      };
    };
    const ev: ToolPointer = {
      clientX: 400,
      clientY: 300,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      buttons: 0,
    };

    // Mirror plane step hover
    useMirrorStore.getState().open();
    useMirrorStore.getState().setPick('plane');
    mirrorGesture.claimPointerMove?.(ev, makeHost(true));
    expect(useMirrorStore.getState().hoveredConstructionId).toBe('cp_hover_1');
    mirrorGesture.claimPointerMove?.(ev, makeHost(false));
    expect(useMirrorStore.getState().hoveredConstructionId).toBeNull();
    useMirrorStore.getState().close();

    // Split Body tool step hover
    useSplitBodyStore.getState().open();
    useSplitBodyStore.getState().setPick('tool');
    splitBodyGesture.claimPointerMove?.(ev, makeHost(true));
    expect(useSplitBodyStore.getState().hoveredConstructionId).toBe('cp_hover_1');
    splitBodyGesture.claimPointerMove?.(ev, makeHost(false));
    expect(useSplitBodyStore.getState().hoveredConstructionId).toBeNull();
    useSplitBodyStore.getState().close();

    // Section Analysis hover
    useSectionAnalysisStore.getState().open();
    sectionAnalysisGesture.pointerMove?.(ev, makeHost(true));
    expect(useSectionAnalysisStore.getState().hoveredConstructionId).toBe('cp_hover_1');
    sectionAnalysisGesture.pointerMove?.(ev, makeHost(false));
    expect(useSectionAnalysisStore.getState().hoveredConstructionId).toBeNull();
    useSectionAnalysisStore.getState().close();
  });

  it('persists custom edge-resized bounds for offset, angle, and midplane construction planes', () => {
    expect(parseConstructionPlaneBounds([-40, 60, -25, 35])).toEqual([-40, 60, -25, 35]);
    expect(parseConstructionPlaneBounds([10, 12, -20, 20])).toBeUndefined(); // width < 4
    expect(parseConstructionPlaneBounds(null)).toBeUndefined();

    const fallback = defaultConstructionPlaneBounds(
      { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      [10, -5, 0],
      false,
      50,
    );
    expect(fallback[0]).toBeLessThan(fallback[1]);
    expect(fallback[2]).toBeLessThan(fallback[3]);

    // Preview bounds in session store carry through commit() and edit()
    const session = useConstructionPlaneStore.getState();
    session.openOffset();
    session.setOffsetWorldPlane('xy');
    session.setOffsetDistance('10', 'type');
    session.setPreviewBounds([-80, 120, -45, 75]);
    session.commit();

    let doc = useDocumentStore.getState().document;
    let resolved = resolveDocumentConstructionPlanes(doc);
    expect(resolved).toHaveLength(1);
    expect(resolved[0].bounds).toEqual([-80, 120, -45, 75]);

    // Direct feature.update from Viewport edge drag updates bounds without changing frame
    useDocumentStore.getState().dispatch({
      type: 'feature.update',
      version: 1,
      params: {
        id: resolved[0].id,
        params: { bounds: [-100, 140, -60, 90] },
      },
    });
    doc = useDocumentStore.getState().document;
    resolved = resolveDocumentConstructionPlanes(doc);
    expect(resolved[0].bounds).toEqual([-100, 140, -60, 90]);
    expect(resolved[0].origin).toEqual([0, 0, 10]);

    // Edit session loads existing bounds
    const feat = doc.features.find((f) => f.id === resolved[0].id)!;
    useConstructionPlaneStore.getState().edit(feat);
    expect(useConstructionPlaneStore.getState().previewBounds).toEqual([-100, 140, -60, 90]);
    useConstructionPlaneStore.getState().close();
  });

  it('keeps angle gizmo full circle and quadrant marks visible while dragging and snaps to 90° detents', () => {
    const store = useConstructionPlaneStore.getState();
    store.openAngle();
    store.setAngleAxis({ kind: 'datumAxis', id: 'dat_axis_x' });
    store.setAngleValue('0', 'type');

    const gizmo = createAngleGizmo();
    gizmo.setFrame([0, 0, 0], [0, 0, 1], [0, -1, 0], [1, 0, 0]);
    gizmo.setAngleDeg(0);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(100, 0, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    gizmo.pose(camera, 800);
    gizmo.group.updateMatrixWorld(true);

    const ringRoot = gizmo.group.children[0];
    const fullStroke = ringRoot.children[0];
    const fullFill = ringRoot.children[1];
    const idleArc = ringRoot.children[2];
    const ticksGroup = ringRoot.children[3];
    const beadGroup = ringRoot.children[4];

    const dom = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 800,
        height: 800,
        right: 800,
        bottom: 800,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    } as unknown as HTMLElement;

    const projectToClient = (world: THREE.Vector3) => {
      const ndc = world.clone().project(camera);
      return {
        x: ((ndc.x + 1) / 2) * 800,
        y: ((1 - ndc.y) / 2) * 800,
      };
    };

    const beadStart = projectToClient(beadGroup.getWorldPosition(new THREE.Vector3()));
    const raycaster = new THREE.Raycaster();
    const makePointer = (clientX: number, clientY: number): ToolPointer => {
      const ndc = new THREE.Vector2((clientX / 800) * 2 - 1, -(clientY / 800) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      return { clientX, clientY, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };
    };

    const host: ToolGestureHost = {
      camera,
      raycaster,
      dom,
      viewWidth: 800,
      viewHeight: 800,
      pickHeight: 800,
      arrows: [],
      loops: [],
      selectedLoopKeys: [],
      solids: [],
      solidGroup: new THREE.Group(),
      originGroup: new THREE.Group(),
      constructionAngleGizmo: gizmo,
      rememberFace: () => {},
      cursor: () => '',
      setCursor: () => {},
      setArcCenter: () => {},
      snapOnPlane: (point) => ({ point, kind: null, uv: [0, 0], wpp: 1, raw: [0, 0], showCenter: null }),
      planeSegments: () => [],
      markArrow: () => {},
    };

    // Before hover/drag: idle arc visible, full circle and quadrant ticks hidden
    expect(idleArc.visible).toBe(true);
    expect(fullFill.visible).toBe(false);
    expect(ticksGroup.visible).toBe(false);

    // Grab the bead
    expect(anglePlaneGesture.claimPointerDown!(makePointer(beadStart.x, beadStart.y), host)).toBe(true);
    expect(isAngleGizmoDragging()).toBe(true);
    expect(idleArc.visible).toBe(false);
    expect(fullStroke.visible).toBe(true);
    expect(fullFill.visible).toBe(true);
    expect(ticksGroup.visible).toBe(true);
    expect(ticksGroup.children).toHaveLength(4);

    // Drag to ~88° (within 4° of 90° quadrant detent)
    const near90World = ringRoot.localToWorld(
      new THREE.Vector3(Math.cos((88 * Math.PI) / 180) * 1.18, Math.sin((88 * Math.PI) / 180) * 1.18, 0),
    );
    const near90Px = projectToClient(near90World);
    expect(anglePlaneGesture.claimPointerMove!(makePointer(near90Px.x, near90Px.y), host)).toBe(true);
    expect(useConstructionPlaneStore.getState().angleValue).toBe('90');
    expect(idleArc.visible).toBe(false);
    expect(fullFill.visible).toBe(true);
    expect(ticksGroup.visible).toBe(true);

    // Release outside the ring -> returns to idle arc
    anglePlaneGesture.pointerUp!(makePointer(10, 10), host);
    expect(isAngleGizmoDragging()).toBe(false);
    expect(idleArc.visible).toBe(true);
    expect(fullFill.visible).toBe(false);
    expect(ticksGroup.visible).toBe(false);

    gizmo.dispose();
    store.close();
  });

  it('moves sketches hosted on a parametric offset plane when the driving parameter changes while preserving UV axes', () => {
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'param.set',
      version: 1,
      params: { name: 'binHeight', expr: '42 mm', unitKind: 'length' },
    });
    store.dispatch({
      type: 'construction.offsetPlane.create',
      version: 1,
      params: {
        id: 'cp_top',
        name: 'Wall top plane',
        base: { kind: 'datum', id: 'dat_plane_xy' },
        distance: 'binHeight',
      },
    });
    store.dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_lip',
        name: 'Lip profile',
        plane: 'xy',
        planeDatumId: 'cp_top',
        placement: {
          origin: [0, 0, 42],
          x: [0, 1, 0],
          y: [-1, 0, 0],
          normal: [0, 0, 1],
        },
      },
    });

    store.dispatch({
      type: 'param.set',
      version: 1,
      params: { name: 'binHeight', expr: '21 mm', unit: 'length' },
    });

    const doc = useDocumentStore.getState().document;
    const sk = doc.features.find((f) => f.id === 'sk_lip')!;
    const placement = (sk.params as { placement?: { origin: number[]; x: number[]; y: number[]; normal: number[] } }).placement;
    expect(placement?.origin).toEqual([0, 0, 21]);
    // Custom UV axes must be preserved when the plane shifts along its normal
    expect(placement?.x).toEqual([0, 1, 0]);
    expect(placement?.y).toEqual([-1, 0, 0]);
    expect(placement?.normal).toEqual([0, 0, 1]);
  });

  it('computes and dispatches Plane Through Two Edges (intersecting, parallel, and rejects skew/collinear)', () => {
    // Intersecting perpendicular edges in XY plane
    const inter = computeTwoEdgesPlaneFrame([0, 0, 5], [10, 0, 5], [0, 0, 5], [0, 10, 5]);
    expect('frame' in inter).toBe(true);
    if ('frame' in inter) {
      expect(inter.frame.origin).toEqual([0, 0, 5]);
      expect(Math.abs(inter.frame.normal[2])).toBeCloseTo(1, 5);
    }

    // Parallel offset edges at Z=0 and Z=10 spanning a diagonal plane
    const par = computeTwoEdgesPlaneFrame([0, 0, 0], [10, 0, 0], [0, 10, 10], [10, 10, 10]);
    expect('frame' in par).toBe(true);
    if ('frame' in par) {
      expect(par.frame.origin).toEqual([5, 5, 5]);
      expect(Math.abs(par.frame.normal[0])).toBeCloseTo(0, 5);
      expect(Math.abs(par.frame.normal[1])).toBeCloseTo(Math.SQRT1_2, 5);
      expect(Math.abs(par.frame.normal[2])).toBeCloseTo(Math.SQRT1_2, 5);
    }

    // Skew edges rejected
    const skew = computeTwoEdgesPlaneFrame([0, 0, 0], [10, 0, 0], [0, 0, 10], [0, 10, 10]);
    expect('error' in skew).toBe(true);

    // Collinear edges rejected
    const col = computeTwoEdgesPlaneFrame([0, 0, 0], [10, 0, 0], [20, 0, 0], [30, 0, 0]);
    expect('error' in col).toBe(true);

    // End-to-end command dispatch & document resolution
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'construction.planeTwoEdges.create',
      version: 1,
      params: {
        edge1: { kind: 'datumAxis', id: 'dat_axis_x' },
        edge2: { kind: 'datumAxis', id: 'dat_axis_y' },
      },
    });
    const resolved = resolveDocumentConstructionPlanes(useDocumentStore.getState().document);
    expect(resolved).toHaveLength(1);
    expect(resolved[0].type).toBe('construction.planeTwoEdges');
    expect(Math.abs(resolved[0].normal[2])).toBeCloseTo(1, 5);
  });

  it('computes and dispatches Plane Through Three Points (triangle and rejects collinear)', () => {
    const tri = computeThreePointsPlaneFrame([0, 0, 12], [10, 0, 12], [0, 20, 12]);
    expect('frame' in tri).toBe(true);
    if ('frame' in tri) {
      expect(tri.frame.origin[2]).toBeCloseTo(12, 5);
      expect(Math.abs(tri.frame.normal[2])).toBeCloseTo(1, 5);
    }

    const col = computeThreePointsPlaneFrame([0, 0, 0], [5, 0, 0], [10, 0, 0]);
    expect('error' in col).toBe(true);

    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'construction.planeThreePoints.create',
      version: 1,
      params: {
        point1: { kind: 'point', point: [0, 0, 0] },
        point2: { kind: 'point', point: [10, 0, 0] },
        point3: { kind: 'point', point: [0, 0, 10] },
      },
    });
    const resolved = resolveDocumentConstructionPlanes(useDocumentStore.getState().document);
    expect(resolved).toHaveLength(1);
    expect(resolved[0].type).toBe('construction.planeThreePoints');
    expect(Math.abs(resolved[0].normal[1])).toBeCloseTo(1, 5);
  });

  it('computes and dispatches Tangent Plane around a cylinder at 0, 90, and 180 deg', () => {
    // Vertical cylinder along Z centered at (0,0,0) with radius 15
    const f0 = computeTangentPlaneFrame([0, 0, 0], [0, 0, 1], 15, [1, 0, 0], [0, 0, 8], 0);
    expect(f0.origin[0]).toBeCloseTo(15, 5);
    expect(f0.origin[1]).toBeCloseTo(0, 5);
    expect(f0.origin[2]).toBeCloseTo(8, 5);
    expect(f0.normal[0]).toBeCloseTo(1, 5);

    const f90 = computeTangentPlaneFrame([0, 0, 0], [0, 0, 1], 15, [1, 0, 0], [0, 0, 8], 90);
    expect(f90.origin[0]).toBeCloseTo(0, 5);
    expect(f90.origin[1]).toBeCloseTo(15, 5);
    expect(f90.normal[1]).toBeCloseTo(1, 5);

    const f180 = computeTangentPlaneFrame([0, 0, 0], [0, 0, 1], 15, [1, 0, 0], [0, 0, 8], 180);
    expect(f180.origin[0]).toBeCloseTo(-15, 5);
    expect(f180.normal[0]).toBeCloseTo(-1, 5);

    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'construction.planeTangent.create',
      version: 1,
      params: {
        face: {
          kind: 'cylinder',
          body: 'body_1',
          faceName: 'face_cyl',
          cylOrigin: [0, 0, 0],
          cylAxis: [0, 0, 1],
          radius: 15,
          refRadial: [1, 0, 0],
          axisAnchor: [0, 0, 8],
        },
        angle: '90 deg',
      },
    });
    const resolved = resolveDocumentConstructionPlanes(useDocumentStore.getState().document);
    expect(resolved).toHaveLength(1);
    expect(resolved[0].type).toBe('construction.planeTangent');
    expect(resolved[0].origin[1]).toBeCloseTo(15, 5);
    expect(resolved[0].normal[1]).toBeCloseTo(1, 5);
  });
});
