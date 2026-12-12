import { describe, expect, it } from 'vitest';
import type { Part } from '@classcad/smlibwasm';
import { createNewDocument } from '../../core/document/types';
import { resolveTopoRef } from '../../core/naming/names';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { placementOnFace, type SketchPlacement } from '../../sketch/placement';
import { faceOutlineUv } from '../../viewport/faceOutline';
import { SMLibKernelAdapter, TessellatedSolid, indexPart } from '../adapter';
import { mergeCoplanarFaces } from '../mergeCoplanar';
import { regenerateDocument } from '../regen';

function boxWithInset(distance: string, operation: 'join' | 'cut') {
  const doc = createNewDocument('Box');
  const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
  const boxUv = [[0, 0], [30, 0], [30, 30], [0, 30]] as [number, number][];
  const insetUv = [[-8, -8], [8, -8], [8, 8], [-8, 8]] as [number, number][];
  doc.features = [
    outlineSketchFeature('box_sk', [boxUv], 'xy'),
    {
      id: 'box',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Box',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('box_sk', 0, boxUv.length, 'xy')],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: 'body_box',
      },
      refs: {},
    },
    outlineSketchFeature('inset_sk', [insetUv], 'xy', place),
    {
      id: 'inset',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Inset',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('inset_sk', 0, insetUv.length, 'xy', place)],
        distance,
        distance2: '0',
        span: 'one',
        operation,
        body: 'body_box',
      },
      refs: {},
    },
  ];
  return doc;
}

