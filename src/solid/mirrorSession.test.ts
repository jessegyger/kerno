import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './mirrorTool';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { documentRecipeKey } from '../core/document/recipe';
import { createNewDocument, type FeatureNode } from '../core/document/types';
import { useKernelStore } from '../kernel/client';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { toolForFeature } from '../sketch/registry';
import { highlightBody } from '../ui/bodyHighlight';
import { featureActions, runFeatureAction } from '../ui/featureMenu';
import { MIRROR_PREVIEW_ID } from './mirrorPreview';
import { useMirrorStore } from './mirrorSession';
import type { MirrorPlaneRef } from './mirror';

function makeBoxFeature(id: string, body: string): FeatureNode {
  return {
    id,
    type: 'solid.extrude',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: {
      profiles: [],
      distance: '10',
      distance2: '0',
      span: 'one',
      operation: 'new',
      body,
    },
    refs: {},
  };
}

function makeMirrorFeature(
  id: string,
  options: {
    type?: 'bodies' | 'faces';
    bodies?: string[];
    faces?: { body: string; faceName: string; at: [number, number, number] }[];
    plane: MirrorPlaneRef;
    operation: 'join' | 'newBody';
    outputBodies?: string[];
  },
): FeatureNode {
  return {
    id,
    type: 'solid.mirror',
    typeVersion: 1,
    name: 'Mirror 1',
    suppressed: false,
    params: {
      type: options.type ?? 'bodies',
      bodies: options.bodies ?? [],
      faces: options.faces ?? [],
      plane: options.plane,
      operation: options.operation,
    },
    refs: {},
    ...(options.outputBodies ? { outputs: { bodies: options.outputBodies } } : {}),
  };
}

