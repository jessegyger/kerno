import { describe, expect, it } from 'vitest';
import { detectCircle } from './adapter';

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
