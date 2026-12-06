import { beforeAll, describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../../kernel/adapter';
import { readManifest } from '../manifest';
import { commandsFor, planManifest } from '../translate';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../solid/extrude';
import '../../solid/extrudeEval';
import '../../solid/move';
import '../../solid/moveEval';

describe('Fusion moveface and slanted-wall consumed cap offset', () => {
  const adapter = new SMLibKernelAdapter();

  beforeAll(async () => {
    await adapter.init();
  });

  it('parses and translates a Fusion moveface step to solid.move (target: faces)', () => {
    const manifest = readManifest({
      version: 1,
      source: { designName: 'MoveFaceTest', designId: 'test-1', exportedAt: '2026-01-01T00:00:00Z' },
      parameters: [],
      steps: [
        {
          kind: 'feature',
          type: 'moveface',
          id: 'tl-1',
          name: 'MoveFace1',
          targets: [],
          faces: [{ at: [10, 0, 5], normal: [1, 0, 0] }],
          translation: [4, 0, 0],
          rotation: [0, 0, 0],
        },
      ],
    });
    const planned = planManifest(manifest);
    expect(planned[0].build.kind).toBe('resolve');

    const box = adapter.createBox('body_1', 20, 20, 10);
    const tess = adapter.tessellateSolid('body_1', box.shape, box.nameTable);
    const cmds = commandsFor(planned[0], manifest, {
      solids: [tess],
      loops: [],
    });
    expect(cmds).toHaveLength(1);
    expect(cmds[0].type).toBe('solid.move');
    const p = cmds[0].params as Record<string, unknown>;
    expect(p.target).toBe('faces');
    expect(p.tx).toBe('4 mm');
    expect(Array.isArray(p.faces)).toBe(true);
    expect((p.faces as unknown[]).length).toBe(1);
  });

  it('heals a rounded cap consumed by a slanted wall during outward offset and fillets the resulting corners', () => {
    // Reproduces the general geometry of a thin rounded bracket sliced by a slanted plane
    // whose flat bottom face is then offset outward past the slant intersection.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const smlib = (adapter as any).smlib;
    let bracket = smlib.Box(40, 2, 20).moved(smlib.Pos(0, 62, 20));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cornerEdges = [...bracket.edges()].filter((e: any) => {
      const m = e.center();
      return Math.abs(Math.abs(m.x) - 20) < 0.1 && Math.abs(m.y - 62) < 0.1;
    });
    bracket = bracket.fillet(cornerEdges, 3);

    const angleDeg = (Math.atan2(0.371573, 0.928404) * 180) / Math.PI;
    const cutter = smlib
      .Box(60, 60, 20)
      .moved(smlib.Pos(0, 0, -10))
      .rotate(smlib.Axis.X, angleDeg)
      .moved(smlib.Pos(0, 63, 10.305943));
    const sliced = bracket.cut(cutter);

    const offsetRes = adapter.offsetNamedFace(sliced, '', 0.5, [0, 61.618, 10]);
    const bb = offsetRes.part.bbox();
    expect(bb.min.z).toBeCloseTo(9.5055, 2);
    expect(offsetRes.part.isValid({ strict: true })).toBe(true);

    // Subsequent R=3 fillet on the newly sharp (±20, 62, 9.9057) corners succeeds cleanly.
    const targets = [new smlib.Vector(20, 62, 9.905715), new smlib.Vector(-20, 62, 9.905715)];
    const picked = targets.map((t) => {
      let best = [...offsetRes.part.edges()][0];
      let bestD = Infinity;
      for (const e of offsetRes.part.edges()) {
        const d = e.center().sub(t).length;
        if (d < bestD) {
          bestD = d;
          best = e;
        }
      }
      expect(bestD).toBeLessThan(0.05);
      return best;
    });
    const filleted = offsetRes.part.fillet(picked, 3);
    expect(filleted.isValid({ strict: true })).toBe(true);
    expect(offsetRes.part.volume - filleted.volume).toBeCloseTo(8.3215, 2);
  });
});
