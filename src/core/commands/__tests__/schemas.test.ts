import { describe, expect, it } from 'vitest';
import '../coreCommands';
import '../../../sketch/commands';
import '../../../solid/extrude';
import '../../../solid/revolve';
import '../../../solid/fillet';
import '../../../solid/chamfer';
import '../../../solid/shell';
import '../../../solid/hole';
import '../../../solid/combine';
import '../../../solid/splitBody';
import '../../../solid/mirror';
import '../../../solid/patternRect';
import '../../../solid/patternCirc';
import '../../../solid/removeFaces';
import '../../../construction/planes';
import { globalCommandRegistry } from '../registry';
import { useDocumentStore } from '../store';

const EXPECTED_COMMANDS = [
  'param.set',
  'param.rename',
  'param.delete',
  'param.reorder',
  'feature.delete',
  'feature.update',
  'feature.reorder',
  'sketch.create',
  'sketch.addLine',
  'sketch.addCircle',
  'sketch.addArc',
  'sketch.removeLines',
  'sketch.addConstraint',
  'sketch.removeConstraint',
  'sketch.addDimension',
  'sketch.moveEntities',
  'sketch.toggleConstruction',
  'sketch.reveal',
  'solid.extrude',
  'solid.revolve',
  'solid.fillet',
  'solid.chamfer',
  'solid.shell',
  'solid.hole',
  'solid.combine',
  'solid.splitBody',
  'solid.mirror',
  'solid.patternRect',
  'solid.patternCirc',
  'solid.removeFaces',
  'construction.offsetPlane.create',
  'construction.anglePlane.create',
  'construction.midplane.create',
  'appearance.upsertGroup',
  'appearance.deleteGroup',
];

function assertNoEmptySchemas(node: unknown, path: string): void {
  expect(node, `Schema at ${path} must be an object`).toBeTypeOf('object');
  expect(node, `Schema at ${path} must not be null`).not.toBeNull();
  if (Array.isArray(node)) {
    node.forEach((item, i) => assertNoEmptySchemas(item, `${path}[${i}]`));
    return;
  }
  const obj = node as Record<string, unknown>;
  expect(Object.keys(obj).length, `Empty {} schema at ${path}`).toBeGreaterThan(0);

  if (obj.type === 'object') {
    const hasProps = obj.properties && typeof obj.properties === 'object' && Object.keys(obj.properties).length > 0;
    const hasAdditional = obj.additionalProperties !== undefined;
    expect(hasProps || hasAdditional, `Object schema at ${path} must have properties or additionalProperties`).toBe(true);
    if (obj.properties && typeof obj.properties === 'object') {
      for (const [key, val] of Object.entries(obj.properties as Record<string, unknown>)) {
        assertNoEmptySchemas(val, `${path}.properties.${key}`);
      }
    }
    if (obj.additionalProperties && typeof obj.additionalProperties === 'object') {
      assertNoEmptySchemas(obj.additionalProperties, `${path}.additionalProperties`);
    }
  }
  if (obj.items) assertNoEmptySchemas(obj.items, `${path}.items`);
  if (Array.isArray(obj.prefixItems)) {
    obj.prefixItems.forEach((item, i) => assertNoEmptySchemas(item, `${path}.prefixItems[${i}]`));
  }
  if (Array.isArray(obj.anyOf)) {
    obj.anyOf.forEach((item, i) => assertNoEmptySchemas(item, `${path}.anyOf[${i}]`));
  }
}

describe('command schemas', () => {
  it('exports complete JSON schemas for every registered command including Ref and dryRun', () => {
    const tools = globalCommandRegistry.exportToolSchemas();
    for (const name of EXPECTED_COMMANDS) {
      const tool = tools.find((item) => item.name === name);
      expect(tool, `Missing tool ${name}`).toBeTruthy();
      const params = tool!.parameters as {
        properties: Record<string, unknown>;
        required: string[];
      };
      expect(params.properties.dryRun).toEqual({ type: 'boolean' });
      expect(params.required).not.toContain('dryRun');
      assertNoEmptySchemas(tool!.parameters, name);
    }

    const fillet = tools.find((t) => t.name === 'solid.fillet')!;
    const filletParams = fillet.parameters as {
      properties: { edges: { items: { properties: Record<string, unknown> } } };
    };
    const edgeProps = filletParams.properties.edges.items.properties;
    expect(edgeProps.kind).toEqual({ const: 'topo', type: 'string' });
    expect(edgeProps.name).toEqual({ type: 'string' });
    expect(edgeProps.policy).toEqual({ type: 'string', enum: ['all', 'best', 'ask'] });
    expect(edgeProps.signature).toBeTruthy();

    expect(globalCommandRegistry.get('timeline.rollback')).toBeUndefined();
  });

  it('dryRun executes against a copy and leaves undo stack untouched', () => {
    useDocumentStore.getState().reset();
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_dry', plane: 'xy' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_dry', plane: 'xy', start: [0, 0], length: '20 mm', angle: '0 deg' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_dry', plane: 'xy', start: [20, 0], length: '20 mm', angle: '90 deg' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_dry', plane: 'xy', start: [20, 20], length: '20 mm', angle: '180 deg' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_dry', plane: 'xy', start: [0, 20], length: '20 mm', angle: '270 deg' },
    });

    const lineIds = (useDocumentStore.getState().document.features[0].params.lines as Array<{ id: string }>).map((l) => l.id);
    const beforeUndo = useDocumentStore.getState().undoStack.length;
    const beforeFeatureCount = useDocumentStore.getState().document.features.length;

    const result = useDocumentStore.getState().dryRun({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk_dry', lines: lineIds }],
        distance: '10',
        span: 'one',
        operation: 'new',
      },
    });
    expect(result.ok).toBe(true);
    expect(result.doc.features.length).toBe(beforeFeatureCount + 1);
    expect(useDocumentStore.getState().undoStack.length).toBe(beforeUndo);
    expect(useDocumentStore.getState().document.features.length).toBe(beforeFeatureCount);

    const bad = useDocumentStore.getState().dryRun({
      type: 'feature.delete',
      version: 1,
      params: { id: 'does_not_exist' },
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('does_not_exist');
    expect(useDocumentStore.getState().undoStack.length).toBe(beforeUndo);
  });
});
