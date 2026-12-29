import { beforeEach, describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../commands/registry';
import { useDocumentStore } from '../commands/store';
import '../commands/coreCommands';
import { createNewDocument, type FeatureNode } from './types';
import { hideFeatures, insertFeature, mintId, nextDisplayName, withFeatureVisible } from './edit';

function feature(id: string, name: string): FeatureNode {
  return {
    id,
    type: 'sketch',
    typeVersion: 1,
    name,
    suppressed: false,
    params: { plane: 'xy', lines: [] },
    refs: {},
    status: 'ok',
  };
}

describe('document edit', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
  });

  it('inserts a feature at the playhead and moves the playhead past it', () => {
    const doc = createNewDocument();
    doc.features = [feature('feat_a', 'Sketch1')];
    doc.rollbackIndex = 0;
    const next = insertFeature(doc, feature('feat_b', 'Sketch2'));
    expect(next.features.map((item) => item.id)).toEqual(['feat_b', 'feat_a']);
    expect(next.rollbackIndex).toBe(1);
  });

  it('appends when the playhead is at the tip', () => {
    const doc = createNewDocument();
    doc.features = [feature('feat_a', 'Sketch1')];
    const next = insertFeature(doc, feature('feat_b', 'Sketch2'));
    expect(next.features.map((item) => item.id)).toEqual(['feat_a', 'feat_b']);
    expect(next.rollbackIndex).toBeNull();
  });

  it('mints a full id and numbers display names', () => {
    const doc = createNewDocument();
    expect(mintId('feat_')).toMatch(/^feat_[0-9a-f-]{36}$/);
    expect(nextDisplayName(doc, 'sketch', 'Sketch')).toBe('Sketch1');
    expect(nextDisplayName(doc, 'solid.fillet', 'Fillet ')).toBe('Fillet 1');
    doc.bodies = { body_1: { id: 'body_1', name: 'Body1', color: '#ded8ce', visible: true, opacity: 1 } };
    expect(nextDisplayName(doc, 'body', 'Body')).toBe('Body2');
  });

  it('mints distinct ids for distinct parameter names and updates in place by name', () => {
    const doc = createNewDocument();
    const modified = doc.metadata.modified;
    const first = globalCommandRegistry.execute(doc, {
      type: 'param.set',
      version: 1,
      params: { name: 'Width', expr: '10 mm', unitKind: 'length' },
    });
    const updated = globalCommandRegistry.execute(first, {
      type: 'param.set',
      version: 1,
      params: { name: 'Width', expr: '20 mm', unitKind: 'length' },
    });
    expect(Object.values(updated.parameters)).toHaveLength(1);
    const widthId = Object.keys(updated.parameters)[0];
    expect(updated.parameters[widthId].expr.expr).toBe('20 mm');

    const second = globalCommandRegistry.execute(updated, {
      type: 'param.set',
      version: 1,
      params: { name: 'Height', expr: '30 mm', unitKind: 'length' },
    });
    const parameters = Object.values(second.parameters);
    expect(parameters).toHaveLength(2);
    expect(parameters.map((item) => item.name)).toEqual(['Width', 'Height']);
    expect(new Set(parameters.map((item) => item.id)).size).toBe(2);
    expect(parameters.every((item) => item.id.startsWith('prm_') && item.id.length > 'prm_'.length + 8)).toBe(true);
    expect(second.metadata.modified).toBe(modified);
  });

  it('shows and hides a feature through one helper', () => {
    const doc = createNewDocument();
    doc.features = [feature('feat_a', 'Sketch1')];
    const hidden = withFeatureVisible(doc, 'feat_a', false);
    expect(hidden.features[0].visible).toBe(false);
    expect(withFeatureVisible(hidden, 'feat_a', false)).toBe(hidden);
    const shown = withFeatureVisible(hidden, 'feat_a', true);
    expect(shown.features[0].visible).toBeUndefined();
    expect(withFeatureVisible(shown, 'feat_a', true)).toBe(shown);
    const consumed = hideFeatures(shown, new Set(['feat_a']));
    expect(consumed.features[0].visible).toBe(false);
    expect(hideFeatures(shown, new Set())).toBe(shown);
  });

  it('stamps modified in the store, not in the command', () => {
    const stale = '2020-01-01T00:00:00.000Z';
    const cur = useDocumentStore.getState().document;
    useDocumentStore.setState({
      document: { ...cur, metadata: { ...cur.metadata, modified: stale } },
    });
    useDocumentStore.getState().dispatch({
      type: 'param.set',
      version: 1,
      params: { name: 'Width', expr: '10 mm', unitKind: 'length' },
      meta: { source: 'test', label: 'Width' },
    });
    expect(useDocumentStore.getState().document.metadata.modified).not.toBe(stale);
    expect(Object.keys(useDocumentStore.getState().document.parameters)).toHaveLength(1);
  });

  it('reorders independent features (e.g. Fillet before Rect Pattern) and blocks dependency violations', () => {
    const doc = createNewDocument();
    const box: FeatureNode = {
      id: 'feat_box',
      type: 'solid.box',
      typeVersion: 1,
      name: 'Box1',
      suppressed: false,
      params: { width: '10 mm', depth: '10 mm', height: '10 mm' },
      refs: {},
      outputs: { bodies: ['body_main'] },
      status: 'ok',
    };
    const pat: FeatureNode = {
      id: 'feat_pat',
      type: 'solid.patternRect',
      typeVersion: 1,
      name: 'Rect Pattern 1',
      suppressed: false,
      params: { type: 'bodies', bodies: ['body_main'] },
      refs: { bodies: [{ kind: 'body', id: 'body_main' }] },
      outputs: { bodies: ['body_pat_1', 'body_pat_2'] },
      status: 'ok',
    };
    const fillet: FeatureNode = {
      id: 'feat_fillet',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Fillet 1',
      suppressed: false,
      params: { body: 'body_main', radius: '1 mm' },
      refs: {
        edges: [
          {
            kind: 'topo',
            body: 'body_main',
            name: 'feat_box/edge.1',
            signature: {
              entity: 'edge',
              geomType: 'line',
              centroid: [0, 0, 0],
              frame: [1, 0, 0],
              size: 10,
              bbox: [0, 0, 0, 10, 0, 0],
              neighborNames: [],
            },
            policy: 'best',
          },
        ],
      },
      status: 'ok',
    };
    doc.features = [box, pat, fillet];

    const reordered = globalCommandRegistry.execute(doc, {
      type: 'feature.reorder',
      version: 1,
      params: { id: 'feat_fillet', toIndex: 1 },
    });
    expect(reordered.features.map((f) => f.id)).toEqual(['feat_box', 'feat_fillet', 'feat_pat']);

    expect(() =>
      globalCommandRegistry.execute(doc, {
        type: 'feature.reorder',
        version: 1,
        params: { id: 'feat_fillet', toIndex: 0 },
      }),
    ).toThrow(/Fillet 1 depends on Box1/);
  });
});
