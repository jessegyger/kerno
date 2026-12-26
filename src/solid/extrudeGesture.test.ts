import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { SketchLoop } from '../sketch/loops';
import { regionKeysOf, useSelectionStore } from '../session/selection';
import { toolForFeature } from '../sketch/registry';
import { bindDraggedInput, type SelectableField } from '../ui/dragInput';
import { ExtrudeArrow } from '../viewport/loopFill';
import { useExtrudeStore } from './session';
import { extrudeGesture } from './extrudeGesture';
import { useFilletStore } from './filletSession';
import './extrudeTool';
import './filletTool';

function field(): SelectableField & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    focus() {
      calls.push('focus');
    },
    select() {
      calls.push('select');
    },
  };
}

function arrow(): ExtrudeArrow {
  return {
    side: 1,
    plane: 'xy',
    origin: new THREE.Vector3(0, 0, 0),
    normal: new THREE.Vector3(0, 0, 1),
    direction: new THREE.Vector3(0, 0, 1),
    travel: 0,
    a: new THREE.Vector3(0, 0, 0),
    b: new THREE.Vector3(0, 0, 80),
    root: new THREE.Group(),
  };
}

function cameraAt(z: number) {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, -200, z);
  camera.up.set(0, 0, 1);
  camera.lookAt(0, 0, z);
  camera.updateMatrixWorld();
  return camera;
}

function rayThrough(z: number) {
  const raycaster = new THREE.Raycaster();
  raycaster.set(new THREE.Vector3(0, -200, z), new THREE.Vector3(0, 1, 0));
  return raycaster;
}

function host(
  raycaster: THREE.Raycaster,
  camera: THREE.Camera,
  loops: SketchLoop[] = [],
  arrows: ExtrudeArrow[] = [],
  extra: { solidGroup?: THREE.Group; hoverFace?: (faceKey: string | null) => void } = {},
) {
  return {
    raycaster,
    camera,
    pickHeight: 800,
    viewWidth: 800,
    viewHeight: 800,
    arrows,
    markArrow: () => {},
    setCursor: () => {},
    cursor: () => '',
    loops,
    selectedLoopKeys: regionKeysOf(useSelectionStore.getState().items),
    solids: [],
    solidGroup: extra.solidGroup ?? new THREE.Group(),
    hoverFace: extra.hoverFace,
    rememberFace: () => {},
  };
}

/** A solid face mesh for the picker, centred where `at` says. */
function faceMesh(userData: Record<string, unknown>, at: [number, number, number]): THREE.Group {
  const group = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshBasicMaterial());
  Object.assign(mesh.userData, userData);
  mesh.position.set(...at);
  group.add(mesh);
  group.updateMatrixWorld(true);
  return group;
}

const downPointer = (clientX = 10, clientY = 10) => ({
  clientX,
  clientY,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
});

const square: SketchLoop = {
  key: 'loop-a',
  sketchId: 'sk',
  sketchIds: ['sk'],
  plane: 'xy',
  placement: null,
  lineIds: ['a', 'b', 'c', 'd'],
  uv: [
    [0, 0],
    [20, 0],
    [20, 20],
    [0, 20],
  ],
  holes: [],
};

