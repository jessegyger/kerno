import { afterEach, describe, expect, it } from 'vitest';
import {
  buildExtensionGuides,
  buildInferenceGuides,
  circleOnRim,
  clearSketchInference,
  maybeTrackSketch,
  snapChains,
  snapSketchUv,
  tangentEndOnCircle,
  tangentHoldSegment,
} from './snaps';

describe('line snaps', () => {
  const wpp = 1;

  it('sticks to the origin', () => {
    const snap = snapSketchUv([3, 2], [], wpp, null);
    expect(snap.kind).toBe('center');
    expect(snap.uv).toEqual([0, 0]);
  });

  it('sticks to an axis away from the origin', () => {
    const snap = snapSketchUv([40, 2], [], wpp, null);
    expect(snap.kind).toBe('onCurve');
    expect(snap.uv).toEqual([40, 0]);
  });

  it('sticks horizontal while a line is in progress', () => {
    const snap = snapSketchUv([30, 1], [], wpp, [0, 0]);
    expect(snap.kind).toBe('ortho');
    expect(snap.uv[1]).toBeCloseTo(0);
    expect(snap.uv[0]).toBeCloseTo(Math.hypot(30, 1));
  });

  it('leaves both axes free when ortho is off so a rectangle size can track the pointer', () => {
    const snap = snapSketchUv([30, 1], [], wpp, [0, 0], [], [], [], [], false, false);
    expect(snap.kind).toBe('free');
    expect(snap.uv).toEqual([30, 1]);
    const withOrtho = snapSketchUv([30, 1], [], wpp, [0, 0], [], [], [], [], false, true);
    expect(withOrtho.kind).toBe('ortho');
    expect(withOrtho.uv[1]).toBeCloseTo(0);
  });

  it('keeps the line just drawn, and a new chain, as snap targets', () => {
    const chains = snapChains(
      [[[0, 0], [80, 0]]],
      [[0, 40], [40, 40]],
    );
    expect(chains).toEqual([
      [[0, 0], [80, 0]],
      [[0, 40], [40, 40]],
    ]);
  });

  it('snaps onto a line even when this segment started at its end', () => {
    const snap = snapSketchUv([20, 35], [], wpp, [0, 30], [], [{ a: [0, 30], b: [80, 30] }]);
    expect(snap.kind).toBe('onCurve');
    expect(snap.uv).toEqual([20, 30]);
  });

  it('sticks to the body of a drawn line', () => {
    const snap = snapSketchUv([20, 31], [], wpp, null, [], [{ a: [0, 30], b: [100, 30] }]);
    expect(snap.kind).toBe('onCurve');
    expect(snap.uv).toEqual([20, 30]);
  });

  it('snaps along a locked direction to the line it crosses', () => {
    // Angle locked at 90 degrees: only the length follows the pointer, so the
    // crossing is 30 up the ray while the pointer sits at 31.
    const snap = snapSketchUv(
      [1, 31],
      [],
      wpp,
      [0, 0],
      [],
      [{ a: [0, 30], b: [100, 30] }],
      [],
      [],
      true,
      true,
      [],
      [0, 1],
    );
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(0);
    expect(snap.uv[1]).toBeCloseTo(30);
  });

  it('snaps a horizontal ortho rubber-band to an angled line it crosses', () => {
    // Start on a right angled line, drag left with ortho (0°). The left angled
    // parallel must catch the rubber-band at the intersection — not force overshoot.
    // Zoomed view (small wpp) so the segment midpoint does not steal the pick.
    const from: [number, number] = [40, 15];
    const left: { a: [number, number]; b: [number, number] } = {
      a: [5, 0],
      b: [15, 20],
    };
    // Horizontal through y=15 crosses left at x = 5 + (15-5)*(15-0)/(20-0) = 12.5.
    const snap = snapSketchUv([13.2, 15.3], [], 0.15, from, [], [left]);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(12.5, 4);
    expect(snap.uv[1]).toBeCloseTo(15, 4);
  });

  it('catches a circle crossed by a locked direction', () => {
    const circle = {
      center: [5, 40] as [number, number],
      a: [15, 40] as [number, number],
      b: [15, 40] as [number, number],
      mid: [5, 50] as [number, number],
      radius: 10,
      closed: true,
    };
    // The ray leaves the origin upward and enters the rim at y = 40 - sqrt(75).
    const snap = snapSketchUv([1, 22], [], wpp, [0, 0], [], [], [], [circle], true, true, [], [0, 1]);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(0);
    expect(snap.uv[1]).toBeCloseTo(40 - Math.sqrt(75));
  });

  it('keeps a real line when an armed guide sits a pixel off it', () => {
    // The guide's alignment point is closer to the pointer than the line is, so
    // proximity alone would put the pick beside the line the user aimed at.
    const snap = snapSketchUv(
      [51, 60],
      [],
      wpp,
      null,
      [],
      [{ a: [50, -100], b: [50, 100] }],
      [{ at: [51, 60] }],
    );
    expect(snap.kind).toBe('onCurve');
    expect(snap.uv[0]).toBeCloseTo(50);
    expect(snap.uv[1]).toBeCloseTo(60);
  });

  it('shows a perpendicular hit instead of the nearer on-line mark', () => {
    const snap = snapSketchUv([21, 0.3], [], wpp, [20, 20], [], [{ a: [0, 0], b: [80, 0] }]);
    expect(snap.kind).toBe('perpendicular');
    expect(snap.uv).toEqual([20, 0]);
  });

  it('sticks perpendicular to a drawn line', () => {
    const snap = snapSketchUv([20, 30.4], [], wpp, [20, 40], [], [{ a: [0, 30], b: [100, 30] }]);
    expect(snap.kind).toBe('perpendicular');
    expect(snap.uv).toEqual([20, 30]);
  });

  it('meets an armed reference at the square corner', () => {
    const snap = snapSketchUv([0.2, 10], [], wpp, [0, 0], [], [], [{ at: [20, 10] }]);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(0);
    expect(snap.uv[1]).toBeCloseTo(10);
  });

  it('sticks to a drawn endpoint instead of the axis', () => {
    const snap = snapSketchUv([41, 1], [[40, 0]], wpp, null);
    expect(snap.kind).toBe('endpoint');
    expect(snap.uv).toEqual([40, 0]);
  });

  it('closes on the start point even when a guide is closer', () => {
    const snap = snapSketchUv([4, 26], [[0, 20]], wpp, [40, 20], [], [], [{ at: [0, 80] }]);
    expect(snap.kind).toBe('endpoint');
    expect(snap.uv).toEqual([0, 20]);
  });

  it('midpoint grabs along a line the same way an endpoint does', () => {
    const snap = snapSketchUv([28, 0.4], [[0, 0], [40, 0]], wpp, null, [], [{ a: [0, 0], b: [40, 0] }]);
    expect(snap.kind).toBe('midpoint');
    expect(snap.uv).toEqual([20, 0]);
  });

  it('snaps to a solid edge, and keeps a nearby sketch line', () => {
    const edge = { a: [10, 20] as [number, number], b: [50, 20] as [number, number], host: true };
    const onEdge = snapSketchUv([20, 20.4], [], 0.2, null, [], [edge]);
    expect(onEdge.kind).toBe('onCurve');
    expect(onEdge.uv).toEqual([20, 20]);
    const corner = snapSketchUv([10.2, 20.2], [], 0.2, null, [], [edge]);
    expect(corner.kind).toBe('endpoint');
    expect(corner.uv).toEqual([10, 20]);
    const preferSketch = snapSketchUv([30, 20.3], [], 0.2, null, [], [{ a: [10, 21], b: [50, 21] }, edge]);
    expect(preferSketch.uv[1]).toBeCloseTo(21);
  });

  it('locks onto the corner where two guides cross', () => {
    const snap = snapSketchUv([42, 3], [], wpp, [0, 30], [], [], [{ at: [0, 0] }, { at: [40, 40] }]);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(40);
    expect(snap.uv[1]).toBeCloseTo(0);
  });

  it('snaps to a sketch circle center the same way as an endpoint', () => {
    const circle = {
      center: [40, 30] as [number, number],
      radius: 15,
      a: [55, 30] as [number, number],
      b: [55, 30] as [number, number],
      mid: [25, 30] as [number, number],
      closed: true,
    };
    const snap = snapSketchUv([40.3, 29.7], [], wpp, null, [], [], [], [circle]);
    expect(snap.kind).toBe('center');
    expect(snap.uv[0]).toBeCloseTo(40);
    expect(snap.uv[1]).toBeCloseTo(30);
  });

  it('snaps to a polygon construction-circle center while drawing a line', () => {
    // Regular polygon centers are construction-circle centers; same ArcSeg path as circles.
    const polyCenter = {
      center: [10, 10] as [number, number],
      radius: 20,
      a: [30, 10] as [number, number],
      b: [30, 10] as [number, number],
      mid: [-10, 10] as [number, number],
      closed: true,
    };
    const from: [number, number] = [0, 0];
    const snap = snapSketchUv([10.2, 9.8], [], wpp, from, [], [], [], [polyCenter]);
    expect(snap.kind).toBe('center');
    expect(snap.uv[0]).toBeCloseTo(10);
    expect(snap.uv[1]).toBeCloseTo(10);
  });

  it('snaps to both endpoints and midpoint of 0.01 mm and 0.002 mm host edges when zoomed in', () => {
    const tiny = { a: [10, 20] as [number, number], b: [10.01, 20] as [number, number], host: true };
    const wppTiny = 0.0002;
    const endA = snapSketchUv([10.0001, 20.0001], [], wppTiny, null, [], [tiny]);
    expect(endA.kind).toBe('endpoint');
    expect(endA.uv[0]).toBeCloseTo(10, 5);

    const mid = snapSketchUv([10.005, 20.0002], [], wppTiny, null, [], [tiny]);
    expect(mid.kind).toBe('midpoint');
    expect(mid.uv[0]).toBeCloseTo(10.005, 5);

    const endB = snapSketchUv([10.0099, 20.0001], [], wppTiny, null, [], [tiny]);
    expect(endB.kind).toBe('endpoint');
    expect(endB.uv[0]).toBeCloseTo(10.01, 5);

    const micro = { a: [5, 5] as [number, number], b: [5.002, 5] as [number, number], host: true };
    const wppMicro = 0.00004;
    expect(snapSketchUv([5.001, 5.00005], [], wppMicro, null, [], [micro]).kind).toBe('midpoint');
    expect(snapSketchUv([5.00195, 5.00005], [], wppMicro, null, [], [micro]).uv[0]).toBeCloseTo(5.002, 5);
  });
});

