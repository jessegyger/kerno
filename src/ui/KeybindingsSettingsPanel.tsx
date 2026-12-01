import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { AlertTriangle, RotateCcw, Search, Sparkles, X } from 'lucide-react';
import { sketchSections, type SketchToolDef } from '../sketch/registry';
import { cssVar } from './theme';
import { useToolbarStore } from './toolbarStore';
import {
  FUSION_360_KEYBINDINGS,
  effectiveToolShortcut,
  shortcutFromKeyboardEvent,
} from './keybindings';

export function KeybindingsSettingsPanel() {
  const keybindings = useToolbarStore((s) => s.keybindings);
  const setKeybinding = useToolbarStore((s) => s.setKeybinding);
  const resetKeybinding = useToolbarStore((s) => s.resetKeybinding);
  const resetAllKeybindings = useToolbarStore((s) => s.resetAllKeybindings);
  const applyKeybindingsPreset = useToolbarStore((s) => s.applyKeybindingsPreset);

  const [query, setQuery] = useState('');
  const [recordingToolId, setRecordingToolId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const sections = useMemo(() => sketchSections(), []);

  // Capture the next key/chord when recording a shortcut
  useEffect(() => {
    if (!recordingToolId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingToolId(null);
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        setKeybinding(recordingToolId, '');
        setRecordingToolId(null);
        setNotice('Shortcut cleared.');
        return;
      }
      const next = shortcutFromKeyboardEvent(e);
      if (!next) return;
      setKeybinding(recordingToolId, next);
      setRecordingToolId(null);
      setNotice(`Bound to ${next}`);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingToolId, setKeybinding]);

  // Detect duplicate active shortcuts across tools
  const shortcutCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const sec of sections) {
      for (const tool of sec.tools) {
        const eff = effectiveToolShortcut(tool, keybindings);
        if (eff) counts.set(eff, (counts.get(eff) ?? 0) + 1);
      }
    }
    return counts;
  }, [sections, keybindings]);

  const filteredSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sections;
    return sections
      .map((sec) => ({
        ...sec,
        tools: sec.tools.filter((tool) => {
          const eff = effectiveToolShortcut(tool, keybindings).toLowerCase();
          return (
            tool.label.toLowerCase().includes(q) ||
            tool.id.toLowerCase().includes(q) ||
            sec.section.toLowerCase().includes(q) ||
            eff.includes(q)
          );
        }),
      }))
      .filter((sec) => sec.tools.length > 0);
  }, [sections, query, keybindings]);

  const overrideCount = Object.keys(keybindings).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top toolbar */}
      <section style={cardStyle}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <div style={cardTitleStyle}>Keyboard Shortcuts</div>
            <div style={cardSubStyle}>
              Click any shortcut pill and press a key (or Shift/Alt/Ctrl chord). Press Backspace to clear, Esc to cancel. Saved with your Layout Export &amp; Synced Cloud Profile.
            </div>
          </div>
          <div style={{ display: 'inline-flex', gap: 8, flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => {
                applyKeybindingsPreset(FUSION_360_KEYBINDINGS);
                setNotice('Applied Fusion 360 shortcut preset (L, R, C, A, T, O, D, X, E, F, H, M, I).');
              }}
              style={secondaryBtnStyle}
            >
              <Sparkles size={13} />
              <span>Fusion 360 Defaults</span>
            </button>
            <button
              type="button"
              disabled={overrideCount === 0}
              onClick={() => {
                resetAllKeybindings();
                setNotice('Reset all shortcuts to default.');
              }}
              style={{
                ...secondaryBtnStyle,
                opacity: overrideCount > 0 ? 1 : 0.45,
                cursor: overrideCount > 0 ? 'pointer' : 'not-allowed',
              }}
            >
              <RotateCcw size={13} />
              <span>Reset All</span>
            </button>
          </div>
        </div>

        {/* Search input */}
        <div style={{ position: 'relative', marginTop: 12 }}>
          <Search
            size={14}
            style={{
              position: 'absolute',
              left: 10,
              top: '50%',
              transform: 'translateY(-50%)',
              color: cssVar('text-faint'),
              pointerEvents: 'none',
            }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter commands or keys (e.g. Extrude, Fillet, E)…"
            aria-label="Filter keybindings"
            style={{
              width: '100%',
              height: 34,
              padding: '0 30px 0 32px',
              boxSizing: 'border-box',
              borderRadius: 8,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('section-bg'),
              color: cssVar('text'),
              fontSize: 12.5,
              outline: 'none',
            }}
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery('')}
              style={{
                position: 'absolute',
                right: 6,
                top: '50%',
                transform: 'translateY(-50%)',
                border: 'none',
                background: 'transparent',
                color: cssVar('text-faint'),
                cursor: 'pointer',
                display: 'inline-flex',
                padding: 4,
              }}
            >
              <X size={13} />
            </button>
          ) : null}
        </div>

        {notice ? (
          <div style={{ marginTop: 8, fontSize: 11.5, color: cssVar('accent') }}>{notice}</div>
        ) : null}
      </section>

      {/* Command list by category */}
      {filteredSections.map((sec) => (
        <section key={sec.section} style={cardStyle}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.07em',
              textTransform: 'uppercase',
              color: cssVar('text-faint'),
              marginBottom: 8,
            }}
          >
            {sec.section === 'Draw' ? 'Sketch' : sec.section}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {sec.tools.map((tool: SketchToolDef) => {
              const eff = effectiveToolShortcut(tool, keybindings);
              const isOverridden = Object.prototype.hasOwnProperty.call(keybindings, tool.id);
              const isRecording = recordingToolId === tool.id;
              const hasConflict = Boolean(eff && (shortcutCounts.get(eff) ?? 0) > 1);

              return (
                <div
                  key={tool.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '6px 8px',
                    borderRadius: 8,
                    background: isRecording ? cssVar('accent-soft') : cssVar('section-bg'),
                    border: `1px solid ${isRecording ? cssVar('accent-border') : 'transparent'}`,
                  }}
                >
                  <span style={{ display: 'inline-flex', color: cssVar('text-muted'), flexShrink: 0 }}>
                    {tool.icon}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 500, color: cssVar('text') }}>{tool.label}</div>
                  </div>

                  {hasConflict ? (
                    <span
                      title={`Multiple commands are bound to ${eff}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                        fontSize: 10.5,
                        color: cssVar('danger'),
                        fontWeight: 600,
                      }}
                    >
                      <AlertTriangle size={12} />
                      <span>Conflict</span>
                    </span>
                  ) : null}

                  <button
                    type="button"
                    aria-label={`Set shortcut for ${tool.label}`}
                    onClick={() => setRecordingToolId(isRecording ? null : tool.id)}
                    style={{
                      minWidth: 74,
                      height: 26,
                      padding: '0 9px',
                      borderRadius: 6,
                      cursor: 'pointer',
                      fontFamily: isRecording ? 'inherit' : 'ui-monospace, monospace',
                      fontSize: 11.5,
                      fontWeight: 600,
                      border: `1px solid ${
                        isRecording
                          ? cssVar('accent')
                          : isOverridden
                            ? cssVar('accent-border')
                            : cssVar('border-strong')
                      }`,
                      background: isRecording
                        ? cssVar('accent')
                        : eff
                          ? cssVar('surface')
                          : 'transparent',
                      color: isRecording
                        ? cssVar('accent-contrast')
                        : eff
                          ? cssVar('text')
                          : cssVar('text-faint'),
                    }}
                  >
                    {isRecording ? 'Press key…' : eff || 'Unbound'}
                  </button>

                  {isOverridden ? (
                    <button
                      type="button"
                      title={`Reset to default (${tool.shortcut || 'none'})`}
                      aria-label={`Reset shortcut for ${tool.label}`}
                      onClick={() => resetKeybinding(tool.id)}
                      style={{
                        width: 24,
                        height: 24,
                        padding: 0,
                        borderRadius: 6,
                        border: `1px solid ${cssVar('border')}`,
                        background: 'transparent',
                        color: cssVar('text-muted'),
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      <RotateCcw size={12} />
                    </button>
                  ) : (
                    <span style={{ width: 24 }} />
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

const cardStyle: CSSProperties = {
  padding: '14px 16px',
  borderRadius: 11,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('surface'),
};

const cardTitleStyle: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: cssVar('text'),
};

const cardSubStyle: CSSProperties = {
  fontSize: 12,
  color: cssVar('text-muted'),
  marginTop: 2,
  lineHeight: 1.45,
};

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 30,
  padding: '0 11px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};
