import { describe, expect, it } from 'vitest';
import { createNewDocument, type FeatureNode } from '../../core/document/types';
import { describeCombine, describeCommand, describeDelete, describeExtrude } from './toolReport';

function feature(id: string, type: string, extra: Record<string, unknown> = {}): FeatureNode {
  return {
    id,
    type,
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: extra,
    refs: {},
    status: 'ok',
  };
}

describe('tool results', () => {
  it('says which feature was removed and whether a dependent still points at it', () => {
    const before = createNewDocument('part');
    before.features = [feature('sk', 'sketch'), feature('ex', 'solid.extrude', { profiles: [{ sketch: 'sk' }] })];
    const after = createNewDocument('part');
    after.features = [feature('ex', 'solid.extrude', { profiles: [{ sketch: 'sk' }] })];
    const text = describeDelete(before, after, 'sk');
    expect(text).toMatch(/Removed sk \(sketch, sk\)/);
    expect(text).toMatch(/will break: ex/);
  });

  it('says the combine tool was consumed unless keepTools is on', () => {
    expect(describeCombine({ operation: 'join', targetBodies: ['a'], toolBodies: ['b'] })).toMatch(/tool was consumed/);
    expect(describeCombine({ operation: 'cut', targetBodies: ['a'], toolBodies: ['b'], keepTools: true })).toMatch(/keepTools is on/);
  });

  it('names the sketch id the next command must use', () => {
    const before = createNewDocument('part');
    const after = createNewDocument('part');
    after.features = [feature('sk_1', 'sketch', { plane: 'xy' })];
    const text = describeCommand('sketch.create', {}, before, after);
    expect(text).toContain('sk_1');
    expect(text).toMatch(/Do not invent/);
  });

  it('says which way span one goes', () => {
    const doc = createNewDocument('part');
    doc.features = [feature('sk', 'sketch', { plane: 'xy', lines: [] })];
    const text = describeExtrude(doc, { span: 'one', distance: '20', profiles: [{ sketch: 'sk' }] });
    expect(text).toMatch(/Span one/);
    expect(text).toMatch(/\+Z/);
  });

  it('reports created and updated variables with their ids', () => {
    const before = createNewDocument('part');
    const afterCreate = createNewDocument('part');
    afterCreate.parameters = {
      prm_1: { id: 'prm_1', name: 'width', expr: { expr: '50 mm', unit: 'length' }, unitKind: 'length' },
    };
    const createdText = describeCommand('param.set', { name: 'width', expr: '50 mm', unitKind: 'length' }, before, afterCreate);
    expect(createdText).toContain('Created variable width (prm_1) = 50 mm (length)');

    const afterUpdate = createNewDocument('part');
    afterUpdate.parameters = {
      prm_1: { id: 'prm_1', name: 'width', expr: { expr: '60 mm', unit: 'length' }, unitKind: 'length' },
    };
    const updatedText = describeCommand('param.set', { name: 'width', expr: '60 mm' }, afterCreate, afterUpdate);
    expect(updatedText).toContain('Updated variable width (prm_1) = 60 mm (length)');
  });

  it('reports new line and dimension ids from sketch.offset', () => {
    const before = createNewDocument('part');
    before.features = [feature('sk_1', 'sketch', { plane: 'xy', lines: [{ id: 'l_1' }], dimensions: {} })];
    const after = createNewDocument('part');
    after.features = [
      feature('sk_1', 'sketch', {
        plane: 'xy',
        lines: [{ id: 'l_1' }, { id: 'l_2' }],
        dimensions: { dim_1: { id: 'dim_1' } },
      }),
    ];
    const text = describeCommand('sketch.offset', { sketch: 'sk_1' }, before, after);
    expect(text).toContain('New lines: l_2.');
    expect(text).toContain('Offset dimensions: dim_1.');
  });
});