describe('extension snaps', () => {
  // 0.2 mm per pixel, so the 8 px extension band is 1.6 mm.
  const wpp = 0.2;
  // Kept away from the origin so the origin snap does not win the test.
  const angled = { a: [20, 20] as [number, number], b: [30, 30] as [number, number] };

  it('rides the extension past the end of an armed line', () => {
    const snap = snapSketchUv([34, 34.3], [], wpp, null, [], [angled], [], [], true, true, [angled]);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(34.15);
    expect(snap.uv[1]).toBeCloseTo(34.15);
  });

  it('rides the extension past the start of an armed line as well', () => {
    const snap = snapSketchUv([16, 15.7], [], wpp, null, [], [angled], [], [], true, true, [angled]);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(15.85);
    expect(snap.uv[1]).toBeCloseTo(15.85);
  });

  it('leaves an unarmed line alone until its guide is armed', () => {
    const snap = snapSketchUv([34, 34.3], [], wpp, null, [], [angled]);
    expect(snap.kind).not.toBe('infer');
  });

  it('leaves the line body to the on-curve snap', () => {
    const snap = snapSketchUv([21, 21.3], [], wpp, null, [], [angled]);
    expect(snap.kind).toBe('onCurve');
    expect(snap.uv[0]).toBeCloseTo(21.15);
    expect(snap.uv[1]).toBeCloseTo(21.15);
  });

  it('ignores an extension the cursor is not near', () => {
    const snap = snapSketchUv([34, 38], [], wpp, null, [], [angled]);
    expect(snap.kind).toBe('free');
  });

  it('rides a solid outline the same way as an armed sketch line', () => {
    const edge = { a: [0, 20] as [number, number], b: [30, 20] as [number, number], host: true };
    const snap = snapSketchUv([44, 20.5], [], wpp, null, [], [edge], [], [], true, true, [edge]);
    expect(snap.kind).toBe('infer');
    expect(snap.uv).toEqual([44, 20]);
  });

  it('lets a dragged end slide anywhere along its own line', () => {
    const own = { a: [0, 20] as [number, number], b: [10, 20] as [number, number], collinearOnly: true };
    const inside = snapSketchUv([3, 20.4], [], wpp, null, [], [own]);
    expect(inside.kind).toBe('infer');
    expect(inside.uv).toEqual([3, 20]);
    const beyond = snapSketchUv([16, 20.3], [], wpp, null, [], [own]);
    expect(beyond.uv).toEqual([16, 20]);
  });
});

