import { describe, expect, it } from 'vitest';
import { createNewDocument, type FeatureNode } from '../../core/document/types';
import { topoFaceRef } from '../../core/naming/topoRef';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { placementOnFace } from '../../sketch/placement';
import { drawnModelEdge, indexPart, SMLibKernelAdapter, type TessellatedSolid } from '../adapter';
import { regenerateDocument } from '../regen';
import { coplanarFaceGroups } from '../../viewport/coplanarFaces';

function cube(): FeatureNode[] {
  const uv = [[0, 0], [40, 0], [40, 40], [0, 40]] as [number, number][];
  return [
    outlineSketchFeature('sk_box', [uv], 'xy'),
    {
      id: 'ex_box',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Box',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('sk_box', 0, uv.length, 'xy')],
        distance: '40',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: 'body_box',
      },
      refs: {},
    },
  ];
}

function sideExtrude(id: string, sketchId: string, uv: [number, number][], distance: string): FeatureNode[] {
  const built = placementOnFace([40, 20, 20], [1, 0, 0]);
  return [
    outlineSketchFeature(sketchId, [uv], built.plane, built.placement),
    {
      id,
      type: 'solid.extrude',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        profiles: [outlineProfileRef(sketchId, 0, uv.length, built.plane, built.placement)],
        distance,
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    },
  ];
}

function facePull(face: TessellatedSolid['faces'][number], distance: string): FeatureNode {
  const signature = face.signature;
  return {
    id: 'pull',
    type: 'solid.extrude',
    typeVersion: 1,
    name: 'Pull',
    suppressed: false,
    params: {
      face: { body: 'body_box', face: face.faceName },
      distance,
      distance2: '0',
      span: 'one',
      operation: 'join',
      body: 'body_box',
    },
    refs: signature
      ? {
          face: {
            kind: 'topo',
            body: 'body_box',
            name: face.faceName,
            signature,
            policy: 'best',
          },
        }
      : {},
  };
}

function span(face: TessellatedSolid['faces'][number], axis: 0 | 1 | 2): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (let i = axis; i < face.positions.length; i += 3) {
    min = Math.min(min, face.positions[i]);
    max = Math.max(max, face.positions[i]);
  }
  return [min, max];
}

