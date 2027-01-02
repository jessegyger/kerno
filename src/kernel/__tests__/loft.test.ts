/**
 * Loft regression suite: every in-app loft design regenerates in the real kernel,
 * produces a valid solid, and names its faces by how they were made.
 */
import { describe, expect, it, beforeAll } from 'vitest';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';
import { parseGcad } from '../../core/document/format';
import { LOFT_TESTS, buildLoftTestDocument, loadLoftTestJson } from '../../testFixtures/loftTestDesigns';
import type { DocumentModel } from '../../core/document/types';
import { globalCommandRegistry } from '../../core/commands/registry';
import { documentLoops, interiorPoint } from '../../sketch/loops';
import { loftParts } from '../loft';

let adapter: SMLibKernelAdapter;

beforeAll(async () => {
  adapter = new SMLibKernelAdapter();
  await adapter.init();
});

function loftReport(doc: DocumentModel) {
  const res = regenerateDocument(doc, adapter);
  const loft = doc.features.find((f) => f.type === 'solid.loft');
  const report = res.features.find((f) => f.id === loft?.id);
  return { res, report };
}

function edit(doc: DocumentModel, params: Record<string, unknown>): DocumentModel {
  const loft = doc.features.find((f) => f.type === 'solid.loft')!;
  return globalCommandRegistry.execute(doc, {
    type: 'feature.update',
    version: 1,
    params: { id: loft.id, params: { ...loft.params, ...params } },
  });
}

describe('loft designs regenerate in the kernel', () => {
  for (const meta of LOFT_TESTS) {
    it(meta.id, () => {
      const doc = buildLoftTestDocument(meta.id);
      const { res, report } = loftReport(doc);
      expect(report?.status, `${meta.id}: ${report?.statusMessage ?? ''}`).toBe('ok');
      expect(res.solids.length).toBeGreaterThan(0);
      for (const solid of res.solids) expect(solid.volume).toBeGreaterThan(1);
      if (meta.expectFaces !== undefined) {
        const body = res.solids.find((s) => s.faces.some((f) => f.faceName.startsWith('feat_loft/')));
        expect(body?.faces.length).toBe(meta.expectFaces);
      }
    }, 30000);
  }

  it('the .gcad round trip regenerates the same, and step mode stops before the loft', async () => {
    for (const meta of LOFT_TESTS) {
      const doc = parseGcad(await loadLoftTestJson(meta.id));
      expect(loftReport(doc).report?.status, meta.id).toBe('ok');
      const stepped = parseGcad(await loadLoftTestJson(meta.id, true));
      const at = stepped.features.findIndex((f) => f.type === 'solid.loft');
      expect(stepped.rollbackIndex).toBe(at);
    }
  }, 60000);
});

describe('loft geometry and naming', () => {
  it('names caps and sides by how they were made (TNP §6.3)', () => {
    const doc = buildLoftTestDocument('loft-square-circle');
    const { res } = loftReport(doc);
    const names = res.solids[0].faces.map((f) => f.faceName);
    expect(names).toContain('feat_loft/cap.start');
    expect(names).toContain('feat_loft/cap.end');
    const sides = names.filter((n) => n.startsWith('feat_loft/side('));
    expect(sides).toHaveLength(4);
    // Each side is named by the square's sketch line it starts on, not by a kernel index.
    const sketch = doc.features.find((f) => f.id === 'sk_square')!;
    const lineIds = (sketch.params.lines as { id: string }[]).map((l) => l.id);
    for (const side of sides) {
      expect(lineIds.some((id) => side === `feat_loft/side(${id})`), side).toBe(true);
    }
  });

  it('keeps names when a profile is resized upstream', () => {
    const doc = buildLoftTestDocument('loft-square-circle');
    const before = loftReport(doc).res.solids[0].faces.map((f) => f.faceName).sort();
    const circleSketch = doc.features.find((f) => f.id === 'sk_circle')!;
    const circles = circleSketch.params.circles as { id: string; radius: unknown }[];
    const bigger: DocumentModel = {
      ...doc,
      features: doc.features.map((f) =>
        f.id === 'sk_circle'
          ? { ...f, params: { ...f.params, circles: circles.map((c) => ({ ...c, radius: { expr: '16', unit: 'length' } })) } }
          : f,
      ),
    };
    const after = loftReport(bigger);
    expect(after.report?.status).toBe('ok');
    expect(after.res.solids[0].faces.map((f) => f.faceName).sort()).toEqual(before);
    expect(after.res.solids[0].volume).toBeGreaterThan(loftReport(doc).res.solids[0].volume);
  });

  it('direction ends change the shape but not the topology', () => {
    const free = edit(buildLoftTestDocument('loft-direction'), { start: 'free', end: 'free' });
    const dir = buildLoftTestDocument('loft-direction');
    const a = loftReport(free).res.solids[0];
    const b = loftReport(dir).res.solids[0];
    expect(a.faces.length).toBe(b.faces.length);
    expect(Math.abs(a.volume - b.volume)).toBeGreaterThan(1);
  });

  it('a ruled loft has one side face per span', () => {
    const smooth = loftReport(edit(buildLoftTestDocument('loft-ruled'), { transition: 'smooth' })).res.solids[0];
    const ruled = loftReport(buildLoftTestDocument('loft-ruled')).res.solids[0];
    expect(smooth.faces.length).toBe(6);
    expect(ruled.faces.length).toBe(10);
  });

  it('reversing the profile order still builds (sections are turned to face along the loft)', () => {
    const doc = buildLoftTestDocument('loft-vase');
    const loft = doc.features.find((f) => f.type === 'solid.loft')!;
    const reversed = edit(doc, { sections: [...(loft.params.sections as unknown[])].reverse() });
    const a = loftReport(doc).res.solids[0].volume;
    const b = loftReport(reversed);
    expect(b.report?.status).toBe('ok');
    expect(b.res.solids[0].volume).toBeCloseTo(a, 0);
  });

  it('tangent from a body face joins into that body', () => {
    const { res } = loftReport(buildLoftTestDocument('loft-tangent-can'));
    expect(res.solids).toHaveLength(1);
    expect(res.solids[0].bodyId).toBe('body_can');
    const can = Math.PI * 15 * 15 * 30;
    expect(res.solids[0].volume).toBeGreaterThan(can + 100);
  });

  it('a cut removes material from the block', () => {
    const { res } = loftReport(buildLoftTestDocument('loft-cut'));
    expect(res.solids).toHaveLength(1);
    expect(res.solids[0].volume).toBeLessThan(60 * 60 * 40 - 1000);
  });

  it('a hollow loft keeps its hole all the way through', () => {
    const { res } = loftReport(buildLoftTestDocument('loft-hollow'));
    const outerOnly = loftReport(
      (() => {
        const doc = buildLoftTestDocument('loft-square-circle');
        return doc;
      })(),
    ).res.solids[0];
    expect(res.solids[0].faces.length).toBeGreaterThan(outerOnly.faces.length);
  });
});