describe('extension guides', () => {
  const wpp = 0.2;
  const line = { a: [0, 0] as [number, number], b: [10, 10] as [number, number] };

  it('draws from the end the cursor is past, to the cursor', () => {
    const guides = buildExtensionGuides([line], [14, 14.2], wpp);
    expect(guides).toHaveLength(1);
    expect(guides[0][0]).toEqual([10, 10]);
    expect(guides[0][1][0]).toBeCloseTo(14.1);
  });

  it('draws nothing when the cursor is off the extension', () => {
    expect(buildExtensionGuides([line], [14, 18], wpp)).toEqual([]);
    expect(buildExtensionGuides([line], null, wpp)).toEqual([]);
  });

  it('draws a stretch of the line for a dragged end', () => {
    const own = { a: [0, 0] as [number, number], b: [10, 0] as [number, number], collinearOnly: true };
    const guides = buildExtensionGuides([own], [3, 0.3], wpp);
    expect(guides).toHaveLength(1);
    expect(guides[0][0][0]).toBeLessThan(3);
    expect(guides[0][1][0]).toBeGreaterThan(3);
    expect(guides[0][0][1]).toBeCloseTo(0);
    expect(guides[0][1][1]).toBeCloseTo(0);
  });

  it('never extends a curve piece or the line being drawn', () => {
    const chord = { a: [0, 0] as [number, number], b: [10, 0] as [number, number], noGuide: true };
    expect(buildExtensionGuides([chord], [14, 0.2], wpp)).toEqual([]);
    // Same cursor on a real line would ride the extension.
    expect(buildExtensionGuides([{ a: [0, 0] as [number, number], b: [10, 0] as [number, number] }], [14, 0.2], wpp)).toHaveLength(1);
  });
});

describe('perpendicular to the line a stroke starts on', () => {
  const wpp = 0.2;
  const lineAng = (20 * Math.PI) / 180;
  const line = {
    a: [0, 0] as [number, number],
    b: [Math.cos(lineAng) * 50, Math.sin(lineAng) * 50] as [number, number],
  };
  const from = line.b;
  const perp = lineAng + Math.PI / 2;
  const reach = 28;

  const at = (angle: number, start = from): [number, number] => [
    start[0] + Math.cos(angle) * reach,
    start[1] + Math.sin(angle) * reach,
  ];

  const snapFrom = (
    raw: [number, number],
    start: [number, number] = from,
    seg: { a: [number, number]; b: [number, number]; noGuide?: boolean; collinearOnly?: boolean; host?: boolean } = line,
    enabled = true,
  ) =>
    snapSketchUv(raw, [], wpp, start, [], [seg], [], [], true, true, [], null, enabled);

  it('locks 90° off the line the stroke starts on', () => {
    const aim = perp - (2 * Math.PI) / 180;
    const snap = snapFrom(at(aim));
    expect(snap.kind).toBe('perpendicular');
    expect(snap.uv[0]).toBeCloseTo(from[0] + Math.cos(perp) * reach, 5);
    expect(snap.uv[1]).toBeCloseTo(from[1] + Math.sin(perp) * reach, 5);
  });

  it('locks to the other side of that line too', () => {
    const other = perp + Math.PI;
    const aim = other + (2 * Math.PI) / 180;
    const snap = snapFrom(at(aim));
    expect(snap.kind).toBe('perpendicular');
    expect(snap.uv[0]).toBeCloseTo(from[0] + Math.cos(other) * reach, 5);
    expect(snap.uv[1]).toBeCloseTo(from[1] + Math.sin(other) * reach, 5);
  });

  it('locks from the middle of the line, not only an end', () => {
    const mid: [number, number] = [(line.a[0] + line.b[0]) / 2, (line.a[1] + line.b[1]) / 2];
    const aim = perp - (1.5 * Math.PI) / 180;
    const snap = snapFrom(at(aim, mid), mid);
    expect(snap.kind).toBe('perpendicular');
    expect(snap.uv[0]).toBeCloseTo(mid[0] + Math.cos(perp) * reach, 5);
    expect(snap.uv[1]).toBeCloseTo(mid[1] + Math.sin(perp) * reach, 5);
  });

  it('does not fire when the start is not on a line', () => {
    const off = 4;
    const start: [number, number] = [from[0] + Math.cos(perp) * off, from[1] + Math.sin(perp) * off];
    const aim = perp - (2 * Math.PI) / 180;
    const snap = snapFrom(at(aim, start), start);
    expect(snap.kind).toBe('free');
    expect(snap.uv[0]).toBeCloseTo(start[0] + Math.cos(aim) * reach, 5);
    expect(snap.uv[1]).toBeCloseTo(start[1] + Math.sin(aim) * reach, 5);
  });

  it('does not fire past the end of the line', () => {
    const past = 8;
    const start: [number, number] = [
      from[0] + Math.cos(lineAng) * past,
      from[1] + Math.sin(lineAng) * past,
    ];
    const aim = perp - (2 * Math.PI) / 180;
    const snap = snapFrom(at(aim, start), start);
    expect(snap.kind).not.toBe('perpendicular');
  });

  it('stays free when the pointer is outside the lock window', () => {
    const aim = perp - (8 * Math.PI) / 180;
    const snap = snapFrom(at(aim));
    expect(snap.kind).toBe('free');
  });

  it('stays off unless the line tool asked for it', () => {
    const flat = { a: [0, 0] as [number, number], b: [40, 0] as [number, number] };
    const raw: [number, number] = [0.4, 30];
    expect(snapFrom(raw, [0, 0], flat, false).kind).toBe('ortho');
    const locked = snapFrom(raw, [0, 0], flat, true);
    expect(locked.kind).toBe('perpendicular');
    expect(locked.uv[0]).toBeCloseTo(0, 5);
    expect(locked.uv[1]).toBeCloseTo(Math.hypot(0.4, 30), 5);
  });

  it('does not lock to a curve piece or to the line being dragged', () => {
    const aim = perp - (2 * Math.PI) / 180;
    expect(snapFrom(at(aim), from, { ...line, noGuide: true }).kind).not.toBe('perpendicular');
    expect(snapFrom(at(aim), from, { ...line, collinearOnly: true }).kind).not.toBe('perpendicular');
  });

  it('lets a real endpoint win over the angle lock', () => {
    const snap = snapSketchUv(
      [0.3, 20],
      [[0, 20]],
      wpp,
      [0, 0],
      [],
      [{ a: [0, 0], b: [40, 0] }],
      [],
      [],
      true,
      true,
      [],
      null,
      true,
    );
    expect(snap.kind).toBe('endpoint');
    expect(snap.uv).toEqual([0, 20]);
  });
});

