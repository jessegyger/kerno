import { describe, expect, it } from 'vitest';
import type { GeomSignature } from '../core/document/types';
import type { TessellatedSolid } from '../kernel/adapter';
import { pointInRegion, type SketchLoop } from '../sketch/loops';
import { readExportManifest, readManifest, type FusionManifest } from './manifest';
import {
  commandsFor,
  curveGcadId,
  mmText,
  parameterCommands,
  planManifest,
  sketchCommands,
  sketchGcadId,
} from './translate';

const FRAME = {
  origin: [0, 0, 0],
  xAxis: [1, 0, 0],
  yAxis: [0, 1, 0],
  normal: [0, 0, 1],
} as const;

function sampleManifest(): unknown {
  return {
    version: 1,
    source: {
      app: 'fusion',
      designId: 'urn:adsk:doc:1',
      designName: 'Bracket',
      exportedAt: '2026-11-23T08:00:00.000Z',
      units: 'mm',
    },
    parameters: [
      { name: 'wall', expression: '3 mm', unit: 'mm' },
      { name: 'tilt', expression: '15 deg', unit: 'deg' },
      { name: 'holes', expression: '4', unit: '' },
    ],
    steps: [
      {
        kind: 'sketch',
        id: 'sketch-1',
        name: 'Sketch1',
        frame: FRAME,
        curves: [
          { kind: 'line', start: [0, 0], end: [40, 0] },
          { kind: 'line', start: [40, 0], end: [40, 30] },
          { kind: 'line', start: [40, 30], end: [0, 30] },
          { kind: 'line', start: [0, 30], end: [0, 0] },
          { kind: 'circle', center: [20, 15], radius: 4 },
        ],
      },
      {
        kind: 'feature',
        type: 'extrude',
        id: 'extrude-1',
        name: 'Extrude1',
        sketchStepId: 'sketch-1',
        sketchName: 'Sketch1',
        profiles: [{ curves: [0, 1, 2, 3, 4] }],
        distance: 'wall',
        span: 'one',
        operation: 'new',
      },
      {
        kind: 'feature',
        type: 'fillet',
        id: 'fillet-1',
        name: 'Fillet1',
        radius: '2 mm',
        edges: [{ midpoint: [5, 0, 20] }],
      },
      {
        kind: 'feature',
        type: 'shell',
        id: 'shell-1',
        name: 'Shell1',
        reason: 'Shell has no gcad equivalent yet.',
      },
    ],
    warnings: ['Sketch1 has one projected edge that was skipped.'],
  };
}

function manifest(): FusionManifest {
  return readManifest(sampleManifest());
}

function loop(lineIds: string[]): SketchLoop {
  return {
    key: lineIds.join(','),
    sketchId: sketchGcadId(0),
    sketchIds: [sketchGcadId(0)],
    plane: 'xy',
    placement: null,
    lineIds,
    uv: [
      [0, 0],
      [40, 0],
      [40, 30],
      [0, 30],
    ],
    holes: [],
  };
}

function edgeSolid(): TessellatedSolid {
  const signature: GeomSignature = {
    entity: 'edge',
    geomType: 'line',
    frame: [5, 0, 20],
    centroid: [5, 0, 20],
    size: 10,
    bbox: [0, 0, 20, 10, 0, 20],
    neighborNames: ['feat_a/cap.end', 'feat_a/side.posX'],
  };
  return {
    bodyId: 'body_1',
    faces: [],
    edges: [
      {
        edgeName: 'E{feat_a/cap.end | feat_a/side.posX}',
        points: new Float32Array([0, 0, 20, 5, 0, 20, 10, 0, 20]),
      },
    ],
    volume: 1,
    memory: { used: 0, total: 0, peak: 0 } as unknown as TessellatedSolid['memory'],
    nameTable: {
      faces: new Map(),
      edges: new Map([['E{feat_a/cap.end | feat_a/side.posX}', { name: 'E{feat_a/cap.end | feat_a/side.posX}', signature }]]),
      vertices: new Map(),
      unnamedFaces: [],
    },
  };
}

