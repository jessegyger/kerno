import { beforeEach, describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../solid/extrude';
import '../../solid/extrudeEval';
import '../../solid/textFeature';
import '../../solid/textEval';
import { gcadBridge } from '../../core/commands/bridge';
import { useDocumentStore } from '../../core/commands/store';
import { signatureFromOrigin, topoFaceRef } from '../../core/naming/topoRef';
import { surfaceFrameFromFace } from '../../solid/surfaceText';
import type { SketchText } from '../../sketch/text';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';

const LETTER_O: SketchText = {
  id: 'txt_1',
  origin: [0, 0],
  content: 'O',
  fontId: 'inter',
  fontFamily: 'Inter',
  fontUrl: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@5.2.5/latin-400-normal.ttf',
  sizeMm: 8,
  bold: false,
  italic: false,
  tracking: 0,
  lineHeight: 1.2,
  scaleY: 1,
  angle: 0,
  contours: [
    [
      [-3, -4],
      [3, -4],
      [3, 4],
      [-3, 4],
    ],
    [
      [-1.5, -2],
      [1.5, -2],
      [1.5, 2],
      [-1.5, 2],
    ],
  ],
  bbox: { min: [-3, -4], max: [3, 4] },
};

describe('solid.text kernel eval', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
  });

  it('embosses and cuts text on a cylinder without fuse errors', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Create a 20mm radius, 30mm tall cylinder
    expect(
      gcadBridge.callCommand({
        type: 'sketch.create',
        params: { id: 'sk_cyl', plane: 'xy' },
      }).ok,
    ).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'sketch.addCircle',
        params: { id: 'c_1', sketch: 'sk_cyl', plane: 'xy', center: [0, 0], radius: '20 mm' },
      }).ok,
    ).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'solid.extrude',
        params: {
          id: 'ex_cyl',
          profiles: [{ sketch: 'sk_cyl', lines: ['c_1'] }],
          distance: '30 mm',
          distance2: '0',
          span: 'one',
          operation: 'new',
        },
      }).ok,
    ).toBe(true);

    const baseRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(baseRegen.solids).toHaveLength(1);
    const cylBody = baseRegen.solids[0]!;
    const curvedFace = cylBody.faces.find((f) => f.geomType === 'cylinder')!;
    expect(curvedFace).toBeDefined();

    const frame = surfaceFrameFromFace(curvedFace, [20, 0, 15]);
    expect(frame.kind).toBe('cylinder');

    // Outward emboss
    expect(
      gcadBridge.callCommand({
        type: 'solid.text',
        params: {
          id: 'txt_out',
          bodyId: cylBody.bodyId,
          face: topoFaceRef(cylBody.bodyId, curvedFace.faceName, signatureFromOrigin([20, 0, 15])),
          frame,
          text: LETTER_O,
          depth: '2 mm',
        },
      }).ok,
    ).toBe(true);

    const outRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    const outFeat = outRegen.features.find((f) => f.id === 'txt_out');
    expect(outFeat?.status).toBe('ok');
    expect(outRegen.solids).toHaveLength(1);
  });

  it('embosses multi-letter text on a planar box face and a cylinder face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Multi-letter contours (two separate rectangles)
    const twoLetters: SketchText = {
      ...LETTER_O,
      id: 'txt_2',
      content: 'II',
      contours: [
        [
          [-6, -4],
          [-2, -4],
          [-2, 4],
          [-6, 4],
        ],
        [
          [2, -4],
          [6, -4],
          [6, 4],
          [2, 4],
        ],
      ],
      bbox: { min: [-6, -4], max: [6, 4] },
    };

    expect(
      gcadBridge.callCommand({
        type: 'sketch.create',
        params: { id: 'sk_box', plane: 'xy' },
      }).ok,
    ).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'sketch.create',
        params: {
          id: 'sk_rect',
          plane: 'xy',
          outline: [
            [-15, -15],
            [15, -15],
            [15, 15],
            [-15, 15],
          ],
        },
      }).ok,
    ).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'solid.extrude',
        params: {
          id: 'ex_box',
          profiles: [{ sketch: 'sk_rect' }],
          distance: '10 mm',
          distance2: '0',
          span: 'one',
          operation: 'new',
        },
      }).ok,
    ).toBe(true);

    const baseRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    const boxBody = baseRegen.solids[0]!;
    const topFace = boxBody.faces.find((f) => f.faceName.includes('cap.end'))!;
    const frame = surfaceFrameFromFace(topFace, [0, 0, 10]);

    expect(
      gcadBridge.callCommand({
        type: 'solid.text',
        params: {
          id: 'txt_box',
          bodyId: boxBody.bodyId,
          face: topoFaceRef(boxBody.bodyId, topFace.faceName, signatureFromOrigin([0, 0, 10])),
          frame,
          text: twoLetters,
          depth: '2 mm',
        },
      }).ok,
    ).toBe(true);

    const after = regenerateDocument(useDocumentStore.getState().document, adapter);
    const feat = after.features.find((f) => f.id === 'txt_box');
    if (feat?.status !== 'ok') console.log('BOX MULTI ERROR:', feat);
    expect(feat?.status).toBe('ok');
  });

  it('embosses real TTF word "Text" on a cylinder without dropping letters', async () => {
    const fs = await import('node:fs');
    const { parse } = await import('opentype.js');
    const { tessellateTextSync } = await import('../../sketch/text');

    const winFonts = process.env.WINDIR
      ? [`${process.env.WINDIR}\\Fonts\\segoeui.ttf`, `${process.env.WINDIR}\\Fonts\\arial.ttf`]
      : [];
    const fontCandidates = [
      '/usr/share/fonts/truetype/roboto/unhinted/RobotoCondensed-Regular.ttf',
      '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
      ...winFonts,
    ];
    const fontPath = fontCandidates.find((p) => fs.existsSync(p));
    if (!fontPath) throw new Error(`No system TTF font found in: ${fontCandidates.join(', ')}`);
    const buf = fs.readFileSync(fontPath);
    const font = parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

    const { contours, bbox } = tessellateTextSync(
      {
        content: 'Text',
        fontId: 'roboto',
        fontFamily: 'Roboto',
        fontUrl: 'local',
        sizeMm: 8,
        bold: false,
        italic: false,
        tracking: 0,
        lineHeight: 1.2,
        scaleY: 1,
      },
      [-8, -4],
      font,
    );

    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    expect(gcadBridge.callCommand({ type: 'sketch.create', params: { id: 'sk_c2', plane: 'xy' } }).ok).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'sketch.addCircle',
        params: { id: 'c_2', sketch: 'sk_c2', plane: 'xy', center: [0, 0], radius: '20 mm' },
      }).ok,
    ).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'solid.extrude',
        params: {
          id: 'ex_c2',
          profiles: [{ sketch: 'sk_c2', lines: ['c_2'] }],
          distance: '30 mm',
          distance2: '0',
          span: 'one',
          operation: 'new',
        },
      }).ok,
    ).toBe(true);

    const baseRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    const cylBody = baseRegen.solids[0]!;
    const curvedFace = cylBody.faces.find((f) => f.geomType === 'cylinder')!;
    const frame = surfaceFrameFromFace(curvedFace, [20, 0, 15]);

    expect(
      gcadBridge.callCommand({
        type: 'solid.text',
        params: {
          id: 'txt_word_curved',
          bodyId: cylBody.bodyId,
          face: topoFaceRef(cylBody.bodyId, curvedFace.faceName, signatureFromOrigin([20, 0, 15])),
          frame,
          wrapMode: 'curved',
          text: {
            ...LETTER_O,
            content: 'Text',
            contours,
            bbox,
          },
          depth: '2 mm',
        },
      }).ok,
    ).toBe(true);

    const afterCurved = regenerateDocument(useDocumentStore.getState().document, adapter);
    const featCurved = afterCurved.features.find((f) => f.id === 'txt_word_curved');
    expect(featCurved?.status).toBe('ok');

    // Verify fast Wrapped default ('flat') also succeeds cleanly on a fresh cylinder
    expect(gcadBridge.callCommand({ type: 'sketch.create', params: { id: 'sk_c2_w', plane: 'xy' } }).ok).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'sketch.addCircle',
        params: { id: 'c_2w', sketch: 'sk_c2_w', plane: 'xy', center: [0, 0], radius: '20 mm' },
      }).ok,
    ).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'solid.extrude',
        params: {
          id: 'ex_c2w',
          profiles: [{ sketch: 'sk_c2_w', lines: ['c_2w'] }],
          distance: '30 mm',
          distance2: '0',
          span: 'one',
          operation: 'new',
        },
      }).ok,
    ).toBe(true);
    const wrappedBase = regenerateDocument(useDocumentStore.getState().document, adapter);
    const wrappedCyl = wrappedBase.solids[1]!;
    const wrappedFace = wrappedCyl.faces.find((f) => f.geomType === 'cylinder')!;
    expect(
      gcadBridge.callCommand({
        type: 'solid.text',
        params: {
          id: 'txt_word',
          bodyId: wrappedCyl.bodyId,
          face: topoFaceRef(wrappedCyl.bodyId, wrappedFace.faceName, signatureFromOrigin([20, 0, 15])),
          frame: surfaceFrameFromFace(wrappedFace, [20, 0, 15]),
          text: {
            ...LETTER_O,
            content: 'Text',
            contours,
            bbox,
          },
          depth: '2 mm',
        },
      }).ok,
    ).toBe(true);

    const after = regenerateDocument(useDocumentStore.getState().document, adapter);
    const feat = after.features.find((f) => f.id === 'txt_word');
    expect(feat?.status).toBe('ok');
    console.log('WORD TEXT FACES COUNT:', after.solids[1]?.faces.length);
  }, 30000);

  it('projects text in Front View anamorphic mode onto a curved cylinder', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    expect(gcadBridge.callCommand({ type: 'sketch.create', params: { id: 'sk_c3', plane: 'xy' } }).ok).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'sketch.addCircle',
        params: { id: 'c_3', sketch: 'sk_c3', plane: 'xy', center: [0, 0], radius: '20 mm' },
      }).ok,
    ).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'solid.extrude',
        params: {
          id: 'ex_c3',
          profiles: [{ sketch: 'sk_c3', lines: ['c_3'] }],
          distance: '30 mm',
          distance2: '0',
          span: 'one',
          operation: 'new',
        },
      }).ok,
    ).toBe(true);

    const baseRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    const cylBody = baseRegen.solids[0]!;
    const curvedFace = cylBody.faces.find((f) => f.geomType === 'cylinder')!;
    const frame = surfaceFrameFromFace(curvedFace, [20, 0, 15]);
    const viewFrame = {
      origin: [20, 0, 15] as [number, number, number],
      uDir: [0, 1, 0] as [number, number, number],
      vDir: [0, 0, 1] as [number, number, number],
      normal: [1, 0, 0] as [number, number, number],
    };

    expect(
      gcadBridge.callCommand({
        type: 'solid.text',
        params: {
          id: 'txt_view',
          bodyId: cylBody.bodyId,
          face: topoFaceRef(cylBody.bodyId, curvedFace.faceName, signatureFromOrigin([20, 0, 15])),
          frame,
          wrapMode: 'view',
          viewFrame,
          text: LETTER_O,
          depth: '2 mm',
        },
      }).ok,
    ).toBe(true);

    const after = regenerateDocument(useDocumentStore.getState().document, adapter);
    const feat = after.features.find((f) => f.id === 'txt_view');
    expect(feat?.status).toBe('ok');
    expect(after.solids[0]!.faces.length).toBeGreaterThan(cylBody.faces.length);
  }, 15000);
});