describe('coplanar faces after a join', () => {
  it('joins a profile onto the far face without a line at the start or the sides', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const through = regenerateDocument(boxWithInset('-10', 'join'), adapter);
    expect(through.features.at(-1)?.status).toBe('ok');
    expect(Math.round(through.solids[0].volume)).toBe(9000);
    expect(through.solids[0].faces).toHaveLength(6);
    expect(through.solids[0].edges).toHaveLength(12);

    const wide = boxWithInset('-10', 'join');
    const border = wide.features.find((feature) => feature.id === 'inset_sk');
    if (border) {
      border.params = {
        ...border.params,
        outline: [[[-15, -8], [15, -8], [15, 8], [-15, 8]]],
      };
    }
    const across = regenerateDocument(wide, adapter);
    expect(across.features.at(-1)?.status).toBe('ok');
    expect(Math.round(across.solids[0].volume)).toBe(9000);
    expect(across.solids[0].faces).toHaveLength(6);
    expect(across.solids[0].edges).toHaveLength(12);

    const short = regenerateDocument(boxWithInset('-4', 'join'), adapter);
    expect(short.features.at(-1)?.status).toBe('ok');
    expect(Math.round(short.solids[0].volume)).toBe(9000);
    expect(short.solids[0].faces).toHaveLength(6);
    expect(short.solids[0].edges).toHaveLength(12);
  });

  it('removes a rectangle that only splits the face it was drawn on', async () => {
    const sm = await import('@classcad/smlibwasm');
    const { Polygon, Plane } = sm;
    const on = (uv: [number, number][], host = Plane.XY) => Polygon(...uv.map(([u, v]) => [u, v, 0] as [number, number, number])).on(host);
    const box = on([[-20, -15], [20, -15], [20, 15], [-20, 15]]).extrude(20);
    const top = new Plane([0, 0, 20], [1, 0, 0], [0, 0, 1]);
    const inset = on([[-12, -8], [12, -8], [12, 8], [-12, 8]], top);
    const imprinted = box.imprint([...inset.edges()]);
    expect([...imprinted.faces()].filter((face) => face.normalAt().z > 0.9)).toHaveLength(2);
    expect([...imprinted.faces()].filter((face) => face.normalAt().z < -0.9)).toHaveLength(1);

    const merged = mergeCoplanarFaces(imprinted);
    expect(Math.round(merged.volume)).toBe(24000);
    expect([...merged.faces()]).toHaveLength(6);
    expect([...merged.edges()]).toHaveLength(12);
    expect([...merged.faces()].filter((face) => face.normalAt().z > 0.9)).toHaveLength(1);
    expect([...merged.faces()].filter((face) => face.normalAt().z < -0.9)).toHaveLength(1);
  });

  it('joins a hairline step on one face into that face and leaves a real boss', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const hair = regenerateDocument(boxWithInset('0.05', 'join'), adapter);
    expect(hair.features.at(-1)?.status).toBe('ok');
    expect(Math.round(hair.solids[0].volume)).toBe(9000);
    expect(hair.solids[0].faces).toHaveLength(6);
    expect(hair.solids[0].edges).toHaveLength(12);

    const boss = regenerateDocument(boxWithInset('8', 'join'), adapter);
    expect(boss.features.at(-1)?.status).toBe('ok');
    expect(Math.round(boss.solids[0].volume)).toBe(9000 + 16 * 16 * 8);
    expect(boss.solids[0].faces.length).toBeGreaterThan(6);
  });

  it('keeps a pocket that is deeper than the same plane', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const pocket = regenerateDocument(boxWithInset('-4', 'cut'), adapter);
    expect(pocket.features.at(-1)?.status).toBe('ok');
    expect(Math.round(pocket.solids[0].volume)).toBe(9000 - 16 * 16 * 4);
    expect(pocket.solids[0].faces.length).toBeGreaterThan(6);
  });

  it('does not merge two bosses that happen to be the same height', async () => {
    const sm = await import('@classcad/smlibwasm');
    const { Polygon, Plane } = sm;
    const on = (uv: [number, number][], host = Plane.XY) => Polygon(...uv.map(([u, v]) => [u, v, 0] as [number, number, number])).on(host);
    const box = on([[-20, -15], [20, -15], [20, 15], [-20, 15]]).extrude(20);
    const top = new Plane([0, 0, 20], [1, 0, 0], [0, 0, 1]);
    const left = on([[-14, -6], [-4, -6], [-4, 6], [-14, 6]], top).extrude(6);
    const right = on([[4, -6], [14, -6], [14, 6], [4, 6]], top).extrude(6);
    const both = box.fuse(left).fuse(right);
    const merged = mergeCoplanarFaces(both as Part);
    expect(merged.volume).toBeCloseTo(both.volume, 3);
    expect([...merged.faces()].length).toBe([...both.faces()].length);
  });

  it('makes one face where a boolean left two coplanar faces, from either side', async () => {
    const sm = await import('@classcad/smlibwasm');
    const { Polygon } = sm;
    const on = (uv: [number, number][]) => Polygon(...uv.map(([u, v]) => [u, v, 0] as [number, number, number]));
    const base = on([[0, 0], [40, 0], [40, 40], [0, 40]]).extrude(40);
    const boss = on([[40, 12], [64, 12], [64, 28], [40, 28]]).extrude(20);
    const fused = base.fuse(boss);
    const low = [...fused.faces()].find((face) => face.normalAt().z > 0.9 && face.center().z < 30)!;
    const raised = fused.offsetFaces([low], 20);
    const merged = mergeCoplanarFaces(raised);
    expect([...merged.faces()].filter((face) => face.normalAt().z > 0.9)).toHaveLength(1);
    expect(Math.round(merged.volume)).toBe(Math.round(raised.volume));

    const high = on([[40, 12], [64, 12], [64, 28], [40, 28]]).translate(0, 0, 20).extrude(20);
    const hung = base.fuse(high);
    const floor = [...hung.faces()].find((face) => face.normalAt().z < -0.9 && Math.abs(face.center().z - 20) < 0.2)!;
    const lowered = hung.offsetFaces([floor], 20);
    const mergedDown = mergeCoplanarFaces(lowered);
    expect([...mergedDown.faces()].filter((face) => face.normalAt().z < -0.9)).toHaveLength(1);
    expect(Math.round(mergedDown.volume)).toBe(Math.round(lowered.volume));
  });
});

function squareExtrude(id: string, sketchId: string, distance: string, operation: 'new' | 'join', body: string, placement?: ReturnType<typeof placementOnFace>['placement']) {
  const uv = [[0, 0], [20, 0], [20, 20], [0, 20]] as [number, number][];
  const local = placement ? uv.map(([u, v]) => [u - 10, v - 10] as [number, number]) : uv;
  return [
    outlineSketchFeature(sketchId, [local], 'xy', placement),
    {
      id,
      type: 'solid.extrude',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        profiles: [outlineProfileRef(sketchId, 0, local.length, 'xy', placement)],
        distance,
        distance2: '0',
        span: 'one',
        operation,
        body,
      },
      refs: {},
    },
  ];
}

