import { describe, expect, it } from 'vitest';
import {
  EMPTY_ASSET_INDEX,
  assetKindForExtension,
  nextAssetName,
  parseAssetIndex,
  withAsset,
  type AssetSummary,
} from './assetLibrary';

describe('assetLibrary', () => {
  it('classifies extensions cleanly into svg, image, or part', () => {
    expect(assetKindForExtension('svg')).toBe('svg');
    expect(assetKindForExtension('.PNG')).toBe('image');
    expect(assetKindForExtension('jpg')).toBe('image');
    expect(assetKindForExtension('step')).toBe('part');
    expect(assetKindForExtension('stp')).toBe('part');
    expect(assetKindForExtension('gcad')).toBe('part');
    expect(assetKindForExtension('txt')).toBeNull();
  });

  it('deduplicates asset names and round-trips index parsing', () => {
    const a1: AssetSummary = {
      id: 'ast_1',
      kind: 'svg',
      name: 'Logo',
      filename: 'logo.svg',
      ext: 'svg',
      mime: 'image/svg+xml',
      sizeBytes: 1200,
      created: '2026-11-21T00:00:00Z',
      modified: '2026-11-21T00:00:00Z',
      thumbnail: true,
      originalSegmentCount: 120,
      variants: [
        {
          id: 'var_1',
          name: 'Clean (24 lines)',
          created: '2026-11-21T00:01:00Z',
          detail: 45,
          collinearDeg: 4,
          minSizeMm: 0,
          closeGapMm: 0.05,
          segmentCount: 24,
          loopCount: 2,
          widthMm: 40,
          heightMm: 20,
        },
      ],
      activeVariantId: 'var_1',
    };
    const idx = withAsset(EMPTY_ASSET_INDEX, a1);
    expect(nextAssetName(idx, 'Logo')).toBe('Logo 2');
    const parsed = parseAssetIndex(JSON.parse(JSON.stringify(idx)));
    expect(parsed?.assets).toHaveLength(1);
    expect(parsed?.assets[0].variants?.[0].segmentCount).toBe(24);
  });

  it('saves an edited SVG as a new standalone asset independent of the original', async () => {
    const { useAssetStore } = await import('../../session/assetStore');
    const paths = [
      { points: [[0, 0], [20, 0], [20, 10], [0, 10], [0, 0]] as [number, number][], closed: true },
    ];
    const orig = await useAssetStore.getState().saveSvgAsNewAsset({
      name: 'Original Logo',
      svgText: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><path d="M0 0L20 0L20 10L0 10Z"/></svg>',
      widthMm: 20,
      heightMm: 10,
      paths,
    });
    const edited = await useAssetStore.getState().saveSvgAsNewAsset({
      name: 'Cleaned Logo',
      svgText: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><path d="M0 0L20 0L20 10Z"/></svg>',
      widthMm: 20,
      heightMm: 10,
      paths: [{ points: [[0, 0], [20, 0], [20, 10], [0, 0]], closed: true }],
    });
    expect(edited.id).not.toBe(orig.id);
    expect(useAssetStore.getState().selectedId).toBe(edited.id);

    await useAssetStore.getState().deleteAsset(orig.id);
    const remaining = useAssetStore.getState().index.assets;
    expect(remaining.some((a) => a.id === orig.id)).toBe(false);
    const loaded = await useAssetStore.getState().loadAssetSvgText(edited);
    expect(loaded.activeText).toContain('M0 0L20 0L20 10Z');

    await useAssetStore.getState().deleteAsset(edited.id);
  });
});
