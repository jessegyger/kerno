import { describe, expect, it, beforeEach } from 'vitest';
import { createNewDocument, type FeatureNode } from '../core/document/types';
import {
  armFailedEditWatch,
  clearFailedEditWatches,
  failureMessage,
  kernelTouchedIds,
  takeFailedCommit,
} from './failedEdit';

function feature(partial: Partial<FeatureNode> & Pick<FeatureNode, 'id' | 'type'>): FeatureNode {
  return {
    typeVersion: 1,
    name: partial.id,
    suppressed: false,
    params: {},
    refs: {},
    ...partial,
  };
}

describe('kernelTouchedIds', () => {
  const before = createNewDocument('Part');
  before.features = [
    feature({ id: 'sk', type: 'sketch', params: { lines: [1] } }),
    feature({ id: 'box', type: 'solid.box', params: { size: 10 } }),
  ];

  it('ignores sketches and unchanged solids', () => {
    const after = createNewDocument('Part');
    after.features = [
      feature({ id: 'sk', type: 'sketch', params: { lines: [1, 2] } }),
      feature({ id: 'box', type: 'solid.box', params: { size: 10 } }),
      feature({ id: 'sk2', type: 'sketch' }),
    ];
    expect(kernelTouchedIds(before, after)).toEqual([]);
  });

  it('sees a new fillet and a changed solid', () => {
    const after = createNewDocument('Part');
    after.features = [
      feature({ id: 'sk', type: 'sketch', params: { lines: [1] } }),
      feature({ id: 'box', type: 'solid.box', params: { size: 12 } }),
      feature({ id: 'fillet', type: 'solid.fillet', params: { radius: '2mm' } }),
    ];
    expect(kernelTouchedIds(before, after)).toEqual(['box', 'fillet']);
  });
});

describe('failureMessage', () => {
  it('reports only the watched feature', () => {
    const reports = [
      { id: 'fillet', status: 'error', statusMessage: 'Radius is too large.' },
      { id: 'later', status: 'error', statusMessage: 'Downstream broke.' },
    ];
    expect(failureMessage(reports, ['fillet'])).toBe('Radius is too large.');
    expect(failureMessage(reports, ['box'])).toBeNull();
  });

  it('does not treat a downstream error as a failure of the edit', () => {
    const reports = [
      { id: 'fillet', status: 'ok' },
      { id: 'later', status: 'error', statusMessage: 'Downstream broke.' },
    ];
    expect(failureMessage(reports, ['fillet'])).toBeNull();
  });
});

describe('takeFailedCommit', () => {
  beforeEach(() => clearFailedEditWatches());

  it('returns the watched error and then forgets the watch', () => {
    armFailedEditWatch({ ids: ['fillet'], undoCount: 2 });
    const message = takeFailedCommit(2, [{ id: 'fillet', status: 'error', statusMessage: 'Radius is too large.' }]);
    expect(message).toBe('Radius is too large.');
    expect(takeFailedCommit(2, [{ id: 'fillet', status: 'error', statusMessage: 'Radius is too large.' }])).toBeNull();
  });

  it('leaves a later watch in place when the undo depth does not match', () => {
    armFailedEditWatch({ ids: ['fillet'], undoCount: 2 });
    expect(takeFailedCommit(3, [{ id: 'fillet', status: 'error', statusMessage: 'Radius is too large.' }])).toBeNull();
    expect(takeFailedCommit(2, [{ id: 'fillet', status: 'error', statusMessage: 'Radius is too large.' }])).toBe(
      'Radius is too large.',
    );
  });

  it('does not undo a healthy edit when a later feature failed', () => {
    armFailedEditWatch({ ids: ['fillet'], undoCount: 1 });
    expect(
      takeFailedCommit(1, [
        { id: 'fillet', status: 'ok' },
        { id: 'later', status: 'error', statusMessage: 'Downstream broke.' },
      ]),
    ).toBeNull();
  });

  it('undoes when the worker itself fails the rebuild', () => {
    armFailedEditWatch({ ids: ['fillet'], undoCount: 1 });
    expect(takeFailedCommit(1, [{ id: 'fillet', status: 'ok' }], 'kernel crashed')).toBe('kernel crashed');
  });
});
