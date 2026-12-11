import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../sketch/sketchEval';
import './extrudeTool';
import './extrudeEval';
import './move';
import './moveEval';
import './chamfer';
import './chamferEval';
import './combine';
import './combineEval';
import { useDocumentStore } from '../core/commands/store';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { computeFacePinchLimit } from './facePinchLimit';

function addConstrainedRect(sketch: string, halfX: number, halfY: number): string[] {
  const { dispatch } = useDocumentStore.getState();
  const pts: [number, number][] = [
    [-halfX, -halfY],
    [halfX, -halfY],
    [halfX, halfY],
    [-halfX, halfY],
  ];
  const lineIds: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch,
        plane: 'xy',
        start: a,
        length: `${Math.hypot(dx, dy)} mm`,
        angle: `${(Math.atan2(dy, dx) * 180) / Math.PI} deg`,
      },
      meta: { source: 'test' },
    });
    const sk = useDocumentStore.getState().document.features.find((f) => f.id === sketch)!;
    const lines = (sk.params.lines as Array<{ id: string }>) ?? [];
    lineIds.push(lines[lines.length - 1]!.id);
  }
  return lineIds;
}

describe('computeFacePinchLimit', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
  });

  it('finds the exact pinch-out depth for a tapered Combine cutout floor and returns null for non-converging faces', async () => {
    const { dispatch } = useDocumentStore.getState();
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Base block: 40x40x30 (XY in [-20, 20], Z in [0, 30])
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_base', plane: 'xy' }, meta: { source: 'test' } });
    const baseLines = addConstrainedRect('sk_base', 20, 20);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'sk_base', lines: baseLines }], distance: '30', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });
    const body1Id = String(useDocumentStore.getState().document.features[1].params.body);

    // Spike: 10x10x16, chamfer 3mm on two opposing bottom edges -> bottom floor width = 10 - 2*3 = 4mm,
    // so 45-deg chamfer walls converge to a sharp V-edge at exact depth -2.0mm below the floor!
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_spike', plane: 'xy' }, meta: { source: 'test' } });
    const spikeLines = addConstrainedRect('sk_spike', 5, 5);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'sk_spike', lines: spikeLines }], distance: '16', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });
    const body2Id = String(useDocumentStore.getState().document.features[3].params.body);

    dispatch({
      type: 'solid.move',
      version: 1,
      params: { body: body2Id, tx: '0', ty: '25', tz: '15', rx: '90 deg', ry: '0', rz: '0', pivot: [0, 0, 8] },
      meta: { source: 'test' },
    });
    const regen2 = await regenerateDocument(useDocumentStore.getState().document, adapter);
    const spikeSolid = regen2.solids.find((s) => s.bodyId === body2Id)!;

    let minY = Infinity;
    for (const e of spikeSolid.edges) {
      for (let i = 1; i < e.points.length; i += 3) {
        if (e.points[i] < minY) minY = e.points[i];
      }
    }
    const bottomZEdges = spikeSolid.edges.filter((e) => {
      if (e.points.length < 6) return false;
      const y0 = e.points[1];
      const y1 = e.points[e.points.length - 2];
      const x0 = e.points[0];
      const x1 = e.points[e.points.length - 3];
      const z0 = e.points[2];
      const z1 = e.points[e.points.length - 1];
      return Math.abs(y0 - minY) < 0.1 && Math.abs(y1 - minY) < 0.1 && Math.abs(x1 - x0) < 0.1 && Math.abs(z1 - z0) > 1;
    });
    expect(bottomZEdges.length).toBe(2);

    dispatch({
      type: 'solid.chamfer',
      version: 1,
      params: {
        mode: 'equal',
        distance1: '3',
        edges: bottomZEdges.map((e) => ({
          kind: 'topo' as const,
          body: body2Id,
          name: e.edgeName,
          signature: {
            entity: 'edge' as const,
            geomType: 'line' as const,
            frame: [0, 0, 0],
            centroid: [0, 0, 0] as [number, number, number],
            size: 10,
            bbox: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number],
            neighborNames: [],
          },
          policy: 'best' as const,
        })),
      },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'solid.move',
      version: 1,
      params: { body: body2Id, tx: '0', ty: '-12', tz: '0', rx: '0', ry: '0', rz: '0', pivot: [0, 20, 15] },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'solid.combine',
      version: 1,
      params: { operation: 'cut', targetBodies: [body1Id], toolBodies: [body2Id], keepTools: true },
      meta: { source: 'test' },
    });

    const regen = await regenerateDocument(useDocumentStore.getState().document, adapter);
    const body1 = regen.solids.find((s) => s.bodyId === body1Id)!;

    // Cutout bottom floor (+Y normal, located inside Y < 19.5)
    const floorFace = body1.faces.find(
      (f) =>
        f.geomType === 'plane' &&
        f.signature &&
        f.signature.frame[4] > 0.99 &&
        f.signature.centroid[1] < 19.5,
    )!;
    expect(floorFace).toBeTruthy();

    // Dragging floor DOWN (-1) pinches at exact -2.0mm (4mm floor width between two 45° walls)
    const downLimit = computeFacePinchLimit(body1, { faceName: floorFace.faceName }, -1);
    expect(downLimit).not.toBeNull();
    expect(downLimit!).toBeCloseTo(-2.0, 2);

    // Dragging floor UP (+1) diverges -> null
    expect(computeFacePinchLimit(body1, { faceName: floorFace.faceName }, 1)).toBeNull();

    // Angled 3mm 45° chamfer wall: pushing inward (-1) shrinks the chamfer cleanly to a sharp 90°
    // corner at exact distance -3 / sqrt(2) ≈ -2.1213mm; pulling outward (+1) diverges -> null.
    const angledWall = body1.faces.find(
      (f) => f.geomType === 'plane' && f.signature && Math.abs(f.signature.frame[3]) > 0.5 && f.signature.frame[4] > 0.5,
    )!;
    expect(angledWall).toBeTruthy();
    const chamferZero = computeFacePinchLimit(body1, { faceName: angledWall.faceName }, -1);
    expect(chamferZero).not.toBeNull();
    expect(chamferZero!).toBeCloseTo(-3 / Math.SQRT2, 2);
    expect(computeFacePinchLimit(body1, { faceName: angledWall.faceName }, 1)).toBeNull();

    // Outer orthogonal face -> null both ways
    const frontCap = body1.faces.find(
      (f) => f.geomType === 'plane' && f.signature && f.signature.frame[5] > 0.99,
    )!;
    expect(frontCap).toBeTruthy();
    expect(computeFacePinchLimit(body1, { faceName: frontCap.faceName }, 1)).toBeNull();
    expect(computeFacePinchLimit(body1, { faceName: frontCap.faceName }, -1)).toBeNull();
  });

  it('finds the exact apex distance for a tapered (drafted) extrude cap face', async () => {
    const { dispatch } = useDocumentStore.getState();
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // 20x20 square extruded 5mm with -45 deg inward taper -> top is 10x10, apex is 5mm further up!
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_frustum', plane: 'xy' }, meta: { source: 'test' } });
    const lines = addConstrainedRect('sk_frustum', 10, 10);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk_frustum', lines }],
        distance: '5',
        taper: '-45 deg',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });

    const regen = await regenerateDocument(useDocumentStore.getState().document, adapter);
    const frustum = regen.solids[0]!;
    const topCap = frustum.faces.find(
      (f) => f.geomType === 'plane' && f.signature && f.signature.frame[5] > 0.99,
    )!;
    expect(topCap).toBeTruthy();

    const upLimit = computeFacePinchLimit(frustum, { faceName: topCap.faceName }, 1);
    expect(upLimit).not.toBeNull();
    expect(upLimit!).toBeCloseTo(5.0, 2);

    // Going downward diverges -> null
    expect(computeFacePinchLimit(frustum, { faceName: topCap.faceName }, -1)).toBeNull();
  });
});
