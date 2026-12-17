import { describe, expect, it } from 'vitest';
import { serializeGcad } from '../document/format';
import { createNewDocument } from '../document/types';
import { preferenceSyncBody } from '../../cloud/plans';
import {
  EMPTY_LIBRARY,
  createFolderInIndex,
  deleteFolderInIndex,
  folderBreadcrumbPath,
  folderDesignCounts,
  isFolderDescendantOf,
  moveDesignToFolderInIndex,
  moveFolderToParentInIndex,
  parseLibraryIndex,
  renameFolderInIndex,
  type DesignSummary,
  type LibraryIndex,
} from './designLibrary';
import {
  buildLibraryArchiveZip,
  parseLibraryArchiveZip,
  parseLooseDesignText,
} from './libraryArchive';

function makeDesign(id: string, name: string, folderId?: string | null): DesignSummary {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id,
    name,
    created: now,
    modified: now,
    thumbnail: false,
    ...(folderId ? { folderId } : {}),
  };
}

describe('design library folders', () => {
  it('creates, renames, and auto-numbers sibling folders', () => {
    let idx: LibraryIndex = { ...EMPTY_LIBRARY, designs: [] };
    const r1 = createFolderInIndex(idx, '', null);
    idx = r1.index;
    expect(r1.folder.name).toBe('New Folder');

    const r2 = createFolderInIndex(idx, '', null);
    idx = r2.index;
    expect(r2.folder.name).toBe('New Folder 2');

    idx = renameFolderInIndex(idx, r1.folder.id, 'Brackets');
    expect(idx.folders?.find((f) => f.id === r1.folder.id)?.name).toBe('Brackets');

    // Empty rename is a no-op
    const unchanged = renameFolderInIndex(idx, r1.folder.id, '   ');
    expect(unchanged).toBe(idx);
  });

  it('moves designs between folders and root, and computes nested counts & breadcrumbs', () => {
    let idx: LibraryIndex = {
      ...EMPTY_LIBRARY,
      designs: [makeDesign('d1', 'Plate'), makeDesign('d2', 'Bracket'), makeDesign('d3', 'Pin')],
    };
    const rootFolder = createFolderInIndex(idx, 'Robotics', null);
    idx = rootFolder.index;
    const subFolder = createFolderInIndex(idx, 'Arm', rootFolder.folder.id);
    idx = subFolder.index;

    idx = moveDesignToFolderInIndex(idx, 'd1', rootFolder.folder.id);
    idx = moveDesignToFolderInIndex(idx, 'd2', subFolder.folder.id);

    const counts = folderDesignCounts(idx.folders ?? [], idx.designs);
    expect(counts.get(subFolder.folder.id)).toBe(1);
    expect(counts.get(rootFolder.folder.id)).toBe(2);

    const path = folderBreadcrumbPath(idx.folders ?? [], subFolder.folder.id);
    expect(path.map((f) => f.name)).toEqual(['Robotics', 'Arm']);

    // Move design back to root
    idx = moveDesignToFolderInIndex(idx, 'd2', null);
    expect(idx.designs.find((d) => d.id === 'd2')?.folderId).toBeNull();
    expect(folderDesignCounts(idx.folders ?? [], idx.designs).get(rootFolder.folder.id)).toBe(1);
  });

  it('rejects cyclic folder moves and allows valid reparenting', () => {
    let idx: LibraryIndex = { ...EMPTY_LIBRARY, designs: [] };
    const a = createFolderInIndex(idx, 'A', null);
    idx = a.index;
    const b = createFolderInIndex(idx, 'B', a.folder.id);
    idx = b.index;
    const c = createFolderInIndex(idx, 'C', b.folder.id);
    idx = c.index;

    expect(isFolderDescendantOf(idx.folders ?? [], c.folder.id, a.folder.id)).toBe(true);
    expect(isFolderDescendantOf(idx.folders ?? [], a.folder.id, c.folder.id)).toBe(false);

    // Moving A into its own descendant C must be ignored
    const rejected = moveFolderToParentInIndex(idx, a.folder.id, c.folder.id);
    expect(rejected).toBe(idx);

    // Moving C directly to root is valid
    const moved = moveFolderToParentInIndex(idx, c.folder.id, null);
    expect(moved.folders?.find((f) => f.id === c.folder.id)?.parentId).toBeNull();
  });

  it('promotes designs and child folders to parent when deleting a folder', () => {
    let idx: LibraryIndex = {
      ...EMPTY_LIBRARY,
      designs: [makeDesign('d1', 'Top'), makeDesign('d2', 'Inner')],
    };
    const parent = createFolderInIndex(idx, 'Parent', null);
    idx = parent.index;
    const child = createFolderInIndex(idx, 'Child', parent.folder.id);
    idx = child.index;
    const grand = createFolderInIndex(idx, 'Grand', child.folder.id);
    idx = grand.index;

    idx = moveDesignToFolderInIndex(idx, 'd1', child.folder.id);
    idx = moveDesignToFolderInIndex(idx, 'd2', grand.folder.id);

    // Deleting Child promotes d1 and Grand up to Parent
    idx = deleteFolderInIndex(idx, child.folder.id);
    expect(idx.folders?.some((f) => f.id === child.folder.id)).toBe(false);
    expect(idx.designs.find((d) => d.id === 'd1')?.folderId).toBe(parent.folder.id);
    expect(idx.folders?.find((f) => f.id === grand.folder.id)?.parentId).toBe(parent.folder.id);

    // Deleting Parent promotes d1 and Grand to root (null)
    idx = deleteFolderInIndex(idx, parent.folder.id);
    expect(idx.designs.find((d) => d.id === 'd1')?.folderId).toBeNull();
    expect(idx.folders?.find((f) => f.id === grand.folder.id)?.parentId).toBeNull();
  });

  it('round-trips folders and design folderId through parseLibraryIndex', () => {
    let idx: LibraryIndex = {
      ...EMPTY_LIBRARY,
      designs: [makeDesign('d1', 'Part A')],
    };
    const f = createFolderInIndex(idx, 'Projects', null);
    idx = moveDesignToFolderInIndex(f.index, 'd1', f.folder.id);

    const parsed = parseLibraryIndex(JSON.parse(JSON.stringify(idx)) as unknown);
    expect(parsed).not.toBeNull();
    expect(parsed?.folders).toHaveLength(1);
    expect(parsed?.folders?.[0]?.name).toBe('Projects');
    expect(parsed?.designs[0]?.folderId).toBe(f.folder.id);
  });

  it('sanitizes and preserves designFolders in cloud preferenceSyncBody', () => {
    const body = preferenceSyncBody({
      updatedAt: '2026-12-17T00:00:00.000Z',
      designFolders: {
        folders: [
          { id: 'f1', name: 'Robotics', parentId: null, created: '2026-01-01T00:00:00.000Z' },
          { id: 'f2', name: 'Arm', parentId: 'f1', created: '2026-01-01T00:00:00.000Z' },
          { id: 'f3', name: 'Orphan', parentId: 'missing', created: '2026-01-01T00:00:00.000Z' },
        ],
        assignments: {
          d1: 'f2',
          d2: 'nonexistent-folder',
        },
      },
    });
    expect(body.designFolders?.folders).toHaveLength(3);
    expect(body.designFolders?.folders.find((f) => f.id === 'f3')?.parentId).toBeNull();
    expect(body.designFolders?.assignments).toEqual({ d1: 'f2' });
  });

  it('exports and re-imports a ZIP library archive preserving nested folders and empty folders', async () => {
    const docRoot = createNewDocument('Base Plate');
    const docNested = createNewDocument('Servo Arm');
    const docMap = new Map<string, string>([
      [docRoot.id, serializeGcad(docRoot)],
      [docNested.id, serializeGcad(docNested)],
    ]);

    let idx: LibraryIndex = {
      ...EMPTY_LIBRARY,
      designs: [
        { ...makeDesign(docRoot.id, docRoot.name), thumbnail: true },
        makeDesign(docNested.id, docNested.name),
      ],
    };
    const f1 = createFolderInIndex(idx, 'Robotics', null);
    idx = f1.index;
    const f2 = createFolderInIndex(idx, 'Arms', f1.folder.id);
    idx = f2.index;
    const fEmpty = createFolderInIndex(idx, 'Empty Ideas', null);
    idx = fEmpty.index;
    idx = moveDesignToFolderInIndex(idx, docNested.id, f2.folder.id);

    const svgAssetBytes = new TextEncoder().encode('<svg><circle r="5"/></svg>');
    const thumbBytes = new Uint8Array([137, 80, 78, 71]);
    const exported = await buildLibraryArchiveZip(
      idx,
      async (id) => docMap.get(id) ?? null,
      new Date('2026-12-17T12:00:00.000Z'),
      {
        index: {
          version: 1,
          assets: [
            {
              id: 'ast_1',
              kind: 'svg',
              name: 'Logo',
              filename: 'logo.svg',
              ext: 'svg',
              mime: 'image/svg+xml',
              sizeBytes: svgAssetBytes.byteLength,
              created: '2026-01-01T00:00:00.000Z',
              modified: '2026-01-01T00:00:00.000Z',
              thumbnail: true,
              variants: [
                {
                  id: 'var_1',
                  name: 'Simplified',
                  created: '2026-01-01T00:00:00.000Z',
                  detail: 1,
                  collinearDeg: 2,
                  minSizeMm: 0.1,
                  closeGapMm: 0.1,
                  segmentCount: 4,
                  loopCount: 1,
                  widthMm: 10,
                  heightMm: 10,
                },
              ],
            },
          ],
        },
        readOriginalBytes: async (id) => (id === 'ast_1' ? svgAssetBytes : null),
        readThumbnailBytes: async (id) => (id === 'ast_1' ? thumbBytes : null),
        readVariantSvg: async (id, vid) =>
          id === 'ast_1' && vid === 'var_1' ? '<svg><rect width="10" height="10"/></svg>' : null,
      },
      async (id) => (id === docRoot.id ? new Uint8Array([1, 2, 3, 4]) : null),
    );
    expect(exported.designCount).toBe(2);
    expect(exported.folderCount).toBe(3);
    expect(exported.assetCount).toBe(1);
    expect(exported.filename).toBe('Kerno-Library-2026-12-17.zip');

    const imported = await parseLibraryArchiveZip(exported.bytes);
    expect(imported.skipped).toEqual([]);
    expect(imported.designs).toHaveLength(2);
    expect(imported.assets).toHaveLength(1);
    expect(imported.assets[0]?.summary.name).toBe('Logo');
    expect(new TextDecoder().decode(imported.assets[0]?.bytes)).toBe('<svg><circle r="5"/></svg>');
    expect(Array.from(imported.assets[0]?.thumbnailBytes ?? [])).toEqual([137, 80, 78, 71]);
    expect(imported.assets[0]?.variants?.[0]?.svgText).toBe('<svg><rect width="10" height="10"/></svg>');
    expect(imported.folderPaths.map((p) => p.join('/'))).toContain('Empty Ideas');
    expect(imported.folderPaths.map((p) => p.join('/'))).toContain('Robotics/Arms');

    const nested = imported.designs.find((d) => d.doc.name === 'Servo Arm');
    expect(nested?.folderPath).toEqual(['Robotics', 'Arms']);
    const root = imported.designs.find((d) => d.doc.name === 'Base Plate');
    expect(root?.folderPath).toEqual([]);
    expect(Array.from(root?.thumbnailBytes ?? [])).toEqual([1, 2, 3, 4]);

    // Loose file import also parses cleanly
    const loose = parseLooseDesignText(serializeGcad(docRoot), 'Base Plate.krno');
    expect(loose.name).toBe('Base Plate');
  });
});