describe('fusion manifest', () => {
  it('reads a manifest and rejects a version mismatch with a sentence', () => {
    expect(manifest().source.designName).toBe('Bracket');
    const wrong = { ...(sampleManifest() as Record<string, unknown>), version: 2 };
    expect(() => readManifest(wrong)).toThrow(/version 2/);
  });

  it('names the field that is wrong', () => {
    const broken = sampleManifest() as Record<string, unknown>;
    const steps = broken.steps as Record<string, unknown>[];
    steps[0] = { ...steps[0], curves: [{ kind: 'line', start: [0, 0], end: [1] }] };
    expect(() => readManifest(broken)).toThrow(/steps\[0\]\.curves\[0\]\.end/);
  });
});

describe('planning', () => {
  it('plans a sketch, an extrude, a fillet, and reports the shell as unsupported', () => {
    const plan = planManifest(manifest());
    expect(plan.map((step) => step.build.kind)).toEqual(['commands', 'resolve', 'resolve', 'unsupported']);
    expect(plan[3].build).toEqual({ kind: 'unsupported', reason: 'Shell has no gcad equivalent yet.' });
  });

  it('explains that a symmetric distance is halved', () => {
    const doc = sampleManifest() as Record<string, unknown>;
    const steps = doc.steps as Record<string, unknown>[];
    steps[1] = { ...steps[1], span: 'symmetric' };
    const plan = planManifest(readManifest(doc));
    expect(plan[1].note).toContain('half of it each way');
  });

  it('draws a sketch that lost a curve, and says which part is missing', () => {
    const doc = sampleManifest() as Record<string, unknown>;
    const steps = doc.steps as Record<string, unknown>[];
    steps[0] = { ...steps[0], reason: 'Sketch Sketch1: 4 of 8 curves came across (arc could not be read).' };
    const plan = planManifest(readManifest(doc));
    expect(plan[0].build.kind).toBe('commands');
    expect(plan[0].note).toContain('4 of 8');
  });

  it('reports a sketch that had nothing it could read', () => {
    const doc = sampleManifest() as Record<string, unknown>;
    const steps = doc.steps as Record<string, unknown>[];
    steps[0] = { ...steps[0], curves: [], reason: 'Sketch Sketch1 has no lines, arcs, or circles.' };
    const plan = planManifest(readManifest(doc));
    expect(plan[0].build).toEqual({ kind: 'unsupported', reason: 'Sketch Sketch1 has no lines, arcs, or circles.' });
  });
});

describe('sketch commands', () => {
  it('creates the sketch once and batches multiple curves into sketch.addCurvesBatch', () => {
    const parsed = manifest();
    const step = parsed.steps[0];
    if (step.kind !== 'sketch') throw new Error('expected a sketch');
    const commands = sketchCommands(step, 0);
    expect(commands[0].type).toBe('sketch.create');
    expect(commands[0].params).toMatchObject({ id: sketchGcadId(0), name: 'Sketch1', plane: 'xy' });
    expect(commands.slice(1).map((command) => command.type)).toEqual(['sketch.addCurvesBatch']);
    const batch = commands[1].params as { lines?: unknown[]; circles?: unknown[] };
    expect(batch.lines).toHaveLength(4);
    expect(batch.circles).toHaveLength(1);
  });

  it('writes a line as start, length, and angle', () => {
    const parsed = manifest();
    const step = parsed.steps[0];
    if (step.kind !== 'sketch') throw new Error('expected a sketch');
    const batch = sketchCommands(step, 0)[1].params as { sketch: string; lines: Array<Record<string, unknown>> };
    expect(batch.sketch).toBe(sketchGcadId(0));
    expect(batch.lines[1]).toMatchObject({
      id: curveGcadId(0, 1),
      start: [40, 0],
      length: mmText(30),
      angle: '90 deg',
    });
  });

  it('skips a zero-length line instead of failing the whole sketch', () => {
    const parsed = manifest();
    const step = parsed.steps[0];
    if (step.kind !== 'sketch') throw new Error('expected a sketch');
    const degenerate = {
      ...step,
      curves: [...step.curves, { kind: 'line' as const, start: [0, 0] as [number, number], end: [0, 0] as [number, number] }],
    };
    const commands = sketchCommands(degenerate, 0);
    expect(commands).toHaveLength(2);
    const batch = commands[1].params as { lines?: unknown[]; circles?: unknown[] };
    expect(batch.lines).toHaveLength(4);
    expect(batch.circles).toHaveLength(1);
  });
});