describe('extrude gesture on the tool', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clearRegions();
    useExtrudeStore.setState({
      active: false,
      editingId: null,
      editSketchIds: [],
      distance: '',
      distance2: '',
      span: 'one',
      operation: 'new',
      operationLocked: true,
      reversed: false,
      distanceTyped: false,
      face: null,
      faces: [],
      pendingFocus: null,
      error: null,
    });
    extrudeGesture.pointerUp?.({ clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false }, host(new THREE.Raycaster(), cameraAt(0)));
  });

  it('is the gesture the extrude tool registers', () => {
    expect(toolForFeature('solid.extrude')?.gesture).toBe(extrudeGesture);
    expect(toolForFeature('solid.fillet')?.gesture).toBeTruthy();
  });

  it('drags the arrow to a new distance and leaves it there when the pointer lifts', () => {
    useExtrudeStore.setState({ active: true, distance: '', operationLocked: true });
    const distance = field();
    const release = bindDraggedInput('extrude-distance', () => distance);
    const pulled = arrow();
    const down = { clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false };
    expect(extrudeGesture.pointerDown?.(down, host(rayThrough(20), cameraAt(20), [], [pulled]))).toBe(true);
    expect(distance.calls).toEqual(['focus', 'select']);

    extrudeGesture.pointerMove?.({ ...down, clientY: 12 }, host(rayThrough(45), cameraAt(45), [], [pulled]));
    expect(useExtrudeStore.getState().distance).toBe('25');

    extrudeGesture.pointerUp?.(down, host(rayThrough(45), cameraAt(45)));
    extrudeGesture.pointerMove?.({ ...down, clientY: 40 }, host(rayThrough(70), cameraAt(70), [], [pulled]));
    expect(useExtrudeStore.getState().distance).toBe('25');
    release();
  });

  it('focuses the second distance when the opposite arrow is dragged and follows arrow.direction even after side 1 flips negative', () => {
    useExtrudeStore.setState({ active: true, distance: '10', distance2: '4', span: 'two', operationLocked: true });
    const distance = field();
    const opposite = field();
    const releaseDistance = bindDraggedInput('extrude-distance', () => distance);
    const releaseOpposite = bindDraggedInput('extrude-distance-2', () => opposite);
    const down = { clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false };

    // Case 1: side 1 is positive (+Z), so side 2 arrow points along -Z. Dragging toward -Z increases distance2.
    const negArrow = { ...arrow(), direction: new THREE.Vector3(0, 0, -1), side: 2 as const };
    expect(extrudeGesture.pointerDown?.(down, host(rayThrough(20), cameraAt(20), [], [negArrow]))).toBe(true);
    expect(opposite.calls).toEqual(['focus', 'select']);
    expect(distance.calls).toEqual([]);
    extrudeGesture.pointerMove?.({ ...down, clientY: 12 }, host(rayThrough(5), cameraAt(5), [], [negArrow]));
    expect(useExtrudeStore.getState().distance).toBe('10');
    expect(useExtrudeStore.getState().distance2).toBe('19');
    extrudeGesture.pointerUp?.(down, host(rayThrough(5), cameraAt(5)));

    // Case 2: side 1 was dragged negative past zero (-Z), so side 2 arrow flipped to +Z.
    // Dragging toward +Z must STILL increase distance2 (not reverse!).
    useExtrudeStore.setState({ active: true, distance: '-10', distance2: '4', span: 'two', operationLocked: true });
    const posArrow = { ...arrow(), direction: new THREE.Vector3(0, 0, 1), side: 2 as const };
    expect(extrudeGesture.pointerDown?.(down, host(rayThrough(20), cameraAt(20), [], [posArrow]))).toBe(true);
    extrudeGesture.pointerMove?.({ ...down, clientY: 12 }, host(rayThrough(35), cameraAt(35), [], [posArrow]));
    expect(useExtrudeStore.getState().distance).toBe('-10');
    expect(useExtrudeStore.getState().distance2).toBe('19');
    extrudeGesture.pointerUp?.(down, host(rayThrough(35), cameraAt(35)));

    releaseDistance();
    releaseOpposite();
  });

  it('selects the profile under the pointer', () => {
    useExtrudeStore.setState({ active: true });
    const raycaster = new THREE.Raycaster();
    raycaster.set(new THREE.Vector3(10, 10, 80), new THREE.Vector3(0, 0, -1));
    const down = { clientX: 10, clientY: 10, shiftKey: false, ctrlKey: false, metaKey: false };
    expect(extrudeGesture.pointerDown?.(down, host(raycaster, cameraAt(0), [square]))).toBe(true);
    expect(regionKeysOf(useSelectionStore.getState().items)).toEqual(['loop-a']);
    expect(useExtrudeStore.getState().face).toBeNull();
  });

  it('adds and toggles coplanar loops on click without requiring Shift', () => {
    const squareB: SketchLoop = {
      key: 'loop-b',
      sketchId: 'sk',
      sketchIds: ['sk'],
      plane: 'xy',
      placement: null,
      lineIds: ['e', 'f', 'g', 'h'],
      uv: [
        [40, 0],
        [60, 0],
        [60, 20],
        [40, 20],
      ],
      holes: [],
    };
    useExtrudeStore.setState({ active: true });
    const down = { clientX: 10, clientY: 10, shiftKey: false, ctrlKey: false, metaKey: false };

    const rayA = new THREE.Raycaster();
    rayA.set(new THREE.Vector3(10, 10, 80), new THREE.Vector3(0, 0, -1));
    expect(extrudeGesture.pointerDown?.(down, host(rayA, cameraAt(0), [square, squareB]))).toBe(true);
    expect(regionKeysOf(useSelectionStore.getState().items)).toEqual(['loop-a']);

    const rayB = new THREE.Raycaster();
    rayB.set(new THREE.Vector3(50, 10, 80), new THREE.Vector3(0, 0, -1));
    expect(extrudeGesture.pointerDown?.(down, host(rayB, cameraAt(0), [square, squareB]))).toBe(true);
    expect(regionKeysOf(useSelectionStore.getState().items)).toEqual(['loop-a', 'loop-b']);

    // Clicking loop-b again toggles it off
    expect(extrudeGesture.pointerDown?.(down, host(rayB, cameraAt(0), [square, squareB]))).toBe(true);
    expect(regionKeysOf(useSelectionStore.getState().items)).toEqual(['loop-a']);
  });

  it('lights the face a click would snap the distance to', () => {
    useExtrudeStore.setState({
      active: true,
      // A profile is already chosen, so the next face click sets the distance.
      face: { bodyId: 'b1', faceName: 'f1', origin: [0, 0, 0], normal: [0, 0, 1] },
    });
    const hovered: (string | null)[] = [];
    const solidGroup = faceMesh({ faceName: 'F1', pickToken: 'tok1', bodyId: 'b1' }, [10, 10, 40]);
    const raycaster = new THREE.Raycaster();
    raycaster.set(new THREE.Vector3(10, 10, 80), new THREE.Vector3(0, 0, -1));
    const moved = extrudeGesture.pointerMove?.(
      downPointer(),
      host(raycaster, cameraAt(0), [square], [], { solidGroup, hoverFace: (key) => hovered.push(key) }),
    );
    // The tool owns the pointer while it is up, so the viewport does not pick over it.
    expect(moved).toBe(true);
    expect(hovered).toEqual(['tok1']);
    expect(useSelectionStore.getState().hoveredRegion).toBeNull();
  });

  it('lights the face it would take as the profile, and the region it would take instead', () => {
    useExtrudeStore.setState({ active: true, face: null });
    const hovered: (string | null)[] = [];
    const solidGroup = faceMesh({ faceName: 'F1', pickToken: 'tok1', bodyId: 'b1' }, [10, 10, 40]);
    const raycaster = new THREE.Raycaster();
    raycaster.set(new THREE.Vector3(10, 10, 80), new THREE.Vector3(0, 0, -1));

    // No profile yet and a region under the pointer: that region is the profile pick.
    extrudeGesture.pointerMove?.(
      downPointer(),
      host(raycaster, cameraAt(0), [square], [], { solidGroup, hoverFace: (key) => hovered.push(key) }),
    );
    expect(hovered).toEqual([null]);
    expect(useSelectionStore.getState().hoveredRegion).toBe('loop-a');

    // Off every region, the face is what a click would take as the profile.
    const offRegion = new THREE.Raycaster();
    offRegion.set(new THREE.Vector3(200, 200, 80), new THREE.Vector3(0, 0, -1));
    const offGroup = faceMesh({ faceName: 'F1', pickToken: 'tok1', bodyId: 'b1' }, [200, 200, 40]);
    hovered.length = 0;
    extrudeGesture.pointerMove?.(
      downPointer(),
      host(offRegion, cameraAt(0), [square], [], { solidGroup: offGroup, hoverFace: (key) => hovered.push(key) }),
    );
    expect(hovered).toEqual(['tok1']);
    expect(useSelectionStore.getState().hoveredRegion).toBeNull();
  });

  it('keeps the profile region lit where a click extends the profile instead of the distance', () => {
    useExtrudeStore.setState({
      active: true,
      face: { bodyId: 'b1', faceName: 'f1', origin: [0, 0, 0], normal: [0, 0, 1] },
    });
    useSelectionStore.getState().clickRegion('loop-a', false);
    const hovered: (string | null)[] = [];
    // The face sits behind the sketch plane, so the coplanar region is what a click takes.
    const solidGroup = faceMesh({ faceName: 'F1', pickToken: 'tok1', bodyId: 'b1' }, [10, 10, -60]);
    const raycaster = new THREE.Raycaster();
    raycaster.set(new THREE.Vector3(10, 10, 80), new THREE.Vector3(0, 0, -1));
    extrudeGesture.pointerMove?.(
      downPointer(),
      host(raycaster, cameraAt(0), [square], [], { solidGroup, hoverFace: (key) => hovered.push(key) }),
    );
    expect(hovered).toEqual([null]);
    expect(useSelectionStore.getState().hoveredRegion).toBe('loop-a');
  });

  it('accumulates distance across multiple grabs on a sketch-curve face', () => {
    useExtrudeStore.setState({
      active: true,
      distance: '15',
      operationLocked: true,
      face: { bodyId: 'b1', faceName: 'f1', origin: [0, 0, 0], normal: [0, 0, 1] },
      faceBinding: {
        kind: 'sketch-curve',
        featureId: 'ext1',
        sketchId: 'sk1',
        sketchFeature: { id: 'sk1', type: 'sketch', typeVersion: 1, name: 'S', suppressed: false, params: { plane: 'xy', lines: [] }, refs: {} },
        curveId: 'l1',
        curveKind: 'line',
        plane: 'xy',
        placement: null,
        normalUv: [0, -1],
        dragTargets: [],
        baseSketchParams: { plane: 'xy', lines: [] },
        extrudeDepth: 10,
        extrudeSpan: 'one',
      },
    });
    const pulled = arrow();
    const down = { clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false };
    expect(extrudeGesture.pointerDown?.(down, host(rayThrough(20), cameraAt(20), [], [pulled]))).toBe(true);
    extrudeGesture.pointerMove?.({ ...down, clientY: 12 }, host(rayThrough(30), cameraAt(30), [], [pulled]));
    expect(useExtrudeStore.getState().distance).toBe('25');
    extrudeGesture.pointerUp?.(down, host(rayThrough(30), cameraAt(30)));
  });

  it('snaps distance on plain click of a non-coplanar face at distance 0, and multi-selects on Shift/Ctrl+click', () => {
    useExtrudeStore.setState({ active: true, operationLocked: true });
    const group = new THREE.Group();
    group.add(faceMesh({ faceName: 'low', pickToken: 'low', bodyId: 'box' }, [0, 0, 0]));
    group.add(faceMesh({ faceName: 'high', pickToken: 'high', bodyId: 'box' }, [0, 0, 30]));
    const down = downPointer();
    const rayLow = new THREE.Raycaster();
    rayLow.set(new THREE.Vector3(0, 0, 15), new THREE.Vector3(0, 0, -1));
    expect(extrudeGesture.pointerDown?.(down, host(rayLow, cameraAt(0), [], [], { solidGroup: group }))).toBe(true);
    expect(useExtrudeStore.getState().faces.map((item) => item.faceName)).toEqual(['low']);

    // Plain left-click on a parallel face on another plane snaps distance immediately
    const rayHigh = new THREE.Raycaster();
    rayHigh.set(new THREE.Vector3(0, 0, 80), new THREE.Vector3(0, 0, -1));
    expect(extrudeGesture.pointerDown?.(down, host(rayHigh, cameraAt(0), [], [], { solidGroup: group }))).toBe(true);
    expect(useExtrudeStore.getState().faces.map((item) => item.faceName)).toEqual(['low']);
    expect(Number(useExtrudeStore.getState().distance)).toBeCloseTo(30, 1);

    // Shift+click (or Ctrl+click) adds the face on another plane to multi-face selection
    useExtrudeStore.getState().setDistance('0');
    expect(
      extrudeGesture.pointerDown?.(
        { ...down, shiftKey: true },
        host(rayHigh, cameraAt(0), [], [], { solidGroup: group }),
      ),
    ).toBe(true);
    expect(useExtrudeStore.getState().faces.map((item) => item.faceName)).toEqual(['low', 'high']);

    // Ctrl+click toggles it back off
    expect(
      extrudeGesture.pointerDown?.(
        { ...down, ctrlKey: true },
        host(rayHigh, cameraAt(0), [], [], { solidGroup: group }),
      ),
    ).toBe(true);
    expect(useExtrudeStore.getState().faces.map((item) => item.faceName)).toEqual(['low']);
  });

  it('leaves a face off that axis as a distance snap', () => {
    useExtrudeStore.setState({
      active: true,
      operationLocked: true,
      face: { bodyId: 'box', faceName: 'top', origin: [0, 0, 10], normal: [0, 0, 1] },
      faces: [{ bodyId: 'box', faceName: 'top', origin: [0, 0, 10], normal: [0, 0, 1] }],
    });
    const ray = new THREE.Raycaster();
    ray.set(new THREE.Vector3(40, 0, 0), new THREE.Vector3(-1, 0, 0));
    extrudeGesture.pointerDown?.(
      downPointer(),
      host(ray, cameraAt(0), [], [], { solidGroup: faceMesh({ faceName: 'side', pickToken: 'side', bodyId: 'box' }, [0, 0, 0]) }),
    );
    expect(useExtrudeStore.getState().faces.map((item) => item.faceName)).toEqual(['top']);
  });

  it('snaps distance to a clicked same-axis face once extrude is dragged away from zero', () => {
    useExtrudeStore.setState({ active: true, operationLocked: true });
    const group = new THREE.Group();
    group.add(faceMesh({ faceName: 'low', pickToken: 'low', bodyId: 'boxA' }, [0, 0, 0]));
    group.add(faceMesh({ faceName: 'second', pickToken: 'second', bodyId: 'boxA' }, [30, 0, 0]));
    group.add(faceMesh({ faceName: 'target', pickToken: 'target', bodyId: 'boxB' }, [60, 0, 25]));
    const down = downPointer();

    // Before dragging (distance at zero), same-axis faces multi-select.
    const rayLow = new THREE.Raycaster();
    rayLow.set(new THREE.Vector3(0, 0, 15), new THREE.Vector3(0, 0, -1));
    extrudeGesture.pointerDown?.(down, host(rayLow, cameraAt(0), [], [], { solidGroup: group }));

    const raySecond = new THREE.Raycaster();
    raySecond.set(new THREE.Vector3(30, 0, 15), new THREE.Vector3(0, 0, -1));
    extrudeGesture.pointerDown?.(down, host(raySecond, cameraAt(0), [], [], { solidGroup: group }));
    expect(useExtrudeStore.getState().faces.map((item) => item.faceName)).toEqual(['low', 'second']);

    // Once dragged away from zero, clicking another same-axis face snaps distance instead of adding it.
    useExtrudeStore.getState().setDistance('5', 'drag');
    const rayTarget = new THREE.Raycaster();
    rayTarget.set(new THREE.Vector3(60, 0, 80), new THREE.Vector3(0, 0, -1));
    extrudeGesture.pointerDown?.(down, host(rayTarget, cameraAt(0), [], [], { solidGroup: group }));

    expect(useExtrudeStore.getState().faces.map((item) => item.faceName)).toEqual(['low', 'second']);
    expect(Number(useExtrudeStore.getState().distance)).toBeGreaterThan(20);
  });

  it('does not snap to nearby faces while dragging the arrow', () => {
    useExtrudeStore.setState({
      active: true,
      distance: '10',
      operationLocked: true,
      face: { bodyId: 'b1', faceName: 'f1', origin: [0, 0, 0], normal: [0, 0, 1] },
    });
    const pulled = arrow();
    const down = { clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false };
    // A nearby solid face sits at z = 25.4 (within 1 mm of drag target 25)
    const box = new THREE.BoxGeometry(10, 10, 10);
    const nonIdx = box.toNonIndexed();
    const pos = new Float32Array((nonIdx.getAttribute('position') as THREE.BufferAttribute).array);
    const norm = new Float32Array((nonIdx.getAttribute('normal') as THREE.BufferAttribute).array);
    for (let i = 2; i < pos.length; i += 3) pos[i] += 30.4; // z in [25.4 .. 35.4]
    const nearSolid = {
      bodyId: 'near',
      faces: [{ faceName: 'near_bottom', positions: pos, normals: norm, indices: new Uint32Array() }],
    };
    const h = {
      ...host(rayThrough(20), cameraAt(20), [], [pulled]),
      solids: [nearSolid as never],
    };
    expect(extrudeGesture.pointerDown?.(down, h)).toBe(true);
    extrudeGesture.pointerMove?.({ ...down, clientY: 12 }, { ...h, raycaster: rayThrough(35), camera: cameraAt(35) });
    // Drag moved by +15 from 10 -> 25; must stay at 25 and NOT snap to 25.4
    expect(useExtrudeStore.getState().distance).toBe('25');
    extrudeGesture.pointerUp?.(down, h);
    box.dispose();
    nonIdx.dispose();
  });

  it('edits an existing fillet when a fillet face is pre-selected and Q (open) is triggered', () => {
    const doc = useDocumentStore.getState().document;
    const edgeRef = {
      kind: 'topo' as const,
      body: 'body_1',
      name: 'E{box/top | box/right}',
      policy: 'best' as const,
      signature: {
        entity: 'edge' as const,
        geomType: 'line' as const,
        frame: [0, 0, 0] as [number, number, number],
        centroid: [50, 0, 100] as [number, number, number],
        size: 100,
        bbox: [50, -50, 100, 50, 50, 100] as [number, number, number, number, number, number],
        neighborNames: [],
      },
    };
    const filletFeature = {
      id: 'feat_fillet_q1',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Fillet 1',
      suppressed: false,
      params: { radius: '12mm' },
      refs: { edges: [edgeRef] },
    };
    useDocumentStore.setState({
      document: { ...doc, features: [filletFeature], rollbackIndex: null },
    });
    useSelectionStore.getState().setFace({
      bodyId: 'body_1',
      faceName: 'feat_fillet_q1/blend(box/top+box/right)',
      origin: [40, 0, 95],
      normal: [0.707, 0, 0.707],
    });

    useExtrudeStore.getState().open();

    expect(useExtrudeStore.getState().active).toBe(false);
    expect(useFilletStore.getState().active).toBe(true);
    expect(useFilletStore.getState().editingId).toBe('feat_fillet_q1');
    expect(useFilletStore.getState().radius).toBe('12mm');

    useFilletStore.getState().close();
    useSelectionStore.getState().setFace(null);
  });

  it('switches from Press/Pull (Q) into editing a fillet when clicking an existing fillet face', () => {
    const doc = useDocumentStore.getState().document;
    const edgeRef = {
      kind: 'topo' as const,
      body: 'body_1',
      name: 'E{box/top | box/right}',
      policy: 'best' as const,
      signature: {
        entity: 'edge' as const,
        geomType: 'line' as const,
        frame: [0, 0, 0] as [number, number, number],
        centroid: [50, 0, 100] as [number, number, number],
        size: 100,
        bbox: [50, -50, 100, 50, 50, 100] as [number, number, number, number, number, number],
        neighborNames: [],
      },
    };
    const filletFeature = {
      id: 'feat_fillet_q2',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Fillet 2',
      suppressed: false,
      params: { radius: '7.5mm' },
      refs: { edges: [edgeRef] },
    };
    useDocumentStore.setState({
      document: { ...doc, features: [filletFeature], rollbackIndex: null },
    });

    useSelectionStore.getState().setFace(null);
    useExtrudeStore.getState().open();
    expect(useExtrudeStore.getState().active).toBe(true);

    const solidGroup = faceMesh(
      { faceName: 'feat_fillet_q2/blend(box/top+box/right)', pickToken: 'fil_tok', bodyId: 'body_1' },
      [10, 10, 40],
    );
    const raycaster = new THREE.Raycaster();
    raycaster.set(new THREE.Vector3(10, 10, 80), new THREE.Vector3(0, 0, -1));
    expect(
      extrudeGesture.pointerDown?.(downPointer(), host(raycaster, cameraAt(0), [], [], { solidGroup })),
    ).toBe(true);

    expect(useExtrudeStore.getState().active).toBe(false);
    expect(useFilletStore.getState().active).toBe(true);
    expect(useFilletStore.getState().editingId).toBe('feat_fillet_q2');
    expect(useFilletStore.getState().radius).toBe('7.5mm');

    useFilletStore.getState().close();
  });

  it('keeps Press/Pull (Q) on a planar face even if its faceName carries a fillet feature prefix', () => {
    const doc = useDocumentStore.getState().document;
    const filletFeature = {
      id: 'feat_fillet_q3',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Fillet 3',
      suppressed: false,
      params: { radius: '3mm' },
      refs: { edges: [] },
    };
    const prevSolids = useKernelStore.getState().solids;
    useDocumentStore.setState({
      document: { ...doc, features: [filletFeature], rollbackIndex: null },
    });
    useKernelStore.setState({
      solids: [
        {
          bodyId: 'body_1',
          faces: [
            {
              faceName: 'feat_fillet_q3/blend(flat_side)',
              geomType: 'plane',
              positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
              normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
              indices: new Uint32Array([0, 1, 2]),
            },
          ],
          edges: [],
          volume: 1000,
        },
      ] as unknown as typeof prevSolids,
    });
    useSelectionStore.getState().setFace({
      bodyId: 'body_1',
      faceName: 'feat_fillet_q3/blend(flat_side)',
      origin: [5, 5, 0],
      normal: [0, 0, 1],
    });

    try {
      useExtrudeStore.getState().open();
      expect(useFilletStore.getState().active).toBe(false);
      expect(useExtrudeStore.getState().active).toBe(true);
    } finally {
      useExtrudeStore.getState().close();
      useSelectionStore.getState().setFace(null);
      useKernelStore.setState({ solids: prevSolids });
    }
  });

  it('adds non-coplanar faces when tablet touchShift is active, without snapping distance', () => {
    const startFace = {
      bodyId: 'b1',
      faceName: 'front_face',
      pickToken: 'front_tok',
      origin: [10, 10, 40] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    useSelectionStore.getState().setFace(startFace);
    useExtrudeStore.getState().open();
    expect(useExtrudeStore.getState().faces).toHaveLength(1);

    const backWall = faceMesh(
      { faceName: 'back_wall', pickToken: 'back_tok', bodyId: 'b1' },
      [10, 10, 10],
    );
    const raycaster = new THREE.Raycaster();
    raycaster.set(new THREE.Vector3(10, 10, 80), new THREE.Vector3(0, 0, -1));

    // Tablet Shift held/locked sets touchShift: true (physical shiftKey remains false)
    const hovered: (string | null)[] = [];
    const pointer = { ...downPointer(), touchShift: true };
    const h = host(raycaster, cameraAt(0), [], [], {
      solidGroup: backWall,
      hoverFace: (k) => hovered.push(k),
    });
    expect(extrudeGesture.pointerMove?.(pointer, h)).toBe(true);
    expect(hovered[hovered.length - 1]).toBe('back_tok');
    expect(extrudeGesture.pointerDown?.(pointer, h)).toBe(true);

    expect(useExtrudeStore.getState().faces.map((f) => f.faceName)).toEqual(['front_face', 'back_wall']);
    expect(useExtrudeStore.getState().distance).toBe('');

    useExtrudeStore.getState().close();
    useSelectionStore.getState().setFace(null);
  });

  it('still allows dragging the 3D extrude arrow when tablet touchShift is locked', () => {
    const startFace = {
      bodyId: 'b1',
      faceName: 'front_face',
      pickToken: 'front_tok',
      origin: [0, 0, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    useSelectionStore.getState().setFace(startFace);
    useExtrudeStore.getState().open();

    const a = arrow();
    const cam = cameraAt(40);
    const grabHost = host(rayThrough(40), cam, [], [a]);
    const dragHost = host(rayThrough(65), cam, [], [a]);

    const pointer = { ...downPointer(), touchShift: true };
    expect(extrudeGesture.pointerDown?.(pointer, grabHost)).toBe(true);
    expect(extrudeGesture.pointerMove?.(pointer, dragHost)).toBe(true);
    expect(useExtrudeStore.getState().distance).toBe('25');
    extrudeGesture.pointerUp?.(pointer, dragHost);

    useExtrudeStore.getState().close();
    useSelectionStore.getState().setFace(null);
  });
});

