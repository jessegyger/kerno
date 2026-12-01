import { describe, expect, it } from 'vitest';
import {
  parsePrintLayout,
  printLayoutKey,
  readPrintLayout,
  serializePrintLayout,
  writePrintLayout,
  type PrintLayout,
} from './printLayout';

function layout(): PrintLayout {
  return {
    version: 1,
    plate: { width: 256, depth: 256, height: 256 },
    quality: 'fine',
    format: '3mf',
    formatChosen: true,
    selectedIds: ['b1'],
    bodies: {
      b1: { selected: true, quaternion: [0, 0, 0, 1], position: [120, 130], mirrors: [] },
      b2: {
        selected: false,
        quaternion: [0, 0.7071, 0, 0.7071],
        position: [80, 40],
        mirrors: [[1, 0, 0, 5]],
      },
    },
  };
}

describe('print layout storage', () => {
  it('round-trips through JSON', () => {
    const value = layout();
    expect(parsePrintLayout(serializePrintLayout(value))).toEqual(value);
  });

  it('still reads a layout saved with the old single selected id', () => {
    const raw = { ...layout(), selectedIds: undefined, selectedId: 'b2' };
    const parsed = parsePrintLayout(JSON.stringify(raw));
    expect(parsed?.selectedIds).toEqual(['b2']);
  });

  it('rejects corrupt, foreign, and out-of-range layouts', () => {
    expect(parsePrintLayout(null)).toBeNull();
    expect(parsePrintLayout('{')).toBeNull();
    expect(parsePrintLayout(JSON.stringify({ ...layout(), version: 99 }))).toBeNull();
    expect(parsePrintLayout(JSON.stringify({ ...layout(), plate: { width: 2, depth: 256, height: 256 } }))).toBeNull();
  });

  it('keeps good bodies and drops malformed ones', () => {
    const raw = {
      ...layout(),
      bodies: {
        good: { selected: true, quaternion: [0, 0, 0, 1], position: [10, 20] },
        bad: { selected: true, quaternion: [0, 0, 1], position: [10, 20] },
        worse: 'nope',
      },
    };
    const parsed = parsePrintLayout(JSON.stringify(raw));
    expect(parsed?.bodies.good).toEqual({
      selected: true,
      quaternion: [0, 0, 0, 1],
      position: [10, 20],
      mirrors: [],
    });
    expect(parsed?.bodies.bad).toBeUndefined();
    expect(parsed?.bodies.worse).toBeUndefined();
  });

  it('round-trips duplicated copy metadata', () => {
    const base = layout();
    const withCopy: PrintLayout = {
      ...base,
      bodies: {
        ...base.bodies,
        'b1__copy_1': {
          selected: true,
          quaternion: [0, 0, 0, 1],
          position: [150, 130],
          mirrors: [],
          sourceBodyId: 'b1',
          name: 'Body 1 (2)',
        },
      },
    };
    expect(parsePrintLayout(serializePrintLayout(withCopy))).toEqual(withCopy);
  });

  it('round-trips multi-plate layout and body plateId', () => {
    const base = layout();
    const multi: PrintLayout = {
      ...base,
      plates: [
        { id: 'plate-1', name: 'Plate 1', size: { width: 256, depth: 256, height: 256 } },
        { id: 'plate-2', name: 'Plate 2', size: { width: 180, depth: 180, height: 180 } },
      ],
      activePlateId: 'plate-2',
      bodies: {
        ...base.bodies,
        b2: {
          ...base.bodies.b2,
          selected: true,
          plateId: 'plate-2',
        },
      },
    };
    expect(parsePrintLayout(serializePrintLayout(multi))).toEqual(multi);
  });

  it('reads and writes under the design id', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    writePrintLayout('doc_1', layout(), storage);
    expect(store.has(printLayoutKey('doc_1'))).toBe(true);
    expect(readPrintLayout('doc_1', storage)?.format).toBe('3mf');
    expect(readPrintLayout('doc_2', storage)).toBeNull();
  });
});