describe('loft does not twist', () => {
  type K = typeof import('@classcad/smlibwasm');
  let k: K;
  beforeAll(async () => {
    k = await import('@classcad/smlibwasm');
  });
  const plane = (z: number, rotDeg = 0) => {
    const a = (rotDeg * Math.PI) / 180;
    return new k.Plane([0, 0, z], [Math.cos(a), Math.sin(a), 0], [0, 0, 1]);
  };
  const section = (sketch: import('@classcad/smlibwasm').Sketch, label = 'p') => ({ sketch, label });
  const opts = { start: 'free', end: 'free', closed: false, ruled: false } as const;
  /** Angles (deg, 0..360) of the solid's vertices at height z, seen from the Z axis. */
  const anglesAt = (part: import('@classcad/smlibwasm').Part, z: number) =>
    [...part.vertices()]
      .map((v) => v.center())
      .filter((p) => Math.abs(p.z - z) < 1e-6)
      .map((p) => ((Math.atan2(p.y, p.x) * 180) / Math.PI + 360) % 360)
      .sort((a, b) => a - b);

  it('square → circle: the circle is split straight above the square corners (the first menu design)', () => {
    const part = loftParts(k, [section(k.Rectangle(40, 40).on(plane(0))), section(k.Circle(12).on(plane(50)))], opts);
    const top = anglesAt(part, 50);
    expect(top).toHaveLength(4);
    [45, 135, 225, 315].forEach((want, i) => expect(top[i]).toBeCloseTo(want, 3));
    // The twisted kernel default loses volume; straight sides keep it.
    expect(part.volume).toBeGreaterThan(48000);
  });

  it('the menu design builds the untwisted solid end to end', () => {
    const { res } = loftReport(buildLoftTestDocument('loft-square-circle'));
    expect(res.solids[0].volume).toBeGreaterThan(48000);
  });

  it('a square turned 30° keeps its corners: the circle follows them', () => {
    const part = loftParts(k, [section(k.Rectangle(40, 40).on(plane(0, 30))), section(k.Circle(12).on(plane(50)))], opts);
    const top = anglesAt(part, 50);
    [75, 165, 255, 345].forEach((want, i) => expect(top[i]).toBeCloseTo(want, 3));
  });

  it('circle first, square last: same straight result', () => {
    const part = loftParts(k, [section(k.Circle(12).on(plane(0))), section(k.Rectangle(40, 40).on(plane(50)))], opts);
    [45, 135, 225, 315].forEach((want, i) => expect(anglesAt(part, 0)[i]).toBeCloseTo(want, 3));
  });

  it('square → square turned 90°: starts at the corner that lines up, so no quarter-turn twist', () => {
    const a = loftParts(k, [section(k.Rectangle(40, 40).on(plane(0))), section(k.Rectangle(20, 20).on(plane(50, 90)))], opts);
    // Untwisted: a straight frustum, volume h/3 (A1 + A2 + sqrt(A1 A2)).
    const frustum = (50 / 3) * (1600 + 400 + Math.sqrt(1600 * 400));
    expect(a.volume).toBeCloseTo(frustum, 0);
  });

  it('hexagon → circle → hexagon (three profiles) splits the circle at the hexagon corners', () => {
    const hex = (z: number, r: number) => k.RegularPolygon(r, 6).on(plane(z));
    const part = loftParts(k, [section(hex(0, 20)), section(k.Circle(10).on(plane(30))), section(hex(60, 20))], opts);
    const bottom = anglesAt(part, 0);
    // Where each corner seam crosses the middle profile, it is still at its corner's angle.
    const seams = [...part.edges()].filter((e) => Math.abs(e.start.z - e.end.z) > 59);
    expect(seams).toHaveLength(6);
    const mid = seams
      .map((edge) => {
        const pts = Array.from({ length: 401 }, (_, i) => edge.pointAt(i / 400));
        const p = pts.reduce((a, b) => (Math.abs(b.z - 30) < Math.abs(a.z - 30) ? b : a));
        return ((Math.atan2(p.y, p.x) * 180) / Math.PI + 360) % 360;
      })
      .sort((a, b) => a - b);
    mid.forEach((angle, i) => expect(angle).toBeCloseTo(bottom[i], 1));
    // The kernel's own matching twists this one badly and loses about 45% of the volume.
    expect(part.volume).toBeGreaterThan(28000);
  });

  it('per-profile twistDeg rotates the circle split points by the exact angle', () => {
    const part = loftParts(
      k,
      [
        section(k.Rectangle(40, 40).on(plane(0))),
        { ...section(k.Circle(12).on(plane(50))), twistDeg: 30 },
      ],
      opts,
    );
    const top = anglesAt(part, 50);
    expect(top).toHaveLength(4);
    [75, 165, 255, 345].forEach((want, i) => expect(top[i]).toBeCloseTo(want, 3));
  });

  it('per-profile twist in a solid.loft command twists the evaluated solid', () => {
    const base = buildLoftTestDocument('loft-square-circle');
    const straight = loftReport(base).res.solids[0].volume;
    const loft = base.features.find((f) => f.type === 'solid.loft')!;
    const sections = loft.params.sections as Record<string, unknown>[];
    const twistedDoc = edit(base, {
      sections: [sections[0], { ...sections[1], twist: '45 deg' }],
    });
    const twisted = loftReport(twistedDoc);
    expect(twisted.report?.status).toBe('ok');
    expect(twisted.res.solids[0].volume).toBeLessThan(straight - 3000);
  });

  it('connects different-aspect-ratio rectangles corner-to-corner with 6 clean faces (no corner slivers)', () => {
    const part = loftParts(
      k,
      [
        section(k.Rectangle(60, 20).on(plane(0))),
        section(k.Rectangle(20, 20).on(plane(30))),
      ],
      opts,
    );
    // 2 caps + 4 flat trapezoidal side faces = exactly 6 faces (never split into 10 faces with corner slivers)
    expect([...part.faces()]).toHaveLength(6);
    expect(part.volume).toBeGreaterThan(20000);
  });
});

