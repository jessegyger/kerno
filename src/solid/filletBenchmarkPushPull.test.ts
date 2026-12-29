import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import '../kernel/features';
import type { DocumentModel } from '../core/document/types';
import { createNewDocument } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { capFacePreviewDocument } from './filletPreview';
import { findFaceBinding } from './sketchFaceLink';

const FIXTURE_PATH = path.resolve(__dirname, '__fixtures__/fillet-benchmark.krno.json');

function loadFilletBenchmark(): DocumentModel {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as DocumentModel;
}

function faceCenterAndNormal(fd: { positions: Float32Array; normals: Float32Array }): {
  origin: [number, number, number];
  normal: [number, number, number];
} {
  const pos = fd.positions;
  const nrm = fd.normals;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const n = Math.max(1, pos.length / 3);
  for (let i = 0; i < pos.length; i += 3) {
    cx += pos[i];
    cy += pos[i + 1];
    cz += pos[i + 2];
    nx += nrm[i];
    ny += nrm[i + 1];
    nz += nrm[i + 2];
  }
  const nl = Math.hypot(nx, ny, nz) || 1;
  return { origin: [cx / n, cy / n, cz / n], normal: [nx / nl, ny / nl, nz / nl] };
}

function makeOffsetFeature(
  id: string,
  bodyId: string,
  face: { faceName: string; signature?: unknown },
  distanceMm: number,
  operation: 'join' | 'cut',
) {
  return {
    id,
    type: 'solid.extrude',
    name: 'Offset Face',
    suppressed: false,
    refs: {
      face: {
        kind: 'topo' as const,
        body: bodyId,
        name: face.faceName,
        signature: face.signature,
        policy: 'best' as const,
      },
    },
    params: {
      body: bodyId,
      face: { body: bodyId, face: face.faceName },
      distance: { expr: `${distanceMm} mm`, unit: 'length' },
      distance2: { expr: '0', unit: 'length' },
      operation,
      span: 'one',
      faceMode: 'offset',
    },
  };
}

