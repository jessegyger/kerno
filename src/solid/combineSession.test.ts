import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './combineTool';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { documentRecipeKey } from '../core/document/recipe';
import { createNewDocument, type FeatureNode } from '../core/document/types';
import { useKernelStore } from '../kernel/client';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { toolForFeature } from '../sketch/registry';
import { highlightBody } from '../ui/bodyHighlight';
import { combineTargetChipLabel } from '../ui/CombineHud';
import { featureActions, runFeatureAction } from '../ui/featureMenu';
import { COMBINE_PREVIEW_ID } from './combinePreview';
import { useCombineStore } from './combineSession';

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

function makeCombineFeature(
  id: string,
  operation: 'join' | 'cut' | 'intersect',
  targetBodies: string[],
  toolBodies: string[],
  keepTools: boolean,
): FeatureNode {
  return {
    id,
    type: 'solid.combine',
    typeVersion: 1,
    name: 'Combine 1',
    suppressed: false,
    params: { operation, targetBodies, toolBodies, keepTools },
    refs: {
      targetBodies: targetBodies.map((b) => ({ kind: 'body', id: b })),
      toolBodies: toolBodies.map((b) => ({ kind: 'body', id: b })),
    },
  };
}

describe('solid.combine command, session, edit, and timeline highlight', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useKernelStore.getState().clearPreview();
    useKernelStore.setState({ solids: [], previewSolids: null, previewError: null, previewCommitHeld: false });
    useCombineStore.getState().close();
  });

  it('registers solid.combine command and rejects overlapping target/tool body IDs', () => {
    const cmd = globalCommandRegistry.get('solid.combine');
    expect(cmd).toBeDefined();

    const doc = createNewDocument('CombineCmd');
    expect(() =>
      globalCommandRegistry.execute(doc, {
        type: 'solid.combine',
        version: 1,
        params: {
          operation: 'join',
          targetBodies: ['body_a'],
          toolBodies: ['body_a'],
          keepTools: false,
        },
      }),
    ).toThrow(/both target and tool/i);

    const next = cmd!.execute(doc, {
      operation: 'cut',
      targetBodies: ['body_a', 'body_b'],
      toolBodies: ['body_c'],
      keepTools: true,
    });
    expect(next.features).toHaveLength(1);
    expect(next.features[0].type).toBe('solid.combine');
    expect(next.features[0].params).toEqual({
      operation: 'cut',
      targetBodies: ['body_a', 'body_b'],
      toolBodies: ['body_c'],
      keepTools: true,
    });
  });

  it('enforces single-target selection, auto-advances to Tools, supports multi-tool selection, and switches back to Target', () => {
    const origRegenPreview = useKernelStore.getState().regeneratePreview;
    const previewDocs: ReturnType<typeof useDocumentStore.getState>['document'][] = [];
    useKernelStore.setState({
      regeneratePreview: (doc) => {
        previewDocs.push(doc);
      },
    });

    try {
      const store = useCombineStore.getState();
      store.open();
      expect(useCombineStore.getState().active).toBe(true);
      expect(useCombineStore.getState().pick).toBe('target');
      expect(useCombineStore.getState().operation).toBe('join');
      expect(useCombineStore.getState().keepTools).toBe(false);
      expect(combineTargetChipLabel(null)).toBe('Target (0/1)');

      // Step 1: Picking first body sets single target and automatically advances to Tools
      store.toggleBodyPick('body_1');
      expect(useCombineStore.getState().targetBodies).toEqual(['body_1']);
      expect(useCombineStore.getState().pick).toBe('tool');
      expect(combineTargetChipLabel('body_1', 'Body1')).toBe('Target: Body1');
      expect(combineTargetChipLabel('body_1')).toBe('Target (1)');
      expect(previewDocs).toHaveLength(0);

      // Clicking the Target body while in Tools does not double-select it as a tool
      store.toggleBodyPick('body_1');
      expect(useCombineStore.getState().targetBodies).toEqual(['body_1']);
      expect(useCombineStore.getState().toolBodies).toEqual([]);
      expect(useCombineStore.getState().pick).toBe('tool');
      expect(useCombineStore.getState().error).toMatch(/target/i);

      // Step 2: Multi-select tools stays on Tools
      store.toggleBodyPick('body_3');
      store.toggleBodyPick('body_4');
      expect(useCombineStore.getState().toolBodies).toEqual(['body_3', 'body_4']);
      expect(useCombineStore.getState().pick).toBe('tool');
      expect(useCombineStore.getState().error).toBeNull();
      expect(previewDocs.length).toBeGreaterThanOrEqual(2);
      expect(previewDocs.at(-1)?.features.at(-1)?.id).toBe(COMBINE_PREVIEW_ID);

      // Switch back to Target step (via chip click or Tab -> setPick('target'))
      store.setPick('target');
      expect(useCombineStore.getState().pick).toBe('target');

      // Clicking a body already selected as a Tool blocks replacing target without losing tools
      store.toggleBodyPick('body_3');
      expect(useCombineStore.getState().targetBodies).toEqual(['body_1']);
      expect(useCombineStore.getState().toolBodies).toEqual(['body_3', 'body_4']);
      expect(useCombineStore.getState().pick).toBe('target');
      expect(useCombineStore.getState().error).toMatch(/tool/i);

      // Picking a new Target replaces the previous target (single-select) and auto-advances back to Tools
      store.toggleBodyPick('body_2');
      expect(useCombineStore.getState().targetBodies).toEqual(['body_2']);
      expect(useCombineStore.getState().pick).toBe('tool');
      expect(useCombineStore.getState().error).toBeNull();
      expect(previewDocs.at(-1)?.features.at(-1)?.params.targetBodies).toEqual(['body_2']);

      // Clearing Target returns to Step 1 (Target) and clears preview; picking again auto-advances to Tools
      store.clearTargets();
      expect(useCombineStore.getState().targetBodies).toEqual([]);
      expect(useCombineStore.getState().pick).toBe('target');
      store.toggleBodyPick('body_1');
      expect(useCombineStore.getState().targetBodies).toEqual(['body_1']);
      expect(useCombineStore.getState().pick).toBe('tool');

      // Change operation & Keep Tools updates preview (clearance is OFF by default; cut keeps tool ghosted)
      store.setOperation('cut');
      const previewsBeforeKeep = previewDocs.length;
      store.setKeepTools(true);
      expect(previewDocs.length).toBe(previewsBeforeKeep);
      const cutDefaultPreview = previewDocs.at(-1)?.features.at(-1);
      expect(cutDefaultPreview?.params.operation).toBe('cut');
      expect(cutDefaultPreview?.params.clearance).toBeUndefined();

      // Enabling clearance & stepping 0.01 mm updates the real kernel preview with the clearance value
      const previewsBeforeClearance = previewDocs.length;
      store.setClearanceEnabled(true);
      expect(useCombineStore.getState().clearanceEnabled).toBe(true);
      expect(useCombineStore.getState().clearance).toBe('0.2 mm');
      expect(previewDocs.length).toBe(previewsBeforeClearance + 1);
      expect(previewDocs.at(-1)?.features.at(-1)?.params.clearance).toBe('0.2 mm');

      // Stepper increments/decrements by 0.01 mm and clamps at 0, updating kernel preview each time
      store.stepClearance(0.01);
      expect(useCombineStore.getState().clearance).toBe('0.21 mm');
      expect(previewDocs.at(-1)?.features.at(-1)?.params.clearance).toBe('0.21 mm');
      store.stepClearance(-0.01);
      expect(useCombineStore.getState().clearance).toBe('0.2 mm');
      expect(previewDocs.at(-1)?.features.at(-1)?.params.clearance).toBe('0.2 mm');
      expect(previewDocs.length).toBe(previewsBeforeClearance + 3);

      // Toggle off one tool, keep the other
      store.toggleBodyPick('body_3');
      expect(useCombineStore.getState().toolBodies).toEqual(['body_4']);

      // Commit & undo/redo
      const beforeKey = documentRecipeKey(useDocumentStore.getState().document);
      store.commit();
      expect(useCombineStore.getState().active).toBe(false);
      const afterDoc = useDocumentStore.getState().document;
      expect(afterDoc.features).toHaveLength(1);
      expect(afterDoc.features[0].params).toEqual({
        operation: 'cut',
        targetBodies: ['body_1'],
        toolBodies: ['body_4'],
        keepTools: true,
        clearance: '0.2 mm',
        clearanceScope: 'all',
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
    const comb = makeCombineFeature('feat_comb', 'join', ['body_a'], ['body_b'], false);
    const later = makeBoxFeature('feat_later', 'body_c');
    useDocumentStore.setState({
      document: {
        ...createNewDocument('EditCombine'),
        features: [
          makeBoxFeature('feat_a', 'body_a'),
          makeBoxFeature('feat_b', 'body_b'),
          comb,
          later,
        ],
      },
    });

    expect(featureActions(comb).map((a) => a.label)).toEqual(['Edit Feature', 'Delete']);

    // Right-click Edit Feature rolls back to index 2 and loads selections & params
    runFeatureAction(comb, 'edit');
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(2);
    expect(useCombineStore.getState().active).toBe(true);
    expect(useCombineStore.getState().editingId).toBe('feat_comb');
    expect(useCombineStore.getState().pick).toBe('tool');
    expect(useCombineStore.getState().operation).toBe('join');
    expect(useCombineStore.getState().targetBodies).toEqual(['body_a']);
    expect(useCombineStore.getState().toolBodies).toEqual(['body_b']);
    expect(useCombineStore.getState().keepTools).toBe(false);

    // Modify params and commit -> updates existing feature in place and returns playhead to tip
    useCombineStore.getState().setOperation('intersect');
    useCombineStore.getState().setKeepTools(true);
    useCombineStore.getState().commit();

    const tip = useDocumentStore.getState().document;
    expect(tip.rollbackIndex).toBeNull();
    expect(tip.features.map((f) => f.id)).toEqual(['feat_a', 'feat_b', 'feat_comb', 'feat_later']);
    expect(tip.features[2].params).toEqual({
      operation: 'intersect',
      targetBodies: ['body_a'],
      toolBodies: ['body_b'],
      keepTools: true,
    });

    // Edit again and cancel -> restores playhead to tip without modifying feature
    runFeatureAction(tip.features[2], 'edit');
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(2);
    useCombineStore.getState().setOperation('cut');
    useCombineStore.getState().close();
    const afterCancel = useDocumentStore.getState().document;
    expect(afterCancel.rollbackIndex).toBeNull();
    expect(afterCancel.features[2].params.operation).toBe('intersect');

    // Timeline highlight lights surviving target body and its lumps
    const tool = toolForFeature('solid.combine');
    expect(tool?.highlight).toBeTypeOf('function');
    const solids = [
      { bodyId: 'body_a', faces: [{ faceName: 'fa_1' }], edges: [{ edgeName: 'ea_1' }] },
      { bodyId: 'body_a#2', faces: [{ faceName: 'fa_2' }], edges: [{ edgeName: 'ea_2' }] },
      { bodyId: 'body_b', faces: [{ faceName: 'fb_1' }], edges: [{ edgeName: 'eb_1' }] },
    ];
    expect(tool!.highlight!(tip.features[2], solids)).toEqual({
      faces: ['fa_1', 'fa_2'],
      edges: ['ea_1', 'ea_2'],
    });
    expect(highlightBody('body_b', solids).faces).toEqual(['fb_1']);

    // Backward compatibility: legacy saved feature with targetBodyIds array still highlights & edits with 1 target enforced
    const legacyComb: FeatureNode = {
      id: 'feat_legacy',
      type: 'solid.combine',
      typeVersion: 1,
      name: 'Combine Legacy',
      suppressed: false,
      params: {
        operation: 'join',
        targetBodyIds: ['body_a', 'body_c'],
        toolBodies: ['body_b'],
        keepTools: false,
      },
      refs: {},
    };
    expect(tool!.highlight!(legacyComb, solids)).toEqual({
      faces: ['fa_1', 'fa_2'],
      edges: ['ea_1', 'ea_2'],
    });
    useDocumentStore.setState({
      document: {
        ...createNewDocument('LegacyCombine'),
        features: [
          makeBoxFeature('feat_a', 'body_a'),
          makeBoxFeature('feat_b', 'body_b'),
          legacyComb,
        ],
      },
    });
    runFeatureAction(legacyComb, 'edit');
    expect(useCombineStore.getState().targetBodies).toEqual(['body_a']);
    expect(useCombineStore.getState().pick).toBe('tool');
    useCombineStore.getState().close();
  });

  it('picks and hovers bodies via combineGesture against pre-combine pick meshes', () => {
    const tool = toolForFeature('solid.combine')!;
    const gesture = tool.gesture!;
    expect(gesture).toBeDefined();

    const pickGroup = new THREE.Group();
    const geomA = new THREE.BoxGeometry(10, 10, 10);
    const meshA = new THREE.Mesh(geomA, new THREE.MeshBasicMaterial());
    meshA.userData = { bodyId: 'body_a' };
    meshA.updateMatrixWorld();

    const geomB = new THREE.BoxGeometry(10, 10, 10);
    const meshB = new THREE.Mesh(geomB, new THREE.MeshBasicMaterial());
    meshB.position.set(20, 0, 0);
    meshB.userData = { bodyId: 'body_b' };
    meshB.updateMatrixWorld();

    const geomC = new THREE.BoxGeometry(10, 10, 10);
    const meshC = new THREE.Mesh(geomC, new THREE.MeshBasicMaterial());
    meshC.position.set(-20, 0, 0);
    meshC.userData = { bodyId: 'body_c' };
    meshC.updateMatrixWorld();

    pickGroup.add(meshA, meshB, meshC);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 0, 50);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    let cursor = '';
    const makeHost = (targetX: number): ToolGestureHost => {
      const raycaster = new THREE.Raycaster(
        new THREE.Vector3(targetX, 0, 50),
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
        combinePickGroup: pickGroup,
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

    useCombineStore.getState().open();

    // Hover body A
    expect(gesture.claimPointerMove!(ptr, makeHost(0))).toBe(true);
    expect(useCombineStore.getState().hoveredBodyId).toBe('body_a');
    expect(cursor).toBe('pointer');

    // Click body A -> sets single target and auto-advances to Tool step
    expect(gesture.claimPointerDown!(ptr, makeHost(0))).toBe(true);
    expect(useCombineStore.getState().targetBodies).toEqual(['body_a']);
    expect(useCombineStore.getState().pick).toBe('tool');

    // Clicking body B immediately (without manual step switch) adds to toolBodies
    expect(gesture.claimPointerDown!(ptr, makeHost(20))).toBe(true);
    expect(useCombineStore.getState().toolBodies).toEqual(['body_b']);

    // Clicking target body A again while in Tools does not add it as a tool
    expect(gesture.claimPointerDown!(ptr, makeHost(0))).toBe(true);
    expect(useCombineStore.getState().toolBodies).toEqual(['body_b']);
    expect(useCombineStore.getState().error).toMatch(/target/i);

    // Switch back to Target and click body C -> replaces target and auto-advances back to Tools
    useCombineStore.getState().setPick('target');
    expect(gesture.claimPointerDown!(ptr, makeHost(-20))).toBe(true);
    expect(useCombineStore.getState().targetBodies).toEqual(['body_c']);
    expect(useCombineStore.getState().toolBodies).toEqual(['body_b']);
    expect(useCombineStore.getState().pick).toBe('tool');

    // Click empty space -> fallbackPointerDown claims without clearing selections
    expect(gesture.claimPointerDown!(ptr, makeHost(100))).toBe(false);
    expect(gesture.fallbackPointerDown!(ptr, makeHost(100))).toBe(true);
    expect(useCombineStore.getState().targetBodies).toEqual(['body_c']);
    expect(useCombineStore.getState().toolBodies).toEqual(['body_b']);

    geomA.dispose();
    geomB.dispose();
    geomC.dispose();
    (meshA.material as THREE.Material).dispose();
    (meshB.material as THREE.Material).dispose();
    (meshC.material as THREE.Material).dispose();
  });
});
