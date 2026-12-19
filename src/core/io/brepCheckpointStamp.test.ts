import { describe, expect, it } from 'vitest';
import {
  decodeBrepCheckpoint,
  decodeBrepCheckpointWithStamp,
  encodeBrepCheckpoint,
  isCheckpointStampCurrent,
  readCheckpointPrefixKeys,
  type CheckpointSnapshotData,
} from './brepCheckpoint';

const snapshot: CheckpointSnapshotData = {
  prefixKey: 'key-a\nkey-b',
  featureIndex: 3,
  reports: [],
  bodies: [{ bodyId: 'body_1', smbBytes: new Uint8Array([1, 2, 3, 4]), faceNames: ['f1', 'f2'] }],
};

/** Hand-written GCB1 file in the layout before stamps: magic, version, snapshots. */
function legacyFile(version: number): Uint8Array {
  const parts: number[] = [0x47, 0x43, 0x42, 0x31];
  const u32 = (v: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    parts.push(...b);
  };
  const str = (s: string) => {
    const b = new TextEncoder().encode(s);
    u32(b.length);
    parts.push(...b);
  };
  u32(version);
  u32(1);
  str('legacy-key');
  u32(0);
  str('[]');
  u32(1);
  str('body_1');
  u32(2);
  parts.push(9, 9);
  u32(0);
  return new Uint8Array(parts);
}

describe('B-Rep checkpoint geometry stamp', () => {
  it('round-trips the Kernos version and geometry epoch', () => {
    const bytes = encodeBrepCheckpoint([snapshot], { kernosVersion: '0.6.79', geometryEpoch: 4 });
    const decoded = decodeBrepCheckpointWithStamp(bytes);
    expect(decoded?.stamp).toEqual({ kernosVersion: '0.6.79', geometryEpoch: 4 });
    expect(decoded?.snapshots).toHaveLength(1);
    expect(decoded?.snapshots[0].bodies[0].faceNames).toEqual(['f1', 'f2']);
    expect(Array.from(decoded!.snapshots[0].bodies[0].smbBytes)).toEqual([1, 2, 3, 4]);
    expect(decodeBrepCheckpoint(bytes)).toHaveLength(1);
    expect(readCheckpointPrefixKeys(bytes)).toEqual(new Set(['key-a', 'key-b']));
  });

  it('writes an unknown stamp when none is given', () => {
    const decoded = decodeBrepCheckpointWithStamp(encodeBrepCheckpoint([snapshot]));
    expect(decoded?.stamp).toEqual({ kernosVersion: null, geometryEpoch: null });
  });

  it('keeps an inherited stale stamp as it was', () => {
    const decoded = decodeBrepCheckpointWithStamp(
      encodeBrepCheckpoint([snapshot], { kernosVersion: '0.6.70', geometryEpoch: null }),
    );
    expect(decoded?.stamp).toEqual({ kernosVersion: '0.6.70', geometryEpoch: null });
  });

  it('still reads version 2 files, with an unknown stamp', () => {
    const v2 = legacyFile(2);
    const decoded = decodeBrepCheckpointWithStamp(v2);
    expect(decoded?.stamp).toEqual({ kernosVersion: null, geometryEpoch: null });
    expect(decoded?.snapshots[0].prefixKey).toBe('legacy-key');
    expect(readCheckpointPrefixKeys(v2)).toEqual(new Set(['legacy-key']));
  });

  it('rejects version 1 files', () => {
    expect(decodeBrepCheckpointWithStamp(legacyFile(1))).toBeNull();
    expect(readCheckpointPrefixKeys(legacyFile(1))).toBeNull();
  });

  it('treats a stamp as current only when version and epoch both match', () => {
    const current = { kernosVersion: '0.6.79', geometryEpoch: 2 };
    expect(isCheckpointStampCurrent({ kernosVersion: '0.6.79', geometryEpoch: 2 }, current)).toBe(true);
    expect(isCheckpointStampCurrent({ kernosVersion: '0.6.78', geometryEpoch: 2 }, current)).toBe(false);
    expect(isCheckpointStampCurrent({ kernosVersion: '0.6.79', geometryEpoch: 1 }, current)).toBe(false);
    expect(isCheckpointStampCurrent({ kernosVersion: null, geometryEpoch: null }, current)).toBe(false);
  });
});
