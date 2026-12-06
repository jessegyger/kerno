import { beforeAll, describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../../kernel/adapter';
import { mergeCoaxialFaces } from '../../kernel/mergeCoplanar';

describe('Slanted cylinder pull + coaxial merge (Cat Litter Scoop Step 50-51)', () => {
  const adapter = new SMLibKernelAdapter();

  beforeAll(async () => {
    await adapter.init();
  });

  it('extends slanted 45-deg filleted walls and merges coaxial slanted cylinders into one face', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const smlib = (adapter as any).smlib;
    // Scoop box X=-50..50, Y=-60..61, Z=0..32, chamfer front at 45 deg (Y=-60,Z=0 to Y=-28,Z=32), hollow 2mm walls, fillet 45-deg front edges R=2
    let scoop = smlib.Box(100, 121, 32).moved(smlib.Pos(0, 0.5, 16));
    // Cut 45-deg front slant: plane through (0, -60, 0) and (0, -28, 32), normal (0, -1, 1)/sqrt(2)
    const slantCut = smlib
      .Box(120, 120, 120)
      .moved(smlib.Pos(0, 0, 60))
      .rotate(smlib.Axis.X, 45)
      .moved(smlib.Pos(0, -60, 0));
    scoop = scoop.cut(slantCut);
    // Hollow interior: box X=-48..48, Y=-58..59, Z=2..40
    const cavity = smlib.Box(96, 117, 40).moved(smlib.Pos(0, 0.5, 22));
    scoop = scoop.cut(cavity);
    // Fillet the two 45-deg slanted outer front edges R=2
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const slantEdges = [...scoop.edges()].filter((e: any) => {
      const m = e.center();
      return Math.abs(Math.abs(m.x) - 50) < 0.2 && m.y < -28 && m.z > 2 && m.z < 31 && e.length > 20;
    });
    expect(slantEdges.length).toBe(2);
    scoop = scoop.fillet(slantEdges, 2);

    // Force the pullSlantedFaceViaCollar fallback path (same as 385-face Cat Litter Scoop where SMLib offsetFaces throws)
    scoop.offsetFaces = () => {
      throw new Error('simulated heavy solid refusal');
    };

    // Offset top Z=32 face by +8 mm
    const res = adapter.offsetNamedFace(scoop, '', 8, [0, 35, 32]);
    expect(res.part.isValid({ strict: true })).toBe(true);
    const bb = res.part.bbox();
    expect(bb.max.z).toBeCloseTo(40, 2);

    // Check top face min Y (should be -20, slanted, NOT -28 straight up!)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const topFaces = [...res.part.faces()].filter((f: any) => f.isPlanar && f.normalAt().z > 0.99 && f.center().z > 39.5);
    const topMinY = Math.min(...topFaces.map((f: any) => f.bbox().min.y));
    expect(topMinY).toBeCloseTo(-20, 1);

    // Check right slanted R=2 cylinder faces
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rightCyls = [...res.part.faces()].filter((f: any) => f.geomType === 'cylinder' && f.center().x > 45);
    console.log('rightCyls after offsetNamedFace:', rightCyls.length, rightCyls.map((f: any) => ({ c: [f.center().x, f.center().y, f.center().z].map((v: number) => +v.toFixed(2)), z: [+f.bbox().min.z.toFixed(1), +f.bbox().max.z.toFixed(1)] })));

    const merged = mergeCoaxialFaces(res.part);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rightCylsAfter = [...merged.faces()].filter((f: any) => f.geomType === 'cylinder' && f.center().x > 45);
    console.log('rightCyls after mergeCoaxialFaces:', rightCylsAfter.length, rightCylsAfter.map((f: any) => ({ c: [f.center().x, f.center().y, f.center().z].map((v: number) => +v.toFixed(2)), z: [+f.bbox().min.z.toFixed(1), +f.bbox().max.z.toFixed(1)] })));
    expect(rightCylsAfter.length).toBe(1);
  });
});
