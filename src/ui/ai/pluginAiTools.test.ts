import { afterEach, describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../plugins/command';
import { useDocumentStore } from '../../core/commands/store';
import { createNewDocument } from '../../core/document/types';
import { usePluginStore } from '../../plugins/registry';
import { exportAiTools, runCadTool } from './aiTools';

const SAMPLE_USER_PLUGIN = `export default {
  id: 'ai-test-block',
  name: 'AI Test Block',
  version: '1.0.0',
  category: 'Plugins',
  description: 'Simple test block created via AI/MCP tool.',
  inputs: [
    { id: 'size', label: 'Size', type: 'length', default: '25', min: 1 },
  ],
  build(inputs, api) {
    return api.box(inputs.size, inputs.size, inputs.size);
  },
};
`;

const UPDATED_USER_PLUGIN = `export default {
  id: 'ai-test-block',
  name: 'AI Test Block Pro',
  version: '1.1.0',
  category: 'Primitives',
  description: 'Updated test block.',
  inputs: [
    { id: 'size', label: 'Size', type: 'length', default: '30', min: 1 },
    { id: 'height', label: 'Height', type: 'length', default: '15', min: 1 },
  ],
  build(inputs, api) {
    return api.box(inputs.size, inputs.size, inputs.height);
  },
};
`;

afterEach(() => {
  const store = usePluginStore.getState();
  if (store.records.some((r) => r.id === 'ai-test-block')) {
    store.removePlugin('ai-test-block');
  }
  store.resetBuiltInPlugin('box');
});

describe('AI / MCP plugin management tools', () => {
  it('exposes all plugin management tools in exportAiTools()', () => {
    const names = new Set(exportAiTools().map((t) => t.name));
    expect(names.has('plugin.api_docs')).toBe(true);
    expect(names.has('plugin.list')).toBe(true);
    expect(names.has('plugin.get')).toBe(true);
    expect(names.has('plugin.save')).toBe(true);
    expect(names.has('plugin.toggle')).toBe(true);
    expect(names.has('plugin.delete')).toBe(true);
    expect(names.has('plugin.reset')).toBe(true);
  });

  it('returns the full plugin authoring specification from plugin.api_docs', async () => {
    const res = await runCadTool({ name: 'plugin.api_docs', args: {} });
    expect(res.ok).toBe(true);
    expect(res.output).toContain('# Kerno Single-File .js Plugin Spec');
    expect(res.output).toContain('api.box');
    expect(res.output).toContain('api.extrude');
  });

  it('installs, inspects, updates, toggles, and deletes a user plugin', async () => {
    const saved = await runCadTool({
      name: 'plugin.save',
      args: { source: SAMPLE_USER_PLUGIN, fileName: 'ai-test-block.plugin.js' },
    });
    expect(saved.ok).toBe(true);
    expect(saved.output).toContain('Installed plugin "AI Test Block"');

    const listed = await runCadTool({
      name: 'plugin.list',
      args: { includeBuiltIns: false },
    });
    expect(listed.ok).toBe(true);
    const parsedList = JSON.parse(listed.output) as {
      count: number;
      plugins: Array<{ id: string; name: string; inputs: Array<{ id: string }> }>;
    };
    const found = parsedList.plugins.find((p) => p.id === 'ai-test-block');
    expect(found).toBeDefined();
    expect(found?.inputs.map((i) => i.id)).toEqual(['size']);

    const fetched = await runCadTool({
      name: 'plugin.get',
      args: { id: 'ai-test-block' },
    });
    expect(fetched.ok).toBe(true);
    const parsedGet = JSON.parse(fetched.output) as { id: string; source: string };
    expect(parsedGet.id).toBe('ai-test-block');
    expect(parsedGet.source).toContain('AI Test Block');

    const updated = await runCadTool({
      name: 'plugin.save',
      args: { source: UPDATED_USER_PLUGIN },
    });
    expect(updated.ok).toBe(true);
    expect(updated.output).toContain('Updated plugin "AI Test Block Pro"');

    const disabled = await runCadTool({
      name: 'plugin.toggle',
      args: { id: 'ai-test-block', enabled: false },
    });
    expect(disabled.ok).toBe(true);
    expect(usePluginStore.getState().records.find((r) => r.id === 'ai-test-block')?.enabled).toBe(false);

    const deleted = await runCadTool({
      name: 'plugin.delete',
      args: { id: 'ai-test-block' },
    });
    expect(deleted.ok).toBe(true);
    expect(usePluginStore.getState().records.some((r) => r.id === 'ai-test-block')).toBe(false);
  });

  it('returns clear validation errors on invalid plugin source', async () => {
    const res = await runCadTool({
      name: 'plugin.save',
      args: { source: 'export default { id: "BAD ID!", name: "Oops" }' },
    });
    expect(res.ok).toBe(false);
    expect(res.output).toContain('Plugin `id`');
  });

  it('blocks deleting built-in plugins and allows resetting modified built-ins', async () => {
    const delBuiltIn = await runCadTool({
      name: 'plugin.delete',
      args: { id: 'box' },
    });
    expect(delBuiltIn.ok).toBe(false);
    expect(delBuiltIn.output).toContain('built-in plugin');

    const boxGet = await runCadTool({ name: 'plugin.get', args: { id: 'box' } });
    expect(boxGet.ok).toBe(true);
    const boxObj = JSON.parse(boxGet.output) as { source: string };
    const editedSource = boxObj.source.replace("name: 'Box'", "name: 'Custom Box'");
    const editRes = await runCadTool({ name: 'plugin.save', args: { source: editedSource } });
    expect(editRes.ok).toBe(true);
    expect(usePluginStore.getState().records.find((r) => r.id === 'box')?.name).toBe('Custom Box');

    const resetRes = await runCadTool({ name: 'plugin.reset', args: { id: 'box' } });
    expect(resetRes.ok).toBe(true);
    expect(usePluginStore.getState().records.find((r) => r.id === 'box')?.name).toBe('Box');
  });

  it('allows body.rename and body.delete on plugin.feature bodies created without explicit params.body', () => {
    const store = useDocumentStore.getState();
    store.reset(createNewDocument('Plugin Body Test'));
    const featId = 'feat_plugin_body_test';
    store.dispatch({
      type: 'plugin.feature',
      version: 1,
      params: {
        id: featId,
        pluginId: 'box',
        pluginName: 'Box',
        values: { length: '20', width: '20', height: '10', operation: 'new_body' },
      },
    });

    const bodyId = `body_${featId}`;
    useDocumentStore.getState().dispatch({
      type: 'body.rename',
      version: 1,
      params: { id: bodyId, name: 'My Grille' },
    });
    expect(useDocumentStore.getState().document.bodies[bodyId]?.name).toBe('My Grille');

    useDocumentStore.getState().dispatch({
      type: 'body.delete',
      version: 1,
      params: { id: bodyId },
    });
    expect(
      useDocumentStore
        .getState()
        .document.features.some((f) => f.type === 'solid.removeBody' && f.params.body === bodyId),
    ).toBe(true);
  });
});