describe('perpendicular to a guide', () => {
  const wpp = 0.2;
  const line = { a: [0, 0] as [number, number], b: [10, 0] as [number, number] };

  it('snaps a right angle off the end of an armed line', () => {
    // Drawing from a point past the line's end: the right-angle corner sits on the
    // guide, directly off that start point.
    const from: [number, number] = [12, 5];
    const snap = snapSketchUv([12, 0.2], [], wpp, from, [], [line], [], [], true, true, [line]);
    expect(snap.kind).toBe('perpendicular');
    expect(snap.uv[0]).toBeCloseTo(12, 5);
    expect(snap.uv[1]).toBeCloseTo(0, 5);
  });

  it('does not offer a perpendicular to an unarmed line', () => {
    const from: [number, number] = [12, 5];
    const snap = snapSketchUv([12, 0.2], [], wpp, from, [], [line]);
    expect(snap.kind).not.toBe('perpendicular');
  });

  it('does not offer a perpendicular to a curve piece', () => {
    const chord = { a: [0, 0] as [number, number], b: [10, 0] as [number, number], noGuide: true };
    const snap = snapSketchUv([12, 0.2], [], wpp, [12, 5], [], [chord], [], [], true, true, [chord]);
    expect(snap.kind).not.toBe('perpendicular');
  });
});

describe('arc and circle nodes', () => {
  const wpp = 0.2;
  const mid: [number, number] = [40, 15];

  afterEach(() => {
    clearSketchInference();
  });

  it('arms the four cardinal directions by hovering an arc midpoint', () => {
    const first = maybeTrackSketch([40.3, 15.1], null, [], [], wpp, 1000, [mid]);
    expect(first).toHaveLength(0);
    const second = maybeTrackSketch([40.3, 15.1], null, [], [], wpp, 1400, [mid]);
    expect(second).toHaveLength(1);
    expect(second[0].at).toEqual(mid);
    // No line attached: its guide offers only horizontal and vertical.
    expect(second[0].line).toBeUndefined();
  });

  it('draws the guide out of the node along the four directions only', () => {
    const armed = [{ at: mid }];
    const alongX = buildInferenceGuides(armed, null, [mid[0] + 20, mid[1] + 0.3], wpp);
    expect(alongX).toHaveLength(1);
    expect(alongX[0][0]).toEqual(mid);
    const alongY = buildInferenceGuides(armed, null, [mid[0] + 0.3, mid[1] + 20], wpp);
    expect(alongY).toHaveLength(1);
    expect(alongY[0][0]).toEqual(mid);
    // Off both axes: nothing.
    expect(buildInferenceGuides(armed, null, [mid[0] + 12, mid[1] + 12], wpp)).toEqual([]);
  });

  it('snaps the first point onto an armed node axis', () => {
    const snap = snapSketchUv([mid[0] + 0.4, 60], [], wpp, null, [], [], [{ at: mid }]);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(mid[0]);
    expect(snap.uv[1]).toBeCloseTo(60);
  });
});

