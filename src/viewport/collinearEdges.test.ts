import { describe, expect, it } from 'vitest';
import { collinearEdgeGroups } from './collinearEdges';

describe('collinearEdgeGroups', () => {
  it('groups two collinear straight edges meeting at a degree-2 vertex', () => {
    const edges = [
      { edgeName: 'e1', points: new Float32Array([0, 0, 0, 10, 0, 0]) },
      { edgeName: 'e2', points: new Float32Array([10, 0, 0, 40, 0, 0]) },
      { edgeName: 'hidden', points: new Float32Array([10, 0, 0, 10, 20, 0]), splitsCoplanar: true },
    ];
    const groups = collinearEdgeGroups(edges);
    expect(groups[0]).toBe(groups[1]);
  });

  it('keeps edges separate when another visible edge meets at the vertex', () => {
    const edges = [
      { edgeName: 'e1', points: new Float32Array([0, 0, 0, 10, 0, 0]) },
      { edgeName: 'e2', points: new Float32Array([10, 0, 0, 40, 0, 0]) },
      { edgeName: 'e3', points: new Float32Array([10, 0, 0, 10, 20, 0]) },
    ];
    const groups = collinearEdgeGroups(edges);
    expect(groups[0]).not.toBe(groups[1]);
  });

  it('keeps non-collinear corner edges separate', () => {
    const edges = [
      { edgeName: 'e1', points: new Float32Array([0, 0, 0, 10, 0, 0]) },
      { edgeName: 'e2', points: new Float32Array([10, 0, 0, 10, 10, 0]) },
    ];
    const groups = collinearEdgeGroups(edges);
    expect(groups[0]).not.toBe(groups[1]);
  });
});
