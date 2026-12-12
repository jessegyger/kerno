import { describe, expect, it } from 'vitest';
import * as smlib from '@classcad/smlibwasm';
import { detectCircle, loopToEdges } from './adapter';

function circlePoints(radius: number, count: number, center: [number, number] = [0, 0]): [number, number][] {
  const points: [number, number][] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2;
    points.push([center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)]);
  }
  return points;
}

/** The profile a Fusion rounded rectangle produces: endpoints of the flats, dense rounds. */
function roundedRectangle(): [number, number][] {
  const arcs: [number, number][][] = [
    [[0, 4], [0, 3.5], [0.1, 3], [0.3, 2.5], [0.5, 2], [0.8, 1.6], [1.2, 1.2], [1.6, 0.8], [2, 0.5], [2.5, 0.3], [3, 0.1], [3.5, 0]],
    [[168, 0], [168.5, 0], [169, 0.1], [169.5, 0.3], [170, 0.5], [170.4, 0.8], [170.8, 1.2], [171.2, 1.6], [171.5, 2], [171.7, 2.5], [171.9, 3], [172, 3.5], [172, 4]],
    [[172, 116], [172, 116.5], [171.9, 117], [171.7, 117.5], [171.5, 118], [171.2, 118.4], [170.8, 118.8], [170.4, 119.2], [170, 119.5], [169.5, 119.7], [169, 119.9], [168.5, 120], [168, 120]],
    [[4, 120], [3.5, 120], [3, 119.9], [2.5, 119.7], [2, 119.5], [1.6, 119.2], [1.2, 118.8], [0.8, 118.4], [0.5, 118], [0.3, 117.5], [0.1, 117], [0, 116.5], [0, 116]],
  ];
  return [[4, 0], [168, 0], ...arcs[1], [172, 116], ...arcs[2], [168, 120], ...arcs[3], [4, 120], ...arcs[0]];
}

describe('detectCircle', () => {
  it('finds a sampled circle', () => {
    const found = detectCircle(circlePoints(25, 32, [10, -4]));
    expect(found).not.toBeNull();
    expect(found!.radius).toBeCloseTo(25, 3);
    expect(found!.center[0]).toBeCloseTo(10, 3);
    expect(found!.center[1]).toBeCloseTo(-4, 3);
  });

  it('finds a sparse circle', () => {
    expect(detectCircle(circlePoints(3, 8))).not.toBeNull();
  });

  it('does not turn a rounded rectangle into a circle', () => {
    // Every corner-round point sits within 5% of the circle through the corners, which is
    // how this used to become a cylinder when extruded.
    expect(detectCircle(roundedRectangle())).toBeNull();
  });

  it('does not turn a square into a circle', () => {
    expect(
      detectCircle([
        [0, 0],
        [40, 0],
        [40, 40],
        [0, 40],
        [0, 0],
        [20, 0],
        [40, 20],
        [20, 40],
        [0, 20],
        [10, 10],
      ]),
    ).toBeNull();
  });
});

function sampleArcUv(
  cx: number,
  cy: number,
  r: number,
  a0: number,
  a1: number,
  steps = 8,
): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const a = a0 + ((a1 - a0) * i) / steps;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

