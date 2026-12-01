import { describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { simplifySvgDocument } from '../core/io/svgImport';
import { documentLoops } from './loops';
import { readSketch } from './model';
import { useAssetPlaceStore } from './assetPlaceSession';
import './commands';

describe('SVG & Image Asset Placement', () => {
  it('writes real deletable SketchLines via sketch.addPolylines that form closed extrudable loops', () => {
    let doc = createNewDocument('svg-place-test');
    doc = globalCommandRegistry.execute(doc, {
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_1',
        name: 'Sketch 1',
        plane: 'xy',
      },
    });

    doc = globalCommandRegistry.execute(doc, {
      type: 'sketch.addPolylines',
      version: 1,
      params: {
        sketch: 'sk_1',
        plane: 'xy',
        polylines: [
          {
            closed: true,
            points: [
              [0, 0],
              [20, 0],
              [20, 10],
              [0, 10],
            ],
          },
        ],
      },
    });

    const feat = doc.features.find((f) => f.id === 'sk_1')!;
    const sk = readSketch(feat)!;
    expect(sk.lines).toHaveLength(4);

    // Closed square -> 1 closed extrudable loop
    const loopsBefore = documentLoops(doc).filter((l) => l.sketchId === 'sk_1');
    expect(loopsBefore).toHaveLength(1);
    expect(loopsBefore[0].uv.length).toBeGreaterThanOrEqual(4);

    // Delete 1 line cleanly before extruding -> loop opens
    const firstLineId = sk.lines[0].id;
    doc = globalCommandRegistry.execute(doc, {
      type: 'sketch.removeLines',
      version: 1,
      params: {
        sketch: 'sk_1',
        lines: [firstLineId],
      },
    });
    const skAfter = readSketch(doc.features.find((f) => f.id === 'sk_1')!)!;
    expect(skAfter.lines).toHaveLength(3);
    const loopsAfter = documentLoops(doc).filter((l) => l.sketchId === 'sk_1');
    expect(loopsAfter).toHaveLength(0);
  });

  it('adds, updates, and deletes persistent SketchImageCanvas underlays', () => {
    let doc = createNewDocument('canvas-test');
    doc = globalCommandRegistry.execute(doc, {
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk_img',
        name: 'Sketch 1',
        plane: 'xy',
      },
    });

    doc = globalCommandRegistry.execute(doc, {
      type: 'sketch.addCanvas',
      version: 1,
      params: {
        sketch: 'sk_img',
        canvas: {
          id: 'cnv_1',
          name: 'Ref Image',
          dataUrl: 'data:image/png;base64,AAAA',
          pixelWidth: 200,
          pixelHeight: 100,
          center: [10, 5],
          widthMm: 40,
          heightMm: 20,
          angleDeg: 0,
          opacity: 0.65,
        },
      },
    });

    expect(readSketch(doc.features.find((f) => f.id === 'sk_img')!)!.canvases).toHaveLength(1);

    doc = globalCommandRegistry.execute(doc, {
      type: 'sketch.updateCanvas',
      version: 1,
      params: {
        sketch: 'sk_img',
        canvasId: 'cnv_1',
        patch: { widthMm: 60, angleDeg: 15, opacity: 0.8 },
      },
    });

    const updated = readSketch(doc.features.find((f) => f.id === 'sk_img')!)!.canvases![0];
    expect(updated.widthMm).toBe(60);
    expect(updated.angleDeg).toBe(15);
    expect(updated.opacity).toBe(0.8);

    doc = globalCommandRegistry.execute(doc, {
      type: 'sketch.deleteCanvas',
      version: 1,
      params: {
        sketch: 'sk_img',
        canvasId: 'cnv_1',
      },
    });
    expect(readSketch(doc.features.find((f) => f.id === 'sk_img')!)!.canvases).toHaveLength(0);
  });

  it('supports stretch, Reset Aspect Ratio, and commits SVG lines via useAssetPlaceStore', () => {
    useDocumentStore.getState().reset(createNewDocument('place-session'));
    const svg = `<svg viewBox="0 0 40 20" width="40mm" height="20mm">
      <rect x="0" y="0" width="40" height="20" />
    </svg>`;
    const svgResult = simplifySvgDocument(svg, { detail: 100 });

    const store = useAssetPlaceStore.getState();
    store.startFromPending({
      kind: 'svg',
      name: 'BoxLogo',
      filename: 'box.svg',
      svgText: svg,
      svgResult,
    });
    store.lockTargetPlane({ plane: 'xy', center: [5, 10] });

    // Stretch width without keeping aspect ratio
    useAssetPlaceStore.getState().setBoxLive({ widthMm: 80, heightMm: 10 });
    expect(useAssetPlaceStore.getState().widthMm).toBe(80);
    expect(useAssetPlaceStore.getState().heightMm).toBe(10);

    // Reset Aspect Ratio restores natural 2:1 ratio (80mm wide -> 40mm tall)
    useAssetPlaceStore.getState().resetAspectRatio();
    expect(useAssetPlaceStore.getState().heightMm).toBeCloseTo(40, 2);

    // Commit writes editable SketchLines centered around [5, 10]
    useAssetPlaceStore.getState().commit();
    const doc = useDocumentStore.getState().document;
    const skFeat = doc.features.find((f) => f.type === 'sketch');
    expect(skFeat).toBeDefined();
    const sk = readSketch(skFeat!)!;
    expect(sk.lines).toHaveLength(4);
    expect(documentLoops(doc).filter((l) => l.sketchId === skFeat!.id)).toHaveLength(1);

    useAssetPlaceStore.getState().close();
  });

  it('records and restores undo/redo steps for scale, stretch, move, rotate, and Reset Aspect Ratio', () => {
    useDocumentStore.getState().reset(createNewDocument('undo-session'));
    const svg = `<svg viewBox="0 0 40 20" width="40mm" height="20mm">
      <rect x="0" y="0" width="40" height="20" />
    </svg>`;
    const svgResult = simplifySvgDocument(svg, { detail: 100 });

    const s0 = useAssetPlaceStore.getState();
    s0.startFromPending({
      kind: 'svg',
      name: 'UndoBox',
      filename: 'box.svg',
      svgText: svg,
      svgResult,
    });
    s0.lockTargetPlane({ plane: 'xy', center: [0, 0] });
    expect(useAssetPlaceStore.getState().canUndo).toBe(false);

    // Step 1: simulated drag stretch
    const snapBeforeStretch = useAssetPlaceStore.getState().captureSnapshot();
    useAssetPlaceStore.getState().setBoxLive({ widthMm: 80, heightMm: 10 });
    useAssetPlaceStore.getState().pushUndoSnapshot(snapBeforeStretch);
    expect(useAssetPlaceStore.getState().canUndo).toBe(true);

    // Step 2: Reset Aspect Ratio
    useAssetPlaceStore.getState().resetAspectRatio();
    expect(useAssetPlaceStore.getState().heightMm).toBeCloseTo(40, 2);

    // Step 3: move & rotate
    const snapBeforeMove = useAssetPlaceStore.getState().captureSnapshot();
    useAssetPlaceStore.getState().setBoxLive({ center: [15, -5], angleDeg: 30 });
    useAssetPlaceStore.getState().pushUndoSnapshot(snapBeforeMove);

    // Undo move & rotate -> back to 80x40 at [0,0], angle 0
    useAssetPlaceStore.getState().undo();
    let cur = useAssetPlaceStore.getState();
    expect(cur.center).toEqual([0, 0]);
    expect(cur.angleDeg).toBe(0);
    expect(cur.heightMm).toBeCloseTo(40, 2);
    expect(cur.canRedo).toBe(true);

    // Undo Reset Aspect Ratio -> back to stretched 80x10
    useAssetPlaceStore.getState().undo();
    cur = useAssetPlaceStore.getState();
    expect(cur.widthMm).toBe(80);
    expect(cur.heightMm).toBe(10);

    // Undo stretch -> back to initial 40x20
    useAssetPlaceStore.getState().undo();
    cur = useAssetPlaceStore.getState();
    expect(cur.widthMm).toBeCloseTo(40, 2);
    expect(cur.heightMm).toBeCloseTo(20, 2);
    expect(cur.canUndo).toBe(false);

    // Redo brings back 80x10
    useAssetPlaceStore.getState().redo();
    cur = useAssetPlaceStore.getState();
    expect(cur.widthMm).toBe(80);
    expect(cur.heightMm).toBe(10);

    useAssetPlaceStore.getState().close();
  });

  it('hides origin planes when solids exist and reopens placed SVG groups after line edits', () => {
    const docWithBody = createNewDocument('has-body');
    docWithBody.bodies.b1 = { id: 'b1', name: 'Box', color: '#ccc', visible: true, opacity: 1 };
    useDocumentStore.getState().reset(docWithBody);

    const svg = `<svg viewBox="0 0 40 20" width="40mm" height="20mm">
      <rect x="0" y="0" width="40" height="20" />
    </svg>`;
    const svgResult = simplifySvgDocument(svg, { detail: 100 });

    const store = useAssetPlaceStore.getState();
    store.startFromPending({
      kind: 'svg',
      name: 'PlateLogo',
      filename: 'plate.svg',
      svgText: svg,
      svgResult,
    });
    expect(useAssetPlaceStore.getState().step).toBe('pick-plane');
    expect(useAssetPlaceStore.getState().showOrigin).toBe(false);

    store.lockTargetPlane({ plane: 'xy', center: [0, 0] });
    useAssetPlaceStore.getState().commit();

    let doc = useDocumentStore.getState().document;
    const skFeat = doc.features.find((f) => f.type === 'sketch')!;
    const sk1 = readSketch(skFeat)!;
    expect(sk1.svgs).toHaveLength(1);
    const grp = sk1.svgs![0]!;
    expect(grp.lineIds).toHaveLength(4);

    // Delete 1 line of the placed SVG in the sketch
    useDocumentStore.getState().dispatch({
      type: 'sketch.removeLines',
      version: 1,
      params: { sketch: sk1.id, lines: [grp.lineIds[0]!] },
    });

    // Reopen SVG placement box -> preserves only the 3 surviving lines, scales them 2x
    useAssetPlaceStore.getState().editExistingSvgGroup(sk1.id, grp);
    const reopening = useAssetPlaceStore.getState();
    expect(reopening.active).toBe(true);
    expect(reopening.editingGroupId).toBe(grp.id);
    expect(reopening.svgPaths).toHaveLength(3);

    reopening.setBoxLive({ widthMm: 80, heightMm: 40, center: [10, 10] });
    useAssetPlaceStore.getState().commit();

    doc = useDocumentStore.getState().document;
    const sk2 = readSketch(doc.features.find((f) => f.id === sk1.id)!)!;
    expect(sk2.lines).toHaveLength(3);
    expect(sk2.svgs![0]!.widthMm).toBe(80);
    expect(sk2.svgs![0]!.lineIds).toHaveLength(3);

    // Unlink converts cleanly to plain independent lines
    useDocumentStore.getState().dispatch({
      type: 'sketch.unlinkSvgGroup',
      version: 1,
      params: { sketch: sk1.id, groupId: grp.id },
    });
    const sk3 = readSketch(useDocumentStore.getState().document.features.find((f) => f.id === sk1.id)!)!;
    expect(sk3.svgs).toHaveLength(0);
    expect(sk3.lines).toHaveLength(3);

    useAssetPlaceStore.getState().close();
  });

  it('resets a stretched/edited SVG group back to its original lines and natural aspect, and deletes it cleanly', () => {
    useDocumentStore.getState().reset(createNewDocument('svg-reset-delete-test'));
    const svg = `<svg viewBox="0 0 40 20" width="40mm" height="20mm">
      <rect x="0" y="0" width="40" height="20" />
    </svg>`;
    const svgResult = simplifySvgDocument(svg, { detail: 100 });

    const store = useAssetPlaceStore.getState();
    store.startFromPending({
      kind: 'svg',
      assetId: 'ast_logo',
      name: 'ResettableLogo',
      filename: 'logo.svg',
      svgText: svg,
      svgResult,
    });
    store.lockTargetPlane({ plane: 'xy', center: [5, -5] });
    // Non-uniformly stretch & rotate before committing
    useAssetPlaceStore.getState().setBoxLive({ widthMm: 60, heightMm: 60, angleDeg: 35 });
    useAssetPlaceStore.getState().commit();

    let doc = useDocumentStore.getState().document;
    const sk1 = readSketch(doc.features.find((f) => f.type === 'sketch')!)!;
    expect(sk1.svgs).toHaveLength(1);
    const grp = sk1.svgs![0]!;
    expect(grp.assetId).toBe('ast_logo');
    expect(grp.initialPolylines).toHaveLength(1);
    expect(grp.lineIds).toHaveLength(4);

    // Delete 2 lines in the sketch
    useDocumentStore.getState().dispatch({
      type: 'sketch.removeLines',
      version: 1,
      params: { sketch: sk1.id, lines: [grp.lineIds[0]!, grp.lineIds[1]!] },
    });
    const skAfterDel = readSketch(useDocumentStore.getState().document.features.find((f) => f.id === sk1.id)!)!;
    expect(skAfterDel.lines).toHaveLength(2);

    // Reset restores all 4 original lines at natural 2:1 aspect (60 x 30 mm) and 0 deg angle
    useDocumentStore.getState().dispatch({
      type: 'sketch.resetSvgGroup',
      version: 1,
      params: { sketch: sk1.id, groupId: grp.id },
    });
    const skReset = readSketch(useDocumentStore.getState().document.features.find((f) => f.id === sk1.id)!)!;
    expect(skReset.lines).toHaveLength(4);
    expect(skReset.svgs![0]!.widthMm).toBe(60);
    expect(skReset.svgs![0]!.heightMm).toBeCloseTo(30, 4);
    expect(skReset.svgs![0]!.angleDeg).toBe(0);
    expect(skReset.svgs![0]!.lineIds).toHaveLength(4);

    // Delete SVG group removes both metadata and all surviving lines
    useDocumentStore.getState().dispatch({
      type: 'sketch.deleteSvgGroup',
      version: 1,
      params: { sketch: sk1.id, groupId: grp.id },
    });
    const skDeleted = readSketch(useDocumentStore.getState().document.features.find((f) => f.id === sk1.id)!)!;
    expect(skDeleted.svgs).toHaveLength(0);
    expect(skDeleted.lines).toHaveLength(0);

    useAssetPlaceStore.getState().close();
  });
});
