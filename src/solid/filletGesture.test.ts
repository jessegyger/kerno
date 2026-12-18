import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { setActiveLengthUnit } from '../core/expressions/units';
import { useKernelStore } from '../kernel/client';
import { useSelectionStore } from '../session/selection';
import { runToolPointer } from '../sketch/gesture';
import { toolForFeature } from '../sketch/registry';
import { bindDraggedInput, type SelectableField } from '../ui/dragInput';
import { ExtrudeArrow } from '../viewport/loopFill';
import { extrudeGesture } from './extrudeGesture';
import './extrudeTool';
import { filletGesture } from './filletGesture';
import './filletTool';
import { useFilletStore } from './filletSession';
import { useExtrudeStore } from './session';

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

function host(raycaster: THREE.Raycaster, camera: THREE.Camera, fillet: ExtrudeArrow | null = null) {
  return {
    raycaster,
    camera,
    pickHeight: 800,
    viewWidth: 800,
    viewHeight: 800,
    arrows: [] as ExtrudeArrow[],
    markArrow: () => {},
    setCursor: () => {},
    cursor: () => '',
    loops: [],
    selectedLoopKeys: [],
    solids: [],
    solidGroup: new THREE.Group(),
    rememberFace: () => {},
    filletArrow: fillet,
  };
}

const down = { clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false };

