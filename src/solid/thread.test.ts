import { beforeAll, describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { toolFamily, toolForFeature } from '../sketch/registry';
import '../core/commands/coreCommands';
import '../kernel/features';
import './threadTool';
import { documentWithRealizedThreads } from './thread';
import { combinePreviewDocument } from './combinePreview';
import { resolveCutBodyHolePicks, threadViewportPreviewSpecs } from './threadSession';
import { threadSizeSpec } from './threadPresets';

function cylinderDoc(): DocumentModel {
  const cmd = globalCommandRegistry.get('solid.cylinder')!;
  return cmd.execute(createNewDocument(), {
    id: 'cyl',
    diameter: '12 mm',
    height: '20 mm',
    center: [0, 0, 0],
    plane: {
      kind: 'datum',
      datum: 'xy',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    },
    operation: 'new_body',
  });
}

function solidZBounds(solid: ReturnType<typeof regenerateDocument>['solids'][number]): [number, number] {
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const f of solid.faces) {
    const pos = f.positions;
    for (let i = 2; i < pos.length; i += 3) {
      if (pos[i] < zMin) zMin = pos[i];
      if (pos[i] > zMax) zMax = pos[i];
    }
  }
  return [zMin, zMax];
}

function sideFaceRef(probed: ReturnType<typeof regenerateDocument>) {
  const solid = probed.solids[0];
  const side =
    [...solid.nameTable.faces.entries()].find(([, entry]) => entry.signature.geomType === 'cylinder') ??
    [...solid.nameTable.faces.entries()].find(([name]) => name.includes('side') || name.includes('cyl'));
  expect(side, 'expected a cylindrical side face').toBeTruthy();
  const [name, entry] = side!;
  return {
    kind: 'topo' as const,
    body: solid.bodyId,
    name,
    signature: entry.signature,
    policy: 'best' as const,
  };
}

