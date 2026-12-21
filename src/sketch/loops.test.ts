import { describe, expect, it } from 'vitest';
import { createNewDocument } from '../core/document/types';
import { boundaryCycle, closedLoops, documentLoops, findInnerLoops, loopAt, loopCentroid } from './loops';
import { placementOnFace } from './placement';

type Seg = { sketchId: string; lineId: string; a: [number, number]; b: [number, number] };

function line(id: string, a: [number, number], b: [number, number]): Seg {
  return { sketchId: 'sk', lineId: id, a, b };
}

function square(id: string, x: number, y: number, size: number): Seg[] {
  return [
    line(`${id}b`, [x, y], [x + size, y]),
    line(`${id}r`, [x + size, y], [x + size, y + size]),
    line(`${id}t`, [x + size, y + size], [x, y + size]),
    line(`${id}l`, [x, y + size], [x, y]),
  ];
}

describe('closed sketch loops', () => {
  it('finds one region in a square, whichever way it was drawn', () => {
    const ccw = closedLoops('xy', square('a', 0, 0, 10));
    const cw = closedLoops('xy', [
      line('b', [0, 0], [0, 10]),
      line('l', [0, 10], [10, 10]),
      line('t', [10, 10], [10, 0]),
      line('r', [10, 0], [0, 0]),
    ]);
    expect(ccw).toHaveLength(1);
    expect(cw).toHaveLength(1);
    expect(loopAt(ccw, 'xy', [5, 5])?.key).toBe(ccw[0].key);
    expect(loopAt(ccw, 'xy', [15, 5])).toBeNull();
    expect(loopCentroid(ccw[0].uv)).toEqual([5, 5]);
  });

  it('keeps two regions when they share a line', () => {
    const shared = line('mid', [10, 0], [10, 10]);
    const loops = closedLoops('xy', [
      line('lb', [0, 0], [10, 0]),
      shared,
      line('lt', [10, 10], [0, 10]),
      line('ll', [0, 10], [0, 0]),
      line('rb', [10, 0], [20, 0]),
      line('rr', [20, 0], [20, 10]),
      line('rt', [20, 10], [10, 10]),
    ]);
    expect(loops).toHaveLength(2);
    const left = loopAt(loops, 'xy', [4, 5]);
    const right = loopAt(loops, 'xy', [14, 5]);
    expect(left?.key).not.toBe(right?.key);
    expect(left?.lineIds).toContain('mid');
    expect(right?.lineIds).toContain('mid');
  });

  it('splits a T-junction into two regions', () => {
    const loops = closedLoops('xy', [
      line('bottom', [0, 0], [20, 0]),
      line('right', [20, 0], [20, 10]),
      line('top', [20, 10], [0, 10]),
      line('left', [0, 10], [0, 0]),
      line('split', [10, 0], [10, 10]),
    ]);
    expect(loops).toHaveLength(2);
    expect(loopAt(loops, 'xy', [4, 5])?.lineIds).toContain('split');
    expect(loopAt(loops, 'xy', [14, 5])?.lineIds).toContain('split');
  });

  it('splits a crossing into two regions', () => {
    const loops = closedLoops('xy', [
      line('a', [0, 0], [10, 0]),
      line('b', [10, 0], [10, 10]),
      line('c', [10, 10], [0, 10]),
      line('d', [0, 10], [0, 0]),
      line('e', [0, 0], [10, 10]),
    ]);
    expect(loops).toHaveLength(2);
  });

  it('picks the smallest region when one sits inside another', () => {
    const loops = closedLoops('xy', [...square('out', 0, 0, 30), ...square('in', 10, 10, 10)]);
    expect(loops).toHaveLength(2);
    expect(loopAt(loops, 'xy', [15, 15])?.lineIds.every((id) => id.startsWith('in'))).toBe(true);
    expect(loopAt(loops, 'xy', [2, 2])?.lineIds.every((id) => id.startsWith('out'))).toBe(true);
  });

  it('ignores an open chain', () => {
    expect(closedLoops('xy', [line('a', [0, 0], [10, 0]), line('b', [10, 0], [10, 10])])).toEqual([]);
  });

  it('splits overlapping squares into the two outers and the shared middle', () => {
    const loops = closedLoops('xy', [...square('a', 0, 0, 20), ...square('b', 10, 0, 20)]);
    expect(loops).toHaveLength(3);
    const left = loopAt(loops, 'xy', [5, 10]);
    const middle = loopAt(loops, 'xy', [15, 10]);
    const right = loopAt(loops, 'xy', [25, 10]);
    expect(left?.key).toBeTruthy();
    expect(middle?.key).toBeTruthy();
    expect(right?.key).toBeTruthy();
    expect(new Set([left?.key, middle?.key, right?.key]).size).toBe(3);
    expect(left?.holes).toEqual([]);
    expect(middle?.uv.some((point) => point[0] < 9)).toBe(false);
    expect(right?.uv.some((point) => point[0] < 19)).toBe(false);
  });

  it('counts a face outline, so the border around an inner square is its own region', () => {
    const face = [
      line('face0', [0, 0], [40, 0]),
      line('face1', [40, 0], [40, 40]),
      line('face2', [40, 40], [0, 40]),
      line('face3', [0, 40], [0, 0]),
    ];
    const loops = closedLoops('xy', [...face, ...square('in', 10, 10, 10)]);
    const inner = loopAt(loops, 'xy', [15, 15]);
    const frame = loopAt(loops, 'xy', [2, 2]);
    expect(inner?.lineIds.every((id) => id.startsWith('in'))).toBe(true);
    expect(frame?.holes).toHaveLength(1);
    expect(frame?.lineIds.some((id) => id.startsWith('face'))).toBe(true);
    expect(loopAt(loops, 'xy', [50, 50])).toBeNull();
  });

  it('reads closed sketches from the document and skips hidden, suppressed, and rolled-back ones', () => {
    const doc = createNewDocument('Loops');
    const squareFeature = (id: string, extra: { visible?: boolean; suppressed?: boolean } = {}) => ({
      id,
      type: 'sketch',
      typeVersion: 1,
      name: id,
      suppressed: extra.suppressed ?? false,
      ...(extra.visible === false ? { visible: false } : {}),
      params: {
        plane: 'xy' as const,
        lines: [
          { id: `${id}a`, start: [0, 0] as [number, number], length: '10', angle: '0 deg' },
          { id: `${id}b`, start: [10, 0] as [number, number], length: '10', angle: '90 deg' },
          { id: `${id}c`, start: [10, 10] as [number, number], length: '10', angle: '180 deg' },
          { id: `${id}d`, start: [0, 10] as [number, number], length: '10', angle: '270 deg' },
        ],
      },
      refs: {},
    });
    doc.features = [squareFeature('shown'), squareFeature('hidden', { visible: false }), squareFeature('off', { suppressed: true })];
    expect(documentLoops(doc).map((loop) => loop.sketchId)).toEqual(['shown']);
    doc.rollbackIndex = 0;
    expect(documentLoops(doc)).toEqual([]);
  });

  it('splits two overlapping sketches into the shared middle and the two outers', () => {
    const doc = createNewDocument('Overlap');
    const squareFeature = (id: string, x: number) => ({
      id,
      type: 'sketch',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        plane: 'xy' as const,
        lines: [
          { id: `${id}a`, start: [x, 0] as [number, number], length: '20', angle: '0 deg' },
          { id: `${id}b`, start: [x + 20, 0] as [number, number], length: '20', angle: '90 deg' },
          { id: `${id}c`, start: [x + 20, 20] as [number, number], length: '20', angle: '180 deg' },
          { id: `${id}d`, start: [x, 20] as [number, number], length: '20', angle: '270 deg' },
        ],
      },
      refs: {},
    });
    doc.features = [squareFeature('left', 0), squareFeature('right', 10)];
    const loops = documentLoops(doc);
    expect(loops).toHaveLength(3);
    expect(loopAt(loops, 'xy', [5, 10])?.key).not.toBe(loopAt(loops, 'xy', [15, 10])?.key);
    expect(loopAt(loops, 'xy', [25, 10])?.key).not.toBe(loopAt(loops, 'xy', [15, 10])?.key);
  });

  it('overlaps two sketches on one face even when each click used a different origin', () => {
    const doc = createNewDocument('Face');
    const place = (origin: [number, number, number]) => ({
      origin,
      x: [1, 0, 0] as [number, number, number],
      y: [0, 1, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    });
    const square = (id: string, origin: [number, number, number], x: number) => ({
      id,
      type: 'sketch',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        plane: 'xy' as const,
        placement: place(origin),
        lines: [
          { id: `${id}a`, start: [x, 0] as [number, number], length: '20', angle: '0 deg' },
          { id: `${id}b`, start: [x + 20, 0] as [number, number], length: '20', angle: '90 deg' },
          { id: `${id}c`, start: [x + 20, 20] as [number, number], length: '20', angle: '180 deg' },
          { id: `${id}d`, start: [x, 20] as [number, number], length: '20', angle: '270 deg' },
        ],
      },
      refs: {},
    });
    doc.features = [square('left', [0, 0, 10], 0), square('right', [5, 5, 10], 0)];
    const loops = documentLoops(doc);
    expect(loops.length).toBeGreaterThanOrEqual(3);
    const frame = loops[0].placement;
    const middle = loopAt(loops, 'xy', [12, 12], frame);
    const leftCorner = loopAt(loops, 'xy', [2, 2], frame);
    const rightCorner = loopAt(loops, 'xy', [22, 22], frame);
    expect(middle?.sketchIds.sort()).toEqual(['left', 'right']);
    expect(leftCorner?.uv.some((point) => point[0] < 1 && point[1] < 1)).toBe(true);
    expect(rightCorner?.uv.some((point) => point[0] > 24 && point[1] > 24)).toBe(true);
  });

  it('keeps the on-face quarter of a corner circle selected, and records the solid edges', () => {
    const doc = createNewDocument('Corner');
    const place = placementOnFace([15, 15, 10], [0, 0, 1]);
    doc.features = [
      {
        id: 'face_sk',
        type: 'sketch',
        typeVersion: 1,
        name: 'OnFace',
        suppressed: false,
        params: {
          plane: place.plane,
          placement: place.placement,
          lines: [],
          circles: [{ id: 'c1', center: [15, 15], radius: '10 mm' }],
          outline: [[[-15, -15], [15, -15], [15, 15], [-15, 15]]],
        },
        refs: {},
      },
    ];
    const loops = documentLoops(doc);
    const quarter = loopAt(loops, place.plane, [10, 10], place.placement);
    expect(quarter?.lineIds).toContain('c1');
    expect(quarter?.edgeIds?.some((id) => id.startsWith('face:'))).toBe(true);
    expect(quarter?.edgeIds?.some((id) => id === 'c1')).toBe(true);
    const solidIds = (quarter?.lineIds ?? []).filter((id) => id.startsWith('face:'));
    expect(solidIds.length).toBeGreaterThan(0);
    for (const id of solidIds) expect(quarter?.edgeIds).toContain(id);
    let misses = 0;
    for (let u = 6; u <= 14.6; u += 0.4) {
      for (let v = 6; v <= 14.6; v += 0.4) {
        if (Math.hypot(u - 15, v - 15) >= 8.8) continue;
        const hit = loopAt(loops, place.plane, [u, v], place.placement);
        if (hit?.key !== quarter?.key) misses += 1;
      }
    }
    expect(misses).toBe(0);
  });

  it('keeps the region key when a vertex moves inside the old 0.1 mm bucket', () => {
    const squareAt = (shift: number) =>
      closedLoops('xy', [
        line('ab', [shift, shift], [10 + shift, shift]),
        line('ar', [10 + shift, shift], [10 + shift, 10 + shift]),
        line('at', [10 + shift, 10 + shift], [shift, 10 + shift]),
        line('al', [shift, 10 + shift], [shift, shift]),
      ]);
    const low = squareAt(0.04);
    const high = squareAt(0.06);
    expect(low).toHaveLength(1);
    expect(high).toHaveLength(1);
    const oldSig = (uv: [number, number][]) => uv.map((p) => `${Math.round(p[0] * 10)},${Math.round(p[1] * 10)}`).join(';');
    expect(oldSig(low[0].uv)).not.toBe(oldSig(high[0].uv));
    expect(low[0].key).toBe(high[0].key);
    expect(low[0].key).toBe(`sk|${boundaryCycle(['ab', 'ar', 'at', 'al'])}`);
    expect(low[0].key).not.toMatch(/face:/);
  });

  it('keeps the closed rectangle loop when a dangling line goes inward from an edge', () => {
    const loops = closedLoops('xy', [
      line('b', [0, 0], [20, 0]),
      line('r', [20, 0], [20, 20]),
      line('t', [20, 20], [0, 20]),
      line('l', [0, 20], [0, 0]),
      line('inward', [10, 0], [10, 8]),
    ]);
    expect(loops).toHaveLength(1);
    expect(loopAt(loops, 'xy', [5, 10])).not.toBeNull();
  });

  it('finds 100 disjoint patterned circles with full 64-segment tessellation and nested concentric hole', () => {
    const doc = createNewDocument('Circles100');
    const circles: { id: string; center: [number, number]; radius: string }[] = [];
    for (let row = 0; row < 10; row++) {
      for (let col = 0; col < 10; col++) {
        circles.push({
          id: `c_${row}_${col}`,
          center: [col * 20, row * 20],
          radius: '5 mm',
        });
      }
    }
    // Also add an outer concentric circle around c_0_0 to verify hole nesting still runs
    circles.push({ id: 'c_outer', center: [0, 0], radius: '8 mm' });
    doc.features = [
      {
        id: 'sk_100',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [],
          circles,
        },
        refs: {},
      },
    ];
    const loops = documentLoops(doc);
    expect(loops).toHaveLength(101);
    const outer = loops.find((l) => l.key === 'sk_100|c_outer');
    expect(outer).toBeDefined();
    expect(outer!.uv).toHaveLength(64);
    expect(outer!.holes).toHaveLength(1);
    const inner = loops.find((l) => l.key === 'sk_100|c_0_0');
    expect(inner?.uv).toHaveLength(64);
  });

  it('splits an arc analytically at an interior cusp endpoint and preserves sharp cusp tips', () => {
    // Mirrors Tooth Brush Holder Sketch15 Curves 4, 5, 7: an arc (R=1.5156) terminates
    // on the interior of another arc (R=2.233) at a sharp tangent-like cusp tip.
    const doc = createNewDocument('CuspArc');
    doc.features = [
      {
        id: 'sk_cusp',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch15',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [{ id: 'l4', start: [18, 18.5], length: '0.15 mm', angle: '90 deg' }],
          arcs: [
            { id: 'a5', start: [18, 18.5], end: [19.682186, 20.663999], mid: [19.212174, 19.293539] },
            { id: 'a7', start: [18, 18.65], end: [18.905841, 18.971532], mid: [18.479086, 18.737052] },
          ],
        },
        refs: {},
      },
    ];
    const loops = documentLoops(doc);
    expect(loops).toHaveLength(1);
    const crescent = loops[0]!;
    expect(crescent.uv.length).toBeGreaterThanOrEqual(16);
    const hasExactTip = crescent.uv.some(
      ([u, v]) => Math.hypot(u - 18.905841, v - 18.971532) < 1e-4,
    );
    expect(hasExactTip).toBe(true);
    let twiceArea = 0;
    for (let i = 0; i < crescent.uv.length; i += 1) {
      const a = crescent.uv[i]!;
      const b = crescent.uv[(i + 1) % crescent.uv.length]!;
      twiceArea += a[0] * b[1] - b[0] * a[1];
    }
    expect(Math.abs(twiceArea) / 2).toBeCloseTo(0.058, 2);
  });

  it('splits a circle analytically at tangent line endpoints without flattening the arc apex', () => {
    const doc = createNewDocument('CircleTangentSplit');
    doc.features = [
      {
        id: 'sk_circ_tan',
        type: 'sketch',
        typeVersion: 1,
        name: 'SketchCircleTangent',
        suppressed: false,
        params: {
          plane: 'xy',
          circles: [{ id: 'c1', center: [0, 3], radius: '3 mm' }],
          lines: [
            { id: 'l_top', start: [-3, 6], length: '6 mm', angle: '0 deg' },
            { id: 'l_mid', start: [0, 3], length: '3 mm', angle: '90 deg' },
            { id: 'l_left', start: [-3, 3], length: '3 mm', angle: '90 deg' },
            { id: 'l_right', start: [3, 3], length: '3 mm', angle: '90 deg' },
          ],
        },
        refs: {},
      },
    ];
    const loops = documentLoops(doc);
    expect(loops.length).toBeGreaterThanOrEqual(2);
    for (const loop of loops) {
      for (const [u, v] of loop.uv) {
        if (Math.hypot(u - 0, v - 3) <= 3.01 && Math.abs(v - 6) > 1e-4 && Math.abs(u) > 1e-4 && Math.abs(Math.abs(u) - 3) > 1e-4 && v > 3.01) {
          expect(Math.hypot(u - 0, v - 3)).toBeCloseTo(3, 4);
        }
      }
    }
  });

  it('splits a circle cleanly when long lines cross very close inside their endpoints', () => {
    const doc = createNewDocument('LongLineNearEndpointSplit');
    doc.features = [
      {
        id: 'sk_long_split',
        type: 'sketch',
        typeVersion: 1,
        name: 'SketchLongSplit',
        suppressed: false,
        params: {
          plane: 'xy',
          circles: [{ id: 'c_big', center: [-8.164762, 143.369567], radius: '17.855 mm' }],
          lines: [
            { id: 'l1', start: [-26.019762, 141.719567], length: '39.844085 mm', angle: '0 deg' },
            { id: 'l2', start: [-26.019762, 145.019567], length: '39.844085 mm', angle: '0 deg' },
          ],
        },
        refs: {},
      },
    ];
    const loops = documentLoops(doc);
    expect(loops).toHaveLength(3);
    const areas = loops.map((l) => {
      let a = 0;
      for (let i = 0; i < l.uv.length; i += 1) {
        const p = l.uv[i]!;
        const q = l.uv[(i + 1) % l.uv.length]!;
        a += p[0] * q[1] - q[0] * p[1];
      }
      return Math.abs(a) * 0.5;
    });
    expect(areas.some((a) => Math.abs(a - 117.675) < 0.5)).toBe(true);
  });

  it('finds all nested inner loops inside a container loop and ignores outside loops', () => {
    const doc = createNewDocument('InnerLoops');
    doc.features = [
      {
        id: 'sk_grid',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'r1', start: [0, 0], length: '100 mm', angle: '0 deg' },
            { id: 'r2', start: [100, 0], length: '60 mm', angle: '90 deg' },
            { id: 'r3', start: [100, 60], length: '100 mm', angle: '180 deg' },
            { id: 'r4', start: [0, 60], length: '60 mm', angle: '-90 deg' },
          ],
          circles: [
            { id: 'c1', center: [20, 30], radius: '5 mm' },
            { id: 'c2', center: [50, 30], radius: '8 mm' },
            { id: 'c3', center: [50, 30], radius: '3 mm' },
            { id: 'c_out', center: [150, 30], radius: '5 mm' },
          ],
        },
        refs: {},
      },
    ];
    const loops = documentLoops(doc);
    const outer = loops.find((l) => l.uv.length === 4)!;
    expect(outer).toBeDefined();
    const inner = findInnerLoops(outer, loops);
    expect(inner.map((l) => l.key).sort()).toEqual([
      'sk_grid|c1',
      'sk_grid|c2',
      'sk_grid|c3',
    ]);
    // A leaf circle has no inner loops
    const leaf = loops.find((l) => l.key === 'sk_grid|c1')!;
    expect(findInnerLoops(leaf, loops)).toHaveLength(0);
  });

  it('preserves a 0.005 mm wide concentric arc crescent using adaptive weld tolerance', () => {
    const doc = createNewDocument('ThinCrescent');
    const rOut = 9.999999;
    const rIn = 9.995001;
    const cx = -80;
    const cy = -234;
    const diag = Math.SQRT1_2;
    doc.features = [
      {
        id: 'sk_thin',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch17',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'l_left', start: [cx - rIn, cy], length: String(rOut - rIn) + ' mm', angle: '180 deg' },
            { id: 'l_bot', start: [cx, cy - rOut], length: String(rOut - rIn) + ' mm', angle: '90 deg' },
          ],
          arcs: [
            {
              id: 'a_out',
              start: [cx - rOut, cy],
              end: [cx, cy - rOut],
              mid: [cx - rOut * diag, cy - rOut * diag],
            },
            {
              id: 'a_in',
              start: [cx - rIn, cy],
              end: [cx, cy - rIn],
              mid: [cx - rIn * diag, cy - rIn * diag],
            },
          ],
        },
        refs: {},
      },
    ];
    const loops = documentLoops(doc);
    expect(loops).toHaveLength(1);
    const uv = loops[0]!.uv;
    let twiceArea = 0;
    for (let i = 0; i < uv.length; i += 1) {
      const a = uv[i]!;
      const b = uv[(i + 1) % uv.length]!;
      twiceArea += a[0] * b[1] - b[0] * a[1];
    }
    const expected = (Math.PI / 4) * (rOut * rOut - rIn * rIn);
    expect(Math.abs(twiceArea) * 0.5).toBeCloseTo(expected, 2);
  });

  it('splits intersecting circle and large arc analytically without flat chord sagitta', () => {
    const doc = createNewDocument('CircleArcIntersect');
    doc.features = [
      {
        id: 'sk_ca',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch21',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'l0', start: [-54.167421, -30], length: '60 mm', angle: '90 deg' },
            { id: 'l1', start: [-54.167421, 30], length: '13.478717 mm', angle: '180 deg' },
            { id: 'l2', start: [-67.646138, -30], length: '13.478717 mm', angle: '0 deg' },
          ],
          arcs: [
            { id: 'a0', start: [-67.646138, 30], mid: [-74, 0], end: [-67.646138, -30] },
          ],
          circles: [
            { id: 'c0', center: [-70, 0], radius: '1.5 mm' },
            { id: 'c1', center: [-70, 0], radius: '5 mm' },
          ],
        },
        refs: {},
      },
    ];
    const loops = documentLoops(doc);
    // D-shaped outer pocket region between R=5 circle and R=74 arc (area ~67.257 mm^2)
    const dLoop = loops.find((l) => {
      const area = Math.abs(
        l.uv.reduce((acc, p, i) => {
          const q = l.uv[(i + 1) % l.uv.length]!;
          return acc + p[0] * q[1] - q[0] * p[1];
        }, 0),
      ) * 0.5;
      return area > 60 && area < 75;
    });
    expect(dLoop).toBeDefined();
    // Vertices sitting along the R=74 outer arc must lie accurately on radius 74 (no coarse chord sagitta)
    const onOuterArc = dLoop!.uv.filter((_, i) => dLoop!.edgeIds?.[i] === 'a0' && dLoop!.edgeIds?.[(i + dLoop!.uv.length - 1) % dLoop!.uv.length] === 'a0');
    expect(onOuterArc.length).toBeGreaterThanOrEqual(4);
    for (const [u, v] of onOuterArc) {
      expect(Math.abs(Math.hypot(u, v) - 74)).toBeLessThan(1e-4);
    }
  });
});
