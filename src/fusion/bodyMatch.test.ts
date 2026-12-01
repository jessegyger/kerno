import { describe, expect, it } from 'vitest';
import type { LibraryBodyInfo } from './bridge';
import {
  boundsFromRawBbox,
  isGenericBodyName,
  matchBodiesToSolidIndices,
  partitionInitialSolidIndices,
  sortLibraryBodyIndices,
} from './bodyMatch';

function makeBody(
  name: string,
  cx: number,
  size: number,
  visible = true,
): LibraryBodyInfo {
  const half = size * 0.5;
  return {
    name,
    component: 'Root',
    visible,
    bboxMm: {
      min: [cx - half, -half, -half],
      max: [cx + half, half, half],
      size: [size, size, size],
    },
  };
}

describe('bodyMatch & lazy visibility partitioning', () => {
  it('assigns each body 1-to-1 even when two bodies share identical sizes or centers', () => {
    const bodies: LibraryBodyInfo[] = [
      makeBody('Plate Vis', 0, 20, true),
      makeBody('Plate Hid', 0, 20, false),
      makeBody('Pin', 40, 5, true),
    ];
    // Reversed solid order in STEP file
    const solidBounds = [
      boundsFromRawBbox({ min: [37.5, -2.5, -2.5], max: [42.5, 2.5, 2.5] }),
      boundsFromRawBbox({ min: [-10, -10, -10], max: [10, 10, 10] }),
      boundsFromRawBbox({ min: [-10, -10, -10], max: [10, 10, 10] }),
    ];

    const mapping = matchBodiesToSolidIndices(bodies, solidBounds, true);
    expect(mapping).toHaveLength(3);
    // All three slots must be unique STEP indices!
    expect(new Set(mapping).size).toBe(3);
    expect(mapping[2]).toBe(0);
  });

  it('partitions visible bodies into initialIndices and keeps hidden bodies deferred', () => {
    const bodies: LibraryBodyInfo[] = [
      makeBody('Hidden Base', 0, 100, false),
      makeBody('Visible Cap', 150, 40, true),
      makeBody('Hidden Insert', 300, 20, false),
      makeBody('Visible Screw', 400, 10, true),
    ];
    const solidBounds = bodies.map((b) =>
      boundsFromRawBbox({
        min: b.bboxMm!.min,
        max: b.bboxMm!.max,
      }),
    );

    const { bodyToSolid, initialVisibleIndices, hiddenSolidIndices } =
      partitionInitialSolidIndices(bodies, solidBounds, true);

    expect(bodyToSolid).toEqual([0, 1, 2, 3]);
    expect(initialVisibleIndices).toEqual([1, 3]);
    expect(Array.from(hiddenSolidIndices).sort()).toEqual([0, 2]);
  });

  it('tessellates all exported solids on legacy exports that omitted hidden bodies', () => {
    const bodies: LibraryBodyInfo[] = [
      makeBody('Hidden Base', 0, 100, false),
      makeBody('Visible Cap', 150, 40, true),
    ];
    const legacySolidBounds = [
      boundsFromRawBbox({ min: bodies[1]!.bboxMm!.min, max: bodies[1]!.bboxMm!.max }),
    ];

    const { bodyToSolid, initialVisibleIndices, hiddenSolidIndices } =
      partitionInitialSolidIndices(bodies, legacySolidBounds, false);

    expect(bodyToSolid).toEqual([null, 0]);
    expect(initialVisibleIndices).toEqual([0]);
    expect(hiddenSolidIndices.size).toBe(0);
  });

  it('sorts bodies by face count and custom non-Body# names', () => {
    const bodies: LibraryBodyInfo[] = [
      { ...makeBody('Body1', 0, 10), faceCount: 120, volumeMm3: 50 },
      { ...makeBody('Body 42', 10, 10), faceCount: 300, volumeMm3: 200 },
      { ...makeBody('Main Lid', 20, 10), faceCount: 64, volumeMm3: 100 },
      { ...makeBody('Knob', 30, 10), faceCount: 18, volumeMm3: 10 },
    ];
    expect(isGenericBodyName('Body1')).toBe(true);
    expect(isGenericBodyName('Body 42 (1)')).toBe(true);
    expect(isGenericBodyName('Main Lid')).toBe(false);

    expect(sortLibraryBodyIndices(bodies, 'faces-desc')).toEqual([1, 0, 2, 3]);
    expect(sortLibraryBodyIndices(bodies, 'named-first')).toEqual([2, 3, 1, 0]);
    expect(sortLibraryBodyIndices(bodies, 'volume-desc')).toEqual([1, 2, 0, 3]);
  });
});
