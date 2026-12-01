import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './splitBodyTool';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { documentRecipeKey } from '../core/document/recipe';
import { createNewDocument, type FeatureNode } from '../core/document/types';
import { useKernelStore } from '../kernel/client';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { toolForFeature } from '../sketch/registry';
import { highlightBody } from '../ui/bodyHighlight';
import { featureActions, runFeatureAction } from '../ui/featureMenu';
import { createOriginPlanes } from '../viewport/planes';
import { SPLIT_BODY_PREVIEW_ID } from './splitBodyPreview';
import { useSplitBodyStore } from './splitBodySession';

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

function makeSplitFeature(
  id: string,
  targetBodies: string[],
  datumId = 'dat_plane_xy',
  extendTool = true,
): FeatureNode {
  return {
    id,
    type: 'solid.splitBody',
    typeVersion: 1,
    name: 'Split Body 1',
    suppressed: false,
    params: {
      targetBodies,
      tool: { kind: 'datum', id: datumId },
      extendTool,
    },
    refs: {
      targetBodies: targetBodies.map((b) => ({ kind: 'body', id: b })),
      tool: { kind: 'datum', id: datumId },
    },
  };
}

describe('solid.splitBody command, session, edit, gesture, and timeline highlight', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useKernelStore.getState().clearPreview();
    useKernelStore.setState({
      solids: [],
      previewSolids: null,
      previewError: null,
      previewCommitHeld: false,
    });
    useSplitBodyStore.getState().close();
  });

  it('registers solid.splitBody command and executes with targetBodies, tool, and extendTool', () => {
    const cmd = globalCommandRegistry.get('solid.splitBody');
    expect(cmd).toBeDefined();

    const doc = createNewDocument('SplitCmd');
    const next = cmd!.execute(doc, {
      targetBodies: ['body_a', 'body_b', 'body_a'],
      tool: { kind: 'datum', id: 'dat_plane_xz' },
      extendTool: true,
    });
    expect(next.features).toHaveLength(1);
    expect(next.features[0].type).toBe('solid.splitBody');
    expect(next.features[0].params).toEqual({
      targetBodies: ['body_a', 'body_b'],
      tool: { kind: 'datum', id: 'dat_plane_xz' },
      extendTool: true,
    });
  });

  it('supports two-step selection, Extend Splitting Tool toggle, live preview, and undo/redo', () => {
    const origRegenPreview = useKernelStore.getState().regeneratePreview;
    const previewDocs: ReturnType<typeof useDocumentStore.getState>['document'][] = [];
    useKernelStore.setState({
      regeneratePreview: (doc) => {
        previewDocs.push(doc);
      },
    });

    try {
      const store = useSplitBodyStore.getState();
      store.open();
      expect(useSplitBodyStore.getState().active).toBe(true);
      expect(useSplitBodyStore.getState().pick).toBe('bodies');
      expect(useSplitBodyStore.getState().extendTool).toBe(true);

      // Step 1: Multi-select bodies
      store.toggleBodyPick('body_1');
      store.toggleBodyPick('body_2');
      expect(useSplitBodyStore.getState().targetBodies).toEqual(['body_1', 'body_2']);
      expect(previewDocs).toHaveLength(0);

      // Step 2: Pick splitting plane
      store.setPick('tool');
      store.setTool({ kind: 'datum', id: 'dat_plane_xy' });
      expect(useSplitBodyStore.getState().tool).toEqual({ kind: 'datum', id: 'dat_plane_xy' });
      expect(previewDocs.length).toBeGreaterThanOrEqual(1);
      expect(previewDocs.at(-1)?.features.at(-1)?.id).toBe(SPLIT_BODY_PREVIEW_ID);

      // Toggle Extend Splitting Tool updates preview
      store.setExtendTool(false);
      expect(useSplitBodyStore.getState().extendTool).toBe(false);
      expect(previewDocs.at(-1)?.features.at(-1)?.params.extendTool).toBe(false);

      // Toggle one target body off
      store.toggleBodyPick('body_1');
      expect(useSplitBodyStore.getState().targetBodies).toEqual(['body_2']);

      // Block commit if kernel preview reported an error
      useKernelStore.setState({ previewError: 'Splitting tool does not intersect any selected body.' });
      store.commit();
      expect(useSplitBodyStore.getState().active).toBe(true);
      expect(useSplitBodyStore.getState().error).toMatch(/does not intersect/i);
      expect(useDocumentStore.getState().document.features).toHaveLength(0);

      // Clear preview error & commit -> undo/redo
      useKernelStore.setState({ previewError: null });
      const beforeKey = documentRecipeKey(useDocumentStore.getState().document);
      store.commit();
      expect(useSplitBodyStore.getState().active).toBe(false);
      const afterDoc = useDocumentStore.getState().document;
      expect(afterDoc.features).toHaveLength(1);
      expect(afterDoc.features[0].params).toEqual({
        targetBodies: ['body_2'],
        tool: { kind: 'datum', id: 'dat_plane_xy' },
        extendTool: false,
      });
      expect(documentRecipeKey(afterDoc)).not.toBe(beforeKey);

      useDocumentStore.getState().undo();
      expect(useDocumentStore.getState().document.features).toHaveLength(0);
      useDocumentStore.getState().redo();
      expect(useDocumentStore.getState().document.features).toHaveLength(1);
    } finally {
      useKernelStore.setState({ regeneratePreview: origRegenPreview });
    }
  });

  it('supports Edit Feature with rollback, update in place, cancel restore, and timeline highlight', () => {
    const split = makeSplitFeature('feat_split', ['body_a'], 'dat_plane_xy', true);
    const later = makeBoxFeature('feat_later', 'body_b');
    useDocumentStore.setState({
      document: {
        ...createNewDocument('EditSplit'),
        features: [makeBoxFeature('feat_a', 'body_a'), split, later],
      },
    });

    expect(featureActions(split).map((a) => a.label)).toEqual(['Edit Feature', 'Delete']);

    // Right-click Edit Feature rolls back to index 1 and loads selections & options
    runFeatureAction(split, 'edit');
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(1);
    expect(useSplitBodyStore.getState().active).toBe(true);
    expect(useSplitBodyStore.getState().editingId).toBe('feat_split');
    expect(useSplitBodyStore.getState().targetBodies).toEqual(['body_a']);
    expect(useSplitBodyStore.getState().tool).toEqual({ kind: 'datum', id: 'dat_plane_xy' });
    expect(useSplitBodyStore.getState().extendTool).toBe(true);

    // Update tool & extendTool -> updates existing feature in place and returns to tip
    useSplitBodyStore.getState().setTool({ kind: 'datum', id: 'dat_plane_yz' });
    useSplitBodyStore.getState().setExtendTool(false);
    useSplitBodyStore.getState().commit();

    const tip = useDocumentStore.getState().document;
    expect(tip.rollbackIndex).toBeNull();
    expect(tip.features.map((f) => f.id)).toEqual(['feat_a', 'feat_split', 'feat_later']);
    expect(tip.features[1].params).toEqual({
      targetBodies: ['body_a'],
      tool: { kind: 'datum', id: 'dat_plane_yz' },
      extendTool: false,
    });

    // Edit again and cancel -> restores tip without modifying feature
    runFeatureAction(tip.features[1], 'edit');
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(1);
    useSplitBodyStore.getState().setTool({ kind: 'datum', id: 'dat_plane_xz' });
    useSplitBodyStore.getState().close();
    const afterCancel = useDocumentStore.getState().document;
    expect(afterCancel.rollbackIndex).toBeNull();
    expect(afterCancel.features[1].params.tool).toEqual({ kind: 'datum', id: 'dat_plane_yz' });

    // Timeline highlight lights split cut faces/edges owned by feat_split, separate from browser body hover
    const tool = toolForFeature('solid.splitBody');
    expect(tool?.highlight).toBeTypeOf('function');
    const solids = [
      {
        bodyId: 'body_a',
        faces: [{ faceName: 'feat_a/cap.end' }, { faceName: 'feat_split/split.0.0.0' }],
        edges: [
          { edgeName: 'E{feat_a/cap.end | feat_a/side.0}' },
          { edgeName: 'E{feat_a/side.0 | feat_split/split.0.0.0}' },
        ],
      },
      {
        bodyId: 'body_a#2',
        faces: [{ faceName: 'feat_a/cap.start' }, { faceName: 'feat_split/split.0.1.0' }],
        edges: [{ edgeName: 'E{feat_a/side.0 | feat_split/split.0.1.0}' }],
      },
    ];
    expect(tool!.highlight!(tip.features[1], solids)).toEqual({
      faces: ['feat_split/split.0.0.0', 'feat_split/split.0.1.0'],
      edges: [
        'E{feat_a/side.0 | feat_split/split.0.0.0}',
        'E{feat_a/side.0 | feat_split/split.0.1.0}',
      ],
    });
    expect(highlightBody('body_a', solids).faces).toHaveLength(4);
  });

  it('picks bodies in Step 1 and planar faces only in Step 2 via splitBodyGesture with clear hover state', () => {
    const tool = toolForFeature('solid.splitBody')!;
    const gesture = tool.gesture!;
    expect(gesture).toBeDefined();

    const pickGroup = new THREE.Group();
    const geomA = new THREE.BoxGeometry(10, 10, 10);
    const meshA = new THREE.Mesh(geomA, new THREE.MeshBasicMaterial());
    meshA.position.set(-15, 0, 0);
    meshA.userData = {
      bodyId: 'body_a',
      faceName: 'feat_a/side.posX',
      geomType: 'plane',
      pickToken: 'session:body_a:0',
    };
    meshA.updateMatrixWorld();

    const geomCyl = new THREE.CylinderGeometry(4, 4, 10, 16);
    const meshCyl = new THREE.Mesh(geomCyl, new THREE.MeshBasicMaterial());
    meshCyl.position.set(15, 0, 0);
    meshCyl.userData = {
      bodyId: 'body_cyl',
      faceName: 'feat_cyl/side',
      geomType: 'cylinder',
      pickToken: 'session:body_cyl:0',
    };
    meshCyl.updateMatrixWorld();

    pickGroup.add(meshA, meshCyl);

    const originGroup = createOriginPlanes();
    originGroup.visible = true;
    originGroup.scale.setScalar(20);
    originGroup.updateMatrixWorld(true);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 0, 80);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    let cursor = '';
    const makeHost = (targetX: number, targetY = 0): ToolGestureHost => {
      const raycaster = new THREE.Raycaster(
        new THREE.Vector3(targetX, targetY, 80),
        new THREE.Vector3(0, 0, -1),
      );
      return {
        raycaster,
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
        splitBodyPickGroup: pickGroup,
        originGroup,
        rememberFace: () => {},
      };
    };

    const ptr: ToolPointer = {
      clientX: 400,
      clientY: 300,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
    };

    useSplitBodyStore.getState().open();

    // Step 1: Hover & pick body_a
    expect(gesture.claimPointerMove!(ptr, makeHost(-15))).toBe(true);
    expect(useSplitBodyStore.getState().hoveredBodyId).toBe('body_a');
    expect(cursor).toBe('pointer');

    expect(gesture.claimPointerDown!(ptr, makeHost(-15))).toBe(true);
    expect(useSplitBodyStore.getState().targetBodies).toEqual(['body_a']);

    // Step 2: Switch to tool pick
    useSplitBodyStore.getState().setPick('tool');

    // Origin planes are NOT picked in Step 2 even if present in host
    expect(gesture.claimPointerMove!(ptr, makeHost(5, -5))).toBe(true);
    expect(useSplitBodyStore.getState().hoveredDatum).toBeNull();
    expect(useSplitBodyStore.getState().hoveredFace).toBeNull();
    expect(gesture.claimPointerDown!(ptr, makeHost(5, -5))).toBe(false);
    expect(useSplitBodyStore.getState().tool).toBeNull();

    // Hover & click planar face on body_a -> sets hoveredFace for highlight, then selects face tool
    expect(gesture.claimPointerMove!(ptr, makeHost(-15, 0))).toBe(true);
    expect(useSplitBodyStore.getState().hoveredFace).toMatchObject({
      bodyId: 'body_a',
      faceName: 'feat_a/side.posX',
      pickToken: 'session:body_a:0',
    });
    expect(cursor).toBe('pointer');
    expect(gesture.claimPointerDown!(ptr, makeHost(-15, 0))).toBe(true);
    expect(useSplitBodyStore.getState().tool?.kind).toBe('face');

    // Hover & click non-planar cylinder face -> clears hoveredFace, not-allowed & clear error feedback
    expect(gesture.claimPointerMove!(ptr, makeHost(15, 0))).toBe(true);
    expect(useSplitBodyStore.getState().hoveredFace).toBeNull();
    expect(cursor).toBe('not-allowed');
    expect(gesture.claimPointerDown!(ptr, makeHost(15, 0))).toBe(true);
    expect(useSplitBodyStore.getState().error).toMatch(/planar face/i);

    // Empty space click keeps selections via fallbackPointerDown
    expect(gesture.claimPointerDown!(ptr, makeHost(100, 100))).toBe(false);
    expect(gesture.fallbackPointerDown!(ptr, makeHost(100, 100))).toBe(true);
    expect(useSplitBodyStore.getState().targetBodies).toEqual(['body_a']);

    geomA.dispose();
    geomCyl.dispose();
    (meshA.material as THREE.Material).dispose();
    (meshCyl.material as THREE.Material).dispose();
  });
});
