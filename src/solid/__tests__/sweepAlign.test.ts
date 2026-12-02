import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../../kernel/adapter';
import { syncSweepPreview } from '../../viewport/sweepPreview';
import type { PipePathSegment } from '../pipe';
import type { SweepProfileFrame } from '../sweep';
import { alignSweepPathSegments, splitClosedCornerStart } from '../sweepAlign';

describe('Sweep profile alignment and mitered 90-degree corners', () => {
  // Asymmetric profile on Plane2 (z = 0, origin = [220.6494, 0, 0]):
  // u in [55, 85] -> world x in [275.6494, 305.6494] (20mm inward, 10mm outward from edge at x = 295.6494)
  // v in [-60, 0] -> world y in [-60, 0] (hangs entirely below y = 0, NOT centered on y = 0)
  const plane2: SweepProfileFrame = {
    origin: [220.6494, 0, 0],
    x: [1, 0, 0],
    y: [0, 1, 0],
    normal: [0, 0, 1],
  };
  const asymmetricUv: [number, number][] = [
    [55, -60],
    [85, -60],
    [85, 0],
    [55, 0],
  ];
  const squareSegments: PipePathSegment[] = [
    { kind: 'line', a: [145.6494, 0, 0], b: [295.6494, 0, 0] },
    { kind: 'line', a: [295.6494, 0, 0], b: [295.6494, 0, 150] },
    { kind: 'line', a: [295.6494, 0, 150], b: [145.6494, 0, 150] },
    { kind: 'line', a: [145.6494, 0, 150], b: [145.6494, 0, 0] },
  ];

  it('aligns closed rectangular path to the perpendicular edge touching the profile and anchors without recentering', () => {
    const aligned = alignSweepPathSegments(squareSegments, asymmetricUv, plane2);
    expect(aligned.closed).toBe(true);
    expect(aligned.startPoint[0]).toBeCloseTo(295.6494, 4);
    expect(aligned.startPoint[1]).toBeCloseTo(0, 4);
    expect(aligned.startPoint[2]).toBeCloseTo(0, 4);
    expect(aligned.anchor).toEqual([295.6494, 0, 0]);
    expect(aligned.segments[0]).toEqual({
      kind: 'line',
      a: [295.6494, 0, 0],
      b: [295.6494, 0, 150],
    });

    const split = splitClosedCornerStart(aligned.segments, true);
    expect(split).toHaveLength(5);
    expect(split[0]).toEqual({
      kind: 'line',
      a: [295.6494, 0, 75],
      b: [295.6494, 0, 150],
    });
  });

  it('builds a closed mitered B-Rep solid at the exact profile position (no centering shift)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { part } = adapter.createSweep(
      'feat_sweep_miter_test',
      asymmetricUv,
      [],
      squareSegments,
      1,
      0,
      0,
      plane2,
    );
    const min = part.bbox().min.toArray();
    const max = part.bbox().max.toArray();

    // 10mm outward lip on all four sides, and y hanging strictly in [-60, 0]
    expect(min[0]).toBeCloseTo(135.6494, 2);
    expect(max[0]).toBeCloseTo(305.6494, 2);
    expect(min[1]).toBeCloseTo(-60, 2);
    expect(max[1]).toBeCloseTo(0, 2);
    expect(min[2]).toBeCloseTo(-10, 2);
    expect(max[2]).toBeCloseTo(160, 2);
    expect(part.volume).toBeGreaterThan(100000);
  });

  it('supports partial distance sweep starting at the profile corner with mitered interior corners', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { part } = adapter.createSweep(
      'feat_sweep_partial_test',
      asymmetricUv,
      [],
      squareSegments,
      0.5,
      0,
      0,
      plane2,
    );
    const min = part.bbox().min.toArray();
    const max = part.bbox().max.toArray();

    // Sweeps edge 1 (z: 0 -> 150) + edge 2 (x: 295.65 -> 145.65), mitering corner (295.65, 0, 150)
    expect(min[0]).toBeCloseTo(145.6494, 2);
    expect(max[0]).toBeCloseTo(305.6494, 2);
    expect(min[1]).toBeCloseTo(-60, 2);
    expect(max[1]).toBeCloseTo(0, 2);
    expect(min[2]).toBeCloseTo(0, 2);
    expect(max[2]).toBeCloseTo(160, 2);
  });

  it('live 3D sweep preview matches the exact mitered corner geometry and profile offset', () => {
    const group = new THREE.Group();
    syncSweepPreview(group, {
      mode: 'preview',
      profileUv: asymmetricUv,
      profileFrame: plane2,
      points: [
        [145.6494, 0, 0],
        [295.6494, 0, 0],
        [295.6494, 0, 150],
        [145.6494, 0, 150],
        [145.6494, 0, 0],
      ],
      closed: true,
      distance: 1,
      twistDeg: 0,
      taperDeg: 0,
      operation: 'new_body',
    });

    const mesh = group.children.find(
      (c) => c instanceof THREE.Mesh && !(c as { isLine2?: boolean }).isLine2,
    ) as THREE.Mesh | undefined;
    expect(mesh).toBeDefined();
    mesh!.geometry.computeBoundingBox();
    const bb = mesh!.geometry.boundingBox!;
    expect(bb.min.x).toBeCloseTo(135.6494, 2);
    expect(bb.max.x).toBeCloseTo(305.6494, 2);
    expect(bb.min.y).toBeCloseTo(-60, 2);
    expect(bb.max.y).toBeCloseTo(0, 2);
    expect(bb.min.z).toBeCloseTo(-10, 2);
    expect(bb.max.z).toBeCloseTo(160, 2);
  });

  it('sweeps an open spline on an angled Plane Along Path without shifting the profile', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const plane1: SweepProfileFrame = {
      origin: [-109.903876, 0, 0],
      x: [-0.7589659055463059, -0.6511303665306019, 0],
      y: [0, 0, 1],
      normal: [-0.6511303665306019, 0.7589659055463059, 0],
    };
    const pentagonUv: [number, number][] = [
      [-13.157812, -7.202221],
      [2.783732, -14.739432],
      [14.878253, -1.907248],
      [6.411535, 13.560687],
      [-10.915706, 10.288215],
    ];
    const splineSeg: PipePathSegment[] = [
      {
        kind: 'spline',
        closed: false,
        points: [
          [-109.903876, 0, 0],
          [-125, 30, 0],
          [-115, 70, 0],
          [-95, 110, 0],
        ],
      },
    ];
    const { part } = adapter.createSweep('feat_sweep_spline_test', pentagonUv, [], splineSeg, 1, 0, 0, plane1);
    expect(part.volume).toBeGreaterThan(10000);
    const min = part.bbox().min.toArray();
    const max = part.bbox().max.toArray();
    // Z spans roughly [-14.74, +13.56] since plane1.y is [0, 0, 1]
    expect(min[2]).toBeCloseTo(-14.74, 1);
    expect(max[2]).toBeCloseTo(13.56, 1);
  });
});
