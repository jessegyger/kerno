import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LibraryDesignEntry } from '../../fusion/bridge';
import { CURRENT_DUMP_VERSION } from '../../fusion/fusionLibraryStorage';
import { FusionLibraryV2 } from './FusionLibraryV2';
import {
  computeLibraryCounts,
  filterAndSortV2Designs,
  getDesignStatus,
} from './helpers';
import { makeOrbitViewKey } from './savedViews';

function makeEntry(overrides: Partial<LibraryDesignEntry>): LibraryDesignEntry {
  return {
    key: 'design-1',
    designId: 'file:1',
    name: 'Bracket',
    project: 'Workshop',
    bodyCount: 2,
    sketchCount: 3,
    featureCount: 5,
    timelineCount: 5,
    componentCount: 1,
    files: {},
    stepBytes: 0,
    metaBytes: 0,
    totalBytes: 0,
    hasStep: false,
    hasManifest: false,
    hasDump: false,
    hasThumb: false,
    hasPreviewMesh: false,
    ...overrides,
  };
}

describe('FusionLibraryV2 helpers and rendering', () => {
  it('classifies unbacked, backup-only, outdated-dump, and full entries accurately', () => {
    const unbacked = makeEntry({ key: 'a', name: 'New Part' });
    expect(getDesignStatus(unbacked)).toMatchObject({
      hasStep: false,
      hasF3d: false,
      hasBackup: false,
      hasDump: false,
      tier: 'missing',
    });

    const backupOnly = makeEntry({
      key: 'b',
      hasStep: true,
      files: {
        'model.step': { filename: 'model.step', size: 1200, mime: 'application/step' },
        'model.f3d': { filename: 'model.f3d', size: 4200, mime: 'application/octet-stream' },
      },
    });
    expect(getDesignStatus(backupOnly)).toMatchObject({
      hasStep: true,
      hasF3d: true,
      hasBackup: true,
      hasDump: false,
      tier: 'backup-only',
    });

    const full = makeEntry({
      key: 'c',
      hasStep: true,
      hasDump: true,
      dumpVersion: CURRENT_DUMP_VERSION,
      files: {
        'model.step': { filename: 'model.step', size: 1200, mime: 'application/step' },
        'model.f3d': { filename: 'model.f3d', size: 4200, mime: 'application/octet-stream' },
        'dump.json': { filename: 'dump.json', size: 8000, mime: 'application/json' },
      },
    });
    expect(getDesignStatus(full)).toMatchObject({
      hasStep: true,
      hasF3d: true,
      hasDump: true,
      dumpOutdated: false,
      tier: 'full',
    });

    const olderDump = makeEntry({
      key: 'd',
      hasStep: true,
      hasDump: true,
      dumpVersion: 1,
    });
    expect(getDesignStatus(olderDump)).toMatchObject({
      hasDump: true,
      dumpOutdated: true,
      tier: 'backup-only',
    });
  });

  it('computes unified counts and filters across archived and unarchived designs', () => {
    const entries = [
      makeEntry({ key: '1', name: 'Alpha', project: 'A' }),
      makeEntry({
        key: '2',
        name: 'Beta',
        project: 'A',
        hasStep: true,
        files: {
          'model.step': { filename: 'model.step', size: 100, mime: 'application/step' },
          'model.f3d': { filename: 'model.f3d', size: 200, mime: 'application/octet-stream' },
        },
      }),
      makeEntry({
        key: '3',
        name: 'Gamma',
        project: 'B',
        hasStep: true,
        hasDump: true,
        dumpVersion: CURRENT_DUMP_VERSION,
        isOpen: true,
        files: {
          'model.step': { filename: 'model.step', size: 300, mime: 'application/step' },
          'model.f3d': { filename: 'model.f3d', size: 400, mime: 'application/octet-stream' },
          'dump.json': { filename: 'dump.json', size: 500, mime: 'application/json' },
        },
      }),
    ];

    const counts = computeLibraryCounts(entries, {});
    expect(counts).toEqual({
      total: 3,
      backedUp: 2,
      partialBackups: 0,
      failedCount: 0,
      skippedCount: 0,
      withF3d: 2,
      withDump: 1,
      needsBackup: 1,
      needsDump: 2,
      openCount: 1,
      cloudCount: 0,
    });

    expect(
      filterAndSortV2Designs(entries, {
        search: '',
        filter: 'needs-backup',
        projectFilter: 'all',
        sortBy: 'name',
        sortDir: 'asc',
        cloudDesigns: {},
      }).map((e) => e.key),
    ).toEqual(['1']);

    expect(
      filterAndSortV2Designs(entries, {
        search: '',
        filter: 'needs-dump',
        projectFilter: 'all',
        sortBy: 'name',
        sortDir: 'asc',
        cloudDesigns: {},
      }).map((e) => e.key),
    ).toEqual(['1', '2']);

    expect(
      filterAndSortV2Designs(entries, {
        search: 'gam',
        filter: 'all',
        projectFilter: 'B',
        sortBy: 'name',
        sortDir: 'asc',
        cloudDesigns: {},
      }).map((e) => e.key),
    ).toEqual(['3']);
  });

  it('keeps every React hook strictly above early return (!open) and renders cleanly when closed', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/ui/fusionLibrary/FusionLibraryV2.tsx'),
      'utf8',
    );
    const fnStart = src.indexOf('export function FusionLibraryV2()');
    expect(fnStart).toBeGreaterThan(-1);
    const earlyRet = src.indexOf('if (!open) return null;', fnStart);
    expect(earlyRet).toBeGreaterThan(fnStart);
    const afterEarlyReturn = src.slice(earlyRet);
    expect(afterEarlyReturn).not.toMatch(/\buse(Memo|Effect|State|Ref|Callback)\s*\(/);
    expect(renderToStaticMarkup(<FusionLibraryV2 />)).toBe('');
  });

  it('generates distinct orbit view keys for whole design vs individual bodies', () => {
    expect(makeOrbitViewKey('des_1', null)).toBe('des_1::all');
    expect(makeOrbitViewKey('des_1', 'Body1#0')).toBe('des_1::body:Body1#0');
    expect(makeOrbitViewKey('des_1', 'Body1#0')).not.toBe(makeOrbitViewKey('des_1', 'Body2#1'));
  });

  it('flags half-done backups as partial/needsBackup while accepting known Fusion F3D skips', () => {
    const f3dOnly = makeEntry({
      key: 'half-f3d',
      files: { 'model.f3d': { filename: 'model.f3d', size: 5000, mime: 'application/octet-stream' } },
    });
    expect(getDesignStatus(f3dOnly)).toMatchObject({
      hasF3d: true,
      hasStep: false,
      backupComplete: false,
      partialBackup: true,
      needsBackup: true,
    });

    const stepOnly = makeEntry({
      key: 'half-step',
      hasStep: true,
      files: { 'model.step': { filename: 'model.step', size: 4000, mime: 'application/step' } },
    });
    expect(getDesignStatus(stepOnly)).toMatchObject({
      hasStep: true,
      hasF3d: false,
      backupComplete: false,
      partialBackup: true,
      needsBackup: true,
    });

    const stepWithKnownF3dSkip = makeEntry({
      key: 'linked-asm',
      hasStep: true,
      files: { 'model.step': { filename: 'model.step', size: 4000, mime: 'application/step' } },
      warnings: ['F3D backup unavailable (linked assembly or Fusion restriction): external ref'],
    });
    expect(getDesignStatus(stepWithKnownF3dSkip)).toMatchObject({
      backupComplete: true,
      partialBackup: false,
      needsBackup: false,
    });

    const failedDesign = makeEntry({
      key: 'bad-cloud',
      name: 'Bitcoin Art',
      lastError: 'Fusion could not open "Bitcoin Art": 3 : Failed to download file.',
    });
    expect(getDesignStatus(failedDesign)).toMatchObject({
      hasError: true,
      needsBackup: false,
    });

    const manuallySkipped = makeEntry({ key: 'skip-me', name: 'Huge Art' });
    expect(getDesignStatus(manuallySkipped, undefined, undefined, new Set(['skip-me']))).toMatchObject({
      skippedBackup: true,
      needsBackup: false,
    });
  });
});
