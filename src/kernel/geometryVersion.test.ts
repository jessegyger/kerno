import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  GEOMETRY_CHANGES,
  GEOMETRY_EPOCH,
  geometryStaleness,
  KERNOS_PACKAGE_VERSION,
  type GeometryChange,
} from './geometryVersion';

const changes: GeometryChange[] = [
  { kernos: '0.6.79', features: ['solid.chamfer'], note: 'Chamfer corners' },
  { kernos: '0.6.80', features: [], note: 'Faster previews' },
  { kernos: '0.6.81', features: ['solid.fillet', 'solid.chamfer'], note: 'Fillet blends' },
  { epoch: 2, features: ['solid.thread'], note: 'Thread profiles' },
  { kernos: '0.6.82', features: 'all', note: 'Boolean fix' },
];
const current = { kernosVersion: '0.6.81', geometryEpoch: 2 };
const types = (...t: string[]) => new Set(t);

describe('geometry change list', () => {
  it('has an entry for the installed Kernos version, so a bump says what it changes', () => {
    expect(
      GEOMETRY_CHANGES.some((c) => c.kernos === KERNOS_PACKAGE_VERSION),
      `Add a GEOMETRY_CHANGES entry for Kernos ${KERNOS_PACKAGE_VERSION} in src/kernel/geometryVersion.ts (features: [] if no geometry changed)`,
    ).toBe(true);
  });

  it('has an entry for every geometry epoch after the first', () => {
    for (let epoch = 2; epoch <= GEOMETRY_EPOCH; epoch += 1) {
      expect(GEOMETRY_CHANGES.some((c) => c.epoch === epoch), `missing entry for epoch ${epoch}`).toBe(true);
    }
  });
});

describe('geometryStaleness', () => {
  it('always flags geometry cached before stamps existed, once', () => {
    expect(geometryStaleness({ kernosVersion: null, geometryEpoch: null }, types('sketch'), current, changes).stale).toBe(
      true,
    );
  });

  it('is fresh when the stamp is current', () => {
    expect(geometryStaleness({ ...current }, types('solid.chamfer'), current, changes)).toEqual({
      stale: false,
      reasons: [],
    });
  });

  it('flags only changes that touch a feature the design uses', () => {
    const stored = { kernosVersion: '0.6.78', geometryEpoch: 2 };
    expect(geometryStaleness(stored, types('sketch', 'solid.extrude'), current, changes).stale).toBe(false);
    expect(geometryStaleness(stored, types('solid.chamfer'), current, changes)).toEqual({
      stale: true,
      reasons: ['Chamfer corners', 'Fillet blends'],
    });
    expect(geometryStaleness(stored, types('solid.fillet'), current, changes).reasons).toEqual(['Fillet blends']);
  });

  it('ignores changes already in the checkpoint and ones newer than the running kernel', () => {
    const stored = { kernosVersion: '0.6.79', geometryEpoch: 2 };
    expect(geometryStaleness(stored, types('solid.chamfer'), current, changes).reasons).toEqual(['Fillet blends']);
    // 0.6.82 ("all") is not installed yet, so it never counts.
    expect(geometryStaleness({ ...current }, types('anything'), current, changes).stale).toBe(false);
  });

  it('counts Kerno-side epoch changes by feature too', () => {
    const stored = { kernosVersion: '0.6.81', geometryEpoch: 1 };
    expect(geometryStaleness(stored, types('solid.extrude'), current, changes).stale).toBe(false);
    expect(geometryStaleness(stored, types('solid.thread'), current, changes).reasons).toEqual(['Thread profiles']);
  });

  it('flags "all" changes for every design', () => {
    const newer = { kernosVersion: '0.6.82', geometryEpoch: 2 };
    const stored = { kernosVersion: '0.6.81', geometryEpoch: 2 };
    expect(geometryStaleness(stored, types('sketch'), newer, changes).reasons).toEqual(['Boolean fix']);
  });

  it('flags geometry from a newer kernel than the running one', () => {
    expect(
      geometryStaleness({ kernosVersion: '0.7.0', geometryEpoch: 1 }, types('sketch'), current, changes).stale,
    ).toBe(true);
  });

  it('compares versions numerically', () => {
    expect(compareVersions('0.6.10', '0.6.9')).toBe(1);
    expect(compareVersions('0.6.79', '0.6.79')).toBe(0);
    expect(compareVersions('0.6.2-r3', '0.6.3')).toBe(-1);
  });
});
