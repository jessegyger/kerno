import { describe, expect, it } from 'vitest';
import { KILN_GLOW_TOKENS } from '../ui/theme';
import {
  buildLinearDimLinesAndArrows,
  buildRadialLeaderLayout,
  CENTER_NODE_CLEAR_PX,
  chooseOutsideLinearTextPosUv,
  chooseOutsideParallelTextPosUv,
  labelClearance,
  segmentOutsideLabel,
  segmentsOutsideDisc,
} from './ConstraintGlyphs';

describe('circle dimension text', () => {
  it('stops the dimension line at the label instead of running through it', () => {
    const { halfW, halfH } = labelClearance('loose_hole');
    expect(halfW).toBeGreaterThan(labelClearance('⌀ 20').halfW);
    const parts = segmentOutsideLabel(
      { x1: 0, y1: 0, x2: 200, y2: 0 },
      100,
      0,
      halfW,
      halfH,
    );
    expect(parts).toHaveLength(2);
    expect(parts[0].x2).toBeLessThan(100);
    expect(parts[1].x1).toBeGreaterThan(100);
    expect(parts[0].x2).toBeLessThanOrEqual(100 - halfW + 0.01);
    expect(parts[1].x1).toBeGreaterThanOrEqual(100 + halfW - 0.01);
  });

  it('leaves a line that misses the label alone', () => {
    const parts = segmentOutsideLabel({ x1: 0, y1: 40, x2: 80, y2: 40 }, 100, 0, 20, 10);
    expect(parts).toEqual([{ x1: 0, y1: 40, x2: 80, y2: 40 }]);
  });

  it('opens the dimension hit stroke around the center node', () => {
    const through = segmentsOutsideDisc({ x1: 0, y1: 50, x2: 200, y2: 50 }, 100, 50, CENTER_NODE_CLEAR_PX);
    expect(through).toHaveLength(2);
    expect(through[0].x2).toBeLessThanOrEqual(100 - CENTER_NODE_CLEAR_PX + 0.01);
    expect(through[1].x1).toBeGreaterThanOrEqual(100 + CENTER_NODE_CLEAR_PX - 0.01);

    const fromCenter = segmentsOutsideDisc({ x1: 100, y1: 50, x2: 200, y2: 50 }, 100, 50, CENTER_NODE_CLEAR_PX);
    expect(fromCenter).toHaveLength(1);
    expect(fromCenter[0].x1).toBeGreaterThanOrEqual(100 + CENTER_NODE_CLEAR_PX - 0.01);

    const clear = segmentsOutsideDisc({ x1: 0, y1: 0, x2: 40, y2: 0 }, 100, 50, CENTER_NODE_CLEAR_PX);
    expect(clear).toEqual([{ x1: 0, y1: 0, x2: 40, y2: 0 }]);
  });

  it('places rectangle and closed-loop linear dimensions on the outside of the loop', () => {
    const rectLoop: [number, number][] = [
      [0, 0],
      [84, 0],
      [84, 53.4],
      [0, 53.4],
    ];
    // Bottom CCW edge would default to +10 (inside) without loop check; must pick -10 (outside)
    const bottom = chooseOutsideLinearTextPosUv('distance', [0, 0], [84, 0], [rectLoop], 10);
    expect(bottom[1]).toBeCloseTo(-10, 4);

    // Right CCW edge would default to x=74 (inside); must pick x=94 (outside)
    const right = chooseOutsideLinearTextPosUv('distance', [84, 0], [84, 53.4], [rectLoop], 10);
    expect(right[0]).toBeCloseTo(94, 4);

    // Parallel opposite rectangle edges shift outside along the edge direction
    const parallel = chooseOutsideParallelTextPosUv(
      { a: [0, 0], b: [84, 0] },
      { a: [84, 53.4], b: [0, 53.4] },
      [rectLoop],
      10,
    );
    expect(parallel[0] > 84 || parallel[0] < 0).toBe(true);
  });

  it('builds Fusion-style radius leader pointing at rim with horizontal underline and no line to center', () => {
    const sC = { x: 100, y: 100 };
    const sRim = { x: 120, y: 100 };
    const sText = { x: 122, y: 100 }; // very close to rim -> must push clear so arrow does not cover label
    const { halfW, halfH } = labelClearance('R 8');
    const layout = buildRadialLeaderLayout(sC, sRim, sText, halfW, halfH);

    // Arrow tip touches rim and points AT the circle (back vector aims outward toward elbow, away from center)
    expect(layout.arrows).toHaveLength(1);
    expect(layout.arrows[0].tipX).toBeCloseTo(sRim.x);
    expect(layout.arrows[0].tipY).toBeCloseTo(sRim.y);
    expect(layout.arrows[0].backX).toBeGreaterThan(0);

    // No segment goes back into the center point sC
    for (const seg of layout.dimLines) {
      expect(Math.hypot(seg.x1 - sC.x, seg.y1 - sC.y)).toBeGreaterThanOrEqual(19.9);
      expect(Math.hypot(seg.x2 - sC.x, seg.y2 - sC.y)).toBeGreaterThanOrEqual(19.9);
    }

    // Horizontal underline sits just below the label text
    const underline = layout.dimLines.find((s) => Math.abs(s.y1 - s.y2) < 1e-4);
    expect(underline).toBeDefined();
    expect(underline!.y1).toBeCloseTo(layout.textY + halfH + 1, 2);

    // Label clears the rim by more than its half-width so the arrow never overlaps the number
    expect(layout.textX - halfW).toBeGreaterThan(sRim.x + 8);
  });

  it('uses crisp white dimensions distinct from orange sketch curves in Kiln Glow', () => {
    expect(KILN_GLOW_TOKENS['sketch-dim']).toBe('#ffffff');
    expect(KILN_GLOW_TOKENS['sketch-dim']).not.toBe(KILN_GLOW_TOKENS['sketch-curve']);
  });

  it('flips arrowheads outside and shifts crowded labels cleanly out of narrow linear dimensions', () => {
    const { halfW, halfH } = labelClearance('6.24 mm');
    // Very narrow gap (40px < ~62px label width): arrows flip outside & text shifts clear past p2
    const narrow = buildLinearDimLinesAndArrows(
      { x: 100, y: 80 },
      { x: 140, y: 80 },
      { x: 120, y: 80 },
      halfW,
      halfH,
    );
    expect(narrow.arrows).toHaveLength(2);
    // Arrow at p1 points inward (+x tip, -x back); arrow at p2 points inward (-x tip, +x back)
    expect(narrow.arrows[0].backX).toBeLessThan(0);
    expect(narrow.arrows[1].backX).toBeGreaterThan(0);
    // Text is shifted outside past right extension & arrow tail so it never collides with arrowheads
    expect(narrow.textX - halfW).toBeGreaterThan(140 + 14);
    expect(narrow.textY).toBeCloseTo(80);

    // Medium gap (72px fits text, not inside arrows): arrows stay outside, text centered inside
    const medium = buildLinearDimLinesAndArrows(
      { x: 100, y: 80 },
      { x: 172, y: 80 },
      { x: 136, y: 80 },
      halfW,
      halfH,
    );
    expect(medium.arrows[0].backX).toBeLessThan(0);
    expect(medium.arrows[1].backX).toBeGreaterThan(0);
    expect(medium.textX).toBeCloseTo(136);

    // Wide gap (160px fits everything): arrows point outward inside & line leaves clean label gap
    const wide = buildLinearDimLinesAndArrows(
      { x: 100, y: 80 },
      { x: 260, y: 80 },
      { x: 180, y: 80 },
      halfW,
      halfH,
    );
    expect(wide.arrows[0].backX).toBeGreaterThan(0);
    expect(wide.arrows[1].backX).toBeLessThan(0);
    expect(wide.textX).toBeCloseTo(180);
    for (const seg of wide.dimLines) {
      expect(seg.x1 > 180 - halfW && seg.x2 < 180 + halfW).toBe(false);
    }
  });
});

