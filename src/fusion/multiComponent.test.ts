import { describe, expect, it } from 'vitest';
import { isUnsupportedStep, readExportManifest } from './manifest';
import { FusionWalkerSession } from './walkerEngine';

function rectCurves(x0: number, y0: number, x1: number, y1: number) {
  return [
    { kind: 'line', start: [x0, y0], end: [x1, y0] },
    { kind: 'line', start: [x1, y0], end: [x1, y1] },
    { kind: 'line', start: [x1, y1], end: [x0, y1] },
    { kind: 'line', start: [x0, y1], end: [x0, y0] },
  ];
}

describe('Multi-component Fusion walk (collision-free scoping & world transforms)', () => {
  it('scopes duplicate Sketch1 / Extrude1 / Plane1 / Body1 names across sub-components without collisions', async () => {
    const syntheticDump = {
      version: 4,
      kind: 'kerno-fusion-dump',
      source: {
        app: 'fusion',
        designId: 'synthetic-multi-comp-1',
        designName: 'Synthetic Multi-Component Assembly',
        exportedAt: '2026-12-16T00:00:00Z',
        units: 'mm',
      },
      components: [
        { name: 'Root', id: 'root', isRoot: true, bodies: [], occurrences: [] },
        { name: 'CompA', id: 'compA', isRoot: false, bodies: [], occurrences: [] },
        { name: 'CompB', id: 'compB', isRoot: false, bodies: [], occurrences: [] },
      ],
      construction: {
        planes: [
          {
            name: 'Plane1',
            component: 'CompA',
            timelineIndex: 1,
            isSuppressed: false,
            isVisible: true,
            origin: [0, 0, 10],
            normal: [0, 0, 1],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
          },
          {
            name: 'Plane1',
            component: 'CompB',
            timelineIndex: 5,
            isSuppressed: false,
            isVisible: true,
            origin: [100, 0, 10],
            normal: [0, 0, 1],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
          },
        ],
        axes: [],
        points: [],
      },
      sketches: [
        {
          id: 'sketch:CompA:Sketch1',
          name: 'Sketch1',
          component: 'CompA',
          timelineIndex: 2,
          curves: rectCurves(0, 0, 20, 20),
        },
        {
          id: 'sketch:CompB:Sketch1',
          name: 'Sketch1',
          component: 'CompB',
          timelineIndex: 6,
          curves: rectCurves(0, 0, 10, 10),
        },
      ],
      timeline: [
        { index: 1, name: 'Plane1', shortType: 'constructionplane', component: 'CompA', isSuppressed: false },
        { index: 2, name: 'Sketch1', shortType: 'sketch', component: 'CompA', isSuppressed: false },
        {
          index: 3,
          name: 'Extrude1',
          shortType: 'extrude',
          component: 'CompA',
          isSuppressed: false,
          resultBodies: [
            {
              name: 'Body1',
              component: 'CompA',
              centroid: [10, 10, 5],
              bbox: [0, 0, 0, 20, 20, 10],
              volumeMm3: 4000,
              areaMm2: 1600,
              faceCount: 6,
              edgeCount: 12,
            },
          ],
        },
        { index: 5, name: 'Plane1', shortType: 'constructionplane', component: 'CompB', isSuppressed: false },
        { index: 6, name: 'Sketch1', shortType: 'sketch', component: 'CompB', isSuppressed: false },
        {
          index: 7,
          name: 'Extrude1',
          shortType: 'extrude',
          component: 'CompB',
          isSuppressed: false,
          resultBodies: [
            {
              name: 'Body1',
              component: 'CompB',
              centroid: [105, 5, 5],
              bbox: [100, 0, 0, 110, 10, 10],
              volumeMm3: 1000,
              areaMm2: 600,
              faceCount: 6,
              edgeCount: 12,
            },
          ],
        },
      ],
      replayManifest: {
        version: 1,
        source: {
          app: 'fusion',
          designId: 'synthetic-multi-comp-1',
          designName: 'Synthetic Multi-Component Assembly',
          exportedAt: '2026-12-16T00:00:00Z',
          units: 'mm',
        },
        parameters: [],
        warnings: [],
        steps: [
          {
            kind: 'feature',
            type: 'constructionPlane',
            id: 'tl-1',
            name: 'Plane1',
            component: 'CompA',
            origin: [0, 0, 10],
            normal: [0, 0, 1],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
          },
          {
            kind: 'sketch',
            id: 'sketch:compA::Sketch1',
            name: 'Sketch1',
            component: 'CompA',
            frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] },
            curves: rectCurves(0, 0, 20, 20),
          },
          {
            kind: 'feature',
            type: 'extrude',
            id: 'tl-3',
            name: 'Extrude1',
            component: 'CompA',
            sketchStepId: 'sketch:compA::Sketch1',
            sketchName: 'Sketch1',
            profiles: [{ curves: [0, 1, 2, 3], area: 400 }],
            distance: '10 mm',
            span: 'one',
            operation: 'new',
          },
          {
            kind: 'feature',
            type: 'constructionPlane',
            id: 'tl-5',
            name: 'Plane1',
            component: 'CompB',
            origin: [100, 0, 10],
            normal: [0, 0, 1],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
          },
          {
            kind: 'sketch',
            id: 'sketch:compB::Sketch1',
            name: 'Sketch1',
            component: 'CompB',
            // World-transformed sketch frame for CompB offset +100 mm along X
            frame: { origin: [100, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] },
            curves: rectCurves(0, 0, 10, 10),
          },
          {
            kind: 'feature',
            type: 'extrude',
            id: 'tl-7',
            name: 'Extrude1',
            component: 'CompB',
            sketchStepId: 'sketch:compB::Sketch1',
            sketchName: 'Sketch1',
            profiles: [{ curves: [0, 1, 2, 3], area: 100 }],
            distance: '10 mm',
            span: 'one',
            operation: 'new',
          },
          // Occurrence delta move shifting CompB by -90 mm in X so it overlaps CompA at X=[10..20]
          {
            kind: 'feature',
            type: 'move',
            id: 'tl-8-occ-compB',
            name: 'Snapshot1 (CompB)',
            component: 'CompB',
            targets: [
              {
                name: 'Body1',
                component: 'CompB',
                centroid: [105, 5, 5],
                bbox: [100, 0, 0, 110, 10, 10],
              },
            ],
            translation: [-90, 0, 0],
            rotation: [0, 0, 0],
          },
          // Cross-component Combine cutting CompB out of CompA
          {
            kind: 'feature',
            type: 'combine',
            id: 'tl-9',
            name: 'Combine1',
            component: 'CompA',
            operation: 'cut',
            target: {
              name: 'Body1',
              component: 'CompA',
              centroid: [10, 10, 5],
              bbox: [0, 0, 0, 20, 20, 10],
            },
            tools: [
              {
                name: 'Body1',
                component: 'CompB',
                centroid: [15, 5, 5],
                bbox: [10, 0, 0, 20, 10, 10],
              },
            ],
            keepTools: false,
          },
        ],
      },
    };

    const manifest = readExportManifest(syntheticDump);
    // Duplicate step names must NOT collide in bodyHints / stepExpectations — keyed by tl-<index>
    expect(manifest.bodyHints?.['tl-3']?.[0]?.component).toBe('CompA');
    expect(manifest.bodyHints?.['tl-7']?.[0]?.component).toBe('CompB');
    expect(manifest.stepExpectations?.['tl-3']?.[0]?.volumeMm3).toBe(4000);
    expect(manifest.stepExpectations?.['tl-7']?.[0]?.volumeMm3).toBe(1000);
    // Neither duplicate plane should be duplicated during construction plane splicing
    expect(manifest.steps.filter((s) => s.kind === 'feature' && s.type === 'constructionPlane')).toHaveLength(2);

    const session = await FusionWalkerSession.create(syntheticDump);
    const report = session.run({ stopOnError: true });

    expect(report.errors).toBe(0);
    expect(report.applied).toBe(8);
    expect(report.solids).toHaveLength(1);
    // Remaining L-shaped solid occupies [0..20] x [0..20] x [0..10] with corner [10..20]x[0..10] cut out (8 faces)
    expect(report.solids[0]!.faceCount).toBe(8);
    expect(report.solids[0]!.bbox?.min[0]).toBeCloseTo(0, 2);
    expect(report.solids[0]!.bbox?.max[0]).toBeCloseTo(20, 2);

    // Sub-component sketches should be cleanly qualified in the document
    const sketchNames = session
      .getDocument()
      .features.filter((f) => f.type === 'sketch')
      .map((f) => f.name);
    expect(sketchNames).toEqual(['CompA / Sketch1', 'CompB / Sketch1']);
  }, 30_000);

  it('accepts pure face-profile extrudes with empty profiles and empty sketchName', () => {
    const manifest = readExportManifest({
      version: 1,
      source: {
        app: 'fusion',
        designId: 'synthetic-face-extrude',
        designName: 'Synthetic Face Extrude',
        exportedAt: '2026-12-16T00:00:00Z',
        units: 'mm',
      },
      parameters: [],
      warnings: [],
      steps: [
        {
          kind: 'feature',
          type: 'extrude',
          id: 'tl-5',
          name: 'ExtrudeFace1',
          component: 'CompA',
          sketchStepId: '',
          sketchName: '',
          profiles: [],
          faceProfiles: [{ at: [10, 10, 10], normal: [0, 0, 1], bodyName: 'Body1', component: 'CompA' }],
          distance: '5 mm',
          span: 'one',
          operation: 'join',
        },
      ],
    });
    expect(manifest.steps).toHaveLength(1);
    const step = manifest.steps[0]!;
    expect(step.kind).toBe('feature');
    expect(isUnsupportedStep(step)).toBe(false);
    if (step.kind === 'feature' && !isUnsupportedStep(step) && step.type === 'extrude') {
      expect(step.profiles).toEqual([]);
      expect(step.faceProfiles).toHaveLength(1);
      expect(step.faceProfiles?.[0]?.component).toBe('CompA');
    }
  });

  it('walks SpherePrimitive new_body and targeted cut operations', async () => {
    const manifest = {
      version: 1,
      source: {
        app: 'fusion',
        designId: 'synthetic-sphere-test',
        designName: 'Synthetic Sphere Cut',
        exportedAt: '2026-12-16T00:00:00Z',
        units: 'mm',
      },
      parameters: [],
      warnings: [],
      steps: [
        {
          kind: 'feature',
          type: 'sphere',
          id: 'tl-1',
          name: 'Sphere1',
          component: 'ShellA',
          center: [0, 0, 0],
          diameter: '40 mm',
          operation: 'new',
        },
        {
          kind: 'feature',
          type: 'splitBody',
          id: 'tl-2',
          name: 'Split1',
          component: 'ShellA',
          targets: [
            {
              name: 'Body1',
              component: 'ShellA',
              centroid: [0, 0, 0],
              bbox: [-20, -20, -20, 20, 20, 20],
            },
          ],
          tool: {
            kind: 'plane',
            name: 'XY',
            origin: [0, 0, 0],
            normal: [0, 0, 1],
          },
          extendTool: true,
        },
        {
          kind: 'feature',
          type: 'sphere',
          id: 'tl-3',
          name: 'SphereCut1',
          component: 'ShellA',
          center: [0, 0, 0],
          diameter: '30 mm',
          operation: 'cut',
          // Target ONLY the top hemisphere (+Z) and leave the bottom hemisphere (-Z) solid!
          targets: [
            {
              name: 'Body1',
              component: 'ShellA',
              centroid: [0, 0, 10],
              bbox: [-20, -20, 0, 20, 20, 20],
            },
          ],
        },
      ],
    };

    const session = await FusionWalkerSession.create(manifest);
    const report = session.run({ stopOnError: true });

    expect(report.errors).toBe(0);
    expect(report.applied).toBe(3);
    expect(report.solids).toHaveLength(2);
    // Top hemisphere was hollowed (3 faces: outer sphere, inner sphere, flat ring); bottom stayed solid (2 faces)
    const faceCounts = report.solids.map((s) => s.faceCount).sort((a, b) => a - b);
    expect(faceCounts).toEqual([2, 3]);
  }, 30_000);
});
