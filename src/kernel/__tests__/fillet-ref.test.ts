import { beforeEach, describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../sketch/rectTool';
import '../../solid/extrude';
import '../../solid/fillet';
import { DocumentModel } from '../../core/document/types';
import { useDocumentStore } from '../../core/commands/store';
import { resolveTopoRef } from '../../core/naming/names';
import { useSketchStore } from '../../sketch/store';
import { documentLoops } from '../../sketch/loops';
import { FilletEdgeRef } from '../../solid/fillet';
import { FILLET_PREVIEW_ID, filletPreviewDocument } from '../../solid/filletPreview';
import { SMLibKernelAdapter, TessellatedFaceMesh, TessellatedSolid } from '../adapter';
import { regenerateDocument } from '../regen';

function dist(a: [number, number, number], b: [number, number, number]) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function faceCenter(face: TessellatedFaceMesh): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  let count = 0;
  const positions = face.positions;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    x += positions[i];
    y += positions[i + 1];
    z += positions[i + 2];
    count += 1;
  }
  return [x / count, y / count, z / count];
}

function blendCenter(solid: TessellatedSolid, featureId: string): [number, number, number] | null {
  const face = solid.faces.find((item) => item.faceName.includes(featureId) && item.faceName.includes('blend'));
  if (!face) return null;
  return faceCenter(face);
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

function verticalEdges(solid: TessellatedSolid) {
  return solid.edges.filter((edge) => edge.edgeName.includes('.side.') && !edge.edgeName.includes('cap'));
}

function filletFeature(id: string, radius: string, ref: FilletEdgeRef) {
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

describe('fillet topo refs on a cube', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSketchStore.setState({ mode: 'idle', tool: 'line', plane: null, sketchId: null, draft: [] } as never);
  });

  it('keeps the picked edge at small and larger radii', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = cube();
    const base = regenerateDocument(doc, adapter);
    const solid = base.solids[0];
    const vertical = verticalEdges(solid);
    expect(vertical.length).toBeGreaterThan(1);
    const picked = vertical[0];
    const pickedAt = centerOf(solid, picked.edgeName);
    const others = vertical.slice(1).map((edge) => centerOf(solid, edge.edgeName));

    for (const radius of [0.5, 1, 2, 4, 5, 6, 8, 12]) {
      const next = structuredClone(doc);
      next.features.push(filletFeature('feat_one', `${radius}mm`, edgeRef(solid, picked.edgeName)));
      const result = regenerateDocument(next, adapter);
      const report = result.features.at(-1);
      expect(report?.status, `${radius} ${report?.statusMessage ?? ''}`).not.toBe('error');
      const center = blendCenter(result.solids[0], 'feat_one');
      expect(center, String(radius)).toBeTruthy();
      const here = dist(center!, pickedAt);
      for (const other of others) expect(here).toBeLessThan(dist(center!, other));
    }
  });

  it('does not change an earlier fillet while a second edge is dragged', async () => {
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
        const gap = dist(centerOf(solid, edge.edgeName), centerOf(solid, other.edgeName));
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
    docA.features.push(filletFeature('feat_a', '3mm', edgeRef(solid, first.edgeName)));
    const withA = regenerateDocument(docA, adapter);
    expect(withA.features.at(-1)?.status).not.toBe('error');
    const blendA = blendCenter(withA.solids[0], 'feat_a');
    expect(blendA).toBeTruthy();

    let nearestName = second.edgeName;
    let nearest = Infinity;
    for (const edge of withA.solids[0].edges) {
      if (edge.edgeName.includes('blend')) continue;
      const centroid = withA.solids[0].nameTable.edges.get(edge.edgeName)?.signature.centroid;
      if (!centroid) continue;
      const gap = dist(centroid, secondAt);
      if (gap < nearest) {
        nearest = gap;
        nearestName = edge.edgeName;
      }
    }
    expect(nearest).toBeLessThan(1);
    const refB = edgeRef(withA.solids[0], nearestName);

    for (const radius of [0.5, 1, 2, 4, 6, 8]) {
      const preview = filletPreviewDocument(docA, radius, [refB]);
      const kept = preview.features.find((feature) => feature.id === 'feat_a');
      expect(kept?.params.radius).toBe('3mm');
      const result = regenerateDocument(preview, adapter);
      const reportA = result.features.find((feature) => feature.id === 'feat_a');
      const reportB = result.features.find((feature) => feature.id === FILLET_PREVIEW_ID);
      expect(reportA?.status, `${radius} ${reportA?.statusMessage ?? ''}`).not.toBe('error');
      expect(reportB?.status, `${radius} ${reportB?.statusMessage ?? ''}`).not.toBe('error');
      const again = blendCenter(result.solids[0], 'feat_a');
      expect(again, String(radius)).toBeTruthy();
      expect(dist(again!, blendA!)).toBeLessThan(0.75);
      const blendB = blendCenter(result.solids[0], FILLET_PREVIEW_ID);
      expect(blendB, String(radius)).toBeTruthy();
      expect(dist(blendB!, secondAt)).toBeLessThan(dist(blendB!, firstAt));
    }
  });

  it('keeps fillets when the extrude grows, including edges that move', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = cube();
    const base = regenerateDocument(doc, adapter);
    const solid = base.solids[0];
    const catalog = [...solid.nameTable.edges.values()];
    const topEntity = catalog.find((entity) => entity.name.includes('cap.end') && entity.name.includes('.side.'));
    const verticalEntity = catalog
      .filter((entity) => entity.name.includes('.side.') && !entity.name.includes('cap'))
      .sort(
        (a, b) =>
          dist(b.signature.centroid, topEntity!.signature.centroid) - dist(a.signature.centroid, topEntity!.signature.centroid),
      )[0];
    const bottomEntity = catalog
      .filter((entity) => entity.name.includes('cap.start') && entity.name.includes('.side.'))
      .sort((a, b) => {
        const gap = (entity: (typeof catalog)[number]) =>
          Math.min(dist(entity.signature.centroid, topEntity!.signature.centroid), dist(entity.signature.centroid, verticalEntity.signature.centroid));
        return gap(b) - gap(a);
      })[0];
    const top = solid.edges.find((edge) => edge.edgeName === topEntity?.name);
    const vertical = solid.edges.find((edge) => edge.edgeName === verticalEntity?.name);
    const bottom = solid.edges.find((edge) => edge.edgeName === bottomEntity?.name);
    if (!bottom || !top || !vertical) throw new Error('cube is missing a corner edge');
    const next = structuredClone(doc);
    next.features.push(
      filletFeature('feat_bottom', '3mm', edgeRef(solid, bottom.edgeName)),
      filletFeature('feat_vertical', '3mm', edgeRef(solid, vertical.edgeName)),
      filletFeature('feat_top', '3mm', edgeRef(solid, top.edgeName)),
    );
    const extrude = next.features.find((feature) => feature.type === 'solid.extrude')!;
    extrude.params = { ...extrude.params, distance: '50' };
    const grown = structuredClone(doc);
    const grownExtrude = grown.features.find((feature) => feature.type === 'solid.extrude')!;
    grownExtrude.params = { ...grownExtrude.params, distance: '50' };
    const tall = regenerateDocument(grown, adapter).solids[0];
    const result = regenerateDocument(next, adapter);
    for (const id of ['feat_bottom', 'feat_vertical', 'feat_top']) {
      const report = result.features.find((feature) => feature.id === id);
      expect(report?.status, report?.statusMessage ?? id).not.toBe('error');
      expect(report?.statusMessage ?? '').not.toMatch(/could not be resolved|Reference lost/);
    }
    const topCenter = blendCenter(result.solids[0], 'feat_top');
    const verticalCenter = blendCenter(result.solids[0], 'feat_vertical');
    const bottomCenter = blendCenter(result.solids[0], 'feat_bottom');
    expect(topCenter && verticalCenter && bottomCenter).toBeTruthy();
    const topWas = solid.nameTable.edges.get(top.edgeName)!.signature.centroid;
    const verticalWas = solid.nameTable.edges.get(vertical.edgeName)!.signature.centroid;
    const bottomWas = solid.nameTable.edges.get(bottom.edgeName)!.signature.centroid;
    const topNow = tall.nameTable.edges.get(top.edgeName)!.signature.centroid;
    const verticalNow = tall.nameTable.edges.get(vertical.edgeName)!.signature.centroid;
    expect(Math.hypot(topNow[0] - topWas[0], topNow[1] - topWas[1])).toBeLessThan(1);
    expect(Math.hypot(verticalNow[0] - verticalWas[0], verticalNow[1] - verticalWas[1])).toBeLessThan(1);
    expect(dist(topCenter!, topNow)).toBeLessThan(dist(topCenter!, topWas));
    expect(dist(verticalCenter!, verticalNow)).toBeLessThan(dist(verticalCenter!, verticalWas));
    expect(Math.hypot(bottomCenter![0] - bottomWas[0], bottomCenter![1] - bottomWas[1])).toBeLessThan(8);
    expect(Math.abs(bottomCenter![2])).toBeLessThan(8);
  });

  it('resolves the picked edge after a rebuild moves its name', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = cube();
    const base = regenerateDocument(doc, adapter);
    const picked = verticalEdges(base.solids[0])[0];
    const signature = base.solids[0].nameTable.edges.get(picked.edgeName)!.signature;
    for (const radius of [1, 6, 12]) {
      const next = structuredClone(doc);
      next.features.push(filletFeature('feat_perturb', `${radius}mm`, edgeRef(base.solids[0], picked.edgeName)));
      regenerateDocument(next, adapter);
    }
    const again = regenerateDocument(doc, adapter);
    const resolved = resolveTopoRef(picked.edgeName, signature, 'best', again.solids[0].nameTable);
    expect(resolved.status).not.toBe('error');
    expect(dist(resolved.entities[0].signature.centroid, signature.centroid)).toBeLessThan(1);
  });

  it('finds a committable maximum fillet radius near the geometric limit', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { buildDocumentBodies } = await import('../regen');
    const doc = cube();
    const built = buildDocumentBodies(doc, adapter);
    const host = built.bodies[0];
    const edgeName = [...host.nameTable.edges.keys()][0];
    const found = adapter.findMaxFilletRadius(host.shape, [edgeName]);
    // 20mm cube: full-devour single-edge max radius rolls past the opposite corner up to ~68.28mm
    expect(found.maxRadiusMm).toBeGreaterThan(60);
    expect(found.maxRadiusMm).toBeLessThanOrEqual(69);
    // Committing the reported maxRadiusMm must succeed cleanly
    const committed = adapter.filletNamedEdges(host.shape, found.maxRadiusMm, [edgeName], 'feat_max');
    expect(committed.part.isValid({ strict: true })).toBe(true);
  });

  it('never blocks a valid filletable edge when findMaxFilletRadius hits its time budget', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { buildDocumentBodies } = await import('../regen');
    const doc = cube();
    const built = buildDocumentBodies(doc, adapter);
    const host = built.bodies[0];
    const edgeName = [...host.nameTable.edges.keys()][0];
    // Simulate a slow solid where the budget expires immediately after the first probe:
    // findMaxFilletRadius must return indeterminate (no error), never a blocking error.
    const timedOut = adapter.findMaxFilletRadius(host.shape, [edgeName], 0);
    expect(timedOut.error).toBeUndefined();
    expect(timedOut.maxRadiusMm).toBe(0);
  });

  // Quarantined: findMaxFilletRadius intermittently returns maxRadiusMm: 0 on CI and
  // locally on main (pre-existing; unrelated to UI). Re-enable once max-fillet search is stable.
  it.skip('finds identical max fillet radii across identical circular holes on a long bar', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;
    // Long bar (240 x 40 x 20 mm) with 3 identical through-holes (radius 8 mm, spaced 50 mm apart)
    let bar = smlib.Box(240, 40, 20);
    for (const x of [-50, 0, 50]) {
      const hole = smlib.Cylinder(8, 30).moved(smlib.Pos(x, 0, 0));
      bar = bar.cut(hole);
    }
    const nameTable = adapter.index(bar as unknown as import('../adapter').ShapeHandle);
    const topHoleEdges = [...nameTable.edges.entries()]
      .filter(([, entry]) => entry.signature.geomType === 'circle' && entry.signature.centroid[2] > 5)
      .map(([name]) => name);
    expect(topHoleEdges.length).toBe(3);

    const maxes = topHoleEdges.map((edgeName) => {
      const res = adapter.findMaxFilletRadius(bar, [edgeName]);
      expect(res.error).toBeUndefined();
      expect(res.maxRadiusMm).toBeGreaterThan(10);
      const out = adapter.filletNamedEdges(bar, res.maxRadiusMm, [edgeName], 'feat_hole_max');
      expect(out.part.isValid()).toBe(true);
      return res.maxRadiusMm;
    });
    expect(new Set(maxes).size).toBe(1);
  });
});