describe('loft refuses what it cannot do, with a sentence', () => {
  it('tangent on a face that borders several faces is refused, not faked', () => {
    // A block's top face borders four walls; the kernel can continue only one face.
    let doc = buildLoftTestDocument('loft-cut');
    const loft = doc.features.find((f) => f.type === 'solid.loft')!;
    const sections = loft.params.sections as unknown[];
    doc = edit(doc, {
      operation: 'join',
      start: 'tangent',
      sections: [
        { kind: 'face', body: 'body_block', face: 'feat_block/xy.cap.end', origin: [0, 0, 40], normal: [0, 0, 1] },
        sections[1],
      ],
    });
    const { report } = loftReport(doc);
    expect(report?.status).toBe('error');
    expect(report?.statusMessage).toMatch(/one adjacent face/i);
  });

  it('profiles with different hole counts are refused', () => {
    const doc = buildLoftTestDocument('loft-hollow');
    const loft = doc.features.find((f) => f.type === 'solid.loft')!;
    const sections = loft.params.sections as Record<string, unknown>[];
    // Keep the hollow first profile; swap the second for the solid disc inside sk_b.
    const disc = documentLoops(doc, true).find((l) => l.sketchId === 'sk_b' && l.holes.length === 0)!;
    const { report } = loftReport(
      edit(doc, { sections: [sections[0], { ...sections[1], lines: disc.lineIds, at: interiorPoint(disc) }] }),
    );
    expect(report?.status).toBe('error');
    expect(report?.statusMessage).toMatch(/same number of holes/i);
  });
});
