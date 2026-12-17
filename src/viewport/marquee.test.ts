import { describe, expect, it } from 'vitest';
import {
  isWorldCurveOnPlane,
  lassoIsCrossing,
  nearestStroke,
  nearestStrokeHit,
  pickBestConstraintCurve,
  pointInPolygon,
  screenBoxInLasso,
  strokeInLasso,
  strokeInMarquee,
} from './marquee';

const line = [
  { x: 0, y: 0 },
  { x: 40, y: 0 },
];

describe('marquee', () => {
  it('keeps a stroke the window fully covers', () => {
    expect(strokeInMarquee(line, { x0: -5, y0: -5, x1: 50, y1: 10 })).toBe(true);
    expect(strokeInMarquee(line, { x0: 10, y0: -5, x1: 50, y1: 10 })).toBe(false);
  });

  it('keeps a stroke a right-to-left box only crosses', () => {
    expect(strokeInMarquee(line, { x0: 50, y0: -5, x1: 10, y1: 10 })).toBe(true);
    expect(strokeInMarquee(line, { x0: 50, y0: 20, x1: 10, y1: 30 })).toBe(false);
  });

  it('picks the stroke under the pointer', () => {
    const hit = nearestStroke(
      20,
      3,
      [
        { item: 'far', points: [{ x: 0, y: 40 }, { x: 40, y: 40 }] },
        { item: 'near', points: line },
      ],
      8,
    );
    expect(hit).toBe('near');
    expect(nearestStroke(20, 30, [{ item: 'near', points: line }], 8)).toBeNull();
  });

  it('reports where on the stroke the pointer landed', () => {
    const hit = nearestStrokeHit(30, 2, [{ item: 'edge', points: line }], 8);
    expect(hit).toEqual({ item: 'edge', seg: 0, t: 0.75, dist: 2 });
  });

  it('rejects off-plane cube bottom/vertical edges and other-sketch lines when picking dimension curves straight-on', () => {
    const topPlane = { origin: { x: 0, y: 0, z: 20 }, normal: { x: 0, y: 0, z: 1 } };
    const topEdgeWorld = [{ x: 0, y: 0, z: 20 }, { x: 100, y: 0, z: 20 }];
    const bottomEdgeWorld = [{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }];
    const verticalEdgeWorld = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 20 }];

    expect(isWorldCurveOnPlane(topEdgeWorld, topPlane)).toBe(true);
    expect(isWorldCurveOnPlane(bottomEdgeWorld, topPlane)).toBe(false);
    expect(isWorldCurveOnPlane(verticalEdgeWorld, topPlane)).toBe(false);

    // Even when a bottom edge or earlier sketch line sits closer in 2D screen pixels, only the top-plane edge is selectable
    const picked = pickBestConstraintCurve(
      50,
      100,
      10,
      [
        {
          item: { kind: 'edge', bodyId: 'b1', edgeName: 'bottom_edge' },
          worldPoints: bottomEdgeWorld,
          screenPoints: [{ x: 0, y: 100 }, { x: 100, y: 100 }],
        },
        {
          item: { kind: 'edge', bodyId: 'b1', edgeName: 'vertical_edge' },
          worldPoints: verticalEdgeWorld,
          screenPoints: [{ x: 49, y: 98 }, { x: 51, y: 102 }],
        },
        {
          item: { kind: 'line', sketchId: 'sk_base' },
          worldPoints: bottomEdgeWorld,
          screenPoints: [{ x: 0, y: 100 }, { x: 100, y: 100 }],
        },
        {
          item: { kind: 'edge', bodyId: 'b1', edgeName: 'top_edge' },
          worldPoints: topEdgeWorld,
          screenPoints: [{ x: 0, y: 103 }, { x: 100, y: 103 }],
        },
      ],
      'sk_top',
      topPlane,
    );
    expect(picked?.item).toEqual({ kind: 'edge', bodyId: 'b1', edgeName: 'top_edge' });

    // Zoomed-out: a nearby sketch circle rim 6px away does not steal a click dead-on the top edge
    const pickedEdgeOverFarLine = pickBestConstraintCurve(
      50,
      100,
      10,
      [
        {
          item: { kind: 'line', sketchId: 'sk_top' },
          worldPoints: topEdgeWorld,
          screenPoints: [{ x: 0, y: 106 }, { x: 100, y: 106 }],
        },
        {
          item: { kind: 'edge', bodyId: 'b1', edgeName: 'top_edge' },
          worldPoints: topEdgeWorld,
          screenPoints: [{ x: 0, y: 100.5 }, { x: 100, y: 100.5 }],
        },
      ],
      'sk_top',
      topPlane,
    );
    expect(pickedEdgeOverFarLine?.item).toEqual({ kind: 'edge', bodyId: 'b1', edgeName: 'top_edge' });
  });

  it('supports freeform lasso window (enclose) and right-to-left crossing selection', () => {
    // Left-to-right loop encloses (0,0)..(40,0) and (0,-5)..(30,5)
    const enclosePoly = [
      { x: -10, y: -10 },
      { x: 50, y: -10 },
      { x: 50, y: 10 },
      { x: -5, y: 10 },
    ];
    expect(lassoIsCrossing(enclosePoly)).toBe(false);
    expect(pointInPolygon({ x: 20, y: 0 }, enclosePoly)).toBe(true);
    expect(pointInPolygon({ x: 60, y: 0 }, enclosePoly)).toBe(false);
    expect(strokeInLasso(line, enclosePoly, false)).toBe(true);

    // Partial loop does not enclose, but crossing detects segment intersection
    const partialRightToLeft = [
      { x: 25, y: -10 },
      { x: 15, y: -10 },
      { x: 15, y: 10 },
      { x: 20, y: 10 },
    ];
    expect(lassoIsCrossing(partialRightToLeft)).toBe(true);
    expect(strokeInLasso(line, partialRightToLeft, false)).toBe(false);
    expect(strokeInLasso(line, partialRightToLeft, true)).toBe(true);

    // 3D solid screen bounding box enclose vs crossing
    expect(screenBoxInLasso(0, -5, 30, 5, enclosePoly, false)).toBe(true);
    expect(screenBoxInLasso(0, -5, 80, 5, enclosePoly, false)).toBe(false);
    expect(screenBoxInLasso(0, -5, 80, 5, enclosePoly, true)).toBe(true);
    expect(screenBoxInLasso(60, 20, 90, 40, enclosePoly, true)).toBe(false);
  });
});