describe('line quadrants on a circle', () => {
  const wpp = 0.2;
  const circle = {
    center: [40, 30] as [number, number],
    radius: 15,
    a: [55, 30] as [number, number],
    b: [55, 30] as [number, number],
    mid: [25, 30] as [number, number],
    closed: true,
  };
  const other = {
    center: [80, 30] as [number, number],
    radius: 15,
    a: [95, 30] as [number, number],
    b: [95, 30] as [number, number],
    mid: [65, 30] as [number, number],
    closed: true,
  };
  const quadrants: [number, number][] = [
    [55, 30],
    [25, 30],
    [40, 45],
    [40, 15],
  ];
  // Off the rim by more than the on-curve band, still inside the point magnet.
  const near = (q: [number, number]): [number, number] => [q[0] + 2.2, q[1] + 1.2];

  const snapLine = (
    raw: [number, number],
    from: [number, number] | null,
    arcs = [circle],
    tracked: { at: [number, number]; circleRadius?: number }[] = [],
    quadrantsOn = true,
  ) =>
    snapSketchUv(raw, [], wpp, from, [], [], tracked, arcs, true, true, [], null, false, quadrantsOn);

  afterEach(() => {
    clearSketchInference();
  });

  it('snaps a line that starts at the center onto each quadrant', () => {
    for (const q of quadrants) {
      const snap = snapLine(near(q), circle.center);
      expect(snap.kind).toBe('endpoint');
      expect(snap.uv[0]).toBeCloseTo(q[0], 5);
      expect(snap.uv[1]).toBeCloseTo(q[1], 5);
      expect(snap.targets?.[0]?.kind).toBe('arc');
    }
    // Close enough to vertical that the axis would otherwise keep the cursor's length.
    const onAxis = snapLine([40.3, 46], circle.center);
    expect(onAxis.uv[0]).toBeCloseTo(40, 5);
    expect(onAxis.uv[1]).toBeCloseTo(45, 5);
    const past = snapLine([40.2, 70], circle.center);
    expect(past.uv[1]).toBeGreaterThan(60);
  });

  it('snaps a line that did not start at the center, and the first point of a new line', () => {
    const top = near([40, 45]);
    const fromElsewhere = snapLine(top, [0, 0]);
    expect(fromElsewhere.kind).toBe('endpoint');
    expect(fromElsewhere.uv[0]).toBeCloseTo(40, 5);
    expect(fromElsewhere.uv[1]).toBeCloseTo(45, 5);
    const first = snapLine(top, null);
    expect(first.kind).toBe('endpoint');
    expect(first.uv).toEqual([40, 45]);
    // Outside the point magnet, the quadrant lets go.
    const far = snapLine([44, 49], [0, 0]);
    expect(far.uv[0]).not.toBeCloseTo(40, 1);
    expect(far.uv[1]).not.toBeCloseTo(45, 1);
  });

  it('snaps another circle’s quadrant when the pointer is near it', () => {
    const snap = snapLine(near([80, 45]), circle.center, [circle, other]);
    expect(snap.kind).toBe('endpoint');
    expect(snap.uv[0]).toBeCloseTo(80, 5);
    expect(snap.uv[1]).toBeCloseTo(45, 5);
  });

  it('snaps the quadrants of a solid circle the same way', () => {
    const host = { ...circle, host: true };
    const snap = snapLine(near([40, 15]), [0, 0], [host]);
    expect(snap.kind).toBe('endpoint');
    expect(snap.uv).toEqual([40, 15]);
  });

  it('does not offer quadrants of an open arc, or when the line tool did not ask', () => {
    const open = { ...circle, closed: false, b: [40, 45] as [number, number] };
    expect(snapLine(near([40, 15]), circle.center, [open]).uv[1]).not.toBeCloseTo(15, 1);
    expect(snapLine(near([40, 45]), circle.center, [circle], [], false).uv[1]).not.toBeCloseTo(45, 1);
  });

  it('arms a circle center on the same hover as any other guide', () => {
    const center = { at: circle.center, radius: circle.radius };
    const early = maybeTrackSketch([40.1, 30.05], null, [], [], wpp, 1000, [], [center]);
    expect(early).toHaveLength(0);
    const still = maybeTrackSketch([40.1, 30.05], null, [], [], wpp, 1200, [], [center]);
    expect(still).toHaveLength(0);
    const armed = maybeTrackSketch([40.15, 30.05], null, [], [], wpp, 1400, [], [center]);
    expect(armed).toHaveLength(1);
    expect(armed[0].at).toEqual(circle.center);
    expect(armed[0].circleRadius).toBe(15);
    expect(armed[0].line).toBeUndefined();
  });

  it('draws the guide from an armed center, including when the line starts there', () => {
    const armed = [{ at: circle.center, circleRadius: circle.radius }];
    const up = buildInferenceGuides(armed, circle.center, [40.2, 50], wpp);
    expect(up).toHaveLength(1);
    expect(up[0][0]).toEqual(circle.center);
    expect(up[0][1][0]).toBeCloseTo(40, 5);
    expect(up[0][1][1]).toBeCloseTo(50, 5);
    const right = buildInferenceGuides(armed, null, [58, 30.2], wpp);
    expect(right).toHaveLength(1);
    expect(right[0][0]).toEqual(circle.center);
    expect(right[0][1][0]).toBeCloseTo(58, 5);
    expect(buildInferenceGuides(armed, circle.center, [52, 42], wpp)).toEqual([]);
  });

  it('snaps the armed guide onto the quadrant where it meets the circle', () => {
    const armed = [{ at: circle.center, circleRadius: circle.radius }];
    const snap = snapLine(near([40, 45]), null, [circle], armed);
    expect(snap.kind).toBe('endpoint');
    expect(snap.uv).toEqual([40, 45]);
    // Farther along the same vertical, the center is not an alignment axis.
    const past = snapLine([40.4, 80], null, [circle], armed);
    expect(past.kind).toBe('free');
    expect(past.uv).toEqual([40.4, 80]);
  });
});

describe('origin axis intersections', () => {
  const wpp = 0.2;

  it('snaps where the origin X or Y axis crosses a solid host line', () => {
    const hostWall = { a: [25, -20] as [number, number], b: [25, 20] as [number, number], host: true };
    const xCross = snapSketchUv([25.2, 0.25], [], wpp, null, [], [hostWall], [], [], true);
    expect(xCross.kind).toBe('infer');
    expect(xCross.uv[0]).toBeCloseTo(25, 5);
    expect(xCross.uv[1]).toBeCloseTo(0, 5);

    const hostTop = { a: [-30, 18] as [number, number], b: [30, 18] as [number, number], host: true };
    const yCross = snapSketchUv([0.2, 17.8], [], wpp, null, [], [hostTop], [], [], true);
    expect(yCross.kind).toBe('infer');
    expect(yCross.uv[0]).toBeCloseTo(0, 5);
    expect(yCross.uv[1]).toBeCloseTo(18, 5);
  });

  it('snaps where an origin axis crosses a solid circle or arc', () => {
    const hole = {
      center: [20, 0] as [number, number],
      a: [30, 0] as [number, number],
      b: [30, 0] as [number, number],
      mid: [20, 10] as [number, number],
      radius: 10,
      closed: true,
    };
    const snap = snapSketchUv([9.7, 0.2], [], wpp, null, [], [], [], [hole], true);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(10, 5);
    expect(snap.uv[1]).toBeCloseTo(0, 5);
  });

  it('ignores axis intersections when snapAxes is disabled', () => {
    const hostWall = { a: [25, -20] as [number, number], b: [25, 20] as [number, number], host: true };
    const snap = snapSketchUv([25.2, 0.25], [], wpp, null, [], [hostWall], [], [], false);
    expect(snap.kind).not.toBe('infer');
  });
});

