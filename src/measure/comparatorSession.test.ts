import { afterEach, describe, expect, it } from 'vitest';
import {
  stlBytesToTessellatedSolid,
  useComparatorStore,
} from './comparatorSession';
import type { MeasureEntity } from './measureMath';

function makePointEntity(id: string, p: [number, number, number]): MeasureEntity {
  return {
    id,
    kind: 'point',
    source: 'vertex',
    bodyId: 'solid_1',
    label: id,
    point: p,
  };
}

describe('comparatorSession', () => {
  afterEach(() => {
    useComparatorStore.getState().closeWindow();
  });

  it('manages open, minimize, restore, enable, and close lifecycle', () => {
    const store = useComparatorStore.getState();
    expect(store.open).toBe(false);

    store.openWindow();
    expect(useComparatorStore.getState()).toMatchObject({
      open: true,
      minimized: false,
      enabled: true,
    });

    useComparatorStore.getState().minimizeWindow();
    expect(useComparatorStore.getState()).toMatchObject({
      open: true,
      minimized: true,
      enabled: false,
    });

    useComparatorStore.getState().restoreWindow();
    expect(useComparatorStore.getState()).toMatchObject({
      open: true,
      minimized: false,
      enabled: true,
    });

    useComparatorStore.getState().setEnabled(false);
    expect(useComparatorStore.getState().enabled).toBe(false);

    useComparatorStore.getState().closeWindow();
    expect(useComparatorStore.getState()).toMatchObject({
      open: false,
      minimized: false,
      enabled: false,
      solids: [],
      selections: [],
      result: null,
    });
  });

  it('computes single and pair measure results from up to two selected entities', () => {
    useComparatorStore.getState().openWindow();

    const v1 = makePointEntity('v1', [0, 0, 0]);
    const v2 = makePointEntity('v2', [3, 4, 0]);
    const v3 = makePointEntity('v3', [3, 4, 12]);

    useComparatorStore.getState().selectEntity(v1);
    expect(useComparatorStore.getState().selections).toHaveLength(1);
    expect(useComparatorStore.getState().result?.summaryTitle).toBe('Point Position');

    useComparatorStore.getState().selectEntity(v2);
    expect(useComparatorStore.getState().selections).toHaveLength(2);
    const pair1 = useComparatorStore.getState().result;
    expect(pair1?.primaryValue).toContain('5');

    // Selecting a 3rd entity starts a fresh measurement with [v3] (matching main Measure tool)
    useComparatorStore.getState().selectEntity(v3);
    expect(useComparatorStore.getState().selections.map((s) => s.id)).toEqual(['v3']);
    const single2 = useComparatorStore.getState().result;
    expect(single2?.summaryTitle).toBe('Point Position');

    // Re-selecting v2 forms a pair, then toggling v2 leaves [v3]
    useComparatorStore.getState().selectEntity(v2);
    expect(useComparatorStore.getState().selections.map((s) => s.id)).toEqual(['v3', 'v2']);
    expect(useComparatorStore.getState().result?.primaryValue).toContain('12');

    useComparatorStore.getState().selectEntity(v2);
    expect(useComparatorStore.getState().selections.map((s) => s.id)).toEqual(['v3']);

    // Hover + Escape/clearSelections resets everything
    useComparatorStore.getState().setHovered(v1);
    expect(useComparatorStore.getState().hovered?.id).toBe('v1');
    useComparatorStore.getState().clearSelections();
    expect(useComparatorStore.getState().selections).toEqual([]);
    expect(useComparatorStore.getState().hovered).toBeNull();
    expect(useComparatorStore.getState().result).toBeNull();
  });

  it('parses binary and ASCII STL bytes into tessellated solids', () => {
    const asciiStl = `solid tri
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 10 0 0
      vertex 0 10 0
    endloop
  endfacet
endsolid tri`;
    const asciiSolids = stlBytesToTessellatedSolid(new TextEncoder().encode(asciiStl), 'Triangle');
    expect(asciiSolids).toHaveLength(1);
    expect(asciiSolids[0]!.faces[0]!.positions.length).toBe(9);
    expect(asciiSolids[0]!.faces[0]!.indices.length).toBe(3);

    // Binary STL with 1 triangle (80 byte header + 4 byte count + 50 byte triangle)
    const buf = new ArrayBuffer(84 + 50);
    const view = new DataView(buf);
    view.setUint32(80, 1, true);
    // normal (0, 0, 1)
    view.setFloat32(84, 0, true);
    view.setFloat32(88, 0, true);
    view.setFloat32(92, 1, true);
    // vertices
    view.setFloat32(96, 0, true);
    view.setFloat32(100, 0, true);
    view.setFloat32(104, 0, true);
    view.setFloat32(108, 5, true);
    view.setFloat32(112, 0, true);
    view.setFloat32(116, 0, true);
    view.setFloat32(120, 0, true);
    view.setFloat32(124, 5, true);
    view.setFloat32(128, 0, true);

    const binSolids = stlBytesToTessellatedSolid(new Uint8Array(buf), 'BinTri');
    expect(binSolids).toHaveLength(1);
    expect(binSolids[0]!.faces[0]!.positions).toEqual(new Float32Array([0, 0, 0, 5, 0, 0, 0, 5, 0]));
  });
});