describe('parameters', () => {
  it('sets a length, an angle, and a plain count', () => {
    const commands = parameterCommands(manifest());
    expect(commands.map((command) => command.params)).toMatchObject([
      { name: 'wall', unitKind: 'length' },
      { name: 'tilt', unitKind: 'angle' },
      { name: 'holes', unitKind: 'scalar' },
    ]);
  });
});

describe('extrude', () => {
  it('reads the closed loop from gcad and extrudes it', () => {
    const parsed = manifest();
    const plan = planManifest(parsed);
    const ids = [0, 1, 2, 3, 4].map((index) => curveGcadId(0, index));
    const commands = commandsFor(plan[1], parsed, { loops: [loop(ids)], solids: [] });
    expect(commands).toHaveLength(1);
    expect(commands[0].type).toBe('solid.extrude');
    expect(commands[0].params).toMatchObject({
      distance: 'wall',
      span: 'one',
      operation: 'new',
      name: 'Extrude1',
    });
    const profiles = (commands[0].params as { profiles: { lines: string[] }[] }).profiles;
    expect(profiles[0].lines).toEqual(ids);
  });

  it('says how many regions gcad found when the profile is not closed', () => {
    const parsed = manifest();
    const plan = planManifest(parsed);
    expect(() => commandsFor(plan[1], parsed, { loops: [], solids: [] })).toThrow(
      /profile 1 is not a closed loop in Kerno.*found 0 closed region/,
    );
  });

  it('halves a symmetric distance', () => {
    const doc = sampleManifest() as Record<string, unknown>;
    const steps = doc.steps as Record<string, unknown>[];
    steps[1] = { ...steps[1], span: 'symmetric', distance: '40 mm' };
    const parsed = readManifest(doc);
    const plan = planManifest(parsed);
    const ids = [0, 1, 2, 3, 4].map((index) => curveGcadId(0, index));
    const commands = commandsFor(plan[1], parsed, { loops: [loop(ids)], solids: [] });
    expect((commands[0].params as { distance: string }).distance).toBe('(40 mm) / 2');
  });

  it('picks the region by area when the curve ids cannot settle it', () => {
    const doc = sampleManifest() as Record<string, unknown>;
    const steps = doc.steps as Record<string, unknown>[];
    // Fusion's profile area is 400. Two regions exist and neither shares its curve ids:
    // the sketch has curves lying on top of each other, so only the area can decide.
    steps[1] = { ...steps[1], profiles: [{ curves: [0, 1, 2, 3], area: 400 }] };
    const parsed = readManifest(doc);
    const plan = planManifest(parsed);

    const big: SketchLoop = {
      ...loop([0, 1, 2, 3, 4].map((index) => curveGcadId(0, index))),
      uv: [
        [0, 0],
        [40, 0],
        [40, 30],
        [0, 30],
      ],
    };
    const wantedIds = [7, 8, 9, 10].map((index) => curveGcadId(0, index));
    const small: SketchLoop = {
      ...loop(wantedIds),
      uv: [
        [0, 0],
        [20, 0],
        [20, 20],
        [0, 20],
      ],
    };

    const commands = commandsFor(plan[1], parsed, { loops: [big, small], solids: [] });
    const profiles = (commands[0].params as { profiles: { lines: string[] }[] }).profiles;
    expect(profiles[0].lines).toEqual(small.lineIds);
  });

  it('extrudes the outer boundary when the profile has a hole cut out of it', () => {
    const parsed = manifest();
    const plan = planManifest(parsed);
    const outer = [0, 1, 2, 3].map((index) => curveGcadId(0, index));
    const inner = [curveGcadId(0, 4)];
    // gcad returns the outer region carrying the hole, and the hole's own loop as a
    // second region. Both are made of curves the profile named.
    const outerLoop: SketchLoop = {
      ...loop(outer),
      holes: [
        [
          [18, 13],
          [22, 13],
          [22, 17],
          [18, 17],
        ],
      ],
    };
    const innerLoop: SketchLoop = {
      ...loop(inner),
      key: inner.join(','),
      uv: [
        [18, 13],
        [22, 13],
        [22, 17],
        [18, 17],
      ],
    };
    const commands = commandsFor(plan[1], parsed, { loops: [outerLoop, innerLoop], solids: [] });
    const profiles = (commands[0].params as { profiles: { lines: string[] }[] }).profiles;
    expect(profiles[0].lines).toEqual(outer);
  });

  it('disambiguates identical curve-ID siblings by area and emits an interior point', () => {
    const doc = sampleManifest() as Record<string, unknown>;
    const steps = doc.steps as Record<string, unknown>[];
    const sharedIds = [0, 1, 2].map((index) => curveGcadId(0, index));
    // Fusion profile area matches the smaller +Y region (area = 400), while the larger -Y
    // sibling (area = 1000) shares the exact same boundary curve IDs and appears first.
    steps[1] = { ...steps[1], profiles: [{ curves: [0, 1, 2], area: 400 }] };
    const parsed = readManifest(doc);
    const plan = planManifest(parsed);

    const largerSibling: SketchLoop = {
      ...loop(sharedIds),
      key: `${sketchGcadId(0)}|${sharedIds.join(',')}~2`,
      uv: [
        [-25, -20],
        [25, -20],
        [25, 0],
        [-25, 0],
      ],
    };
    const matchingSibling: SketchLoop = {
      ...loop(sharedIds),
      key: `${sketchGcadId(0)}|${sharedIds.join(',')}`,
      uv: [
        [-20, 0],
        [20, 0],
        [20, 10],
        [-20, 10],
      ],
    };

    const fromLoops = commandsFor(plan[1], parsed, {
      loops: [largerSibling, matchingSibling],
      solids: [],
    });
    const profFromLoops = (
      fromLoops[0].params as { profiles: { lines: string[]; at?: [number, number] }[] }
    ).profiles[0];
    expect(profFromLoops.at).toBeDefined();
    expect(pointInRegion(profFromLoops.at!, matchingSibling)).toBe(true);
    expect(pointInRegion(profFromLoops.at!, largerSibling)).toBe(false);

    const fromIsolated = commandsFor(plan[1], parsed, {
      loops: [largerSibling, matchingSibling],
      loopsForSketch: () => [largerSibling, matchingSibling],
      solids: [],
    });
    const profFromIsolated = (
      fromIsolated[0].params as { profiles: { lines: string[]; at?: [number, number] }[] }
    ).profiles[0];
    expect(profFromIsolated.at).toBeDefined();
    expect(pointInRegion(profFromIsolated.at!, matchingSibling)).toBe(true);
    expect(pointInRegion(profFromIsolated.at!, largerSibling)).toBe(false);
  });
});

