/**
 * Shared catalog of all toolbar-eligible tools, their real-life category colors,
 * and extra workspace/edit actions (Undo, Redo, Variables, File/Library/Print).
 *
 * Used by SketchToolbar, TouchKeysBar, and ToolbarAddPicker so every toolbar and
 * the "+" picker share the exact same icons, colors, and actions.
 */
import type { ReactNode } from 'react';
import {
  Download,
  FilePlus2,
  FolderUp,
  PackagePlus,
  Puzzle,
  Redo2,
  Save,
  Undo2,
} from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { exportGcadFile, newGcadDocument } from '../core/io/fileActions';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { usePrintProfileStore } from '../session/printProfileStore';
import { usePrintStore } from '../print/printStore';
import { useAssetStore } from '../session/assetStore';
import { useAssetPlaceStore } from '../sketch/assetPlaceSession';
import { sketchSections, type SketchToolDef } from '../sketch/registry';
import { stepTextRedo, stepTextUndo, useTextSession } from '../sketch/textSession';
import { useAppearanceStore } from './appearanceSession';
import { FxMark } from './marks';
import { AssetsIcon, FusionLibraryIcon, PrintIcon, PrintProfilesIcon } from './menuChromeIcons';
import { useSettingsStore } from './settingsStore';
import { usePluginsWindow } from './pluginsWindowStore';
import { cssVar } from './theme';
import { useVariablesWindow } from './variablesStore';

export interface ToolbarCatalogEntry {
  tool: SketchToolDef;
  section: string;
  color: string;
}

const ANALYSIS_TOOL_IDS = new Set([
  'sectionAnalysis',
  'overhangAnalysis',
  'measure',
  'comparator',
  'physics',
  'variables',
]);

export function toolColorFor(toolId: string, section: string): string {
  if (ANALYSIS_TOOL_IDS.has(toolId)) return cssVar('palette-analysis');
  if (section === 'Plugins') return cssVar('palette-plugins');
  if (section === 'Construction') return cssVar('palette-construction');
  if (section === 'Primitives') return cssVar('palette-primitives');
  if (section === 'Solid') return cssVar('palette-solid');
  if (section === 'Constraints') return cssVar('palette-constraints');
  if (section === 'Edit') return cssVar('text');
  if (section === 'File') {
    if (
      toolId === 'file:fusion-library' ||
      toolId === 'file:assets' ||
      toolId === 'file:print-profiles' ||
      toolId === 'file:print'
    ) {
      return cssVar('accent');
    }
    return cssVar('text-secondary');
  }
  return cssVar('palette-sketch');
}

export function runSmartUndo(): void {
  const assetPlace = useAssetPlaceStore.getState();
  if (assetPlace.active && assetPlace.step === 'adjust') {
    assetPlace.undo();
    return;
  }
  if (useTextSession.getState().active) {
    void stepTextUndo();
    return;
  }
  if (useAppearanceStore.getState().active) {
    useAppearanceStore.getState().undo();
    return;
  }
  const doc = useDocumentStore.getState();
  if (doc.undoStack.length > 0) doc.undo();
}

export function runSmartRedo(): void {
  const assetPlace = useAssetPlaceStore.getState();
  if (assetPlace.active && assetPlace.step === 'adjust') {
    assetPlace.redo();
    return;
  }
  if (useTextSession.getState().active) {
    void stepTextRedo();
    return;
  }
  if (useAppearanceStore.getState().active) {
    useAppearanceStore.getState().redo();
    return;
  }
  const doc = useDocumentStore.getState();
  if (doc.redoStack.length > 0) doc.redo();
}

export function useCanUndoRedo(): { canUndo: boolean; canRedo: boolean } {
  const docUndo = useDocumentStore((s) => s.undoStack.length > 0);
  const docRedo = useDocumentStore((s) => s.redoStack.length > 0);
  const assetActive = useAssetPlaceStore((s) => s.active && s.step === 'adjust');
  const assetUndo = useAssetPlaceStore((s) => s.undoStack.length > 0);
  const assetRedo = useAssetPlaceStore((s) => s.redoStack.length > 0);
  const appearanceActive = useAppearanceStore((s) => s.active);
  const appearanceFaces = useAppearanceStore((s) => s.selectedFaces.length > 0);
  const textActive = useTextSession((s) => s.active);

  if (assetActive) return { canUndo: assetUndo, canRedo: assetRedo };
  if (textActive) return { canUndo: true, canRedo: true };
  if (appearanceActive) return { canUndo: docUndo || appearanceFaces, canRedo: docRedo };
  return { canUndo: docUndo, canRedo: docRedo };
}

