import { describe, expect, it } from 'vitest';
import { readExportManifest } from './manifest';
import { FusionWalkerSession } from './walkerEngine';

function makeManifest(designId: string, steps: Record<string, unknown>[]) {
  return {
    version: 1,
    source: {
      app: 'fusion',
      designId,
      designName: designId,
      exportedAt: '2026-12-17T00:00:00Z',
      units: 'mm',
    },
    parameters: [],
    warnings: [],
    steps,
  };
}

describe('Fusion Walker — solid primitives & solid tools (synthetic)', () => {
  it('walks box, cylinder (targeted cut), torus, pipe, and coil primitives cleanly', async () => {
    const raw = makeManifest('synthetic-primitives-1', [
      {
        kind: 'feature',
        type: 'box',
        id: 'tl-1',
        name: 'Box1',
        corner: [0, 0, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        normal: [0, 0, 1],
        length: '40 mm',
        width: '30 mm',
        height: '20 mm',
        operation: 'new',
      },
      {
        kind: 'feature',
        type: 'cylinder',
        id: 'tl-2',
        name: 'CylinderCut1',
        center: [20, 15, -2],
        normal: [0, 0, 1],
        diameter: '10 mm',
        height: '25 mm',
        operation: 'cut',
        targets: [
          {
            name: 'Body1',
            centroid: [20, 15, 10],
            bbox: [0, 0, 0, 40, 30, 20],
          },
        ],
      },
      {
        kind: 'feature',
        type: 'torus',
        id: 'tl-3',
        name: 'Torus1',
        center: [90, 0, 0],
        normal: [0, 0, 1],
        diameter: '30 mm',
        thickness: '6 mm',
        operation: 'new',
      },
      {
        kind: 'feature',
        type: 'pipe',
        id: 'tl-4',
        name: 'Pipe1',
        segments: [
          { kind: 'line', a: [150, 0, 0], b: [180, 0, 0] },
          { kind: 'line', a: [180, 0, 0], b: [180, 25, 0] },
        ],
        sectionSize: '6 mm',
        section: 'circular',
        hollow: false,
        operation: 'new',
      },
      {
        kind: 'feature',
        type: 'coil',
        id: 'tl-5',
        name: 'Coil1',
        center: [240, 0, 0],
        normal: [0, 0, 1],
        diameter: '20 mm',
        height: '24 mm',
        revolutions: 3,
        sectionSize: '3 mm',
        section: 'circular',
        operation: 'new',
      },
    ]);

    const manifest = readExportManifest(raw);
    expect(manifest.steps).toHaveLength(5);

    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors).toBe(0);
    expect(report.unsupported).toBe(0);
    expect(report.applied).toBe(5);
    expect(report.solids.length).toBe(4);
  }, 30_000);

  it('walks patternCirc, shell, draft, hole, and thread solid features cleanly', async () => {
    const raw = makeManifest('synthetic-solid-tools-1', [
      // 1. Base block offset from Z axis for circular pattern + shell
      {
        kind: 'feature',
        type: 'box',
        id: 'tl-1',
        name: 'Box1',
        corner: [20, -10, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        normal: [0, 0, 1],
        length: '20 mm',
        width: '20 mm',
        height: '20 mm',
        operation: 'new',
      },
      // 2. Circular pattern around Z (3 copies -> 3 bodies total)
      {
        kind: 'feature',
        type: 'patternCirc',
        id: 'tl-2',
        name: 'C-Pattern1',
        targets: [
          {
            name: 'Body1',
            centroid: [30, 0, 10],
            bbox: [20, -10, 0, 40, 10, 20],
          },
        ],
        axis: {
          origin: [0, 0, 0],
          end: [0, 0, 10],
          direction: [0, 0, 1],
          datum: 'z',
        },
        count: '3',
        angle: '360 deg',
        patternType: 'full',
        operation: 'newBody',
      },
      // 3. Shell the original block open on its top Z=20 face
      {
        kind: 'feature',
        type: 'shell',
        id: 'tl-3',
        name: 'Shell1',
        body: {
          name: 'Body1',
          centroid: [30, 0, 10],
          bbox: [20, -10, 0, 40, 10, 20],
        },
        openings: [
          {
            at: [30, 0, 20],
            normal: [0, 0, 1],
          },
        ],
        thickness: '2 mm',
      },
      // 4. Separate block for draft + hole
      {
        kind: 'feature',
        type: 'box',
        id: 'tl-4',
        name: 'Box2',
        corner: [0, 70, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
        normal: [0, 0, 1],
        length: '24 mm',
        width: '24 mm',
        height: '20 mm',
        operation: 'new',
      },
      // 5. Draft one vertical side face of Box2 relative to XY plane
      {
        kind: 'feature',
        type: 'draft',
        id: 'tl-5',
        name: 'Draft1',
        body: {
          name: 'Body4',
          centroid: [12, 82, 10],
          bbox: [0, 70, 0, 24, 94, 20],
        },
        pullPlane: {
          kind: 'origin',
          name: 'XY',
          origin: [0, 0, 0],
          normal: [0, 0, 1],
        },
        faces: [
          {
            at: [24, 82, 10],
            normal: [1, 0, 0],
          },
        ],
        direction: 'oneSide',
        angle: '5 deg',
        tangentChain: false,
      },
      // 6. Blind clearance hole on top face of Box2
      {
        kind: 'feature',
        type: 'hole',
        id: 'tl-6',
        name: 'Hole1',
        body: {
          name: 'Body4',
          centroid: [12, 82, 10],
          bbox: [0, 70, 0, 24, 94, 20],
        },
        at: [12, 82, 20],
        normal: [0, 0, 1],
        diameter: '6 mm',
        depthMode: 'blind',
        depth: '10 mm',
        holeKind: 'clearance',
        drillPoint: '118',
      },
      // 7. Cylinder for external thread
      {
        kind: 'feature',
        type: 'cylinder',
        id: 'tl-7',
        name: 'ThreadStud1',
        center: [0, -70, 0],
        normal: [0, 0, 1],
        diameter: '10 mm',
        height: '16 mm',
        operation: 'new',
      },
      // 8. Cosmetic (deferred) M10 metric external thread on cylindrical face
      {
        kind: 'feature',
        type: 'thread',
        id: 'tl-8',
        name: 'ThreadCosmetic1',
        body: {
          name: 'Body5',
          centroid: [0, -70, 8],
          bbox: [-5, -75, 0, 5, -65, 16],
        },
        face: {
          at: [5, -70, 8],
          normal: [1, 0, 0],
        },
        threadType: 'ISO Metric profile',
        size: '10',
        designation: 'M10x1.5',
        pitch: 1.5,
        isInternal: false,
        isRightHanded: true,
        modeled: false,
        fullLength: true,
      },
      // 9. Modeled M10 metric external thread cutting real helical geometry
      {
        kind: 'feature',
        type: 'thread',
        id: 'tl-9',
        name: 'ThreadModeled1',
        body: {
          name: 'Body5',
          centroid: [0, -70, 8],
          bbox: [-5, -75, 0, 5, -65, 16],
        },
        face: {
          at: [5, -70, 8],
          normal: [1, 0, 0],
        },
        threadType: 'ISO Metric profile',
        size: '10',
        designation: 'M10x1.5',
        pitch: 1.5,
        isInternal: false,
        isRightHanded: true,
        modeled: true,
        fullLength: false,
        length: '8 mm',
        offset: '2 mm',
      },
    ]);

    const manifest = readExportManifest(raw);
    expect(manifest.steps).toHaveLength(9);

    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors).toBe(0);
    expect(report.unsupported).toBe(0);
    expect(report.applied).toBe(9);
    // 3 patterned blocks + 1 drafted/holed block + 1 threaded stud = 5 bodies
    expect(report.solids.length).toBe(5);
  }, 30_000);
});