describe('fillet', () => {
  it('matches a Fusion edge midpoint to the gcad edge name and signature', () => {
    const parsed = manifest();
    const plan = planManifest(parsed);
    const commands = commandsFor(plan[2], parsed, { loops: [], solids: [edgeSolid()] });
    expect(commands[0].type).toBe('solid.fillet');
    const edges = (commands[0].params as { edges: { name: string; body: string; policy: string }[] }).edges;
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      name: 'E{feat_a/cap.end | feat_a/side.posX}',
      body: 'body_1',
      policy: 'all',
    });
  });

  it('does not guess when the edge is nowhere near', () => {
    const moved = sampleManifest() as Record<string, unknown>;
    const steps = moved.steps as Record<string, unknown>[];
    steps[2] = {
      ...steps[2],
      edges: [{ midpoint: [500, 500, 500] }],
    };
    const far = readManifest(moved);
    expect(() => commandsFor(planManifest(far)[2], far, { loops: [], solids: [edgeSolid()] })).toThrow(
      /did not match Kerno geometry/,
    );
  });

  it('asks for the earlier steps when there is no solid yet', () => {
    const parsed = manifest();
    const plan = planManifest(parsed);
    expect(() => commandsFor(plan[2], parsed, { loops: [], solids: [] })).toThrow(/no solid to round yet/);
  });

  it('orients a two-distance chamfer by the face Fusion measures distance one on', () => {
    const edgeName = 'E{feat_a/side.posX | feat_a/top}';
    const faceSignature = (normal: [number, number, number]): GeomSignature => ({
      entity: 'face',
      geomType: 'plane',
      frame: [5, 0, 20, ...normal],
      centroid: [5, 0, 20],
      size: 10,
      bbox: [0, 0, 10, 10, 0, 30],
      neighborNames: [],
    });
    const solid: TessellatedSolid = {
      bodyId: 'body_1',
      faces: [],
      edges: [{ edgeName, points: new Float32Array([0, 0, 20, 5, 0, 20, 10, 0, 20]) }],
      volume: 1,
      memory: { used: 0, total: 0, peak: 0 } as unknown as TessellatedSolid['memory'],
      nameTable: {
        faces: new Map([
          ['feat_a/side.posX', { name: 'feat_a/side.posX', signature: faceSignature([1, 0, 0]) }],
          ['feat_a/top', { name: 'feat_a/top', signature: faceSignature([0, 1, 0]) }],
        ]),
        edges: new Map([
          [
            edgeName,
            {
              name: edgeName,
              signature: {
                entity: 'edge',
                geomType: 'line',
                frame: [5, 0, 20],
                centroid: [5, 0, 20],
                size: 10,
                bbox: [0, 0, 20, 10, 0, 20],
                neighborNames: ['feat_a/side.posX', 'feat_a/top'],
              },
            },
          ],
        ]),
        vertices: new Map(),
        unnamedFaces: [],
      },
    };
    const raw = {
      version: 1,
      source: {
        app: 'fusion',
        designId: 'urn:adsk:doc:chamfer',
        designName: 'Chamfer',
        exportedAt: '2026-12-04T08:00:00.000Z',
        units: 'mm',
      },
      parameters: [],
      steps: [
        {
          kind: 'feature',
          type: 'chamfer',
          id: 'tl_1',
          name: 'Chamfer2',
          mode: 'twoDistance',
          distance1: '1.331 mm',
          distance2: '4.511 mm',
          edges: [
            {
              midpoint: [5, 0, 20],
              faces: [
                { at: [5, 0, 10], normal: [1, 0, 0] },
                { at: [5, 0, 20], normal: [0, 1, 0] },
              ],
            },
          ],
        },
      ],
    };
    const parsed = readManifest(raw);
    const command = commandsFor(planManifest(parsed)[0], parsed, { loops: [], solids: [solid] })[0];
    // Fusion's distance one is on the top face (the second of the edge's faces);
    // Kerno's default reference is the alphabetically first face, so it must swap.
    expect((command.params as { swapped?: boolean[] }).swapped).toEqual([true]);
  });

  it('translates a synthetic two-sketch loft into solid.loft', () => {
    const raw = {
      version: 1,
      source: {
        app: 'fusion',
        designId: 'urn:adsk:doc:synthetic-loft',
        designName: 'Synthetic Loft',
        exportedAt: '2026-12-16T08:00:00.000Z',
        units: 'mm',
      },
      parameters: [],
      steps: [
        {
          kind: 'sketch',
          id: 'sketch:Bottom',
          name: 'Bottom',
          frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] },
          curves: [{ kind: 'circle', center: [0, 0], radius: 20, construction: false }],
        },
        {
          kind: 'sketch',
          id: 'sketch:Top',
          name: 'Top',
          frame: { origin: [0, 0, 30], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] },
          curves: [{ kind: 'circle', center: [0, 0], radius: 10, construction: false }],
        },
        {
          kind: 'feature',
          type: 'loft',
          id: 'tl_2',
          name: 'Loft1',
          sections: [
            { kind: 'profile', sketchStepId: 'sketch:Bottom', sketchName: 'Bottom', profiles: [{ curves: [0] }] },
            { kind: 'profile', sketchStepId: 'sketch:Top', sketchName: 'Top', profiles: [{ curves: [0] }] },
          ],
          start: 'free',
          end: 'free',
          closed: false,
          operation: 'new',
        },
      ],
    };
    const parsed = readManifest(raw);
    const planned = planManifest(parsed);
    const loop0 = {
      key: 'l0',
      sketchId: 'fus_s0',
      sketchIds: ['fus_s0'],
      plane: 'xy' as const,
      placement: null,
      lineIds: ['fus_s0_c0'],
      uv: [[20, 0], [0, 20], [-20, 0], [0, -20]] as [number, number][],
      holes: [],
    };
    const loop1 = {
      key: 'l1',
      sketchId: 'fus_s1',
      sketchIds: ['fus_s1'],
      plane: 'xy' as const,
      placement: null,
      lineIds: ['fus_s1_c0'],
      uv: [[10, 0], [0, 10], [-10, 0], [0, -10]] as [number, number][],
      holes: [],
    };
    const cmds = commandsFor(planned[2], parsed, {
      loops: [loop0, loop1],
      loopsForSketch: (id) => (id === 'fus_s0' ? [loop0] : id === 'fus_s1' ? [loop1] : []),
      solids: [],
    });
    expect(cmds).toHaveLength(1);
    expect(cmds[0].type).toBe('solid.loft');
    const p = cmds[0].params as { operation: string; sections: Array<{ kind: string; sketch: string }> };
    expect(p.operation).toBe('new');
    expect(p.sections).toHaveLength(2);
    expect(p.sections[0]).toMatchObject({ kind: 'profile', sketch: 'fus_s0' });
    expect(p.sections[1]).toMatchObject({ kind: 'profile', sketch: 'fus_s1' });
  });

  it('matches a coaxial seam-split cylinder pair via area-weighted combined centroid in offsetFaces', () => {
    const raw = {
      version: 1,
      source: {
        app: 'fusion',
        designId: 'urn:test:coax-split',
        designName: 'CoaxSplit',
        exportedAt: '2026-12-21T00:00:00.000Z',
        units: 'mm',
      },
      parameters: [],
      steps: [
        {
          kind: 'feature',
          type: 'offsetfaces',
          id: 'tl_0',
          name: 'OffsetFaces15',
          faces: [
            {
              at: [62.535, 0, 0.75],
              body: { name: 'LampHolder', centroid: [0, 0, 26], bbox: [-74, -30, 0, 74, 30, 52] },
            },
          ],
          distance: '-0.2 mm',
        },
      ],
    };
    const parsed = readManifest(raw);
    const planned = planManifest(parsed);
    const makeHalf = (name: string, yCenter: number, yMin: number, yMax: number) => ({
      faceName: name,
      geomType: 'cylinder' as const,
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      indices: new Uint32Array(0),
      cylinder: {
        origin: [0, 0, 0] as [number, number, number],
        axis: [0, 0, 1] as [number, number, number],
        radius: 65,
      },
      signature: {
        entity: 'face' as const,
        geomType: 'cylinder' as const,
        frame: [62.54, yCenter, 0.75, 0.97, Math.sign(yCenter) * 0.24, 0] as [number, number, number, number, number, number],
        centroid: [62.54, yCenter, 0.75] as [number, number, number],
        size: 46.774,
        bbox: [57.66, yMin, 0, 65, yMax, 1.5] as [number, number, number, number, number, number],
        neighborNames: [],
      },
    });
    const boundsFace = {
      faceName: 'bounds',
      geomType: 'plane' as const,
      positions: new Float32Array([-74, -30, 0, 74, 30, 52]),
      normals: new Float32Array(0),
      indices: new Uint32Array(0),
    };
    const solid = {
      bodyId: 'body_holder',
      volume: 113233,
      faces: [
        boundsFace,
        makeHalf('cyl_pos', 15.29, 0, 30),
        makeHalf('cyl_neg', -15.29, -30, 0),
      ],
      edges: [],
      nameTable: { faces: new Map(), edges: new Map(), vertices: new Map() },
    };
    const cmds = commandsFor(planned[0], parsed, {
      loops: [],
      loopsForSketch: () => [],
      solids: [solid as never],
    });
    expect(cmds).toHaveLength(1);
    expect(cmds[0].type).toBe('solid.extrude');
    const params = cmds[0].params as { faces?: { face: string }[]; operation: string; distance: string };
    expect(params.operation).toBe('cut');
    expect(params.distance).toBe('-0.2 mm');
    expect(params.faces?.map((f) => f.face).sort()).toEqual(['cyl_neg', 'cyl_pos']);
  });

  it('translates Fusion feature mirrors (including isCombine: false) to solid.mirror features join', () => {
    const dump = {
      version: 2,
      kind: 'kerno-fusion-dump',
      source: {
        app: 'fusion',
        designId: 'urn:test:feat-mirror',
        designName: 'FeatMirror',
        exportedAt: '2026-12-21T00:00:00.000Z',
        units: 'mm',
      },
      parameters: [],
      replayManifest: {
        version: 1,
        source: {
          app: 'fusion',
          designId: 'urn:test:feat-mirror',
          designName: 'FeatMirror',
          exportedAt: '2026-12-21T00:00:00.000Z',
          units: 'mm',
        },
        parameters: [],
        steps: [
          {
            kind: 'sketch',
            id: 'tl-0',
            name: 'Sketch1',
            frame: FRAME,
            curves: [],
          },
          {
            kind: 'feature',
            type: 'extrude',
            id: 'tl-1',
            name: 'Extrude12',
            sketchStepId: 'tl-0',
            sketchName: 'Sketch1',
            profiles: [{ curves: [0], area: 10 }],
            distance: '10 mm',
            span: 'one',
            operation: 'cut',
          },
          {
            kind: 'feature',
            type: 'mirror',
            id: 'tl-2',
            name: 'Mirror1',
            targets: [{ name: 'Frame', centroid: [0, 0, 0], bbox: [-50, -50, -50, 50, 50, 50] }],
            plane: { kind: 'plane', name: 'YZ', at: [0, 0, 0], normal: [1, 0, 0] },
          },
        ],
      },
      timeline: [
        { index: 0, name: 'Sketch1', shortType: 'sketch' },
        { index: 1, name: 'Extrude12', shortType: 'extrude' },
        {
          index: 2,
          name: 'Mirror1',
          shortType: 'mirror',
          detail: {
            isCombine: false,
            inputEntities: [{ kind: 'feature', name: 'Extrude12' }],
          },
        },
      ],
    };
    const parsed = readExportManifest(dump);
    const mirrorStep = parsed.steps[2];
    expect(mirrorStep.kind === 'feature' && mirrorStep.type === 'mirror' && 'plane' in mirrorStep ? mirrorStep.features : undefined).toEqual(['Extrude12']);
    expect(mirrorStep.kind === 'feature' && mirrorStep.type === 'mirror' && 'plane' in mirrorStep ? mirrorStep.operation : undefined).toBe('join');
    const planned = planManifest(parsed);
    const solid = {
      bodyId: 'body_frame',
      volume: 1000,
      faces: [
        {
          faceName: 'bounds',
          geomType: 'plane' as const,
          positions: new Float32Array([-50, -50, -50, 50, 50, 50]),
          normals: new Float32Array(0),
          indices: new Uint32Array(0),
        },
      ],
      edges: [],
      nameTable: { faces: new Map(), edges: new Map(), vertices: new Map() },
    };
    const cmds = commandsFor(planned[2], parsed, {
      loops: [],
      loopsForSketch: () => [],
      solids: [solid as never],
    });
    expect(cmds).toHaveLength(1);
    expect(cmds[0].type).toBe('solid.mirror');
    expect(cmds[0].params).toMatchObject({
      type: 'features',
      features: ['fus_f1'],
      body: 'body_frame',
      operation: 'join',
    });
  });

  it('matches two-distance chamfer reference face by surfaceType on Cylinder x Plane edges', () => {
    const raw = {
      version: 1,
      source: {
        app: 'fusion',
        designId: 'urn:test:chamfer-cyl',
        designName: 'ChamferCyl',
        exportedAt: '2026-12-21T00:00:00.000Z',
        units: 'mm',
      },
      parameters: [],
      steps: [
        {
          kind: 'feature',
          type: 'chamfer',
          id: 'tl-136',
          name: 'Chamfer2',
          mode: 'twoDistance',
          distance1: '6.00 mm',
          distance2: '1.00 mm',
          swapped: [true],
          edges: [
            {
              midpoint: [-4.5, 0, 0],
              faces: [
                { at: [0, 4.5, 11.5], normal: [0, 1, 0], surfaceType: 'Cylinder', areaMm2: 650.31 },
                { at: [3.75, 0, 0], normal: [0, 0, -1], surfaceType: 'Plane', areaMm2: 35.34 },
              ],
            },
          ],
        },
      ],
    };
    const parsed = readManifest(raw);
    const planned = planManifest(parsed);
    const solid = {
      bodyId: 'body_sr',
      volume: 1050,
      faces: [],
      edges: [
          {
            edgeName: 'E{fus_f129/xy.cap.start | fus_f129/xy.side.1}',
            points: new Float32Array([-4.5, 0, 0, 4.5, 0, 0]),
          },
        ],
        nameTable: {
          faces: new Map([
            [
              'fus_f129/xy.cap.start',
              {
                name: 'fus_f129/xy.cap.start',
                signature: {
                  entity: 'face' as const,
                  geomType: 'plane' as const,
                  frame: [0, 0, 0, 0, 0, -1] as [number, number, number, number, number, number],
                  centroid: [0, 0, 0] as [number, number, number],
                  size: 35.34,
                  bbox: [-4.5, -4.5, 0, 4.5, 4.5, 0] as [number, number, number, number, number, number],
                  neighborNames: [],
                },
              },
            ],
            [
              'fus_f129/xy.side.1',
              {
                name: 'fus_f129/xy.side.1',
                signature: {
                  entity: 'face' as const,
                  geomType: 'cylinder' as const,
                  frame: [0, 0, 0, 0, 0, 1] as [number, number, number, number, number, number],
                  centroid: [0, 0, 11.5] as [number, number, number],
                  size: 650.31,
                  bbox: [-4.5, -4.5, 0, 4.5, 4.5, 23] as [number, number, number, number, number, number],
                  neighborNames: [],
                },
              },
            ],
          ]),
          edges: new Map([
            [
              'E{fus_f129/xy.cap.start | fus_f129/xy.side.1}',
              {
                name: 'E{fus_f129/xy.cap.start | fus_f129/xy.side.1}',
                signature: {
                  entity: 'edge' as const,
                  geomType: 'circle' as const,
                  frame: [0, 0, 0, 0, 0, 1] as [number, number, number, number, number, number],
                  centroid: [-4.5, 0, 0] as [number, number, number],
                  size: 28.27,
                  bbox: [-4.5, -4.5, 0, 4.5, 4.5, 0] as [number, number, number, number, number, number],
                  neighborNames: [],
                },
              },
            ],
          ]),
          vertices: new Map(),
        },
    };
    const cmds = commandsFor(planned[0], parsed, {
      loops: [],
      loopsForSketch: () => [],
      solids: [solid as never],
    });
    expect(cmds).toHaveLength(1);
    expect(cmds[0].type).toBe('solid.chamfer');
    expect(cmds[0].params).toMatchObject({
      mode: 'twoDistance',
      distance1: '6.00 mm',
      distance2: '1.00 mm',
      swapped: [true],
    });
  });
});
