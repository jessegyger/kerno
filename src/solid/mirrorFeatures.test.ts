import { describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './extrude';
import './mirror';
import './mirrorEval';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { globalCommandRegistry } from '../core/commands/registry';
import { computePrefixKeys } from '../core/document/recipe';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { buildDocumentBodies, regenerateDocument } from '../kernel/regen';
import { outlineProfileRef, outlineSketchFeature } from '../sketch/loops';

describe('solid.mirror feature mirror, cache stability, and disposed-handle safety', () => {
  it('mirrors a thin -0.01 mm cut feature and chains a mirror-of-mirror into all 4 quadrants', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    let doc: DocumentModel = createNewDocument('FeatureMirror');
    doc.features.push(
      outlineSketchFeature(
        'sk_box',
        [
          [
            [-20, -20],
            [20, -20],
            [20, 20],
            [-20, 20],
          ],
        ],
        'xy',
      ),
    );
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_box',
        profiles: [outlineProfileRef('sk_box', 0, 4, 'xy')],
        distance: '10 mm',
        span: 'one',
        operation: 'new',
        body: 'body_1',
      },
    });

    doc.features.push(
      outlineSketchFeature(
        'sk_groove',
        [
          [
            [6, 6],
            [10, 6],
            [10, 10],
            [6, 10],
          ],
        ],
        'xy',
      ),
    );
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_groove',
        profiles: [outlineProfileRef('sk_groove', 0, 4, 'xy')],
        distance: '0.01 mm',
        span: 'one',
        operation: 'cut',
        body: 'body_1',
      },
    });

    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.mirror',
      version: 1,
      params: {
        id: 'feat_mir1',
        type: 'features',
        features: ['feat_groove'],
        body: 'body_1',
        plane: { kind: 'datum', datum: 'yz' },
        operation: 'join',
      },
    });

    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.mirror',
      version: 1,
      params: {
        id: 'feat_mir2',
        type: 'features',
        features: ['feat_groove', 'feat_mir1'],
        body: 'body_1',
        plane: { kind: 'datum', datum: 'xz' },
        operation: 'join',
      },
    });

    const first = regenerateDocument(doc, adapter);
    expect(first.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(first.solids).toHaveLength(1);
    const grooveVol = 4 * 4 * 0.01;
    expect(first.solids[0]!.volume).toBeCloseTo(40 * 40 * 10 - 4 * grooveVol, 3);

    // Re-running with warm prefix cache should hit the tip cleanly with identical volume.
    const second = buildDocumentBodies(doc, adapter);
    expect(second.hitIndex).toBe(doc.features.length - 1);
    expect(second.bodies).toHaveLength(1);
  });

  it('keeps prefix keys stable when adding a feature-owned construction plane or toggling visibility', () => {
    const base = createNewDocument('PrefixKeys');
    base.features.push(
      outlineSketchFeature(
        'sk_0',
        [
          [
            [-10, -10],
            [10, -10],
            [10, 10],
            [-10, 10],
          ],
        ],
        'xy',
      ),
    );
    const keysBefore = computePrefixKeys(base, base.features.length);

    const withPlane: DocumentModel = {
      ...base,
      datums: {
        ...base.datums,
        dat_plane_xy: { ...base.datums.dat_plane_xy, visible: false },
        feat_plane_1: {
          id: 'feat_plane_1',
          name: 'Plane1',
          kind: 'plane',
          origin: [0, 0, 5],
          direction: [0, 0, 1],
          up: [0, 1, 0],
          builtIn: false,
          visible: true,
        },
      },
      features: [
        ...base.features,
        {
          id: 'feat_plane_1',
          type: 'construction.offsetPlane',
          typeVersion: 1,
          name: 'Plane1',
          suppressed: false,
          params: {},
          refs: {},
        },
      ],
    };
    const keysAfter = computePrefixKeys(withPlane, withPlane.features.length);
    expect(keysAfter[0]).toBe(keysBefore[0]);
  });

  it('recomputes combineBodies instead of returning a disposed cached handle', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    let doc: DocumentModel = createNewDocument('CombineDisposed');
    doc.features.push(
      outlineSketchFeature(
        'sk_a',
        [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
        ],
        'xy',
      ),
      outlineSketchFeature(
        'sk_b',
        [
          [
            [5, 0],
            [15, 0],
            [15, 10],
            [5, 10],
          ],
        ],
        'xy',
      ),
    );
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_a',
        profiles: [outlineProfileRef('sk_a', 0, 4, 'xy')],
        distance: '10 mm',
        span: 'one',
        operation: 'new',
        body: 'body_a',
      },
    });
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_b',
        profiles: [outlineProfileRef('sk_b', 0, 4, 'xy')],
        distance: '10 mm',
        span: 'one',
        operation: 'new',
        body: 'body_b',
      },
    });

    const built = buildDocumentBodies(doc, adapter, undefined, undefined, true);
    const bodyA = built.bodies.find((b) => b.bodyId === 'body_a')!;
    const bodyB = built.bodies.find((b) => b.bodyId === 'body_b')!;

    const first = adapter.combineBodies({
      operation: 'join',
      targets: [{ id: bodyA.bodyId, shape: bodyA.shape }],
      tools: [{ id: bodyB.bodyId, shape: bodyB.shape }],
    });
    expect(first).toHaveLength(1);

    // Simulate eviction/disposal of the cached surviving handle.
    (first[0]!.shape as unknown as { dispose: () => void }).dispose();

    const second = adapter.combineBodies({
      operation: 'join',
      targets: [{ id: bodyA.bodyId, shape: bodyA.shape }],
      tools: [{ id: bodyB.bodyId, shape: bodyB.shape }],
    });
    expect(second).toHaveLength(1);
    expect(() => adapter.tessellateSolid(second[0]!.id, second[0]!.shape, second[0]!.nameTable)).not.toThrow();
  });

  it('extrudes a 0.005 mm concentric arc crescent with exact volume instead of collapsing to a cylinder', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const rOut = 10;
    const rIn = 9.995;
    const diag = Math.SQRT1_2;
    let doc: DocumentModel = createNewDocument('ThinCrescentExtrude');
    doc.features.push({
      id: 'sk_crescent',
      type: 'sketch',
      typeVersion: 1,
      name: 'Sketch17',
      suppressed: false,
      params: {
        plane: 'xy',
        lines: [
          { id: 'l_left', start: [-rIn, 0], length: String(rOut - rIn) + ' mm', angle: '180 deg' },
          { id: 'l_bot', start: [0, -rOut], length: String(rOut - rIn) + ' mm', angle: '90 deg' },
        ],
        arcs: [
          { id: 'a_out', start: [-rOut, 0], end: [0, -rOut], mid: [-rOut * diag, -rOut * diag] },
          { id: 'a_in', start: [-rIn, 0], end: [0, -rIn], mid: [-rIn * diag, -rIn * diag] },
        ],
      },
      refs: {},
    });
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_crescent',
        profiles: [
          {
            sketch: 'sk_crescent',
            lines: ['l_left', 'a_out', 'l_bot', 'a_in'],
            plane: 'xy',
          },
        ],
        distance: '4.5 mm',
        span: 'one',
        operation: 'new',
        body: 'body_crescent',
      },
    });

    const result = regenerateDocument(doc, adapter);
    expect(result.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(result.solids).toHaveLength(1);
    const expected = (Math.PI / 4) * (rOut * rOut - rIn * rIn) * 4.5;
    expect(result.solids[0]!.volume).toBeCloseTo(expected, 2);
  });
});
