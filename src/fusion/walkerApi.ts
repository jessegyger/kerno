/**
 * Browser-side AI control surface for Kerno's Fusion Sketch Walker.
 * Installed on `window.__KERNO_FUSION_WALKER__` so in-app AI or browser automation
 * can list library designs, load a design, step/run/reset the walker, and read errors.
 */
import { useFusionImportStore } from './importSession';
import { useFusionLibraryStore } from './fusionLibraryStore';
import { readOpfsLibraryFile, readOpfsLibraryIndex } from './fusionLibraryStorage';
import { extractManifestFromExport } from './walkerEngine';

export interface KernoFusionWalkerApi {
  listDesigns: () => Promise<Array<{ key: string; name: string; project: string; hasDump: boolean; hasManifest: boolean; hasStep: boolean }>>;
  loadFromLibrary: (keyOrName: string) => Promise<{ ok: boolean; designName?: string; stepCount?: number; error?: string }>;
  stepNext: () => Promise<unknown>;
  runAll: () => Promise<unknown>;
  reset: () => void;
  getState: () => {
    open: boolean;
    designName: string | null;
    totalSteps: number;
    cursor: number;
    applied: number;
    errors: Array<{ index: number; id: string; name: string; type: string; message?: string }>;
    warnings: Array<{ index: number; id: string; name: string; type: string; message?: string }>;
  };
}

export function installFusionWalkerApi(): KernoFusionWalkerApi {
  const api: KernoFusionWalkerApi = {
    async listDesigns() {
      const idx = (await readOpfsLibraryIndex()) ?? useFusionLibraryStore.getState().library;
      return Object.values(idx.designs ?? {})
        .map((d) => ({
          key: d.key,
          name: d.name,
          project: d.project ?? '',
          hasDump: Boolean(d.hasDump || d.files?.['dump.json']),
          hasManifest: Boolean(d.hasManifest || d.files?.['manifest.json']),
          hasStep: Boolean(d.hasStep || d.files?.['model.step']),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async loadFromLibrary(keyOrName: string) {
      const idx = (await readOpfsLibraryIndex()) ?? useFusionLibraryStore.getState().library;
      const q = keyOrName.toLowerCase();
      const entries = Object.values(idx.designs ?? {});
      const match =
        idx.designs?.[keyOrName] ??
        entries.find((e) => e.key.toLowerCase() === q) ??
        entries.find((e) => e.name.toLowerCase() === q) ??
        entries.find((e) => e.name.toLowerCase().includes(q));
      if (!match) return { ok: false, error: `No library design matching "${keyOrName}".` };

      const bytes =
        (await readOpfsLibraryFile(match.key, 'dump.json')) ??
        (await readOpfsLibraryFile(match.key, 'manifest.json'));
      if (!bytes) return { ok: false, error: `Design "${match.name}" has no dump.json or manifest.json.` };

      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      const { manifest } = extractManifestFromExport(parsed);
      const imp = useFusionImportStore.getState();
      imp.openWindow();
      imp.loadManifestText(JSON.stringify(manifest));
      await imp.startImport();
      return { ok: true, designName: manifest.source.designName, stepCount: manifest.steps.length };
    },

    async stepNext() {
      await useFusionImportStore.getState().next();
      return api.getState();
    },

    async runAll() {
      await useFusionImportStore.getState().runAuto();
      return api.getState();
    },

    reset() {
      void useFusionImportStore.getState().startOver();
    },

    getState() {
      const s = useFusionImportStore.getState();
      const errors = s.steps
        .filter((st) => st.status === 'error')
        .map((st) => ({ index: st.index, id: st.stepId, name: st.label, type: st.type, message: st.message }));
      const warnings = s.steps
        .filter((st) => st.status === 'warning')
        .map((st) => ({ index: st.index, id: st.stepId, name: st.label, type: st.type, message: st.message }));
      const applied = s.steps.filter((st) => st.status === 'applied').length;
      return {
        open: s.open,
        designName: s.manifest?.source.designName ?? null,
        totalSteps: s.steps.length,
        cursor: s.cursor,
        applied,
        errors,
        warnings,
      };
    },
  };

  if (typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>).__KERNO_FUSION_WALKER__ = api;
  }
  return api;
}
