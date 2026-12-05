import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from './adapter';
import { applyVertexChamfer, applyVertexFillet } from './vertexForge';

describe('triple-snapped vertex fillet & chamfer resilience', () => {
  it('succeeds when all 3 edge distances are snapped to exact opposite corner lengths', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const kProfile: [number, number][] = [
      [0, 0],
      [25, 0],
      [25, 45],
      [70, 0],
      [95, 0],
      [45, 50],
      [95, 100],
      [70, 100],
      [25, 55],
      [25, 100],
      [0, 100],
    ];
    const shape = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: kProfile, holes: [] }],
      { start: 0, end: 50, both: false },
    );
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;
    const rawPart = shape as unknown as import('@classcad/smlibwasm').Part;

    // Exact corner at (95, 100, 50) has edge lengths: 25 (top), sqrt(50^2+50^2)=70.7107 (diag), 50 (depth)
    const corner: [number, number, number] = [95, 100, 50];
    const exactLengths = [25, Math.hypot(50, 50), 50];

    const filleted = applyVertexFillet(smlib, rawPart, corner, 25, 'dome', {
      edgeDistances: exactLengths,
    });
    expect(filleted.isValid()).toBe(true);
    expect(filleted.volume).toBeGreaterThan(0);
    expect(filleted.volume).toBeLessThan(rawPart.volume);

    const chamfered = applyVertexChamfer(smlib, rawPart, corner, 25, {
      edgeDistances: exactLengths,
    });
    expect(chamfered.isValid()).toBe(true);
    expect(chamfered.volume).toBeGreaterThan(0);
    expect(chamfered.volume).toBeLessThan(rawPart.volume);
  });
});
