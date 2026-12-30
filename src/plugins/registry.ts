/**
 * Main-thread plugin registry store (`src/plugins/registry.ts`).
 *
 * Manages built-in + user-installed `.js` plugins, persists them to OPFS,
 * registers/unregisters them in `src/sketch/registry.ts` (for `S`-menu, Timeline
 * edit/highlight, and Enter/Esc), and syncs enabled plugin sources to the Geometry Worker.
 */
import React from 'react';
import { create } from 'zustand';
import { useKernelStore } from '../kernel/client';
import { geometryOwnedBy, registerSketchTool, unregisterSketchTool } from '../sketch/registry';
import { compilePluginSource } from './loader';
import { pluginGesture } from './pluginGesture';
import { SAMPLE_BOX_PLUGIN_ID, SAMPLE_BOX_PLUGIN_SOURCE } from './sampleBoxPlugin';
import { setPluginDefLookup, usePluginToolStore } from './session';
import { loadStoredPlugins, saveStoredPlugins } from './storage';
import type { KernoPluginDef, StoredPluginRecord } from './types';

function DefaultPluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('path', {
      d: 'M8 2 13.5 5.1v5.8L8 14 2.5 10.9V5.1L8 2Z',
      fill: 'currentColor',
      fillOpacity: 0.16,
      stroke: 'currentColor',
      strokeWidth: 1.25,
      strokeLinejoin: 'round',
    }),
    React.createElement('path', {
      d: 'M2.5 5.1 8 8.2l5.5-3.1M8 8.2V14',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.15,
      strokeLinecap: 'round',
    }),
  );
}

const compiledById = new Map<string, KernoPluginDef>();
const registeredToolIds = new Set<string>();

function toolIdForPlugin(pluginId: string): string {
  // Built-in core primitive plugins keep their canonical tool IDs so toolbars, shortcuts,
  // and `S`-menu entries work seamlessly with zero duplication.
  if (pluginId === SAMPLE_BOX_PLUGIN_ID) return 'box';
  return `plugin:${pluginId}`;
}

function buildDefaultRecords(): StoredPluginRecord[] {
  const sample = compilePluginSource(SAMPLE_BOX_PLUGIN_SOURCE);
  return [
    {
      id: sample.id,
      name: sample.name,
      version: sample.version ?? '1.0.0',
      category: sample.category ?? 'Plugins',
      description: sample.description ?? '',
      enabled: true,
      builtIn: true,
      fileName: 'sample-box.plugin.js',
      source: SAMPLE_BOX_PLUGIN_SOURCE,
      updatedAt: new Date().toISOString(),
    },
  ];
}

function syncRegisteredToolsAndWorker(records: readonly StoredPluginRecord[]): void {
  // Unregister any previously registered plugin tools that are now disabled or removed
  const nextEnabledIds = new Set<string>();
  const workerPayloads: { id: string; source: string }[] = [];

  for (const rec of records) {
    if (!rec.enabled) continue;
    try {
      const def = compilePluginSource(rec.source);
      compiledById.set(def.id, def);
      nextEnabledIds.add(def.id);
      workerPayloads.push({ id: def.id, source: rec.source });

      const tid = toolIdForPlugin(def.id);
      registeredToolIds.add(tid);
      registerSketchTool({
        id: tid,
        label: def.name,
        section: def.category || 'Plugins',
        family: 'primitives',
        icon: React.createElement(DefaultPluginIcon),
        start: () => usePluginToolStore.getState().open(def.id),
        featureType: def.id === SAMPLE_BOX_PLUGIN_ID ? 'solid.box' : 'plugin.feature',
        edit: (feature) => usePluginToolStore.getState().edit(feature),
        highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
        gesture: pluginGesture,
        enterOrder: def.id === SAMPLE_BOX_PLUGIN_ID ? 148 : 160,
        dismissOrder: def.id === SAMPLE_BOX_PLUGIN_ID ? 88 : 95,
        enter: () => {
          const s = usePluginToolStore.getState();
          if (!s.active) return false;
          s.commit();
          return true;
        },
        dismiss: () => {
          const s = usePluginToolStore.getState();
          if (!s.active) return false;
          s.close();
          return true;
        },
      });
    } catch {
      // Keep record visible in Plugins UI with error; don't break other tools
    }
  }

  for (const tid of [...registeredToolIds]) {
    const pid = tid === 'box' ? SAMPLE_BOX_PLUGIN_ID : tid.replace(/^plugin:/, '');
    if (!nextEnabledIds.has(pid)) {
      unregisterSketchTool(tid);
      registeredToolIds.delete(tid);
      compiledById.delete(pid);
    }
  }

  useKernelStore.getState().syncPlugins(workerPayloads);
}

