import { beforeEach, describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../sketch/rectTool';
import '../../solid/extrude';
import '../../solid/fillet';
import { DocumentModel } from '../../core/document/types';
import { useDocumentStore } from '../../core/commands/store';
import { useSketchStore } from '../../sketch/store';
import { documentLoops } from '../../sketch/loops';
import { FilletEdgeRef } from '../../solid/fillet';
import { drawnModelEdge, SMLibKernelAdapter, TessellatedEdgeWire, TessellatedSolid } from '../adapter';
import { regenerateDocument } from '../regen';

function horizontal(a: [number, number, number], b: [number, number, number]) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function midpoint(edge: TessellatedEdgeWire): [number, number, number] {
  const points = edge.points;
  const last = points.length - 3;
  return [(points[0] + points[last]) / 2, (points[1] + points[last + 1]) / 2, (points[2] + points[last + 2]) / 2];
}

function heightOf(edge: TessellatedEdgeWire): number {
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 2; i < edge.points.length; i += 3) {
    minZ = Math.min(minZ, edge.points[i]);
    maxZ = Math.max(maxZ, edge.points[i]);
  }
  return maxZ - minZ;
}

function tangentEdges(solid: TessellatedSolid): TessellatedEdgeWire[] {
  return solid.edges.filter((edge) => edge.isFilletTangent && drawnModelEdge(edge));
}

function edgeRef(solid: TessellatedSolid, edgeName: string): FilletEdgeRef {
  const signature = solid.nameTable.edges.get(edgeName)?.signature;
  if (!signature) throw new Error(`missing signature for ${edgeName}`);
  return { kind: 'topo', body: solid.bodyId, name: edgeName, signature, policy: 'best' };
}

function centerOf(solid: TessellatedSolid, edgeName: string): [number, number, number] {
  const centroid = solid.nameTable.edges.get(edgeName)?.signature.centroid;
  if (!centroid) throw new Error(edgeName);
  return centroid;
}

function verticalEdges(solid: TessellatedSolid) {
  return solid.edges.filter((edge) => edge.edgeName.includes('.side.') && !edge.edgeName.includes('cap'));
}

function cube(): DocumentModel {
  const store = useSketchStore.getState();
  store.pickPlane('xy');
  store.startRectangle();
  store.addPoint([0, 0, 0]);
  store.addPoint([20, 20, 0]);
  const loop = documentLoops(useDocumentStore.getState().document)[0];
  useDocumentStore.getState().dispatch({
    type: 'solid.extrude',
    version: 1,
    params: {
      profiles: [{ sketch: loop.sketchId, lines: loop.lineIds }],
      distance: '20',
      span: 'one',
      operation: 'new',
    },
    meta: { source: 'test', label: 'Extrude' },
  });
  return useDocumentStore.getState().document;
}

function fillet(id: string, radius: string, ref: FilletEdgeRef) {
  return {
    id,
    type: 'solid.fillet',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: { radius },
    refs: { edges: [ref] },
  };
}

describe('fillet tangent lines', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSketchStore.setState({ mode: 'idle', tool: 'line', plane: null, sketchId: null, draft: [] } as never);
  });

  it('draws the tangent lines of a filleted cube edge, and they follow that fillet', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = cube();
    const base = regenerateDocument(doc, adapter);
    const solid = base.solids[0];
    expect(tangentEdges(solid)).toHaveLength(0);

    const vertical = verticalEdges(solid);
    const picked = vertical[0];
    const pickedAt = centerOf(solid, picked.edgeName);
    const others = vertical.slice(1).map((edge) => centerOf(solid, edge.edgeName));
    const ref = edgeRef(solid, picked.edgeName);

    for (const radius of [3, 6]) {
      const next = structuredClone(doc);
      next.features.push(fillet('feat_one', `${radius}mm`, ref));
      const result = regenerateDocument(next, adapter);
      expect(result.features.at(-1)?.status).not.toBe('error');
      const lines = tangentEdges(result.solids[0]);
      expect(lines, String(radius)).toHaveLength(2);
      for (const line of lines) {
        expect(heightOf(line)).toBeGreaterThan(15);
        const mid = midpoint(line);
        const here = horizontal(mid, pickedAt);
        expect(here).toBeGreaterThan(radius - 0.35);
        expect(here).toBeLessThan(radius + 0.35);
        for (const other of others) expect(here).toBeLessThan(horizontal(mid, other));
      }
    }
  });

  it('keeps the first fillet lines when a second fillet is added', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = cube();
    const base = regenerateDocument(doc, adapter);
    const solid = base.solids[0];
    const vertical = verticalEdges(solid);
    let first = vertical[0];
    let second = vertical[1];
    let apart = 0;
    for (const edge of vertical) {
      for (const other of vertical) {
        const gap = horizontal(centerOf(solid, edge.edgeName), centerOf(solid, other.edgeName));
        if (gap > apart) {
          apart = gap;
          first = edge;
          second = other;
        }
      }
    }
    const firstAt = centerOf(solid, first.edgeName);
    const secondAt = centerOf(solid, second.edgeName);
    const docA = structuredClone(doc);
    docA.features.push(fillet('feat_a', '3mm', edgeRef(solid, first.edgeName)));
    const withA = regenerateDocument(docA, adapter);
    expect(withA.features.at(-1)?.status).not.toBe('error');
    const kept = tangentEdges(withA.solids[0]).map(midpoint);
    expect(kept).toHaveLength(2);

    let nearestName = second.edgeName;
    let nearest = Infinity;
    for (const edge of withA.solids[0].edges) {
      const centroid = withA.solids[0].nameTable.edges.get(edge.edgeName)?.signature.centroid;
      if (!centroid) continue;
      const gap = horizontal(centroid, secondAt);
      if (gap < nearest) {
        nearest = gap;
        nearestName = edge.edgeName;
      }
    }
    const refB = edgeRef(withA.solids[0], nearestName);

    for (const radius of [2, 5, 8]) {
      const next = structuredClone(docA);
      next.features.push(fillet('feat_b', `${radius}mm`, refB));
      const result = regenerateDocument(next, adapter);
      expect(result.features.find((feature) => feature.id === 'feat_a')?.status).not.toBe('error');
      expect(result.features.find((feature) => feature.id === 'feat_b')?.status).not.toBe('error');
      const lines = tangentEdges(result.solids[0]);
      expect(lines.length).toBeGreaterThanOrEqual(4);
      for (const mid of kept) {
        const still = lines.some((line) => horizontal(midpoint(line), mid) < 0.35 && Math.abs(midpoint(line)[2] - mid[2]) < 0.35);
        expect(still, `${radius}`).toBe(true);
      }
      const secondLines = lines.filter((line) => {
        const mid = midpoint(line);
        return horizontal(mid, secondAt) < radius + 0.35 && horizontal(mid, firstAt) > horizontal(mid, secondAt);
      });
      expect(secondLines.length, String(radius)).toBeGreaterThanOrEqual(2);
    }
  });
});
