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
import { isBuiltInModified, usePluginStore } from '../plugins/registry';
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

export function PluginsWindow() {
  const open = usePluginsWindow((s) => s.open);
  const close = usePluginsWindow((s) => s.close);
  const editingPluginId = usePluginsWindow((s) => s.editingPluginId);

  const records = usePluginStore((s) => s.records);
  const installFromSource = usePluginStore((s) => s.installFromSource);
  const togglePlugin = usePluginStore((s) => s.togglePlugin);
  const removePlugin = usePluginStore((s) => s.removePlugin);
  const resetBuiltInPlugin = usePluginStore((s) => s.resetBuiltInPlugin);
  const duplicatePlugin = usePluginStore((s) => s.duplicatePlugin);
  const resetSamplePlugin = usePluginStore((s) => s.resetSamplePlugin);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [activeTab, setActiveTab] = useState<'list' | 'editor' | 'docs'>('list');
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
      setEditorRecordId(rec.id);
      setEditingFileName(rec.fileName ?? `${rec.id}.plugin.js`);
      setDraftCode(rec.source);
      setActiveTab('editor');
      setError(null);
    }
    usePluginsWindow.setState({ editingPluginId: null });
  }, [open, editingPluginId, records]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return records;
    return records.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q),
    );
  }, [records, search]);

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

  if (!open) return null;

  const handleLoadFile = async (file: File) => {
    setError(null);
    try {
      const text = await file.text();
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

  const editingRecord = editorRecordId ? records.find((r) => r.id === editorRecordId) ?? null : null;

  const renderCard = (rec: StoredPluginRecord) => {
    const modified = isBuiltInModified(rec);
    return (
      <div key={rec.id} style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <input
              type="checkbox"
              checked={rec.enabled}
              onChange={(e) => togglePlugin(rec.id, e.target.checked)}
              title={rec.enabled ? 'Disable plugin' : 'Enable plugin'}
              style={{ cursor: 'pointer', accentColor: cssVar('palette-plugins'), flexShrink: 0 }}
            />
            <span style={{ fontSize: 12.5, fontWeight: 600, color: cssVar('text'), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {rec.name}
            </span>
            <span style={pillStyle}>v{rec.version}</span>
            {rec.builtIn ? <span style={builtInPillStyle}>Built-in</span> : null}
            {modified ? <span style={modifiedPillStyle}>Modified</span> : null}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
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
      verticalWidth={640}
      defaultHeight={520}
      minWidth={400}
      minHeight={300}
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
          accept=".js,.mjs"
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
              <Code2 size={12} /> Editor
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
                <div style={{ ...templateMenuStyle, left: 'auto', right: 0 }}>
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
                  resetSamplePlugin();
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
            {userRecords.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={sectionHeaderStyle}>INSTALLED PLUGINS ({userRecords.length})</div>
                {userRecords.map(renderCard)}
              </div>
            ) : (
              <div style={dropHintStyle}>
                Drop a <code>.js</code> plugin file here, click <strong>New Plugin</strong>, or click{' '}
                <strong>Copy AI Spec</strong> to generate one with any AI.
              </div>
            )}

            {builtInRecords.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={sectionHeaderStyle}>BUILT-IN PRIMITIVE PLUGINS ({builtInRecords.length})</div>
                {builtInRecords.map(renderCard)}
              </div>
            ) : null}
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