setPluginDefLookup((id) => compiledById.get(id) ?? null);

export interface PluginStoreState {
  initialized: boolean;
  records: StoredPluginRecord[];
  initPlugins: () => Promise<void>;
  installFromSource: (source: string, fileName?: string) => StoredPluginRecord;
  togglePlugin: (id: string, enabled: boolean) => void;
  removePlugin: (id: string) => void;
  resetSamplePlugin: () => void;
}

export const usePluginStore = create<PluginStoreState>((set, get) => ({
  initialized: false,
  records: buildDefaultRecords(),

  initPlugins: async () => {
    if (get().initialized) return;
    const stored = await loadStoredPlugins();
    const defaultSample = buildDefaultRecords()[0]!;
    // Migrate any earlier `sample-box` starter record into the canonical `box` built-in plugin
    const cleaned = stored.filter((r) => !(r.id === 'sample-box' && r.builtIn));
    let merged = cleaned.map((r) =>
      r.id === SAMPLE_BOX_PLUGIN_ID && r.builtIn && r.version !== defaultSample.version
        ? { ...defaultSample, enabled: r.enabled }
        : r,
    );
    if (!merged.some((r) => r.id === SAMPLE_BOX_PLUGIN_ID)) {
      merged = [defaultSample, ...merged];
    }
    syncRegisteredToolsAndWorker(merged);
    set({ initialized: true, records: merged });
  },

  installFromSource: (source, fileName) => {
    const def = compilePluginSource(source);
    const now = new Date().toISOString();
    const prev = get().records;
    const existing = prev.find((r) => r.id === def.id);
    const record: StoredPluginRecord = {
      id: def.id,
      name: def.name,
      version: def.version ?? '1.0.0',
      category: def.category ?? 'Plugins',
      description: def.description ?? '',
      enabled: true,
      builtIn: existing?.builtIn ?? false,
      fileName: fileName ?? existing?.fileName ?? `${def.id}.plugin.js`,
      source,
      updatedAt: now,
    };
    const next = existing
      ? prev.map((r) => (r.id === def.id ? record : r))
      : [...prev, record];
    syncRegisteredToolsAndWorker(next);
    set({ records: next });
    void saveStoredPlugins(next);
    return record;
  },

  togglePlugin: (id, enabled) => {
    const next = get().records.map((r) => (r.id === id ? { ...r, enabled } : r));
    syncRegisteredToolsAndWorker(next);
    set({ records: next });
    void saveStoredPlugins(next);
  },

  removePlugin: (id) => {
    const activeState = usePluginToolStore.getState();
    if (activeState.active && activeState.pluginId === id) {
      activeState.close();
    }
    const next = get().records.filter((r) => r.id !== id);
    syncRegisteredToolsAndWorker(next);
    set({ records: next });
    void saveStoredPlugins(next);
  },

  resetSamplePlugin: () => {
    const sample = buildDefaultRecords()[0]!;
    const prev = get().records;
    const next = prev.some((r) => r.id === sample.id)
      ? prev.map((r) => (r.id === sample.id ? sample : r))
      : [sample, ...prev];
    syncRegisteredToolsAndWorker(next);
    set({ records: next });
    void saveStoredPlugins(next);
  },
}));

// Always keep a hidden host entry for `plugin.feature` so Timeline edit/highlight works
// for every plugin feature even when only built-in primitive plugins (like Box) are active.
registerSketchTool({
  id: '__plugin_feature_host',
  label: 'Plugin',
  section: 'Plugins',
  family: 'primitives',
  hidden: true,
  icon: React.createElement(DefaultPluginIcon),
  start: () => {},
  featureType: 'plugin.feature',
  edit: (feature) => usePluginToolStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
});

// Register the built-in starter plugin immediately on module load so it's available right away.
syncRegisteredToolsAndWorker(usePluginStore.getState().records);
