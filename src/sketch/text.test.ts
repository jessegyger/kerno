import { describe, expect, it, beforeEach } from 'vitest';
import { gcadBridge } from '../core/commands/bridge';
import { useDocumentStore } from '../core/commands/store';
import './commands';
import { documentLoops } from './loops';
import { readSketch, sketchInk } from './model';
import { classifyTextContours, rotateTextAroundCenter, scaleTextAroundCenter, type SketchText } from './text';
import { SKETCH_FONTS } from './fonts';
import type { Uv } from './snaps';

describe('sketch text', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
  });

  it('includes cursive/handwriting fonts in the catalog', () => {
    const cursive = SKETCH_FONTS.filter((f) => f.category === 'handwriting');
    expect(cursive.length).toBeGreaterThanOrEqual(15);
    expect(cursive.some((f) => f.id === 'dancing-script')).toBe(true);
    expect(cursive.some((f) => f.id === 'great-vibes')).toBe(true);
  });

  it('classifies outer contours and nested holes regardless of winding', () => {
    const outer: Uv[] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    const hole: Uv[] = [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
    ];
    const groups = classifyTextContours([outer, hole]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.uv).toEqual(outer);
    expect(groups[0]!.holes).toEqual([hole]);
  });

  it('scales and rotates text around its bbox center', () => {
    const sample: SketchText = {
      id: 'txt_1',
      origin: [0, 0],
      content: 'Hi',
      fontId: 'inter',
      fontFamily: 'Inter',
      fontUrl: 'https://example.com/inter.ttf',
      sizeMm: 10,
      bold: false,
      italic: false,
      tracking: 0,
      lineHeight: 1.2,
      scaleY: 1,
      angle: 0,
      contours: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
      ],
      bbox: { min: [0, 0], max: [10, 10] },
    };

    const scaled = scaleTextAroundCenter(sample, 2);
    expect(scaled.sizeMm).toBeCloseTo(20);
    expect(scaled.origin).toEqual([-5, -5]);

    const rotated = rotateTextAroundCenter(sample, Math.PI / 2);
    expect(rotated.angle).toBeCloseTo(Math.PI / 2);
    expect(rotated.bbox.min[0]).toBeCloseTo(0);
    expect(rotated.bbox.max[0]).toBeCloseTo(10);
  });

  it('adds, updates, renders, and emits extrudable loops for sketch text', () => {
    expect(gcadBridge.callCommand({ type: 'sketch.create', params: { id: 'sk_txt', plane: 'xy' } }).ok).toBe(true);
    const text: SketchText = {
      id: 'txt_1',
      origin: [0, 0],
      content: 'O',
      fontId: 'dancing-script',
      fontFamily: 'Dancing Script',
      fontUrl: 'https://cdn.jsdelivr.net/fontsource/fonts/dancing-script@5.2.5/latin-400-normal.ttf',
      sizeMm: 15,
      bold: false,
      italic: false,
      tracking: 0,
      lineHeight: 1.2,
      scaleY: 1,
      angle: 0,
      contours: [
        [
          [0, 0],
          [10, 0],
          [10, 15],
          [0, 15],
        ],
        [
          [3, 3],
          [7, 3],
          [7, 12],
          [3, 12],
        ],
      ],
      bbox: { min: [0, 0], max: [10, 15] },
    };
    expect(gcadBridge.callCommand({ type: 'sketch.addText', params: { sketch: 'sk_txt', text } }).ok).toBe(true);

    const doc = useDocumentStore.getState().document;
    const sk = readSketch(doc.features.find((f) => f.id === 'sk_txt')!)!;
    expect(sk.texts).toHaveLength(1);

    // documentLoops emits extrudable profile with hole
    const loops = documentLoops(doc);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.holes).toHaveLength(1);

    // sketchInk emits strokes for both outer and hole contours
    expect(sketchInk(doc)).toHaveLength(2);

    // updateText patches sizeMm and tracking
    expect(
      gcadBridge.callCommand({
        type: 'sketch.updateText',
        params: { sketch: 'sk_txt', textId: 'txt_1', patch: { sizeMm: 22, tracking: 1.5 } },
      }).ok,
    ).toBe(true);
    const updated = readSketch(useDocumentStore.getState().document.features.find((f) => f.id === 'sk_txt')!)!;
    expect(updated.texts![0]!.sizeMm).toBe(22);
    expect(updated.texts![0]!.tracking).toBe(1.5);

    // deleteText removes it
    expect(
      gcadBridge.callCommand({ type: 'sketch.deleteText', params: { sketch: 'sk_txt', textId: 'txt_1' } }).ok,
    ).toBe(true);
    const afterDelete = readSketch(useDocumentStore.getState().document.features.find((f) => f.id === 'sk_txt')!)!;
    expect(afterDelete.texts).toHaveLength(0);
  });
});
