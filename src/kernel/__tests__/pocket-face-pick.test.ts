import { describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../solid/extrudeEval';
import '../../solid/import';
import '../../solid/importEval';
import { createNewDocument } from '../../core/document/types';
import { globalCommandRegistry } from '../../core/commands/registry';
import { SMLibKernelAdapter, type TessellatedFaceMesh } from '../adapter';
import { regenerateDocument } from '../regen';
import { coplanarFaceGroups } from '../../viewport/coplanarFaces';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { placementOnFace } from '../../sketch/placement';

function coversXy(face: { positions: Float32Array; indices: Uint32Array }, x: number, y: number): boolean {
  const p = face.positions;
  const idx = face.indices;
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const ax = p[idx[i] * 3];
    const ay = p[idx[i] * 3 + 1];
    const bx = p[idx[i + 1] * 3];
    const by = p[idx[i + 1] * 3 + 1];
    const cx = p[idx[i + 2] * 3];
    const cy = p[idx[i + 2] * 3 + 1];
    const v0x = cx - ax;
    const v0y = cy - ay;
    const v1x = bx - ax;
    const v1y = by - ay;
    const v2x = x - ax;
    const v2y = y - ay;
    const dot00 = v0x * v0x + v0y * v0y;
    const dot01 = v0x * v1x + v0y * v1y;
    const dot02 = v0x * v2x + v0y * v2y;
    const dot11 = v1x * v1x + v1y * v1y;
    const dot12 = v1x * v2x + v1y * v2y;
    const inv = 1 / (dot00 * dot11 - dot01 * dot01);
    const u = (dot11 * dot02 - dot01 * dot12) * inv;
    const v = (dot00 * dot12 - dot01 * dot02) * inv;
    if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) return true;
  }
  return false;
}

function avgZ(face: { positions: Float32Array }): number {
  let z = 0;
  const n = face.positions.length / 3;
  for (let i = 0; i < n; i += 1) z += face.positions[i * 3 + 2];
  return z / Math.max(1, n);
}

describe('pocket floor vs top face', () => {
  it('keeps a recessed floor pickable after native cut', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('PocketPick');
    doc.features = [
      {
        id: 'sk',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'a', start: [0, 0], length: '100', angle: '0 deg' },
            { id: 'b', start: [100, 0], length: '80', angle: '90 deg' },
            { id: 'c', start: [100, 80], length: '100', angle: '180 deg' },
            { id: 'd', start: [0, 80], length: '80', angle: '270 deg' },
          ],
        },
        refs: {},
      },
      {
        id: 'box',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk', lines: ['a', 'b', 'c', 'd'] }],
          distance: '20',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_box',
        },
        refs: {},
      },
    ];
    const place = placementOnFace([50, 40, 20], [0, 0, 1]).placement;
    const pocketUv: [number, number][] = [
      [-15, -10],
      [15, -10],
      [15, 10],
      [-15, 10],
    ];
    doc.features.push(outlineSketchFeature('pocket_sk', [pocketUv], 'xy', place), {
      id: 'pocket',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Pocket',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('pocket_sk', 0, pocketUv.length, 'xy', place)],
        distance: '-8',
        distance2: '0',
        span: 'one',
        operation: 'cut',
        body: 'body_box',
      },
      refs: {},
    });
    const res = regenerateDocument(doc, adapter);
    expect(res.features.filter((f) => f.status === 'error')).toEqual([]);
    const solid = res.solids[0];
    const planar = solid.faces.filter((f) => f.geomType === 'plane');
    const floor = planar.find((f) => Math.abs(avgZ(f) - 12) < 1.5);
    const top = planar.find((f) => Math.abs(avgZ(f) - 20) < 1.5);
    expect(floor).toBeTruthy();
    expect(top).toBeTruthy();
    expect(coversXy(top!, 50, 40)).toBe(false);
    expect(coversXy(floor!, 50, 40)).toBe(true);
    const groups = coplanarFaceGroups(solid.faces);
    expect(groups[solid.faces.indexOf(floor!)]).not.toBe(groups[solid.faces.indexOf(top!)]);
  });

  it('still separates floor and top after STEP export/import of a busy plate', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Plate with holes + raised boss + rectangular pocket — like Jesse's imported part.
    const holes: [number, number][][] = [];
    for (const [cx, cy] of [
      [15, 15],
      [15, 65],
      [85, 40],
      [50, 15],
    ]) {
      const ring: [number, number][] = [];
      for (let k = 0; k < 24; k++) {
        const a = (2 * Math.PI * k) / 24;
        ring.push([cx + 4 * Math.cos(a), cy + 4 * Math.sin(a)]);
      }
      holes.push(ring);
    }
    const plate = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [100, 0], [100, 80], [0, 80]], holes }],
      { start: 0, end: 10, both: false },
    );
    const boss = adapter.extrudeProfiles(
      { origin: [0, 0, 10], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[40, 30], [60, 35], [55, 55], [35, 50]] }],
      { start: 0, end: 8, both: false },
    );
    const cutter = adapter.extrudeProfiles(
      { origin: [70, 55, 10], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-12, -8], [12, -8], [12, 8], [-12, 8]] }],
      { start: -5, end: 0, both: false },
    );
    const withBoss = adapter.fuseSmooth(plate, boss);
    const pocketed = adapter.cut(withBoss, cutter);
    const step = adapter.exportShapesToFile([pocketed], 'busy.step', { unit: 'mm', name: 'busy' });
    const base64 = Buffer.from(step as string, 'utf8').toString('base64');
    const doc = globalCommandRegistry.execute(createNewDocument('STEP Busy'), {
      type: 'solid.import',
      version: 1,
      params: { filename: 'busy.step', dataBase64: base64 },
    });
    const imported = regenerateDocument(doc, adapter);
    expect(imported.features.filter((f) => f.status === 'error')).toEqual([]);
    const solid = imported.solids[0];

    const upFaces = solid.faces.filter((f: TessellatedFaceMesh) => {
      const n = f.normals;
      return n.length >= 3 && n[2] > 0.9;
    });
    const pocketXy = { x: 70, y: 55 };
    const covering = upFaces.filter((f) => coversXy(f, pocketXy.x, pocketXy.y));
    const floorHits = covering.filter((f) => avgZ(f) < 8);
    const topHits = covering.filter((f) => avgZ(f) > 8);
    expect(floorHits.length).toBeGreaterThanOrEqual(1);
    expect(topHits.length).toBe(0);

    const groups = coplanarFaceGroups(solid.faces);
    const high = upFaces.filter((f) => avgZ(f) > 9 && !coversXy(f, pocketXy.x, pocketXy.y));
    expect(high.length).toBeGreaterThanOrEqual(1);
    expect(groups[solid.faces.indexOf(floorHits[0])]).not.toBe(groups[solid.faces.indexOf(high[0])]);
  });
});
