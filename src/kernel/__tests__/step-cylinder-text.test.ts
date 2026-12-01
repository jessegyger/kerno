import { describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../solid/import';
import '../../solid/importEval';
import '../../solid/textFeature';
import '../../solid/textEval';
import { globalCommandRegistry } from '../../core/commands/registry';
import { createNewDocument } from '../../core/document/types';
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

describe('solid text on an imported STEP cylinder', () => {
  it('embosses on the unnamed cylindrical face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const ring: [number, number][] = [];
    for (let k = 0; k < 48; k += 1) {
      const a = (2 * Math.PI * k) / 48;
      ring.push([20 * Math.cos(a), 20 * Math.sin(a)]);
    }
    const part = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: ring }],
      { start: 0, end: 30, both: false },
    );
    const step = adapter.exportShapesToFile([part], 'cyl.step', { unit: 'mm', name: 'cyl' });
    const base64 = Buffer.from(step as string, 'utf8').toString('base64');
    const importedDoc = globalCommandRegistry.execute(createNewDocument('STEP Cyl'), {
      type: 'solid.import',
      version: 1,
      params: { filename: 'cyl.step', dataBase64: base64 },
    });
    const imported = regenerateDocument(importedDoc, adapter);
    expect(imported.features.filter((f) => f.status === 'error')).toEqual([]);
    const solid = imported.solids[0]!;
    const curved = solid.faces.find((f) => f.geomType === 'cylinder');
    expect(curved).toBeTruthy();
    expect(curved!.faceName).toBe('');
    expect(curved!.cylinder?.radius).toBeCloseTo(20, 2);

    const seed: [number, number, number] = [20, 0, 15];
    const frame = surfaceFrameFromFace(curved!, seed);
    expect(frame.kind).toBe('cylinder');

    const withText = globalCommandRegistry.execute(importedDoc, {
      type: 'solid.text',
      version: 1,
      params: {
        id: 'txt_step',
        bodyId: solid.bodyId,
        face: topoFaceRef(solid.bodyId, curved!.faceName, signatureFromOrigin(seed)),
        frame,
        text: LETTER_O,
        depth: '2 mm',
      },
    });
    const after = regenerateDocument(withText, adapter);
    const textFeat = after.features.find((f) => f.id === 'txt_step');
    expect(textFeat?.status).toBe('ok');
    expect(after.solids).toHaveLength(1);
  }, 60000);
});
