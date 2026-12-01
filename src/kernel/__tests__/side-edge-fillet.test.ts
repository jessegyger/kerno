import { beforeEach, describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../sketch/rectTool';
import '../../solid/extrude';
import { useDocumentStore } from '../../core/commands/store';
import { useSketchStore } from '../../sketch/store';
import { documentLoops } from '../../sketch/loops';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';

describe('rectangle side edges', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSketchStore.setState({ mode: 'idle', tool: 'line', plane: null, sketchId: null, draft: [] } as never);
  });

  it('fillets the edge between two side faces', async () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startRectangle();
    store.addPoint([0, 0, 0]);
    store.addPoint([20, 10, 0]);
    const doc0 = useDocumentStore.getState().document;
    const loop = documentLoops(doc0)[0];
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: loop.sketchId, lines: loop.lineIds }],
        distance: '8',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude' },
    });
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = useDocumentStore.getState().document;
    const first = regenerateDocument(doc, adapter);
    const second = regenerateDocument(doc, adapter);
    const names = first.solids[0].edges.map((edge) => edge.edgeName);
    expect(names).toEqual(second.solids[0].edges.map((edge) => edge.edgeName));
    const side = first.solids[0].edges.filter((edge) => edge.edgeName.includes('.side.') && !edge.edgeName.includes('cap'));
    expect(side.length).toBeGreaterThan(0);
    for (const edge of side) {
      const signature = first.solids[0].nameTable.edges.get(edge.edgeName)?.signature;
      expect(signature, edge.edgeName).toBeTruthy();
      const next = structuredClone(doc);
      next.features.push({
        id: 'feat_try',
        type: 'solid.fillet',
        typeVersion: 1,
        name: 'Try',
        suppressed: false,
        params: { radius: '1mm' },
        refs: {
          edges: [
            {
              kind: 'topo',
              body: first.solids[0].bodyId,
              name: edge.edgeName,
              signature: signature!,
              policy: 'best',
            },
          ],
        },
      });
      const result = regenerateDocument(next, adapter);
      const report = result.features.at(-1);
      expect(report?.status, `${edge.edgeName} ${report?.statusMessage ?? ''}`).not.toBe('error');
    }
  });
});