describe('solid.mirror command, session, edit, gesture, and timeline highlight', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useKernelStore.getState().clearPreview();
    useKernelStore.setState({ solids: [], previewSolids: null, previewError: null, previewCommitHeld: false });
    useMirrorStore.getState().close();
  });

  it('registers solid.mirror command and validates bodies/faces requirements', () => {
    const cmd = globalCommandRegistry.get('solid.mirror');
    expect(cmd).toBeDefined();

    const doc = createNewDocument('MirrorCmd');
    expect(() =>
      globalCommandRegistry.execute(doc, {
        type: 'solid.mirror',
        version: 1,
        params: {
          type: 'bodies',
          bodies: [],
          faces: [],
          plane: { kind: 'datum', datum: 'yz' },
          operation: 'join',
        },
      }),
    ).toThrow(/at least one body/i);

    expect(() =>
      globalCommandRegistry.execute(doc, {
        type: 'solid.mirror',
        version: 1,
        params: {
          type: 'faces',
          bodies: [],
          faces: [],
          plane: { kind: 'datum', datum: 'xy' },
          operation: 'join',
        },
      }),
    ).toThrow(/at least one face/i);

    const next = cmd!.execute(doc, {
      type: 'bodies',
      bodies: ['body_a', 'body_b'],
      faces: [],
      plane: { kind: 'datum', datum: 'yz' },
      operation: 'newBody',
    });
    expect(next.features).toHaveLength(1);
    expect(next.features[0].type).toBe('solid.mirror');
    expect(next.features[0].outputs?.bodies).toHaveLength(2);
    expect(Object.keys(next.bodies)).toHaveLength(2);
    expect(next.features[0].refs.plane).toEqual({ kind: 'datum', id: 'dat_plane_yz' });
  });

  it('supports Type switch, multi-selection, immediate preview on plane pick & operation change, and undo/redo', () => {
    const origRegenPreview = useKernelStore.getState().regeneratePreview;
    const previewDocs: ReturnType<typeof useDocumentStore.getState>['document'][] = [];
    useKernelStore.setState({
      regeneratePreview: (doc) => {
        previewDocs.push(doc);
      },
    });

    try {
      const store = useMirrorStore.getState();
      store.open();
      expect(useMirrorStore.getState().active).toBe(true);
      expect(useMirrorStore.getState().type).toBe('bodies');
      expect(useMirrorStore.getState().pick).toBe('objects');
      expect(useMirrorStore.getState().operation).toBe('join');

      // Multi-select bodies without losing earlier picks
      store.toggleBodyPick('body_1');
      store.toggleBodyPick('body_2');
      expect(useMirrorStore.getState().bodyIds).toEqual(['body_1', 'body_2']);
      expect(previewDocs).toHaveLength(0);

      // Switch to Step 2 and pick Mirror Plane -> immediately triggers preview!
      store.setPick('plane');
      expect(useMirrorStore.getState().pick).toBe('plane');
      store.setPlane({ kind: 'datum', datum: 'yz' });
      expect(previewDocs).toHaveLength(1);
      expect(previewDocs[0].features.at(-1)?.id).toBe(MIRROR_PREVIEW_ID);
      expect(previewDocs[0].features.at(-1)?.params.operation).toBe('join');

      // Changing operation updates preview immediately
      store.setOperation('newBody');
      expect(previewDocs).toHaveLength(2);
      expect(previewDocs[1].features.at(-1)?.params.operation).toBe('newBody');

      // Switching type to faces clears selected objects & resets pick step to objects
      store.setType('faces');
      expect(useMirrorStore.getState().type).toBe('faces');
      expect(useMirrorStore.getState().pick).toBe('objects');
      expect(useMirrorStore.getState().bodyIds).toEqual([]);
      expect(useMirrorStore.getState().plane).toEqual({ kind: 'datum', datum: 'yz' });

      // Pick faces -> triggers preview because plane is still selected
      store.toggleFacePick({
        bodyId: 'body_1',
        faceName: 'f1',
        at: [5, 0, 5],
        normal: [1, 0, 0],
      });
      expect(previewDocs).toHaveLength(3);
      expect(previewDocs[2].features.at(-1)?.params.type).toBe('faces');

      // Switch back to bodies, re-pick body_1, and commit + undo/redo
      store.setType('bodies');
      store.toggleBodyPick('body_1');
      const beforeKey = documentRecipeKey(useDocumentStore.getState().document);
      store.commit();
      expect(useMirrorStore.getState().active).toBe(false);
      const afterDoc = useDocumentStore.getState().document;
      expect(afterDoc.features).toHaveLength(1);
      expect(afterDoc.features[0].type).toBe('solid.mirror');
      expect(afterDoc.features[0].params.operation).toBe('newBody');
      expect(documentRecipeKey(afterDoc)).not.toBe(beforeKey);

      useDocumentStore.getState().undo();
      expect(useDocumentStore.getState().document.features).toHaveLength(0);
      useDocumentStore.getState().redo();
      expect(useDocumentStore.getState().document.features).toHaveLength(1);
    } finally {
      useKernelStore.setState({ regeneratePreview: origRegenPreview });
    }
  });

  it('supports Edit Feature rollback, update in place, cancel restore, and timeline hover highlight', () => {
    const mir = makeMirrorFeature('feat_mir', {
      type: 'bodies',
      bodies: ['body_a'],
      plane: { kind: 'datum', datum: 'yz' },
      operation: 'newBody',
      outputBodies: ['body_mir_1'],
    });
    const later = makeBoxFeature('feat_later', 'body_c');
    useDocumentStore.setState({
      document: {
        ...createNewDocument('EditMirror'),
        features: [makeBoxFeature('feat_a', 'body_a'), mir, later],
      },
    });

    expect(featureActions(mir).map((a) => a.label)).toEqual(['Edit Feature', 'Delete']);

    // Edit Feature rolls back to index 1 and loads params
    runFeatureAction(mir, 'edit');
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(1);
    expect(useMirrorStore.getState().active).toBe(true);
    expect(useMirrorStore.getState().editingId).toBe('feat_mir');
    expect(useMirrorStore.getState().type).toBe('bodies');
    expect(useMirrorStore.getState().bodyIds).toEqual(['body_a']);
    expect(useMirrorStore.getState().plane).toEqual({ kind: 'datum', datum: 'yz' });
    expect(useMirrorStore.getState().operation).toBe('newBody');

    // Update operation & plane -> updates feature in place and returns to tip
    useMirrorStore.getState().setOperation('join');
    useMirrorStore.getState().setPlane({ kind: 'datum', datum: 'xz' });
    useMirrorStore.getState().commit();

    const tip = useDocumentStore.getState().document;
    expect(tip.rollbackIndex).toBeNull();
    expect(tip.features.map((f) => f.id)).toEqual(['feat_a', 'feat_mir', 'feat_later']);
    expect(tip.features[1].params.operation).toBe('join');
    expect(tip.features[1].params.plane).toEqual({ kind: 'datum', datum: 'xz' });

    // Edit again and cancel -> restores tip without modifying feature
    runFeatureAction(tip.features[1], 'edit');
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(1);
    useMirrorStore.getState().setOperation('newBody');
    useMirrorStore.getState().close();
    const afterCancel = useDocumentStore.getState().document;
    expect(afterCancel.rollbackIndex).toBeNull();
    expect(afterCancel.features[1].params.operation).toBe('join');

    // Timeline hover uses registered highlight and lights mirrored faces/edges
    const tool = toolForFeature('solid.mirror');
    expect(tool?.highlight).toBeTypeOf('function');
    const solids = [
      {
        bodyId: 'body_a',
        faces: [
          { faceName: 'feat_a/xy.cap.end' },
          { faceName: 'feat_mir/mirror.0.0' },
        ],
        edges: [
          { edgeName: 'E{feat_a/xy.cap.end | feat_a/xy.side.0}' },
          { edgeName: 'E{feat_mir/mirror.0.0 | feat_mir/mirror.0.1}' },
        ],
      },
    ];
    expect(tool!.highlight!(tip.features[1], solids)).toEqual({
      faces: ['feat_mir/mirror.0.0'],
      edges: ['E{feat_mir/mirror.0.0 | feat_mir/mirror.0.1}'],
    });
    expect(highlightBody('body_a', solids).faces).toEqual([
      'feat_a/xy.cap.end',
      'feat_mir/mirror.0.0',
    ]);
  });

  it('picks bodies, faces, origin planes, and planar solid faces via mirrorGesture', () => {
    const tool = toolForFeature('solid.mirror')!;
    const gesture = tool.gesture!;
    expect(gesture).toBeDefined();

    const pickGroup = new THREE.Group();
    const geomPlanar = new THREE.BoxGeometry(10, 10, 10);
    const meshPlanar = new THREE.Mesh(geomPlanar, new THREE.MeshBasicMaterial());
    meshPlanar.userData = {
      bodyId: 'body_a',
      faceName: 'feat_a/side.posZ',
      pickToken: 'session:body_a:0',
      geomType: 'plane',
      signature: {
        entity: 'face',
        geomType: 'plane',
        frame: [0, 0, 5],
        centroid: [0, 0, 5],
        size: 100,
        bbox: [-5, -5, 5, 5, 5, 5],
        neighborNames: [],
      },
    };
    meshPlanar.updateMatrixWorld();

    const geomCyl = new THREE.BoxGeometry(10, 10, 10);
    const meshCyl = new THREE.Mesh(geomCyl, new THREE.MeshBasicMaterial());
    meshCyl.position.set(25, 0, 0);
    meshCyl.userData = {
      bodyId: 'body_b',
      faceName: 'feat_b/cyl.0',
      pickToken: 'session:body_b:0',
      geomType: 'cylinder',
      signature: {
        entity: 'face',
        geomType: 'cylinder',
        frame: [25, 0, 0],
        centroid: [25, 0, 0],
        size: 100,
        bbox: [20, -5, -5, 30, 5, 5],
        neighborNames: [],
      },
    };
    meshCyl.updateMatrixWorld();
    pickGroup.add(meshPlanar, meshCyl);

    const originGroup = new THREE.Group();
    originGroup.visible = true;
    const planeGeo = new THREE.PlaneGeometry(10, 10);
    const originMesh = new THREE.Mesh(planeGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    originMesh.position.set(-25, 0, 0);
    originMesh.userData = { originPlane: 'yz', hot: '#fff', cool: '#ccc' };
    originMesh.updateMatrixWorld();
    originGroup.add(originMesh);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 0, 50);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    let cursor = '';
    const makeHost = (targetX: number): ToolGestureHost => ({
      raycaster: new THREE.Raycaster(
        new THREE.Vector3(targetX, 0, 50),
        new THREE.Vector3(0, 0, -1),
      ),
      camera,
      pickHeight: 600,
      viewWidth: 800,
      viewHeight: 600,
      arrows: [],
      markArrow: () => {},
      setCursor: (c) => {
        cursor = c;
      },
      cursor: () => cursor,
      loops: [],
      selectedLoopKeys: [],
      solids: [],
      solidGroup: new THREE.Group(),
      mirrorPickGroup: pickGroup,
      originGroup,
      rememberFace: () => {},
    });

    const ptr: ToolPointer = {
      clientX: 400,
      clientY: 300,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
    };

    const store = useMirrorStore.getState();
    store.open();

    // Step 1 (Bodies): hover & click body A and body B
    expect(gesture.claimPointerMove!(ptr, makeHost(0))).toBe(true);
    expect(useMirrorStore.getState().hoveredBodyId).toBe('body_a');
    expect(cursor).toBe('pointer');

    expect(gesture.claimPointerDown!(ptr, makeHost(0))).toBe(true);
    expect(gesture.claimPointerDown!(ptr, makeHost(25))).toBe(true);
    expect(useMirrorStore.getState().bodyIds).toEqual(['body_a', 'body_b']);

    // Step 1 (Faces): hover & click face on body A
    store.setType('faces');
    expect(gesture.claimPointerMove!(ptr, makeHost(0))).toBe(true);
    expect(useMirrorStore.getState().hoveredFace).toEqual({
      bodyId: 'body_a',
      faceName: 'feat_a/side.posZ',
      pickToken: 'session:body_a:0',
      at: [0, 0, 5],
    });
    expect(gesture.claimPointerDown!(ptr, makeHost(0))).toBe(true);
    expect(useMirrorStore.getState().faces).toHaveLength(1);
    expect(useMirrorStore.getState().faces[0].faceName).toBe('feat_a/side.posZ');

    // Step 2 (Plane): no origin plane picking — clicking originGroup mesh does not set plane
    store.setPick('plane');
    expect(gesture.claimPointerMove!(ptr, makeHost(-25))).toBe(true);
    expect(useMirrorStore.getState().hoveredFace).toBeNull();
    expect(gesture.claimPointerDown!(ptr, makeHost(-25))).toBe(false);
    expect(useMirrorStore.getState().plane).toBeNull();

    // Hovering non-planar cylinder face clears hoveredFace; clicking rejects it with error
    expect(gesture.claimPointerMove!(ptr, makeHost(25))).toBe(true);
    expect(useMirrorStore.getState().hoveredFace).toBeNull();
    expect(cursor).toBe('');
    expect(gesture.claimPointerDown!(ptr, makeHost(25))).toBe(true);
    expect(useMirrorStore.getState().plane).toBeNull();
    expect(useMirrorStore.getState().error).toMatch(/planar face/i);

    // Hovering planar face sets hoveredFace & pointer cursor; clicking picks planar face
    expect(gesture.claimPointerMove!(ptr, makeHost(0))).toBe(true);
    expect(useMirrorStore.getState().hoveredFace).toEqual({
      bodyId: 'body_a',
      faceName: 'feat_a/side.posZ',
      pickToken: 'session:body_a:0',
      at: [0, 0, 5],
    });
    expect(cursor).toBe('pointer');
    expect(gesture.claimPointerDown!(ptr, makeHost(0))).toBe(true);
    expect(useMirrorStore.getState().plane?.kind).toBe('face');
    expect(useMirrorStore.getState().error).toBeNull();

    // Empty-space click preserves selection
    expect(gesture.fallbackPointerDown!(ptr, makeHost(100))).toBe(true);
    expect(useMirrorStore.getState().faces).toHaveLength(1);

    geomPlanar.dispose();
    geomCyl.dispose();
    planeGeo.dispose();
    (meshPlanar.material as THREE.Material).dispose();
    (meshCyl.material as THREE.Material).dispose();
    (originMesh.material as THREE.Material).dispose();
  });
});
