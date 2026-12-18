import { describe, expect, it } from 'vitest';
import { Circle, Plane } from '@classcad/smlibwasm';
import { clickableEdges, indexPart, SMLibKernelAdapter } from '../kernel/adapter';
import { curveSilhouette, edgeDisplayPolylines, OutlineFace } from './curveOutline';

const HOME = [1, -1, 1] as const;
/** Looks at the front fillet from the front-right and slightly below, so the blend turns away along its length. */
const ALONG = [1, -1, -0.5] as const;

function span(line: number[], axis: number) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = axis; i < line.length; i += 3) {
    min = Math.min(min, line[i]);
    max = Math.max(max, line[i]);
  }
  return max - min;
}

function lengthOf(line: number[]) {
  let total = 0;
  for (let i = 3; i + 2 < line.length; i += 3) {
    total += Math.hypot(line[i] - line[i - 3], line[i + 1] - line[i - 2], line[i + 2] - line[i - 1]);
  }
  return total;
}

function average(line: number[], axis: number) {
  let sum = 0;
  let count = 0;
  for (let i = axis; i < line.length; i += 3) {
    sum += line[i];
    count += 1;
  }
  return sum / count;
}

/** Quarter-cylinder blend, 40 long, split into short pieces along its length. */
function blendMesh(): OutlineFace {
  const radius = 12;
  const along = 8;
  const around = 6;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= along; i += 1) {
    const x = -20 + (40 * i) / along;
    for (let j = 0; j <= around; j += 1) {
      const t = (Math.PI / 2) * (j / around);
      positions.push(x, -3 - Math.sin(t) * radius, -2 + Math.cos(t) * radius);
    }
  }
  const cols = around + 1;
  for (let i = 0; i < along; i += 1) {
    for (let j = 0; j < around; j += 1) {
      const a = i * cols + j;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return { geomType: 'cylinder', positions, indices };
}

describe('curve outline edges', () => {
  it('draws the blend along its whole length, not a short line at one end', () => {
    const lines = curveSilhouette(blendMesh(), ALONG);
    const along = lines.filter((line) => span(line, 0) > 35);
    expect(along.length).toBeGreaterThan(0);
    expect(Math.max(...lines.map((line) => span(line, 0)))).toBeGreaterThan(35);
  });

  it('draws a filleted edge, its meeting lines, and the curve between them', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const made = adapter.createBox('box', 40, 30, 20);
    const edge = clickableEdges(made.part).find(({ edge: item }) => {
      const center = item.center();
      return Math.abs(center.z - 10) < 1e-3 && Math.abs(center.y + 15) < 1e-3 && Math.abs(item.length - 40) < 1e-3;
    });
    expect(edge).toBeTruthy();
    const filleted = adapter.filletNamedEdges(made.part, 12, [edge!.edgeName], 'fil');
    const solid = adapter.tessellateSolid('body', filleted.part, filleted.nameTable);
    const lines = edgeDisplayPolylines(solid, ALONG);

    const ends = lines.filter((line) => span(line, 0) < 1 && lengthOf(line) > 15);
    expect(ends.length).toBeGreaterThanOrEqual(2);

    const meeting = lines.filter((line) => span(line, 0) > 35 && (Math.abs(average(line, 2) - 10) < 0.6 || Math.abs(average(line, 1) + 15) < 0.6));
    expect(meeting.length).toBeGreaterThanOrEqual(2);

    const along = lines.filter((line) => {
      if (span(line, 0) < 30) return false;
      const onTop = Math.abs(average(line, 2) - 10) < 0.6;
      const onFront = Math.abs(average(line, 1) + 15) < 0.6;
      return !onTop && !onFront;
    });
    expect(along.length).toBeGreaterThan(0);
  });

  it('draws a circle wall along the curve, not only the rims', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const part = Circle(15).on(Plane.XY).extrude(24);
    const solid = adapter.tessellateSolid('cyl', part, indexPart(part));
    const lines = edgeDisplayPolylines(solid, HOME);
    const rims = lines.filter((line) => lengthOf(line) > 80 && span(line, 2) < 1);
    expect(rims.length).toBeGreaterThanOrEqual(2);
    const walls = lines.filter((line) => span(line, 2) > 20);
    expect(walls.length).toBeGreaterThanOrEqual(1);
    for (const wall of walls) {
      for (let i = 0; i + 2 < wall.length; i += 3) {
        const radial = Math.hypot(wall[i], wall[i + 1]);
        expect(radial).toBeGreaterThan(14);
        expect(radial).toBeLessThan(16);
      }
    }
  });

  it('draws the outline of a chamfer where it meets the flat faces', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const made = adapter.createBox('box', 40, 30, 20);
    const edge = clickableEdges(made.part).find(({ edge: item }) => {
      const center = item.center();
      return Math.abs(center.z - 10) < 1e-3 && Math.abs(center.y + 15) < 1e-3 && Math.abs(item.length - 40) < 1e-3;
    });
    const chamfered = made.part.chamfer([edge!.edge], 6);
    const solid = adapter.tessellateSolid('body', chamfered, indexPart(chamfered));
    const lines = edgeDisplayPolylines(solid, HOME);
    const top = lines.filter((line) => span(line, 0) > 35 && Math.abs(average(line, 2) - 10) < 0.6 && average(line, 1) > -14.5 && average(line, 1) < -8);
    const front = lines.filter((line) => span(line, 0) > 35 && Math.abs(average(line, 1) + 15) < 0.6 && average(line, 2) < 9 && average(line, 2) > 2);
    expect(top.length).toBeGreaterThan(0);
    expect(front.length).toBeGreaterThan(0);
  });

  it('never draws phantom silhouette lines on concave inner fillets', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const outer = adapter.createBox('outer', 40, 40, 20);
    const inner = adapter.createBox('inner', 24, 24, 20);
    const pocketed = outer.part.cut(inner.part.translate(0, 0, 5));
    const concaveEdge = clickableEdges(pocketed).find(
      ({ edge }) => edge.convexity === 'concave' && Math.abs(edge.center().x + 12) < 0.2 && Math.abs(edge.center().y + 12) < 0.2,
    );
    expect(concaveEdge).toBeDefined();
    const filleted = pocketed.fillet([concaveEdge!.edge], 4);
    const solid = adapter.tessellateSolid('pocket', filleted, indexPart(filleted));
    const concaveFilletFace = solid.faces.find((f) => f.geomType === 'cylinder');
    expect(concaveFilletFace).toBeDefined();
    for (const dir of [
      [1, -0.2, 0.4],
      [-0.2, 1, 0.4],
      [1, 1, 0.5],
      [0.7, -0.7, 0.2],
    ] as const) {
      expect(curveSilhouette(concaveFilletFace!, dir)).toEqual([]);
    }
  });

  it('produces clean unbranched silhouettes with zero crow-foot whiskers on saddle-shaped concave torus rings', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const sm = await import('@classcad/smlibwasm');
    const flange = sm.Cylinder(45.8, 24.145, { align: ['center', 'center', 'min'] });
    const topRim = flange.edges().filter((e) => Math.abs(e.center().z - 24.145) < 0.05);
    const filletedFlange = flange.fillet(topRim, 8.4342);
    const boss = sm.Cylinder(45.8 - 8.4342, 30, { align: ['center', 'center', 'min'] }).moved(sm.Pos(0, 0, 24.145));
    const part = filletedFlange.fuse(boss);
    const ring = [...part.edges()].find(
      (e) => e.geomType === 'circle' && e.convexity === 'concave' && Math.abs(e.center().z - 24.145) < 0.2,
    )!;
    const filleted = part.fillet([ring], 10.28);
    const preview = adapter.tessellateDragPreview('body_ring', filleted as never);
    const torusFaces = preview.faces.filter((f) => {
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let k = 2; k < f.positions.length; k += 3) {
        if (f.positions[k]! < minZ) minZ = f.positions[k]!;
        if (f.positions[k]! > maxZ) maxZ = f.positions[k]!;
      }
      return f.geomType !== 'plane' && f.geomType !== 'cylinder' && maxZ > 24 && minZ < 32;
    });
    expect(torusFaces.length).toBeGreaterThan(0);

    for (const ang of [0, 0.4, 1.1, 2.3]) {
      const dir: [number, number, number] = [Math.cos(ang), Math.sin(ang), 0.35];
      const cam: [number, number, number] = [Math.cos(ang) * 200, Math.sin(ang) * 200, 95];
      for (const tf of torusFaces) {
        const lines = curveSilhouette(tf, dir, cam);
        // Clean left + right silhouette curves only — never 3+ branching crow's-foot whiskers.
        expect(lines.length).toBeLessThanOrEqual(2);
      }
    }
  });
});
