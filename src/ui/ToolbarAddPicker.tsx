/**
 * Shared "+" toolbar button picker used in Customize Toolbars mode by both
 * SketchToolbar (all toolbars) and TouchKeysBar.
 *
 * Includes:
 * - Recommended Keys (Shift, Esc, Enter, Del, 123, S, X)
 * - Keyboard Letters (single-letter CAD tool shortcuts as compact keycaps)
 * - Tool icon categories (Draw, Constraints, Solid, Primitives, Construction)
 */
import { useEffect, useMemo, useRef } from 'react';
import { ArrowBigUp, Calculator, CornerDownLeft, X } from 'lucide-react';
import { sketchSections, type SketchToolDef } from '../sketch/registry';
import { TOUCH_KEY_SPECS } from './touchKeysStore';
import type { TouchKeyId } from './toolbarStore';
import { cssVar } from './theme';
import { Z_MENU } from './windowFocus';

const RECOMMENDED_KEY_IDS: readonly TouchKeyId[] = ['shift', 'esc', 'enter', 'del', 'numpad', 's', 'x'];

export interface ToolbarAddPickerProps {
  /** Anchor rect of the "+" button that opened the picker. */
  anchor: { left: number; top: number; right: number; bottom: number };
  /** Check whether a shortcut key is already on this toolbar. */
  hasKey: (keyId: TouchKeyId) => boolean;
  /** Check whether a CAD tool is already on this toolbar. */
  hasTool: (toolId: string) => boolean;
  /** Toggle a shortcut key on this toolbar. */
  onToggleKey: (keyId: TouchKeyId) => void;
  /** Toggle a CAD tool on this toolbar. */
  onToggleTool: (toolId: string) => void;
  onClose: () => void;
}

export function ToolbarAddPicker({
  anchor,
  hasKey,
  hasTool,
  onToggleKey,
  onToggleTool,
  onClose,
}: ToolbarAddPickerProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const sections = useMemo(() => sketchSections(), []);

  const letterShortcuts = useMemo(() => {
    const seen = new Set<string>();
    const list: { letter: string; tool: SketchToolDef }[] = [];
    for (const sec of sections) {
      for (const tool of sec.tools) {
        const sc = tool.shortcut?.trim();
        if (!sc || sc.length !== 1 || !/^[a-zA-Z]$/.test(sc)) continue;
        const upper = sc.toUpperCase();
        if (seen.has(upper)) continue;
        seen.add(upper);
        list.push({ letter: upper, tool });
      }
    }
    list.sort((a, b) => a.letter.localeCompare(b.letter));
    return list;
  }, [sections]);

  const width = 264;
  const maxHeight = Math.min(380, (typeof window !== 'undefined' ? window.innerHeight : 720) - 96);
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;

  let left = anchor.left;
  if (left + width > vw - 10) left = Math.max(10, vw - width - 10);
  let top = anchor.bottom + 8;
  if (top + maxHeight > vh - 46) {
    top = Math.max(10, anchor.top - maxHeight - 8);
  }

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Add buttons to toolbar"
      className="gcad-thin-scroll"
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left,
        top,
        width,
        maxHeight,
        overflowY: 'auto',
        zIndex: Z_MENU + 5,
        padding: 10,
        borderRadius: 11,
        background: cssVar('chrome'),
        border: `1px solid ${cssVar('border-strong')}`,
        boxShadow: cssVar('shadow'),
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        scrollbarWidth: 'thin',
        scrollbarColor: `${cssVar('border-strong')} transparent`,
      }}
    >
      <style>{`
        .gcad-thin-scroll::-webkit-scrollbar { width: 6px; height: 6px; }
        .gcad-thin-scroll::-webkit-scrollbar-track { background: transparent; }
        .gcad-thin-scroll::-webkit-scrollbar-thumb {
          background: var(--gcad-border-strong);
          border-radius: 999px;
        }
      `}</style>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: 11.5, fontWeight: 700, color: cssVar('text') }}>Add Toolbar Buttons</span>
        <button
          type="button"
          aria-label="Close button picker"
          onClick={onClose}
          style={{
            border: 'none',
            background: 'transparent',
            color: cssVar('text-muted'),
            cursor: 'pointer',
            padding: 2,
            display: 'inline-flex',
          }}
        >
          <X size={14} />
        </button>
      </div>

      {/* 1. Recommended Keys (Shift, Esc, Enter, Del, 123, S, X) */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={sectionHeaderStyle}>Recommended Keys</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {RECOMMENDED_KEY_IDS.map((keyId) => {
            const spec = TOUCH_KEY_SPECS[keyId];
            const pinned = hasKey(keyId);
            return (
              <button
                key={keyId}
                type="button"
                title={spec.title}
                onClick={() => onToggleKey(keyId)}
                style={{
                  minWidth: 34,
                  height: 32,
                  padding: '0 7px',
                  borderRadius: 6,
                  border: `1px solid ${pinned ? cssVar('accent-border-strong') : cssVar('border')}`,
                  background: pinned ? cssVar('accent-soft') : cssVar('section-bg'),
                  color: pinned ? cssVar('accent') : cssVar('text'),
                  fontSize: 11.5,
                  fontWeight: 700,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 3,
                  cursor: 'pointer',
                }}
              >
                {keyId === 'shift' ? (
                  <>
                    <ArrowBigUp size={14} strokeWidth={2} />
                    <span style={{ fontSize: 10 }}>Shift</span>
                  </>
                ) : keyId === 'numpad' ? (
                  <Calculator size={14} strokeWidth={2} />
                ) : keyId === 'enter' ? (
                  <CornerDownLeft size={14} strokeWidth={2.4} />
                ) : (
                  spec.label
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Keyboard Letter Shortcuts */}
      {letterShortcuts.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={sectionHeaderStyle}>Keyboard Letters</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {letterShortcuts.map(({ letter, tool }) => {
              const pinned = hasTool(tool.id);
              return (
                <button
                  key={`letter-${letter}-${tool.id}`}
                  type="button"
                  title={`${letter} — ${tool.label}`}
                  onClick={() => onToggleTool(tool.id)}
                  style={{
                    width: 30,
                    height: 30,
                    padding: 0,
                    borderRadius: 6,
                    border: `1px solid ${pinned ? cssVar('accent-border-strong') : cssVar('border')}`,
                    background: pinned ? cssVar('accent-soft') : cssVar('section-bg'),
                    color: pinned ? cssVar('accent') : cssVar('text'),
                    fontSize: 12,
                    fontWeight: 700,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  {letter}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 3. Tool Icon Categories */}
      {sections.map((sec) => (
        <div key={sec.section} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={sectionHeaderStyle}>{sec.section}</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {sec.tools.map((tool) => {
              const pinned = hasTool(tool.id);
              return (
                <button
                  key={tool.id}
                  type="button"
                  title={tool.shortcut ? `${tool.label} (${tool.shortcut})` : tool.label}
                  onClick={() => onToggleTool(tool.id)}
                  style={{
                    width: 32,
                    height: 32,
                    padding: 0,
                    borderRadius: 6,
                    border: `1px solid ${pinned ? cssVar('accent-border-strong') : cssVar('border')}`,
                    background: pinned ? cssVar('accent-soft') : cssVar('section-bg'),
                    color: pinned ? cssVar('accent') : cssVar('text'),
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  {tool.icon}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

const sectionHeaderStyle = {
  fontSize: 9.5,
  fontWeight: 700,
  letterSpacing: '0.06em',
  textTransform: 'uppercase' as const,
  color: cssVar('text-muted'),
};
