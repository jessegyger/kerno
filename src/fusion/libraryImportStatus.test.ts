import { describe, expect, it } from 'vitest';
import type { CloudFusionDesignSummary } from '../cloud/plans';
import type { LibraryDesignEntry } from './bridge';
import {
  assessLibraryImport,
  isLocalCloudCacheComplete,
  verifyDownloadedCloudFile,
} from './libraryImportStatus';

function makeEntry(overrides: Partial<LibraryDesignEntry> = {}): LibraryDesignEntry {
  return {
    key: 'desk',
    designId: 'file:desk',
    name: 'Desk',
    project: 'Shop',
    bodyCount: 4,
    sketchCount: 2,
    featureCount: 8,
    timelineCount: 10,
    componentCount: 1,
    files: {},
    stepBytes: 0,
    metaBytes: 0,
    totalBytes: 0,
    hasStep: false,
    hasManifest: false,
    hasThumb: false,
    ...overrides,
  };
}

function makeCloud(
  files: Array<{ filename: string; sizeBytes: number }>,
): CloudFusionDesignSummary {
  return {
    key: 'desk',
    designId: 'file:desk',
    name: 'Desk',
    project: 'Shop',
    folderPath: '',
    version: '3',
    updated: '2026-12-01T00:00:00Z',
    exportedAt: '2026-12-01T00:00:00Z',
    bodyCount: 4,
    totalBytes: files.reduce((a, f) => a + f.sizeBytes, 0),
    metaJson: null,
    files: files.map((f) => ({
      filename: f.filename as CloudFusionDesignSummary['files'][number]['filename'],
      sizeBytes: f.sizeBytes,
      contentHash: `hash-${f.filename}-${f.sizeBytes}`,
      updatedAt: '2026-12-01T00:00:00Z',
    })),
    updatedAt: '2026-12-01T00:00:00Z',
  };
}

describe('assessLibraryImport', () => {
  it('treats unexported designs as neither complete nor incomplete', () => {
    const result = assessLibraryImport(makeEntry());
    expect(result.complete).toBe(false);
    expect(result.incomplete).toBe(false);
    expect(result.action).toBe('none');
  });

  it('marks a full local STEP export complete', () => {
    const result = assessLibraryImport(
      makeEntry({
        hasStep: true,
        allBodiesExported: true,
        exportedAt: '2026-12-01T00:00:00Z',
        stepBytes: 50_000,
        files: {
          'model.step': { filename: 'model.step', size: 50_000, mime: 'application/step' },
          'meta.json': { filename: 'meta.json', size: 1200, mime: 'application/json' },
        },
      }),
    );
    expect(result.complete).toBe(true);
    expect(result.incomplete).toBe(false);
  });

  it('flags missing bodies so the entry is not green-complete', () => {
    const result = assessLibraryImport(
      makeEntry({
        hasStep: true,
        allBodiesExported: false,
        bodyCount: 6,
        files: {
          'model.step': { filename: 'model.step', size: 40_000, mime: 'application/step' },
        },
      }),
    );
    expect(result.incomplete).toBe(true);
    expect(result.complete).toBe(false);
    expect(result.action).toBe('export');
    expect(result.actionLabel).toBe('Resume');
    expect(result.reasons.some((r) => /missing bodies/i.test(r))).toBe(true);
  });

  it('flags truncated / partial cloud downloads for resume', () => {
    const cloud = makeCloud([
      { filename: 'model.step', sizeBytes: 100_000 },
      { filename: 'meta.json', sizeBytes: 2_000 },
      { filename: 'thumb.png', sizeBytes: 8_000 },
    ]);
    const entry = makeEntry({
      hasStep: true,
      allBodiesExported: true,
      stepBytes: 40_000,
      files: {
        'model.step': { filename: 'model.step', size: 40_000, mime: 'application/step' },
        'meta.json': { filename: 'meta.json', size: 2_000, mime: 'application/json' },
      },
    });
    const result = assessLibraryImport(entry, cloud);
    expect(result.incomplete).toBe(true);
    expect(result.action).toBe('download');
    expect(result.actionLabel).toBe('Resume');
    expect(isLocalCloudCacheComplete(entry, cloud)).toBe(false);
  });

  it('only shows Synced-complete when every cloud file matches locally', () => {
    const cloud = makeCloud([
      { filename: 'model.step', sizeBytes: 100_000 },
      { filename: 'meta.json', sizeBytes: 2_000 },
    ]);
    const entry = makeEntry({
      hasStep: true,
      allBodiesExported: true,
      files: {
        'model.step': { filename: 'model.step', size: 100_000, mime: 'application/step' },
        'meta.json': { filename: 'meta.json', size: 2_000, mime: 'application/json' },
      },
    });
    expect(isLocalCloudCacheComplete(entry, cloud)).toBe(true);
    expect(assessLibraryImport(entry, cloud).complete).toBe(true);
  });

  it('flags lastError and needsUpdate', () => {
    const failed = assessLibraryImport(
      makeEntry({
        hasStep: false,
        exportedAt: '2026-12-01T00:00:00Z',
        lastError: 'STEP: Fusion timed out',
        files: {
          'meta.json': { filename: 'meta.json', size: 500, mime: 'application/json' },
        },
      }),
    );
    expect(failed.incomplete).toBe(true);
    expect(failed.actionLabel).toBe('Retry');

    const stale = assessLibraryImport(
      makeEntry({
        hasStep: true,
        allBodiesExported: true,
        needsUpdate: true,
        version: '12',
        files: {
          'model.step': { filename: 'model.step', size: 10, mime: 'application/step' },
        },
      }),
    );
    expect(stale.incomplete).toBe(true);
    expect(stale.action).toBe('update');
    expect(stale.actionLabel).toBe('Update');
  });
});

describe('verifyDownloadedCloudFile', () => {
  it('rejects truncated downloads before they are treated as complete', () => {
    const bytes = new Uint8Array(50);
    const bad = verifyDownloadedCloudFile('model.step', bytes, { sizeBytes: 100 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toMatch(/incomplete/);

    const good = verifyDownloadedCloudFile('model.step', new Uint8Array(100), {
      sizeBytes: 100,
      contentHash: 'abc',
    }, 'abc');
    expect(good.ok).toBe(true);
  });
});
