import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { useKernelStore } from '../kernel/client';
import type { TessellatedSolid } from '../kernel/adapter';
import { useSketchStore } from './store';
import { textGesture } from './textGesture';
import { useTextSession } from './textSession';

function stepSolid(): TessellatedSolid {
  const cap = {
    faceName: '',
    pickToken: 'cap',
    geomType: 'plane',
    positions: new Float32Array([0, -10, 30, 40, -10, 30, 40, 10, 30]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
  const wall = {
    faceName: '',
    pickToken: 'wall',
    geomType: 'cylinder',
    positions: new Float32Array([20, 0, 0, 0, 20, 0, 20, 0, 10]),
    normals: new Float32Array([1, 0, 0, 0, 1, 0, 1, 0, 0]),
    indices: new Uint32Array([0, 1, 2]),
    cylinder: {
      origin: [0, 0, 5] as [number, number, number],
      axis: [0, 0, 1] as [number, number, number],
      radius: 20,
    },
  };
  return {
    bodyId: 'body_step',
    faces: [cap, wall],
    edges: [],
    volume: 1,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
  };
}

function clickHost(group: THREE.Group) {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, -200, 15);
  camera.up.set(0, 0, 1);
  camera.lookAt(0, 0, 15);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  const raycaster = new THREE.Raycaster();
  const dom = {
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 200,
      height: 200,
      right: 200,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  };
  return {
    raycaster,
    camera,
    dom,
    solidGroup: group,
    viewWidth: 200,
    viewHeight: 200,
    pickHeight: 200,
    arrows: [],
    loops: [],
    solids: [],
    selectedLoopKeys: [],
    setCursor: () => {},
    cursor: () => '',
    markArrow: () => {},
    hoverFace: () => {},
    rememberFace: () => {},
  };
}

describe('solid text on an unnamed STEP face', () => {
  beforeEach(() => {
    useSketchStore.setState({ mode: 'idle', sketchId: null });
    useTextSession.getState().close();
    useKernelStore.setState({ solids: [] });
  });

  it('picks the cylindrical face when every imported face has an empty name', () => {
    useKernelStore.setState({ solids: [stepSolid()] });
    useTextSession.getState().pickSolidFace('body_step', '', [20, 0, 15], undefined, 'wall');
    const target = useTextSession.getState().solidTarget;
    expect(target?.faceName).toBe('');
    expect(target?.pickToken).toBe('wall');
    expect(target?.frame.kind).toBe('cylinder');
    if (target?.frame.kind === 'cylinder') expect(target.frame.radius).toBeCloseTo(20, 3);
  });

  it('accepts a click on an unnamed cylindrical face', () => {
    useKernelStore.setState({ solids: [stepSolid()] });
    useTextSession.setState({
      active: true,
      mode: 'solid',
      sketchId: null,
      solidTarget: null,
      solidText: null,
      liveText: null,
      boxDraftStart: null,
      boxDraftEnd: null,
    });

    const geom = new THREE.BufferGeometry();
    geom.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-30, 0, 0, 30, 0, 0, 30, 0, 30, -30, 0, 30]), 3),
    );
    geom.setIndex([0, 1, 2, 0, 2, 3]);
    geom.computeVertexNormals();
    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial());
    mesh.userData = { bodyId: 'body_step', faceName: '', pickToken: 'wall' };
    const group = new THREE.Group();
    group.add(mesh);
    mesh.updateMatrixWorld(true);

    const pointerDown = textGesture.pointerDown;
    if (!pointerDown) throw new Error('text gesture has no pointerDown');
    const handled = pointerDown(
      { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false },
      clickHost(group) as never,
    );
    expect(handled).toBe(true);
    const target = useTextSession.getState().solidTarget;
    expect(target?.pickToken).toBe('wall');
    expect(target?.frame.kind).toBe('cylinder');
  });
});
