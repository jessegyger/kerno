import { describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../solid/move';
import '../solid/mirror';
import '../solid/import';
import { useDocumentStore } from '../core/commands/store';
import { uniqueBodyName } from '../core/document/edit';
import { createNewDocument } from '../core/document/types';
import { browserBodyRows } from './browserBodies';
import { deleteSelectedBodiesAndFeatures, useSelectionStore } from '../session/selection';

describe('browserBodies & multi-body registration', () => {
  it('lists separated lumps alongside documented bodies with unique BodyN names', () => {
    const doc = createNewDocument();
    doc.bodies.body_main = {
      id: 'body_main',
      name: 'Body1',
      color: '#ded8ce',
      visible: true,
      opacity: 1,
    };

    const rows = browserBodyRows(
      doc.bodies,
      [{ bodyId: 'body_main' }, { bodyId: 'body_main#2' }],
      1,
    );
    expect(rows).toEqual([
      { id: 'body_main', name: 'Body1', visible: true, deletable: true },
      { id: 'body_main#2', name: 'Body2', visible: true, deletable: true },
    ]);
  });

  it('falls back to document bodies before initial kernel generation', () => {
    const doc = createNewDocument();
    doc.bodies.body_1 = {
      id: 'body_1',
      name: 'Body1',
      color: '#ded8ce',
      visible: false,
      opacity: 1,
    };
    const rows = browserBodyRows(doc.bodies, [], 0);
    expect(rows).toEqual([{ id: 'body_1', name: 'Body1', visible: false, deletable: true }]);
  });

  it('allows toggling visibility on synthesized lump ids', () => {
    const doc = createNewDocument();
    doc.bodies.body_main = {
      id: 'body_main',
      name: 'Body1',
      color: '#ded8ce',
      visible: true,
      opacity: 1,
    };
    useDocumentStore.getState().reset(doc);
    useDocumentStore.getState().setBodyVisible('body_main#2', false);

    const rows = browserBodyRows(
      useDocumentStore.getState().document.bodies,
      [{ bodyId: 'body_main' }, { bodyId: 'body_main#2' }],
      2,
    );
    expect(rows[1].visible).toBe(false);
    expect(rows[1].name).toBe('Body2');

    useDocumentStore.getState().setBodyVisible('body_main#2', true);
    const rowsShown = browserBodyRows(
      useDocumentStore.getState().document.bodies,
      [{ bodyId: 'body_main' }, { bodyId: 'body_main#2' }],
      2,
    );
    expect(rowsShown[1].visible).toBe(true);
  });

  it('registers BodyMeta when feature.update updates outputs.bodies', () => {
    const doc = createNewDocument();
    doc.bodies.body_1 = {
      id: 'body_1',
      name: 'Body1',
      color: '#ded8ce',
      visible: true,
      opacity: 1,
    };
    doc.features = [
      {
        id: 'ext_1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude 1',
        suppressed: false,
        params: { body: 'body_1', operation: 'new' },
        refs: {},
        outputs: { bodies: ['body_1'] },
      },
      {
        id: 'ext_2',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude 2',
        suppressed: false,
        params: { body: 'body_1', operation: 'join' },
        refs: {},
        outputs: { bodies: ['body_1'] },
      },
    ];
    useDocumentStore.getState().reset(doc);
    useDocumentStore.getState().dispatch({
      type: 'feature.update',
      version: 1,
      params: {
        id: 'ext_2',
        params: { operation: 'new', body: 'body_2' },
        outputs: { bodies: ['body_2'] },
      },
    });
    const next = useDocumentStore.getState().document;
    expect(next.bodies.body_1).toBeDefined();
    expect(next.bodies.body_2).toBeDefined();
    expect(next.bodies.body_2.name).toBe('Body2');
  });

  it('deletes a separated lump (#2) independently without deleting its sibling body', () => {
    const doc = createNewDocument();
    doc.bodies.body_main = {
      id: 'body_main',
      name: 'Body1',
      color: '#ded8ce',
      visible: true,
      opacity: 1,
    };
    doc.features = [
      {
        id: 'ext_1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: { body: 'body_main', operation: 'new' },
        refs: {},
        outputs: { bodies: ['body_main'] },
      },
    ];
    useDocumentStore.getState().reset(doc);

    useDocumentStore.getState().dispatch({
      type: 'body.delete',
      version: 1,
      params: { id: 'body_main#2' },
      meta: { source: 'ui', label: 'Delete Body' },
    });

    const after = useDocumentStore.getState().document;
    expect(after.bodies.body_main).toBeDefined();
    expect(after.features.some((f) => f.id === 'ext_1')).toBe(true);
    const removeFeat = after.features.find((f) => f.type === 'solid.removeBody');
    expect(removeFeat?.params.body).toBe('body_main#2');
  });

  it('generates unique body names with (1), (2) without nesting', () => {
    expect(uniqueBodyName('Lid', ['Box'])).toBe('Lid');
    expect(uniqueBodyName('Box', ['Box'])).toBe('Box (1)');
    expect(uniqueBodyName('Box', ['Box', 'Box (1)'])).toBe('Box (2)');
    expect(uniqueBodyName('Box (1)', ['Box', 'Box (1)'])).toBe('Box (2)');
    expect(uniqueBodyName('  Cover  ', ['Box'])).toBe('Cover');
  });

  it('renames bodies and split lumps via body.rename, deduplicates collisions, and supports undo/redo', () => {
    const doc = createNewDocument();
    doc.bodies.body_main = {
      id: 'body_main',
      name: 'Body1',
      color: '#ded8ce',
      visible: true,
      opacity: 1,
    };
    doc.features = [
      {
        id: 'ext_1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: { body: 'body_main', operation: 'new' },
        refs: {},
        outputs: { bodies: ['body_main'] },
      },
    ];
    useDocumentStore.getState().reset(doc);

    useDocumentStore.getState().dispatch({
      type: 'body.rename',
      version: 1,
      params: { id: 'body_main', name: 'Top Cover', takenNames: ['Body2'] },
    });
    expect(useDocumentStore.getState().document.bodies.body_main.name).toBe('Top Cover');

    useDocumentStore.getState().dispatch({
      type: 'body.rename',
      version: 1,
      params: { id: 'body_main#2', name: 'Top Cover', takenNames: ['Top Cover'] },
    });
    expect(useDocumentStore.getState().document.bodies['body_main#2'].name).toBe('Top Cover (1)');

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.bodies['body_main#2']).toBeUndefined();
    useDocumentStore.getState().redo();
    expect(useDocumentStore.getState().document.bodies['body_main#2'].name).toBe('Top Cover (1)');
  });

  it('names copied, mirrored, and repeatedly imported bodies with (1), (2) suffixes', () => {
    const doc = createNewDocument();
    doc.bodies.body_1 = {
      id: 'body_1',
      name: 'Wheel',
      color: '#ded8ce',
      visible: true,
      opacity: 1,
    };
    doc.features = [
      {
        id: 'ext_1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: { body: 'body_1', operation: 'new' },
        refs: {},
        outputs: { bodies: ['body_1'] },
      },
    ];
    useDocumentStore.getState().reset(doc);

    useDocumentStore.getState().dispatch({
      type: 'solid.move',
      version: 1,
      params: { body: 'body_1', copy: true, copyBody: 'body_copy_1', tx: '20 mm' },
    });
    expect(useDocumentStore.getState().document.bodies.body_copy_1.name).toBe('Wheel (1)');

    useDocumentStore.getState().dispatch({
      type: 'solid.move',
      version: 1,
      params: { body: 'body_copy_1', copy: true, copyBody: 'body_copy_2', tx: '20 mm' },
    });
    expect(useDocumentStore.getState().document.bodies.body_copy_2.name).toBe('Wheel (2)');

    useDocumentStore.getState().dispatch({
      type: 'solid.move',
      version: 1,
      params: {
        body: 'body_1#2',
        copy: true,
        copyBody: 'body_copy_lump',
        copySourceNames: ['Body2'],
        takenBodyNames: ['Wheel', 'Wheel (1)', 'Wheel (2)', 'Body2'],
        tx: '10 mm',
      },
    });
    expect(useDocumentStore.getState().document.bodies.body_copy_lump.name).toBe('Body2 (1)');

    useDocumentStore.getState().dispatch({
      type: 'solid.mirror',
      version: 1,
      params: {
        type: 'bodies',
        bodies: ['body_1'],
        plane: { kind: 'datum', datum: 'yz' },
        operation: 'newBody',
        outputBodies: ['body_mirror_1'],
      },
    });
    expect(useDocumentStore.getState().document.bodies.body_mirror_1.name).toBe('Wheel (3)');

    useDocumentStore.getState().dispatch({
      type: 'solid.import',
      version: 1,
      params: { filename: 'bracket.step', dataBase64: 'QQ==', body: 'body_imp_1' },
    });
    useDocumentStore.getState().dispatch({
      type: 'solid.import',
      version: 1,
      params: { filename: 'bracket.step', dataBase64: 'QQ==', body: 'body_imp_2' },
    });
    expect(useDocumentStore.getState().document.bodies.body_imp_1.name).toBe('bracket');
    expect(useDocumentStore.getState().document.bodies.body_imp_2.name).toBe('bracket (1)');
  });

  it('renames a sketch without colliding with another sketch, and hides a group in one change', () => {
    const doc = createNewDocument();
    doc.features = [
      {
        id: 'sk_1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {},
        refs: {},
      },
      {
        id: 'sk_2',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch2',
        suppressed: false,
        params: {},
        refs: {},
      },
    ];
    useDocumentStore.getState().reset(doc);
    useDocumentStore.getState().dispatch({
      type: 'feature.rename',
      version: 1,
      params: { id: 'sk_2', name: 'Sketch1' },
    });
    expect(useDocumentStore.getState().document.features[1].name).toBe('Sketch1 (1)');

    useDocumentStore.getState().setFeaturesVisible(['sk_1', 'sk_2'], false);
    expect(useDocumentStore.getState().document.features.every((feature) => feature.visible === false)).toBe(true);
    expect(useDocumentStore.getState().undoStack).toHaveLength(1);

    useDocumentStore.getState().setFeaturesVisible(['sk_1', 'sk_2'], true);
    expect(useDocumentStore.getState().document.features.every((feature) => feature.visible !== false)).toBe(true);
  });

  it('replaces placeholder UUID body names (e.g. from hiding a Sweep body) with BodyN', () => {
    const doc = createNewDocument();
    const id1 = 'body_feat_174f717c-260f-43e3-b97c-5aaf5a048f1a';
    const id2 = 'body_feat_3afb105a-4b4d-419d-8581-52fde58c2ba4';
    doc.bodies[id1] = {
      id: id1,
      name: id1,
      color: '#ded8ce',
      visible: false,
      opacity: 1,
    };

    const beforeKernel = browserBodyRows(doc.bodies, [], 0);
    expect(beforeKernel).toEqual([{ id: id1, name: 'Body1', visible: false, deletable: true }]);

    const afterKernel = browserBodyRows(doc.bodies, [{ bodyId: id1 }, { bodyId: id2 }], 1);
    expect(afterKernel).toEqual([
      { id: id1, name: 'Body1', visible: false, deletable: true },
      { id: id2, name: 'Body2', visible: true, deletable: true },
    ]);
  });

  it('reorders browser body rows via body.reorder with undo/redo and appends new bodies at the end', () => {
    const doc = createNewDocument();
    doc.bodies.b1 = { id: 'b1', name: 'Body1', color: '#ded8ce', visible: true, opacity: 1 };
    doc.bodies.b2 = { id: 'b2', name: 'Body2', color: '#ded8ce', visible: true, opacity: 1 };
    doc.bodies.b3 = { id: 'b3', name: 'Body3', color: '#ded8ce', visible: true, opacity: 1 };
    useDocumentStore.getState().reset(doc);

    useDocumentStore.getState().dispatch({
      type: 'body.reorder',
      version: 1,
      params: { order: ['b3', 'b1', 'b2'] },
      meta: { source: 'ui', label: 'Reorder Bodies' },
    });
    const reordered = browserBodyRows(
      useDocumentStore.getState().document.bodies,
      [{ bodyId: 'b1' }, { bodyId: 'b2' }, { bodyId: 'b3' }, { bodyId: 'b4' }],
      1,
      useDocumentStore.getState().document.bodyOrder,
    );
    expect(reordered.map((r) => r.id)).toEqual(['b3', 'b1', 'b2', 'b4']);

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.bodyOrder).toBeUndefined();
  });

  it('deletes multiple selected bodies and sketches in a single undoable transaction via deleteSelectedBodiesAndFeatures', () => {
    const doc = createNewDocument();
    doc.bodies.b1 = { id: 'b1', name: 'Body1', color: '#ded8ce', visible: true, opacity: 1 };
    doc.bodies.b2 = { id: 'b2', name: 'Body2', color: '#ded8ce', visible: true, opacity: 1 };
    doc.features = [
      { id: 'sk1', type: 'sketch', typeVersion: 1, name: 'Sketch1', suppressed: false, params: {}, refs: {} },
      { id: 'sk2', type: 'sketch', typeVersion: 1, name: 'Sketch2', suppressed: false, params: {}, refs: {} },
    ];
    useDocumentStore.getState().reset(doc);
    useSelectionStore.getState().clear();
    useSelectionStore.getState().setBodies(['b1', 'b2']);
    useSelectionStore.getState().setFeatures(['sk1', 'sk2']);

    expect(deleteSelectedBodiesAndFeatures()).toBe(true);
    const after = useDocumentStore.getState().document;
    expect(after.bodies.b1).toBeUndefined();
    expect(after.bodies.b2).toBeUndefined();
    expect(after.features.filter((f) => f.type === 'sketch')).toHaveLength(0);
    expect(useDocumentStore.getState().undoStack).toHaveLength(1);

    useDocumentStore.getState().undo();
    const restored = useDocumentStore.getState().document;
    expect(restored.bodies.b1).toBeDefined();
    expect(restored.bodies.b2).toBeDefined();
    expect(restored.features.filter((f) => f.type === 'sketch')).toHaveLength(2);
  });
});