describe('loopToEdges', () => {
  it('does not swallow short tangent straight segments into adjacent R=3 and R=4 corner arcs', () => {
    // Mirrors Tooth Brush Holder Sketch4 loop with 0.5 mm straight segments at y=-18.5 and y=-17.5.
    const uv: [number, number][] = [
      [-4, -18.5],
      [-4, -17.5],
      ...sampleArcUv(-4.5, -14.5, 3, -Math.PI / 2, -Math.PI),
      ...sampleArcUv(-4.5, 14.5, 3, Math.PI, Math.PI / 2),
      ...sampleArcUv(4.5, 14.5, 3, Math.PI / 2, 0),
      ...sampleArcUv(4.5, -14.5, 3, 0, -Math.PI / 2),
      [4, -17.5],
      [4, -18.5],
      ...sampleArcUv(4.5, -14.5, 4, -Math.PI / 2, 0),
      ...sampleArcUv(4.5, 14.5, 4, 0, Math.PI / 2),
      ...sampleArcUv(-4.5, 14.5, 4, Math.PI / 2, Math.PI),
      ...sampleArcUv(-4.5, -14.5, 4, Math.PI, (3 * Math.PI) / 2),
    ];

    const edges = loopToEdges(smlib, uv);
    expect(edges).not.toBeNull();
    const arcs = edges!.filter((e) => e.geomType === 'circle');
    const lines = edges!.filter((e) => e.geomType === 'line');
    expect(arcs).toHaveLength(8);
    expect(lines).toHaveLength(12);

    for (const arc of arcs) {
      const r = arc.radius;
      expect(Math.abs(r - 3) < 1e-3 || Math.abs(r - 4) < 1e-3).toBe(true);
    }
    const xs = edges!.flatMap((e) => [e.start.x, e.end.x]);
    const ys = edges!.flatMap((e) => [e.start.y, e.end.y]);
    expect(Math.min(...xs)).toBeCloseTo(-8.5, 3);
    expect(Math.max(...xs)).toBeCloseTo(8.5, 3);
    expect(Math.min(...ys)).toBeCloseTo(-18.5, 3);
    expect(Math.max(...ys)).toBeCloseTo(18.5, 3);
  });

  it('still absorbs mid-chord clipped vertices that lie slightly inside the circle', () => {
    // R=10 quarter-arc split mid-chord by a crossing line near the start and end:
    // clipped points lie slightly inside the circle (radErr < 0) and curve inward.
    const r = 10;
    const pts = sampleArcUv(0, 0, r, 0, Math.PI / 2, 16);
    const clipStart: [number, number] = [
      (pts[0]![0] + pts[1]![0]) * 0.5,
      (pts[0]![1] + pts[1]![1]) * 0.5,
    ];
    const clipEnd: [number, number] = [
      (pts[pts.length - 2]![0] + pts[pts.length - 1]![0]) * 0.5,
      (pts[pts.length - 2]![1] + pts[pts.length - 1]![1]) * 0.5,
    ];
    const uv: [number, number][] = [
      [0, 0],
      clipStart,
      ...pts.slice(1, -1),
      clipEnd,
    ];

    const edges = loopToEdges(smlib, uv);
    expect(edges).not.toBeNull();
    const arcs = edges!.filter((e) => e.geomType === 'circle');
    const lines = edges!.filter((e) => e.geomType === 'line');
    expect(arcs).toHaveLength(1);
    expect(lines).toHaveLength(2);
    expect(arcs[0]!.start.x).toBeCloseTo(clipStart[0], 3);
    expect(arcs[0]!.start.y).toBeCloseTo(clipStart[1], 3);
    expect(arcs[0]!.end.x).toBeCloseTo(clipEnd[0], 3);
    expect(arcs[0]!.end.y).toBeCloseTo(clipEnd[1], 3);
  });

  it('does not strand the first arc chord when a rounded rectangle starts on a straight wall flanked by symmetric corner arcs', () => {
    // Mirrors Sketch5 / Offset 1 in Tooth Brush Holder: uv[0]->uv[1] is a 35.18 mm straight wall
    // flanked by two symmetric 13-chord R≈2.816 corner arcs so circumcircle(uv[55],uv[0],uv[1])
    // and circumcircle(uv[0],uv[1],uv[2]) form giant matching circles unless chord consistency is checked.
    const r = 2.8164;
    const uv: [number, number][] = [
      ...sampleArcUv(-9.5178, 35.7168, r, -0.0138, Math.PI / 2 + 0.0138, 13),
      ...sampleArcUv(-66.2129, 35.7168, r, Math.PI / 2 - 0.0138, Math.PI + 0.0138, 13),
      ...sampleArcUv(-66.2129, 0.4588, r, Math.PI - 0.0138, (3 * Math.PI) / 2 + 0.0138, 13),
      ...sampleArcUv(-9.5178, 0.4588, r, (3 * Math.PI) / 2 - 0.0138, 2 * Math.PI + 0.0138, 13),
    ];
    // Rotate so uv[0] is the end of arc 3 / start of the 35.18 mm right straight wall.
    const rotated = [...uv.slice(-1), ...uv.slice(0, -1)];
    const edges = loopToEdges(smlib, rotated);
    expect(edges).not.toBeNull();
    const arcs = edges!.filter((e) => e.geomType === 'circle');
    const lines = edges!.filter((e) => e.geomType === 'line');
    expect(arcs).toHaveLength(4);
    expect(lines).toHaveLength(4);
    expect(lines.every((l) => l.length > 30)).toBe(true);
  });
});
