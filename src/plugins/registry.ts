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
import { SAMPLE_CYLINDER_PLUGIN_ID, SAMPLE_CYLINDER_PLUGIN_SOURCE } from './sampleCylinderPlugin';
import { SAMPLE_SPHERE_PLUGIN_ID, SAMPLE_SPHERE_PLUGIN_SOURCE } from './sampleSpherePlugin';
import { SAMPLE_TORUS_PLUGIN_ID, SAMPLE_TORUS_PLUGIN_SOURCE } from './sampleTorusPlugin';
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

function SpherePluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('circle', {
      cx: 8,
      cy: 8,
      r: 5.6,
      fill: 'currentColor',
      fillOpacity: 0.16,
      stroke: 'currentColor',
      strokeWidth: 1.25,
    }),
    React.createElement('ellipse', {
      cx: 8,
      cy: 8,
      rx: 5.6,
      ry: 2.1,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.05,
      strokeOpacity: 0.85,
    }),
    React.createElement('ellipse', {
      cx: 8,
      cy: 8,
      rx: 2.3,
      ry: 5.6,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 0.95,
      strokeOpacity: 0.55,
    }),
  );
}

function CylinderPluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('ellipse', {
      cx: 8,
      cy: 4.2,
      rx: 4.8,
      ry: 2.1,
      fill: 'currentColor',
      fillOpacity: 0.18,
      stroke: 'currentColor',
      strokeWidth: 1.25,
    }),
    React.createElement('path', {
      d: 'M3.2 4.2 V11.8 A4.8 2.1 0 0 0 12.8 11.8 V4.2',
      fill: 'currentColor',
      fillOpacity: 0.1,
      stroke: 'currentColor',
      strokeWidth: 1.25,
      strokeLinejoin: 'round',
    }),
  );
}

function TorusPluginIcon() {
  return React.createElement(
    'svg',
    { width: 18, height: 18, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
    React.createElement('ellipse', {
      cx: 8,
      cy: 8.2,
      rx: 6,
      ry: 3.6,
      fill: 'currentColor',
      fillOpacity: 0.16,
      stroke: 'currentColor',
      strokeWidth: 1.25,
    }),
    React.createElement('ellipse', {
      cx: 8,
      cy: 8.2,
      rx: 2.3,
      ry: 1.2,
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.15,
    }),
  );
}

const BUILTIN_PRIMITIVE_IDS = new Set([
  SAMPLE_BOX_PLUGIN_ID,
  SAMPLE_CYLINDER_PLUGIN_ID,
  SAMPLE_SPHERE_PLUGIN_ID,
  SAMPLE_TORUS_PLUGIN_ID,
]);

const compiledById = new Map<string, KernoPluginDef>();
const registeredToolIds = new Set<string>();

function toolIdForPlugin(pluginId: string): string {
  // Built-in core primitive plugins keep their canonical tool IDs so toolbars, shortcuts,
  // and `S`-menu entries work seamlessly with zero duplication.
  if (BUILTIN_PRIMITIVE_IDS.has(pluginId)) return pluginId;
  return `plugin:${pluginId}`;
}

function iconForPlugin(pluginId: string): React.ReactElement {
  if (pluginId === SAMPLE_SPHERE_PLUGIN_ID) return React.createElement(SpherePluginIcon);
  if (pluginId === SAMPLE_CYLINDER_PLUGIN_ID) return React.createElement(CylinderPluginIcon);
  if (pluginId === SAMPLE_TORUS_PLUGIN_ID) return React.createElement(TorusPluginIcon);
  return React.createElement(DefaultPluginIcon);
}

function featureTypeForPlugin(pluginId: string): string {
  if (pluginId === SAMPLE_BOX_PLUGIN_ID) return 'solid.box';
  if (pluginId === SAMPLE_CYLINDER_PLUGIN_ID) return 'solid.cylinder';
  if (pluginId === SAMPLE_SPHERE_PLUGIN_ID) return 'solid.sphere';
  if (pluginId === SAMPLE_TORUS_PLUGIN_ID) return 'solid.torus';
  return 'plugin.feature';
}

function buildDefaultRecords(): StoredPluginRecord[] {
  const specs = [
    { source: SAMPLE_BOX_PLUGIN_SOURCE, fileName: 'box.plugin.js' },
    { source: SAMPLE_CYLINDER_PLUGIN_SOURCE, fileName: 'cylinder.plugin.js' },
    { source: SAMPLE_SPHERE_PLUGIN_SOURCE, fileName: 'sphere.plugin.js' },
    { source: SAMPLE_TORUS_PLUGIN_SOURCE, fileName: 'torus.plugin.js' },
  ];
  const now = new Date().toISOString();
  return specs.map(({ source, fileName }) => {
    const def = compilePluginSource(source);
    return {
      id: def.id,
      name: def.name,
      version: def.version ?? '1.0.0',
      category: def.category ?? 'Plugins',
      description: def.description ?? '',
      enabled: true,
      builtIn: true,
      fileName,
      source,
      updatedAt: now,
    };
  });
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
        icon: iconForPlugin(def.id),
        start: () => usePluginToolStore.getState().open(def.id),
        featureType: featureTypeForPlugin(def.id),
        edit: (feature) => usePluginToolStore.getState().edit(feature),
        highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
        gesture: pluginGesture,
        enterOrder:
          def.id === SAMPLE_BOX_PLUGIN_ID
            ? 148
            : def.id === SAMPLE_TORUS_PLUGIN_ID
              ? 147
              : def.id === SAMPLE_CYLINDER_PLUGIN_ID
                ? 146
                : def.id === SAMPLE_SPHERE_PLUGIN_ID
                  ? 145
                  : 160,
        dismissOrder:
          def.id === SAMPLE_BOX_PLUGIN_ID
            ? 88
            : def.id === SAMPLE_TORUS_PLUGIN_ID
              ? 87
              : def.id === SAMPLE_CYLINDER_PLUGIN_ID
                ? 86
                : def.id === SAMPLE_SPHERE_PLUGIN_ID
                  ? 85
                  : 95,
        enter: () => {
          const s = usePluginToolStore.getState();
          if (!s.active) return false;
          s.commit();
          return true;
        },
        dismiss: () => {
          const s = usePluginToolStore.getState();
          if (!s.active) return false;
          if (s.cancelHelperLine()) return true;
          s.close();
          return true;
        },
      });
    } catch {
      // Keep record visible in Plugins UI with error; don't break other tools
    }
  }

  for (const tid of [...registeredToolIds]) {
    const pid = BUILTIN_PRIMITIVE_IDS.has(tid) ? tid : tid.replace(/^plugin:/, '');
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
    const defaults = buildDefaultRecords();
    const defaultById = new Map(defaults.map((d) => [d.id, d]));
    // Migrate any earlier `sample-box` starter record into the canonical built-in plugins
    const cleaned = stored.filter((r) => !(r.id === 'sample-box' && r.builtIn));
    let merged = cleaned.map((r) => {
      const defRec = defaultById.get(r.id);
      return defRec && r.builtIn && r.version !== defRec.version
        ? { ...defRec, enabled: r.enabled }
        : r;
    });
    for (const defRec of defaults) {
      if (!merged.some((r) => r.id === defRec.id)) {
        merged = [defRec, ...merged];
      }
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
    const defaults = buildDefaultRecords();
    const defaultIds = new Set(defaults.map((d) => d.id));
    const userOnly = get().records.filter((r) => !defaultIds.has(r.id));
    const next = [...defaults, ...userOnly];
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