describe('snap target highlight geometry', () => {
  const wpp = 0.2;

  it('returns the snapped segment when snapping onCurve, midpoint, or endpoint', () => {
    const seg = { a: [10, 10] as [number, number], b: [50, 10] as [number, number] };
    const onBody = snapSketchUv([18, 10.2], [], wpp, null, [], [seg]);
    expect(onBody.kind).toBe('onCurve');
    expect(onBody.targets).toEqual([{ kind: 'line', a: [10, 10], b: [50, 10] }]);

    const onMid = snapSketchUv([30.2, 10.1], [], wpp, null, [[30, 10]], [seg]);
    expect(onMid.kind).toBe('midpoint');
    expect(onMid.targets).toEqual([{ kind: 'line', a: [10, 10], b: [50, 10] }]);
  });

  it('returns both meeting segments when snapping to a shared corner endpoint', () => {
    const segA = { a: [0, 0] as [number, number], b: [20, 0] as [number, number] };
    const segB = { a: [20, 0] as [number, number], b: [20, 15] as [number, number] };
    const snap = snapSketchUv([20.2, 0.1], [[0, 0], [20, 0], [20, 15]], wpp, null, [], [segA, segB]);
    expect(snap.kind).toBe('endpoint');
    expect(snap.targets).toHaveLength(2);
  });

  it('returns the snapped circle or arc when snapping center, rim, or axis intersection', () => {
    const hole = {
      center: [30, 0] as [number, number],
      a: [40, 0] as [number, number],
      b: [40, 0] as [number, number],
      mid: [30, 10] as [number, number],
      radius: 10,
      closed: true,
      host: true,
    };
    const atCenter = snapSketchUv([30.1, -0.2], [], wpp, null, [], [], [], [hole], true);
    expect(atCenter.kind).toBe('center');
    expect(atCenter.targets).toEqual([
      { kind: 'arc', center: [30, 0], a: [40, 0], b: [40, 0], mid: [30, 10], radius: 10, closed: true },
    ]);

    const onRim = snapSketchUv([30, 10.2], [], wpp, null, [], [], [], [hole], false);
    expect(onRim.kind).toBe('midpoint');
    expect(onRim.targets).toHaveLength(1);
    expect(onRim.targets?.[0].kind).toBe('arc');

    const axisCross = snapSketchUv([20.1, 0.2], [], wpp, null, [], [], [], [hole], true);
    expect(axisCross.kind).toBe('infer');
    expect(axisCross.targets).toHaveLength(1);
    expect(axisCross.targets?.[0].kind).toBe('arc');
  });

  it('returns no targets for free cursor movement', () => {
    const seg = { a: [10, 10] as [number, number], b: [50, 10] as [number, number] };
    const free = snapSketchUv([100, 100], [], wpp, null, [], [seg]);
    expect(free.kind).toBe('free');
    expect(free.targets).toBeUndefined();
  });
});

describe('click-hold tangent', () => {
  const circle = { at: [0, 0] as [number, number], radius: 10 };

  function perpendicular(start: [number, number], end: [number, number], center: [number, number], radius: number) {
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const len = Math.hypot(dx, dy);
    const rx = (start[0] - center[0]) / radius;
    const ry = (start[1] - center[1]) / radius;
    return Math.abs((dx / len) * rx + (dy / len) * ry);
  }

  it('keeps a line that starts on the circle tangent while the cursor moves', () => {
    const seg = tangentHoldSegment(circle, [10, 40], [10, 0], null, null);
    expect(seg).not.toBeNull();
    expect(seg!.start[0]).toBeCloseTo(10, 4);
    expect(seg!.start[1]).toBeCloseTo(0, 4);
    expect(seg!.end).toEqual([10, 40]);
    expect(perpendicular(seg!.start, seg!.end, circle.at, circle.radius)).toBeLessThan(1e-6);
  });

  it('uses the tangent through the press while the cursor is still inside', () => {
    const seg = tangentHoldSegment(circle, [2, 3], [10, 0], null, null);
    expect(seg).not.toBeNull();
    expect(seg!.start[0]).toBeCloseTo(10, 4);
    expect(seg!.start[1]).toBeCloseTo(0, 4);
    expect(seg!.end[0]).toBeCloseTo(10, 4);
    expect(seg!.end[1]).toBeCloseTo(3, 4);
  });

  it('drops the end on a second circle so the line is tangent to both', () => {
    const other = { at: [40, 0] as [number, number], radius: 10 };
    const seg = tangentHoldSegment(circle, [40, 10], [10, 0], null, other);
    expect(seg).not.toBeNull();
    expect(seg!.start[0]).toBeCloseTo(0, 4);
    expect(seg!.start[1]).toBeCloseTo(10, 4);
    expect(seg!.end[0]).toBeCloseTo(40, 4);
    expect(seg!.end[1]).toBeCloseTo(10, 4);
    expect(perpendicular(seg!.start, seg!.end, circle.at, circle.radius)).toBeLessThan(1e-6);
    expect(perpendicular(seg!.end, seg!.start, other.at, other.radius)).toBeLessThan(1e-6);
  });

  it('ends an in-progress line on the tangent point the cursor picks', () => {
    const end = tangentEndOnCircle([40, 0], circle, [0, 30]);
    expect(end).not.toBeNull();
    expect(end![1]).toBeGreaterThan(0);
    expect(Math.hypot(end![0], end![1])).toBeCloseTo(10, 4);
    expect(perpendicular(end!, [40, 0], circle.at, circle.radius)).toBeLessThan(1e-6);
  });

  it('treats the rim as the circle and the center as not', () => {
    expect(circleOnRim([10, 0.2], [circle], 0.5)?.radius).toBe(10);
    expect(circleOnRim([0, 0], [circle], 0.5)).toBeNull();
  });
});

