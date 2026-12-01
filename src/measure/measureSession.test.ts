import { beforeEach, describe, expect, it } from 'vitest';
import { createNewDocument } from '../core/document/types';
import { globalQueryRegistry } from '../core/commands/queries';
import { useSelectionStore } from '../session/selection';
import { dismissTransient } from '../ui/dismiss';
import './measureTool';
import { useMeasureStore } from './measureSession';
import type { MeasureEntity } from './measureMath';

function pt(id: string, x: number, y: number, z: number): MeasureEntity {
  return {
    kind: 'point',
    id,
    label: id,
    source: 'vertex',
    point: [x, y, z],
  };
}

describe('measureSession', () => {
  beforeEach(() => {
    useMeasureStore.getState().close();
    useSelectionStore.getState().clear();
  });

  it('cycles 1 -> 2 -> toggle off -> replace on 3rd pick', () => {
    const store = useMeasureStore.getState();
    store.open();
    expect(useMeasureStore.getState().active).toBe(true);

    const p1 = pt('p1', 0, 0, 0);
    const p2 = pt('p2', 30, 40, 0);
    const p3 = pt('p3', 10, 0, 0);

    useMeasureStore.getState().pickEntity(p1);
    expect(useMeasureStore.getState().selections).toHaveLength(1);
    expect(useMeasureStore.getState().result?.mode).toBe('single');

    useMeasureStore.getState().pickEntity(p2);
    expect(useMeasureStore.getState().selections).toHaveLength(2);
    expect(useMeasureStore.getState().result?.primaryCopyValue).toBe('50');

    // Clicking p1 again removes it and leaves p2
    useMeasureStore.getState().pickEntity(p1);
    expect(useMeasureStore.getState().selections.map((s) => s.id)).toEqual(['p2']);

    // Add p1 back -> 2 selections, then clicking p3 starts fresh pair with [p3]
    useMeasureStore.getState().pickEntity(p1);
    expect(useMeasureStore.getState().selections).toHaveLength(2);
    useMeasureStore.getState().pickEntity(p3);
    expect(useMeasureStore.getState().selections.map((s) => s.id)).toEqual(['p3']);
  });

  it('closes on dismissTransient (Escape)', () => {
    useMeasureStore.getState().open();
    useMeasureStore.getState().pickEntity(pt('p1', 1, 2, 3));
    expect(useMeasureStore.getState().active).toBe(true);

    dismissTransient();
    expect(useMeasureStore.getState().active).toBe(false);
    expect(useMeasureStore.getState().selections).toHaveLength(0);
    expect(useMeasureStore.getState().result).toBeNull();
  });

  it('supports measure.inspect read-only query', () => {
    const doc = createNewDocument();
    const res = globalQueryRegistry.execute<
      {
        first: { kind: 'point'; point: [number, number, number] };
        second: { kind: 'point'; point: [number, number, number] };
      },
      { ok: boolean; entityCount?: number; result?: { primaryCopyValue: string } }
    >({ doc, solids: [] }, 'measure.inspect', {
      first: { kind: 'point', point: [0, 0, 0] },
      second: { kind: 'point', point: [0, 12, 5] },
    });
    expect(res.ok).toBe(true);
    expect(res.entityCount).toBe(2);
    expect(res.result?.primaryCopyValue).toBe('13');
  });
});
