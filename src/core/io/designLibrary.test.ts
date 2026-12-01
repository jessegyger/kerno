import { describe, expect, it } from 'vitest';
import {
  EMPTY_LIBRARY,
  type DesignSummary,
  type LibraryIndex,
  copyDesignName,
  designNameTaken,
  looksUnnamed,
  nextDesignName,
  parseLibraryIndex,
  sortedDesigns,
  updateDesign,
  validateDesignName,
  withDesign,
  withoutDesign,
} from './designLibrary';

function design(over: Partial<DesignSummary> = {}): DesignSummary {
  return {
    id: 'doc_a',
    name: 'Untitled',
    created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-01T00:00:00.000Z',
    thumbnail: false,
    ...over,
  };
}

function library(...designs: DesignSummary[]): LibraryIndex {
  return { ...EMPTY_LIBRARY, designs };
}

describe('nextDesignName', () => {
  it('starts at Untitled', () => {
    expect(nextDesignName(EMPTY_LIBRARY)).toBe('Untitled');
  });

  it('counts up past the names already in the library', () => {
    expect(nextDesignName(library(design()))).toBe('Untitled 2');
    expect(nextDesignName(library(design(), design({ id: 'doc_b', name: 'Untitled 2' })))).toBe(
      'Untitled 3',
    );
  });

  it('fills the first gap instead of always appending', () => {
    expect(
      nextDesignName(library(design(), design({ id: 'doc_b', name: 'Untitled 3' }))),
    ).toBe('Untitled 2');
  });

  it('compares names without case', () => {
    expect(nextDesignName(library(design({ name: 'untitled' })))).toBe('Untitled 2');
  });

  it('uses a caller-supplied base for imported designs', () => {
    expect(nextDesignName(library(design({ name: 'Bracket' })), 'Bracket')).toBe('Bracket 2');
  });
});

describe('validateDesignName', () => {
  const index = library(design(), design({ id: 'doc_b', name: 'Bracket' }));

  it('rejects an empty name', () => {
    expect(validateDesignName(index, '   ')).toMatch(/needs a name/i);
  });

  it('rejects a name another design already uses', () => {
    expect(validateDesignName(index, 'bracket')).toMatch(/already/i);
    expect(designNameTaken(index, '  BRACKET ')).toBe(true);
  });

  it('lets a design keep its own name', () => {
    expect(validateDesignName(index, 'Bracket', 'doc_b')).toBeNull();
  });

  it('allows a new name', () => {
    expect(validateDesignName(index, 'Housing')).toBeNull();
  });

  it('caps the length', () => {
    expect(validateDesignName(index, 'x'.repeat(81))).toMatch(/80/);
  });
});

describe('parseLibraryIndex', () => {
  it('rejects anything that is not an index', () => {
    expect(parseLibraryIndex(null)).toBeNull();
    expect(parseLibraryIndex({})).toBeNull();
    expect(parseLibraryIndex({ designs: 'nope' })).toBeNull();
    expect(parseLibraryIndex([design()])).toBeNull();
  });

  it('keeps well-formed designs and drops the rest', () => {
    const parsed = parseLibraryIndex({
      version: 99,
      activeId: 'doc_a',
      designs: [design(), { id: 'doc_bad' }, null, 7],
    });
    expect(parsed?.designs).toHaveLength(1);
    expect(parsed?.designs[0].id).toBe('doc_a');
    expect(parsed?.version).toBe(1);
  });

  it('clears an active id that no design owns', () => {
    const parsed = parseLibraryIndex({ activeId: 'doc_missing', designs: [design()] });
    expect(parsed?.activeId).toBeNull();
  });

  it('drops a malformed camera rather than guessing', () => {
    const parsed = parseLibraryIndex({
      designs: [{ ...design(), camera: { pos: [0, 0, 0] } }],
    });
    expect(parsed?.designs[0].camera).toBeUndefined();
  });

  it('keeps a complete camera', () => {
    const camera = {
      pos: [1, 2, 3] as [number, number, number],
      quat: [0, 0, 0, 1] as [number, number, number, number],
      target: [0, 0, 0] as [number, number, number],
      up: [0, 0, 1] as [number, number, number],
      zoom: 1,
    };
    const parsed = parseLibraryIndex({ designs: [{ ...design(), camera }] });
    expect(parsed?.designs[0].camera).toEqual(camera);
  });
});

describe('index edits', () => {
  it('adds a design once and replaces it in place', () => {
    const once = withDesign(EMPTY_LIBRARY, design());
    const twice = withDesign(once, design({ name: 'Renamed' }));
    expect(twice.designs).toHaveLength(1);
    expect(twice.designs[0].name).toBe('Renamed');
  });

  it('patches a design and ignores an unknown id', () => {
    const index = withDesign(EMPTY_LIBRARY, design());
    expect(updateDesign(index, 'doc_a', { name: 'Housing' }).designs[0].name).toBe('Housing');
    expect(updateDesign(index, 'doc_missing', { name: 'Housing' })).toBe(index);
  });

  it('drops the active id when its design goes away', () => {
    const index: LibraryIndex = { ...library(design()), activeId: 'doc_a' };
    expect(withoutDesign(index, 'doc_a')).toEqual({ ...EMPTY_LIBRARY, activeId: null, designs: [] });
  });

  it('lists newest first', () => {
    const older = design({ id: 'doc_a', modified: '2026-01-01T00:00:00.000Z' });
    const newer = design({ id: 'doc_b', modified: '2026-02-01T00:00:00.000Z' });
    expect(sortedDesigns(library(older, newer)).map((item) => item.id)).toEqual([
      'doc_b',
      'doc_a',
    ]);
  });
});

describe('copying and naming', () => {
  it('names a copy after its source', () => {
    const index = library(design({ name: 'Bracket' }));
    expect(copyDesignName(index, 'Bracket')).toBe('Bracket (copy)');
  });

  it('counts copies instead of colliding', () => {
    const index = library(
      design({ name: 'Bracket' }),
      design({ id: 'doc_b', name: 'Bracket (copy)' }),
    );
    expect(copyDesignName(index, 'Bracket')).toBe('Bracket (copy) 2');
  });

  it('treats the automatic names as unnamed', () => {
    expect(looksUnnamed('Untitled')).toBe(true);
    expect(looksUnnamed('untitled 2')).toBe(true);
    expect(looksUnnamed('Untitled 12')).toBe(true);
    expect(looksUnnamed('Bracket')).toBe(false);
    expect(looksUnnamed('Untitled bracket')).toBe(false);
  });

  it('reads the named flag, defaulting by name for older indexes', () => {
    const parsed = parseLibraryIndex({
      designs: [
        { ...design({ name: 'Bracket' }), named: false },
        design({ id: 'doc_b', name: 'Untitled' }),
        design({ id: 'doc_c', name: 'Housing' }),
      ],
    });
    expect(parsed?.designs.map((item) => item.named)).toEqual([false, false, true]);
  });

  it('parses, deduplicates, and filters openTabIds to existing designs', () => {
    const parsed = parseLibraryIndex({
      activeId: 'doc_b',
      openTabIds: ['doc_a', 'doc_missing', 'doc_b', 'doc_a', 123],
      designs: [design({ id: 'doc_a', name: 'Bracket' }), design({ id: 'doc_b', name: 'Housing' })],
    });
    expect(parsed?.openTabIds).toEqual(['doc_a', 'doc_b']);
    expect(withoutDesign(parsed!, 'doc_a').openTabIds).toEqual(['doc_b']);
  });
});
