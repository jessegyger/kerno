import { describe, expect, it } from 'vitest';
import { createNewDocument, type FeatureNode } from '../core/document/types';
import { documentLoops } from './loops';
import { sketchInk } from './model';
import { playheadLimit, sketchShownAtPlayhead, sketchesAtPlayhead } from './visibility';

function sketch(id: string, visible?: boolean, closed = false): FeatureNode {
  const lines = closed
    ? [
        { id: `${id}a`, start: [0, 0] as [number, number], length: '10', angle: '0 deg' },
        { id: `${id}b`, start: [10, 0] as [number, number], length: '10', angle: '90 deg' },
        { id: `${id}c`, start: [10, 10] as [number, number], length: '10', angle: '180 deg' },
        { id: `${id}d`, start: [0, 10] as [number, number], length: '10', angle: '270 deg' },
      ]
    : [{ id: `${id}_ln`, start: [0, 0] as [number, number], length: '10', angle: '0 deg' }];
  return {
    id,
    type: 'sketch',
    typeVersion: 1,
    name: id,
    suppressed: false,
    ...(visible === false ? { visible: false } : {}),
    params: { plane: 'xy', lines },
    refs: {},
  };
}

function extrude(id: string, sketchId: string): FeatureNode {
  return {
    id,
    type: 'solid.extrude',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: {
      profiles: [{ sketch: sketchId, lines: [`${sketchId}a`, `${sketchId}b`, `${sketchId}c`, `${sketchId}d`] }],
      distance: '10',
      span: 'one',
      operation: 'new',
      body: 'body_1',
    },
    refs: {},
  };
}

describe('sketch visibility at the playhead', () => {
  it('hides a sketch the playhead has not reached, and shows it again when the playhead moves forward', () => {
    const doc = createNewDocument('Sketches');
    doc.features = [sketch('early'), sketch('late')];

    expect(sketchInk(doc).map((line) => line.featureId)).toEqual(['early', 'late']);
    expect(sketchesAtPlayhead(doc).map((feature) => feature.id)).toEqual(['early', 'late']);

    doc.rollbackIndex = 1;
    expect(sketchInk(doc).map((line) => line.featureId)).toEqual(['early']);
    expect(sketchShownAtPlayhead(doc, 0)).toBe(true);
    expect(sketchShownAtPlayhead(doc, 1)).toBe(false);
    expect(sketchesAtPlayhead(doc).map((feature) => feature.id)).toEqual(['early']);

    doc.rollbackIndex = 0;
    expect(sketchInk(doc)).toEqual([]);
    expect(documentLoops(doc)).toEqual([]);
    expect(sketchesAtPlayhead(doc)).toEqual([]);

    doc.rollbackIndex = null;
    expect(sketchInk(doc).map((line) => line.featureId)).toEqual(['early', 'late']);
  });

  it('shows a consumed sketch when the playhead is on it, and hides it again after the extrude', () => {
    const doc = createNewDocument('Consumed');
    doc.features = [sketch('sk', false, true), extrude('ex', 'sk'), sketch('after')];

    expect(sketchInk(doc).map((line) => line.featureId)).toEqual(['after']);

    doc.rollbackIndex = 1;
    expect(sketchShownAtPlayhead(doc, 0)).toBe(true);
    expect(sketchInk(doc).map((line) => line.featureId)).toEqual(['sk', 'sk', 'sk', 'sk']);
    expect(documentLoops(doc).map((loop) => loop.sketchId)).toEqual(['sk']);

    doc.rollbackIndex = 0;
    expect(sketchInk(doc)).toEqual([]);
    expect(sketchShownAtPlayhead(doc, 0)).toBe(false);
  });

  it('treats a playhead past the last feature as the end of the list', () => {
    const doc = createNewDocument('Past');
    doc.features = [sketch('sk', false), extrude('ex', 'sk')];
    doc.rollbackIndex = 9;
    expect(playheadLimit(doc)).toBe(2);
    expect(() => documentLoops(doc)).not.toThrow();
    expect(() => sketchInk(doc)).not.toThrow();
    expect(documentLoops(doc).map((loop) => loop.sketchId)).toEqual([]);
  });

  it('keeps a sketch the user hid off screen when that sketch exists', () => {
    const doc = createNewDocument('Eye');
    doc.features = [sketch('sk', false)];
    expect(sketchShownAtPlayhead(doc, 0)).toBe(false);
    expect(sketchInk(doc)).toEqual([]);
    expect(sketchesAtPlayhead(doc).map((feature) => feature.id)).toEqual(['sk']);
    expect(sketchShownAtPlayhead(doc, 0, true)).toBe(true);
  });
});