describe('a boss on the side of a cube', () => {
  it('pulls a face of the boss, including one whose name was only a mesh suffix', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const lower = [[-8, -8], [8, -8], [8, 0], [-8, 0]] as [number, number][];
    const doc = createNewDocument('Pull');
    doc.features = [...cube(), ...sideExtrude('ex_low', 'sk_low', lower, '12')];
    const built = regenerateDocument(doc, adapter);
    const again = regenerateDocument(doc, adapter);
    const solid = built.solids[0];
    expect(built.features.every((feature) => feature.status === 'ok')).toBe(true);
    expect(solid.faces.map((face) => face.faceName)).toEqual(again.solids[0].faces.map((face) => face.faceName));
    for (const face of solid.faces) {
      expect(face.faceName.startsWith('face_')).toBe(false);
      expect(face.faceName).not.toMatch(/#\d|\/open\.\d/);
      if (face.faceName) expect(solid.nameTable.faces.has(face.faceName)).toBe(true);
      else expect(solid.nameTable.unnamedFaces.length).toBeGreaterThan(0);
    }

    const end = solid.faces.find((face) => face.normals[0] > 0.9 && span(face, 0)[0] > 50);
    expect(end).toBeTruthy();
    const pulled = regenerateDocument({ ...doc, features: [...doc.features, facePull(end!, '8')] }, adapter);
    const pullReport = pulled.features.at(-1);
    expect(pullReport?.status === 'ok' || pullReport?.status === 'warning').toBe(true);
    expect(pullReport?.statusMessage ?? '').not.toMatch(/reference lost|not found|edge not found|face_\d/i);
    expect(pulled.solids[0].volume).toBeGreaterThan(solid.volume + 1000);
    const grownWalls = pulled.solids[0].faces.filter((face) => Math.abs(face.normals[1]) > 0.9 && span(face, 0)[1] > 50);
    expect(grownWalls).toHaveLength(2);
    for (const wall of grownWalls) expect(span(wall, 0)[1] - span(wall, 0)[0]).toBeGreaterThan(18);

    const wall = solid.faces.find((face) => Math.abs(face.normals[1]) > 0.9 && span(face, 0)[1] > 50);
    expect(wall).toBeTruthy();
    const grown = regenerateDocument({ ...doc, features: [...doc.features, facePull(wall!, '4')] }, adapter);
    const wallReport = grown.features.at(-1);
    expect(wallReport?.status === 'ok' || wallReport?.status === 'warning').toBe(true);
    expect(wallReport?.statusMessage ?? '').not.toMatch(/reference lost|not found|edge not found|face_\d/i);
    expect(grown.solids[0].volume).toBeGreaterThan(solid.volume + 100);
  });

  it('keeps one face on a wall that a second extrude lands flush with', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const lower = [[-8, -8], [8, -8], [8, 0], [-8, 0]] as [number, number][];
    const upper = [[-8, 0], [8, 0], [8, 8], [-8, 8]] as [number, number][];
    const doc = createNewDocument('Flush');
    doc.features = [
      ...cube(),
      ...sideExtrude('ex_low', 'sk_low', lower, '12'),
      ...sideExtrude('ex_high', 'sk_high', upper, '12'),
    ];
    const result = regenerateDocument(doc, adapter);
    expect(result.features.every((feature) => feature.status === 'ok')).toBe(true);
    const walls = result.solids[0].faces.filter((face) => Math.abs(face.normals[1]) > 0.9 && span(face, 0)[1] > 50);
    expect(walls).toHaveLength(2);
    for (const wall of walls) {
      expect(span(wall, 2)[1] - span(wall, 2)[0]).toBeGreaterThan(15);
    }

    // u = 20 sits on the cube's +Y face, so that boss wall is the cube's front.
    const flush = [[4, -10], [20, -10], [20, 2], [4, 2]] as [number, number][];
    const above = [[4, 2], [20, 2], [20, 12], [4, 12]] as [number, number][];
    const snapped = createNewDocument('Snapped');
    snapped.features = [
      ...cube(),
      ...sideExtrude('ex_low', 'sk_low', flush, '14'),
      ...sideExtrude('ex_high', 'sk_high', above, '14'),
    ];
    const joined = regenerateDocument(snapped, adapter);
    const plusY = joined.solids[0].faces.filter((face) => face.normals[1] > 0.9);
    expect(plusY).toHaveLength(1);
    expect(span(plusY[0], 0)[1]).toBeGreaterThan(50);

    // A snap can stop 0.04mm short of the face. That is still the same plane.
    const near = structuredClone(snapped);
    const high = near.features.find((feature) => feature.id === 'sk_high');
    if (high) {
      high.params = {
        ...high.params,
        outline: [[[4, 2], [19.96, 2], [19.96, 12], [4, 12]]],
      };
    }
    const almost = regenerateDocument(near, adapter);
    const almostY = almost.solids[0].faces.filter((face) => face.normals[1] > 0.9);
    expect(almost.features.at(-1)?.status).toBe('ok');
    expect(almostY).toHaveLength(1);
    expect(span(almostY[0], 0)[1]).toBeGreaterThan(50);
  });

  it('selects a split wall as one face, and a pull moves the whole wall', async () => {
    const sm = await import('@classcad/smlibwasm');
    const { Polygon, Line } = sm;
    const on = (uv: [number, number][]) => Polygon(...uv.map(([u, v]) => [u, v, 0] as [number, number, number]));
    const box = on([[0, 0], [40, 0], [40, 40], [0, 40]]).extrude(40);
    const boss = on([[40, 12], [56, 12], [56, 28], [40, 28]]).extrude(16);
    const fused = box.fuse(boss);
    const front = [...fused.faces()].find((face) => face.normalAt().y < -0.9 && face.center().x > 42)!;
    const at = front.center();
    const planeY = front.closestPoint([at.x, at.y, at.z]).y;
    const split = fused.imprint([Line([at.x, planeY, -5], [at.x, planeY, 50])]);
    const pieces = [...split.faces()].filter((face) => face.normalAt().y < -0.9 && face.center().x > 42);
    expect(pieces).toHaveLength(2);

    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const named = split.named('front', { faces: [pieces[0]] });
    const shown = adapter.tessellateSolid('body', named, indexPart(named));
    const fronts = shown.faces.filter((face) => face.normals[1] < -0.9 && span(face, 0)[1] > 45);
    expect(fronts).toHaveLength(2);
    const groups = coplanarFaceGroups(shown.faces);
    const groupOf = (face: (typeof shown.faces)[number]) => groups[shown.faces.indexOf(face)];
    expect(groupOf(fronts[0])).toBe(groupOf(fronts[1]));
    const seam = shown.edges.filter((edge) => edge.splitsCoplanar);
    expect(seam.length).toBeGreaterThan(0);
    expect(seam.every((edge) => !drawnModelEdge(edge))).toBe(true);

    const before = named.volume;
    const pulled = adapter.offsetNamedFace(named, 'front', 4).part;
    const moved = [...pulled.faces()].filter((face) => face.normalAt().y < -0.9 && face.center().x > 42);
    expect(moved).toHaveLength(1);
    expect(Math.round(pulled.volume - before)).toBe(16 * 16 * 4);
  });

  it('pulls the lower step flush with the neighboring top into one face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const step = [[-20, -20], [20, -20], [20, 0], [-20, 0]] as [number, number][];
    const doc = createNewDocument('Step');
    doc.features = [...cube(), ...sideExtrude('ex_step', 'sk_step', step, '24')];
    const built = regenerateDocument(doc, adapter);
    const low = built.solids[0].faces.find((face) => face.normals[2] > 0.9 && span(face, 2)[0] < 30);
    expect(low).toBeTruthy();
    expect(low?.faceName ?? '').not.toMatch(/face_\d|#\d|\/open\.\d/);
    const pulled = regenerateDocument(
      { ...doc, features: [...doc.features, facePull(low!, '20')] },
      adapter,
    );
    expect(pulled.features.at(-1)?.statusMessage ?? pulled.features.at(-1)?.status).toBe('ok');
    expect(Math.round(pulled.solids[0].volume)).toBe(102400);
    expect(pulled.solids[0].faces).toHaveLength(6);
    expect(pulled.solids[0].edges).toHaveLength(12);
    const top = pulled.solids[0].faces.filter((face) => face.normals[2] > 0.9);
    expect(top).toHaveLength(1);
    expect(span(top[0], 0)[1] - span(top[0], 0)[0]).toBeGreaterThan(60);
  });

  it('pulls a narrow step flush, and the same step from the other side', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const narrow = [[-8, -20], [8, -20], [8, 0], [-8, 0]] as [number, number][];
    const doc = createNewDocument('Narrow');
    doc.features = [...cube(), ...sideExtrude('ex_step', 'sk_step', narrow, '24')];
    const built = regenerateDocument(doc, adapter);
    const low = built.solids[0].faces.find((face) => face.normals[2] > 0.9 && span(face, 2)[0] < 30);
    // A snap can stop 0.04mm short. That still has to be one selectable face.
    const pulled = regenerateDocument(
      { ...doc, features: [...doc.features, facePull(low!, '19.96')] },
      adapter,
    );
    const top = pulled.solids[0].faces.filter((face) => face.normals[2] > 0.9);
    expect(pulled.features.at(-1)?.status).toBe('ok');
    expect(top).toHaveLength(1);
    expect(span(top[0], 0)[1] - span(top[0], 0)[0]).toBeGreaterThan(60);
    expect(Math.round(pulled.solids[0].volume)).toBe(79360);

    const upper = [[-8, 0], [8, 0], [8, 20], [-8, 20]] as [number, number][];
    const hung = createNewDocument('Hung');
    hung.features = [...cube(), ...sideExtrude('ex_step', 'sk_step', upper, '24')];
    const stood = regenerateDocument(hung, adapter);
    const floor = stood.solids[0].faces.find((face) => face.normals[2] < -0.9 && span(face, 2)[0] > 10);
    const dropped = regenerateDocument(
      { ...hung, features: [...hung.features, facePull(floor!, '19.96')] },
      adapter,
    );
    const bottoms = dropped.solids[0].faces.filter((face) => face.normals[2] < -0.9);
    expect(dropped.features.at(-1)?.status).toBe('ok');
    expect(bottoms).toHaveLength(1);
    expect(span(bottoms[0], 0)[1] - span(bottoms[0], 0)[0]).toBeGreaterThan(60);
    expect(Math.round(dropped.solids[0].volume)).toBe(79360);
  });

  it('pulls either side wall onto the neighboring face and makes one face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const pad = [[-8, -8], [8, -8], [8, 8], [-8, 8]] as [number, number][];
    const doc = createNewDocument('PullSides');
    doc.features = [...cube(), ...sideExtrude('ex_pad', 'sk_pad', pad, '16')];
    const built = regenerateDocument(doc, adapter);
    const pull = (sign: number) => {
      const wall = built.solids[0].faces.find((face) => face.normals[1] * sign > 0.9 && span(face, 0)[1] > 50);
      expect(wall).toBeTruthy();
      const exact = sign > 0 ? 40 - span(wall!, 1)[0] : span(wall!, 1)[0];
      const short = String(Math.round((exact - 0.6) * 1000) / 1000);
      const pulled = regenerateDocument({ ...doc, features: [...doc.features, facePull(wall!, short)] }, adapter);
      expect(pulled.features.at(-1)?.status === 'ok' || pulled.features.at(-1)?.status === 'warning').toBe(true);
      const walls = pulled.solids[0].faces.filter((face) => face.normals[1] * sign > 0.9);
      expect(walls).toHaveLength(1);
      expect(span(walls[0], 0)[1] - span(walls[0], 0)[0]).toBeGreaterThan(50);
      const groups = coplanarFaceGroups(pulled.solids[0].faces);
      const index = pulled.solids[0].faces.indexOf(walls[0]);
      expect(pulled.solids[0].faces.filter((_, i) => groups[i] === groups[index])).toHaveLength(1);
    };
    pull(1);
    pull(-1);
  });

  it('pulls all 4 side faces of a smaller boss flush with the host cube into 6 faces and 12 unsegmented edges', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const pad = [[-10, -10], [10, -10], [10, 10], [-10, 10]] as [number, number][];
    const doc = createNewDocument('FourSides');
    doc.features = [...cube(), ...sideExtrude('ex_pad', 'sk_pad', pad, '16')];
    let current = doc;
    // Pull +Y, -Y, +Z, -Z boss walls flush with the 40x40x40 cube (x in [40, 56], y in [0, 40], z in [0, 40])
    const targets: { axis: 1 | 2; sign: 1 | -1; goal: number }[] = [
      { axis: 1, sign: 1, goal: 40 },
      { axis: 1, sign: -1, goal: 0 },
      { axis: 2, sign: 1, goal: 40 },
      { axis: 2, sign: -1, goal: 0 },
    ];
    for (const target of targets) {
      const state = regenerateDocument(current, adapter);
      const wall = state.solids[0].faces.find(
        (face) => face.normals[target.axis] * target.sign > 0.9 && span(face, 0)[1] > 50,
      );
      expect(wall).toBeTruthy();
      const [lo, hi] = span(wall!, target.axis);
      const dist = target.sign > 0 ? target.goal - hi : lo - target.goal;
      current = {
        ...current,
        features: [...current.features, facePull(wall!, String(dist))],
      };
    }
    const final = regenerateDocument(current, adapter);
    const solid = final.solids[0];
    expect(solid.faces).toHaveLength(6);
    expect(solid.edges.filter((e) => !e.isSeam && !e.splitsCoplanar)).toHaveLength(12);
    expect(Math.round(solid.volume)).toBe(56 * 40 * 40);
  });

  it('pulls all 4 side faces of a filleted boss flush without resizing the host cube or leaving seams', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const pad = [[-10, -10], [10, -10], [10, 10], [-10, 10]] as [number, number][];
    const doc = createNewDocument('FilletedBoss');
    doc.features = [...cube(), ...sideExtrude('ex_pad', 'sk_pad', pad, '16')];
    const pre = regenerateDocument(doc, adapter);
    const farEdge = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const ys = [e.points[1], e.points[e.points.length - 2]];
      return Math.min(...xs) > 55 && Math.min(...ys) > 29 && Math.max(...ys) < 31;
    });
    expect(farEdge).toBeTruthy();
    const edgeSig = pre.solids[0].nameTable.edges.get(farEdge!.edgeName)!.signature;
    let current = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'fil_far',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet',
          suppressed: false,
          params: {
            radius: '3mm',
          },
          refs: {
            edges: [topoFaceRef('body_box', farEdge!.edgeName, edgeSig)],
          },
        } as FeatureNode,
      ],
    };

    const targets: { axis: 1 | 2; sign: 1 | -1; goal: number }[] = [
      { axis: 1, sign: 1, goal: 40 },
      { axis: 1, sign: -1, goal: 0 },
      { axis: 2, sign: 1, goal: 40 },
      { axis: 2, sign: -1, goal: 0 },
    ];
    for (const target of targets) {
      const state = regenerateDocument(current, adapter);
      const wall = state.solids[0].faces.find(
        (face) => face.geomType === 'plane' && face.normals[target.axis] * target.sign > 0.9 && span(face, 0)[1] > 50,
      );
      expect(wall).toBeTruthy();
      const [lo, hi] = span(wall!, target.axis);
      const dist = target.sign > 0 ? target.goal - hi : lo - target.goal;
      current = {
        ...current,
        features: [...current.features, facePull(wall!, String(dist))],
      };
    }

    const final = regenerateDocument(current, adapter);
    const solid = final.solids[0];
    // Host cube must stay within x in [0, 56], y in [0, 40], z in [0, 40]
    for (const f of solid.faces) {
      expect(span(f, 0)[0]).toBeGreaterThanOrEqual(-0.01);
      expect(span(f, 0)[1]).toBeLessThanOrEqual(56.01);
      expect(span(f, 1)[0]).toBeGreaterThanOrEqual(-0.01);
      expect(span(f, 1)[1]).toBeLessThanOrEqual(40.01);
      expect(span(f, 2)[0]).toBeGreaterThanOrEqual(-0.01);
      expect(span(f, 2)[1]).toBeLessThanOrEqual(40.01);
    }
    // 6 planar faces + 1 fillet round = 7 faces, no segmented coplanar faces or seams
    expect(solid.faces).toHaveLength(7);
    expect(solid.faces.filter((f) => f.geomType !== 'plane')).toHaveLength(1);
    expect(solid.edges.some((e) => e.splitsCoplanar)).toBe(false);
  });

  it('keeps the fillet when pulling a wall adjacent to a side-top fillet or pulling +Z before +Y', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const pad = [[-10, -10], [10, -10], [10, 10], [-10, 10]] as [number, number][];
    const doc = createNewDocument('FilletedBossOrders');
    doc.features = [...cube(), ...sideExtrude('ex_pad', 'sk_pad', pad, '16')];
    const pre = regenerateDocument(doc, adapter);

    const farEdge = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const ys = [e.points[1], e.points[e.points.length - 2]];
      return Math.min(...xs) > 55 && Math.min(...ys) > 29 && Math.max(...ys) < 31;
    })!;
    const farTopEdge = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const zs = [e.points[2], e.points[e.points.length - 1]];
      return Math.min(...xs) > 55 && Math.min(...zs) > 29 && Math.max(...zs) < 31;
    })!;
    const farSig = pre.solids[0].nameTable.edges.get(farEdge.edgeName)!.signature;
    const farTopSig = pre.solids[0].nameTable.edges.get(farTopEdge.edgeName)!.signature;

    // 2 fillets meeting at corner (56, 30, 30), pull +Y
    const doc2F: typeof doc = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'fil_2',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet',
          suppressed: false,
          params: { radius: '3mm' },
          refs: {
            edges: [
              topoFaceRef('body_box', farEdge.edgeName, farSig),
              topoFaceRef('body_box', farTopEdge.edgeName, farTopSig),
            ],
          },
        } as FeatureNode,
      ],
    };
    const state2F0 = regenerateDocument(doc2F, adapter);
    const yWall2F = state2F0.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[1] > 0.9 && span(f, 0)[1] > 50)!;
    const state2F1 = regenerateDocument({ ...doc2F, features: [...doc2F.features, facePull(yWall2F, '10')] }, adapter);

    // 1 fillet on farEdge, pull -Y flush FIRST, then +Y flush SECOND
    const doc1F: typeof doc = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'fil_1',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet',
          suppressed: false,
          params: { radius: '3mm' },
          refs: { edges: [topoFaceRef('body_box', farEdge.edgeName, farSig)] },
        } as FeatureNode,
      ],
    };
    const state1F0 = regenerateDocument(doc1F, adapter);
    const negYWall = state1F0.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[1] < -0.9 && span(f, 0)[1] > 50)!;
    const docAfterNegY = { ...doc1F, features: [...doc1F.features, facePull(negYWall, '10')] };
    const stateAfterNegY = regenerateDocument(docAfterNegY, adapter);
    const posYWall = stateAfterNegY.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[1] > 0.9 && span(f, 0)[1] > 50)!;
    const stateAfterPosY = regenerateDocument({ ...docAfterNegY, features: [...docAfterNegY.features, facePull(posYWall, '10')] }, adapter);

    expect(stateAfterPosY.solids[0].faces.filter((f) => f.geomType !== 'plane')).toHaveLength(1);
    expect(state2F1.solids[0].faces.filter((f) => f.geomType !== 'plane')).toHaveLength(2);
  });

  it('reproduces image.png (arc seam) and image_2.png (top pull with corner fillets)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const pad = [[-10, -10], [10, -10], [10, 10], [-10, 10]] as [number, number][];
    const doc = createNewDocument('ReproImages');
    doc.features = [...cube(), ...sideExtrude('ex_pad', 'sk_pad', pad, '16')];
    const pre = regenerateDocument(doc, adapter);

    const topFar = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const zs = [e.points[2], e.points[e.points.length - 1]];
      return Math.min(...xs) > 55 && Math.min(...zs) > 29 && Math.max(...zs) < 31;
    })!;
    const botFar = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const zs = [e.points[2], e.points[e.points.length - 1]];
      return Math.min(...xs) > 55 && Math.min(...zs) > 9 && Math.max(...zs) < 11;
    })!;
    const rightFar = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const ys = [e.points[1], e.points[e.points.length - 2]];
      return Math.min(...xs) > 55 && Math.min(...ys) > 29 && Math.max(...ys) < 31;
    })!;
    const leftFar = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const ys = [e.points[1], e.points[e.points.length - 2]];
      return Math.min(...xs) > 55 && Math.min(...ys) > 9 && Math.max(...ys) < 11;
    })!;
    const docAll4 = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'fil_4',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet',
          suppressed: false,
          params: { radius: '3mm' },
          refs: {
            edges: [topFar, botFar, rightFar, leftFar].map((e) =>
              topoFaceRef('body_box', e.edgeName, pre.solids[0].nameTable.edges.get(e.edgeName)!.signature),
            ),
          },
        } as FeatureNode,
      ],
    };
    const c0 = regenerateDocument(docAll4, adapter);
    const yPos4 = c0.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[1] > 0.9 && span(f, 0)[1] > 50)!;
    const c1 = regenerateDocument({ ...docAll4, features: [...docAll4.features, facePull(yPos4, '10')] }, adapter);
    const c1Rounds = c1.solids[0].faces.filter((f) => f.geomType !== 'plane');
    expect(c1Rounds).toHaveLength(4);
    expect(c1Rounds.every((f) => f.geomType === 'cylinder')).toBe(true);
    expect(c1.solids[0].edges.some((e) => e.splitsCoplanar)).toBe(false);

    const zPos4 = c1.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[2] > 0.9 && span(f, 0)[1] > 50)!;
    const c2 = regenerateDocument({ ...docAll4, features: [...docAll4.features, facePull(yPos4, '10'), facePull(zPos4, '5')] }, adapter);
    const c2Rounds = c2.solids[0].faces.filter((f) => f.geomType !== 'plane');
    expect(c2Rounds).toHaveLength(4);
    expect(Math.max(...c2Rounds.map((f) => span(f, 2)[1]))).toBeCloseTo(35, 1);
  }, 20000);

  it('pulls a boss with 3-way corner-sphere fillets on +Y and +Z quickly without hanging or resizing the host cube', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const pad = [[-10, -10], [10, -10], [10, 10], [-10, 10]] as [number, number][];
    const doc = createNewDocument('CornerSphereBoss');
    doc.features = [...cube(), ...sideExtrude('ex_pad', 'sk_pad', pad, '16')];
    const pre = regenerateDocument(doc, adapter);

    const findEdge = (pred: (x: [number, number], y: [number, number], z: [number, number]) => boolean) =>
      pre.solids[0].edges.find((e) => {
        const xs: [number, number] = [Math.min(e.points[0], e.points[e.points.length - 3]), Math.max(e.points[0], e.points[e.points.length - 3])];
        const ys: [number, number] = [Math.min(e.points[1], e.points[e.points.length - 2]), Math.max(e.points[1], e.points[e.points.length - 2])];
        const zs: [number, number] = [Math.min(e.points[2], e.points[e.points.length - 1]), Math.max(e.points[2], e.points[e.points.length - 1])];
        return pred(xs, ys, zs);
      })!;

    const edges = [
      findEdge((x, _y, z) => x[0] > 55 && z[0] > 29), // topFar
      findEdge((x, _y, z) => x[0] > 55 && z[1] < 11), // botFar
      findEdge((x, y, _z) => x[0] > 55 && y[1] < 11), // leftFar
      findEdge((x, y, _z) => x[0] > 55 && y[0] > 29), // rightFar
      findEdge((x, y, z) => x[0] > 39 && x[1] > 55 && y[1] < 11 && z[0] > 29), // leftTop
      findEdge((x, y, z) => x[0] > 39 && x[1] > 55 && y[1] < 11 && z[1] < 11), // leftBot
    ];

    const docSphere = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'fil_sphere',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet',
          suppressed: false,
          params: { radius: '3mm' },
          refs: {
            edges: edges.map((e) => topoFaceRef('body_box', e.edgeName, pre.solids[0].nameTable.edges.get(e.edgeName)!.signature)),
          },
        } as FeatureNode,
      ],
    };

    const s0 = regenerateDocument(docSphere, adapter);
    expect(s0.solids[0].faces.some((f) => f.geomType === 'sphere')).toBe(true);

    const yPos = s0.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[1] > 0.9 && span(f, 0)[1] > 50)!;
    const s1 = regenerateDocument({ ...docSphere, features: [...docSphere.features, facePull(yPos, '10')] }, adapter);
    for (const f of s1.solids[0].faces) {
      expect(span(f, 0)[1]).toBeLessThanOrEqual(56.01);
      expect(span(f, 1)[1]).toBeLessThanOrEqual(40.01);
    }

    const zPos = s1.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[2] > 0.9 && span(f, 0)[1] > 50)!;
    const s2 = regenerateDocument({ ...docSphere, features: [...docSphere.features, facePull(yPos, '10'), facePull(zPos, '5')] }, adapter);
    const s2Rounds = s2.solids[0].faces.filter((f) => f.geomType !== 'plane');
    expect(s2Rounds).toHaveLength(8);
    expect(s2Rounds.every((f) => f.geomType === 'cylinder' || f.geomType === 'sphere')).toBe(true);
    expect(Math.max(...s2Rounds.map((f) => span(f, 2)[1]))).toBeCloseTo(35, 1);
    for (const f of s2.solids[0].faces) {
      expect(span(f, 0)[1]).toBeLessThanOrEqual(56.01);
      expect(span(f, 1)[1]).toBeLessThanOrEqual(40.01);
    }
  });

  it('pulls the sharp bottom face of a boss down even when vertical fillets end on it', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const pad = [[-10, -10], [10, -10], [10, 10], [-10, 10]] as [number, number][];
    const doc = createNewDocument('BottomPullWithVertFillet');
    doc.features = [...cube(), ...sideExtrude('ex_pad', 'sk_pad', pad, '16')];
    const pre = regenerateDocument(doc, adapter);

    const vertEdge = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const ys = [e.points[1], e.points[e.points.length - 2]];
      return Math.min(...xs) > 55 && Math.max(...ys) < 11;
    })!;
    const topEdge = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const zs = [e.points[2], e.points[e.points.length - 1]];
      return Math.min(...xs) > 55 && Math.min(...zs) > 29;
    })!;
    const docF = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'fil_v',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet',
          suppressed: false,
          params: { radius: '3mm' },
          refs: {
            edges: [
              topoFaceRef('body_box', vertEdge.edgeName, pre.solids[0].nameTable.edges.get(vertEdge.edgeName)!.signature),
              topoFaceRef('body_box', topEdge.edgeName, pre.solids[0].nameTable.edges.get(topEdge.edgeName)!.signature),
            ],
          },
        } as FeatureNode,
      ],
    };
    const s0 = regenerateDocument(docF, adapter);
    const botFace = s0.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 0)[1] > 50)!;
    const s1 = regenerateDocument({ ...docF, features: [...docF.features, facePull(botFace, '3.4')] }, adapter);
    expect(s1.features.at(-1)?.status).not.toBe('error');
    const botAfter = s1.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 0)[1] > 50)!;
    expect(span(botAfter, 2)[0]).toBeCloseTo(6.6, 1);
  });

  it('pulls a wall with an inside concave fillet without slicing the fillet', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('InsideFilletPull');
    const lProfile = [[0, 0], [40, 0], [40, 15], [20, 15], [20, 40], [0, 40]] as [number, number][];
    doc.features = [
      outlineSketchFeature('sk_l', [lProfile], 'xz'),
      {
        id: 'ex_l',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'L',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_l', 0, lProfile.length, 'xz')],
          distance: '40',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_box',
        },
        refs: {},
      },
    ];
    const pre = regenerateDocument(doc, adapter);
    const innerEdge = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const zs = [e.points[2], e.points[e.points.length - 1]];
      return Math.abs(xs[0] - 20) < 0.1 && Math.abs(xs[1] - 20) < 0.1 && Math.abs(zs[0] - 15) < 0.1 && Math.abs(zs[1] - 15) < 0.1;
    })!;
    const topEdge = pre.solids[0].edges.find((e) => {
      const xs = [e.points[0], e.points[e.points.length - 3]];
      const zs = [e.points[2], e.points[e.points.length - 1]];
      return Math.abs(xs[0] - 20) < 0.1 && Math.abs(xs[1] - 20) < 0.1 && Math.abs(zs[0] - 40) < 0.1 && Math.abs(zs[1] - 40) < 0.1;
    })!;
    const docF = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'fil_l',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet',
          suppressed: false,
          params: { radius: '3mm' },
          refs: {
            edges: [
              topoFaceRef('body_box', innerEdge.edgeName, pre.solids[0].nameTable.edges.get(innerEdge.edgeName)!.signature),
              topoFaceRef('body_box', topEdge.edgeName, pre.solids[0].nameTable.edges.get(topEdge.edgeName)!.signature),
            ],
          },
        } as FeatureNode,
      ],
    };
    const s0 = regenerateDocument(docF, adapter);
    const wall = s0.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[0] > 0.9 && span(f, 2)[1] > 30)!;
    const s1 = regenerateDocument({ ...docF, features: [...docF.features, facePull(wall, '9.6')] }, adapter);
    expect(s1.features.at(-1)?.status).not.toBe('error');
    const rounds = s1.solids[0].faces.filter((f) => f.geomType !== 'plane');
    expect(rounds).toHaveLength(2);
    expect(Math.max(...rounds.map((f) => span(f, 0)[1]))).toBeCloseTo(32.6, 1);
  });

  it('merges coaxial fillet segments cleanly without a vertical seam when pulling +Y', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const pad = [[-10, -10], [10, -10], [10, 10], [-10, 10]] as [number, number][];
    const doc = createNewDocument('SegmentedFilletRepro');
    doc.features = [...cube(), ...sideExtrude('ex_pad', 'sk_pad', pad, '16')];
    const pre = regenerateDocument(doc, adapter);

    const findEdge = (pred: (x: [number, number], y: [number, number], z: [number, number]) => boolean) =>
      pre.solids[0].edges.find((e) => {
        const xs: [number, number] = [Math.min(e.points[0], e.points[e.points.length - 3]), Math.max(e.points[0], e.points[e.points.length - 3])];
        const ys: [number, number] = [Math.min(e.points[1], e.points[e.points.length - 2]), Math.max(e.points[1], e.points[e.points.length - 2])];
        const zs: [number, number] = [Math.min(e.points[2], e.points[e.points.length - 1]), Math.max(e.points[2], e.points[e.points.length - 1])];
        return pred(xs, ys, zs);
      })!;

    const edges = [
      findEdge((x, _y, z) => x[0] > 55 && z[0] > 29), // topFar
      findEdge((x, y, z) => x[0] > 39 && x[1] > 55 && y[1] < 11 && z[0] > 29), // leftTop
      findEdge((x, y, z) => x[0] > 39 && x[1] > 55 && y[0] > 29 && z[0] > 29), // rightTop
      findEdge((x, y, _z) => x[0] > 55 && y[1] < 11), // leftFar
    ];
    const docF = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'fil_seg',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet',
          suppressed: false,
          params: { radius: '3mm' },
          refs: {
            edges: edges.map((e) => topoFaceRef('body_box', e.edgeName, pre.solids[0].nameTable.edges.get(e.edgeName)!.signature)),
          },
        } as FeatureNode,
      ],
    };
    const s0 = regenerateDocument(docF, adapter);
    const zNeg = s0.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 0)[1] > 50)!;
    const s1 = regenerateDocument({ ...docF, features: [...docF.features, facePull(zNeg, '5')] }, adapter);
    const yPos = s1.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[1] > 0.9 && span(f, 0)[1] > 50)!;
    const s2 = regenerateDocument({ ...docF, features: [...docF.features, facePull(zNeg, '5'), facePull(yPos, '6')] }, adapter);
    const rounds = s2.solids[0].faces.filter((f) => f.geomType !== 'plane');
    console.log('rounds after -Z then +Y pull:', rounds.map((f) => [f.geomType, span(f, 0), span(f, 1), span(f, 2)]));
    // 4 original fillets + 1 corner sphere = 5 round faces, no segmented duplicates
    expect(rounds).toHaveLength(5);
  });

  it('pulls a filleted U-handle face on an imported STEP body without pulling the tall housing behind it', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    // Tall housing [0..20, 0..20, 0..20] + U-handle tab sticking out to -Z (z in [-8, 0], height y in [0, 2])
    const housing = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-10, 0], [10, 0], [10, 20], [-10, 20]], holes: [] }],
      { start: 0, end: 20, both: false },
    );
    const strapSolid = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 1, 0] },
      [
        {
          uv: [[-10, 0], [10, 0], [10, 8], [-10, 8]],
          holes: [[[-8, 2], [8, 2], [8, 6], [-8, 6]]],
        },
      ],
      { start: 0, end: 2, both: false },
    );
    const combined = adapter.fuse(housing, strapSolid);
    const part = (combined as any).__part ?? combined;
    const cornerEdges = [...part.edges()].filter((e: any) => {
      const bb = e.bbox();
      return Math.abs(bb.max.z + 8) < 0.05 && Math.abs(bb.max.x - bb.min.x) < 0.05 && Math.abs(bb.max.y - 2) < 0.05;
    });
    const filleted = cornerEdges.length > 0 ? part.fillet(cornerEdges, 2) : part;
    const stepText = adapter.exportShapesToFile([filleted], 'strap.step', { unit: 'mm', name: 'strap' });
    const stepBase64 = Buffer.from(stepText as string, 'utf8').toString('base64');

    const baseDoc = createNewDocument('StrapPull');
    baseDoc.features = [
      {
        id: 'imp_strap',
        type: 'solid.import',
        typeVersion: 1,
        name: 'Import Strap',
        suppressed: false,
        params: { filename: 'strap.step', dataBase64: stepBase64, body: 'body_strap' },
        refs: {},
      },
    ];
    const imported = regenerateDocument(baseDoc, adapter);
    const solid = imported.solids[0];
    const frontFace = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 2)[0] < -7.5,
    )!;
    expect(frontFace).toBeTruthy();

    const pullDoc = {
      ...baseDoc,
      features: [
        ...baseDoc.features,
        {
          ...facePull(frontFace, '15'),
          params: {
            face: { body: solid.bodyId, face: frontFace.faceName, at: frontFace.signature?.centroid ?? [0, 1, -8] },
            distance: '15',
            distance2: '0',
            span: 'one',
            operation: 'join',
            body: solid.bodyId,
          },
          refs: frontFace.signature
            ? {
                face: {
                  kind: 'topo' as const,
                  body: solid.bodyId,
                  name: frontFace.faceName,
                  signature: frontFace.signature,
                  policy: 'best' as const,
                },
              }
            : {},
        },
      ],
    };
    const after = regenerateDocument(pullDoc, adapter);
    expect(after.features.at(-1)?.status).toBe('ok');
    // Moving only the 20x2 front wall and its R=4 boundary fillets forward 15mm
    // adds 40 * 15 = 600 mm^3 without elongating the inner slot or pulling the tall 20mm housing.
    expect(after.solids[0].volume - solid.volume).toBeGreaterThan(580);
    expect(after.solids[0].volume - solid.volume).toBeLessThan(620);
    const slotNormalZ = -Math.sign(frontFace.normals[2]);
    const beforeSlotZ = solid.faces
      .filter((f) => f.geomType === 'plane' && f.normals[2] * slotNormalZ > 0.9 && span(f, 1)[1] <= 2.1)
      .map((f) => span(f, 2)[0]);
    expect(beforeSlotZ.length).toBeGreaterThan(0);
    const afterSlotFaces = after.solids[0].faces.filter(
      (f) => f.geomType === 'plane' && f.normals[2] * slotNormalZ > 0.9 && span(f, 1)[1] <= 2.1,
    );
    for (const bz of beforeSlotZ) {
      expect(afterSlotFaces.some((f) => Math.abs(span(f, 2)[0] - bz) < 0.05)).toBe(true);
    }
    for (const f of after.solids[0].faces) {
      for (let i = 0; i < f.positions.length; i += 3) {
        if (f.positions[i + 1] > 3) {
          expect(f.positions[i + 2]).toBeGreaterThan(-0.1);
        }
      }
    }

    // Pulling the inner slot wall (with only forward concave corner fillets, seat >= 0)
    // must bring those concave fillets along instead of stepping only the flat center.
    const slotWall = afterSlotFaces.find((f) => Math.abs(span(f, 0)[1] - span(f, 0)[0]) > 5)!;
    const slotWallZ = span(slotWall, 2)[0];
    const slotPullDoc = {
      ...pullDoc,
      features: [
        ...pullDoc.features,
        {
          ...facePull(slotWall, '-5'),
          params: {
            face: {
              body: solid.bodyId,
              face: slotWall.faceName,
              at: slotWall.signature?.centroid ?? [0, 1, slotWallZ],
            },
            distance: '-5',
            distance2: '0',
            span: 'one',
            operation: 'cut',
            body: solid.bodyId,
          },
          refs: slotWall.signature
            ? {
                face: {
                  kind: 'topo' as const,
                  body: solid.bodyId,
                  name: slotWall.faceName,
                  signature: slotWall.signature,
                  policy: 'best' as const,
                },
              }
            : {},
        },
      ],
    };
    const afterSlot = regenerateDocument(slotPullDoc, adapter);
    expect(afterSlot.features.at(-1)?.status).toBe('ok');
    expect(afterSlot.solids[0].faces).toHaveLength(after.solids[0].faces.length);
    const movedSlot = afterSlot.solids[0].faces.filter(
      (f) => f.geomType === 'plane' && f.normals[2] * slotNormalZ > 0.9 && span(f, 1)[1] <= 2.1,
    );
    expect(movedSlot.some((f) => Math.abs(span(f, 2)[0] - (slotWallZ - 5)) < 0.05)).toBe(true);
  });

  it('pulls a filleted outer housing wall (+ and -) without dragging an inner pocket wall closer than seat', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    // Outer housing [X in -14..14, Y in 0..20, Z in 0..20] with inner pocket open at Z=20..2 (pocket back wall at Z=2, 2mm behind Z=0 outer wall)
    const housing = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-14, 0], [14, 0], [14, 20], [-14, 20]], holes: [] }],
      { start: 0, end: 20, both: false },
    );
    const pocket = adapter.extrudeProfiles(
      { origin: [0, 0, 2], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-11, 2], [11, 2], [11, 20], [-11, 20]], holes: [] }],
      { start: 0, end: 18, both: false },
    );
    const tab = adapter.extrudeProfiles(
      { origin: [0, 0, -6], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-10, 0], [10, 0], [10, 2], [-10, 2]], holes: [] }],
      { start: 0, end: 7, both: false },
    );
    const housingPart = (housing as any).__part ?? housing;
    const cornerEdges = [...housingPart.edges()].filter((e: any) => {
      const bb = e.bbox();
      return Math.abs(bb.min.z) < 0.05 && Math.abs(bb.max.z) < 0.05 && Math.abs(Math.abs(bb.min.x) - 14) < 0.05 && bb.max.y - bb.min.y > 15;
    });
    const filletedHousing = cornerEdges.length > 0 ? housingPart.fillet(cornerEdges, 6) : housingPart;
    const hollowed = adapter.cut(filletedHousing, pocket);
    const combined = adapter.fuse(hollowed, tab);
    const stepText = adapter.exportShapesToFile([combined], 'pocket_housing.step', { unit: 'mm', name: 'housing' });
    const dataBase64 = Buffer.from(stepText as string, 'utf8').toString('base64');

    const baseDoc = createNewDocument('PocketHousingPull');
    baseDoc.features = [
      {
        id: 'imp_housing',
        type: 'solid.import',
        typeVersion: 1,
        name: 'Import Housing',
        suppressed: false,
        params: { filename: 'pocket_housing.step', dataBase64, body: 'body_h' },
        refs: {},
      },
    ];
    const imported = regenerateDocument(baseDoc, adapter);
    const solid = imported.solids[0];
    const frontWall = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] > 15 && span(f, 2)[0] < 0.1,
    )!;
    expect(frontWall).toBeTruthy();

    for (const dist of ['3', '-0.8']) {
      const pullDoc = {
        ...baseDoc,
        features: [
          ...baseDoc.features,
          {
            id: 'pull_front',
            type: 'solid.extrude',
            typeVersion: 1,
            name: 'PullFront',
            suppressed: false,
            params: {
              face: {
                body: solid.bodyId,
                face: frontWall.faceName,
                at: frontWall.signature?.centroid ?? [0, 10, 0],
              },
              distance: dist,
              distance2: '0',
              span: 'one',
              operation: Number(dist) < 0 ? 'cut' : 'join',
              body: solid.bodyId,
            },
            refs: frontWall.signature
              ? {
                  face: {
                    kind: 'topo' as const,
                    body: solid.bodyId,
                    name: frontWall.faceName,
                    signature: frontWall.signature,
                    policy: 'best' as const,
                  },
                }
              : {},
          },
        ],
      };
      const out = regenerateDocument(pullDoc, adapter);
      expect(out.features.at(-1)?.status).toBe('ok');
      expect(out.solids).toHaveLength(1);
      const resSolid = out.solids[0];
      const innerPocketWall = resSolid.faces.find(
        (f) => f.geomType === 'plane' && f.normals[2] > 0.9 && span(f, 1)[1] > 15 && span(f, 2)[0] < 5,
      );
      expect(innerPocketWall).toBeTruthy();
      // Inner pocket back wall at Z = 2 must remain stationary when pulling outer wall (Z = 0 -> -3 or +0.8)
      expect(Math.abs(span(innerPocketWall!, 2)[0] - 2)).toBeLessThan(0.05);
      const movedFront = resSolid.faces.find(
        (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] > 15 && span(f, 2)[0] < 5,
      );
      expect(movedFront).toBeTruthy();
      expect(Math.abs(span(movedFront!, 2)[0] - -Number(dist))).toBeLessThan(0.05);
    }
  });

  it('pulls a closed-loop concave-filleted pocket wall inward and outward cleanly without leaving steps', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    // Block X in [-16..16], Y in [0..12], Z in [-14..2] with through-Y pocket X in [-10..10], Z in [-10..0] filleted R=3 on all 4 Z corners
    const outer = adapter.extrudeProfiles(
      { origin: [0, 0, -14], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-16, 0], [16, 0], [16, 12], [-16, 12]], holes: [] }],
      { start: 0, end: 16, both: false },
    );
    const slot = adapter.extrudeProfiles(
      { origin: [0, 0, -10], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-10, 0], [10, 0], [10, 12], [-10, 12]], holes: [] }],
      { start: 0, end: 10, both: false },
    );
    const pocketPart = ((adapter.cut(outer, slot) as any).__part ?? adapter.cut(outer, slot));
    const slotEdges = [...pocketPart.edges()].filter((e: any) => {
      const bb = e.bbox();
      return Math.abs(Math.abs(bb.min.x) - 10) < 0.05 && (Math.abs(bb.min.z) < 0.05 || Math.abs(bb.min.z + 10) < 0.05) && bb.max.y - bb.min.y > 10;
    });
    const filletedPocket = slotEdges.length > 0 ? pocketPart.fillet(slotEdges, 3) : pocketPart;
    const stepText = adapter.exportShapesToFile([filletedPocket], 'closed_pocket.step', { unit: 'mm', name: 'pocket' });
    const dataBase64 = Buffer.from(stepText as string, 'utf8').toString('base64');

    const baseDoc = createNewDocument('ClosedPocketPull');
    baseDoc.features = [
      {
        id: 'imp_cp',
        type: 'solid.import',
        typeVersion: 1,
        name: 'Import Pocket',
        suppressed: false,
        params: { filename: 'closed_pocket.step', dataBase64, body: 'body_cp' },
        refs: {},
      },
    ];
    const imported = regenerateDocument(baseDoc, adapter);
    const solid = imported.solids[0];
    // Back pocket wall at Z = 0, normal [0, 0, -1] (pointing into the pocket in -Z)
    const backWall = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 2)[0] > -0.1 && span(f, 2)[1] < 0.1,
    )!;
    expect(backWall).toBeTruthy();

    for (const dist of ['1', '3.5', '-1']) {
      const pullDoc = {
        ...baseDoc,
        features: [
          ...baseDoc.features,
          {
            id: 'pull_cp',
            type: 'solid.extrude',
            typeVersion: 1,
            name: 'PullBackWall',
            suppressed: false,
            params: {
              face: {
                body: solid.bodyId,
                face: backWall.faceName,
                at: backWall.signature?.centroid ?? [0, 6, 0],
              },
              distance: dist,
              distance2: '0',
              span: 'one',
              operation: Number(dist) < 0 ? 'cut' : 'join',
              body: solid.bodyId,
            },
            refs: backWall.signature
              ? {
                  face: {
                    kind: 'topo' as const,
                    body: solid.bodyId,
                    name: backWall.faceName,
                    signature: backWall.signature,
                    policy: 'best' as const,
                  },
                }
              : {},
          },
        ],
      };
      const out = regenerateDocument(pullDoc, adapter);
      expect(out.features.at(-1)?.status).toBe('ok');
      expect(out.solids).toHaveLength(1);
      const resSolid = out.solids[0];
      const movedBack = resSolid.faces.find(
        (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 2)[0] > -8 && span(f, 2)[0] < 2,
      );
      expect(movedBack).toBeTruthy();
      expect(Math.abs(span(movedBack!, 2)[0] - -Number(dist))).toBeLessThan(0.05);
      // Side walls at X = +-10 must stay cleanly rounded (no sharp step extrusion)
      const cylBlends = resSolid.faces.filter((f) => f.geomType === 'cylinder');
      expect(cylBlends.length).toBe(4);
    }

    // Chained near-touching (+1 -> +2.5) then pull deeper (-1): straight side walls must stay flat (no sliver bumps)
    const seqDoc = createNewDocument('ConcaveChainFlat');
    seqDoc.features = [...baseDoc.features];
    const step1 = regenerateDocument(
      {
        ...seqDoc,
        features: [
          ...seqDoc.features,
          {
            ...facePull(backWall, '1'),
            params: {
              face: { body: solid.bodyId, face: backWall.faceName, at: backWall.signature?.centroid ?? [0, 6, 0] },
              distance: '1',
              distance2: '0',
              span: 'one',
              operation: 'join',
              body: solid.bodyId,
            },
            refs: backWall.signature ? { face: { kind: 'topo' as const, body: solid.bodyId, name: backWall.faceName, signature: backWall.signature, policy: 'best' as const } } : {},
          },
        ],
      },
      adapter,
    );
    const bw1 = step1.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[2] < -0.9 && Math.abs(span(f, 2)[0] - -1) < 0.05)!;
    const step2 = regenerateDocument(
      {
        ...baseDoc,
        features: [
          ...baseDoc.features,
          {
            id: 'c1',
            type: 'solid.extrude',
            typeVersion: 1,
            name: 'c1',
            suppressed: false,
            params: { face: { body: solid.bodyId, face: backWall.faceName, at: backWall.signature?.centroid ?? [0, 6, 0] }, distance: '1', distance2: '0', span: 'one', operation: 'join', body: solid.bodyId },
            refs: backWall.signature ? { face: { kind: 'topo' as const, body: solid.bodyId, name: backWall.faceName, signature: backWall.signature, policy: 'best' as const } } : {},
          },
          {
            id: 'c2',
            type: 'solid.extrude',
            typeVersion: 1,
            name: 'c2',
            suppressed: false,
            params: { face: { body: solid.bodyId, face: bw1.faceName, at: bw1.signature?.centroid ?? [0, 6, -1] }, distance: '2.5', distance2: '0', span: 'one', operation: 'join', body: solid.bodyId },
            refs: bw1.signature ? { face: { kind: 'topo' as const, body: solid.bodyId, name: bw1.faceName, signature: bw1.signature, policy: 'best' as const } } : {},
          },
        ],
      },
      adapter,
    );
    const bw2 = step2.solids[0].faces.find((f) => f.geomType === 'plane' && f.normals[2] < -0.9 && Math.abs(span(f, 2)[0] - -3.5) < 0.05)!;
    const step3 = regenerateDocument(
      {
        ...baseDoc,
        features: [
          ...baseDoc.features,
          {
            id: 'c1',
            type: 'solid.extrude',
            typeVersion: 1,
            name: 'c1',
            suppressed: false,
            params: { face: { body: solid.bodyId, face: backWall.faceName, at: backWall.signature?.centroid ?? [0, 6, 0] }, distance: '1', distance2: '0', span: 'one', operation: 'join', body: solid.bodyId },
            refs: backWall.signature ? { face: { kind: 'topo' as const, body: solid.bodyId, name: backWall.faceName, signature: backWall.signature, policy: 'best' as const } } : {},
          },
          {
            id: 'c2',
            type: 'solid.extrude',
            typeVersion: 1,
            name: 'c2',
            suppressed: false,
            params: { face: { body: solid.bodyId, face: bw1.faceName, at: bw1.signature?.centroid ?? [0, 6, -1] }, distance: '2.5', distance2: '0', span: 'one', operation: 'join', body: solid.bodyId },
            refs: bw1.signature ? { face: { kind: 'topo' as const, body: solid.bodyId, name: bw1.faceName, signature: bw1.signature, policy: 'best' as const } } : {},
          },
          {
            id: 'c3',
            type: 'solid.extrude',
            typeVersion: 1,
            name: 'c3',
            suppressed: false,
            params: { face: { body: solid.bodyId, face: bw2.faceName, at: bw2.signature?.centroid ?? [0, 6, -3.5] }, distance: '-1', distance2: '0', span: 'one', operation: 'cut', body: solid.bodyId },
            refs: bw2.signature ? { face: { kind: 'topo' as const, body: solid.bodyId, name: bw2.faceName, signature: bw2.signature, policy: 'best' as const } } : {},
          },
        ],
      },
      adapter,
    );
    expect(step3.solids[0].faces).toHaveLength(14);
    expect(step3.solids[0].faces.filter((f) => f.geomType === 'cylinder')).toHaveLength(4);
  });
});
