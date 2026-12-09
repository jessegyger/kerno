import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { createNewDocument } from '../core/document/types';
import { globalCommandRegistry } from '../core/commands/registry';
import { topoEdgeRef } from './fillet';
import { edgeWireMidpoint } from './filletGizmo';
import '../sketch/commands';
import './extrude';
import './extrudeEval';
import './fillet';
import './filletEval';

function runCmd(doc: ReturnType<typeof createNewDocument>, type: string, params: Record<string, unknown>) {
  return globalCommandRegistry.execute(doc, { type, version: 1, params });
}

function makeBoxDoc() {
  let doc = createNewDocument('FilletModesTest');
  doc = runCmd(doc, 'sketch.create', { id: 'sk1', plane: 'xy' });
  doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk1', id: 'l1', plane: 'xy', start: [0, 0], length: '20 mm', angle: '0 deg' });
  doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk1', id: 'l2', plane: 'xy', start: [20, 0], length: '20 mm', angle: '90 deg' });
  doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk1', id: 'l3', plane: 'xy', start: [20, 20], length: '20 mm', angle: '180 deg' });
  doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk1', id: 'l4', plane: 'xy', start: [0, 20], length: '20 mm', angle: '270 deg' });
  doc = runCmd(doc, 'solid.extrude', {
    id: 'ext1',
    profiles: [{ sketch: 'sk1', lines: ['l1', 'l2', 'l3', 'l4'] }],
    distance: '20 mm',
    span: 'one',
    operation: 'new',
  });
  return doc;
}

function refForEdge(bodyId: string, edgeName: string, points: Float32Array) {
  const mid = edgeWireMidpoint(points);
  return topoEdgeRef(bodyId, edgeName, {
    entity: 'edge',
    geomType: 'line',
    frame: [mid.x, mid.y, mid.z],
    centroid: [mid.x, mid.y, mid.z],
    size: 20,
    bbox: [mid.x - 1, mid.y - 1, mid.z - 1, mid.x + 1, mid.y + 1, mid.z + 1],
    neighborNames: [],
  });
}

describe('Fillet modes and flavor toggles', () => {
  it('evaluates Chord Length, Variable Radius, G2 Profile, and Mitre Corner flavors', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const baseDoc = makeBoxDoc();
    const baseEval = regenerateDocument(baseDoc, adapter);
    expect(baseEval.solids).toHaveLength(1);
    const solid = baseEval.solids[0]!;
    const baseVol = solid.volume;
    expect(baseVol).toBeCloseTo(8000, 0);

    const topEdge = solid.edges.find((e) => Math.abs(edgeWireMidpoint(e.points).z - 20) < 0.1)!;
    expect(topEdge).toBeDefined();
    const edgeRef = refForEdge(solid.bodyId, topEdge.edgeName, topEdge.points);

    // 1. Constant radius 2 mm
    const constDoc = runCmd(baseDoc, 'solid.fillet', { radius: '2 mm', edges: [edgeRef] });
    const constVol = regenerateDocument(constDoc, adapter).solids[0]!.volume;
    expect(constVol).toBeLessThan(baseVol - 10);

    // 2. Chord Length: chord = 2*sqrt(2) mm on 90-degree edge -> exact radius = 2 mm
    const chordDoc = runCmd(baseDoc, 'solid.fillet', {
      radius: `${2 * Math.SQRT2} mm`,
      filletType: 'chordLength',
      edges: [edgeRef],
    });
    const chordVol = regenerateDocument(chordDoc, adapter).solids[0]!.volume;
    expect(chordVol).toBeCloseTo(constVol, 1);

    // 3. Variable radius: 1 mm -> 3 mm along the edge
    const varDoc = runCmd(baseDoc, 'solid.fillet', {
      radius: '1 mm',
      filletType: 'variable',
      radiusEnd: '3 mm',
      edges: [edgeRef],
    });
    const varEval = regenerateDocument(varDoc, adapter);
    expect(varEval.features.at(-1)?.status).toBe('ok');
    expect(varEval.solids[0]!.volume).toBeLessThan(baseVol - 10);

    // 4. G2 curvature-continuous blend flavor
    const g2Doc = runCmd(baseDoc, 'solid.fillet', {
      radius: '2 mm',
      continuity: 'G2',
      edges: [edgeRef],
    });
    const g2Eval = regenerateDocument(g2Doc, adapter);
    expect(g2Eval.features.at(-1)?.status).toBe('ok');
    expect(g2Eval.solids[0]!.volume).toBeLessThan(baseVol - 5);

    // 5. Mitre corner flavor on 3 edges meeting at (20, 20, 20)
    const cornerEdges = solid.edges.filter((e) => {
      const p = e.points;
      const n = p.length / 3;
      for (let i = 0; i < n; i += 1) {
        if (Math.hypot(p[i * 3] - 20, p[i * 3 + 1] - 20, p[i * 3 + 2] - 20) < 0.2) return true;
      }
      return false;
    });
    expect(cornerEdges).toHaveLength(3);
    const mitreDoc = runCmd(baseDoc, 'solid.fillet', {
      radius: '2 mm',
      cornerFlavor: 'mitre',
      edges: cornerEdges.map((e) => refForEdge(solid.bodyId, e.edgeName, e.points)),
    });
    const mitreEval = regenerateDocument(mitreDoc, adapter);
    expect(mitreEval.features.at(-1)?.status).toBe('ok');
    expect(mitreEval.solids[0]!.volume).toBeLessThan(baseVol - 30);
  });
});
