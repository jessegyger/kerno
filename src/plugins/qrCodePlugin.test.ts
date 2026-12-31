import { beforeAll, describe, expect, it } from 'vitest';
import type { ManifoldToplevel } from 'manifold-3d';
import '../core/commands/coreCommands';
import './command';
import './pluginEval';
import './registry';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import { parameterContext } from '../core/expressions/parameters';
import { applyMeshFeaturesToSolids, ensureManifold } from '../kernel/meshBoolean';
import { SMLibKernelAdapter, type TessellatedSolid } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { BUILTIN_QR_CODE_PLUGIN_ID, BUILTIN_QR_CODE_PLUGIN_SOURCE } from './builtins/qrCodePlugin';
import { tryBuildFastPluginPreview } from './fastPreview';
import { compilePluginSource, defaultPluginInputValues } from './loader';
import { encodeQrMatrix, traceQrIslands } from './qrEncode';

let M: ManifoldToplevel;

beforeAll(async () => {
  M = await ensureManifold();
}, 30_000);

describe('Apache-2.0 QR encoder & island tracer', () => {
  it('encodes standard ISO-18004 QR matrices with finder patterns and fixed dark module', () => {
    const short = encodeQrMatrix('https://mycad.space', { ecLevel: 'M' });
    expect(short.version).toBeGreaterThanOrEqual(2);
    expect(short.size).toBe(short.version * 4 + 17);
    expect(short.modules.length).toBe(short.size);
    // Top-left finder center (3,3) is dark, separator at (7,0) is light, fixed dark module at (8, size - 8)
    expect(short.modules[3]![3]).toBe(true);
    expect(short.modules[0]![7]).toBe(false);
    expect(short.modules[short.size - 8]![8]).toBe(true);

    const long = encodeQrMatrix('WIFI:T:WPA;S:KernoWorkshop5G;P:SuperSecretMakerPassword2026;;', { ecLevel: 'H' });
    expect(long.version).toBeGreaterThan(short.version);
    expect(long.size).toBe(long.version * 4 + 17);
  });

  it('merges connected QR modules into clean orthogonal islands and splits checkerboard saddles', () => {
    const qr = encodeQrMatrix('https://mycad.space', { ecLevel: 'M' });
    let darkCells = 0;
    for (const row of qr.modules) {
      for (const cell of row) if (cell) darkCells += 1;
    }
    const islands = traceQrIslands(qr.modules, 1.5);
    expect(islands.length).toBeGreaterThan(5);
    expect(islands.length).toBeLessThan(darkCells / 3);

    // Checkerboard 2x2 diagonal touch should produce 2 strictly disjoint islands
    const checker = traceQrIslands(
      [
        [true, false],
        [false, true],
      ],
      2,
    );
    expect(checker.length).toBe(2);
    expect(checker[0]!.outer.length).toBe(4);
    expect(checker[1]!.outer.length).toBe(4);
  });
});

