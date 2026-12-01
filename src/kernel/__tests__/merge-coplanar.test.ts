import { describe, expect, it } from 'vitest';
import type { Part } from '@classcad/smlibwasm';
import { createNewDocument } from '../../core/document/types';
import { resolveTopoRef } from '../../core/naming/names';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { placementOnFace } from '../../sketch/placement';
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