function faceSpan(face: { positions: Float32Array }, axis: 0 | 1 | 2): number {
  let min = Infinity;
  let max = -Infinity;
  for (let i = axis; i < face.positions.length; i += 3) {
    min = Math.min(min, face.positions[i]);
    max = Math.max(max, face.positions[i]);
  }
  return max - min;
}

function byNormal(solid: TessellatedSolid): Map<string, TessellatedSolid['faces']> {
  const groups = new Map<string, TessellatedSolid['faces']>();
  for (const face of solid.faces) {
    const key = [0, 1, 2].map((axis) => Math.round(face.normals[axis])).join(',');
    groups.set(key, [...(groups.get(key) ?? []), face]);
  }
  return groups;
}

describe('two collinear extrudes', () => {
  it('produces one selectable face on each smooth side', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Longer');
    const place = placementOnFace([10, 10, 10], [0, 0, 1]).placement;
    doc.features = [
      ...squareExtrude('ex1', 'sk1', '10', 'new', 'body_box'),
      ...squareExtrude('ex2', 'sk2', '15', 'join', 'body_box', place),
    ];
    const result = regenerateDocument(doc, adapter);
    expect(result.features.every((feature) => feature.status === 'ok')).toBe(true);
    const solid = result.solids[0];
    expect(solid.faces).toHaveLength(6);
    expect(solid.edges).toHaveLength(12);
    expect(solid.edges.some((edge) => edge.isSmooth)).toBe(false);
    for (const faces of byNormal(solid).values()) {
      expect(faces).toHaveLength(1);
      expect(faces[0].faceName.startsWith('face_')).toBe(false);
    }
    const wall = solid.faces.find((face) => Math.abs(face.normals[0]) > 0.9);
    expect(wall).toBeTruthy();
    expect(faceSpan(wall!, 2)).toBeGreaterThan(24);
  });

  it('joins a hairline gap between two extrudes into one face on each side', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const sm = await import('@classcad/smlibwasm');
    const { Polygon, Plane } = sm;
    const on = (uv: [number, number][], host = Plane.XY) => Polygon(...uv.map(([u, v]) => [u, v, 0] as [number, number, number])).on(host);
    const square = [[0, 0], [20, 0], [20, 20], [0, 20]] as [number, number][];
    let lower = on(square).extrude(10);
    const raised = new Plane([0, 0, 10.0001], [1, 0, 0], [0, 0, 1]);
    let upper = on(square, raised).extrude(10);
    lower = nameWalls(lower, 'ex1');
    upper = nameWalls(upper, 'ex2');
    const fused = lower.fuse(upper);
    expect([...fused.faces()].length).toBeGreaterThan(6);

    const merged = mergeCoplanarFaces(fused);
    const solid = adapter.tessellateSolid('body_box', merged, indexPart(merged));
    expect(Math.round(merged.volume)).toBe(8000);
    expect(solid.faces).toHaveLength(6);
    expect(solid.edges).toHaveLength(12);
    expect(solid.edges.some((edge) => edge.isSmooth)).toBe(false);
    for (const faces of byNormal(solid).values()) {
      expect(faces).toHaveLength(1);
      expect(faces[0].faceName.startsWith('face_')).toBe(false);
    }
    const wall = solid.faces.find((face) => Math.abs(face.normals[0]) > 0.9);
    expect(faceSpan(wall!, 2)).toBeGreaterThan(19);
  });

  it('keeps a fillet on the edge that grew when the second extrude merges the sides', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Fillet after extrude');
    doc.features = [...squareExtrude('ex1', 'sk1', '10', 'new', 'body_box')];
    const short = regenerateDocument(doc, adapter);
    const vertical = short.solids[0].edges.filter((edge) => edgeSpan(edge.points, 2) > 8 && edgeSpan(edge.points, 0) < 0.1 && edgeSpan(edge.points, 1) < 0.1);
    expect(vertical.length).toBeGreaterThan(1);
    const picked = vertical[0];
    const signature = short.solids[0].nameTable.edges.get(picked.edgeName)?.signature;
    if (!signature) throw new Error(`missing signature for ${picked.edgeName}`);
    const place = placementOnFace([10, 10, 10], [0, 0, 1]).placement;
    doc.features.push(...squareExtrude('ex2', 'sk2', '10', 'join', 'body_box', place));
    const longer = regenerateDocument(doc, adapter);
    const resolved = resolveTopoRef(picked.edgeName, signature!, 'best', longer.solids[0].nameTable);
    expect(resolved.status).not.toBe('error');
    expect(resolved.entities[0].name).toBe(picked.edgeName);

    doc.features.push({
      id: 'fil',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Fillet',
      suppressed: false,
      params: { radius: '1mm' },
      refs: {
        edges: [{ kind: 'topo', body: short.solids[0].bodyId, name: picked.edgeName, signature, policy: 'best' }],
      },
    });
    const filleted = regenerateDocument(doc, adapter);
    expect(filleted.features.at(-1)?.status, filleted.features.at(-1)?.statusMessage).not.toBe('error');
    const blend = filleted.solids[0].faces.find((face) => face.faceName.includes('blend'));
    expect(blend).toBeTruthy();
    const at = faceCentroid(blend!);
    const pickedAt = signature!.centroid;
    for (const other of vertical.slice(1)) {
      const there = short.solids[0].nameTable.edges.get(other.edgeName)!.signature.centroid;
      expect(Math.hypot(at[0] - pickedAt[0], at[1] - pickedAt[1])).toBeLessThan(Math.hypot(at[0] - there[0], at[1] - there[1]));
    }
  });

  it('never inverts a coplanar wall normal when joining a 1e-6-offset extrude onto a filleted block', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const sm = await import('@classcad/smlibwasm');
    const { Box, Pos } = sm;

    // Reproduce a filleted block extended along -Y by a flush join whose -X wall sits 1e-6 mm off.
    let base = Box(72.043782, 74.051195, 89.0894, { align: ['min', 'min', 'max'] })
      .moved(Pos(-34.980594, -51.696062, 0));
    const frontVerts = [...base.edges()].filter(
      (e) => Math.abs(e.start.y - 22.355133) < 0.01 && Math.abs(e.end.y - 22.355133) < 0.01 && Math.abs(e.start.z - e.end.z) > 80,
    );
    base = base.fillet(frontVerts, 20.5608);
    const topFrontLoop = [...base.edges()].filter(
      (e) => Math.abs(e.start.z) < 0.01 && Math.abs(e.end.z) < 0.01 && e.center().y > -51.6,
    );
    base = base.fillet(topFrontLoop, 13.5014);

    // Join a flush extension whose -X face is 1e-6 mm beyond base's -X face.
    const ext = Box(72.043783, 39.727, 89.0894, { align: ['min', 'max', 'max'] })
      .moved(Pos(-34.980595, -51.69606018, 0));
    const fused = base.fuse(ext);
    expect(fused.isValid({ strict: true })).toBe(true);

    const merged = mergeCoplanarFaces(fused);
    expect(merged.isValid({ strict: true })).toBe(true);
    expect(merged.check()).toHaveLength(0);

    // Every planar face on the -X side must keep its outward normal (-1, 0, 0).
    const negXFaces = [...merged.faces()].filter((f) => f.isPlanar && f.center().x < -34);
    expect(negXFaces.length).toBeGreaterThan(0);
    for (const f of negXFaces) {
      expect(f.normalAt().x).toBeLessThan(-0.99);
    }

    // All 3 top-back convex edges must fillet cleanly at both partial and matching (13.5014) radius.
    const topBack3 = [...merged.edges()].filter((e) => {
      if (Math.abs(e.start.z) > 0.01 || Math.abs(e.end.z) > 0.01) return false;
      return e.length > 30 && (e.start.y < -90 || e.end.y < -90);
    });
    expect(topBack3).toHaveLength(3);
    for (const e of topBack3) {
      expect(e.convexity).toBe('convex');
    }
    for (const r of [2.8978, 13.5014]) {
      const filleted = merged.fillet(topBack3, r);
      expect(filleted.isValid({ strict: true })).toBe(true);
    }
  });

  it('indexes and tessellates sub-micron circular arc edges quickly', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const sm = await import('@classcad/smlibwasm');
    const { Box, Pos } = sm;

    // Build a filleted block + slightly narrower (+0.006 mm) flush extension so matching the
    // existing 18.6 mm fillet radius invokes Forge and leaves a sub-micron circular arc edge.
    let base = Box(57.3184, 56.4747, 70.6074, { align: ['min', 'min', 'max'] })
      .moved(Pos(-22.4218, -34.9808, 0));
    const posYVerts = [...base.edges()].filter(
      (e) => Math.abs(e.start.y - 21.4939) < 0.01 && Math.abs(e.end.y - 21.4939) < 0.01 && Math.abs(e.start.z - e.end.z) > 60,
    );
    base = base.fillet(posYVerts, 18.5971);
    const ext = Box(57.3184, 56.4747, 64.886, { align: ['min', 'min', 'min'] })
      .moved(Pos(-22.4218, -34.9808, 0));
    const fused = mergeCoplanarFaces(base.fuse(ext));
    const posYTop3 = [...fused.edges()].filter(
      (e) =>
        Math.abs(e.start.y - 21.4939) < 0.01 &&
        Math.abs(e.end.y - 21.4939) < 0.01 &&
        Math.min(e.start.z, e.end.z) >= -0.01 &&
        e.convexity === 'convex' &&
        e.length > 20,
    );
    expect(posYTop3).toHaveLength(3);

    const fil = fused.fillet(posYTop3, 18.5971);
    expect(fil.isValid({ strict: true })).toBe(true);

    const t0 = performance.now();
    const table = indexPart(fil);
    const solid = adapter.tessellateSolid('body_fast', fil, table);
    const preview = adapter.tessellateDragPreview('body_fast', fil as never);
    const elapsedMs = performance.now() - t0;

    expect(solid.faces.length).toBeGreaterThan(0);
    expect(solid.edges.length).toBeGreaterThan(0);
    expect(preview.faces.length).toBeGreaterThan(0);
    // Previously took ~15,500 ms when edge.pointAt/center/length hit SMLib's arc-length integrator on a sub-micron arc.
    expect(elapsedMs).toBeLessThan(1500);
  });

  it('snaps Float32-drifted (1e-6 mm) join-extrude profiles onto host Float64 side walls for seamless matching fillets', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Float32 drift join');
    const baseUv = [
      [-22.421797, -34.980843],
      [34.896552, -34.980843],
      [34.896552, 21.493897],
      [-22.421797, 21.493897],
    ] as [number, number][];
    // Simulate Float32 quantization drift (+1e-6 on max X, -1e-6 on max Y, -5e-13 on Z origin)
    const driftedUv = [
      [-22.421797, -34.980843],
      [34.896553, -34.980843],
      [34.896553, 21.493896],
      [-22.421797, 21.493896],
    ] as [number, number][];
    const place = {
      origin: [0, 0, -5e-13] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      y: [0, 1, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };

    doc.features = [
      outlineSketchFeature('sk1', [baseUv], 'xy'),
      {
        id: 'ex1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk1', 0, baseUv.length, 'xy')],
          distance: '-70.6074',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_1',
        },
        refs: {},
      },
    ];
    const baseReg = regenerateDocument(doc, adapter);
    const baseSolid = baseReg.solids[0]!;
    const posYEdgeRefs = baseSolid.edges
      .filter((e) => e.edgeName.includes('side.posY') && (e.edgeName.includes('side.posX') || e.edgeName.includes('side.negX')))
      .map((e) => ({
        kind: 'topo' as const,
        body: baseSolid.bodyId,
        name: e.edgeName,
        signature: baseSolid.nameTable.edges.get(e.edgeName)!.signature,
        policy: 'best' as const,
      }));
    expect(posYEdgeRefs).toHaveLength(2);

    doc.features.push(
      {
        id: 'fil1',
        type: 'solid.fillet',
        typeVersion: 1,
        name: 'Fillet1',
        suppressed: false,
        params: { radius: '18.5971mm' },
        refs: { edges: posYEdgeRefs },
      },
      outlineSketchFeature('sk2', [driftedUv], 'xy', place),
      {
        id: 'ex2',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude2',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk2', 0, driftedUv.length, 'xy', place)],
          distance: '64.886',
          distance2: '0',
          span: 'one',
          operation: 'join',
          body: 'body_1',
        },
        refs: {},
      },
    );

    const joined = regenerateDocument(doc, adapter);
    expect(joined.features.every((f) => f.status === 'ok')).toBe(true);
    const joinedSolid = joined.solids[0]!;
    // All +Y planar faces merge cleanly into ONE face (no split seam across the top).
    const posYFaces = joinedSolid.faces.filter((f) => f.geomType === 'plane' && f.normals[1]! > 0.99);
    expect(posYFaces).toHaveLength(1);

    // Matching the existing 18.5971 mm fillet radius across the 3 new top edges succeeds natively
    // and merges both rounded sides seamlessly into 1 cylinder per side (zero center seam).
    const top3Refs = joinedSolid.edges
      .filter((e) => {
        const p0 = [e.points[0]!, e.points[1]!, e.points[2]!];
        const p1 = [e.points[e.points.length - 3]!, e.points[e.points.length - 2]!, e.points[e.points.length - 1]!];
        if (Math.abs(p0[1]! - 21.493897) > 0.05 || Math.abs(p1[1]! - 21.493897) > 0.05) return false;
        if (Math.min(p0[2]!, p1[2]!) < -0.01) return false;
        const len = Math.hypot(p1[0]! - p0[0]!, p1[1]! - p0[1]!, p1[2]! - p0[2]!);
        return len > 20 && !e.isSmooth;
      })
      .map((e) => ({
        kind: 'topo' as const,
        body: joinedSolid.bodyId,
        name: e.edgeName,
        signature: joinedSolid.nameTable.edges.get(e.edgeName)!.signature,
        policy: 'best' as const,
      }));
    expect(top3Refs).toHaveLength(3);

    doc.features.push({
      id: 'fil2',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Fillet2',
      suppressed: false,
      params: { radius: '18.5971mm' },
      refs: { edges: top3Refs },
    });
    const finalReg = regenerateDocument(doc, adapter);
    expect(finalReg.features.at(-1)?.status).toBe('ok');
    const finalSolid = finalReg.solids[0]!;
    // Only 3 cylindrical faces total (left, right, and end cap — NO split seam cylinders!).
    const cylFaces = finalSolid.faces.filter((f) => f.geomType === 'cylinder');
    expect(cylFaces).toHaveLength(3);
  });

  it('cuts a sketch hosted on a curved fillet spandrel face cleanly without tangent SM_ERR', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Base block on XY extruded in -Z, with top (+Z) left & right edges filleted (R = 13.5014),
    // then a flush extension extruded in -Y leaving concave triangular spandrel faces on y = -51.696.
    const doc = createNewDocument('SpandrelCut');
    const baseUv = [
      [-34.980594, -51.696062],
      [37.063188, -51.696062],
      [37.063188, 22.355453],
      [-34.980594, 22.355453],
    ] as [number, number][];
    doc.features = [
      outlineSketchFeature('sk1', [baseUv], 'xy'),
      {
        id: 'ex1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk1', 0, baseUv.length, 'xy')],
          distance: '-89.0894',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_1',
        },
        refs: {},
      },
    ];
    const baseReg = regenerateDocument(doc, adapter);
    const baseSolid = baseReg.solids[0]!;
    const topSideEdgeRefs = baseSolid.edges
      .filter((e) => {
        const p0 = [e.points[0]!, e.points[1]!, e.points[2]!];
        const p1 = [e.points[e.points.length - 3]!, e.points[e.points.length - 2]!, e.points[e.points.length - 1]!];
        return (
          Math.abs(p0[2]!) < 0.05 &&
          Math.abs(p1[2]!) < 0.05 &&
          Math.abs(p0[0]! - p1[0]!) < 0.05 &&
          Math.abs(p0[1]! - p1[1]!) > 50
        );
      })
      .map((e) => ({
        kind: 'topo' as const,
        body: baseSolid.bodyId,
        name: e.edgeName,
        signature: baseSolid.nameTable.edges.get(e.edgeName)!.signature,
        policy: 'best' as const,
      }));
    expect(topSideEdgeRefs).toHaveLength(2);

    const extPlace = placementOnFace([1.041297, -51.696062, -44.5447], [0, -1, 0]).placement;
    const extUv = [
      [-36.021891, -44.5447],
      [36.021891, -44.5447],
      [36.021891, 44.5447],
      [-36.021891, 44.5447],
    ] as [number, number][];
    doc.features.push(
      {
        id: 'fil1',
        type: 'solid.fillet',
        typeVersion: 1,
        name: 'Fillet1',
        suppressed: false,
        params: { radius: '13.5014mm' },
        refs: { edges: topSideEdgeRefs },
      },
      outlineSketchFeature('sk2', [extUv], 'xy', extPlace),
      {
        id: 'ex2',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude2',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk2', 0, extUv.length, 'xy', extPlace)],
          distance: '39.727',
          distance2: '0',
          span: 'one',
          operation: 'join',
          body: 'body_1',
        },
        refs: {},
      },
    );

    const extReg = regenerateDocument(doc, adapter);
    expect(extReg.features.every((f) => f.status === 'ok')).toBe(true);
    const solid0 = extReg.solids[0]!;
    const vol0 = solid0.volume;

    // Both left and right concave spandrel faces on y = -51.696 (normal = +Y)
    const spandrels = solid0.faces.filter(
      (f) => f.geomType === 'plane' && f.normals[1]! > 0.99 && Math.abs(faceCentroid(f)[1] - -51.696) < 0.2,
    );
    expect(spandrels).toHaveLength(2);

    const toUv = (p: [number, number, number], place: SketchPlacement): [number, number] => {
      const dx = p[0] - place.origin[0];
      const dy = p[1] - place.origin[1];
      const dz = p[2] - place.origin[2];
      return [
        dx * place.x[0] + dy * place.x[1] + dz * place.x[2],
        dx * place.y[0] + dy * place.y[1] + dz * place.y[2],
      ];
    };

    const r = 13.5014;
    const spandrelArea = r * r * (1 - Math.PI / 4);
    for (const spandrel of spandrels) {
      const origin = faceCentroid(spandrel);
      const normal: [number, number, number] = [spandrel.normals[0]!, spandrel.normals[1]!, spandrel.normals[2]!];
      const place = placementOnFace(origin, normal).placement;
      const loops = faceOutlineUv(spandrel.positions, spandrel.indices, (x, y, z) => toUv([x, y, z], place));
      expect(loops.length).toBeGreaterThan(0);

      for (const [dist, expectedCutLen] of [
        ['-20.0935', 20.0935],
        ['-50', 39.727],
      ] as const) {
        const clone = JSON.parse(JSON.stringify(doc));
        clone.features.push(outlineSketchFeature('sk3', loops, 'xy', place), {
          id: 'ex3',
          type: 'solid.extrude',
          typeVersion: 1,
          name: 'Extrude3',
          suppressed: false,
          params: {
            profiles: [outlineProfileRef('sk3', 0, loops[0]!.length, 'xy', place)],
            distance: dist,
            distance2: '0',
            span: 'one',
            operation: 'cut',
            body: 'body_1',
          },
          refs: {},
        });
        const cutReg = regenerateDocument(clone, adapter);
        expect(cutReg.features.at(-1)?.status).toBe('ok');
        const cutSolid = cutReg.solids[0]!;
        // Cut cylinder merges seamlessly into the existing fillet cylinder (no faceted extrusion faces).
        expect(cutSolid.faces.filter((f) => f.geomType === 'cylinder')).toHaveLength(2);
        expect(cutSolid.faces.filter((f) => f.geomType === 'extrusion')).toHaveLength(0);
        expect(Math.abs(vol0 - cutSolid.volume - spandrelArea * expectedCutLen)).toBeLessThan(0.1);
      }
    }
  });
});

function nameWalls(part: Part, prefix: string): Part {
  let next = part;
  let side = 0;
  for (const face of [...part.faces()]) {
    const normal = face.normalAt();
    const role = Math.abs(normal.z) > 0.9 ? (normal.z > 0 ? 'cap.end' : 'cap.start') : `side.${side++}`;
    next = next.named(`${prefix}/xy.${role}`, { faces: face });
  }
  return next;
}

function edgeSpan(points: Float32Array, axis: 0 | 1 | 2): number {
  let min = Infinity;
  let max = -Infinity;
  for (let i = axis; i < points.length; i += 3) {
    min = Math.min(min, points[i]);
    max = Math.max(max, points[i]);
  }
  return max - min;
}

function faceCentroid(face: { positions: Float32Array }): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  let count = 0;
  for (let i = 0; i + 2 < face.positions.length; i += 3) {
    x += face.positions[i];
    y += face.positions[i + 1];
    z += face.positions[i + 2];
    count += 1;
  }
  return [x / count, y / count, z / count];
}