interface ExtraToolSpec {
  id: string;
  label: string;
  section: 'Edit' | 'Construction' | 'File';
  shortcut?: string;
  color: string;
  icon: ReactNode;
  start: () => void;
}

export function buildExtraToolbarTools(): ToolbarCatalogEntry[] {
  const specs: ExtraToolSpec[] = [
    {
      id: 'edit:undo',
      label: 'Undo',
      section: 'Edit',
      shortcut: 'Ctrl+Z',
      color: cssVar('text'),
      icon: <Undo2 size={15} />,
      start: runSmartUndo,
    },
    {
      id: 'edit:redo',
      label: 'Redo',
      section: 'Edit',
      shortcut: 'Ctrl+Y',
      color: cssVar('text'),
      icon: <Redo2 size={15} />,
      start: runSmartRedo,
    },
    {
      id: 'variables',
      label: 'Variables',
      section: 'Construction',
      color: cssVar('palette-analysis'),
      icon: <FxMark size={15} />,
      start: () => useVariablesWindow.getState().show(),
    },
    {
      id: 'file:new-part',
      label: 'New Part',
      section: 'File',
      color: cssVar('text-secondary'),
      icon: <FilePlus2 size={15} />,
      start: () => void newGcadDocument(),
    },
    {
      id: 'file:import',
      label: 'Import…',
      section: 'File',
      color: cssVar('text-secondary'),
      icon: <FolderUp size={15} />,
      start: () => useSettingsStore.getState().openSettings('import-export', 'import'),
    },
    {
      id: 'file:insert',
      label: 'Insert into Design…',
      section: 'File',
      color: cssVar('text-secondary'),
      icon: <PackagePlus size={15} />,
      start: () => useSettingsStore.getState().openSettings('import-export', 'insert'),
    },
    {
      id: 'file:fusion-library',
      label: 'My Fusion Library…',
      section: 'File',
      color: cssVar('accent'),
      icon: <FusionLibraryIcon size={15} />,
      start: () => void useFusionLibraryStore.getState().openPage(),
    },
    {
      id: 'file:assets',
      label: 'Assets…',
      section: 'File',
      color: cssVar('accent'),
      icon: <AssetsIcon size={15} />,
      start: () => useAssetStore.getState().openPage(),
    },
    {
      id: 'file:plugins',
      label: 'Plugins…',
      section: 'File',
      color: cssVar('palette-plugins'),
      icon: <Puzzle size={15} color={cssVar('palette-plugins')} />,
      start: () => usePluginsWindow.getState().show(),
    },
    {
      id: 'menu:plugins',
      label: 'Plugins Menu',
      section: 'File',
      color: cssVar('palette-plugins'),
      icon: <Puzzle size={15} color={cssVar('palette-plugins')} />,
      start: () => usePluginsWindow.getState().show(),
    },
    {
      id: 'file:print-profiles',
      label: 'Print Profiles…',
      section: 'File',
      color: cssVar('accent'),
      icon: <PrintProfilesIcon size={15} />,
      start: () => usePrintProfileStore.getState().openPage(),
    },
    {
      id: 'file:print',
      label: '3D Print…',
      section: 'File',
      color: cssVar('accent'),
      icon: <PrintIcon size={15} />,
      start: () => usePrintStore.getState().open(),
    },
    {
      id: 'file:export-krno',
      label: 'Export .krno',
      section: 'File',
      color: cssVar('text-secondary'),
      icon: <Save size={15} />,
      start: () => void exportGcadFile(),
    },
    {
      id: 'file:export',
      label: 'Export…',
      section: 'File',
      color: cssVar('text-secondary'),
      icon: <Download size={15} />,
      start: () => useSettingsStore.getState().openSettings('import-export', 'export'),
    },
  ];

  return specs.map((spec) => ({
    tool: {
      id: spec.id,
      label: spec.label,
      section: spec.section,
      family: 'solid',
      shortcut: spec.shortcut,
      icon: spec.icon,
      start: spec.start,
    },
    section: spec.section,
    color: spec.color,
  }));
}

/** Map of every toolbar-eligible tool (CAD + Edit + Variables + File/Library/Print) by id. */
export function buildAllToolbarToolsById(): Map<string, ToolbarCatalogEntry> {
  const map = new Map<string, ToolbarCatalogEntry>();
  for (const sec of sketchSections()) {
    for (const tool of sec.tools) {
      map.set(tool.id, {
        tool,
        section: sec.section,
        color: tool.customColor ?? toolColorFor(tool.id, sec.section),
      });
    }
  }
  for (const extra of buildExtraToolbarTools()) {
    map.set(extra.tool.id, extra);
  }
  return map;
}
