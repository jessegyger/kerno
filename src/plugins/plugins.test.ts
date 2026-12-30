import { describe, expect, it, beforeAll } from 'vitest';
import { createNewDocument } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import '../kernel/features';
import './command';
import { compilePluginSource } from './loader';
import { registerWorkerPluginDef, unregisterWorkerPluginDef } from './pluginEval';
import {
  NEW_PLUGIN_TEMPLATE_SOURCE,
  SAMPLE_BOX_PLUGIN_ID,
  SAMPLE_BOX_PLUGIN_SOURCE,
} from './sampleBoxPlugin';

let adapter: SMLibKernelAdapter;

beforeAll(async () => {
  adapter = new SMLibKernelAdapter();
  await adapter.init();
}, 30_000);

describe('Plugin loader & sandbox', () => {
  it('compiles export default, module.exports, and definePlugin styles', () => {
    const def1 = compilePluginSource(SAMPLE_BOX_PLUGIN_SOURCE);
    expect(def1.id).toBe(SAMPLE_BOX_PLUGIN_ID);
    expect(def1.name).toBe('Box');
    expect(def1.inputs.length).toBeGreaterThan(0);

    const def2 = compilePluginSource(`
      module.exports = {
        id: 'cjs-box',
        name: 'CJS Box',
        inputs: [{ id: 'size', label: 'Size', type: 'length', default: '10' }],
        build(inputs, api) { return api.box(inputs.size, inputs.size, inputs.size); }
      };
    `);
    expect(def2.id).toBe('cjs-box');

    const def3 = compilePluginSource(`
      definePlugin({
        id: 'def-box',
        name: 'Def Box',
        inputs: [],
        build(_inputs, api) { return api.box(10, 10, 10); }
      });
    `);
    expect(def3.id).toBe('def-box');
  });

  it('rejects external imports, invalid ids, and hides browser/network globals', () => {
    expect(() =>
      compilePluginSource(`import fs from 'fs'; export default { id: 'bad', name: 'Bad', inputs: [], build() {} };`),
    ).toThrow(/import/i);

    expect(() =>
      compilePluginSource(`export default { id: 'BAD ID!', name: 'Bad', inputs: [], build() {} };`),
    ).toThrow(/id/i);

    const spy = compilePluginSource(`
      export default {
        id: 'sandbox-check',
        name: 'Sandbox Check',
        inputs: [],
        build() {
          return {
            hasWindow: typeof window !== 'undefined',
            hasFetch: typeof fetch !== 'undefined',
            hasLocalStorage: typeof localStorage !== 'undefined',
          };
        }
      };
    `);
    const probed = spy.build({}, {} as never) as unknown as Record<string, boolean>;
    expect(probed.hasWindow).toBe(false);
    expect(probed.hasFetch).toBe(false);
    expect(probed.hasLocalStorage).toBe(false);
  });
});

