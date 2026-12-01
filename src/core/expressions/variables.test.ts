import { describe, expect, it } from 'vitest';
import '../commands/coreCommands';
import { useDocumentStore } from '../commands/store';
import { createNewDocument } from '../document/types';
import { lengthMm, parameterContext } from './parameters';
import { useExtrudeStore } from '../../solid/session';
import { retargetOpenInputs } from '../../ui/variableRename';
import {
  acceptVariableName,
  countVariableUses,
  expressionIssue,
  expressionOnAxis,
  negateExpression,
  reorderParameters,
  rewriteIdentifier,
  freeVariableName,
  variableNameIssue,
  variableOffer,
} from './variables';

describe('variable names and offers', () => {
  it('rejects reserved and duplicate names', () => {
    const doc = createNewDocument();
    expect(variableNameIssue('width', doc.parameters)).toBeNull();
    expect(variableNameIssue('mm', doc.parameters)).toMatch(/reserved/);
    expect(variableNameIssue('2wide', doc.parameters)).toMatch(/name/);
    const withWidth = {
      prm_w: {
        id: 'prm_w',
        name: 'width',
        expr: { expr: '10 mm', unit: 'length' as const },
        unitKind: 'length' as const,
      },
    };
    expect(variableNameIssue('Width', withWidth)).toMatch(/already/);
    expect(variableNameIssue('Width', withWidth, 'prm_w')).toBeNull();
    expect(freeVariableName('width', withWidth)).toEqual({ name: 'width2' });
    expect(freeVariableName('Width', withWidth, 'prm_w')).toEqual({ name: 'Width' });
    const withSuffix = {
      ...withWidth,
      prm_2: {
        id: 'prm_2',
        name: 'width2',
        expr: { expr: '1', unit: 'length' as const },
        unitKind: 'length' as const,
      },
    };
    expect(freeVariableName('width', withSuffix)).toEqual({ name: 'width3' });
    expect(freeVariableName('mm', withWidth)).toEqual({ error: "'mm' is reserved." });
    expect(freeVariableName('loose hole', {})).toEqual({ name: 'loose_hole' });
    expect(freeVariableName('  loose hole  ', {})).toEqual({ name: 'loose_hole' });
    expect(freeVariableName('loose hole', withWidth)).toEqual({ name: 'loose_hole' });
    const withLoose = {
      prm_h: {
        id: 'prm_h',
        name: 'loose_hole',
        expr: { expr: '1', unit: 'length' as const },
        unitKind: 'length' as const,
      },
    };
    expect(freeVariableName('loose hole', withLoose)).toEqual({ name: 'loose_hole2' });
    expect(freeVariableName('loose hole', withLoose, 'prm_h')).toEqual({ name: 'loose_hole' });
    expect(freeVariableName('loose-hole', {})).toEqual({ error: 'Use a name like width or hole_count.' });
  });

  it('offers a variable from the prefix at the caret and Enter accepts it', () => {
    const names = ['width', 'wall', 'height'];
    expect(variableOffer('12', 2, names)).toBeNull();
    expect(variableOffer('w', 1, names)?.names).toEqual(['width', 'wall']);
    expect(variableOffer('10 + he', 8, names)?.names).toEqual(['height']);
    expect(variableOffer('width', 5, names)?.prefix).toBe('width');
    expect(acceptVariableName('wid', 3, 'width')).toEqual({ text: 'width', caret: 5 });
    expect(acceptVariableName('10 + wa', 8, 'wall')).toEqual({ text: '10 + wall', caret: 9 });
    expect(variableOffer('width2', 6, names)).toBeNull();
  });

  it('rewrites a name without touching a longer name', () => {
    expect(rewriteIdentifier('width * 2 + width2', 'width', 'span')).toBe('span * 2 + width2');
    expect(negateExpression('width')).toBe('-(width)');
    expect(negateExpression('-(width)')).toBe('width');
    expect(expressionOnAxis([1, 0, 0], 'width')).toEqual({ axis: 0, expr: 'width' });
    expect(expressionOnAxis([-1, 0, 0], 'width')).toEqual({ axis: 0, expr: '-(width)' });
    expect(expressionOnAxis([0.2, 0.9, 0], 'width')).toBeNull();
  });
});

