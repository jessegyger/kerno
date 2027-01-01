/**
 * Floating Plugins Window (`src/ui/PluginsWindow.tsx`).
 *
 * Uses Kerno's shared `ToolHudShell` floating/dockable window chrome so users can
 * install, drag-and-drop, create, edit, fork, reset, and live-test `.js` plugins
 * right beside the 3D viewport.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import {
  BookOpen,
  Check,
  Code2,
  Copy,
  Download,
  GitFork,
  Play,
  Plus,
  Puzzle,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  computePluginLineDiff,
  defaultIconSvgForPlugin,
  getBuiltInUpdateInfo,
  getDefaultBuiltInSource,
  iconForPlugin,
  isBuiltInModified,
  usePluginStore,
} from '../plugins/registry';
import { compilePluginSource } from '../plugins/loader';
import { usePluginToolStore } from '../plugins/session';
import {
  KERNO_PLUGIN_AI_SPEC,
  PLUGIN_API_DOCS,
  PLUGIN_STARTER_TEMPLATES,
  type PluginApiDocEntry,
  type PluginStarterTemplate,
} from '../plugins/templates';
import type { StoredPluginRecord } from '../plugins/types';
import { registerPaletteAction } from './paletteActions';
import { usePluginsWindow } from './pluginsWindowStore';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import { toast } from './Toast';
import { ToolHudShell } from './ToolHudShell';

function PluginsGlyph({ size = 14 }: { size?: number }) {
  return (
    <span style={{ display: 'inline-flex', color: cssVar('palette-plugins') }}>
      <Puzzle size={size} strokeWidth={1.8} />
    </span>
  );
}

registerPaletteAction({
  id: 'plugins',
  label: 'Plugins',
  section: 'Tools',
  keywords: ['plugins', 'plugin', 'extensions', 'scripts', 'js', 'custom', 'manager'],
  icon: <PluginsGlyph />,
  run: () => usePluginsWindow.getState().show(),
});

registerPaletteAction({
  id: 'settings',
  label: 'Settings',
  section: 'Tools',
  keywords: ['settings', 'preferences', 'options', 'config', 'theme', 'keybindings', 'shortcuts'],
  run: () => useSettingsStore.getState().openSettings(),
});

function resolveCategoryHex(category: string): string {
  const token =
    category === 'Solid'
      ? '--gcad-palette-solid'
      : category === 'Primitives'
        ? '--gcad-palette-primitives'
        : category === 'Construction'
          ? '--gcad-palette-construction'
          : category === 'Sketch'
            ? '--gcad-palette-sketch'
            : '--gcad-palette-plugins';
  if (typeof document !== 'undefined') {
    const val = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    if (/^#[0-9a-fA-F]{6}$/.test(val)) return val;
  }
  switch (category) {
    case 'Solid':
      return '#f3dca2';
    case 'Primitives':
      return '#34d399';
    case 'Construction':
      return '#fb923c';
    case 'Sketch':
      return '#7dd3fc';
    default:
      return '#818cf8';
  }
}

function categoryAccentColor(category: string, customColor?: string): string {
  if (customColor && /^#[0-9a-fA-F]{3,8}$/.test(customColor)) return customColor;
  switch (category) {
    case 'Solid':
      return cssVar('palette-solid');
    case 'Primitives':
      return cssVar('palette-primitives');
    case 'Construction':
      return cssVar('palette-construction');
    case 'Sketch':
      return cssVar('palette-sketch');
    default:
      return cssVar('palette-plugins');
  }
}

function patchJsStringProp(source: string, prop: string, value: string | null): string {
  const escaped = value === null ? '' : JSON.stringify(value);
  const propRe = new RegExp(`(^|\\n)([ \\t]*${prop}\\s*:\\s*)(?:'(?:\\\\.|[^'\\\\])*'|"(?:\\\\.|[^"\\\\])*"|\`(?:\\\\.|[^\`\\\\])*\`)\\s*,?`);
  if (propRe.test(source)) {
    if (value === null) {
      return source.replace(propRe, '$1');
    }
    return source.replace(propRe, `$1$2${escaped},`);
  }
  if (value === null) return source;
  // Insert right after `name:` (or after `id:` or opening `{`).
  const anchorRe = /(name\s*:\s*(?:'[^']*'|"[^"]*")\s*,?)/;
  if (anchorRe.test(source)) {
    return source.replace(anchorRe, `$1\n  ${prop}: ${escaped},`);
  }
  return source.replace(/export\s+default\s*\{/, `export default {\n  ${prop}: ${escaped},`);
}

function normalizeDroppedSvg(raw: string): string | null {
  const cleaned = raw
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .trim();
  if (!cleaned.startsWith('<svg')) return null;
  // Ensure clean 18x18 scaling inside Kerno toolbars & lists.
  return cleaned.replace(
    /<svg\b([^>]*)>/i,
    (_m, attrs: string) => {
      const stripped = attrs
        .replace(/\bwidth\s*=\s*["'][^"']*["']/gi, '')
        .replace(/\bheight\s*=\s*["'][^"']*["']/gi, '')
        .trim();
      return `<svg width="18" height="18"${stripped ? ` ${stripped}` : ''}>`;
    },
  );
}

const PLUGIN_CATEGORY_OPTIONS = ['Primitives', 'Solid', 'Construction', 'Sketch', 'Custom'] as const;

type PluginFilterTab = 'All' | 'Custom' | 'Solid' | 'Primitives' | 'Construction' | 'Sketch';
const PLUGIN_FILTER_TABS: readonly { id: PluginFilterTab; label: string; category: string }[] = [
  { id: 'All', label: 'All', category: 'Plugins' },
  { id: 'Custom', label: 'Custom', category: 'Plugins' },
  { id: 'Solid', label: 'Solid', category: 'Solid' },
  { id: 'Primitives', label: 'Primitives', category: 'Primitives' },
  { id: 'Construction', label: 'Construction', category: 'Construction' },
  { id: 'Sketch', label: 'Sketch', category: 'Sketch' },
];

function matchesPluginFilterTab(rec: StoredPluginRecord, tab: PluginFilterTab): boolean {
  if (tab === 'All') return true;
  if (tab === 'Custom') {
    return (
      !rec.builtIn ||
      rec.category === 'Plugins' ||
      rec.category === 'Custom' ||
      (rec.category !== 'Solid' &&
        rec.category !== 'Primitives' &&
        rec.category !== 'Construction' &&
        rec.category !== 'Sketch')
    );
  }
  return rec.category === tab;
}

export function PluginsWindow() {
  const open = usePluginsWindow((s) => s.open);
  const close = usePluginsWindow((s) => s.close);
  const editingPluginId = usePluginsWindow((s) => s.editingPluginId);

  const records = usePluginStore((s) => s.records);
  const installFromSource = usePluginStore((s) => s.installFromSource);
  const togglePlugin = usePluginStore((s) => s.togglePlugin);
  const removePlugin = usePluginStore((s) => s.removePlugin);
  const resetBuiltInPlugin = usePluginStore((s) => s.resetBuiltInPlugin);
  const forkAndUpdateBuiltIn = usePluginStore((s) => s.forkAndUpdateBuiltIn);
  const duplicatePlugin = usePluginStore((s) => s.duplicatePlugin);
  const resetBuiltInPlugins = usePluginStore((s) => s.resetBuiltInPlugins);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const svgInputRef = useRef<HTMLInputElement>(null);
  const [svgDragOver, setSvgDragOver] = useState(false);
  const [svgZoomOpen, setSvgZoomOpen] = useState(false);
  const [svgZoomScale, setSvgZoomScale] = useState(14);
  const [activeTab, setActiveTab] = useState<'list' | 'editor' | 'icon' | 'docs'>('list');
  const [categoryTab, setCategoryTab] = useState<PluginFilterTab>('All');
  const [selectedPluginId, setSelectedPluginId] = useState<string | null>(null);
  const [hoveredPluginId, setHoveredPluginId] = useState<string | null>(null);
  const [diffPluginId, setDiffPluginId] = useState<string | null>(null);
  const pushedHistoryRef = useRef(false);
  const [search, setSearch] = useState('');
  const [docsSearch, setDocsSearch] = useState('');
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [editorRecordId, setEditorRecordId] = useState<string | null>(null);
  const [editingFileName, setEditingFileName] = useState('my-plugin.plugin.js');
  const [draftCode, setDraftCode] = useState(PLUGIN_STARTER_TEMPLATES[0]!.source);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [copiedSpec, setCopiedSpec] = useState(false);

  useEffect(() => {
    if (!open || !editingPluginId) return;
    const rec = records.find((r) => r.id === editingPluginId);
    if (rec) {
      setSelectedPluginId(rec.id);
      setEditorRecordId(rec.id);
      setEditingFileName(rec.fileName ?? `${rec.id}.plugin.js`);
      setDraftCode(rec.source);
      setActiveTab('editor');
      setError(null);
    }
    usePluginsWindow.setState({ editingPluginId: null });
  }, [open, editingPluginId, records]);

  // Browser Back button inside a plugin's Code / Icon / Docs subview returns to the Plugins list.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (open && activeTab !== 'list') {
      if (!pushedHistoryRef.current) {
        try {
          window.history.pushState({ ...(window.history.state ?? {}), kernoPluginSubView: true }, '');
          pushedHistoryRef.current = true;
        } catch {
          // ignore restricted history environments
        }
      }
    } else if (!open) {
      pushedHistoryRef.current = false;
    }
  }, [open, activeTab]);

  useEffect(() => {
    if (typeof window === 'undefined' || !open) return;
    const onPopState = () => {
      if (activeTab !== 'list') {
        pushedHistoryRef.current = false;
        setActiveTab('list');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [open, activeTab]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter((r) => {
      if (!matchesPluginFilterTab(r, categoryTab)) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q)
      );
    });
  }, [records, search, categoryTab]);

  const categoryCounts = useMemo(() => {
    const counts = new Map<PluginFilterTab, number>();
    for (const tab of PLUGIN_FILTER_TABS) {
      counts.set(tab.id, records.filter((r) => matchesPluginFilterTab(r, tab.id)).length);
    }
    return counts;
  }, [records]);

  const builtInRecords = useMemo(() => filtered.filter((r) => r.builtIn), [filtered]);
  const userRecords = useMemo(() => filtered.filter((r) => !r.builtIn), [filtered]);
  const anyBuiltInModified = useMemo(() => records.some((r) => isBuiltInModified(r)), [records]);
  const filteredDocs = useMemo(() => {
    const q = docsSearch.trim().toLowerCase();
    if (!q) return PLUGIN_API_DOCS;
    return PLUGIN_API_DOCS.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        d.signature.toLowerCase().includes(q) ||
        d.summary.toLowerCase().includes(q) ||
        d.section.toLowerCase().includes(q) ||
        d.keywords.some((k) => k.toLowerCase().includes(q)),
    );
  }, [docsSearch]);
  const groupedDocs = useMemo(() => {
    const groups: { section: PluginApiDocEntry['section']; items: PluginApiDocEntry[] }[] = [];
    const order: PluginApiDocEntry['section'][] = [
      'Inputs',
      '3D Gizmos',
      'Geometry API',
      'Booleans & Transforms',
    ];
    for (const sec of order) {
      const items = filteredDocs.filter((d) => d.section === sec);
      if (items.length > 0) groups.push({ section: sec, items });
    }
    return groups;
  }, [filteredDocs]);

  const draftMeta = useMemo(() => {
    try {
      const def = compilePluginSource(draftCode);
      return {
        id: def.id,
        category: def.category ?? 'Primitives',
        color: def.color,
        iconSvg: def.iconSvg,
      };
    } catch {
      return {
        id: editorRecordId ?? 'custom',
        category: 'Primitives',
        color: undefined as string | undefined,
        iconSvg: undefined as string | undefined,
      };
    }
  }, [draftCode, editorRecordId]);

  if (!open) return null;

  const handleLoadFile = async (file: File) => {
    setError(null);
    try {
      const text = await file.text();
      if (file.name.toLowerCase().endsWith('.svg')) {
        if (activeTab === 'editor' || activeTab === 'icon') {
          await applySvgFile(file);
        } else {
          setError('Open a plugin in the Editor or Icon SVG tab first, then drop an .svg icon.');
        }
        return;
      }
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(text) as {
          kind?: string;
          plugins?: Array<{ source?: string; fileName?: string; enabled?: boolean }>;
        };
        if (parsed?.kind !== 'kerno-plugins-backup' || !Array.isArray(parsed.plugins)) {
          throw new Error('Not a valid Kerno plugins backup (.json) file.');
        }
        let count = 0;
        for (const entry of parsed.plugins) {
          if (typeof entry.source === 'string' && entry.source.trim()) {
            const rec = installFromSource(entry.source, entry.fileName);
            if (entry.enabled === false) togglePlugin(rec.id, false);
            count += 1;
          }
        }
        toast(`Restored ${count} plugins from backup`);
        return;
      }
      const installed = installFromSource(text, file.name);
      toast(`Loaded plugin "${installed.name}" (${installed.id})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files ?? []).filter(
      (f) => f.name.endsWith('.js') || f.name.endsWith('.mjs'),
    );
    if (files.length === 0) {
      setError('Drop a `.js` or `.mjs` plugin file to install.');
      return;
    }
    for (const f of files) void handleLoadFile(f);
  };

  const handleNewFromTemplate = (tpl: PluginStarterTemplate) => {
    setTemplateMenuOpen(false);
    setError(null);
    setEditorRecordId(null);
    setEditingFileName(tpl.fileName);
    setDraftCode(tpl.source);
    setActiveTab('editor');
  };

  const handleEditRecord = (rec: StoredPluginRecord) => {
    setError(null);
    setEditorRecordId(rec.id);
    setEditingFileName(rec.fileName ?? `${rec.id}.plugin.js`);
    setDraftCode(rec.source);
    setActiveTab('editor');
  };

  const handleSaveEditor = (runAfter: boolean) => {
    setError(null);
    try {
      const installed = installFromSource(draftCode, editingFileName);
      setEditorRecordId(installed.id);
      toast(`Saved "${installed.name}"`);
      if (runAfter) {
        usePluginToolStore.getState().open(installed.id);
      } else {
        setActiveTab('list');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportRecord = (rec: StoredPluginRecord) => {
    const blob = new Blob([rec.source], { type: 'text/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = rec.fileName ?? `${rec.id}.plugin.js`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleRunPlugin = (rec: StoredPluginRecord) => {
    if (!rec.enabled) togglePlugin(rec.id, true);
    usePluginToolStore.getState().open(rec.id);
  };

  const handleForkRecord = (rec: StoredPluginRecord) => {
    setError(null);
    const forked = duplicatePlugin(rec.id);
    if (forked) {
      toast(`Forked "${forked.name}"`);
      handleEditRecord(forked);
    }
  };

  const handleForkAndUpdate = (id: string) => {
    setError(null);
    const res = forkAndUpdateBuiltIn(id);
    if (res) {
      setDiffPluginId(null);
      toast(`Saved "${res.forked.name}" and updated "${res.updated.name}" to v${res.updated.version}`);
    }
  };

  const handleResetBuiltIn = (id: string) => {
    const restored = resetBuiltInPlugin(id);
    if (restored) {
      toast(`Reset "${restored.name}" to default`);
      if (activeTab === 'editor' && editorRecordId === id) {
        setDraftCode(restored.source);
      }
    }
  };

  const handleCopyAiSpec = async () => {
    try {
      await navigator.clipboard.writeText(KERNO_PLUGIN_AI_SPEC);
      setCopiedSpec(true);
      toast('Copied Kerno Plugin AI Spec to clipboard');
      setTimeout(() => setCopiedSpec(false), 1800);
    } catch {
      setError('Could not copy to clipboard.');
    }
  };

  const applySvgFile = async (file: File) => {
    try {
      const text = await file.text();
      const svg = normalizeDroppedSvg(text);
      if (!svg) {
        setError('Dropped file is not a valid <svg> icon.');
        return;
      }
      setDraftCode((prev) => patchJsStringProp(prev, 'iconSvg', svg));
      setError(null);
      toast(`Applied SVG icon "${file.name}" — click Save to update toolbar`);
    } catch {
      setError('Could not read SVG file.');
    }
  };

  const handleBackupAll = () => {
    const payload = {
      kind: 'kerno-plugins-backup',
      exportedAt: new Date().toISOString(),
      plugins: records.map((r) => ({
        id: r.id,
        fileName: r.fileName ?? `${r.id}.plugin.js`,
        enabled: r.enabled,
        builtIn: Boolean(r.builtIn),
        source: r.source,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kerno-plugins-backup.json';
    a.click();
    URL.revokeObjectURL(url);
    toast(`Exported backup of ${records.length} plugins`);
  };

  const editingRecord = editorRecordId ? records.find((r) => r.id === editorRecordId) ?? null : null;

  const renderCard = (rec: StoredPluginRecord) => {
    const modified = isBuiltInModified(rec);
    const updateInfo = getBuiltInUpdateInfo(rec);
    const accent = categoryAccentColor(rec.category, rec.color);
    const isSelected = selectedPluginId === rec.id;
    const isHovered = hoveredPluginId === rec.id;
    let liveIconSvg = rec.iconSvg;
    if (!liveIconSvg) {
      try {
        liveIconSvg = compilePluginSource(rec.source).iconSvg;
      } catch {
        // ignore
      }
    }
    return (
      <div
        key={rec.id}
        onClick={() => setSelectedPluginId(rec.id)}
        onDoubleClick={() => {
          setSelectedPluginId(rec.id);
          handleEditRecord(rec);
        }}
        onMouseEnter={() => setHoveredPluginId(rec.id)}
        onMouseLeave={() => setHoveredPluginId((cur) => (cur === rec.id ? null : cur))}
        title="Click to select, double-click to edit plugin"
        style={{
          ...cardStyle,
          cursor: 'pointer',
          transition: 'border-color 120ms ease, background 120ms ease, box-shadow 120ms ease',
          ...(isSelected
            ? {
                borderColor: `color-mix(in srgb, ${accent} 65%, transparent)`,
                background: `color-mix(in srgb, ${accent} 12%, ${cssVar('surface-subtle')})`,
                boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${accent} 30%, transparent)`,
              }
            : isHovered
              ? {
                  borderColor: `color-mix(in srgb, ${accent} 38%, ${cssVar('border-strong')})`,
                  background: cssVar('hover-fill'),
                }
              : {}),
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <input
              type="checkbox"
              checked={rec.enabled}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onChange={(e) => togglePlugin(rec.id, e.target.checked)}
              title={rec.enabled ? 'Disable plugin' : 'Enable plugin'}
              style={{ cursor: 'pointer', accentColor: accent, flexShrink: 0 }}
            />
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 22,
                height: 22,
                borderRadius: 5,
                background: `color-mix(in srgb, ${accent} 14%, transparent)`,
                border: `1px solid color-mix(in srgb, ${accent} 32%, transparent)`,
                color: accent,
                flexShrink: 0,
              }}
            >
              {iconForPlugin(rec.id, liveIconSvg)}
            </span>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: cssVar('text'), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {rec.name}
            </span>
            <span
              style={{
                ...pillStyle,
                background: `color-mix(in srgb, ${accent} 15%, transparent)`,
                border: `1px solid color-mix(in srgb, ${accent} 35%, transparent)`,
                color: accent,
                fontWeight: 600,
              }}
            >
              {rec.category}
            </span>
            <span style={pillStyle}>v{rec.version}</span>
            {modified ? <span style={modifiedPillStyle}>Modified</span> : null}
            {updateInfo ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDiffPluginId(rec.id);
                }}
                title={`Update available (v${updateInfo.shippedVersion}) — click to view diff, fork & update, or reset`}
                style={{
                  ...modifiedPillStyle,
                  background: 'rgba(56, 189, 248, 0.16)',
                  border: '1px solid rgba(56, 189, 248, 0.45)',
                  color: '#38bdf8',
                  cursor: 'pointer',
                }}
              >
                Update v{updateInfo.shippedVersion}
              </button>
            ) : modified ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDiffPluginId(rec.id);
                }}
                title="Compare your edits against the shipped built-in source"
                style={{
                  ...pillStyle,
                  cursor: 'pointer',
                  color: cssVar('text-muted'),
                }}
              >
                Diff
              </button>
            ) : null}
          </div>
          <div
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0 }}
          >
            <button
              type="button"
              onClick={() => handleRunPlugin(rec)}
              title={`Run ${rec.name}`}
              style={iconActionBtnStyle}
            >
              <Play size={12} />
            </button>
            <button
              type="button"
              onClick={() => handleEditRecord(rec)}
              title={rec.builtIn ? `View / Edit ${rec.name} source` : `Edit ${rec.name}`}
              style={iconActionBtnStyle}
            >
              <Code2 size={12} />
            </button>
            <button
              type="button"
              onClick={() => handleForkRecord(rec)}
              title={`Fork "${rec.name}" as custom plugin`}
              style={iconActionBtnStyle}
            >
              <GitFork size={12} />
            </button>
            <button
              type="button"
              onClick={() => handleExportRecord(rec)}
              title="Export .js"
              style={iconActionBtnStyle}
            >
              <Download size={12} />
            </button>
            {rec.builtIn ? (
              modified ? (
                <button
                  type="button"
                  onClick={() => handleResetBuiltIn(rec.id)}
                  title={`Reset "${rec.name}" to default`}
                  style={{ ...iconActionBtnStyle, color: '#f59e0b' }}
                >
                  <RotateCcw size={12} />
                </button>
              ) : null
            ) : (
              <button
                type="button"
                onClick={() => {
                  removePlugin(rec.id);
                  toast(`Removed "${rec.name}"`);
                }}
                title="Delete plugin"
                style={{ ...iconActionBtnStyle, color: '#f87171' }}
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        </div>
        {rec.description ? (
          <div style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.35, paddingLeft: 21 }}>
            {rec.description}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <ToolHudShell
      category="plugins"
      toolId="plugins-window"
      title="Plugins"
      icon={<PluginsGlyph />}
      as="div"
      verticalWidth={600}
      defaultHeight={540}
      minWidth={440}
      minHeight={360}
      variant="panel"
      onClose={close}
      closeLabel="Close Plugins"
      error={error}
      dataTestId="plugins-window"
    >
      <style>{`
        .kerno-plugins-scroll {
          scrollbar-width: thin;
          scrollbar-color: var(--gcad-border-strong) transparent;
        }
        .kerno-plugins-scroll::-webkit-scrollbar {
          width: 6px;
          height: 6px;
        }
        .kerno-plugins-scroll::-webkit-scrollbar-track {
          background: transparent;
        }
        .kerno-plugins-scroll::-webkit-scrollbar-thumb {
          background: var(--gcad-border-strong);
          border-radius: 999px;
        }
      `}</style>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          height: '100%',
          minHeight: 0,
          position: 'relative',
          outline: dragOver ? `2px dashed ${cssVar('palette-plugins')}` : 'none',
          outlineOffset: -2,
          borderRadius: 8,
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".js,.mjs,.json"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            for (const f of files) void handleLoadFile(f);
            e.target.value = '';
          }}
        />

        {/* Top Tabs + Actions */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div style={tabBarStyle} role="tablist" aria-label="Plugins view">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'list'}
              onClick={() => {
                setTemplateMenuOpen(false);
                setActiveTab('list');
              }}
              style={tabBtnStyle(activeTab === 'list')}
            >
              <Puzzle size={12} /> Plugins ({records.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'editor'}
              onClick={() => {
                setTemplateMenuOpen(false);
                setActiveTab('editor');
              }}
              style={tabBtnStyle(activeTab === 'editor')}
            >
              <Code2 size={12} /> Code
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'icon'}
              onClick={() => {
                setTemplateMenuOpen(false);
                setActiveTab('icon');
              }}
              style={tabBtnStyle(activeTab === 'icon')}
            >
              <span style={{ display: 'inline-flex', width: 12, height: 12, alignItems: 'center', justifyContent: 'center', transform: 'scale(0.75)' }}>
                {iconForPlugin(draftMeta.id, draftMeta.iconSvg)}
              </span>
              Icon SVG
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'docs'}
              onClick={() => {
                setTemplateMenuOpen(false);
                setActiveTab('docs');
              }}
              style={tabBtnStyle(activeTab === 'docs')}
            >
              <BookOpen size={12} /> API Docs
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <div style={{ position: 'relative' }}>
              <button
                type="button"
                onClick={() => setTemplateMenuOpen((v) => !v)}
                style={primaryBtnStyle}
              >
                <Plus size={13} /> New
              </button>
              {templateMenuOpen ? (
                <div style={{ ...templateMenuStyle, left: 0, right: 'auto' }}>
                  {PLUGIN_STARTER_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => handleNewFromTemplate(tpl)}
                      style={templateItemStyle}
                    >
                      <span style={{ fontWeight: 600, fontSize: 12, color: cssVar('text') }}>{tpl.label}</span>
                      <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>{tpl.description}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              style={secondaryBtnStyle}
              title="Load a single-file .js plugin (or drag & drop anywhere on this window)"
            >
              <Upload size={12} /> Load .js
            </button>

            <button
              type="button"
              onClick={handleBackupAll}
              style={secondaryBtnStyle}
              title="Export all plugins to a single .json backup file"
            >
              <Download size={12} /> Backup
            </button>

            <button
              type="button"
              onClick={handleCopyAiSpec}
              style={secondaryBtnStyle}
              title="Copy the exact Kerno Plugin API spec to paste into ChatGPT / Claude / Gemini"
            >
              {copiedSpec ? <Check size={12} color={cssVar('palette-plugins')} /> : <Sparkles size={12} />}
              {copiedSpec ? 'Copied!' : 'AI Spec'}
            </button>

            {anyBuiltInModified ? (
              <button
                type="button"
                onClick={() => {
                  resetBuiltInPlugins();
                  toast('Reset all built-in plugins to defaults');
                }}
                style={{ ...secondaryBtnStyle, color: '#f59e0b' }}
                title="Reset all modified built-in primitives to defaults"
              >
                <RotateCcw size={12} /> Reset Built-ins
              </button>
            ) : null}
          </div>
        </div>

        {/* Active Tab Content */}
        {activeTab === 'editor' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: '1 1 180px' }}>
                <input
                  type="text"
                  value={editingFileName}
                  onChange={(e) => setEditingFileName(e.target.value)}
                  style={{
                    height: 26,
                    padding: '0 8px',
                    borderRadius: 6,
                    border: `1px solid ${cssVar('border-strong')}`,
                    background: cssVar('surface-subtle'),
                    color: cssVar('text'),
                    fontSize: 11.5,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                    flex: 1,
                    minWidth: 140,
                    maxWidth: 240,
                  }}
                />
                {editingRecord?.builtIn ? <span style={builtInPillStyle}>Built-in</span> : null}
                {editingRecord && isBuiltInModified(editingRecord) ? (
                  <span style={modifiedPillStyle}>Modified</span>
                ) : null}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                {editingRecord?.builtIn && isBuiltInModified(editingRecord) ? (
                  <button
                    type="button"
                    onClick={() => handleResetBuiltIn(editingRecord.id)}
                    style={{ ...secondaryBtnStyle, color: '#f59e0b' }}
                  >
                    <RotateCcw size={12} /> Reset
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(draftCode);
                      toast('Copied plugin source');
                    } catch {
                      // ignore
                    }
                  }}
                  style={secondaryBtnStyle}
                  title="Copy source"
                >
                  <Copy size={12} /> Copy
                </button>
                <button type="button" onClick={() => handleSaveEditor(false)} style={secondaryBtnStyle}>
                  Save
                </button>
                <button type="button" onClick={() => handleSaveEditor(true)} style={primaryBtnStyle}>
                  <Play size={12} /> Save &amp; Run
                </button>
              </div>
            </div>

            {/* Icon (drag & drop .svg) + Toolbar Category + Custom Color */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                padding: '6px 8px',
                borderRadius: 7,
                background: cssVar('surface-subtle'),
                border: `1px solid ${cssVar('border')}`,
              }}
            >
              <input
                ref={svgInputRef}
                type="file"
                accept=".svg,image/svg+xml"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void applySvgFile(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => setActiveTab('icon')}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSvgDragOver(true);
                }}
                onDragLeave={(e) => {
                  e.stopPropagation();
                  setSvgDragOver(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSvgDragOver(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) {
                    setActiveTab('icon');
                    void applySvgFile(file);
                  }
                }}
                title="Open Icon SVG editor tab (or drop an .svg file here)"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  height: 28,
                  padding: '0 8px',
                  borderRadius: 6,
                  cursor: 'pointer',
                  border: svgDragOver
                    ? `1px solid ${categoryAccentColor(draftMeta.category, draftMeta.color)}`
                    : `1px solid ${cssVar('border-strong')}`,
                  background: svgDragOver
                    ? `color-mix(in srgb, ${categoryAccentColor(draftMeta.category, draftMeta.color)} 16%, transparent)`
                    : cssVar('chrome-inset'),
                  color: categoryAccentColor(draftMeta.category, draftMeta.color),
                  fontSize: 11,
                  fontWeight: 500,
                }}
              >
                {iconForPlugin(draftMeta.id, draftMeta.iconSvg)}
                <span style={{ color: cssVar('text') }}>Edit Icon</span>
              </button>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: cssVar('text-muted') }}>
                <span>Toolbar</span>
                <select
                  value={
                    PLUGIN_CATEGORY_OPTIONS.includes(draftMeta.category as (typeof PLUGIN_CATEGORY_OPTIONS)[number])
                      ? draftMeta.category
                      : 'Custom'
                  }
                  onChange={(e) => {
                    const nextCat = e.target.value;
                    setDraftCode((prev) => patchJsStringProp(prev, 'category', nextCat));
                  }}
                  style={{
                    height: 26,
                    padding: '0 6px',
                    borderRadius: 6,
                    border: `1px solid ${cssVar('border-strong')}`,
                    background: cssVar('chrome-inset'),
                    color: cssVar('text'),
                    fontSize: 11.5,
                    cursor: 'pointer',
                  }}
                >
                  {PLUGIN_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: cssVar('text-muted') }}>
                <span>Color</span>
                <input
                  type="color"
                  value={draftMeta.color ?? resolveCategoryHex(draftMeta.category)}
                  onChange={(e) => {
                    const hex = e.target.value;
                    setDraftCode((prev) => patchJsStringProp(prev, 'color', hex));
                  }}
                  title="Pick a custom accent color (saved as `color` in the .js plugin)"
                  style={{
                    width: 24,
                    height: 24,
                    padding: 1,
                    borderRadius: 5,
                    border: `1px solid ${cssVar('border-strong')}`,
                    background: 'transparent',
                    cursor: 'pointer',
                  }}
                />
              </label>
              {draftMeta.color ? (
                <button
                  type="button"
                  onClick={() => setDraftCode((prev) => patchJsStringProp(prev, 'color', null))}
                  title="Reset to toolbar category default color"
                  style={{ ...secondaryBtnStyle, height: 24, padding: '0 6px', fontSize: 10.5 }}
                >
                  Auto
                </button>
              ) : null}
            </div>

            <textarea
              className="kerno-plugins-scroll"
              value={draftCode}
              onChange={(e) => setDraftCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  const el = e.currentTarget;
                  const start = el.selectionStart;
                  const end = el.selectionEnd;
                  const next = `${draftCode.slice(0, start)}  ${draftCode.slice(end)}`;
                  setDraftCode(next);
                  requestAnimationFrame(() => {
                    el.selectionStart = el.selectionEnd = start + 2;
                  });
                } else if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                  e.preventDefault();
                  handleSaveEditor(false);
                }
              }}
              spellCheck={false}
              style={{
                flex: 1,
                minHeight: 220,
                padding: 10,
                borderRadius: 6,
                border: `1px solid ${cssVar('border-strong')}`,
                background: 'rgba(10, 12, 16, 0.72)',
                color: '#e5e7eb',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                fontSize: 11.5,
                lineHeight: 1.48,
                resize: 'none',
                outline: 'none',
              }}
            />
          </div>
        ) : activeTab === 'icon' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minHeight: 0 }}>
            <input
              ref={svgInputRef}
              type="file"
              accept=".svg,image/svg+xml"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void applySvgFile(file);
                e.target.value = '';
              }}
            />
            <div
              style={{
                display: 'flex',
                gap: 14,
                padding: 12,
                borderRadius: 8,
                background: cssVar('surface-subtle'),
                border: `1px solid ${cssVar('border')}`,
                alignItems: 'center',
              }}
            >
              {/* Large 180x180 Live SVG Canvas (click to open zoomed inspector) */}
              <div
                onClick={() => setSvgZoomOpen(true)}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSvgDragOver(true);
                }}
                onDragLeave={(e) => {
                  e.stopPropagation();
                  setSvgDragOver(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSvgDragOver(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void applySvgFile(file);
                }}
                title="Click to zoom in · Drop any .svg file to replace"
                style={{
                  width: 180,
                  height: 180,
                  borderRadius: 10,
                  flexShrink: 0,
                  cursor: 'zoom-in',
                  position: 'relative',
                  border: svgDragOver
                    ? `2px dashed ${cssVar('palette-plugins')}`
                    : `1px solid ${cssVar('border-strong')}`,
                  background:
                    'radial-gradient(circle, rgba(255,255,255,0.07) 1px, transparent 1px) 0 0 / 12px 12px, rgba(10, 12, 16, 0.58)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: categoryAccentColor(draftMeta.category, draftMeta.color),
                }}
              >
                <span style={{ display: 'inline-flex', transform: 'scale(7.5)' }}>
                  {iconForPlugin(draftMeta.id, draftMeta.iconSvg)}
                </span>
                <span
                  style={{
                    position: 'absolute',
                    right: 6,
                    bottom: 5,
                    fontSize: 9.5,
                    padding: '1px 5px',
                    borderRadius: 4,
                    background: 'rgba(0,0,0,0.55)',
                    color: cssVar('text-muted'),
                    pointerEvents: 'none',
                  }}
                >
                  Click to zoom
                </span>
              </div>

              {/* Right Column: Size Previews + Controls */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>
                    {editingRecord?.name ?? draftMeta.id}
                  </span>
                  <span
                    style={{
                      ...pillStyle,
                      background: `color-mix(in srgb, ${categoryAccentColor(draftMeta.category, draftMeta.color)} 15%, transparent)`,
                      border: `1px solid color-mix(in srgb, ${categoryAccentColor(draftMeta.category, draftMeta.color)} 35%, transparent)`,
                      color: categoryAccentColor(draftMeta.category, draftMeta.color),
                      fontWeight: 600,
                    }}
                  >
                    {draftMeta.category}
                  </span>
                </div>

                {/* Real Toolbar & Medium Previews */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 7,
                        border: `1px solid ${cssVar('border-strong')}`,
                        background: cssVar('chrome-inset'),
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: categoryAccentColor(draftMeta.category, draftMeta.color),
                      }}
                    >
                      {iconForPlugin(draftMeta.id, draftMeta.iconSvg)}
                    </div>
                    <span style={{ fontSize: 9.5, color: cssVar('text-muted') }}>Toolbar</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                    <div
                      style={{
                        width: 46,
                        height: 46,
                        borderRadius: 8,
                        border: `1px solid ${cssVar('border-strong')}`,
                        background: cssVar('chrome-inset'),
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: categoryAccentColor(draftMeta.category, draftMeta.color),
                      }}
                    >
                      <span style={{ display: 'inline-flex', transform: 'scale(1.6)' }}>
                        {iconForPlugin(draftMeta.id, draftMeta.iconSvg)}
                      </span>
                    </div>
                    <span style={{ fontSize: 9.5, color: cssVar('text-muted') }}>2×</span>
                  </div>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: cssVar('text-muted'), marginLeft: 4 }}>
                    <span>Color</span>
                    <input
                      type="color"
                      value={draftMeta.color ?? resolveCategoryHex(draftMeta.category)}
                      onChange={(e) => {
                        const hex = e.target.value;
                        setDraftCode((prev) => patchJsStringProp(prev, 'color', hex));
                      }}
                      style={{
                        width: 28,
                        height: 28,
                        padding: 1,
                        borderRadius: 6,
                        border: `1px solid ${cssVar('border-strong')}`,
                        background: 'transparent',
                        cursor: 'pointer',
                      }}
                    />
                  </label>
                  {draftMeta.color ? (
                    <button
                      type="button"
                      onClick={() => setDraftCode((prev) => patchJsStringProp(prev, 'color', null))}
                      style={{ ...secondaryBtnStyle, height: 26, padding: '0 8px' }}
                    >
                      Auto
                    </button>
                  ) : null}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => svgInputRef.current?.click()}
                    style={secondaryBtnStyle}
                  >
                    <Upload size={12} /> Load .svg
                  </button>
                  {draftMeta.iconSvg ? (
                    <button
                      type="button"
                      onClick={() => setDraftCode((prev) => patchJsStringProp(prev, 'iconSvg', null))}
                      style={secondaryBtnStyle}
                    >
                      <RotateCcw size={12} /> Default Icon
                    </button>
                  ) : null}
                  <button type="button" onClick={() => handleSaveEditor(false)} style={primaryBtnStyle}>
                    Save Icon
                  </button>
                </div>
              </div>
            </div>

            {/* Full-Width Live SVG Code Editor Underneath */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1, minHeight: 0 }}>
              <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
                SVG Source (uses <code>currentColor</code> to inherit the tool color — stored in <code>iconSvg</code> inside the <code>.js</code> file):
              </div>
              <textarea
                className="kerno-plugins-scroll"
                value={draftMeta.iconSvg ?? defaultIconSvgForPlugin(draftMeta.id)}
                onChange={(e) => {
                  const val = e.target.value;
                  const normalized = val.trim();
                  setDraftCode((prev) => patchJsStringProp(prev, 'iconSvg', normalized ? normalized : null));
                }}
                spellCheck={false}
                style={{
                  flex: 1,
                  minHeight: 170,
                  padding: 10,
                  borderRadius: 6,
                  border: `1px solid ${cssVar('border-strong')}`,
                  background: 'rgba(10, 12, 16, 0.78)',
                  color: '#e5e7eb',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  fontSize: 12,
                  lineHeight: 1.5,
                  resize: 'none',
                  outline: 'none',
                }}
              />
            </div>
            {/* Full-panel Zoomed SVG Inspector Overlay */}
            {svgZoomOpen ? (
              <div
                onClick={() => setSvgZoomOpen(false)}
                onWheel={(e) => {
                  e.preventDefault();
                  setSvgZoomScale((s) => Math.max(4, Math.min(26, Math.round((s + (e.deltaY < 0 ? 2 : -2)) * 10) / 10)));
                }}
                style={{
                  position: 'absolute',
                  inset: 0,
                  zIndex: 30,
                  borderRadius: 8,
                  background: 'rgba(10, 12, 16, 0.92)',
                  backdropFilter: 'blur(4px)',
                  display: 'flex',
                  flexDirection: 'column',
                  padding: 12,
                  gap: 10,
                }}
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                >
                  <span style={{ fontSize: 12, fontWeight: 600, color: cssVar('text') }}>
                    Icon Inspector · {editingRecord?.name ?? draftMeta.id}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => setSvgZoomScale((s) => Math.max(4, s - 2))}
                      style={{ ...secondaryBtnStyle, height: 24, padding: '0 8px' }}
                    >
                      −
                    </button>
                    <input
                      type="range"
                      min={4}
                      max={26}
                      step={1}
                      value={svgZoomScale}
                      onChange={(e) => setSvgZoomScale(Number(e.target.value))}
                      style={{ width: 96, accentColor: cssVar('palette-plugins'), cursor: 'pointer' }}
                    />
                    <button
                      type="button"
                      onClick={() => setSvgZoomScale((s) => Math.min(26, s + 2))}
                      style={{ ...secondaryBtnStyle, height: 24, padding: '0 8px' }}
                    >
                      +
                    </button>
                    <span style={{ fontSize: 11, color: cssVar('text-muted'), minWidth: 34, textAlign: 'right' }}>
                      {svgZoomScale}×
                    </span>
                    <button
                      type="button"
                      onClick={() => setSvgZoomOpen(false)}
                      style={primaryBtnStyle}
                    >
                      Done
                    </button>
                  </div>
                </div>
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    flex: 1,
                    borderRadius: 10,
                    overflow: 'hidden',
                    border: `1px solid ${cssVar('border-strong')}`,
                    background:
                      'linear-gradient(rgba(255,255,255,0.04) 1px, transparent 1px) 0 0 / 20px 20px, linear-gradient(90deg, rgba(255,255,255,0.04) 1px, transparent 1px) 0 0 / 20px 20px, rgba(8, 10, 14, 0.9)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: categoryAccentColor(draftMeta.category, draftMeta.color),
                  }}
                >
                  <span style={{ display: 'inline-flex', transform: `scale(${svgZoomScale})`, transition: 'transform 0.08s ease-out' }}>
                    {iconForPlugin(draftMeta.id, draftMeta.iconSvg)}
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        ) : activeTab === 'docs' ? (
          <div
            className="kerno-plugins-scroll"
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              paddingRight: 2,
            }}
          >
            <div style={searchBoxStyle}>
              <Search size={12} style={{ color: cssVar('text-muted'), flexShrink: 0 }} />
              <input
                type="text"
                value={docsSearch}
                onChange={(e) => setDocsSearch(e.target.value)}
                placeholder="Search API commands, inputs, gizmos…"
                style={searchInputStyle}
              />
            </div>

            {groupedDocs.length === 0 ? (
              <div style={dropHintStyle}>No API entries match &ldquo;{docsSearch}&rdquo;.</div>
            ) : (
              groupedDocs.map((group) => (
                <div key={group.section} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={sectionHeaderStyle}>{group.section.toUpperCase()}</div>
                  {group.items.map((doc) => (
                    <div key={doc.id} style={cardStyle}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 700,
                            color: cssVar('palette-plugins'),
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                          }}
                        >
                          {doc.name}
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(doc.snippet);
                                toast(`Copied ${doc.name} snippet`);
                              } catch {
                                // ignore
                              }
                            }}
                            style={secondaryBtnStyle}
                            title="Copy snippet"
                          >
                            <Copy size={11} /> Copy
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDraftCode((prev) => `${prev.trimEnd()}\n// ${doc.name}:\n// ${doc.snippet}\n`);
                              setActiveTab('editor');
                              toast(`Inserted ${doc.name} snippet into Editor`);
                            }}
                            style={secondaryBtnStyle}
                            title="Insert snippet into Code Editor"
                          >
                            <Code2 size={11} /> Insert
                          </button>
                        </div>
                      </div>
                      <code
                        style={{
                          fontSize: 10.5,
                          color: cssVar('text'),
                          background: 'rgba(10, 12, 16, 0.45)',
                          padding: '4px 7px',
                          borderRadius: 5,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                          wordBreak: 'break-word',
                        }}
                      >
                        {doc.signature}
                      </code>
                      <div style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.4 }}>
                        {doc.summary}
                      </div>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>
        ) : (
          <div
            className="kerno-plugins-scroll"
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              paddingRight: 2,
            }}
          >
            <div style={searchBoxStyle}>
              <Search size={12} style={{ color: cssVar('text-muted'), flexShrink: 0 }} />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter plugins…"
                style={searchInputStyle}
              />
            </div>

            <div
              role="tablist"
              aria-label="Plugin categories"
              style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}
            >
              {PLUGIN_FILTER_TABS.map((tab) => {
                const active = categoryTab === tab.id;
                const tabColor = categoryAccentColor(tab.category);
                const count = categoryCounts.get(tab.id) ?? 0;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setCategoryTab(tab.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      height: 24,
                      padding: '0 8px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontWeight: active ? 650 : 500,
                      cursor: 'pointer',
                      border: active
                        ? `1px solid color-mix(in srgb, ${tabColor} 55%, transparent)`
                        : `1px solid ${cssVar('border')}`,
                      background: active
                        ? `color-mix(in srgb, ${tabColor} 16%, transparent)`
                        : cssVar('surface-subtle'),
                      color: active ? tabColor : cssVar('text-muted'),
                    }}
                  >
                    <span>{tab.label}</span>
                    <span
                      style={{
                        fontSize: 10,
                        opacity: active ? 0.9 : 0.65,
                        padding: '0 4px',
                        borderRadius: 999,
                        background: active
                          ? `color-mix(in srgb, ${tabColor} 18%, transparent)`
                          : 'rgba(255,255,255,0.06)',
                      }}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {userRecords.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={sectionHeaderStyle}>INSTALLED PLUGINS ({userRecords.length})</div>
                {userRecords.map(renderCard)}
              </div>
            ) : categoryTab === 'Custom' || categoryTab === 'All' ? (
              <div style={dropHintStyle}>
                Drop a <code>.js</code> plugin file here, click <strong>New</strong>, or click{' '}
                <strong>AI Spec</strong> to generate one with any AI.
              </div>
            ) : null}

            {builtInRecords.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={sectionHeaderStyle}>BUILT-IN PLUGINS ({builtInRecords.length})</div>
                {builtInRecords.map(renderCard)}
              </div>
            ) : userRecords.length === 0 && categoryTab !== 'Custom' && categoryTab !== 'All' ? (
              <div style={dropHintStyle}>
                No plugins in <strong>{categoryTab}</strong> yet.
              </div>
            ) : null}

            {diffPluginId ? (() => {
              const target = records.find((r) => r.id === diffPluginId);
              const shipped = getDefaultBuiltInSource(diffPluginId);
              if (!target || !shipped) return null;
              const diffLines = computePluginLineDiff(target.source, shipped);
              const changedCount = diffLines.filter((l) => l.kind !== 'same').length;
              return (
                <div
                  style={{
                    position: 'fixed',
                    inset: 0,
                    zIndex: 100020,
                    background: 'rgba(8, 10, 14, 0.72)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 16,
                  }}
                  onClick={() => setDiffPluginId(null)}
                >
                  <div
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      width: 'min(760px, 94vw)',
                      maxHeight: '82vh',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      padding: 14,
                      borderRadius: 10,
                      border: `1px solid ${cssVar('border-strong')}`,
                      background: cssVar('surface'),
                      boxShadow: '0 20px 50px rgba(0,0,0,0.55)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700, color: cssVar('text') }}>
                          Compare Changes — {target.name}
                        </span>
                        <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
                          <span style={{ color: '#f87171' }}>− Red</span> = your modified copy ·{' '}
                          <span style={{ color: '#4ade80' }}>+ Green</span> = shipped built-in ({changedCount} changed lines)
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          onClick={() => handleForkAndUpdate(target.id)}
                          style={primaryBtnStyle}
                          title="Keep your edit as a separate custom plugin AND update the built-in so you can test both"
                        >
                          <GitFork size={12} /> Fork &amp; Update
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            handleResetBuiltIn(target.id);
                            setDiffPluginId(null);
                          }}
                          style={{ ...secondaryBtnStyle, color: '#f59e0b' }}
                        >
                          <RotateCcw size={12} /> Update (Reset)
                        </button>
                        <button
                          type="button"
                          onClick={() => setDiffPluginId(null)}
                          style={secondaryBtnStyle}
                        >
                          Close
                        </button>
                      </div>
                    </div>
                    <pre
                      className="kerno-plugins-scroll"
                      style={{
                        flex: 1,
                        minHeight: 180,
                        maxHeight: '58vh',
                        overflowY: 'auto',
                        margin: 0,
                        padding: 10,
                        borderRadius: 6,
                        border: `1px solid ${cssVar('border')}`,
                        background: 'rgba(10, 12, 16, 0.85)',
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                        fontSize: 11,
                        lineHeight: 1.45,
                      }}
                    >
                      {diffLines.map((line, idx) => (
                        <div
                          key={idx}
                          style={{
                            padding: '0 4px',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                            background:
                              line.kind === 'add'
                                ? 'rgba(34, 197, 94, 0.14)'
                                : line.kind === 'del'
                                  ? 'rgba(239, 68, 68, 0.14)'
                                  : 'transparent',
                            color:
                              line.kind === 'add'
                                ? '#86efac'
                                : line.kind === 'del'
                                  ? '#fca5a5'
                                  : '#9ca3af',
                          }}
                        >
                          {line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  '}
                          {line.text}
                        </div>
                      ))}
                    </pre>
                  </div>
                </div>
              );
            })() : null}
          </div>
        )}
      </div>
    </ToolHudShell>
  );
}

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 26,
  padding: '0 10px',
  borderRadius: 6,
  border: `1px solid color-mix(in srgb, ${cssVar('palette-plugins')} 45%, transparent)`,
  background: `color-mix(in srgb, ${cssVar('palette-plugins')} 16%, transparent)`,
  color: cssVar('palette-plugins'),
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
};

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 26,
  padding: '0 9px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface-subtle'),
  color: cssVar('text'),
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
};

const tabBarStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: 2,
  borderRadius: 7,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface-subtle'),
  gap: 2,
};

function tabBtnStyle(active: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 22,
    padding: '0 9px',
    borderRadius: 5,
    border: 'none',
    background: active ? `color-mix(in srgb, ${cssVar('palette-plugins')} 18%, transparent)` : 'transparent',
    color: active ? cssVar('palette-plugins') : cssVar('text-muted'),
    fontSize: 11.5,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
  };
}

const searchBoxStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  height: 28,
  padding: '0 9px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('surface-subtle'),
  flexShrink: 0,
};

const searchInputStyle: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text'),
  fontSize: 11.5,
  outline: 'none',
  flex: 1,
  minWidth: 0,
};

const sectionHeaderStyle: CSSProperties = {
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '0.06em',
  color: cssVar('text-muted'),
  paddingLeft: 2,
};

const cardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  padding: '8px 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('surface-subtle'),
};

const pillStyle: CSSProperties = {
  fontSize: 10,
  padding: '1px 5px',
  borderRadius: 4,
  background: cssVar('surface-hover'),
  color: cssVar('text-muted'),
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
};

const builtInPillStyle: CSSProperties = {
  fontSize: 10,
  padding: '1px 5px',
  borderRadius: 4,
  background: `color-mix(in srgb, ${cssVar('palette-plugins')} 14%, transparent)`,
  color: cssVar('palette-plugins'),
  fontWeight: 600,
};

const modifiedPillStyle: CSSProperties = {
  fontSize: 10,
  padding: '1px 5px',
  borderRadius: 4,
  background: 'rgba(245, 158, 11, 0.16)',
  color: '#f59e0b',
  fontWeight: 600,
};

const iconActionBtnStyle: CSSProperties = {
  width: 24,
  height: 24,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 5,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-muted'),
  cursor: 'pointer',
};

const dropHintStyle: CSSProperties = {
  padding: '12px 14px',
  borderRadius: 7,
  border: `1px dashed ${cssVar('border-strong')}`,
  background: `color-mix(in srgb, ${cssVar('palette-plugins')} 5%, transparent)`,
  color: cssVar('text-muted'),
  fontSize: 11.5,
  textAlign: 'center',
  lineHeight: 1.45,
};

const templateMenuStyle: CSSProperties = {
  position: 'absolute',
  top: 30,
  left: 0,
  zIndex: 40,
  width: 260,
  padding: 4,
  borderRadius: 8,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface-solid'),
  boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
};

const templateItemStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 2,
  padding: '7px 9px',
  borderRadius: 6,
  border: 'none',
  background: 'transparent',
  cursor: 'pointer',
  textAlign: 'left',
};
