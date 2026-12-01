import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { documentLoops } from '../sketch/loops';
import { pickedFaceOf, useSelectionStore } from '../session/selection';
import { useSketchStore } from '../sketch/store';
import { useExtrudeStore } from './session';
import { setCommitProbe } from '../kernel/commitGate';
import { useKernelStore } from '../kernel/client';
import '../sketch/commands';

describe('extrude session', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useSketchStore.getState().finishSketch();
    useExtrudeStore.setState({
      active: false,
      editingId: null,
      editSketchIds: [],
      distance: '',
      distance2: '',
      span: 'one',
      operation: 'new',
      operationLocked: false,
      reversed: false,
      distanceTyped: false,
      face: null,
      faces: [],
      pendingFocus: null,
      error: null,
    });
  });

  it('keeps a typed distance until the next arrow grab or face snap', () => {
    useExtrudeStore.setState({ active: true, distance: '10', distanceTyped: false });
    useExtrudeStore.getState().setDistance('14');
    expect(useExtrudeStore.getState().distance).toBe('14');
    useExtrudeStore.getState().setDistance('20', 'type');
    useExtrudeStore.getState().setDistance('30');
    expect(useExtrudeStore.getState().distance).toBe('20');
    useExtrudeStore.getState().armDistance();
    useExtrudeStore.getState().setDistance('8');
    expect(useExtrudeStore.getState().distance).toBe('8');
    useExtrudeStore.getState().setDistance('12', 'type');
    useExtrudeStore.getState().setDistance('6', 'snap');
    expect(useExtrudeStore.getState().distance).toBe('6');
    expect(useExtrudeStore.getState().distanceTyped).toBe(false);
  });

  it('keeps the distance when Join becomes Cut', () => {
    useExtrudeStore.setState({
      active: true,
      distance: '12',
      operation: 'join',
      face: { bodyId: 'body_box', faceName: 'box/xy.cap.end', origin: [0, 0, 10], normal: [0, 0, 1] },
    });
    useExtrudeStore.getState().setOperation('cut');
    expect(useExtrudeStore.getState().distance).toBe('12');
    expect(useExtrudeStore.getState().operation).toBe('cut');
    expect(useExtrudeStore.getState().operationLocked).toBe(true);
  });

  it('pulls a face-outline loop instead of fusing a second solid', () => {
    const doc = useDocumentStore.getState().document;
    useDocumentStore.setState({
      document: {
        ...doc,
        features: [
          {
            id: 'onface',
            type: 'sketch',
            typeVersion: 1,
            name: 'OnFace',
            suppressed: false,
            params: {
              plane: 'xy',
              placement: {
                origin: [15, 15, 10],
                x: [1, 0, 0],
                y: [0, 1, 0],
                normal: [0, 0, 1],
              },
              lines: [],
              outline: [[[-15, -15], [15, -15], [15, 15], [-15, 15]]],
              host: { body: 'body_box', face: 'box/xy.cap.end' },
            },
            refs: {},
            status: 'ok',
          },
        ],
      },
    });
    const loop = documentLoops(useDocumentStore.getState().document)[0];
    useSelectionStore.getState().clickRegion(loop.key, false);
    useExtrudeStore.setState({ active: true, distance: '10', operation: 'join', span: 'one', face: null });
    useExtrudeStore.getState().commit();
    const feature = useDocumentStore.getState().document.features.find((item) => item.type === 'solid.extrude');
    const profiles = feature?.params.profiles as { lines: string[]; uv?: unknown; holes?: unknown; placement?: { normal: number[] } }[];
    expect(feature?.params.face).toBeUndefined();
    expect(profiles).toHaveLength(1);
    expect(profiles[0].uv).toBeUndefined();
    expect(profiles[0].holes).toBeUndefined();
    expect(profiles[0].lines).toHaveLength(4);
    expect(profiles[0].placement?.normal[2]).toBeCloseTo(1);
    expect(feature?.params.distance).toEqual({ expr: '10', unit: 'length' });
    expect(feature?.params.operation).toBe('join');
    expect(useExtrudeStore.getState().error).toBeNull();
  });

  it('pulls a clicked face by its name', () => {
    useDocumentStore.setState((state) => ({
      document: {
        ...state.document,
        bodies: {
          body_box: { id: 'body_box', name: 'Body1', color: '#ded8ce', visible: true, opacity: 1 },
        },
      },
    }));
    useExtrudeStore.setState({
      active: true,
      distance: '-8',
      operation: 'cut',
      span: 'one',
      face: {
        bodyId: 'body_box',
        faceName: 'box/xy.cap.end',
        origin: [15, 15, 10],
        normal: [0, 0, 1],
        outline: [[[-15, -15], [15, -15], [15, 15], [-15, 15]]],
      },
    });
    useSelectionStore.getState().setFace({
      bodyId: 'body_box',
      faceName: 'box/xy.cap.end',
      origin: [15, 15, 10],
      normal: [0, 0, 1],
    });
    useExtrudeStore.getState().commit();
    const features = useDocumentStore.getState().document.features;
    expect(pickedFaceOf(useSelectionStore.getState().items)).toBeNull();
    const feature = features.find((item) => item.type === 'solid.extrude');
    expect(useExtrudeStore.getState().error).toBeNull();
    expect(features.some((item) => item.type === 'sketch')).toBe(false);
    expect(feature?.params.face).toEqual({ body: 'body_box', face: 'box/xy.cap.end' });
    expect(feature?.params.profiles).toBeUndefined();
    expect(feature?.params.operation).toBe('cut');
    expect(feature?.params.distance).toEqual({ expr: '-8', unit: 'length' });
  });

  it('focuses the second distance when Two Sides is clicked', () => {
    useExtrudeStore.setState({ active: true, span: 'one', pendingFocus: null });
    useExtrudeStore.getState().setSpan('two');
    expect(useExtrudeStore.getState().span).toBe('two');
    expect(useExtrudeStore.getState().pendingFocus).toBe(2);
    useExtrudeStore.getState().setSpan('one');
    expect(useExtrudeStore.getState().pendingFocus).toBeNull();
  });

  it('opens with every selected face, including faces on different bodies', () => {
    const face = (bodyId: string, faceName: string, at: number) => ({
      bodyId,
      faceName,
      origin: [at, 0, 10] as [number, number, number],
      normal: [at < 10 ? 1 : -1, 0, 0] as [number, number, number],
    });
    useSelectionStore.getState().clickFace(face('body_a', 'side.a', 0), false);
    useSelectionStore.getState().clickFace(face('body_b', 'side.b', 40), true);
    useExtrudeStore.getState().open();
    const state = useExtrudeStore.getState();
    expect(state.active).toBe(true);
    expect(state.faces.map((item) => item.bodyId)).toEqual(['body_a', 'body_b']);
    expect(state.face?.bodyId).toBe('body_a');
  });

  it('opens with two faces on the same axis when they are not on the same plane', () => {
    const face = (faceName: string, z: number) => ({
      bodyId: 'body_box',
      faceName,
      origin: [15, 15, z] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    });
    useSelectionStore.getState().clickFace(face('low', 10), false);
    useSelectionStore.getState().clickFace(face('high', 25), true);
    useExtrudeStore.getState().open();
    expect(useExtrudeStore.getState().faces.map((item) => item.faceName)).toEqual(['low', 'high']);
  });

  it('commits a pull of two faces as one extrude', () => {
    useDocumentStore.setState((state) => ({
      document: {
        ...state.document,
        bodies: {
          body_a: { id: 'body_a', name: 'A', color: '#ded8ce', visible: true, opacity: 1 },
          body_b: { id: 'body_b', name: 'B', color: '#ded8ce', visible: true, opacity: 1 },
        },
      },
    }));
    useExtrudeStore.setState({
      active: true,
      distance: '6',
      operation: 'join',
      span: 'one',
      face: { bodyId: 'body_a', faceName: 'a.cap', origin: [0, 0, 10], normal: [0, 0, 1] },
      faces: [
        { bodyId: 'body_a', faceName: 'a.cap', origin: [0, 0, 10], normal: [0, 0, 1] },
        { bodyId: 'body_b', faceName: 'b.cap', origin: [40, 0, 10], normal: [0, 0, 1] },
      ],
    });
    useExtrudeStore.getState().commit();
    const feature = useDocumentStore.getState().document.features.find((item) => item.type === 'solid.extrude');
    const faces = feature?.params.faces as { body: string; face: string }[];
    expect(useExtrudeStore.getState().error).toBeNull();
    expect(faces).toEqual([
      { body: 'body_a', face: 'a.cap', at: [0, 0, 10] },
      { body: 'body_b', face: 'b.cap', at: [40, 0, 10] },
    ]);
    expect(feature?.outputs?.bodies).toEqual(['body_a', 'body_b']);
  });

  it('preserves the active sketch when extrude is opened and canceled', () => {
    // 1. Create a sketch and be in sketch mode
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk1', plane: 'xy' },
      meta: { source: 'test' },
    });
    useSketchStore.setState({
      mode: 'sketch',
      plane: 'xy',
      sketchId: 'sk1',
      placement: null,
    });

    // 2. Open extrude (hit Q)
    useExtrudeStore.getState().open();
    expect(useExtrudeStore.getState().active).toBe(true);

    // 3. Cancel extrude (Escape)
    useExtrudeStore.getState().close();
    expect(useExtrudeStore.getState().active).toBe(false);

    // 4. Verify we are still in sketch mode with the sketch active
    const sketch = useSketchStore.getState();
    expect(sketch.mode).toBe('sketch');
    expect(sketch.sketchId).toBe('sk1');
    expect(sketch.plane).toBe('xy');
  });

  it('stays open with face and distance intact when commit fails, allowing adjustment and retry', async () => {
    let fail = true;
    setCommitProbe(async (doc) => ({
      features: doc.features.map((f) => ({
        id: f.id,
        status: fail ? 'error' : 'ok',
        statusMessage: fail ? 'Self-intersecting extrude.' : undefined,
      })),
    }));
    try {
      useDocumentStore.setState((state) => ({
        document: {
          ...state.document,
          bodies: { body_box: { id: 'body_box', name: 'Box', color: '#ded8ce', visible: true, opacity: 1 } },
        },
      }));
      useExtrudeStore.setState({
        active: true,
        distance: '50',
        operation: 'join',
        span: 'one',
        face: { bodyId: 'body_box', faceName: 'box/xy.cap.end', origin: [0, 0, 10], normal: [0, 0, 1] },
      });
      useExtrudeStore.getState().commit();
      await new Promise((r) => setTimeout(r, 0));

      const afterErr = useExtrudeStore.getState();
      expect(afterErr.active).toBe(true);
      expect(afterErr.error).toBe('Self-intersecting extrude.');
      expect(afterErr.distance).toBe('50');
      expect(afterErr.face?.faceName).toBe('box/xy.cap.end');
      expect(useDocumentStore.getState().document.features).toHaveLength(0);

      fail = false;
      useExtrudeStore.getState().setDistance('10', 'type');
      expect(useExtrudeStore.getState().error).toBeNull();
      expect(useKernelStore.getState().commitError).toBeNull();

      useExtrudeStore.getState().commit();
      await new Promise((r) => setTimeout(r, 0));

      expect(useExtrudeStore.getState().active).toBe(false);
      expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.extrude')).toBe(true);
    } finally {
      setCommitProbe(null);
    }
  });

  it('recovers unnamed STEP face pose by signature on edit and edits latest face-extrude instead of stacking', () => {
    const faceSig = {
      entity: 'face' as const,
      geomType: 'plane' as const,
      frame: [0, 20, -12, 0, 1, 0],
      centroid: [0, 20, -12] as [number, number, number],
      size: 200,
      bbox: [-20, 20, -25, 20, 20, 5] as [number, number, number, number, number, number],
      neighborNames: [],
    };
    const bodyId = 'body_step';
    const extrudeId = 'feat_step_extrude';
    const importFeat = {
      id: 'feat_step_import',
      type: 'solid.import' as const,
      typeVersion: 1,
      name: 'Import1',
      suppressed: false,
      params: { body: bodyId },
      refs: {},
      outputs: { bodies: [bodyId] },
    };
    const extrudeFeat = {
      id: extrudeId,
      type: 'solid.extrude' as const,
      typeVersion: 1,
      name: 'Extrude1',
      suppressed: false,
      params: {
        distance: '8',
        operation: 'join',
        span: 'one',
        face: { body: bodyId, face: '' },
      },
      refs: {
        face: {
          kind: 'topo' as const,
          body: bodyId,
          name: '',
          signature: faceSig,
          policy: 'best' as const,
        },
      },
    };
    const cylFace = {
      faceName: '',
      geomType: 'cylinder' as const,
      positions: new Float32Array([0, 0, 0, 20, 0, 0, 20, 20, 0]),
      normals: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]),
      indices: new Uint32Array([0, 1, 2]),
      signature: {
        entity: 'face' as const,
        geomType: 'cylinder' as const,
        frame: [0, 10, 0, 1, 0, 0],
        centroid: [0, 10, 0] as [number, number, number],
        size: 500,
        bbox: [-20, 0, -20, 20, 20, 20] as [number, number, number, number, number, number],
        neighborNames: [],
      },
    };
    const topPlaneFace = {
      faceName: '',
      geomType: 'plane' as const,
      positions: new Float32Array([-10, 20, -10, 10, 20, -10, 10, 20, -14]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      signature: faceSig,
    };
    useDocumentStore.setState((state) => ({
      document: {
        ...state.document,
        bodies: { [bodyId]: { id: bodyId, name: 'Imported', color: '#ded8ce', visible: true, opacity: 1 } },
        features: [importFeat, extrudeFeat],
      },
    }));
    useKernelStore.setState({
      solids: [
        {
          bodyId,
          faces: [cylFace, topPlaneFace],
          edges: [],
          nameTable: { version: 1, entries: [] },
        } as unknown as ReturnType<typeof useKernelStore.getState>['solids'][number],
      ],
    });

    // Editing Extrude1 must resolve topPlaneFace ([0, 20, -12], normal [0, 1, 0]), never [0, 0, 0] or faces[0] cylinder
    useExtrudeStore.getState().edit(extrudeFeat);
    const editState = useExtrudeStore.getState();
    expect(editState.active).toBe(true);
    expect(editState.editingId).toBe(extrudeId);
    expect(editState.face?.origin[1]).toBeCloseTo(20, 3);
    expect(editState.face?.normal).toEqual([0, 1, 0]);
    useExtrudeStore.getState().close();

    // Selecting the extruded unnamed face via an off-centroid click point and pressing E edits Extrude1 in place
    useSelectionStore.getState().clickFace(
      {
        bodyId,
        faceName: '',
        origin: [15, 28, -10],
        normal: [0, 1, 0],
        ref: {
          kind: 'topo',
          body: bodyId,
          name: '',
          signature: {
            ...faceSig,
            frame: [0, 28, -12, 0, 1, 0],
            centroid: [0, 28, -12] as [number, number, number],
          },
          policy: 'best',
        },
      },
      false,
    );
    useExtrudeStore.getState().open();
    expect(useExtrudeStore.getState().editingId).toBe(extrudeId);
    useExtrudeStore.getState().close();

    // Once a downstream feature touches the same body, opening extrude starts a new extrude instead
    useDocumentStore.setState((state) => ({
      document: {
        ...state.document,
        features: [
          ...state.document.features,
          {
            id: 'feat_fillet_child',
            type: 'solid.fillet',
            typeVersion: 1,
            name: 'Fillet1',
            suppressed: false,
            params: {
              radius: 1,
              edges: [{ kind: 'topo', body: bodyId, name: 'E1', policy: 'best', signature: faceSig }],
            },
            refs: {},
          },
        ],
      },
    }));
    useExtrudeStore.getState().open();
    expect(useExtrudeStore.getState().active).toBe(true);
    expect(useExtrudeStore.getState().editingId).toBeNull();
  });

  it('unlocks Join/Cut switching on face-extrude edit and skips stale regenerating solids when computing edit pose', () => {
    const faceSig = {
      entity: 'face' as const,
      geomType: 'plane' as const,
      frame: [0, 20, -12, 0, 1, 0],
      centroid: [0, 20, -12] as [number, number, number],
      size: 200,
      bbox: [-20, 20, -25, 20, 20, 5] as [number, number, number, number, number, number],
      neighborNames: [],
    };
    const bodyId = 'body_step';
    const extrudeFeat = {
      id: 'feat_edit_face',
      type: 'solid.extrude' as const,
      typeVersion: 1,
      name: 'Extrude1',
      suppressed: false,
      params: {
        distance: '10',
        operation: 'join',
        span: 'one',
        face: { body: bodyId, face: '' },
      },
      refs: {
        face: {
          kind: 'topo' as const,
          body: bodyId,
          name: '',
          signature: faceSig,
          policy: 'best' as const,
        },
      },
    };
    const staleTopFace = {
      faceName: '',
      geomType: 'plane' as const,
      positions: new Float32Array([-10, 30, -10, 10, 30, -10, 10, 30, -14]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      signature: { ...faceSig, frame: [0, 30, -12, 0, 1, 0], centroid: [0, 30, -12] as [number, number, number] },
    };
    useDocumentStore.setState((state) => ({
      document: {
        ...state.document,
        bodies: { [bodyId]: { id: bodyId, name: 'Imported', color: '#ded8ce', visible: true, opacity: 1 } },
        features: [
          {
            id: 'feat_import',
            type: 'solid.import',
            typeVersion: 1,
            name: 'Import1',
            suppressed: false,
            params: { body: bodyId },
            refs: {},
            outputs: { bodies: [bodyId] },
          },
          extrudeFeat,
        ],
      },
    }));
    // Simulate post-extrude y=30 solids still present while rollback regen is in flight
    useKernelStore.setState({
      status: 'regenerating',
      solids: [
        {
          bodyId,
          faces: [staleTopFace],
          edges: [],
          nameTable: { version: 1, entries: [] },
        } as unknown as ReturnType<typeof useKernelStore.getState>['solids'][number],
      ],
    });

    useExtrudeStore.getState().edit(extrudeFeat);
    const st = useExtrudeStore.getState();
    expect(st.active).toBe(true);
    // Uses ref.signature.frame (y=20) rather than stale post-extrude y=30 mesh while regenerating
    expect(st.face?.origin[1]).toBeCloseTo(20, 3);
    // Face-pull extrudes allow dragging seamlessly past 0 from Join -> Cut
    expect(st.operationLocked).toBe(false);
    st.nudgeOperation(-5, false);
    expect(useExtrudeStore.getState().operation).toBe('cut');
    st.nudgeOperation(4, false);
    expect(useExtrudeStore.getState().operation).toBe('join');
    st.close();
  });

  it('deletes the edited extrude feature when committed with zero distance, while blocking zero on new extrudes', () => {
    const bodyId = 'body_step';
    const extrudeFeat = {
      id: 'feat_zero_delete',
      type: 'solid.extrude' as const,
      typeVersion: 1,
      name: 'Extrude1',
      suppressed: false,
      params: {
        distance: '10',
        operation: 'join',
        span: 'one',
        face: { body: bodyId, face: '' },
      },
      refs: {},
    };
    useDocumentStore.setState((state) => ({
      document: {
        ...state.document,
        bodies: { [bodyId]: { id: bodyId, name: 'Imported', color: '#ded8ce', visible: true, opacity: 1 } },
        features: [
          {
            id: 'feat_import',
            type: 'solid.import',
            typeVersion: 1,
            name: 'Import1',
            suppressed: false,
            params: { body: bodyId },
            refs: {},
            outputs: { bodies: [bodyId] },
          },
          extrudeFeat,
        ],
      },
    }));
    useSelectionStore.getState().selectFeature(extrudeFeat.id);

    useExtrudeStore.getState().edit(extrudeFeat);
    expect(useExtrudeStore.getState().editingId).toBe(extrudeFeat.id);
    useExtrudeStore.getState().setDistance('0', 'type');
    useExtrudeStore.getState().commit();

    const afterDelete = useExtrudeStore.getState();
    expect(afterDelete.error).toBeNull();
    expect(afterDelete.active).toBe(false);
    expect(afterDelete.editingId).toBeNull();
    const doc = useDocumentStore.getState().document;
    expect(doc.rollbackIndex).toBeNull();
    expect(doc.features.some((f) => f.id === extrudeFeat.id)).toBe(false);

    // Creating a new extrude with zero still refuses to commit
    useExtrudeStore.setState({
      active: true,
      editingId: null,
      distance: '0',
      face: { bodyId, faceName: 'cap', origin: [0, 20, 0], normal: [0, 1, 0] },
    });
    useExtrudeStore.getState().commit();
    expect(useExtrudeStore.getState().active).toBe(true);
    expect(useExtrudeStore.getState().error).toBe('Distance must not be zero.');
  });
});

