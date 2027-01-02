import { describe, expect, it } from 'vitest';
import {
  compressSidecarBytes,
  decodeBrepCheckpoint,
  encodeBrepCheckpoint,
  maybeDecompressSidecarBytes,
  type CheckpointSnapshotData,
} from './brepCheckpoint';
import {
  computePrefixKeys,
  documentRecipeKey,
  fastImportDataTag,
  recipeFeatureParams,
} from '../document/recipe';
import { createNewDocument } from '../document/types';

function makeSnapshot(
  prefixKey: string,
  featureIndex: number,
  byteCount = 32,
): CheckpointSnapshotData {
  const smbBytes = new Uint8Array(byteCount);
  for (let i = 0; i < byteCount; i += 1) {
    smbBytes[i] = (i * 17 + featureIndex) & 0xff;
  }
  return {
    prefixKey,
    featureIndex,
    reports: [
      {
        id: `feat_${featureIndex}`,
        status: 'ok',
        faceNames: [`feat_${featureIndex}/top`, `feat_${featureIndex}/side:0`],
        edgeNames: [`E{feat_${featureIndex}/top|feat_${featureIndex}/side:0}`],
        bodyIds: ['body_main'],
      },
    ],
    bodies: [
      {
        bodyId: 'body_main',
        smbBytes,
        faceNames: [`feat_${featureIndex}/top`, `feat_${featureIndex}/side:0`],
      },
    ],
  };
}

describe('B-Rep checkpoint format (GCB1)', () => {
  it('round-trips snapshots across gzip compression and preserves reports and face names', async () => {
    const snapshots = [makeSnapshot('p0', 0), makeSnapshot('p1', 4)];
    const raw = encodeBrepCheckpoint(snapshots);
    expect(raw.byteLength).toBeGreaterThan(20);

    const gz = await compressSidecarBytes(raw);
    const inflated = await maybeDecompressSidecarBytes(gz);
    const decoded = decodeBrepCheckpoint(inflated);

    expect(decoded).not.toBeNull();
    expect(decoded).toHaveLength(2);
    expect(decoded![0].prefixKey).toBe('p0');
    expect(decoded![1].featureIndex).toBe(4);
    expect(decoded![1].reports[0].id).toBe('feat_4');
    expect(decoded![1].bodies[0].faceNames).toEqual(['feat_4/top', 'feat_4/side:0']);
    expect(decoded![1].bodies[0].smbBytes).toEqual(snapshots[1].bodies[0].smbBytes);
  });

  it('rejects malformed or truncated checkpoint bytes', () => {
    expect(decodeBrepCheckpoint(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    const raw = encodeBrepCheckpoint([makeSnapshot('p0', 0)]);
    expect(decodeBrepCheckpoint(raw.subarray(0, 18))).toBeNull();
  });

  it('keeps multi-body milestones + tip up to 32 MB raw and progressively trims earliest milestones above 32 MB', () => {
    const kept = decodeBrepCheckpoint(
      encodeBrepCheckpoint([makeSnapshot('early', 2, 6_500_000), makeSnapshot('tip', 10, 6_500_000)]),
    );
    expect(kept).not.toBeNull();
    expect(kept).toHaveLength(2);

    const early = makeSnapshot('early', 2, 12_000_000);
    const mid = makeSnapshot('mid', 6, 12_000_000);
    const tip = makeSnapshot('tip', 10, 12_000_000);
    const raw = encodeBrepCheckpoint([early, mid, tip]);
    const decoded = decodeBrepCheckpoint(raw);

    expect(decoded).not.toBeNull();
    expect(decoded).toHaveLength(2);
    expect(decoded!.map((s) => s.prefixKey)).toEqual(['mid', 'tip']);
  });

  it('supports large tip checkpoints above the old 96 MB cap and >2000 bodies', () => {
    const manyBodies = Array.from({ length: 2100 }, (_, i) => ({
      bodyId: `b_${i}`,
      smbBytes: new Uint8Array([i & 0xff, (i >> 8) & 0xff, 1, 2]),
      faceNames: [`f_${i}`],
    }));
    const raw = encodeBrepCheckpoint([
      {
        prefixKey: 'large_assembly',
        featureIndex: 0,
        reports: [{ id: 'feat_0', status: 'ok', faceNames: [], edgeNames: [], bodyIds: [] }],
        bodies: manyBodies,
      },
    ]);
    expect(raw.byteLength).toBeGreaterThan(0);
    const decoded = decodeBrepCheckpoint(raw);
    expect(decoded).not.toBeNull();
    expect(decoded![0]!.bodies).toHaveLength(2100);
  });

  it('fingerprints large solid.import base64 payloads without duplicating megabytes in recipe keys', () => {
    const small = 'AAAA';
    expect(fastImportDataTag(small)).toBe(small);

    const bigA = 'A'.repeat(200_000) + 'XYZ' + 'B'.repeat(200_000);
    const bigB = 'A'.repeat(200_000) + 'XYW' + 'B'.repeat(200_000);
    const tagA = fastImportDataTag(bigA);
    const tagB = fastImportDataTag(bigB);
    expect(tagA.startsWith('#b64:400003:')).toBe(true);
    expect(tagA.length).toBeLessThan(64);
    expect(tagA).toBe(fastImportDataTag(bigA));
    expect(tagA).not.toBe(tagB);

    const doc = createNewDocument('BigStep');
    doc.features.push({
      id: 'feat_imp',
      type: 'solid.import',
      typeVersion: 1,
      name: 'Import Big',
      suppressed: false,
      params: { filename: 'big.step', dataBase64: bigA, body: 'b_1' },
      refs: {},
    });
    const sanitized = recipeFeatureParams(doc.features[0]!);
    expect(sanitized.dataBase64).toBe(tagA);
    expect(documentRecipeKey(doc).length).toBeLessThan(2000);
    expect(computePrefixKeys(doc, 1)).toHaveLength(1);
  });
});