describe('Push/Pull regressions (fillet-benchmark & unnamed pocket walls)', () => {
  it('binds fillet-renamed Base Flange top face to ext_base cap and keeps curved fillets unbound (bug_5a41)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = loadFilletBenchmark();
    const res = regenerateDocument(doc, adapter);
    const solid = res.solids[0]!;

    const baseTop = solid.faces.find((fd) => {
      const { origin, normal } = faceCenterAndNormal(fd);
      return Math.abs(normal[2] - 1) < 0.05 && Math.abs(origin[2] - 14) < 0.2;
    });
    expect(baseTop).toBeDefined();

    const binding = findFaceBinding(doc, {
      bodyId: solid.bodyId,
      faceName: baseTop!.faceName,
      ...faceCenterAndNormal(baseTop!),
    });
    expect(binding?.kind).toBe('cap');
    expect(binding?.featureId).toBe('ext_base');

    // Curved fillet blends must NEVER bind to an extrude cap or side wall
    const rimFillet = solid.faces.find((fd) =>
      fd.faceName.includes('blend(ext_cyl/xy.cap.end+ext_cyl/xy.side.cir_boss)'),
    );
    expect(rimFillet).toBeDefined();
    expect(
      findFaceBinding(doc, {
        bodyId: solid.bodyId,
        faceName: rimFillet!.faceName,
        ...faceCenterAndNormal(rimFillet!),
      }),
    ).toBeNull();

    // Constrained edit on ext_base (14 -> 18 mm) rebuilds cleanly with zero errors
    const edited = loadFilletBenchmark();
    edited.features.find((f) => f.id === 'ext_base')!.params.distance = { expr: '18 mm', unit: 'length' };
    const editedRes = regenerateDocument(edited, adapter);
    expect(editedRes.features.some((r) => r.status === 'error')).toBe(false);
    expect(editedRes.solids[0]!.faces.length).toBeGreaterThan(50);
  }, 60000);

  it('pulls Central Housing flush with Bearing Boss (-6 mm) and preserves Bearing Boss fillets in Constrained and New Offset modes (bug_dfef)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const baseDoc = loadFilletBenchmark();
    const baseRes = regenerateDocument(baseDoc, adapter);
    const baseSolid = baseRes.solids[0]!;
    const bossFace = baseSolid.faces.find((f) => f.faceName === 'ext_boss/xy.cap.end')!;
    expect(bossFace).toBeDefined();

    // 1. Constrained -6 mm (38 -> 32 mm): flush at z = 32, Bearing Boss fillets intact, zero errors
    const doc = loadFilletBenchmark();
    doc.features.find((f) => f.id === 'ext_boss')!.params.distance = { expr: '32 mm', unit: 'length' };
    const res = regenerateDocument(doc, adapter);
    expect(res.features.some((r) => r.status === 'error')).toBe(false);

    const solid = res.solids[0]!;
    let maxZ = -Infinity;
    for (const f of solid.faces) {
      for (let i = 2; i < f.positions.length; i += 3) {
        if (f.positions[i] > maxZ) maxZ = f.positions[i];
      }
    }
    expect(maxZ).toBeLessThan(32.1);
    expect(
      solid.faces.some((f) => f.faceName.includes('blend(ext_cyl/xy.cap.end+ext_cyl/xy.side.cir_boss)')),
    ).toBe(true);
    expect(
      solid.faces.some((f) => f.faceName.includes('blend(ext_cyl/xy.cap.end+ext_holes/xy.side.cir_bore)')),
    ).toBe(true);

    // 2. New Offset -6 mm and -7 mm: Central Housing moves to 32 / 31 mm while Bearing Boss stays at 32 mm with fillets intact
    for (const [dist, expectedBossZ] of [
      [-6, 32],
      [-7, 31],
    ] as const) {
      const offDoc = loadFilletBenchmark();
      offDoc.features.push(makeOffsetFeature(`feat_off_boss_${Math.abs(dist)}`, 'body_housing', bossFace, dist, 'cut') as any);
      const offRes = regenerateDocument(offDoc, adapter);
      const offSolid = offRes.solids[0]!;
      let cylMaxZ = -Infinity;
      let bossMaxZ = -Infinity;
      for (const f of offSolid.faces) {
        for (let i = 0; i < f.positions.length; i += 3) {
          const x = f.positions[i];
          const z = f.positions[i + 2];
          if (x > 28 && z > cylMaxZ) cylMaxZ = z;
          if (x < 12 && z > bossMaxZ) bossMaxZ = z;
        }
      }
      expect(bossMaxZ).toBeCloseTo(expectedBossZ, 1);
      expect(cylMaxZ).toBeCloseTo(32, 1);
      expect(
        offSolid.faces.some((f) => f.faceName.includes('blend(ext_cyl/xy.cap.end+ext_cyl/xy.side.cir_boss)')),
      ).toBe(true);
    }

    // 3. Constrained preview & commit at pinched intermediate distance (-4 mm -> 34 mm) must fail fast (not spin 75s)
    const previewDoc = capFacePreviewDocument(loadFilletBenchmark(), 'ext_boss', { expr: '34 mm', unit: 'length' });
    const tPrev = performance.now();
    regenerateDocument(previewDoc, adapter, undefined, { preview: true });
    const previewMs = performance.now() - tPrev;
    expect(previewMs).toBeLessThan(25000);

    const commitPinchDoc = loadFilletBenchmark();
    commitPinchDoc.features.find((f) => f.id === 'ext_boss')!.params.distance = { expr: '34 mm', unit: 'length' };
    const tCommit = performance.now();
    regenerateDocument(commitPinchDoc, adapter);
    const commitMs = performance.now() - tCommit;
    expect(commitMs).toBeLessThan(35000);
  }, 60000);

  it('pulls Bearing Boss top cleanly (+1.23 mm) and keeps mounting holes round when pulling Base Flange side (+12.85 mm) (bug_537a)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const baseDoc = loadFilletBenchmark();
    const baseRes = regenerateDocument(baseDoc, adapter);
    const solid = baseRes.solids[0]!;

    // Clip 0: pull Bearing Boss top +1.2266 mm -> cap and rim fillets both move to z = 33.23
    const cylFace = solid.faces.find((f) => f.faceName === 'ext_cyl/xy.cap.end')!;
    const docCyl = loadFilletBenchmark();
    docCyl.features.push(makeOffsetFeature('feat_offset_cyl', 'body_housing', cylFace, 1.2266, 'join') as any);
    const resCyl = regenerateDocument(docCyl, adapter);
    expect(resCyl.features.find((f) => f.id === 'feat_offset_cyl')?.status).toBe('ok');
    const movedRim = resCyl.solids[0]!.faces.find((f) =>
      f.faceName.includes('blend(ext_cyl/xy.cap.end+ext_cyl/xy.side.cir_boss)'),
    )!;
    let rimMaxZ = -Infinity;
    for (let i = 2; i < movedRim.positions.length; i += 3) {
      if (movedRim.positions[i] > rimMaxZ) rimMaxZ = movedRim.positions[i];
    }
    expect(rimMaxZ).toBeCloseTo(33.2266, 1);

    // Clip 1: pull Base Flange +X side +12.8498 mm -> right-side mounting holes stay round (8x8 mm)
    const sideFace = solid.faces.find((f) => f.faceName === 'ext_base/xy.side.posX')!;
    const docSide = loadFilletBenchmark();
    docSide.features.push(makeOffsetFeature('feat_offset_side', 'body_housing', sideFace, 12.8498, 'join') as any);
    const resSide = regenerateDocument(docSide, adapter);
    expect(resSide.features.find((f) => f.id === 'feat_offset_side')?.status).toBe('ok');
    for (const holeName of ['ext_holes/xy.side.cir_h2', 'ext_holes/xy.side.cir_h3']) {
      const hole = resSide.solids[0]!.faces.find((f) => f.faceName === holeName)!;
      expect(hole).toBeDefined();
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < hole.positions.length; i += 3) {
        if (hole.positions[i] < minX) minX = hole.positions[i];
        if (hole.positions[i] > maxX) maxX = hole.positions[i];
        if (hole.positions[i + 1] < minY) minY = hole.positions[i + 1];
        if (hole.positions[i + 1] > maxY) maxY = hole.positions[i + 1];
      }
      expect(maxX - minX).toBeCloseTo(8.0, 1);
      expect(maxY - minY).toBeCloseTo(8.0, 1);
    }
  }, 60000);

  it('binds unnamed inner cutout side walls back to the pocket cut extrude/sketch (synthetic bug_8e62)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Synthetic box (0..40, 0..40, z=-30..0) with an inner square pocket cut (10..30, 10..30, z=-15..0)
    const doc = createNewDocument('Synthetic Pocket Cutout');
    doc.bodies.b1 = { id: 'b1', name: 'Body1', color: '#8899aa', visible: true, opacity: 1 };
    doc.features = [
      {
        id: 'sk_outer',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy',
          lines: [
            { id: 'l1', start: [0, 0], length: '40 mm', angle: '0 deg' },
            { id: 'l2', start: [40, 0], length: '40 mm', angle: '90 deg' },
            { id: 'l3', start: [40, 40], length: '40 mm', angle: '180 deg' },
            { id: 'l4', start: [0, 40], length: '40 mm', angle: '270 deg' },
          ],
          constraints: {},
          dimensions: {},
        },
      },
      {
        id: 'ext_outer',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        refs: {},
        params: {
          body: 'b1',
          profiles: [{ sketch: 'sk_outer', region: 'sk_outer:loop0' }],
          distance: { expr: '-30 mm', unit: 'length' },
          distance2: { expr: '0', unit: 'length' },
          operation: 'new',
          span: 'one',
        },
      },
      {
        id: 'sk_inner',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch2',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy',
          lines: [
            { id: 'p1', start: [10, 10], length: '20 mm', angle: '0 deg' },
            { id: 'p2', start: [30, 10], length: '20 mm', angle: '90 deg' },
            { id: 'p3', start: [30, 30], length: '20 mm', angle: '180 deg' },
            { id: 'p4', start: [10, 30], length: '20 mm', angle: '270 deg' },
          ],
          constraints: {},
          dimensions: {},
        },
      },
      {
        id: 'ext_inner',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude2',
        suppressed: false,
        refs: {},
        params: {
          body: 'b1',
          profiles: [{ sketch: 'sk_inner', region: 'sk_inner:loop0' }],
          distance: { expr: '-15 mm', unit: 'length' },
          distance2: { expr: '0', unit: 'length' },
          operation: 'cut',
          span: 'one',
        },
      },
    ];

    // Pick each of the 4 inner pocket walls with an empty faceName (matching what SMLib emits)
    const innerWalls: { origin: [number, number, number]; normal: [number, number, number]; curveId: string }[] = [
      { origin: [20, 10, -7.5], normal: [0, 1, 0], curveId: 'p1' },
      { origin: [30, 20, -7.5], normal: [-1, 0, 0], curveId: 'p2' },
      { origin: [20, 30, -7.5], normal: [0, -1, 0], curveId: 'p3' },
      { origin: [10, 20, -7.5], normal: [1, 0, 0], curveId: 'p4' },
    ];
    for (const wall of innerWalls) {
      const binding = findFaceBinding(doc, {
        bodyId: 'b1',
        faceName: '',
        origin: wall.origin,
        normal: wall.normal,
      });
      expect(binding?.kind).toBe('sketch-curve');
      expect(binding?.featureId).toBe('ext_inner');
      expect(binding?.sketchId).toBe('sk_inner');
      if (binding?.kind === 'sketch-curve') {
        expect(binding.curveId).toBe(wall.curveId);
      }
    }
  });
});
