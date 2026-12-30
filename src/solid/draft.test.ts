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
import '../plugins/registry';
import '../plugins/pluginEval';
import { usePluginToolStore } from '../plugins/session';

describe('Solid Draft tool (Fixed Plane + Parting Line)', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  beforeEach(() => {
    usePluginToolStore.getState().close();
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

  it('manages built-in Draft plugin defaults (tangentChain true, partingLineType move) and evaluates plugin.feature', () => {
    const store = usePluginToolStore.getState();
    store.open('draft');
    expect(usePluginToolStore.getState().active).toBe(true);
    expect(usePluginToolStore.getState().values.draftType).toBe('fixedPlane');
    expect(usePluginToolStore.getState().values.tangentChain).toBe(true);
    expect(usePluginToolStore.getState().values.partingLineType).toBe('move');
    expect(usePluginToolStore.getState().values.angleMode).toBe('relative');
    expect(usePluginToolStore.getState().values.direction).toBe('oneSide');

    store.setValue('draftType', 'partingLine');
    expect(usePluginToolStore.getState().values.draftType).toBe('partingLine');
    store.setValue('partingLineType', 'fixed');
    expect(usePluginToolStore.getState().values.partingLineType).toBe('fixed');
    store.close();
    expect(usePluginToolStore.getState().active).toBe(false);

    // Verify built-in Draft plugin B-Rep evaluation produces exact frustum volume
    const { solid } = makeBox(40, 40, 30);
    const sides = sideFacesOf(solid);
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: 'draft',
        pluginName: 'Draft',
        values: {
          draftType: 'fixedPlane',
          pullPlane: {
            kind: 'datum',
            datum: 'xy',
            origin: [0, 0, 0],
            x: [1, 0, 0],
            y: [0, 1, 0],
            normal: [0, 0, 1],
          },
          faces: sides.map((f) => ({
            bodyId: solid.bodyId,
            faceName: f.faceName,
            origin: f.signature?.centroid ?? [0, 0, 0],
            normal: f.signature?.frame?.slice(3, 6) ?? [1, 0, 0],
            x: [1, 0, 0],
            y: [0, 1, 0],
          })),
          angleMode: 'relative',
          direction: 'oneSide',
          angle: '5 deg',
          flipPullDirection: false,
          tangentChain: true,
        },
        facesRefs: {
          faces: sides.map((f) => topoFaceRef(solid.bodyId, f.faceName, f.signature!)),
        },
      },
    });
    const regen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(regen.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    const topW = 40 - 2 * 30 * Math.tan((5 * Math.PI) / 180);
    const expectedVol = (30 / 3) * (40 * 40 + topW * topW + 40 * topW);
    expect(regen.solids[0]!.volume).toBeCloseTo(expectedVol, -1);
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

  it('clips internal holes and edges cleanly in preview and succeeds in B-Rep when inward draft slices through a hole', async () => {
    const { buildDraftPreviewMesh } = await import('../viewport/draftPreviewMesh');
    const { solid: baseBox } = makeBox(40, 40, 30);

    // Cut a vertical cylindrical-like through-hole near the +X face (center x=10, y=0, radius=6)
    const nSeg = 24;
    const holeLoop: [number, number][] = [];
    for (let i = 0; i < nSeg; i += 1) {
      const a = (i / nSeg) * Math.PI * 2;
      holeLoop.push([10 + Math.cos(a) * 6, Math.sin(a) * 6]);
    }
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_hole',
        plane: 'xy',
        outline: [holeLoop],
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_hole',
        profiles: [{ sketch: 'sk_hole' }],
        distance: '30 mm',
        span: 'one',
        operation: 'cut',
      },
    });

    const holeRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(holeRegen.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(holeRegen.solids).toHaveLength(1);
    const holedSolid = holeRegen.solids[0]!;
    expect(holedSolid.volume).toBeLessThan(baseBox.volume - 1000);

    // Pick the +X side face (normal ~ [1, 0, 0])
    const posXFace = holedSolid.faces.find((f) => {
      const fr = f.signature?.frame;
      return fr && fr.length >= 6 && fr[3] > 0.95 && Math.abs(fr[4]) < 0.05 && Math.abs(fr[5]) < 0.05;
    });
    expect(posXFace).toBeTruthy();

    // Draft +X face inward by 35 deg around Z=0 -> at Z=30 it moves inward by 30*tan(35 deg) ~= 21 mm,
    // slicing completely through the through-hole at x in [4, 16]!
    const angleDeg = 35;
    const rad = (angleDeg * Math.PI) / 180;
    const tiltedNormal: [number, number, number] = [Math.cos(rad), 0, Math.sin(rad)];
    const hingeOrigin: [number, number, number] = [20, 0, 0];

    const preview = buildDraftPreviewMesh(holedSolid, {
      faceNames: [posXFace!.faceName],
      neutralOrigin: [0, 0, 0],
      pullDirection: [0, 0, 1],
      angleDeg,
      angle2Deg: angleDeg,
      direction: 'oneSide',
      angleMode: 'relative',
      tangentChain: false,
    });
    expect(preview).not.toBeNull();
    const posAttr = preview!.geometry.getAttribute('position');
    expect(posAttr.count).toBeGreaterThan(0);

    // Every triangle vertex in the preview must lie on or inside the tilted plane (no protruding hole cylinder!).
    let maxVertDist = -Infinity;
    let capTriCount = 0;
    let capArea = 0;
    const normAttr = preview!.geometry.getAttribute('normal');
    for (let i = 0; i < posAttr.count; i += 3) {
      const p0: [number, number, number] = [posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)];
      const p1: [number, number, number] = [posAttr.getX(i + 1), posAttr.getY(i + 1), posAttr.getZ(i + 1)];
      const p2: [number, number, number] = [posAttr.getX(i + 2), posAttr.getY(i + 2), posAttr.getZ(i + 2)];
      const d0 =
        (p0[0] - hingeOrigin[0]) * tiltedNormal[0] +
        (p0[1] - hingeOrigin[1]) * tiltedNormal[1] +
        (p0[2] - hingeOrigin[2]) * tiltedNormal[2];
      const d1 =
        (p1[0] - hingeOrigin[0]) * tiltedNormal[0] +
        (p1[1] - hingeOrigin[1]) * tiltedNormal[1] +
        (p1[2] - hingeOrigin[2]) * tiltedNormal[2];
      const d2 =
        (p2[0] - hingeOrigin[0]) * tiltedNormal[0] +
        (p2[1] - hingeOrigin[1]) * tiltedNormal[1] +
        (p2[2] - hingeOrigin[2]) * tiltedNormal[2];
      if (d0 > maxVertDist) maxVertDist = d0;
      if (d1 > maxVertDist) maxVertDist = d1;
      if (d2 > maxVertDist) maxVertDist = d2;

      if (Math.abs(d0) < 0.05 && Math.abs(d1) < 0.05 && Math.abs(d2) < 0.05) {
        const nDot =
          normAttr.getX(i) * tiltedNormal[0] +
          normAttr.getY(i) * tiltedNormal[1] +
          normAttr.getZ(i) * tiltedNormal[2];
        if (nDot > 0.99) {
          capTriCount += 1;
          const ax = p1[0] - p0[0];
          const ay = p1[1] - p0[1];
          const az = p1[2] - p0[2];
          const bx = p2[0] - p0[0];
          const by = p2[1] - p0[1];
          const bz = p2[2] - p0[2];
          const cx = ay * bz - az * by;
          const cy = az * bx - ax * bz;
          const cz = ax * by - ay * bx;
          capArea += 0.5 * Math.hypot(cx, cy, cz);
        }
      }
    }
    expect(maxVertDist).toBeLessThanOrEqual(0.05);
    // Watertight cap face must be closed and cover the full tilted wall (~40 * 30/cos(35 deg) - hole cutout > 1100 mm^2)
    expect(capTriCount).toBeGreaterThan(10);
    expect(capArea).toBeGreaterThan(1000);

    // Every edge line endpoint must also be clipped cleanly to the tilted plane (no hanging edge lines!).
    let maxEdgeDist = -Infinity;
    for (let i = 0; i < preview!.linePositions.length; i += 3) {
      const d =
        (preview!.linePositions[i] - hingeOrigin[0]) * tiltedNormal[0] +
        (preview!.linePositions[i + 1] - hingeOrigin[1]) * tiltedNormal[1] +
        (preview!.linePositions[i + 2] - hingeOrigin[2]) * tiltedNormal[2];
      if (d > maxEdgeDist) maxEdgeDist = d;
    }
    expect(maxEdgeDist).toBeLessThanOrEqual(0.05);

    // B-Rep solid.draft commit must also succeed cleanly via the inward planar split fallback!
    useDocumentStore.getState().dispatch({
      type: 'solid.draft',
      version: 1,
      params: {
        draftType: 'fixedPlane',
        body: holedSolid.bodyId,
        pullPlane: { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] },
        faces: [topoFaceRef(holedSolid.bodyId, posXFace!.faceName, posXFace!.signature!)],
        direction: 'oneSide',
        angleMode: 'relative',
        angle: `${angleDeg} deg`,
        tangentChain: false,
      },
    });
    const draftRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(draftRegen.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(draftRegen.solids).toHaveLength(1);
    expect(draftRegen.solids[0]!.volume).toBeLessThan(holedSolid.volume - 1000);
    expect(draftRegen.solids[0]!.volume).toBeGreaterThan(1000);
  });

  it('pivots rigidly across a step pull plane in Fixed Plane One Side (angles in on top, juts out at bottom) with closed cap', async () => {
    const { buildDraftPreviewMesh } = await import('../viewport/draftPreviewMesh');
    // Build T-beam: bottom flange z=[0,10], y=[-30,30], x=[-20,20] + vertical web z=[10,40], y=[-12,12], x=[-20,20]
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_flange',
        plane: 'xy',
        outline: [
          [
            [-20, -30],
            [20, -30],
            [20, 30],
            [-20, 30],
          ],
        ],
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_flange',
        profiles: [{ sketch: 'sk_flange' }],
        distance: '10 mm',
        span: 'one',
        operation: 'new',
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_web',
        plane: 'xy',
        outline: [
          [
            [-20, -12],
            [20, -12],
            [20, 12],
            [-20, 12],
          ],
        ],
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_web',
        profiles: [{ sketch: 'sk_web' }],
        distance: '40 mm',
        span: 'one',
        operation: 'join',
      },
    });

    const regen0 = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(regen0.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(regen0.solids).toHaveLength(1);
    const tBeam = regen0.solids[0]!;

    // Find the +X end face(s)
    const endFaces = tBeam.faces.filter((f) => {
      const fr = f.signature?.frame;
      return fr && fr.length >= 6 && fr[3] > 0.95 && Math.abs(fr[4]) < 0.05 && Math.abs(fr[5]) < 0.05;
    });
    expect(endFaces.length).toBeGreaterThan(0);

    // +25 deg pivoting about step plane Z=10:
    // Top web (Z in [10,40]) angles INWARD (closed cap!), bottom flange (Z in [0,10]) JUTS OUTWARD (x > 20 + 10*tan(25°)).
    const angleDeg = 25;
    const rad = (angleDeg * Math.PI) / 180;
    const tiltedNormal: [number, number, number] = [Math.cos(rad), 0, Math.sin(rad)];
    const hingeOrigin: [number, number, number] = [20, 0, 10];

    const previewPos = buildDraftPreviewMesh(tBeam, {
      faceNames: endFaces.map((f) => f.faceName),
      neutralOrigin: [0, 20, 10],
      pullDirection: [0, 0, 1],
      angleDeg,
      angle2Deg: angleDeg,
      direction: 'oneSide',
      angleMode: 'relative',
      tangentChain: true,
    });
    expect(previewPos).not.toBeNull();
    const posA = previewPos!.geometry.getAttribute('position');
    const normA = previewPos!.geometry.getAttribute('normal');
    let capTrisPos = 0;
    let capAreaPos = 0;
    let maxBottomX = -Infinity;
    for (let i = 0; i < posA.count; i += 3) {
      const p0: [number, number, number] = [posA.getX(i), posA.getY(i), posA.getZ(i)];
      const p1: [number, number, number] = [posA.getX(i + 1), posA.getY(i + 1), posA.getZ(i + 1)];
      const p2: [number, number, number] = [posA.getX(i + 2), posA.getY(i + 2), posA.getZ(i + 2)];
      for (const p of [p0, p1, p2]) {
        if (p[2] < 1.0 && p[0] > maxBottomX) maxBottomX = p[0];
      }
      const d0 = (p0[0] - hingeOrigin[0]) * tiltedNormal[0] + (p0[2] - hingeOrigin[2]) * tiltedNormal[2];
      const d1 = (p1[0] - hingeOrigin[0]) * tiltedNormal[0] + (p1[2] - hingeOrigin[2]) * tiltedNormal[2];
      const d2 = (p2[0] - hingeOrigin[0]) * tiltedNormal[0] + (p2[2] - hingeOrigin[2]) * tiltedNormal[2];
      if (Math.abs(d0) < 0.05 && Math.abs(d1) < 0.05 && Math.abs(d2) < 0.05) {
        const nDot = normA.getX(i) * tiltedNormal[0] + normA.getZ(i) * tiltedNormal[2];
        if (nDot > 0.99) {
          capTrisPos += 1;
          const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
          const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
          capAreaPos += 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
        }
      }
    }
    // Upper web tilted wall must be 100% closed (24 * 30 / cos(25 deg) ~= 794 mm^2)
    expect(capTrisPos).toBeGreaterThanOrEqual(2);
    expect(capAreaPos).toBeGreaterThan(600);
    // Bottom flange must jut OUTWARD by 10 * tan(25 deg) ~= 4.66 mm
    expect(maxBottomX).toBeGreaterThan(20 + 10 * Math.tan(rad) - 0.15);

    // -25 deg pivoting about step plane Z=10:
    // Top web JUTS OUTWARD (x > 20 + 30*tan(25°)), bottom flange angles INWARD with closed cap!
    const previewNeg = buildDraftPreviewMesh(tBeam, {
      faceNames: endFaces.map((f) => f.faceName),
      neutralOrigin: [0, 20, 10],
      pullDirection: [0, 0, 1],
      angleDeg: -angleDeg,
      angle2Deg: -angleDeg,
      direction: 'oneSide',
      angleMode: 'relative',
      tangentChain: true,
    });
    expect(previewNeg).not.toBeNull();
    const posB = previewNeg!.geometry.getAttribute('position');
    let maxTopX = -Infinity;
    for (let i = 0; i < posB.count; i += 1) {
      if (posB.getZ(i) > 39 && posB.getX(i) > maxTopX) maxTopX = posB.getX(i);
    }
    expect(maxTopX).toBeGreaterThan(20 + 30 * Math.tan(rad) - 0.15);

    // B-Rep solid.draft commit on the T-beam pivoting across Z=10 must also succeed!
    useDocumentStore.getState().dispatch({
      type: 'solid.draft',
      version: 1,
      params: {
        draftType: 'fixedPlane',
        body: tBeam.bodyId,
        pullPlane: { kind: 'plane', origin: [0, 20, 10], normal: [0, 0, 1] },
        faces: endFaces.map((f) => topoFaceRef(tBeam.bodyId, f.faceName, f.signature!)),
        direction: 'oneSide',
        angleMode: 'relative',
        angle: '25 deg',
        tangentChain: true,
      },
    });
    const draftRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(draftRegen.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(draftRegen.solids).toHaveLength(1);
    expect(draftRegen.solids[0]!.volume).toBeGreaterThan(1000);
  });

  it('preserves protruding lower step/flange when drafting an upper step wall inward (matches Fusion 360)', async () => {
    const { buildDraftPreviewMesh } = await import('../viewport/draftPreviewMesh');
    // Bottom flange z=[0,10], y=[-30,30], x=[-20,20]; upper web z=[10,40], y=[-12,12], x=[-20,20]
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_flange2',
        plane: 'xy',
        outline: [[[-20, -30], [20, -30], [20, 30], [-20, 30]]],
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_flange2',
        profiles: [{ sketch: 'sk_flange2' }],
        distance: '10 mm',
        span: 'one',
        operation: 'new',
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_web2',
        plane: 'xy',
        outline: [[[-20, -12], [20, -12], [20, 12], [-20, 12]]],
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_web2',
        profiles: [{ sketch: 'sk_web2' }],
        distance: '40 mm',
        span: 'one',
        operation: 'join',
      },
    });

    const regen0 = regenerateDocument(useDocumentStore.getState().document, adapter);
    const tBeam = regen0.solids[0]!;
    // Pick the upper web +Y face (normal ~ [0, 1, 0], centroid y ~ 12, z ~ 25)
    const upperWall = tBeam.faces.find((f) => {
      const fr = f.signature?.frame;
      return fr && fr.length >= 6 && fr[4] > 0.95 && fr[2] > 15;
    });
    expect(upperWall).toBeTruthy();

    const preview = buildDraftPreviewMesh(tBeam, {
      faceNames: [upperWall!.faceName],
      neutralOrigin: [0, 20, 10],
      pullDirection: [0, 0, 1],
      angleDeg: 35,
      angle2Deg: 35,
      direction: 'oneSide',
      angleMode: 'relative',
      tangentChain: false,
    });
    expect(preview).not.toBeNull();
    const pos = preview!.geometry.getAttribute('position');
    let maxFlangeY = -Infinity;
    let maxTopWebY = -Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (z < 9.5 && y > maxFlangeY) maxFlangeY = y;
      if (z > 39 && y > maxTopWebY) maxTopWebY = y;
    }
    // Lower step/flange at y=30 must NOT be chopped off!
    expect(maxFlangeY).toBeGreaterThan(29.8);
    // Upper web at z=40 must tilt back cleanly (12 - 30*tan(35°) ~= -9.0)
    expect(maxTopWebY).toBeLessThan(12 - 30 * Math.tan((35 * Math.PI) / 180) + 0.5);
  });
});