describe('Built-in QR Code plugin (Mesh Mode, multi-color Appearances, heights & borders)', () => {
  const def = compilePluginSource(BUILTIN_QR_CODE_PLUGIN_SOURCE);
  const xyPlane = {
    kind: 'datum',
    datum: 'xy',
    origin: [0, 0, 0],
    x: [1, 0, 0],
    y: [0, 1, 0],
    normal: [0, 0, 1],
  };
  const originPt = { point: [0, 0, 0], uv: [0, 0] };

  it('compiles with meshMode="default" and builds 2-color or 3-color fast preview scenes', () => {
    expect(def.id).toBe(BUILTIN_QR_CODE_PLUGIN_ID);
    expect(def.meshMode).toBe('default');

    const doc = createNewDocument('QR Preview Test');
    const baseVals = {
      ...defaultPluginInputValues(def),
      plane: xyPlane,
      center: originPt,
      text: 'https://mycad.space',
      size: '40',
      baseHeight: '1.2',
      qrHeight: '0.6',
      border: true,
      borderWidth: '1.6',
      borderHeight: '0.6',
      qrColor: '#18181b',
      baseColor: '#f5f5f5',
      borderColor: '#18181b',
    };

    // Matching QR & Border color -> 2 bodies (QR Base + QR Pattern)
    const scene2 = tryBuildFastPluginPreview(def, baseVals, doc);
    expect(scene2).not.toBeNull();
    expect(scene2?.bodyAppearances?.map((a) => [a.id, a.color])).toEqual([
      ['base', '#f5f5f5'],
      ['qr', '#18181b'],
    ]);

    // Distinct Border color -> 3 bodies (QR Base + QR Pattern + QR Border)
    const scene3 = tryBuildFastPluginPreview(def, { ...baseVals, borderColor: '#dc2626' }, doc);
    expect(scene3?.bodyAppearances?.map((a) => [a.id, a.color])).toEqual([
      ['base', '#f5f5f5'],
      ['qr', '#18181b'],
      ['border', '#dc2626'],
    ]);

    // Flush Inlay & Engraved modes both preview cleanly
    expect(tryBuildFastPluginPreview(def, { ...baseVals, style: 'flush' }, doc)).not.toBeNull();
    expect(tryBuildFastPluginPreview(def, { ...baseVals, style: 'engraved' }, doc)).not.toBeNull();
    expect(tryBuildFastPluginPreview(def, { ...baseVals, includeBase: false }, doc)).not.toBeNull();
  });

  it('evaluates Mesh-Mode QR Code via manifold-3d into real colored solids with exact layer Z heights', () => {
    const store = useDocumentStore.getState();
    store.reset(createNewDocument('QR Mesh Eval Test'));
    const featId = 'feat_qr_mesh_test';

    store.dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        id: featId,
        pluginId: BUILTIN_QR_CODE_PLUGIN_ID,
        pluginName: 'QR Code',
        renderMode: 'mesh',
        values: {
          plane: xyPlane,
          center: originPt,
          text: 'https://mycad.space',
          ecLevel: 'M',
          size: { expr: '36', unit: 'length' },
          includeBase: true,
          style: 'raised',
          baseHeight: { expr: '1.2', unit: 'length' },
          qrHeight: { expr: '0.6', unit: 'length' },
          quietZone: { expr: '2.4', unit: 'length' },
          cornerRadius: { expr: '2', unit: 'length' },
          border: true,
          borderWidth: { expr: '1.6', unit: 'length' },
          borderHeight: { expr: '1.0', unit: 'length' },
          qrColor: '#2563eb',
          baseColor: '#f5f5f5',
          borderColor: '#dc2626',
        },
        bodyAppearances: [
          { bodyId: `body_${featId}_base`, name: 'QR Base', color: '#f5f5f5', material: '3d-printed' },
          { bodyId: `body_${featId}_qr`, name: 'QR Pattern', color: '#2563eb', material: '3d-printed' },
          { bodyId: `body_${featId}_border`, name: 'QR Border', color: '#dc2626', material: '3d-printed' },
        ],
      },
    });

    const doc = useDocumentStore.getState().document;
    // Appearances are attached directly to doc.bodies for Viewport & Multi-Color 3MF
    expect(doc.bodies[`body_${featId}_base`]?.appearance?.color).toBe('#f5f5f5');
    expect(doc.bodies[`body_${featId}_qr`]?.appearance?.color).toBe('#2563eb');
    expect(doc.bodies[`body_${featId}_border`]?.appearance?.color).toBe('#dc2626');

    const solids: TessellatedSolid[] = [];
    const reports = [{ id: featId, status: 'ok' as const, faceNames: [], edgeNames: [], bodyIds: [] }];
    applyMeshFeaturesToSolids(M, doc, doc.features.length, parameterContext(doc), solids, reports);

    expect(solids.length).toBe(3);
    const zRange = (bodyId: string) => {
      const s = solids.find((item) => item.bodyId === bodyId)!;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const f of s.faces) {
        for (let i = 2; i < f.positions.length; i += 3) {
          const z = f.positions[i]!;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
      }
      return [minZ, maxZ] as const;
    };

    const [bMin, bMax] = zRange(`body_${featId}_base`);
    const [qMin, qMax] = zRange(`body_${featId}_qr`);
    const [rMin, rMax] = zRange(`body_${featId}_border`);
    expect(bMin).toBeCloseTo(0, 3);
    expect(bMax).toBeCloseTo(1.2, 3);
    expect(qMin).toBeCloseTo(1.2, 3);
    expect(qMax).toBeCloseTo(1.8, 3);
    expect(rMin).toBeCloseTo(1.2, 3);
    expect(rMax).toBeCloseTo(2.2, 3);
  });

  it('evaluates QR Code in B-Rep mode via api.extrudeRegions with zero disjoint fuse errors', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const store = useDocumentStore.getState();
    store.reset(createNewDocument('QR BRep Eval Test'));
    const featId = 'feat_qr_brep_test';
    store.dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        id: featId,
        pluginId: BUILTIN_QR_CODE_PLUGIN_ID,
        pluginName: 'QR Code',
        values: {
          plane: xyPlane,
          center: originPt,
          text: 'KERNO',
          ecLevel: 'L',
          size: { expr: '30', unit: 'length' },
          includeBase: true,
          style: 'raised',
          baseHeight: { expr: '1.2', unit: 'length' },
          qrHeight: { expr: '0.6', unit: 'length' },
          quietZone: { expr: '2.0', unit: 'length' },
          cornerRadius: { expr: '0', unit: 'length' },
          border: true,
          borderWidth: { expr: '1.6', unit: 'length' },
          borderHeight: { expr: '0.6', unit: 'length' },
          qrColor: '#18181b',
          baseColor: '#f5f5f5',
          borderColor: '#18181b',
          operation: 'new_body',
        },
      },
    });
    const doc = useDocumentStore.getState().document;
    const out = regenerateDocument(doc, adapter);
    expect(out.features[0]?.status).toBe('ok');
    expect(out.solids.some((s) => s.bodyId === `body_${featId}_base`)).toBe(true);
    const qrLumps = out.solids.filter(
      (s) => s.bodyId === `body_${featId}_qr` || s.bodyId.startsWith(`body_${featId}_qr#`),
    );
    expect(qrLumps.length).toBeGreaterThan(5);
  }, 30_000);
});
