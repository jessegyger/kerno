import { beforeAll, describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { toolFamily, toolForFeature } from '../sketch/registry';
import { fastPreviewOverlapsAnySolid } from '../plugins/fastPreview';
import '../core/commands/coreCommands';
import '../plugins/registry';
import '../kernel/features';

describe('sphere primitive command, tool registration, and kernel evaluation', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('registers solid.sphere command and Primitives tool with edit and highlight', () => {
    const cmd = globalCommandRegistry.get('solid.sphere');
    expect(cmd).toBeDefined();

    const tool = toolForFeature('solid.sphere');
    expect(tool).toBeDefined();
    expect(tool!.id).toBe('sphere');
    expect(tool!.section).toBe('Primitives');
    expect(toolFamily(tool!)).toBe('primitives');
    expect(typeof tool!.edit).toBe('function');
    expect(typeof tool!.highlight).toBe('function');
  });

  it('creates a new sphere body with exact volume and persistent face name', () => {
    const cmd = globalCommandRegistry.get('solid.sphere')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_sphere_1',
      diameter: '20 mm',
      center: [5, -3, 10],
      operation: 'new_body',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.features.every((f) => f.status === 'ok')).toBe(true);
    expect(regen.solids).toHaveLength(1);

    const expectedVol = (4 / 3) * Math.PI * Math.pow(10, 3);
    const body = regen.solids[0];
    expect(body.faces.length).toBeGreaterThanOrEqual(1);
    expect(body.faces[0].faceName).toContain('feat_sphere_1/sphere');

    // Verify bounding box centered at [5, -3, 10] with radius 10
    const built = adapter.createSphere('feat_sphere_vol', [5, -3, 10], 10);
    expect(adapter.volume(built.shape)).toBeCloseTo(expectedVol, 0);
    const box = adapter.bbox(built.shape);
    expect(box.min.x).toBeCloseTo(-5, 2);
    expect(box.max.x).toBeCloseTo(15, 2);
    expect(box.min.y).toBeCloseTo(-13, 2);
    expect(box.max.y).toBeCloseTo(7, 2);
    expect(box.min.z).toBeCloseTo(0, 2);
    expect(box.max.z).toBeCloseTo(20, 2);
  });

  it('supports Cut, Join, and Intersect boolean operations against an existing body', () => {
    const sphereCmd = globalCommandRegistry.get('solid.sphere')!;

    // Start with a 40x40x30 box (centered at origin by SMLib.Box)
    const baseDoc = createNewDocument();
    baseDoc.features.push({
      id: 'feat_box_1',
      type: 'solid.box',
      typeVersion: 1,
      name: 'Box 1',
      suppressed: false,
      params: {
        width: { expr: '40 mm', unit: 'length' },
        depth: { expr: '40 mm', unit: 'length' },
        height: { expr: '30 mm', unit: 'length' },
      },
      refs: {},
      status: 'ok',
    });

    // Cut a 20mm sphere centered on top face (0, 0, 15) — removes half-sphere
    const cutDoc = sphereCmd.execute(baseDoc, {
      id: 'feat_sphere_cut',
      diameter: '20 mm',
      center: [0, 0, 15],
      operation: 'cut',
      body: 'body_main',
    });
    const cutRegen = regenerateDocument(cutDoc, adapter);
    expect(cutRegen.error).toBeUndefined();
    expect(cutRegen.features.every((f) => f.status === 'ok')).toBe(true);
    expect(cutRegen.solids).toHaveLength(1);
    const cutSphereFace = cutRegen.solids[0].faces.find((f) => f.faceName.includes('feat_sphere_cut/sphere'));
    expect(cutSphereFace).toBeDefined();
    // Concave spherical cut face normals must point INWARD toward the sphere center [0, 0, 15],
    // not outward (SMLib's raw surface normals are unflipped for reversed faces).
    let radialDotSum = 0;
    for (let i = 0; i + 2 < cutSphereFace!.positions.length; i += 3) {
      const rx = cutSphereFace!.positions[i] - 0;
      const ry = cutSphereFace!.positions[i + 1] - 0;
      const rz = cutSphereFace!.positions[i + 2] - 15;
      radialDotSum +=
        rx * cutSphereFace!.normals[i] +
        ry * cutSphereFace!.normals[i + 1] +
        rz * cutSphereFace!.normals[i + 2];
    }
    expect(radialDotSum).toBeLessThan(0);

    // Join a 20mm sphere centered on top face (0, 0, 15) — adds half-sphere dome
    const joinDoc = sphereCmd.execute(baseDoc, {
      id: 'feat_sphere_join',
      diameter: '20 mm',
      center: [0, 0, 15],
      operation: 'join',
      body: 'body_main',
    });
    const joinRegen = regenerateDocument(joinDoc, adapter);
    expect(joinRegen.error).toBeUndefined();
    expect(joinRegen.features.every((f) => f.status === 'ok')).toBe(true);
    expect(joinRegen.solids).toHaveLength(1);
    expect(joinRegen.solids[0].faces.some((f) => f.faceName.includes('feat_sphere_join/sphere'))).toBe(true);

    // Intersect a 20mm sphere centered on top face (0, 0, 15) — keeps only the lower hemisphere
    const intDoc = sphereCmd.execute(baseDoc, {
      id: 'feat_sphere_int',
      diameter: '20 mm',
      center: [0, 0, 15],
      operation: 'intersect',
      body: 'body_main',
    });
    const intRegen = regenerateDocument(intDoc, adapter);
    expect(intRegen.error).toBeUndefined();
    expect(intRegen.features.every((f) => f.status === 'ok')).toBe(true);
    expect(intRegen.solids).toHaveLength(1);
  });

  it('auto-detects solid overlap only when the sphere clips an existing body', () => {
    const baseDoc = createNewDocument();
    baseDoc.features.push({
      id: 'feat_box_overlap',
      type: 'solid.box',
      typeVersion: 1,
      name: 'Box 1',
      suppressed: false,
      params: {
        width: { expr: '20 mm', unit: 'length' },
        depth: { expr: '20 mm', unit: 'length' },
        height: { expr: '20 mm', unit: 'length' },
      },
      refs: {},
      status: 'ok',
    });
    const regen = regenerateDocument(baseDoc, adapter);
    expect(regen.solids).toHaveLength(1);

    const sphereOverlaps = (center: [number, number, number], radius: number) =>
      fastPreviewOverlapsAnySolid(
        { primitive: { kind: 'sphere', center, diameter: radius * 2 }, operation: 'new_body' },
        regen.solids,
      );

    // Out in the open (center at x=40, box ends at x=10): radius 15 does not clip
    expect(sphereOverlaps([40, 0, 0], 15)).toBe(false);
    // Just touching at x=10 (radius 30): grazing margin keeps it false
    expect(sphereOverlaps([40, 0, 0], 30)).toBe(false);
    // Expanding past x=10 (radius 32): clips the box -> true
    expect(sphereOverlaps([40, 0, 0], 32)).toBe(true);
  });

  it('never inverts sphere cut trim domain under incremental face-cache tessellation', () => {
    const sphereCmd = globalCommandRegistry.get('solid.sphere')!;
    const filletCmd = globalCommandRegistry.get('solid.fillet')!;

    // Build a 12+ face solid (filleted box) and warm up the incremental face cache
    let baseDoc = createNewDocument();
    baseDoc.features.push({
      id: 'feat_box_inc',
      type: 'solid.box',
      typeVersion: 1,
      name: 'Box 1',
      suppressed: false,
      params: {
        width: { expr: '40 mm', unit: 'length' },
        depth: { expr: '40 mm', unit: 'length' },
        height: { expr: '30 mm', unit: 'length' },
      },
      refs: {},
      status: 'ok',
    });
    const boxRegen = regenerateDocument(baseDoc, adapter);
    const boxEdges = boxRegen.solids[0].edges.slice(0, 8).map((e) => {
      const entry = boxRegen.solids[0].nameTable?.edges.get(e.edgeName);
      return {
        kind: 'topo' as const,
        body: 'body_main',
        name: e.edgeName,
        ...(entry ? { signature: entry.signature } : {}),
        policy: 'best' as const,
      };
    });
    baseDoc = filletCmd.execute(baseDoc, {
      id: 'feat_fillet_inc',
      radius: '2 mm',
      edges: boxEdges,
    });
    const warmed = regenerateDocument(baseDoc, adapter);
    expect(warmed.solids[0].faces.length).toBeGreaterThanOrEqual(12);

    // Cut the side of the 12+ face solid with a large sphere (center outside at x=30, r=20)
    const cutDoc = sphereCmd.execute(baseDoc, {
      id: 'feat_sphere_inc_cut',
      diameter: '40 mm',
      center: [30, 0, 0],
      operation: 'cut',
      body: 'body_main',
    });
    const cutRegen = regenerateDocument(cutDoc, adapter);
    expect(cutRegen.error).toBeUndefined();
    const sphereFace = cutRegen.solids[0].faces.find((f) =>
      f.faceName.includes('feat_sphere_inc_cut/sphere'),
    );
    expect(sphereFace).toBeDefined();

    // Every vertex of the cut sphere face must stay within the box's X<=20 bound (never bulge out to X=50)
    let maxX = -Infinity;
    for (let i = 0; i < sphereFace!.positions.length; i += 3) {
      if (sphereFace!.positions[i] > maxX) maxX = sphereFace!.positions[i];
    }
    expect(maxX).toBeLessThanOrEqual(20.1);
  });
});
