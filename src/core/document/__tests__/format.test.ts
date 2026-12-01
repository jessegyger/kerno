import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../../../kernel/adapter';
import { regenerateDocument } from '../../../kernel/regen';
import { migrateDocument, parseGcad, serializeGcad } from '../format';
import { createNewDocument, DocumentModel } from '../types';

describe('document format and v1 -> v2 migration', () => {
  it('migrates a v1 sketch + extrude fixture to v2 and regenerates the same solid', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const v1Fixture = {
      formatVersion: 1,
      id: 'doc_v1_fixture',
      name: 'Legacy Part',
      units: { length: 'mm', angle: 'deg' },
      tolerances: createNewDocument('Legacy Part').tolerances,
      parameters: {
        prm_w: {
          id: 'prm_w',
          name: 'Width',
          expr: '20 mm',
          unitKind: 'length',
        },
      },
      datums: createNewDocument('Legacy Part').datums,
      features: [
        {
          id: 'feat_sk1',
          type: 'sketch',
          typeVersion: 1,
          name: 'Sketch 1',
          suppressed: false,
          params: {
            plane: 'xy',
            lines: [
              { id: 'ln_1', start: [0, 0], length: 'Width', angle: '0 deg' },
              { id: 'ln_2', start: [20, 0], length: '10 mm', angle: '90 deg' },
              { id: 'ln_3', start: [20, 10], length: '20 mm', angle: '180 deg' },
              { id: 'ln_4', start: [0, 10], length: '10 mm', angle: '270 deg' },
            ],
            circles: [{ id: 'cir_1', center: [40, 5], radius: '2 mm' }],
            arcs: [{ id: 'arc_1', start: [50, 0], end: [52, 2], mid: [51, 1.5] }],
          },
          refs: { plane: { kind: 'datum', id: 'dat_plane_xy' } },
        },
        {
          id: 'feat_ex1',
          type: 'solid.extrude',
          typeVersion: 1,
          name: 'Extrude 1',
          suppressed: false,
          params: {
            profiles: [{ sketch: 'feat_sk1', lines: ['ln_1', 'ln_2', 'ln_3', 'ln_4'] }],
            distance: '15 mm',
            distance2: '0',
            span: 'one',
            operation: 'new',
            body: 'body_main',
          },
          refs: {},
          outputs: { bodies: ['body_main'] },
        },
      ],
      rollbackIndex: null,
      bodies: {
        body_main: { id: 'body_main', name: 'Body 1', color: '#ded8ce', visible: true, opacity: 1 },
      },
      metadata: {
        createdWith: 'gcad-0.1',
        created: '2026-01-01T00:00:00.000Z',
        modified: '2026-01-01T00:00:00.000Z',
      },
    };

    const migrated = migrateDocument(v1Fixture);
    expect(migrated.formatVersion).toBe(2);
    expect(migrated.parameters.prm_w.expr).toEqual({ expr: '20 mm', unit: 'length' });

    const skParams = migrated.features[0].params as {
      lines: Array<{ length: unknown; angle: unknown }>;
      circles: Array<{ radius: unknown }>;
      arcs: Array<{ start: unknown; end: unknown; mid: unknown }>;
    };
    expect(skParams.lines[0].length).toEqual({ expr: 'Width', unit: 'length' });
    expect(skParams.lines[0].angle).toEqual({ expr: '0 deg', unit: 'angle' });
    expect(skParams.circles[0].radius).toEqual({ expr: '2 mm', unit: 'length' });
    // Arc coordinates stay raw numbers
    expect(skParams.arcs[0]).toEqual({ id: 'arc_1', start: [50, 0], end: [52, 2], mid: [51, 1.5] });

    const exParams = migrated.features[1].params as { distance: unknown; distance2: unknown };
    expect(exParams.distance).toEqual({ expr: '15 mm', unit: 'length' });
    expect(exParams.distance2).toEqual({ expr: '0', unit: 'length' });

    // Both v1 and migrated v2 regenerate the exact same solid
    const v1Regen = regenerateDocument(v1Fixture as unknown as DocumentModel, adapter);
    const v2Regen = regenerateDocument(migrated, adapter);
    expect(v1Regen.solids, v1Regen.features[1]?.statusMessage).toHaveLength(1);
    expect(v2Regen.solids, v2Regen.features[1]?.statusMessage).toHaveLength(1);
    expect(v2Regen.solids[0].faces.length).toBe(v1Regen.solids[0].faces.length);
    expect(v2Regen.solids[0].edges.length).toBe(v1Regen.solids[0].edges.length);
    const verts = (s: typeof v1Regen.solids[0]) => s.faces.reduce((sum, f) => sum + f.positions.length, 0);
    expect(verts(v2Regen.solids[0])).toBe(verts(v1Regen.solids[0]));
  });

  it('serializes canonical .gcad JSON, strips transient caches, and preserves unknown fields', () => {
    const base = createNewDocument('Canonical');
    const withUnknown = {
      ...base,
      rollbackIndex: 0,
      customExtension: { nested: [1, 2, 3], flag: true },
      solids: [{ shouldBeStripped: true }],
      previewMeshes: [{ shouldBeStripped: true }],
      camera: { pos: [1, 2, 3] },
    } as unknown as DocumentModel;

    const json = serializeGcad(withUnknown);
    // 2-space indent and sorted top-level keys (bodies comes before customExtension, formatVersion, id...)
    expect(json).toContain('\n  "bodies":');
    const bodiesIdx = json.indexOf('"bodies":');
    const customIdx = json.indexOf('"customExtension":');
    const formatIdx = json.indexOf('"formatVersion":');
    expect(bodiesIdx).toBeLessThan(customIdx);
    expect(customIdx).toBeLessThan(formatIdx);

    // Transient caches are not in the file
    expect(json).not.toContain('"solids"');
    expect(json).not.toContain('"previewMeshes"');
    expect(json).not.toContain('"camera"');

    const roundTripped = parseGcad(json) as DocumentModel & { customExtension?: unknown };
    expect(roundTripped.formatVersion).toBe(2);
    expect(roundTripped.rollbackIndex).toBe(0);
    expect(roundTripped.customExtension).toEqual({ nested: [1, 2, 3], flag: true });
  });
});
