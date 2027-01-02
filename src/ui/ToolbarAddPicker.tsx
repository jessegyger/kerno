/**
 * Shared "+" toolbar button picker used in Customize Toolbars mode by both
 * SketchToolbar (all toolbars) and TouchKeysBar.
 *
 * Order:
 * 1. Tool icon categories (Draw, Constraints, Solid, Primitives, Construction + Variables)
 * 2. Edit (Undo, Redo)
 * 3. File & Workspace (New Part, Import, Insert into Design, Fusion Library, Assets, Print, Export)
 * 4. Recommended Keys (Shift, Esc, Enter, Del, 123, S, X)
 * 5. Mapped Keyboard Shortcuts (dynamically linked to Settings -> Keybindings)
 *
 * On touch/pen: quick tap adds/removes a button; press-and-hold + drag glides over icons
 * and shows a floating name label above your finger without scrolling or triggering a click.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowBigUp, Calculator, CornerDownLeft, X } from 'lucide-react';
import { tSection, tTool, useT } from '../i18n';
import { usePluginStore } from '../plugins/registry';
import { sketchSections, type SketchToolDef } from '../sketch/registry';
import { effectiveToolShortcut } from './keybindings';
import { TOUCH_KEY_SPECS } from './touchKeysStore';
import { buildExtraToolbarTools, toolColorFor } from './toolbarCatalog';
import { useToolbarStore, type TouchKeyId } from './toolbarStore';
import { cssVar } from './theme';
import { Z_MENU } from './windowFocus';

const RECOMMENDED_KEY_IDS: readonly TouchKeyId[] = ['shift', 'esc', 'enter', 'del', 'numpad', 's', 'x'];
const SCRUB_HOLD_MS = 220;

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

interface ScrubPreview {
  key: string;
  label: string;
  color: string;
  x: number;
  y: number;
}

export function ToolbarAddPicker({
  anchor,
  hasKey,
  hasTool,
  onToggleKey,
  onToggleTool,
  onClose,
}: ToolbarAddPickerProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const keybindings = useToolbarStore((s) => s.keybindings);

  // Touch/pen press-and-hold scrub preview state
  const [scrubPreview, setScrubPreview] = useState<ScrubPreview | null>(null);
  const scrubTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrubbingRef = useRef(false);
  const scrubStartRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const suppressClickUntilRef = useRef(0);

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

  // Prevent scroll only while actively holding & scrubbing to preview tool names.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onTouchMove = (e: TouchEvent) => {
      if (scrubbingRef.current) {
        e.preventDefault();
      }
    };
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => el.removeEventListener('touchmove', onTouchMove);
  }, []);

  useEffect(() => {
    return () => {
      if (scrubTimerRef.current) clearTimeout(scrubTimerRef.current);
    };
  }, []);

  const clearScrubTimer = () => {
    if (scrubTimerRef.current) {
      clearTimeout(scrubTimerRef.current);
      scrubTimerRef.current = null;
    }
  };

  const inspectAtPoint = (clientX: number, clientY: number) => {
    if (typeof document === 'undefined') return;
    const hit = document.elementFromPoint(clientX, clientY);
    const btn = hit?.closest?.('[data-picker-label]') as HTMLElement | null;
    if (!btn || !ref.current?.contains(btn)) {
      setScrubPreview(null);
      return;
    }
    const label = btn.getAttribute('data-picker-label');
    const key = btn.getAttribute('data-picker-key') ?? '';
    const color = btn.getAttribute('data-picker-color') || cssVar('text');
    if (!label) {
      setScrubPreview(null);
      return;
    }
    const rect = btn.getBoundingClientRect();
    setScrubPreview({
      key,
      label,
      color,
      x: rect.left + rect.width / 2,
      y: Math.min(rect.top, clientY - 12),
    });
  };

  const handleContainerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
    clearScrubTimer();
    scrubbingRef.current = false;
    scrubStartRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
    const startX = e.clientX;
    const startY = e.clientY;
    scrubTimerRef.current = setTimeout(() => {
      scrubTimerRef.current = null;
      if (!scrubStartRef.current) return;
      scrubbingRef.current = true;
      inspectAtPoint(startX, startY);
    }, SCRUB_HOLD_MS);
  };

  const handleContainerPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = scrubStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    if (!scrubbingRef.current) {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) {
        // User is scrolling the picker list; cancel hold timer cleanly.
        clearScrubTimer();
        scrubStartRef.current = null;
      }
      return;
    }
    inspectAtPoint(e.clientX, e.clientY);
  };

  const endScrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = scrubStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    clearScrubTimer();
    scrubStartRef.current = null;
    if (scrubbingRef.current) {
      scrubbingRef.current = false;
      suppressClickUntilRef.current = performance.now() + 450;
      setScrubPreview(null);
    }
  };

  const pluginRecords = usePluginStore((s) => s.records);
  const sections = useMemo(() => sketchSections(), [pluginRecords]);
  const extraTools = useMemo(() => buildExtraToolbarTools(), []);

  const { toolCategories, editTools, fileTools } = useMemo(() => {
    const varsEntry = extraTools.find((e) => e.tool.id === 'variables');
    const categories = sections.map((sec) => {
      const items = sec.tools.map((tool) => ({
        tool,
        color: toolColorFor(tool.id, sec.section),
      }));
      if (sec.section === 'Construction' && varsEntry) {
        items.push({ tool: varsEntry.tool, color: varsEntry.color });
      }
      return { section: sec.section, items };
    });
    return {
      toolCategories: categories,
      editTools: extraTools.filter((e) => e.section === 'Edit'),
      fileTools: extraTools.filter((e) => e.section === 'File'),
    };
  }, [sections, extraTools]);

  // Dynamically read effective keybindings (default + user overrides) so any remapped key updates live.
  const mappedShortcuts = useMemo(() => {
    const seen = new Set<string>();
    const list: { keyLabel: string; tool: SketchToolDef; color: string }[] = [];
    for (const sec of sections) {
      for (const tool of sec.tools) {
        const eff = effectiveToolShortcut(tool, keybindings);
        if (!eff) continue;
        if (seen.has(eff)) continue;
        seen.add(eff);
        list.push({ keyLabel: eff, tool, color: toolColorFor(tool.id, sec.section) });
      }
    }
    list.sort((a, b) => {
      // Single letters first alphabetically, then combo shortcuts
      const aSingle = a.keyLabel.length === 1 ? 0 : 1;
      const bSingle = b.keyLabel.length === 1 ? 0 : 1;
      if (aSingle !== bSingle) return aSingle - bSingle;
      return a.keyLabel.localeCompare(b.keyLabel);
    });
    return list;
  }, [sections, keybindings]);

  const width = 272;
  const maxHeight = Math.min(420, (typeof window !== 'undefined' ? window.innerHeight : 720) - 96);
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;

  let left = anchor.left;
  if (left + width > vw - 10) left = Math.max(10, vw - width - 10);
  let top = anchor.bottom + 8;
  if (top + maxHeight > vh - 46) {
    top = Math.max(10, anchor.top - maxHeight - 8);
  }

  const renderToolTile = (tool: SketchToolDef, color: string) => {
    const pinned = hasTool(tool.id);
    const eff = effectiveToolShortcut(tool, keybindings);
    const localizedLabel = tTool(tool.id, tool.label);
    const labelText = eff ? `${localizedLabel} (${eff})` : localizedLabel;
    const tileKey = `tool:${tool.id}`;
    const scrubbed = scrubPreview?.key === tileKey;
    return (
      <button
        key={tool.id}
        type="button"
        title={labelText}
        aria-label={localizedLabel}
        data-picker-key={tileKey}
        data-picker-label={labelText}
        data-picker-color={color}
        onClick={() => {
          if (performance.now() < suppressClickUntilRef.current) return;
          onToggleTool(tool.id);
        }}
        style={{
          position: 'relative',
          width: 32,
          height: 32,
          padding: 0,
          borderRadius: 6,
          border: `1px solid ${
            scrubbed
              ? cssVar('accent-border-strong')
              : pinned
                ? cssVar('accent-border-strong')
                : cssVar('border')
          }`,
          background: scrubbed
            ? cssVar('hover-fill')
            : pinned
              ? cssVar('accent-soft')
              : cssVar('section-bg'),
          color,
          boxShadow: scrubbed ? `0 0 0 1.5px ${cssVar('accent')}` : undefined,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
        }}
      >
        {tool.icon}
        {pinned ? (
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              top: 2,
              right: 2,
              width: 5,
              height: 5,
              borderRadius: '50%',
              background: cssVar('accent'),
            }}
          />
        ) : null}
      </button>
    );
  };

  return (
    <>
      <div
        ref={ref}
        role="dialog"
        aria-label={t('ws.picker.dialogAria')}
        className="gcad-thin-scroll"
        onPointerDown={handleContainerPointerDown}
        onPointerMove={handleContainerPointerMove}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onWheel={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          left,
          top,
          width,
          maxHeight,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          touchAction: 'pan-y',
          WebkitOverflowScrolling: 'touch',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: cssVar('text') }}>{t('ws.picker.title')}</span>
            <button
              type="button"
              aria-label={t('ws.picker.closeAria')}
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
          <span style={{ fontSize: 10, color: cssVar('text-muted') }}>
            {t('ws.picker.hint')}
          </span>
        </div>

        {/* 1. CAD Tool Categories (real category colors) */}
        {toolCategories.map((cat) => (
          <div key={cat.section} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={sectionHeaderStyle}>{tSection(cat.section)}</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {cat.items.map(({ tool, color }) => renderToolTile(tool, color))}
            </div>
          </div>
        ))}

        {/* 2. Edit (Undo / Redo) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={sectionHeaderStyle}>{t('ws.picker.edit')}</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {editTools.map(({ tool, color }) => renderToolTile(tool, color))}
          </div>
        </div>

        {/* 3. File & Workspace (Fusion Library, Assets, Print, Import/Insert, Export) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={sectionHeaderStyle}>{t('ws.picker.fileLibraries')}</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {fileTools.map(({ tool, color }) => renderToolTile(tool, color))}
          </div>
        </div>

        {/* 4. Recommended Keys at the bottom */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            paddingTop: 4,
            borderTop: `1px solid ${cssVar('border')}`,
          }}
        >
          <span style={sectionHeaderStyle}>{t('ws.picker.recommendedKeys')}</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {RECOMMENDED_KEY_IDS.map((keyId) => {
              const spec = TOUCH_KEY_SPECS[keyId];
              const pinned = hasKey(keyId);
              const tileKey = `key:${keyId}`;
              const scrubbed = scrubPreview?.key === tileKey;
              const keyColor =
                keyId === 'esc'
                  ? cssVar('danger')
                  : keyId === 'shift' || keyId === 'enter' || keyId === 's'
                    ? cssVar('accent')
                    : cssVar('text');
              return (
                <button
                  key={keyId}
                  type="button"
                  title={spec.title}
                  data-picker-key={tileKey}
                  data-picker-label={spec.title}
                  data-picker-color={keyColor}
                  onClick={() => {
                    if (performance.now() < suppressClickUntilRef.current) return;
                    onToggleKey(keyId);
                  }}
                  style={{
                    position: 'relative',
                    minWidth: 34,
                    height: 32,
                    padding: '0 7px',
                    borderRadius: 6,
                    border: `1px solid ${
                      scrubbed || pinned ? cssVar('accent-border-strong') : cssVar('border')
                    }`,
                    background: scrubbed
                      ? cssVar('hover-fill')
                      : pinned
                        ? cssVar('accent-soft')
                        : cssVar('section-bg'),
                    color: keyColor,
                    boxShadow: scrubbed ? `0 0 0 1.5px ${cssVar('accent')}` : undefined,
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

        {/* 5. Mapped Keyboard Shortcuts (linked live to Keybindings settings) */}
        {mappedShortcuts.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={sectionHeaderStyle}>{t('ws.picker.mappedKeys')}</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {mappedShortcuts.map(({ keyLabel, tool, color }) => {
                const pinned = hasTool(tool.id);
                const localizedLabel = tTool(tool.id, tool.label);
                const tileKey = `mapped:${keyLabel}:${tool.id}`;
                const scrubbed = scrubPreview?.key === tileKey;
                return (
                  <button
                    key={`key-${keyLabel}-${tool.id}`}
                    type="button"
                    title={`${keyLabel} — ${localizedLabel}`}
                    data-picker-key={tileKey}
                    data-picker-label={`${keyLabel} — ${localizedLabel}`}
                    data-picker-color={color}
                    onClick={() => {
                      if (performance.now() < suppressClickUntilRef.current) return;
                      onToggleTool(tool.id);
                    }}
                    style={{
                      minWidth: 30,
                      height: 30,
                      padding: keyLabel.length > 1 ? '0 6px' : 0,
                      borderRadius: 6,
                      border: `1px solid ${
                        scrubbed || pinned ? cssVar('accent-border-strong') : cssVar('border')
                      }`,
                      background: scrubbed
                        ? cssVar('hover-fill')
                        : pinned
                          ? cssVar('accent-soft')
                          : cssVar('section-bg'),
                      color: pinned ? cssVar('accent') : cssVar('text'),
                      boxShadow: scrubbed ? `0 0 0 1.5px ${cssVar('accent')}` : undefined,
                      fontSize: keyLabel.length > 1 ? 10 : 12,
                      fontWeight: 700,
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    {keyLabel}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      {/* Floating name tooltip during touch/pen press-and-hold drag */}
      {scrubPreview && typeof document !== 'undefined'
        ? createPortal(
            <div
              role="tooltip"
              style={{
                position: 'fixed',
                left: Math.max(12, Math.min(vw - 12, scrubPreview.x)),
                top: Math.max(12, scrubPreview.y - 36),
                transform: 'translateX(-50%)',
                zIndex: Z_MENU + 40,
                pointerEvents: 'none',
                padding: '5px 10px',
                borderRadius: 8,
                background: cssVar('chrome'),
                border: `1px solid ${cssVar('accent-border-strong')}`,
                boxShadow: '0 6px 20px rgba(0, 0, 0, 0.42)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                whiteSpace: 'nowrap',
                maxWidth: vw - 24,
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: scrubPreview.color,
                  flex: 'none',
                }}
              />
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: cssVar('text'),
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {scrubPreview.label}
              </span>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

const sectionHeaderStyle = {
  fontSize: 9.5,
  fontWeight: 700,
  letterSpacing: '0.06em',
  textTransform: 'uppercase' as const,
  color: cssVar('text-muted'),
};