describe('Declarative plugin kernel evaluation', () => {
  it('evaluates starter Plugin Box with expressions and supports undo/redo', () => {
    const doc = createNewDocument('Plugin Box Test');
    doc.parameters.prm_w = {
      id: 'prm_w',
      name: 'w',
      expr: { expr: '25 mm', unit: 'length' },
      unitKind: 'length',
    };
    useDocumentStore.getState().reset(doc);

    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Plugin Box',
        values: {
          plane: {
            kind: 'datum',
            datum: 'xy',
            origin: [0, 0, 0],
            x: [1, 0, 0],
            y: [0, 1, 0],
            normal: [0, 0, 1],
          },
          corner: { point: [0, 0, 0], uv: [0, 0] },
          length: { expr: 'w * 2', unit: 'length' },
          width: { expr: '30 mm', unit: 'length' },
          height: { expr: '20 mm', unit: 'length' },
          operation: 'new_body',
        },
      },
    });

    const builtDoc = useDocumentStore.getState().document;
    expect(builtDoc.features).toHaveLength(1);
    const res = regenerateDocument(builtDoc, adapter);
    expect(res.solids).toHaveLength(1);
    expect(res.features[0]?.status).toBe('ok');
    // 50 * 30 * 20 = 30,000 mm^3
    expect(res.solids[0]!.volume).toBeCloseTo(30_000, 0);

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
    useDocumentStore.getState().redo();
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
  });

  it('evaluates a custom user JS plugin using boolean cut (box minus cylinder)', () => {
    const customDef = compilePluginSource(NEW_PLUGIN_TEMPLATE_SOURCE);
    registerWorkerPluginDef(customDef);
    try {
      const doc = createNewDocument('Custom Plugin Test');
      useDocumentStore.getState().reset(doc);
      useDocumentStore.getState().dispatch({
        type: 'plugin.feature',
        version: 1,
        params: {
          pluginId: customDef.id,
          pluginName: customDef.name,
          values: {
            width: { expr: '40 mm', unit: 'length' },
            height: { expr: '20 mm', unit: 'length' },
            holeDia: { expr: '10 mm', unit: 'length' },
          },
        },
      });
      const res = regenerateDocument(useDocumentStore.getState().document, adapter);
      expect(res.solids).toHaveLength(1);
      expect(res.features[0]?.status).toBe('ok');
      const expectedVol = 40 * 40 * 20 - Math.PI * 5 * 5 * 20;
      expect(res.solids[0]!.volume).toBeCloseTo(expectedVol, 0);
    } finally {
      unregisterWorkerPluginDef(customDef.id);
    }
  });

  it('gracefully warns without crashing when a .krno references an uninstalled plugin', () => {
    const doc = createNewDocument('Missing Plugin Test');
    useDocumentStore.getState().reset(doc);
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Plugin Box',
        values: {
          plane: {
            kind: 'datum',
            datum: 'xy',
            origin: [0, 0, 0],
            x: [1, 0, 0],
            y: [0, 1, 0],
            normal: [0, 0, 1],
          },
          corner: { point: [0, 0, 0], uv: [0, 0] },
          length: { expr: '20 mm', unit: 'length' },
          width: { expr: '20 mm', unit: 'length' },
          height: { expr: '20 mm', unit: 'length' },
          operation: 'new_body',
        },
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: 'uninstalled-gear-plugin',
        pluginName: 'Spur Gear',
        values: { teeth: 16 },
      },
    });

    const res = regenerateDocument(useDocumentStore.getState().document, adapter);
    // Earlier body stays intact; missing plugin produces a clear warning instead of crashing.
    expect(res.solids).toHaveLength(1);
    expect(res.solids[0]!.volume).toBeCloseTo(8_000, 0);
    expect(res.features[1]?.status).toBe('warning');
    expect(res.features[1]?.statusMessage).toContain('Spur Gear');
  });

  it('cuts cleanly through a coplanar bottom face with zero bottom sliver', () => {
    const doc = createNewDocument('Coplanar Box Cut Test');
    useDocumentStore.getState().reset(doc);
    const xyPlane = {
      kind: 'datum',
      datum: 'xy',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    };
    // Box 1: [0..40, 0..40, 0..40]
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Plugin Box',
        values: {
          plane: xyPlane,
          corner: { point: [0, 0, 0], uv: [0, 0] },
          length: { expr: '40 mm', unit: 'length' },
          width: { expr: '40 mm', unit: 'length' },
          height: { expr: '40 mm', unit: 'length' },
          operation: 'new_body',
        },
      },
    });
    // Box 2 (Cut) on the SAME XY plane: [-10..25, -10..30, 0..30]
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Plugin Box',
        values: {
          plane: xyPlane,
          corner: { point: [-10, -10, 0], uv: [-10, -10] },
          length: { expr: '35 mm', unit: 'length' },
          width: { expr: '40 mm', unit: 'length' },
          height: { expr: '30 mm', unit: 'length' },
          operation: 'cut',
        },
      },
    });

    const res = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(res.solids).toHaveLength(1);
    expect(res.features[1]?.status).toBe('ok');
    // Expected volume: 40*40*40 - 25*30*30 = 64000 - 22500 = 41500 mm^3
    expect(res.solids[0]!.volume).toBeCloseTo(41_500, 0);
    // Check bottom (z=0) face area: must be L-shaped = 40*40 - 25*30 = 850 mm^2 (NOT 1600 mm^2 with a bottom sliver!)
    let bottomArea = 0;
    for (const face of res.solids[0]!.faces) {
      const p = face.positions;
      const idx = face.indices;
      let isBottom = p.length > 0;
      for (let i = 2; i < p.length; i += 3) {
        if (Math.abs(p[i]!) > 0.05) {
          isBottom = false;
          break;
        }
      }
      if (!isBottom) continue;
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const i0 = idx[t]! * 3, i1 = idx[t + 1]! * 3, i2 = idx[t + 2]! * 3;
        const e1x = p[i1]! - p[i0]!, e1y = p[i1 + 1]! - p[i0 + 1]!, e1z = p[i1 + 2]! - p[i0 + 2]!;
        const e2x = p[i2]! - p[i0]!, e2y = p[i2 + 1]! - p[i0 + 1]!, e2z = p[i2 + 2]! - p[i0 + 2]!;
        bottomArea += 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
      }
    }
    expect(bottomArea).toBeCloseTo(850, 0);
  });

  it('keeps off-center corner exact when placing a Plugin Box on a solid face (no origin jump)', () => {
    const doc = createNewDocument('Face Placement No Jump Test');
    useDocumentStore.getState().reset(doc);
    const xyPlane = {
      kind: 'datum',
      datum: 'xy',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    };
    // Host Box: [0..100, 0..100, 0..40] (top face centroid is [50, 50, 40])
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Plugin Box',
        values: {
          plane: xyPlane,
          corner: { point: [0, 0, 0], uv: [0, 0] },
          length: { expr: '100 mm', unit: 'length' },
          width: { expr: '100 mm', unit: 'length' },
          height: { expr: '40 mm', unit: 'length' },
          operation: 'new_body',
        },
      },
    });
    const hostRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    const hostSolid = hostRegen.solids[0]!;
    const topFace = hostSolid.faces.find((f) => {
      for (let i = 2; i < f.positions.length; i += 3) {
        if (Math.abs(f.positions[i]! - 40) > 0.05) return false;
      }
      return f.positions.length > 0;
    })!;
    expect(topFace).toBeDefined();

    // Place Plugin Box on the top face at corner [0, 0, 40], even though plane.origin was picked at [10, 10, 40]
    // (different from top face centroid [50, 50, 40]!).
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Plugin Box',
        values: {
          plane: {
            kind: 'face',
            body: hostSolid.bodyId,
            faceName: topFace.faceName,
            origin: [10, 10, 40],
            x: [1, 0, 0],
            y: [0, 1, 0],
            normal: [0, 0, 1],
          },
          corner: { point: [0, 0, 40], uv: [-10, -10] },
          length: { expr: '30 mm', unit: 'length' },
          width: { expr: '30 mm', unit: 'length' },
          height: { expr: '20 mm', unit: 'length' },
          operation: 'new_body',
        },
        faceRefs: {
          plane: {
            kind: 'topo',
            body: hostSolid.bodyId,
            name: topFace.faceName,
            policy: 'best',
          },
        },
      },
    });

    const res = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(res.solids).toHaveLength(2);
    const placed = res.solids[1]!;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const f of placed.faces) {
      for (let i = 0; i + 2 < f.positions.length; i += 3) {
        minX = Math.min(minX, f.positions[i]!);
        maxX = Math.max(maxX, f.positions[i]!);
        minY = Math.min(minY, f.positions[i + 1]!);
        maxY = Math.max(maxY, f.positions[i + 1]!);
        minZ = Math.min(minZ, f.positions[i + 2]!);
        maxZ = Math.max(maxZ, f.positions[i + 2]!);
      }
    }
    // Must stay at [0..30, 0..30, 40..60] — NOT jumped to [40..70, 40..70, 40..60]!
    expect(minX).toBeCloseTo(0, 2);
    expect(maxX).toBeCloseTo(30, 2);
    expect(minY).toBeCloseTo(0, 2);
    expect(maxY).toBeCloseTo(30, 2);
    expect(minZ).toBeCloseTo(40, 2);
    expect(maxZ).toBeCloseTo(60, 2);
  });

  it('joins an L-block and a snapped Plugin Box with non-round dimensions into a seamless 6-face cube', () => {
    const doc = createNewDocument('Seamless L-Block Join Test');
    useDocumentStore.getState().reset(doc);
    const xyPlane = {
      kind: 'datum',
      datum: 'xy',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    };
    const totalX = 81.7080413;
    const totalY = 62.9764321;
    const cutX = 50.1234567;
    const cutZ = 25;
    // 1. Start with full cube [0..totalX, 0..totalY, 0..40]
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Plugin Box',
        values: {
          plane: xyPlane,
          corner: { point: [0, 0, 0], uv: [0, 0] },
          length: { expr: `${totalX} mm`, unit: 'length' },
          width: { expr: `${totalY} mm`, unit: 'length' },
          height: { expr: '40 mm', unit: 'length' },
          operation: 'new_body',
        },
      },
    });
    // 2. Cut out upper-left step to make an L-block: [0..cutX, 0..totalY, cutZ..40]
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Plugin Box',
        values: {
          plane: { ...xyPlane, origin: [0, 0, cutZ] },
          corner: { point: [0, 0, cutZ], uv: [0, 0] },
          length: { expr: `${cutX} mm`, unit: 'length' },
          width: { expr: `${totalY} mm`, unit: 'length' },
          height: { expr: `${40 - cutZ} mm`, unit: 'length' },
          operation: 'cut',
        },
      },
    });
    // 3. Fill the L-block back in with a snapped Join box placed on the host body's step face using 1e-7 precision!
    const hostBodyId = `body_${useDocumentStore.getState().document.features[0]!.id}`;
    const exactL = Math.round(cutX * 1e7) / 1e7;
    const exactW = Math.round(totalY * 1e7) / 1e7;
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Plugin Box',
        values: {
          plane: { ...xyPlane, kind: 'face', body: hostBodyId, origin: [0, 0, cutZ] },
          corner: { point: [0, 0, cutZ], uv: [0, 0] },
          length: { expr: `${exactL} mm`, unit: 'length' },
          width: { expr: `${exactW} mm`, unit: 'length' },
          height: { expr: `${40 - cutZ} mm`, unit: 'length' },
          operation: 'join',
        },
      },
    });

    const res = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(res.solids).toHaveLength(1);
    expect(res.features[2]?.status).toBe('ok');
    expect(res.solids[0]!.volume).toBeCloseTo(totalX * totalY * 40, 0);
    // All coplanar faces must merge cleanly into a 6-face cube (zero inner seam faces!).
    expect(res.solids[0]!.faces.length).toBe(6);
  });

  it('fills a notched solid with a Float32-snapped Box Join cleanly with zero fuse error or split front face', () => {
    const doc = createNewDocument('Float32 Snapped Notch Fill');
    useDocumentStore.getState().reset(doc);
    const xyPlane = {
      kind: 'datum',
      datum: 'xy',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    };
    const x0 = -40.211935;
    const x1 = 62.972347;
    const y0 = -45.623833;
    const y1 = 21.251177;
    const totalH = 82.6385;
    const cutW = 23.3925113;
    const cutH = 56;
    const stepZ = totalH - cutH;

    // 1. Host block with non-round sketch coordinates
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Box',
        values: {
          plane: xyPlane,
          corner: { point: [x0, y0, 0], uv: [x0, y0] },
          length: { expr: `${x1 - x0} mm`, unit: 'length' },
          width: { expr: `${y1 - y0} mm`, unit: 'length' },
          height: { expr: `${totalH} mm`, unit: 'length' },
          operation: 'new_body',
        },
      },
    });
    // 2. Cut right-side notch
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Box',
        values: {
          plane: { ...xyPlane, origin: [x1, y1, totalH], x: [0, -1, 0], y: [1, 0, 0] },
          corner: { point: [Math.fround(x1), Math.fround(y1), Math.fround(totalH)], uv: [0, 0] },
          length: { expr: `${y1 - y0} mm`, unit: 'length' },
          width: { expr: `${-cutW} mm`, unit: 'length' },
          height: { expr: `${-cutH} mm`, unit: 'length' },
          operation: 'cut',
        },
      },
    });
    // 3. Fill the notch back in with a Float32-snapped corner & height (including a +1.84 µm
    // hairline air gap on X from Float32 quantization, simulating a real viewport snap!)
    const hostBodyId = `body_${useDocumentStore.getState().document.features[0]!.id}`;
    const snapX = Math.fround(x1 - cutW) + 0.00184;
    const snapW = Math.round((Math.fround(x1) - snapX) * 1e7) / 1e7;
    const snapY = Math.fround(y0);
    const snapZ = Math.fround(stepZ);
    const snapH = Math.round((Math.fround(totalH) - snapZ) * 1e7) / 1e7;
    useDocumentStore.getState().dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        pluginId: SAMPLE_BOX_PLUGIN_ID,
        pluginName: 'Box',
        values: {
          plane: {
            ...xyPlane,
            kind: 'face',
            body: hostBodyId,
            origin: [snapX, snapY, snapZ],
            x: [0, -1, 0],
            y: [1, 0, 0],
          },
          corner: { point: [snapX, snapY, snapZ], uv: [0, 0] },
          length: { expr: `${-(y1 - y0)} mm`, unit: 'length' },
          width: { expr: `${snapW} mm`, unit: 'length' },
          height: { expr: `${snapH} mm`, unit: 'length' },
          operation: 'join',
        },
      },
    });

    const res = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(res.error).toBeUndefined();
    expect(res.features[2]?.status).toBe('ok');
    expect(res.solids).toHaveLength(1);
    expect(res.solids[0]!.faces.length).toBe(6);
  });
});
