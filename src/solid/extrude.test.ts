import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../solid/extrudeTool';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { documentRecipeKey } from '../core/document/recipe';
import { documentLoops, pointInRegion } from '../sketch/loops';
import { sketchToolForKey, sketchTools } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { loopsForProfiles } from './extrude';
import './extrude';

function square() {
  const { dispatch } = useDocumentStore.getState();
  dispatch({
    type: 'sketch.create',
    version: 1,
    params: { id: 'sk', plane: 'xy' },
    meta: { source: 'test' },
  });
  const lines = [
    { start: [0, 0], length: '10', angle: '0 deg' },
    { start: [10, 0], length: '10', angle: '90 deg' },
    { start: [10, 10], length: '10', angle: '180 deg' },
    { start: [0, 10], length: '10', angle: '270 deg' },
  ];
  for (const line of lines) {
    dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk', plane: 'xy', ...line },
      meta: { source: 'test' },
    });
  }
}

describe('extrude command', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSketchStore.setState({
      mode: 'idle',
      plane: null,
      sketchId: null,
      draft: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
    });
  });

  it('is on E and Push/Pull is on Q', () => {
    expect(sketchTools().find((tool) => tool.id === 'extrude')?.shortcut).toBe('E');
    expect(sketchToolForKey('e')?.id).toBe('extrude');
    expect(sketchToolForKey('q')?.id).toBe('pushPull');
  });

  it('adds a body and undo removes it', () => {
    square();
    const doc = useDocumentStore.getState().document;
    const lines = (doc.features[0].params.lines as { id: string }[]).map((line) => line.id);
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk', lines }],
        distance: '10',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude' },
    });
    const made = useDocumentStore.getState().document;
    expect(made.features[1].type).toBe('solid.extrude');
    expect(made.features[1].name).toBe('Extrude1');
    const bodyId = String(made.features[1].params.body);
    expect(made.bodies[bodyId].name).toBe('Body1');

    useDocumentStore.getState().dispatch({
      type: 'feature.delete',
      version: 1,
      params: { id: made.features[1].id },
      meta: { source: 'test' },
    });
    expect(useDocumentStore.getState().document.bodies[bodyId]).toBeUndefined();
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.bodies[bodyId].name).toBe('Body1');
  });

  it('hides the sketch, and undo steps back into it', () => {
    square();
    const lines = (useDocumentStore.getState().document.features[0].params.lines as { id: string }[]).map((line) => line.id);
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk', lines }],
        distance: '8',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude' },
    });
    const made = useDocumentStore.getState().document;
    expect(made.features[0].visible).toBe(false);
    expect(made.features[1].type).toBe('solid.extrude');
    useSketchStore.setState({ mode: 'idle', plane: null, sketchId: null, draft: [] });

    useDocumentStore.getState().undo();
    const restored = useSketchStore.getState();
    expect(restored.mode).toBe('sketch');
    expect(restored.sketchId).toBe('sk');
    expect(restored.plane).toBe('xy');
    expect(useDocumentStore.getState().document.features[0].visible).not.toBe(false);
    expect(useDocumentStore.getState().document.features.some((feature) => feature.type === 'solid.extrude')).toBe(false);

    useDocumentStore.getState().redo();
    expect(useSketchStore.getState().mode).toBe('idle');
    expect(useDocumentStore.getState().document.features[0].visible).toBe(false);
  });

  it('refuses a cut when nothing is there to cut', () => {
    square();
    const lines = (useDocumentStore.getState().document.features[0].params.lines as { id: string }[]).map((line) => line.id);
    expect(() =>
      useDocumentStore.getState().dispatch({
        type: 'solid.extrude',
        version: 1,
        params: {
          profiles: [{ sketch: 'sk', lines }],
          distance: '5',
          span: 'one',
          operation: 'cut',
        },
        meta: { source: 'test' },
      }),
    ).toThrow(/Cut needs a body/);
  });

  it('stores the sketch lines, not a baked polygon', () => {
    square();
    const lines = (useDocumentStore.getState().document.features[0].params.lines as { id: string }[]).map((line) => line.id);
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk', lines, uv: [[0, 0], [10, 0], [10, 10], [0, 10]], holes: [[[1, 1], [2, 1], [2, 2]]] }],
        distance: '10',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });
    const feature = useDocumentStore.getState().document.features[1];
    const profile = (feature.params.profiles as { lines: string[]; uv?: unknown; holes?: unknown }[])[0];
    expect(profile.lines).toEqual(lines);
    expect(profile.uv).toBeUndefined();
    expect(profile.holes).toBeUndefined();
    expect('applyKernelReport' in useDocumentStore.getState()).toBe(false);
    expect('syncKernelBodies' in useDocumentStore.getState()).toBe(false);
  });

  it('rebuilds the profile from the sketch after a line edit', () => {
    square();
    const doc = useDocumentStore.getState().document;
    const lines = (doc.features[0].params.lines as { id: string; start: [number, number]; length: string; angle: string }[]);
    const ids = lines.map((line) => line.id);
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk', lines: ids }],
        distance: '10',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });
    const made = useDocumentStore.getState().document;
    const profile = (made.features[1].params.profiles as { sketch: string; lines: string[] }[])[0];
    const before = loopsForProfiles(made, [profile]);
    expect(Math.max(...before[0].uv.map((point) => point[0]))).toBeCloseTo(10);

    const wider = lines.map((line, index) => {
      if (index === 0) return { ...line, length: '20' };
      if (index === 1) return { ...line, start: [20, 0] as [number, number] };
      if (index === 2) return { ...line, start: [20, 10] as [number, number], length: '20' };
      return line;
    });
    const edited = {
      ...made,
      features: made.features.map((feature, index) =>
        index === 0 ? { ...feature, params: { ...feature.params, lines: wider } } : feature,
      ),
    };
    const after = loopsForProfiles(edited, [profile]);
    expect(Math.max(...after[0].uv.map((point) => point[0]))).toBeCloseTo(20);
    expect(Math.max(...after[0].uv.map((point) => point[1]))).toBeCloseTo(10);

    const opened = {
      ...edited,
      features: edited.features.map((feature, index) =>
        index === 0 ? { ...feature, params: { ...feature.params, lines: wider.slice(0, 3) } } : feature,
      ),
    };
    expect(() => loopsForProfiles(opened, [profile])).toThrow(/no longer a closed loop/);
  });

  it('leaves the recipe alone when a kernel report is the only change', () => {
    square();
    const doc = useDocumentStore.getState().document;
    const key = documentRecipeKey(doc);
    const marked = {
      ...doc,
      features: doc.features.map((feature) => ({
        ...feature,
        status: 'error' as const,
        statusMessage: 'Skipped because an earlier feature failed.',
      })),
    };
    expect(documentRecipeKey(marked)).toBe(key);
  });

  it('keeps resolving a circle profile when dragged halfway across a rectangle edge in the same sketch', () => {
    const sketchId = 'sk_overlap';
    const rectLines = [
      { id: 'r1', start: [0, 0] as [number, number], length: '20', angle: '0 deg' },
      { id: 'r2', start: [20, 0] as [number, number], length: '20', angle: '90 deg' },
      { id: 'r3', start: [20, 20] as [number, number], length: '20', angle: '180 deg' },
      { id: 'r4', start: [0, 20] as [number, number], length: '20', angle: '270 deg' },
    ];
    const doc = {
      ...useDocumentStore.getState().document,
      features: [
        {
          id: sketchId,
          type: 'sketch',
          typeVersion: 1,
          name: 'Sketch1',
          visible: true,
          suppressed: false,
          refs: {},
          params: {
            plane: 'xy',
            lines: rectLines,
            circles: [{ id: 'c1', center: [20, 10] as [number, number], radius: '5' }],
          },
        },
      ],
    };
    const rectLoops = loopsForProfiles(doc, [{ sketch: sketchId, lines: ['r1', 'r2', 'r3', 'r4'] }]);
    expect(rectLoops).toHaveLength(1);
    expect(rectLoops[0].lineIds).toContain('c1');
    const circleLoops = loopsForProfiles(doc, [{ sketch: sketchId, lines: ['c1'] }]);
    expect(circleLoops).toHaveLength(1);
    expect(circleLoops[0].uv.length).toBeGreaterThan(8);
  });

  it('deletes one body without jumping back into sketch mode', () => {
    square();
    const lines = (useDocumentStore.getState().document.features[0].params.lines as { id: string }[]).map((line) => line.id);
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk', lines }],
        distance: '8',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude' },
    });
    const made = useDocumentStore.getState().document;
    const bodyId = String(made.features[1].params.body);
    useSketchStore.setState({ mode: 'idle', plane: null, sketchId: null, draft: [] });

    useDocumentStore.getState().dispatch({
      type: 'body.delete',
      version: 1,
      params: { id: bodyId },
      meta: { source: 'ui', label: 'Delete Body' },
    });

    expect(useSketchStore.getState().mode).toBe('idle');
    expect(useSketchStore.getState().sketchId).toBeNull();
    expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.removeBody')).toBe(true);
    expect(useDocumentStore.getState().document.bodies[bodyId]).toBeUndefined();

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.bodies[bodyId]).toBeDefined();
    expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.removeBody')).toBe(false);
  });

  it('extrudes an outline sketch without line ids', () => {
    const tool = globalCommandRegistry.exportToolSchemas().find((item) => item.name === 'solid.extrude');
    expect(tool?.description).toMatch(/omit lines/i);
    expect(tool?.description).toMatch(/outline loop is a profile/i);
    const profile = (
      tool?.parameters as { properties?: { profiles?: { items?: { properties?: Record<string, unknown>; required?: string[] } } } }
    ).properties?.profiles?.items;
    expect(profile?.properties?.outline).toBeTruthy();
    expect(profile?.required ?? []).not.toContain('lines');

    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk',
        plane: 'xy',
        outline: [
          [
            [0, 0],
            [50, 0],
            [50, 40],
            [0, 40],
          ],
          [
            [3, 3],
            [47, 3],
            [47, 37],
            [3, 37],
          ],
        ],
      },
      meta: { source: 'test' },
    });
    const sketched = useDocumentStore.getState().document;
    const autoLoops = loopsForProfiles(sketched, [{ sketch: 'sk' }]);
    expect(autoLoops).toHaveLength(1);
    expect(autoLoops[0]?.holes).toHaveLength(1);
    expect(loopsForProfiles(sketched, [{ sketch: 'sk', outline: 0 }])).toHaveLength(1);
    expect(loopsForProfiles(sketched, [{ sketch: 'sk', outline: 1 }])).toHaveLength(1);
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk', outline: 0 }],
        distance: '20',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude' },
    });
    const made = useDocumentStore.getState().document;
    const extrude = made.features.find((feature) => feature.type === 'solid.extrude');
    expect(extrude).toBeTruthy();
    const profiles = extrude?.params.profiles as { lines: string[] }[];
    expect(profiles).toHaveLength(1);
    expect(profiles[0].lines).toHaveLength(4);
    expect(profiles[0].lines.every((id) => id.startsWith('ln_'))).toBe(true);
    expect(extrude?.params.distance).toEqual({ expr: '20', unit: 'length' });
    expect(made.features.some((feature) => feature.type === 'sketch')).toBe(true);
    const before = made.features.length;
    expect(() =>
      useDocumentStore.getState().dispatch({
        type: 'solid.extrude',
        version: 1,
        params: {
          profiles: [{ sketch: 'missing' }],
          distance: '3',
          span: 'one',
          operation: 'new',
        },
        meta: { source: 'test' },
      }),
    ).toThrow(/No sketch named/);
    expect(useDocumentStore.getState().document.features.length).toBe(before);
  });

  it('self-heals mixed sketch + hosted face outline profiles when face outline edge indices shift', () => {
    const sketchId = 'sk_hosted';
    // Host face rectangle rotated by 1 vertex so its top/bottom edges are now :0 and :2 instead of :1 and :3
    const rotatedOutline: [number, number][][] = [
      [
        [10, 5],
        [-10, 5],
        [-10, -5],
        [10, -5],
      ],
    ];
    const doc = {
      ...useDocumentStore.getState().document,
      features: [
        {
          id: sketchId,
          type: 'sketch',
          typeVersion: 1,
          name: 'Sketch5',
          visible: true,
          suppressed: false,
          refs: {},
          params: {
            plane: 'xz',
            outline: rotatedOutline,
            lines: [
              { id: 'l_bot', start: [-2, -5] as [number, number], length: '4', angle: '0 deg' },
              { id: 'l_right', start: [2, -5] as [number, number], length: '10', angle: '90 deg' },
              { id: 'l_top', start: [2, 5] as [number, number], length: '4', angle: '180 deg' },
              { id: 'l_left', start: [-2, 5] as [number, number], length: '10', angle: '-90 deg' },
            ],
          },
        },
      ],
    };
    // Extrude profile remembers the OLD outline edge indices (:1 and :3) plus the 4 sketch lines and interior point
    const matched = loopsForProfiles(doc, [
      {
        sketch: sketchId,
        lines: ['l_bot', `face:${sketchId}:0:3`, 'l_right', 'l_top', `face:${sketchId}:0:1`, 'l_left'],
        at: [0, 0],
      },
    ]);
    expect(matched).toHaveLength(1);
    expect(matched[0].uv).toHaveLength(4);
  });

  it('extrudes sketch profiles with taper angle (negative narrows inward, positive flares outward, symmetric)', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { regenerateDocument } = await import('../kernel/regen');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const makeSquare = () => {
      useDocumentStore.getState().reset();
      useDocumentStore.getState().dispatch({
        type: 'sketch.create',
        version: 1,
        params: {
          id: 'sk_taper',
          plane: 'xy',
          outline: [[[-10, -10], [10, -10], [10, 10], [-10, 10]]],
        },
        meta: { source: 'test' },
      });
    };

    // Negative taper (-10 deg) narrows inward: volume < 20*20*20 = 8000
    makeSquare();
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk_taper' }],
        distance: '20 mm',
        taper: '-10 deg',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });
    const negRes = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(negRes.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(negRes.solids).toHaveLength(1);
    expect(negRes.solids[0]!.volume).toBeLessThan(7500);
    expect(negRes.solids[0]!.volume).toBeGreaterThan(3000);

    // Positive taper (+10 deg) flares outward: volume > 8000
    makeSquare();
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk_taper' }],
        distance: '20 mm',
        taper: '10 deg',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });
    const posRes = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(posRes.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(posRes.solids).toHaveLength(1);
    expect(posRes.solids[0]!.volume).toBeGreaterThan(8500);

    // Symmetric tapered extrude (-10 deg)
    makeSquare();
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk_taper' }],
        distance: '20 mm',
        taper: '-10 deg',
        span: 'symmetric',
        operation: 'new',
      },
      meta: { source: 'test' },
    });
    const symRes = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(symRes.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(symRes.solids).toHaveLength(1);
    expect(symRes.solids[0]!.volume).toBeLessThan(15500);
    expect(symRes.solids[0]!.volume).toBeGreaterThan(8000);
  });

  it('extrudes concentric circles as a hollow ring when lines are omitted or both circle ids are passed', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { regenerateDocument } = await import('../kernel/regen');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    useDocumentStore.getState().reset();
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_ring', plane: 'xy' },
      meta: { source: 'test' },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: { sketch: 'sk_ring', id: 'cir_outer', plane: 'xy', center: [0, 0], radius: 20 },
      meta: { source: 'test' },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: { sketch: 'sk_ring', id: 'cir_inner', plane: 'xy', center: [0, 0], radius: 10 },
      meta: { source: 'test' },
    });

    const sketched = useDocumentStore.getState().document;

    // 1. Omitting `lines` on concentric circles returns only the hollow outer ring (not the inner plug)
    const autoLoops = loopsForProfiles(sketched, [{ sketch: 'sk_ring' }]);
    expect(autoLoops).toHaveLength(1);
    expect(autoLoops[0]?.lineIds).toEqual(['cir_outer']);
    expect(autoLoops[0]?.holes).toHaveLength(1);

    // 2. Passing both outer + inner boundary ids together in one profile also resolves to the hollow ring
    const combinedLoops = loopsForProfiles(sketched, [{ sketch: 'sk_ring', lines: ['cir_outer', 'cir_inner'] }]);
    expect(combinedLoops).toHaveLength(1);
    expect(combinedLoops[0]?.lineIds).toEqual(['cir_outer']);
    expect(combinedLoops[0]?.holes).toHaveLength(1);

    // 3. Explicitly passing only the inner circle still selects the inner disc (e.g. for a center shaft/cut)
    const innerOnly = loopsForProfiles(sketched, [{ sketch: 'sk_ring', lines: ['cir_inner'] }]);
    expect(innerOnly).toHaveLength(1);
    expect(innerOnly[0]?.lineIds).toEqual(['cir_inner']);
    expect(innerOnly[0]?.holes).toHaveLength(0);

    // 4. Real 3D WASM extrude produces a hollow tube: pi * (20^2 - 10^2) * 10 ~= 9424.8 mm^3 (NOT solid ~12566 mm^3)
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk_ring' }],
        distance: '10 mm',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });
    const res = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(res.features.find((f) => f.status === 'error')).toBeUndefined();
    expect(res.solids).toHaveLength(1);
    const expectedRingVolume = Math.PI * (20 * 20 - 10 * 10) * 10;
    expect(Math.abs(res.solids[0]!.volume - expectedRingVolume)).toBeLessThan(expectedRingVolume * 0.03);
  });

  it('self-heals multi-region sketch profiles split by a circular host outline when resized past or inside the outline', () => {
    const sketchId = 'sk_on_cyl';
    const radius = 37;
    const circleOutline: [number, number][] = Array.from({ length: 60 }, (_, i) => {
      const a = (i / 60) * Math.PI * 2;
      return [Math.cos(a) * radius, Math.sin(a) * radius];
    });
    const makeRectDoc = (hx: number, hy: number, dropLeft = false) => ({
      ...useDocumentStore.getState().document,
      features: [
        {
          id: sketchId,
          type: 'sketch',
          typeVersion: 1,
          name: 'SketchOnCyl',
          visible: true,
          suppressed: false,
          refs: {},
          params: {
            plane: 'xy',
            outline: [circleOutline],
            lines: [
              { id: 'l_bot', start: [-hx, -hy] as [number, number], length: `${hx * 2}`, angle: '0 deg' },
              { id: 'l_right', start: [hx, -hy] as [number, number], length: `${hy * 2}`, angle: '90 deg' },
              { id: 'l_top', start: [hx, hy] as [number, number], length: `${hx * 2}`, angle: '180 deg' },
              ...(dropLeft
                ? []
                : [{ id: 'l_left', start: [-hx, hy] as [number, number], length: `${hy * 2}`, angle: '-90 deg' }]),
            ],
          },
        },
      ],
    });
    const ringArea = (uv: [number, number][]) => {
      let twice = 0;
      for (let i = 0; i < uv.length; i += 1) {
        const p = uv[i]!;
        const q = uv[(i + 1) % uv.length]!;
        twice += p[0] * q[1] - q[0] * p[1];
      }
      return Math.abs(twice) * 0.5;
    };
    const totalArea = (loops: ReturnType<typeof loopsForProfiles>) =>
      loops.reduce((sum, loop) => sum + ringArea(loop.uv) - loop.holes.reduce((hs, h) => hs + ringArea(h), 0), 0);

    // Initial state: 66x62 rect overlaps R=37 circle -> 5 sub-regions (center + 4 corner ears)
    const initialDoc = makeRectDoc(33, 31);
    const initialLoops = documentLoops(initialDoc, true).filter((l) => l.sketchId === sketchId);
    const rectPoints: [number, number][] = [
      [0, 0],
      [-31, -29],
      [31, -29],
      [31, 29],
      [-31, 29],
    ];
    const selectedProfiles = rectPoints.map((pt) => {
      const hit = initialLoops.find((l) => l.uv.length >= 3 && pointInRegion(pt, l));
      expect(hit).toBeDefined();
      return { sketch: sketchId, lines: [...hit!.lineIds], at: pt };
    });
    expect(selectedProfiles).toHaveLength(5);

    // 1. Widening X past circle radius (hx=41 > 37, hy=31 < 37) merges 5 sub-regions into 3
    const wideXDoc = makeRectDoc(41, 31);
    const wideXLoops = loopsForProfiles(wideXDoc, selectedProfiles);
    expect(wideXLoops).toHaveLength(3);
    expect(Math.abs(totalArea(wideXLoops) - 82 * 62)).toBeLessThan(1);

    // 2. Selecting ONLY the center sub-region keeps only the center region inside the circle
    const centerOnly = loopsForProfiles(wideXDoc, [selectedProfiles[0]!]);
    expect(centerOnly).toHaveLength(1);
    expect(totalArea(centerOnly)).toBeLessThan(82 * 62 - 500);

    // 3. Widening BOTH X and Y completely outside the circle keeps full solid rectangle (outer ring + inner disk)
    const wideBothDoc = makeRectDoc(45, 45);
    const wideBothLoops = loopsForProfiles(wideBothDoc, selectedProfiles);
    expect(wideBothLoops).toHaveLength(2);
    expect(Math.abs(totalArea(wideBothLoops) - 90 * 90)).toBeLessThan(2);

    // 4. Shrinking strictly inside the circle deduplicates cleanly to 1 inner rectangle (not the outer circle ring)
    const narrowDoc = makeRectDoc(15, 15);
    const narrowLoops = loopsForProfiles(narrowDoc, selectedProfiles);
    expect(narrowLoops).toHaveLength(1);
    expect(Math.abs(totalArea(narrowLoops) - 30 * 30)).toBeLessThan(1);

    // 5. Genuinely opening/deleting a sketch line still throws
    const brokenDoc = makeRectDoc(41, 31, true);
    expect(() => loopsForProfiles(brokenDoc, selectedProfiles)).toThrow(/no longer a closed loop/);
  });

  it('isolates a pure-sketch profile cleanly even when host outlineCurves cross through it', () => {
    const sk = structuredClone(useDocumentStore.getState().document);
    sk.features = [
      {
        id: 'sk_hosted',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'yz',
          lines: [
            { id: 'l1', start: [-30, 15], length: { expr: '14 mm', unit: 'length' }, angle: { expr: '0 deg', unit: 'angle' } },
            { id: 'l2', start: [-16, 15], length: { expr: '47 mm', unit: 'length' }, angle: { expr: '90 deg', unit: 'angle' } },
            { id: 'l3', start: [-16, 62], length: { expr: '14 mm', unit: 'length' }, angle: { expr: '180 deg', unit: 'angle' } },
            { id: 'l4', start: [-30, 62], length: { expr: '47 mm', unit: 'length' }, angle: { expr: '-90 deg', unit: 'angle' } },
          ],
          outline: [[[-40, 40], [-10, 40], [-10, 50], [-40, 50]]],
          outlineCurves: [[
            { kind: 'line', a: [-40, 40], b: [-10, 40] },
            { kind: 'line', a: [-10, 40], b: [-10, 50] },
            { kind: 'line', a: [-10, 50], b: [-40, 50] },
            { kind: 'line', a: [-40, 50], b: [-40, 40] },
          ]],
        },
      },
    ];
    const loops = loopsForProfiles(sk, [
      { sketch: 'sk_hosted', lines: ['l1', 'l2', 'l3', 'l4'], at: [-23, 38.5] },
    ]);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.lineIds.sort()).toEqual(['l1', 'l2', 'l3', 'l4']);
  });
});

