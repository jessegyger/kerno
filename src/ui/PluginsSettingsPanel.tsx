/**
 * Settings -> Plugins panel (`src/ui/PluginsSettingsPanel.tsx`).
 *
 * Lets users load single-file `.js` plugins, create/edit plugins in a built-in
 * live Playground, export `.js` templates, toggle plugins on/off, or run them directly.
 */
import { useRef, useState, type CSSProperties } from 'react';
import { Code2, Download, ExternalLink, Play, Plus, Puzzle, RotateCcw, Trash2, Upload } from 'lucide-react';
import { usePluginStore } from '../plugins/registry';
import { NEW_PLUGIN_TEMPLATE_SOURCE, BUILTIN_BOX_PLUGIN_ID } from '../plugins/builtins/boxPlugin';
import { usePluginToolStore } from '../plugins/session';
import type { StoredPluginRecord } from '../plugins/types';
import { usePluginsWindow } from './pluginsWindowStore';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import { toast } from './Toast';

export function PluginsSettingsPanel() {
  const records = usePluginStore((s) => s.records);
  const installFromSource = usePluginStore((s) => s.installFromSource);
  const togglePlugin = usePluginStore((s) => s.togglePlugin);
  const removePlugin = usePluginStore((s) => s.removePlugin);
  const resetBuiltInPlugins = usePluginStore((s) => s.resetBuiltInPlugins);
  const closeSettings = useSettingsStore((s) => s.closeSettings);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingFileName, setEditingFileName] = useState('my-plugin.plugin.js');
  const [draftCode, setDraftCode] = useState(NEW_PLUGIN_TEMPLATE_SOURCE);
  const [error, setError] = useState<string | null>(null);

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

  const handleSaveEditor = () => {
    setError(null);
    try {
      const installed = installFromSource(draftCode, editingFileName);
      setEditorOpen(false);
      toast(`Saved & loaded plugin "${installed.name}"`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleEditRecord = (rec: StoredPluginRecord) => {
    setError(null);
    setEditingFileName(rec.fileName ?? `${rec.id}.plugin.js`);
    setDraftCode(rec.source);
    setEditorOpen(true);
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
    closeSettings();
    usePluginToolStore.getState().open(rec.id);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: cssVar('text') }}>
            Declarative `.js` Plugins
          </div>
          <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 2 }}>
            Load single-file JavaScript plugins stored locally in OPFS. Enabled plugins appear in the{' '}
            <strong style={{ color: cssVar('text') }}>S</strong> command menu and Timeline.
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".js,.mjs,text/javascript,application/javascript"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleLoadFile(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => {
              closeSettings();
              usePluginsWindow.getState().show();
            }}
            style={secondaryBtnStyle}
            title="Open the floating Plugins window beside the 3D viewport"
          >
            <ExternalLink size={13} />
            <span>Open Window</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            style={primaryBtnStyle}
          >
            <Upload size={13} />
            <span>Load .js Plugin</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setEditingFileName('my-custom-part.plugin.js');
              setDraftCode(NEW_PLUGIN_TEMPLATE_SOURCE);
              setEditorOpen(true);
            }}
            style={secondaryBtnStyle}
          >
            <Plus size={13} />
            <span>New Plugin</span>
          </button>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            border: '1px solid rgba(239, 68, 68, 0.5)',
            background: 'rgba(239, 68, 68, 0.12)',
            color: '#fca5a5',
            fontSize: 11.5,
            lineHeight: 1.45,
            whiteSpace: 'pre-wrap',
          }}
        >
          {error}
        </div>
      ) : null}

      {editorOpen ? (
        <div
          style={{
            border: `1px solid ${cssVar('border-strong')}`,
            borderRadius: 10,
            background: cssVar('surface-subtle'),
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: cssVar('text') }}>
              <Code2 size={14} />
              <span>Plugin Playground</span>
              <span style={{ fontSize: 11, color: cssVar('text-muted'), fontWeight: 400 }}>
                ({editingFileName})
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                onClick={() => {
                  setEditorOpen(false);
                  setError(null);
                }}
                style={secondaryBtnStyle}
              >
                Cancel
              </button>
              <button type="button" onClick={handleSaveEditor} style={primaryBtnStyle}>
                Save &amp; Load
              </button>
            </div>
          </div>
          <textarea
            value={draftCode}
            onChange={(e) => setDraftCode(e.target.value)}
            spellCheck={false}
            style={{
              width: '100%',
              minHeight: 260,
              resize: 'vertical',
              padding: 10,
              borderRadius: 7,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('bg'),
              color: cssVar('text'),
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              fontSize: 11.5,
              lineHeight: 1.5,
              boxSizing: 'border-box',
              scrollbarWidth: 'thin',
              scrollbarColor: `${cssVar('border-strong')} transparent`,
            }}
          />
          <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
            Available builder API: <code>api.box</code>, <code>api.cylinder</code>,{' '}
            <code>api.sphere</code>, <code>api.torus</code>, <code>api.fuse</code>,{' '}
            <code>api.cut</code>, <code>api.intersect</code>, <code>api.translate</code>,{' '}
            <code>api.scale</code>, <code>api.printProfile</code>.
          </div>
        </div>
      ) : null}

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          maxHeight: 380,
          overflowY: 'auto',
          scrollbarWidth: 'thin',
          scrollbarColor: `${cssVar('border-strong')} transparent`,
        }}
      >
        {records.map((rec) => (
          <div
            key={rec.id}
            style={{
              border: `1px solid ${cssVar('border')}`,
              borderRadius: 9,
              background: cssVar('surface-subtle'),
              padding: '10px 12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <Puzzle size={13} style={{ color: cssVar('accent'), flexShrink: 0 }} />
                <span style={{ fontSize: 12.5, fontWeight: 700, color: cssVar('text') }}>
                  {rec.name}
                </span>
                <span
                  style={{
                    fontSize: 10,
                    padding: '1px 5px',
                    borderRadius: 999,
                    border: `1px solid ${cssVar('border')}`,
                    color: cssVar('text-muted'),
                  }}
                >
                  v{rec.version}
                </span>
                {rec.builtIn ? (
                  <span
                    style={{
                      fontSize: 10,
                      padding: '1px 5px',
                      borderRadius: 999,
                      background: 'rgba(243, 220, 162, 0.14)',
                      color: cssVar('accent'),
                    }}
                  >
                    Starter
                  </span>
                ) : null}
                <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>
                  {rec.id}
                </span>
              </div>
              {rec.description ? (
                <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 3 }}>
                  {rec.description}
                </div>
              ) : null}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => handleRunPlugin(rec)}
                title={`Run ${rec.name}`}
                style={iconBtnStyle}
              >
                <Play size={12} />
                <span>Run</span>
              </button>
              <button
                type="button"
                onClick={() => handleEditRecord(rec)}
                title="Edit plugin JS code"
                style={iconBtnStyle}
              >
                <Code2 size={12} />
              </button>
              <button
                type="button"
                onClick={() => handleExportRecord(rec)}
                title="Download .js file"
                style={iconBtnStyle}
              >
                <Download size={12} />
              </button>
              {rec.id === BUILTIN_BOX_PLUGIN_ID ? (
                <button
                  type="button"
                  onClick={() => {
                    resetBuiltInPlugins();
                    toast('Reset starter Plugin Box to default');
                  }}
                  title="Reset starter plugin"
                  style={iconBtnStyle}
                >
                  <RotateCcw size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    removePlugin(rec.id);
                    toast(`Removed plugin "${rec.name}"`);
                  }}
                  title="Remove plugin"
                  style={{ ...iconBtnStyle, color: '#f87171' }}
                >
                  <Trash2 size={12} />
                </button>
              )}
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  color: cssVar('text-muted'),
                  cursor: 'pointer',
                  marginLeft: 2,
                }}
              >
                <input
                  type="checkbox"
                  checked={rec.enabled}
                  onChange={(e) => togglePlugin(rec.id, e.target.checked)}
                />
                <span>{rec.enabled ? 'On' : 'Off'}</span>
              </label>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 28,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('accent')}`,
  background: 'rgba(243, 220, 162, 0.16)',
  color: cssVar('accent'),
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
};

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 28,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface-subtle'),
  color: cssVar('text'),
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
};

const iconBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 26,
  padding: '0 7px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('bg'),
  color: cssVar('text'),
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
};
