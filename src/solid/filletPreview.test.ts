import { describe, expect, it } from 'vitest';
import { createNewDocument } from '../core/document/types';
import { topoEdgeRef } from './fillet';
import { applyFilletPreviewResult, commitRegenState, FACE_PULL_PREVIEW_ID, FILLET_PREVIEW_ID, filletPreviewDocument, screenSolids, sketchFacePreviewDocument } from './filletPreview';

describe('fillet preview', () => {
  it('drops kernel status so a baked failure is not part of the preview', () => {
    const doc = createNewDocument('Preview');
    doc.features = [
      {
        id: 'feat_box',
        type: 'solid.box',
        typeVersion: 1,
        name: 'Box',
        suppressed: false,
        status: 'error',
        statusMessage: 'Skipped because an earlier feature failed.',
        params: { width: '10mm' },
        refs: {},
      },
    ];
    const edge = topoEdgeRef('body_main', 'E{a | b}', {
      entity: 'edge',
      geomType: 'line',
      frame: [1, 2, 3],
      centroid: [1, 2, 3],
      size: 10,
      bbox: [0, 0, 0, 2, 4, 6],
      neighborNames: [],
    });
    const preview = filletPreviewDocument(doc, 2, [edge]);
    expect(preview.features[0].status).toBeUndefined();
    expect(preview.features[0].statusMessage).toBeUndefined();
    expect(preview.features[0].params).toEqual({ width: '10mm' });
    expect(preview.features[1].id).toBe(FILLET_PREVIEW_ID);
    expect(preview.features[1].params).toEqual({ radius: '2mm' });
    expect(preview.features[1].refs.edges).toEqual([edge]);
  });

  it('slices features to rollbackIndex when previewing an edited earlier fillet', () => {
    const doc = createNewDocument('RollbackPreview');
    doc.features = [
      { id: 'feat_box', type: 'solid.box', typeVersion: 1, name: 'Box', suppressed: false, params: {}, refs: {} },
      { id: 'feat_f1', type: 'solid.fillet', typeVersion: 1, name: 'Fillet 1', suppressed: false, params: {}, refs: {} },
      { id: 'feat_f2', type: 'solid.fillet', typeVersion: 1, name: 'Fillet 2', suppressed: false, params: {}, refs: {} },
    ];
    doc.rollbackIndex = 1;
    const edge = topoEdgeRef('body_main', 'E{a | b}', {
      entity: 'edge',
      geomType: 'line',
      frame: [1, 2, 3],
      centroid: [1, 2, 3],
      size: 10,
      bbox: [0, 0, 0, 2, 4, 6],
      neighborNames: [],
    });
    const preview = filletPreviewDocument(doc, 3, [edge]);
    expect(preview.rollbackIndex).toBeNull();
    expect(preview.features.map((f) => f.id)).toEqual(['feat_box', FILLET_PREVIEW_ID]);
  });

  it('shows the sharp solid when the preview fillet fails, and ignores an earlier failure', () => {
    const failed = applyFilletPreviewResult(
      [
        { id: 'feat_box', status: 'error', statusMessage: 'Skipped because an earlier feature failed.' },
        { id: FILLET_PREVIEW_ID, status: 'error', statusMessage: 'Reference lost: entity edge_0. Pick again.' },
      ],
      [{ bodyId: 'sharp' }],
      undefined,
    );
    expect(failed.solids).toEqual([{ bodyId: 'sharp' }]);
    expect(failed.error).toMatch(/pick again/i);
    expect(failed.error).not.toMatch(/Skipped because/);

    const ran = applyFilletPreviewResult(
      [
        { id: 'feat_bad', status: 'error', statusMessage: 'Reference lost: entity edge_0. Pick again.' },
        { id: FILLET_PREVIEW_ID, status: 'ok' },
      ],
      [{ bodyId: 'rounded' }],
      undefined,
    );
    expect(ran.solids).toEqual([{ bodyId: 'rounded' }]);
    expect(ran.error).toBeNull();
  });

  it('keeps the committed fillet on screen with no frame of the sharp solid', () => {
    const sharp = [{ bodyId: 'sharp' }];
    const preview = [{ bodyId: 'preview-fillet' }];
    const committed = [{ bodyId: 'committed-fillet' }];

    expect(screenSolids(preview, sharp)).toBe(preview);

    const landed = commitRegenState(committed, preview, false);
    expect(landed.previewSolids).toBeNull();
    expect(screenSolids(landed.previewSolids, landed.solids)).toEqual(committed);
  });

  it('builds a parametric sketch face preview document with FACE_PULL_PREVIEW_ID marker', () => {
    const doc = createNewDocument('SketchFacePreview');
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch 1',
        suppressed: false,
        status: 'error',
        statusMessage: 'Old error',
        params: { plane: 'xy', lines: [{ id: 'l1' }] },
        refs: {},
      },
      {
        id: 'ext1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude 1',
        suppressed: false,
        params: { distance: '50mm' },
        refs: {},
      },
    ];
    const preview = sketchFacePreviewDocument(doc, 'sk1', { lines: [{ id: 'l1', moved: true }] });
    expect(preview.features[0].status).toBeUndefined();
    expect(preview.features[0].params).toEqual({ plane: 'xy', lines: [{ id: 'l1', moved: true }] });
    expect(preview.features[2].id).toBe(FACE_PULL_PREVIEW_ID);

    const res = applyFilletPreviewResult(
      [
        { id: 'sk1', status: 'ok' },
        { id: 'ext1', status: 'ok' },
        { id: FACE_PULL_PREVIEW_ID, status: 'ok' },
      ],
      [{ bodyId: 'updated_body' }],
      undefined,
    );
    expect(res.solids).toEqual([{ bodyId: 'updated_body' }]);
    expect(res.error).toBeNull();
  });
});