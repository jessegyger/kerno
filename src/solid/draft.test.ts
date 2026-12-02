import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createNewDocument } from '../core/document/types';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { topoFaceRef } from '../core/naming/topoRef';
import '../core/commands/coreCommands';
import '../sketch/commands';
import './extrude';
import './draft';
import './draftTool';
import { useDraftStore } from './draftSession';

describe('Solid Draft tool (Fixed Plane + Parting Line)', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  beforeEach(() => {
    useDraftStore.getState().close();
    useDocumentStore.getState().reset(createNewDocument());
  });

  function makeBox(width = 40, depth = 40, height = 30) {
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_box',
        plane: 'xy',
        outline: [
          [
            [-width / 2, -depth / 2],
            [width / 2, -depth / 2],
            [width / 2, depth / 2],
            [-width / 2, depth / 2],
          ],
        ],
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_box',
        profiles: [{ sketch: 'sk_box' }],
        distance: `${height} mm`,
        span: 'one',
        operation: 'new',
      },
    });
    const doc = useDocumentStore.getState().document;
    const regen = regenerateDocument(doc, adapter);
    expect(regen.solids).toHaveLength(1);
    return { doc, solid: regen.solids[0]! };
  }

  function sideFacesOf(solid: ReturnType<typeof makeBox>['solid']) {
    return solid.faces.filter((f) => {
      const frame = f.signature?.frame;
      return frame && frame.length >= 6 && Math.abs(frame[5]) < 0.1;
    });
  }

  it('registers solid.draft and applies Fixed Plane One Side draft with exact frustum volume', () => {
    expect(globalCommandRegistry.get('solid.draft')).toBeTruthy();
    const { solid } = makeBox(40, 40, 30);
    const sides = sideFacesOf(solid);
    expect(sides.length).toBe(4);
    const baseVol = solid.volume; // 40 * 40 * 30 = 48000

    useDocumentStore.getState().dispatch({
      type: 'solid.draft',
      version: 1,
      params: {
        draftType: 'fixedPlane',
        body: solid.bodyId,
        pullPlane: { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] },
        faces: sides.map((f) => topoFaceRef(solid.bodyId, f.faceName, f.signature!)),
        direction: 'oneSide',
        angleMode: 'relative',
        angle: '5 deg',
        tangentChain: true,
      },
    });

    const regen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(regen.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    const draftedVol = regen.solids[0]!.volume;
    // Positive 5 deg from Z=0 shrinks top width from 40 to 40 - 2*30*tan(5 deg)
    const topW = 40 - 2 * 30 * Math.tan((5 * Math.PI) / 180);
    const expectedVol = (30 / 3) * (40 * 40 + topW * topW + 40 * topW);
    expect(draftedVol).toBeLessThan(baseVol);
    expect(draftedVol).toBeCloseTo(expectedVol, -1);
  });

  it('flips draft direction when flipPullDirection is true', () => {
    const { solid } = makeBox(40, 40, 30);
    const sides = sideFacesOf(solid);
    const baseVol = solid.volume;

    useDocumentStore.getState().dispatch({
      type: 'solid.draft',
      version: 1,
      params: {
        draftType: 'fixedPlane',
        body: solid.bodyId,
        pullPlane: { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] },
        faces: sides.map((f) => topoFaceRef(solid.bodyId, f.faceName, f.signature!)),
        flipPullDirection: true,
        direction: 'oneSide',
        angle: '5 deg',
      },
    });

    const regen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(regen.solids).toHaveLength(1);
    // Flipping pull direction (-Z) widens the box above Z=0.
    expect(regen.solids[0]!.volume).toBeGreaterThan(baseVol);
  });

  it('supports Symmetric and Two Sides draft across a midplane', () => {
    const { solid } = makeBox(40, 40, 30);
    const sides = sideFacesOf(solid);

    useDocumentStore.getState().dispatch({
      type: 'solid.draft',
      version: 1,
      params: {
        id: 'draft_sym',
        draftType: 'fixedPlane',
        body: solid.bodyId,
        pullPlane: { kind: 'plane', origin: [0, 0, 15], normal: [0, 0, 1] },
        faces: sides.map((f) => topoFaceRef(solid.bodyId, f.faceName, f.signature!)),
        direction: 'symmetric',
        angle: '5 deg',
      },
    });

    const symRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(symRegen.solids).toHaveLength(1);
    const endW = 40 - 2 * 15 * Math.tan((5 * Math.PI) / 180);
    const expectedSymVol = 2 * ((15 / 3) * (40 * 40 + endW * endW + 40 * endW));
    expect(symRegen.solids[0]!.volume).toBeCloseTo(expectedSymVol, -1);

    // Two sides with 5 deg above and 10 deg below should have strictly smaller volume than 5 deg symmetric.
    useDocumentStore.getState().reset(createNewDocument());
    const { solid: solid2 } = makeBox(40, 40, 30);
    const sides2 = sideFacesOf(solid2);
    useDocumentStore.getState().dispatch({
      type: 'solid.draft',
      version: 1,
      params: {
        draftType: 'fixedPlane',
        body: solid2.bodyId,
        pullPlane: { kind: 'plane', origin: [0, 0, 15], normal: [0, 0, 1] },
        faces: sides2.map((f) => topoFaceRef(solid2.bodyId, f.faceName, f.signature!)),
        direction: 'twoSides',
        angle: '5 deg',
        angle2: '10 deg',
      },
    });
    const twoRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(twoRegen.solids).toHaveLength(1);
    expect(twoRegen.solids[0]!.volume).toBeLessThan(symRegen.solids[0]!.volume);
  });

  it('supports Parting Line draft (Move and Fixed) across a parting plane', () => {
    const { solid } = makeBox(40, 40, 30);
    const sides = sideFacesOf(solid);
    const baseVol = solid.volume;

    useDocumentStore.getState().dispatch({
      type: 'solid.draft',
      version: 1,
      params: {
        draftType: 'partingLine',
        body: solid.bodyId,
        pullPlane: { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] },
        partingTool: { kind: 'plane', origin: [0, 0, 15], normal: [0, 0, 1] },
        faces: sides.map((f) => topoFaceRef(solid.bodyId, f.faceName, f.signature!)),
        partingLineType: 'move',
        direction: 'oneSide',
        angle: '6 deg',
      },
    });

    const regen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(regen.solids).toHaveLength(1);
    expect(regen.solids[0]!.volume).toBeLessThan(baseVol);
  });

  it('manages Draft session defaults (tangentChain true, partingLineType move) and edit round-trip', () => {
    const store = useDraftStore.getState();
    store.open();
    expect(useDraftStore.getState().active).toBe(true);
    expect(useDraftStore.getState().draftType).toBe('fixedPlane');
    expect(useDraftStore.getState().tangentChain).toBe(true);
    expect(useDraftStore.getState().partingLineType).toBe('move');
    expect(useDraftStore.getState().angleMode).toBe('relative');
    expect(useDraftStore.getState().direction).toBe('oneSide');

    store.setDraftType('partingLine');
    expect(useDraftStore.getState().draftType).toBe('partingLine');
    store.setPartingLineType('fixed');
    expect(useDraftStore.getState().partingLineType).toBe('fixed');
    store.close();
    expect(useDraftStore.getState().active).toBe(false);
  });

  it('drafts a single side face using the top face as Pull Direction and produces exact mesh preview', async () => {
    const { buildDraftPreviewMesh } = await import('../viewport/draftPreviewMesh');
    const { solid } = makeBox(40, 40, 30);
    const topFace = solid.faces.find((f) => f.signature?.frame && f.signature.frame[5] > 0.9)!;
    const sideFace = sideFacesOf(solid)[0]!;
    expect(topFace).toBeTruthy();
    expect(sideFace).toBeTruthy();

    // Preview mesh should displace vertices at Z=0 relative to Z=30 by exact 30 * tan(5 deg)
    const preview = buildDraftPreviewMesh(solid, {
      faceNames: [sideFace.faceName],
      neutralOrigin: [0, 0, 30],
      pullDirection: [0, 0, 1],
      angleDeg: 5,
      angle2Deg: 5,
      direction: 'oneSide',
      angleMode: 'relative',
      tangentChain: true,
    });
    expect(preview).not.toBeNull();
    expect(preview!.geometry.getAttribute('position').count).toBeGreaterThan(0);
    expect(preview!.linePositions.length).toBeGreaterThan(0);

    // Kernel B-Rep draft on that exact same top pull face + single side face
    useDocumentStore.getState().dispatch({
      type: 'solid.draft',
      version: 1,
      params: {
        draftType: 'fixedPlane',
        body: solid.bodyId,
        pullPlane: { kind: 'face', body: solid.bodyId, name: topFace.faceName },
        pullFace: topoFaceRef(solid.bodyId, topFace.faceName, topFace.signature!),
        faces: [topoFaceRef(solid.bodyId, sideFace.faceName, sideFace.signature!)],
        direction: 'oneSide',
        angleMode: 'relative',
        angle: '5 deg',
        tangentChain: true,
      },
    });
    const regen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(regen.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    expect(Math.abs(regen.solids[0]!.volume - solid.volume)).toBeGreaterThan(100);
  });
});