describe('fillet gesture on the tool', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useExtrudeStore.setState({ active: false, face: null, distance: '' });
    useFilletStore.setState({
      active: false,
      editingId: null,
      radius: '0',
      radiusTyped: false,
      edges: [],
      anchor: null,
      anchorEdge: null,
      error: null,
    });
    useSelectionStore.getState().clear();
    filletGesture.pointerUp?.(down, host(new THREE.Raycaster(), cameraAt(0)));
  });

  it('is the gesture the fillet tool registers, and a closed fillet leaves the pointer alone', () => {
    expect(toolForFeature('solid.fillet')?.gesture).toBe(filletGesture);
    const picture = host(rayThrough(20), cameraAt(20), arrow());
    expect(filletGesture.claimPointerDown?.(down, picture)).toBe(false);
    expect(filletGesture.fallbackPointerDown?.(down, picture)).toBe(false);
    expect(runToolPointer('pointerDown', down, picture)).toBe(false);
  });

  it('drags the radius arrow and leaves the radius when the pointer lifts', () => {
    useFilletStore.setState({ active: true, radius: '0' });
    const radius = field();
    const release = bindDraggedInput('fillet-radius', () => radius);
    const pulled = arrow();
    const picture = host(rayThrough(20), cameraAt(20), pulled);
    expect(runToolPointer('pointerDown', down, picture)).toBe(true);
    expect(radius.calls).toEqual(['focus', 'select']);

    runToolPointer('pointerMove', { ...down, clientY: 12 }, host(rayThrough(45), cameraAt(45), pulled));
    expect(useFilletStore.getState().radius).toBe('25');

    runToolPointer('pointerUp', down, host(rayThrough(45), cameraAt(45), pulled));
    runToolPointer('pointerMove', { ...down, clientY: 40 }, host(rayThrough(70), cameraAt(70), pulled));
    expect(useFilletStore.getState().radius).toBe('25');
    release();
  });

  it('lets an open extrude take a click that missed the fillet arrow', () => {
    useFilletStore.setState({ active: true, radius: '0' });
    useExtrudeStore.setState({ active: true, distance: '4', operationLocked: true });
    const missed = host(rayThrough(200), cameraAt(200), arrow());
    expect(extrudeGesture.pointerDown?.(down, { ...missed, arrows: [arrow()] })).toBe(true);
    expect(runToolPointer('pointerDown', down, { ...missed, arrows: [arrow()] })).toBe(true);
    expect(useFilletStore.getState().edges).toEqual([]);
  });

  it('clicking an existing fillet face with F open (and no edges yet) edits that fillet instead of re-filleting seam edges', () => {
    const edgeRef = {
      kind: 'topo' as const,
      body: 'body_1',
      name: 'E{box/top | box/right}',
      signature: {
        entity: 'edge' as const,
        geomType: 'line' as const,
        frame: [0, 0, 0] as [number, number, number],
        centroid: [10, 0, 10] as [number, number, number],
        size: 10,
        bbox: [10, -5, 10, 10, 5, 10] as [number, number, number, number, number, number],
        neighborNames: [],
      },
      policy: 'best' as const,
    };
    useDocumentStore.setState({
      document: {
        ...useDocumentStore.getState().document,
        features: [
          {
            id: 'box_1',
            type: 'solid.extrude',
            typeVersion: 1,
            name: 'Extrude 1',
            suppressed: false,
            params: {},
            refs: {},
          },
          {
            id: 'feat_fil1',
            type: 'solid.fillet',
            typeVersion: 1,
            name: 'Fillet 1',
            suppressed: false,
            params: { radius: { expr: '8mm', unit: 'length' } },
            refs: { edges: [edgeRef] },
          },
        ],
      },
    });

    const solidGroup = new THREE.Group();
    const filletMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20));
    filletMesh.userData = {
      bodyId: 'body_1',
      faceName: 'feat_fil1/blend(box/top+box/right)',
      filletRadius: 8,
    };
    solidGroup.add(filletMesh);
    filletMesh.updateMatrixWorld();

    useFilletStore.getState().open();
    expect(useFilletStore.getState().editingId).toBeNull();
    expect(useFilletStore.getState().edges).toEqual([]);

    const h = {
      ...host(rayThrough(0), cameraAt(0)),
      solidGroup,
      edgeAt: () => ({ bodyId: 'body_1', edgeName: 'E{feat_fil1/blend | box/top}', point: [8, 0, 10] as [number, number, number] }),
    };
    expect(filletGesture.fallbackPointerDown?.(down, h)).toBe(true);
    expect(useFilletStore.getState().editingId).toBe('feat_fil1');
    expect(useFilletStore.getState().radius).toBe('8mm');
    expect(useFilletStore.getState().edges).toEqual([edgeRef]);
  });

  it('pre-selecting an existing fillet face then pressing F (open) enters edit mode for that fillet', () => {
    const edgeRef = {
      kind: 'topo' as const,
      body: 'body_1',
      name: 'E{box/top | box/right}',
      signature: {
        entity: 'edge' as const,
        geomType: 'line' as const,
        frame: [0, 0, 0] as [number, number, number],
        centroid: [10, 0, 10] as [number, number, number],
        size: 10,
        bbox: [10, -5, 10, 10, 5, 10] as [number, number, number, number, number, number],
        neighborNames: [],
      },
      policy: 'best' as const,
    };
    const faceSig = { ...edgeRef.signature, entity: 'face' as const, geomType: 'cylinder' as const };
    useDocumentStore.setState({
      document: {
        ...useDocumentStore.getState().document,
        features: [
          { id: 'box_1', type: 'solid.extrude', typeVersion: 1, name: 'Extrude 1', suppressed: false, params: {}, refs: {} },
          { id: 'feat_fil1', type: 'solid.fillet', typeVersion: 1, name: 'Fillet 1', suppressed: false, params: { radius: { expr: '6mm', unit: 'length' } }, refs: { edges: [edgeRef] } },
        ],
      },
    });
    useSelectionStore.setState({
      items: [
        {
          kind: 'topo',
          ref: {
            kind: 'topo',
            body: 'body_1',
            name: 'feat_fil1/blend(box/top+box/right)',
            signature: faceSig,
            policy: 'best',
          },
        },
      ],
    });

    useFilletStore.getState().open();
    expect(useFilletStore.getState().active).toBe(true);
    expect(useFilletStore.getState().editingId).toBe('feat_fil1');
    expect(useFilletStore.getState().radius).toBe('6mm');
  });

  it('when edges are already selected in Fillet, clicking another fillet face snaps radius instead of switching to edit mode', () => {
    const edgeRef = {
      kind: 'topo' as const,
      body: 'body_1',
      name: 'E{box/top | box/front}',
      signature: {
        entity: 'edge' as const,
        geomType: 'line' as const,
        frame: [0, 0, 0] as [number, number, number],
        centroid: [0, -5, 10] as [number, number, number],
        size: 10,
        bbox: [-5, -5, 10, 5, -5, 10] as [number, number, number, number, number, number],
        neighborNames: [],
      },
      policy: 'best' as const,
    };
    useDocumentStore.setState({
      document: {
        ...useDocumentStore.getState().document,
        features: [
          { id: 'box_1', type: 'solid.extrude', typeVersion: 1, name: 'Extrude 1', suppressed: false, params: {}, refs: {} },
          { id: 'feat_fil1', type: 'solid.fillet', typeVersion: 1, name: 'Fillet 1', suppressed: false, params: { radius: { expr: '8mm', unit: 'length' } }, refs: { edges: [edgeRef] } },
        ],
      },
    });
    const solidGroup = new THREE.Group();
    const filletMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20));
    filletMesh.userData = { bodyId: 'body_1', faceName: 'feat_fil1/blend(box/top+box/front)', filletRadius: 8 };
    solidGroup.add(filletMesh);
    filletMesh.updateMatrixWorld();

    useFilletStore.setState({ active: true, editingId: null, edges: [edgeRef], radius: '2' });
    const h = {
      ...host(rayThrough(0), cameraAt(0)),
      solidGroup,
      // Even when edgeAt hits the existing fillet's tangent seam edge, clicking the fillet face matches its radius.
      edgeAt: () => ({ bodyId: 'body_1', edgeName: 'E{feat_fil1/blend | box/top}', point: [8, 0, 10] as [number, number, number] }),
    };
    expect(filletGesture.fallbackPointerDown?.(down, h)).toBe(true);
    expect(useFilletStore.getState().editingId).toBeNull();
    expect(useFilletStore.getState().radius).toBe('8');
    expect(useFilletStore.getState().edges).toEqual([edgeRef]);
  });

  it('prefers owning fillet radius (11.9419 mm) over a wrong geometric radius from an adjacent larger cylinder', () => {
    const edgeRef = {
      kind: 'topo' as const,
      body: 'body_1',
      name: 'E{box/top | box/left}',
      signature: {
        entity: 'edge' as const,
        geomType: 'line' as const,
        frame: [0, 0, 0] as [number, number, number],
        centroid: [-10, 0, 10] as [number, number, number],
        size: 10,
        bbox: [-10, -5, 10, -10, 5, 10] as [number, number, number, number, number, number],
        neighborNames: [],
      },
      policy: 'best' as const,
    };
    useDocumentStore.setState({
      document: {
        ...useDocumentStore.getState().document,
        features: [
          { id: 'box_1', type: 'solid.extrude', typeVersion: 1, name: 'Extrude 1', suppressed: false, params: {}, refs: {} },
          {
            id: 'feat_fil_big',
            type: 'solid.fillet',
            typeVersion: 1,
            name: 'Fillet 1',
            suppressed: false,
            params: { radius: { expr: '11.9419', unit: 'length' } },
            refs: { edges: [edgeRef] },
          },
        ],
      },
    });
    const solidGroup = new THREE.Group();
    const cornerFilletMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20));
    // Simulate a revolution/bspline corner blend whose geometric filletRadius was polluted by a 35mm vertical wall.
    cornerFilletMesh.userData = {
      bodyId: 'body_1',
      faceName: 'feat_fil_big/blend.1(box/top+box/right)',
      geomType: 'revolution',
      filletRadius: 35,
    };
    solidGroup.add(cornerFilletMesh);
    cornerFilletMesh.updateMatrixWorld();

    useFilletStore.setState({ active: true, editingId: null, edges: [edgeRef], radius: '2' });
    const h = {
      ...host(rayThrough(0), cameraAt(0)),
      solidGroup,
    };
    expect(filletGesture.fallbackPointerDown?.(down, h)).toBe(true);
    expect(useFilletStore.getState().radius).toBe('11.9419');
  });

  it('matches an unnamed preview face_N by 3D point instead of colliding with an unrelated committed face_N', () => {
    const edgeRef = {
      kind: 'topo' as const,
      body: 'body_1',
      name: 'E{box/top | box/left}',
      signature: {
        entity: 'edge' as const,
        geomType: 'line' as const,
        frame: [0, 0, 0] as [number, number, number],
        centroid: [-10, 0, 10] as [number, number, number],
        size: 10,
        bbox: [-10, -5, 10, -10, 5, 10] as [number, number, number, number, number, number],
        neighborNames: [],
      },
      policy: 'best' as const,
    };
    useDocumentStore.setState({
      document: {
        ...useDocumentStore.getState().document,
        features: [
          { id: 'box_1', type: 'solid.extrude', typeVersion: 1, name: 'Extrude 1', suppressed: false, params: {}, refs: {} },
          {
            id: 'feat_fil_big',
            type: 'solid.fillet',
            typeVersion: 1,
            name: 'Fillet 1',
            suppressed: false,
            params: { radius: { expr: '11.9419', unit: 'length' } },
            refs: { edges: [edgeRef] },
          },
        ],
      },
    });
    const prevSolids = useKernelStore.getState().solids;
    try {
      // Committed solid has an unrelated 40mm cylinder at faceName='face_3' far away,
      // and the real 11.9419mm fillet face at z=10 (where rayThrough(0) hits the BoxGeometry(20,20,20)).
      useKernelStore.setState({
        solids: [
          {
            bodyId: 'body_1',
            volume: 1000,
            memory: { usedMb: 1, peakMb: 1, allocCount: 1 },
            nameTable: { faces: new Map(), edges: new Map(), unnamedFaces: [], unnamedEdges: [] },
            edges: [],
            faces: [
              {
                faceName: 'face_3',
                geomType: 'cylinder',
                filletRadius: 40,
                positions: new Float32Array([100, 100, 100, 110, 100, 100, 100, 110, 100]),
                normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
                indices: new Uint32Array([0, 1, 2]),
              },
              {
                faceName: 'feat_fil_big/blend(box/top+box/front)',
                geomType: 'cylinder',
                filletRadius: 11.9419,
                positions: new Float32Array([-10, -10, -10, 10, -10, -10, 10, -10, 10, -10, -10, 10]),
                normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0]),
                indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
              },
            ],
          },
        ] as unknown as typeof prevSolids,
      });

      const solidGroup = new THREE.Group();
      const previewFaceMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20));
      previewFaceMesh.userData = { bodyId: 'body_1', faceName: 'face_3', geomType: 'cylinder' };
      solidGroup.add(previewFaceMesh);
      previewFaceMesh.updateMatrixWorld();

      useFilletStore.setState({ active: true, editingId: null, edges: [edgeRef], radius: '2' });
      const h = {
        ...host(rayThrough(0), cameraAt(0)),
        solidGroup,
      };
      expect(filletGesture.fallbackPointerDown?.(down, h)).toBe(true);
      expect(useFilletStore.getState().radius).toBe('11.9419');
    } finally {
      useKernelStore.setState({ solids: prevSolids });
    }
  });

  it('evaluates stored mm fillet radius accurately when display units are cm (never multiplies by 10x)', () => {
    const edgeRef = {
      kind: 'topo' as const,
      body: 'body_1',
      name: 'E{box/top | box/left}',
      signature: {
        entity: 'edge' as const,
        geomType: 'line' as const,
        frame: [0, 0, 0] as [number, number, number],
        centroid: [-10, 0, 10] as [number, number, number],
        size: 10,
        bbox: [-10, -5, 10, -10, 5, 10] as [number, number, number, number, number, number],
        neighborNames: [],
      },
      policy: 'best' as const,
    };
    useDocumentStore.setState({
      document: {
        ...useDocumentStore.getState().document,
        features: [
          { id: 'box_1', type: 'solid.extrude', typeVersion: 1, name: 'Extrude 1', suppressed: false, params: {}, refs: {} },
          {
            id: 'feat_fil_cm',
            type: 'solid.fillet',
            typeVersion: 1,
            name: 'Fillet 1',
            suppressed: false,
            params: { radius: { expr: '11.9419', unit: 'length' } },
            refs: { edges: [edgeRef] },
          },
        ],
      },
    });
    const solidGroup = new THREE.Group();
    const filletMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20));
    filletMesh.userData = { bodyId: 'body_1', faceName: 'feat_fil_cm/blend(box/top+box/front)', geomType: 'cylinder' };
    solidGroup.add(filletMesh);
    filletMesh.updateMatrixWorld();

    setActiveLengthUnit('cm');
    try {
      useFilletStore.setState({ active: true, editingId: null, edges: [edgeRef], radius: '0.2' });
      const h = {
        ...host(rayThrough(0), cameraAt(0)),
        solidGroup,
      };
      expect(filletGesture.fallbackPointerDown?.(down, h)).toBe(true);
      // 11.9419 mm formatted in cm is 1.194 (NOT 11.942 cm = 119.4 mm!)
      expect(useFilletStore.getState().radius).toBe('1.194');
    } finally {
      setActiveLengthUnit('mm');
    }
  });

  it('selects a sharp edge touching an earlier fillet face instead of jumping back to edit that fillet', () => {
    const earlierFilletId = 'feat_fil_flange';
    const sharpRingName = `E{feat_boss/xy.side.0 | ${earlierFilletId}/blend(flange/top+flange/side)}`;
    useDocumentStore.setState({
      document: {
        ...useDocumentStore.getState().document,
        features: [
          { id: 'flange', type: 'solid.extrude', typeVersion: 1, name: 'Extrude 1', suppressed: false, params: {}, refs: {} },
          {
            id: earlierFilletId,
            type: 'solid.fillet',
            typeVersion: 1,
            name: 'Fillet 1',
            suppressed: false,
            params: { radius: { expr: '8.43', unit: 'length' } },
            refs: { edges: [] },
          },
          { id: 'feat_boss', type: 'solid.extrude', typeVersion: 1, name: 'Extrude 2', suppressed: false, params: {}, refs: {} },
        ],
      },
    });
    const solidGroup = new THREE.Group();
    const filletMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20));
    filletMesh.userData = {
      bodyId: 'body_1',
      faceName: `${earlierFilletId}/blend(flange/top+flange/side)`,
      geomType: 'revolution',
    };
    solidGroup.add(filletMesh);
    filletMesh.updateMatrixWorld();

    useFilletStore.setState({ active: true, editingId: null, edges: [], vertices: [], radius: '0' });
    const h = {
      ...host(rayThrough(0), cameraAt(0)),
      solidGroup,
      solids: [
        {
          bodyId: 'body_1',
          faces: [],
          edges: [
            {
              edgeName: sharpRingName,
              points: new Float32Array([-10, -10, 0, 10, -10, 0]),
              isSeam: false,
              isSmooth: false,
              isFilletTangent: false,
            },
          ],
          nameTable: {
            faces: new Map(),
            vertices: new Map(),
            edges: new Map([
              [
                sharpRingName,
                {
                  name: sharpRingName,
                  signature: {
                    entity: 'edge' as const,
                    geomType: 'circle' as const,
                    frame: [0, 0, 0] as [number, number, number],
                    centroid: [0, -10, 0] as [number, number, number],
                    size: 20,
                    bbox: [-10, -10, 0, 10, -10, 0] as [number, number, number, number, number, number],
                    neighborNames: [],
                  },
                },
              ],
            ]),
            unnamedFaces: [],
            unnamedEdges: [],
            unnamedVertices: [],
          },
        },
      ],
      edgeAt: () => ({
        bodyId: 'body_1',
        edgeName: sharpRingName,
        point: [0, -10, 0] as [number, number, number],
      }),
    };
    expect(filletGesture.fallbackPointerDown?.(down, h)).toBe(true);
    // Must stay in New Fillet mode with the sharp ring selected — never roll back to edit earlierFilletId!
    expect(useFilletStore.getState().editingId).toBeNull();
    expect(useFilletStore.getState().edges.map((e) => e.name)).toContain(sharpRingName);
  });
});