describe('live parallel & armed perpendicular angle inference', () => {
  const wpp = 0.2;
  const line = { a: [0, 0] as [number, number], b: [30, 40] as [number, number] }; // ~53.13°
  const lineAng = Math.atan2(40, 30);
  const perpAng = lineAng + Math.PI / 2;
  const start: [number, number] = [20, 0];
  const reach = 25;
  const at = (ang: number, origin: [number, number] = start): [number, number] => [
    origin[0] + Math.cos(ang) * reach,
    origin[1] + Math.sin(ang) * reach,
  ];

  it('snaps parallel to an existing angled sketch line and returns it as the highlight target', () => {
    const aim = lineAng + (2 * Math.PI) / 180;
    const snap = snapSketchUv(at(aim), [], wpp, start, [], [line], [], [], true, true, [], null, true);
    expect(snap.kind).toBe('parallel');
    expect(snap.uv[0]).toBeCloseTo(start[0] + Math.cos(lineAng) * reach, 5);
    expect(snap.uv[1]).toBeCloseTo(start[1] + Math.sin(lineAng) * reach, 5);
    expect(snap.targets).toHaveLength(1);
    expect(snap.targets?.[0]).toEqual({ kind: 'line', a: line.a, b: line.b });
  });

  it('snaps anti-parallel (180° reversed) to an existing angled sketch line', () => {
    const rev = lineAng + Math.PI;
    const aim = rev - (1.8 * Math.PI) / 180;
    const snap = snapSketchUv(at(aim), [], wpp, start, [], [line], [], [], true, true, [], null, true);
    expect(snap.kind).toBe('parallel');
    expect(snap.uv[0]).toBeCloseTo(start[0] + Math.cos(rev) * reach, 5);
    expect(snap.uv[1]).toBeCloseTo(start[1] + Math.sin(rev) * reach, 5);
  });

  it('keeps horizontal/vertical ortho clean instead of firing parallel to an axis-aligned line', () => {
    const horiz = { a: [0, 0] as [number, number], b: [40, 0] as [number, number] };
    const snap = snapSketchUv([25, 10.3], [], wpp, [0, 10], [], [horiz], [], [], true, true, [], null, true);
    expect(snap.kind).toBe('ortho');
  });

  it('lets a real endpoint win over parallel inference', () => {
    const targetPt = at(lineAng);
    const aim = lineAng + (2 * Math.PI) / 180;
    const snap = snapSketchUv(at(aim), [targetPt], wpp, start, [], [line], [], [], true, true, [], null, true);
    expect(snap.kind).toBe('endpoint');
    expect(snap.uv).toEqual(targetPt);
  });

  it('snaps free-space perpendicular when an angled reference line is armed in trackedLines', () => {
    const aim = perpAng - (2 * Math.PI) / 180;
    const farStart: [number, number] = [45, 0];
    // Unarmed: stays free (preserves existing non-connected perpendicular rule)
    const unarmed = snapSketchUv(at(aim, farStart), [], wpp, farStart, [], [line], [], [], true, true, [], null, true);
    expect(unarmed.kind).toBe('free');
    // Armed: locks 90° off the armed reference line and highlights it
    const armed = snapSketchUv(at(aim, farStart), [], wpp, farStart, [], [line], [], [], true, true, [line], null, true);
    expect(armed.kind).toBe('perpendicular');
    expect(armed.uv[0]).toBeCloseTo(farStart[0] + Math.cos(perpAng) * reach, 5);
    expect(armed.uv[1]).toBeCloseTo(farStart[1] + Math.sin(perpAng) * reach, 5);
    expect(armed.targets?.[0]).toEqual({ kind: 'line', a: line.a, b: line.b });
  });

  it('magnetically snaps an inferred perpendicular ray to an intersecting vertical wall edge with an X crossing', () => {
    // Angled sketch line from (0, 10) to (12, 26) (dir (0.6, 0.8), perp dir (0.8, -0.6))
    const angled = { a: [0, 10] as [number, number], b: [12, 26] as [number, number] };
    // Vertical host wall at x = 32, y in [-20, 40]
    const wall = { a: [32, -20] as [number, number], b: [32, 40] as [number, number], host: true };
    // Start at (12, 26), draw along perpendicular dir (0.8, -0.6) -> meets wall x=32 at t=25 -> (32, 11)
    const from: [number, number] = [12, 26];
    const nearCrossing: [number, number] = [31.5, 11.4];
    const snap = snapSketchUv(
      nearCrossing,
      [],
      wpp,
      from,
      [],
      [angled, wall],
      [],
      [],
      true,
      true,
      [],
      null,
      true,
    );
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(32, 5);
    expect(snap.uv[1]).toBeCloseTo(11, 5);
    expect(snap.inferredAngle).toEqual({
      kind: 'perpendicular',
      target: { kind: 'line', a: angled.a, b: angled.b },
    });
  });
});