describe('open inputs', () => {
  it('keeps a typed name when the variable is renamed', () => {
    useExtrudeStore.setState({ distance: 'width * 2', distance2: 'width2' });
    retargetOpenInputs('width', 'span');
    expect(useExtrudeStore.getState().distance).toBe('span * 2');
    expect(useExtrudeStore.getState().distance2).toBe('width2');
    useExtrudeStore.setState({ distance: '', distance2: '' });
  });
});

describe('variable commands', () => {
  it('evaluates, renames, blocks a used delete, and reorders', () => {
    useDocumentStore.getState().reset();
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'param.set',
      version: 1,
      params: { id: 'prm_w', name: 'width', expr: '10 mm', unitKind: 'length' },
    });
    store.dispatch({
      type: 'param.set',
      version: 1,
      params: { id: 'prm_h', name: 'height', expr: 'width * 2', unitKind: 'length' },
    });
    let doc = useDocumentStore.getState().document;
    doc = {
      ...doc,
      features: [
        {
          id: 'feat_box',
          type: 'solid.extrude',
          typeVersion: 1,
          name: 'Width Extrude',
          suppressed: false,
          params: {
            distance: { expr: 'width', unit: 'length' },
            body: 'body_width',
          },
          refs: {},
        },
      ],
    };
    useDocumentStore.getState().reset(doc);

    expect(lengthMm('width', parameterContext(useDocumentStore.getState().document))).toBe(10);
    expect(lengthMm('height', parameterContext(useDocumentStore.getState().document))).toBe(20);

    useDocumentStore.getState().dispatch({
      type: 'param.set',
      version: 1,
      params: { id: 'prm_w', name: 'width', expr: '15 mm', unitKind: 'length' },
    });
    expect(lengthMm('height', parameterContext(useDocumentStore.getState().document))).toBe(30);
    expect(
      lengthMm(
        (useDocumentStore.getState().document.features[0].params.distance as { expr: string }).expr,
        parameterContext(useDocumentStore.getState().document),
      ),
    ).toBe(15);

    useDocumentStore.getState().dispatch({
      type: 'param.rename',
      version: 1,
      params: { id: 'prm_w', name: 'span' },
    });
    doc = useDocumentStore.getState().document;
    expect(doc.parameters.prm_w.name).toBe('span');
    expect(doc.parameters.prm_h.expr.expr).toBe('span * 2');
    expect((doc.features[0].params.distance as { expr: string }).expr).toBe('span');
    expect(doc.features[0].name).toBe('Width Extrude');
    expect(doc.features[0].params.body).toBe('body_width');
    expect(lengthMm('span', parameterContext(doc))).toBe(15);

    expect(() =>
      useDocumentStore.getState().dispatch({
        type: 'param.delete',
        version: 1,
        params: { id: 'prm_w' },
      }),
    ).toThrow(/used by/);

    useDocumentStore.getState().dispatch({
      type: 'param.rename',
      version: 1,
      params: { id: 'prm_h', name: 'rise' },
    });
    useDocumentStore.getState().dispatch({
      type: 'param.delete',
      version: 1,
      params: { id: 'prm_h' },
    });
    expect(useDocumentStore.getState().document.parameters.prm_h).toBeUndefined();

    useDocumentStore.getState().dispatch({
      type: 'param.set',
      version: 1,
      params: { id: 'prm_a', name: 'alpha', expr: '1', unitKind: 'scalar' },
    });
    useDocumentStore.getState().dispatch({
      type: 'param.reorder',
      version: 1,
      params: { ids: ['prm_a', 'prm_w'] },
    });
    expect(Object.keys(useDocumentStore.getState().document.parameters)).toEqual(['prm_a', 'prm_w']);

    const untouched = reorderParameters(useDocumentStore.getState().document, ['prm_a', 'prm_w']);
    expect(untouched).toBe(useDocumentStore.getState().document);
    expect(countVariableUses(useDocumentStore.getState().document, 'span', 'prm_w')).toBe(1);
    expect(expressionIssue('span', parameterContext(useDocumentStore.getState().document), 'length')).toBeNull();
    expect(expressionIssue('nope', parameterContext(useDocumentStore.getState().document), 'length')).toMatch(/Unknown/);
  });
});
