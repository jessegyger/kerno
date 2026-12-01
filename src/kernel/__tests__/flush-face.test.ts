import { describe, expect, it } from 'vitest';
import { createNewDocument, type FeatureNode } from '../../core/document/types';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { placementOnFace } from '../../sketch/placement';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';

/** A plate and a boss that meet only along an edge. The kernel refuses that join. */
function edgeTouchFeatures(): FeatureNode[] {
  const plate = [[-25, -20], [25, -20], [25, 20], [-25, 20]] as [number, number][];
  const boss = [[25, -8], [40, -8], [40, 8], [25, 8]] as [number, number][];
  const onTop = placementOnFace([0, 0, 8], [0, 0, 1]);
  return [
    outlineSketchFeature('sk_plate', [plate], 'xy'),
    {
      id: 'ex_plate',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Plate',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('sk_plate', 0, plate.length, 'xy')],
        distance: '8',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: 'body_plate',
      },
      refs: {},
    },
    outlineSketchFeature('sk_boss', [boss], onTop.plane, onTop.placement),
    {
      id: 'ex_boss',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Boss',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('sk_boss', 0, boss.length, onTop.plane, onTop.placement)],
        distance: '12',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_plate',
      },
      refs: {},
    },
  ];
}

describe('flush face booleans keep the dragged distance', () => {
  it('does not persist a nudge when a flush join is refused', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Flush refusal');
    doc.features = edgeTouchFeatures();
    const boss = doc.features.find((feature) => feature.id === 'ex_boss');
    expect(boss?.params.distance).toBe('12');

    const built = regenerateDocument(doc, adapter);
    const again = regenerateDocument(doc, adapter);
    const report = built.features.find((feature) => feature.id === 'ex_boss');
    const plate = 50 * 40 * 8;
    const exact = plate + 15 * 16 * 12;
    const volume = built.solids[0]?.volume ?? 0;

    expect(boss?.params.distance).toBe('12');
    expect(report?.statusMessage ?? '').not.toMatch(/sits .* mm out|grown|0\.050/);
    expect(again.solids[0]?.volume ?? 0).toBeCloseTo(volume, 3);
    if (report?.status === 'error') {
      expect(report.statusMessage ?? '').not.toBe('');
      expect(volume).toBeCloseTo(plate, 1);
      expect(built.features.find((feature) => feature.id === 'ex_plate')?.status).toBe('ok');
    } else {
      expect(report?.status).toBe('ok');
      expect(volume).toBeCloseTo(exact, 0);
    }
    expect(volume).toBeLessThan(exact + 1);
  });

  it('throws the refusal instead of returning the offset solid', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const plate = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-25, -20], [25, -20], [25, 20], [-25, 20]] }],
      { start: 0, end: 8, both: false },
    );
    const boss = adapter.extrudeProfiles(
      { origin: [0, 0, 8], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[25, -8], [40, -8], [40, 8], [25, 8]] }],
      { start: 0, end: 12, both: false },
    );
    const exact = adapter.volume(plate) + adapter.volume(boss);
    expect(() => adapter.fuse(plate, boss)).toThrow(/manifold|face of the part|along an edge/i);

    let flushed: number | null = null;
    try {
      flushed = adapter.volume(adapter.fuseFlush(plate, boss));
    } catch (error) {
      expect(error instanceof Error ? error.message : String(error)).not.toMatch(/0\.050|grown/);
    }
    if (flushed !== null) expect(flushed).toBeCloseTo(exact, 0);
    expect(adapter.volume(boss)).toBeCloseTo(15 * 16 * 12, 1);
    expect(adapter.bbox(boss).max.x).toBeCloseTo(40, 2);
  });
});