describe('armed tracking guide intersections with edges and arcs', () => {
  const wpp = 0.2;

  it('snaps to the exact crossing when following an armed corner guide horizontally to a vertical solid edge before the first click', () => {
    const innerEdge = { a: [30, 35] as [number, number], b: [80, 35] as [number, number], host: true };
    const outerWall = { a: [10, 0] as [number, number], b: [10, 100] as [number, number], host: true };
    const tracked = [{ at: [30, 35] as [number, number], line: innerEdge }];

    // Cursor slides left from (30, 35) along the horizontal guide and reaches the vertical edge slightly off Y
    const snap = snapSketchUv([10.3, 36.1], [], wpp, null, [], [innerEdge, outerWall], tracked);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(10, 5);
    expect(snap.uv[1]).toBeCloseTo(35, 5);
    expect(snap.targets?.some((t) => t.kind === 'line' && t.a[0] === 10 && t.b[0] === 10)).toBe(true);

    // Dashed guide stays visible all the way to the snapped intersection
    const guides = buildInferenceGuides(tracked, null, snap.uv, wpp);
    expect(guides).toHaveLength(1);
    expect(guides[0][0]).toEqual([30, 35]);
    expect(guides[0][1][0]).toBeCloseTo(10, 5);
    expect(guides[0][1][1]).toBeCloseTo(35, 5);

    // Moving vertically away along the edge cleanly releases back to normal onCurve sliding
    const away = snapSketchUv([10.3, 62], [], wpp, null, [], [innerEdge, outerWall], tracked);
    expect(away.kind).toBe('onCurve');
    expect(away.uv[0]).toBeCloseTo(10, 5);
    expect(away.uv[1]).toBeCloseTo(62, 5);
  });

  it('snaps an armed guide crossing an angled edge or circle/arc, and while drawing a line', () => {
    const angled = { a: [0, 0] as [number, number], b: [40, 40] as [number, number], host: true };
    const tracked = [{ at: [50, 14] as [number, number] }];
    const onAngled = snapSketchUv([14.4, 14.6], [], wpp, null, [], [angled], tracked);
    expect(onAngled.kind).toBe('infer');
    expect(onAngled.uv[0]).toBeCloseTo(14, 5);
    expect(onAngled.uv[1]).toBeCloseTo(14, 5);

    const circle = {
      center: [0, 20] as [number, number],
      radius: 10,
      a: [10, 20] as [number, number],
      b: [10, 20] as [number, number],
      mid: [-10, 20] as [number, number],
      closed: true,
      host: true,
    };
    // y = 14 intersects circle (0, 20) r=10 at x = +8 (since 8^2 + 6^2 = 100)
    const onCircle = snapSketchUv([8.3, 14.4], [], wpp, null, [], [], tracked, [circle]);
    expect(onCircle.kind).toBe('infer');
    expect(onCircle.uv[0]).toBeCloseTo(8, 5);
    expect(onCircle.uv[1]).toBeCloseTo(14, 5);

    // Also snaps while a stroke is already in progress (`from !== null`)
    const wall = { a: [10, 0] as [number, number], b: [10, 100] as [number, number], host: true };
    const duringStroke = snapSketchUv([10.2, 14.4], [], wpp, [30, 60], [], [wall], tracked);
    expect(duringStroke.kind).toBe('infer');
    expect(duringStroke.uv[0]).toBeCloseTo(10, 5);
    expect(duringStroke.uv[1]).toBeCloseTo(14, 5);
  });

  it('locks onto the implied corner of two armed guides even before the first click', () => {
    const tracked = [
      { at: [0, 20] as [number, number] },
      { at: [40, 60] as [number, number] },
    ];
    const snap = snapSketchUv([40.6, 19.5], [], wpp, null, [], [], tracked);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(40, 5);
    expect(snap.uv[1]).toBeCloseTo(20, 5);
  });

  it('still lets a real endpoint win over a nearby guide-edge crossing', () => {
    const wall = { a: [10, 0] as [number, number], b: [10, 50] as [number, number], host: true };
    const tracked = [{ at: [40, 49.5] as [number, number] }];
    const snap = snapSketchUv([10.1, 49.8], [[10, 50]], wpp, null, [], [wall], tracked);
    expect(snap.kind).toBe('endpoint');
    expect(snap.uv).toEqual([10, 50]);
  });

  it('extends a perpendicular tracking guide from an angled line to close an angled rectangle', () => {
    // 3-4-5 angled rectangle:
    // Line 1: (0, 0) -> (40, -30), dir = (0.8, -0.6), perp = (0.6, 0.8)
    // Line 2: (40, -30) -> (25, -50), dir = (-0.6, -0.8)
    // Exact 4th corner: (-15, -20)
    const line1 = { a: [0, 0] as [number, number], b: [40, -30] as [number, number] };
    const line2 = { a: [40, -30] as [number, number], b: [25, -50] as [number, number] };
    const tracked = [{ at: [0, 0] as [number, number], line: line1 }];

    // Drawing Line 3 from (25, -50) with Line tool's lockConnectedPerp=true:
    // perpendicular to Line 2 (parallel to Line 1) intersects Line 1's perpendicular guide at exact (-15, -20).
    const snap = snapSketchUv(
      [-14.6, -20.5],
      [[0, 0], [40, -30], [25, -50]],
      wpp,
      [25, -50],
      [],
      [line1, line2],
      tracked,
      [],
      true,
      true,
      [],
      null,
      true,
    );
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(-15, 4);
    expect(snap.uv[1]).toBeCloseTo(-20, 4);
    expect(snap.inferredAngle?.kind).toBe('perpendicular');

    // The green dashed inference guide runs perpendicular to Line 1 from (0, 0) to (-15, -20)
    const guides = buildInferenceGuides(tracked, [25, -50], snap.uv, wpp);
    expect(guides).toHaveLength(1);
    expect(guides[0][0]).toEqual([0, 0]);
    expect(guides[0][1][0]).toBeCloseTo(-15, 4);
    expect(guides[0][1][1]).toBeCloseTo(-20, 4);
  });

  it('rides an angled line perpendicular guide even before the first click', () => {
    const line1 = { a: [0, 0] as [number, number], b: [40, -30] as [number, number] };
    const tracked = [{ at: [0, 0] as [number, number], line: line1 }];
    // Cursor (-12.3, -15.7) projects orthogonally onto perp dir (0.6, 0.8) at t = -19.94 -> (-11.964, -15.952)
    const snap = snapSketchUv([-12.3, -15.7], [], wpp, null, [], [line1], tracked);
    expect(snap.kind).toBe('infer');
    expect(snap.uv[0]).toBeCloseTo(-11.964, 3);
    expect(snap.uv[1]).toBeCloseTo(-15.952, 3);
    // Exact 90° dot product with Line 1's direction (0.8, -0.6)
    expect(snap.uv[0] * 0.8 + snap.uv[1] * -0.6).toBeCloseTo(0, 6);

    const guides = buildInferenceGuides(tracked, null, snap.uv, wpp);
    expect(guides).toHaveLength(1);
    expect(guides[0][0]).toEqual([0, 0]);
    expect(guides[0][1][0]).toBeCloseTo(-11.964, 3);
    expect(guides[0][1][1]).toBeCloseTo(-15.952, 3);
  });
});