describe('thread command, tool, deferred vs modeled, export realize', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('registers solid.thread and Solid tool with edit and highlight', () => {
    const cmd = globalCommandRegistry.get('solid.thread');
    expect(cmd).toBeDefined();
    const tool = toolForFeature('solid.thread');
    expect(tool).toBeDefined();
    expect(tool!.id).toBe('thread');
    expect(tool!.section).toBe('Solid');
    expect(toolFamily(tool!)).toBe('solid');
    expect(typeof tool!.edit).toBe('function');
    expect(typeof tool!.highlight).toBe('function');
  });

  it('curates metric and print sizes with positive pitch', () => {
    expect(threadSizeSpec('metric', 'M6')?.pitch).toBe(1);
    expect(threadSizeSpec('print', 'P8')?.pitch).toBe(2.5);
    expect(threadSizeSpec('unc', '1/4-20')?.majorDiameter).toBeCloseTo(6.35, 3);
  });

  it('deferred thread leaves volume unchanged and reports ok', () => {
    const probed = regenerateDocument(cylinderDoc(), adapter);
    const face = sideFaceRef(probed);
    const cmd = globalCommandRegistry.get('solid.thread')!;
    const doc = cmd.execute(cylinderDoc(), {
      id: 'feat_thread_deferred',
      series: 'metric',
      size: 'M6',
      side: 'external',
      modeled: false,
      body: face.body,
      face,
    });
    const regen = regenerateDocument(doc, adapter);
    const report = regen.features.find((f) => f.id === 'feat_thread_deferred');
    expect(report?.status).toBe('ok');
    expect(report?.statusMessage).toMatch(/deferred/i);
    expect(regen.solids[0].volume).toBeCloseTo(probed.solids[0].volume, 3);
  });

  it('documentWithRealizedThreads forces modeled only on deferred threads', () => {
    const face = {
      kind: 'topo' as const,
      body: 'body_1',
      name: 'cyl/side',
      signature: {
        entity: 'face' as const,
        geomType: 'cylinder' as const,
        frame: [0, 0, 0],
        centroid: [0, 0, 0] as [number, number, number],
        size: 1,
        bbox: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number],
        neighborNames: [] as string[],
      },
      policy: 'best' as const,
    };
    const doc: DocumentModel = {
      ...createNewDocument(),
      features: [
        {
          id: 'a',
          type: 'solid.thread',
          typeVersion: 1,
          name: 'Thread 1',
          suppressed: false,
          params: { series: 'metric', size: 'M6', side: 'external', modeled: false, body: 'body_1' },
          refs: { face },
          status: 'ok',
        },
        {
          id: 'b',
          type: 'solid.thread',
          typeVersion: 1,
          name: 'Thread 2',
          suppressed: false,
          params: { series: 'print', size: 'P8', side: 'external', modeled: true, body: 'body_1' },
          refs: { face },
          status: 'ok',
        },
        {
          id: 'c',
          type: 'solid.box',
          typeVersion: 1,
          name: 'Box',
          suppressed: false,
          params: { width: '10mm', depth: '10mm', height: '10mm' },
          refs: {},
          status: 'ok',
        },
      ],
    };
    const realized = documentWithRealizedThreads(doc);
    expect(realized).not.toBe(doc);
    const t1 = realized.features.find((f) => f.id === 'a')!;
    const t2 = realized.features.find((f) => f.id === 'b')!;
    const boxIdx = realized.features.findIndex((f) => f.type === 'solid.box');
    const t1Idx = realized.features.findIndex((f) => f.id === 'a');
    expect(t1.params.modeled).toBe(true);
    expect(t2.params.modeled).toBe(true);
    // Deferred thread `a` is realized AFTER downstream non-duplicating features so smooth-face edits finish first
    expect(t1Idx).toBeGreaterThan(boxIdx);
    expect(documentWithRealizedThreads(realized)).toBe(realized);
  });

  it('modeled print thread cuts material from a matching cylinder', () => {
    const probed = regenerateDocument(cylinderDoc(), adapter);
    const face = sideFaceRef(probed);
    const cmd = globalCommandRegistry.get('solid.thread')!;
    // Ø12 cylinder ≈ P12 print major; keep length short for turns budget.
    const doc = cmd.execute(cylinderDoc(), {
      id: 'feat_thread_modeled',
      series: 'print',
      size: 'P12',
      side: 'external',
      profile: 'print',
      fit: 'loose',
      modeled: true,
      fullLength: false,
      length: '6mm',
      body: face.body,
      face,
    });
    const regen = regenerateDocument(doc, adapter);
    const report = regen.features.find((f) => f.id === 'feat_thread_modeled');
    expect(report?.status, report?.statusMessage).not.toBe('error');
    expect(regen.solids[0].volume).toBeLessThan(probed.solids[0].volume - 1);
    // Strict end clamping: thread must NEVER stick out past the original cylinder Z bounds [0, 20]
    const [zMinBefore, zMaxBefore] = solidZBounds(probed.solids[0]);
    const [zMinAfter, zMaxAfter] = solidZBounds(regen.solids[0]);
    expect(zMinAfter).toBeGreaterThanOrEqual(zMinBefore - 1e-3);
    expect(zMaxAfter).toBeLessThanOrEqual(zMaxBefore + 1e-3);
  });

  it('cuts a full-length modeled thread on a large Ø114 × 66 mm cylinder (jar lid)', () => {
    // Regression: the groove cutter used to kink into a flat lip exactly on the crest cylinder,
    // leaving a helical edge lying on the host surface. SMLib rejected that cut ("faces on or
    // tangent" / tool taken for outside) on large diameters such as this jar lid.
    const cyl = globalCommandRegistry.get('solid.cylinder')!;
    const bigDoc = () =>
      cyl.execute(createNewDocument(), {
        id: 'cyl',
        diameter: '114.30345 mm',
        height: '66.135 mm',
        center: [0, 0, 0],
        plane: {
          kind: 'datum',
          datum: 'xy',
          origin: [0, 0, 0],
          x: [1, 0, 0],
          y: [0, 1, 0],
          normal: [0, 0, 1],
        },
        operation: 'new_body',
      });
    const probed = regenerateDocument(bigDoc(), adapter);
    const face = sideFaceRef(probed);
    const doc = globalCommandRegistry.get('solid.thread')!.execute(bigDoc(), {
      id: 'feat_thread_big',
      series: 'print',
      size: 'AUTO',
      side: 'external',
      modeled: true,
      body: face.body,
      face,
    });
    const regen = regenerateDocument(doc, adapter);
    const report = regen.features.find((f) => f.id === 'feat_thread_big');
    expect(report?.status, report?.statusMessage).not.toBe('error');
    expect(regen.solids[0].volume).toBeLessThan(probed.solids[0].volume - 100);
  }, 120000);

  it('threads a mating shaft + hole pair simultaneously with interlocking clearance', () => {
    const plane = {
      kind: 'datum' as const,
      datum: 'xy' as const,
      origin: [0, 0, 0] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      y: [0, 1, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    // Body 1: 24×24×12 mm block with a coaxial Ø12 mm hole
    let doc = globalCommandRegistry.get('solid.box')!.execute(createNewDocument(), {
      id: 'nut_block',
      width: '24 mm',
      depth: '24 mm',
      height: '12 mm',
      center: [0, 0, 0],
      plane,
      operation: 'new_body',
    });
    doc = globalCommandRegistry.get('solid.cylinder')!.execute(doc, {
      id: 'nut_hole',
      diameter: '12 mm',
      height: '12 mm',
      center: [0, 0, 0],
      plane,
      operation: 'cut',
    });
    // Body 2: coaxial Ø12 mm shaft sitting right inside the Ø12 mm hole
    doc = globalCommandRegistry.get('solid.cylinder')!.execute(doc, {
      id: 'shaft',
      diameter: '12 mm',
      height: '12 mm',
      center: [0, 0, 0],
      plane,
      operation: 'new_body',
    });

    const probed = regenerateDocument(doc, adapter);
    expect(probed.solids.length).toBe(2);
    const nutSolid = probed.solids[0];
    const shaftSolid = probed.solids[1];
    const shaftFaceEntry = [...shaftSolid.nameTable.faces.entries()].find(
      ([, e]) => e.signature.geomType === 'cylinder',
    )!;
    const nutHoleEntry = [...nutSolid.nameTable.faces.entries()].find(
      ([, e]) => e.signature.geomType === 'cylinder',
    )!;
    expect(shaftFaceEntry).toBeTruthy();
    expect(nutHoleEntry).toBeTruthy();

    const threadedDoc = globalCommandRegistry.get('solid.thread')!.execute(doc, {
      id: 'feat_mating_pair',
      series: 'print',
      size: 'P12',
      side: 'external',
      profile: 'print',
      fit: 'standard',
      modeled: true,
      fullLength: false,
      length: '8 mm',
      leadIn: true,
      body: shaftSolid.bodyId,
      face: {
        kind: 'topo',
        body: shaftSolid.bodyId,
        name: shaftFaceEntry[0],
        signature: shaftFaceEntry[1].signature,
        policy: 'best',
      },
      mateBody: nutSolid.bodyId,
      mateFace: {
        kind: 'topo',
        body: nutSolid.bodyId,
        name: nutHoleEntry[0],
        signature: nutHoleEntry[1].signature,
        policy: 'best',
      },
    });

    const regen = regenerateDocument(threadedDoc, adapter);
    const report = regen.features.find((f) => f.id === 'feat_mating_pair');
    expect(report?.status, report?.statusMessage).not.toBe('error');
    expect(regen.solids.length).toBe(2);
    const nutAfter = regen.solids.find((s) => s.bodyId === nutSolid.bodyId)!;
    const shaftAfter = regen.solids.find((s) => s.bodyId === shaftSolid.bodyId)!;
    // Shaft loses material from grooves + clearance shave
    expect(shaftAfter.volume).toBeLessThan(shaftSolid.volume - 1);
    // Nut body changes volume (interlocking teeth fused + grooves cut) and stays strictly within Z [0, 12]
    expect(Math.abs(nutAfter.volume - nutSolid.volume)).toBeGreaterThan(1);
    const [shaftZMin, shaftZMax] = solidZBounds(shaftAfter);
    const [nutZMin, nutZMax] = solidZBounds(nutAfter);
    expect(shaftZMin).toBeGreaterThanOrEqual(-1e-3);
    expect(shaftZMax).toBeLessThanOrEqual(12 + 1e-3);
    expect(nutZMin).toBeGreaterThanOrEqual(-1e-3);
    expect(nutZMax).toBeLessThanOrEqual(12 + 1e-3);
  });

  it('threads a small Ø3×10 mm hex-head bolt cleanly without gouging the head', () => {
    const plane = {
      kind: 'datum' as const,
      datum: 'xy' as const,
      origin: [0, 0, 0] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      y: [0, 1, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    let doc = globalCommandRegistry.get('solid.box')!.execute(createNewDocument(), {
      id: 'bolt_head',
      width: '6 mm',
      depth: '6 mm',
      height: '3 mm',
      center: [0, 0, 0],
      plane,
      operation: 'new_body',
    });
    doc = globalCommandRegistry.get('solid.cylinder')!.execute(doc, {
      id: 'bolt_shaft',
      diameter: '3 mm',
      height: '10 mm',
      center: [0, 0, 1.5],
      plane: { ...plane, origin: [0, 0, 1.5] },
      operation: 'join',
    });

    const probed = regenerateDocument(doc, adapter);
    const face = sideFaceRef(probed);
    const threadedDoc = globalCommandRegistry.get('solid.thread')!.execute(doc, {
      id: 'feat_m3_bolt',
      series: 'print',
      size: 'AUTO',
      side: 'external',
      profile: 'print',
      fit: 'standard',
      modeled: true,
      fullLength: true,
      leadIn: true,
      body: face.body,
      face,
    });

    const regen = regenerateDocument(threadedDoc, adapter);
    const report = regen.features.find((f) => f.id === 'feat_m3_bolt');
    expect(report?.status, report?.statusMessage).not.toBe('error');
    // Must cut real helical thread grooves (many bspline/cylinder faces, lower volume)
    expect(regen.solids[0].volume).toBeLessThan(probed.solids[0].volume - 1);
    expect(regen.solids[0].faces.length).toBeGreaterThan(probed.solids[0].faces.length + 5);
    const [zMin, zMax] = solidZBounds(regen.solids[0]);
    expect(zMin).toBeGreaterThanOrEqual(-1e-3);
    expect(zMax).toBeLessThanOrEqual(13 + 1e-3);
  });

  it('extends radial clearance along the unthreaded shank when shankClearance is true vs false', () => {
    const doc = cylinderDoc();
    const probed = regenerateDocument(doc, adapter);
    const face = sideFaceRef(probed);

    const withShank = globalCommandRegistry.get('solid.thread')!.execute(doc, {
      id: 'feat_shank_on',
      series: 'print',
      size: 'P12',
      side: 'external',
      profile: 'print',
      fit: 'loose', // 0.25 mm clearance
      modeled: true,
      fullLength: false,
      length: '10 mm',
      shankClearance: true,
      body: face.body,
      face,
    });
    const withoutShank = globalCommandRegistry.get('solid.thread')!.execute(doc, {
      id: 'feat_shank_off',
      series: 'print',
      size: 'P12',
      side: 'external',
      profile: 'print',
      fit: 'loose',
      modeled: true,
      fullLength: false,
      length: '10 mm',
      shankClearance: false,
      body: face.body,
      face,
    });

    const regenOn = regenerateDocument(withShank, adapter);
    const regenOff = regenerateDocument(withoutShank, adapter);
    expect(regenOn.features.find((f) => f.id === 'feat_shank_on')?.status).not.toBe('error');
    expect(regenOff.features.find((f) => f.id === 'feat_shank_off')?.status).not.toBe('error');
    // Shaving the 10 mm unthreaded shank by 0.25 mm radially removes pi*(6^2 - 5.75^2)*10 ≈ 92 mm³
    expect(regenOn.solids[0].volume).toBeLessThan(regenOff.solids[0].volume - 50);
  });

  it('threads multiple coaxial mating pairs (2 shafts + 2 holes on 1 plate) in one feature', () => {
    const plane = {
      kind: 'datum' as const,
      datum: 'xy' as const,
      origin: [0, 0, 0] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      y: [0, 1, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    let doc = globalCommandRegistry.get('solid.box')!.execute(createNewDocument(), {
      id: 'plate',
      width: '40 mm',
      depth: '16 mm',
      height: '8 mm',
      center: [0, 0, 0],
      plane,
      operation: 'new_body',
    });
    // Cut two Ø8 holes at X = -10 and X = +10
    for (const [idx, cx] of [[-10], [10]].entries()) {
      doc = globalCommandRegistry.get('solid.cylinder')!.execute(doc, {
        id: `hole_${idx}`,
        diameter: '8 mm',
        height: '8 mm',
        center: [cx[0], 0, 0],
        plane,
        operation: 'cut',
      });
    }
    // Add two coaxial Ø8 shafts at X = -10 and X = +10 as separate bodies
    for (const [idx, cx] of [[-10], [10]].entries()) {
      doc = globalCommandRegistry.get('solid.cylinder')!.execute(doc, {
        id: `shaft_${idx}`,
        diameter: '8 mm',
        height: '8 mm',
        center: [cx[0], 0, 0],
        plane,
        operation: 'new_body',
      });
    }

    const probed = regenerateDocument(doc, adapter);
    expect(probed.solids.length).toBe(3);

    // Collect all 4 cylindrical faces (2 shafts + 2 holes)
    const allCylRefs: Array<{
      kind: 'topo';
      body: string;
      name: string;
      signature: ReturnType<typeof sideFaceRef>['signature'];
      policy: 'best';
    }> = [];
    for (const s of probed.solids) {
      for (const f of s.faces) {
        if (f.geomType === 'cylinder' && f.signature) {
          allCylRefs.push({
            kind: 'topo',
            body: s.bodyId,
            name: f.faceName,
            signature: f.signature,
            policy: 'best',
          });
        }
      }
    }
    expect(allCylRefs.length).toBe(4);

    const threadedDoc = globalCommandRegistry.get('solid.thread')!.execute(doc, {
      id: 'feat_multi_pair',
      series: 'print',
      size: 'P8',
      side: 'external',
      profile: 'print',
      fit: 'standard',
      modeled: true,
      fullLength: true,
      leadIn: true,
      body: allCylRefs[0].body,
      face: allCylRefs[0],
      faces: allCylRefs,
    });

    const regen = regenerateDocument(threadedDoc, adapter);
    const report = regen.features.find((f) => f.id === 'feat_multi_pair');
    expect(report?.status, report?.statusMessage).not.toBe('error');
    expect(regen.solids.length).toBe(3);
    // Every single body (plate + both shafts) should be modified by the one thread feature!
    for (const orig of probed.solids) {
      const after = regen.solids.find((s) => s.bodyId === orig.bodyId)!;
      expect(Math.abs(after.volume - orig.volume)).toBeGreaterThan(1);
    }
  });

  it('threads an external shaft and cuts a matching internal threaded hole into a solid cube with no existing hole', () => {
    const plane = {
      kind: 'datum' as const,
      datum: 'xy' as const,
      origin: [0, 0, 0] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      y: [0, 1, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    let doc = createNewDocument();
    // Solid 20x20x12 cube centered at XY=(0,0) with NO hole
    doc = globalCommandRegistry.get('solid.box')!.execute(doc, {
      id: 'cube',
      length: '20 mm',
      width: '20 mm',
      height: '12 mm',
      corner: [-10, -10, 0],
      plane,
      operation: 'new_body',
    });
    // Ø10 shaft passing through the cube
    doc = globalCommandRegistry.get('solid.cylinder')!.execute(doc, {
      id: 'shaft',
      diameter: '10 mm',
      height: '16 mm',
      center: [0, 0, 0],
      plane,
      operation: 'new_body',
    });

    const probed = regenerateDocument(doc, adapter);
    expect(probed.solids.length).toBe(2);
    const cubeOrig = probed.solids.find((s) => s.faces.every((f) => f.geomType === 'plane'))!;
    const shaftOrig = probed.solids.find((s) => s.bodyId !== cubeOrig.bodyId)!;
    const shaftCylFace = shaftOrig.faces.find((f) => f.geomType === 'cylinder' && f.signature)!;
    expect(cubeOrig).toBeTruthy();
    expect(shaftCylFace).toBeTruthy();

    const threadedDoc = globalCommandRegistry.get('solid.thread')!.execute(doc, {
      id: 'feat_thread_into_cube',
      series: 'print',
      size: 'P10',
      side: 'external',
      profile: 'print',
      fit: 'standard',
      modeled: true,
      fullLength: true,
      body: shaftOrig.bodyId,
      face: {
        kind: 'topo',
        body: shaftOrig.bodyId,
        name: shaftCylFace.faceName,
        signature: shaftCylFace.signature!,
        policy: 'best',
      },
      cutIntoBodies: [cubeOrig.bodyId],
    });

    const regen = regenerateDocument(threadedDoc, adapter);
    const report = regen.features.find((f) => f.id === 'feat_thread_into_cube');
    expect(report?.status, report?.statusMessage).not.toBe('error');
    expect(regen.solids.length).toBe(2);

    const shaftAfter = regen.solids.find((s) => s.bodyId === shaftOrig.bodyId)!;
    const cubeAfter = regen.solids.find((s) => s.bodyId === cubeOrig.bodyId)!;
    // External shaft lost volume from thread grooves
    expect(shaftAfter.volume).toBeLessThan(shaftOrig.volume - 10);
    // Solid cube lost volume from the pilot bore + internal thread grooves (~pi * 4^2 * 12 ≈ 600+ mm^3)
    expect(cubeAfter.volume).toBeLessThan(cubeOrig.volume - 400);
    expect(cubeAfter.volume).toBeGreaterThan(cubeOrig.volume - 1400);

    // Partial-length deferred thread into solid cube still bores pilot + smooth shank clearance hole
    const partialDeferredDoc = globalCommandRegistry.get('solid.thread')!.execute(doc, {
      id: 'feat_partial_deferred',
      series: 'print',
      size: 'P10',
      side: 'external',
      profile: 'print',
      fit: 'loose',
      clearanceBias: 'shaft',
      modeled: false,
      fullLength: false,
      length: '6 mm',
      body: shaftOrig.bodyId,
      face: {
        kind: 'topo',
        body: shaftOrig.bodyId,
        name: shaftCylFace.faceName,
        signature: shaftCylFace.signature!,
        policy: 'best',
      },
      cutIntoBodies: [cubeOrig.bodyId],
    });
    const partialRegen = regenerateDocument(partialDeferredDoc, adapter);
    expect(partialRegen.features.find((f) => f.id === 'feat_partial_deferred')?.status).not.toBe('error');
    const cubePartial = partialRegen.solids.find((s) => s.bodyId === cubeOrig.bodyId)!;
    // Lower 6 mm root bore + upper 6 mm wider shank bore removes > 900 mm^3 cleanly with zero shaft overlap
    expect(cubePartial.volume).toBeLessThan(cubeOrig.volume - 900);

    // Live preview: combinePreviewDocument cuts the mating hole, resolveCutBodyHolePicks finds it,
    // and threadViewportPreviewSpecs emits BOTH external shaft + internal hole preview specs!
    const livePreviewDoc = combinePreviewDocument(doc, {
      operation: 'cut',
      targetBodies: [cubeOrig.bodyId],
      toolBodies: [shaftOrig.bodyId],
      keepTools: true,
    });
    const livePreviewRegen = regenerateDocument(livePreviewDoc, adapter);
    const liveShaftPick = {
      bodyId: shaftOrig.bodyId,
      faceName: shaftCylFace.faceName,
      origin: [0, 0, 8] as [number, number, number],
      normal: [1, 0, 0] as [number, number, number],
      ref: {
        kind: 'topo' as const,
        body: shaftOrig.bodyId,
        name: shaftCylFace.faceName,
        signature: shaftCylFace.signature!,
        policy: 'best' as const,
      },
      radius: 5,
      cylinder: {
        origin: [0, 0, 0] as [number, number, number],
        axis: [0, 0, 1] as [number, number, number],
        radius: 5,
        tMin: 0,
        tMax: 16,
      },
      label: 'Ø10 external',
      suggestedSide: 'external' as const,
    };
    const cutHolePicks = resolveCutBodyHolePicks(
      [liveShaftPick],
      'external',
      [cubeOrig.bodyId],
      livePreviewRegen.solids,
    );
    expect(cutHolePicks.length).toBe(1);
    const liveSpecs = threadViewportPreviewSpecs({
      face: liveShaftPick,
      faces: [liveShaftPick, ...cutHolePicks],
      series: 'print',
      size: 'P10',
      side: 'external',
      hand: 'right',
      fit: 'standard',
      profile: 'print',
      fullLength: true,
      length: '16',
      offset: '',
    });
    expect(liveSpecs.length).toBe(2);
    expect(liveSpecs.some((s) => s.side === 'external' && s.bodyId === shaftOrig.bodyId)).toBe(true);
    expect(liveSpecs.some((s) => s.side === 'internal' && s.bodyId === cubeOrig.bodyId)).toBe(true);

    // Blind shaft entering cube from above (modeled: true) produces clean blind internal thread
    let blindDoc = createNewDocument();
    blindDoc = globalCommandRegistry.get('solid.box')!.execute(blindDoc, {
      id: 'blind_cube',
      length: '30 mm',
      width: '30 mm',
      height: '20 mm',
      corner: [-15, -15, 0],
      plane,
      operation: 'new_body',
    });
    blindDoc = globalCommandRegistry.get('solid.cylinder')!.execute(blindDoc, {
      id: 'blind_shaft',
      diameter: '10 mm',
      height: '20 mm',
      center: [0, 0, 8],
      plane: { ...plane, origin: [0, 0, 8] },
      operation: 'new_body',
    });
    const blindProbed = regenerateDocument(blindDoc, adapter);
    const blindCubeOrig = blindProbed.solids.find((s) => s.faces.every((f) => f.geomType === 'plane'))!;
    const blindShaftOrig = blindProbed.solids.find((s) => s.bodyId !== blindCubeOrig.bodyId)!;
    const blindShaftFace = blindShaftOrig.faces.find((f) => f.geomType === 'cylinder' && f.signature)!;
    const blindThreaded = globalCommandRegistry.get('solid.thread')!.execute(blindDoc, {
      id: 'feat_blind_thread',
      series: 'print',
      size: 'P10',
      side: 'external',
      profile: 'print',
      fit: 'standard',
      modeled: true,
      fullLength: true,
      body: blindShaftOrig.bodyId,
      face: {
        kind: 'topo',
        body: blindShaftOrig.bodyId,
        name: blindShaftFace.faceName,
        signature: blindShaftFace.signature!,
        policy: 'best',
      },
      cutIntoBodies: [blindCubeOrig.bodyId],
    });
    const blindRegen = regenerateDocument(blindThreaded, adapter);
    expect(blindRegen.features.find((f) => f.id === 'feat_blind_thread')?.status).not.toBe('error');
    const blindCubeAfter = blindRegen.solids.find((s) => s.bodyId === blindCubeOrig.bodyId)!;
    // 12 mm blind engagement of Ø10 thread removes ~650-950 mm^3
    expect(blindCubeAfter.volume).toBeLessThan(blindCubeOrig.volume - 500);
    expect(blindCubeAfter.volume).toBeGreaterThan(blindCubeOrig.volume - 1200);
  });
});
