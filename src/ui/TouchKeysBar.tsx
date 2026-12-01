/**
 * Skinny right-edge shortcut key bar for tablet, phone, and pen use without a keyboard.
 * Shown automatically on tablets/phones (or when locally enabled in Settings),
 * never synced to the cloud so desktop & MacBook computers stay untouched.
 */
import type { CSSProperties } from 'react';
import { usePrintStore } from '../print/printStore';
import { useAssetStore } from '../session/assetStore';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { sketchToolForKey, startRegisteredTool } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { useToolCoordinator } from '../session/toolCoordinator';
import { useDeviceKind } from './deviceLayout';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';

interface KeySpec {
  id: string;
  label: string;
  title: string;
  keyChar?: string;
  kind?: 'esc' | 'tool' | 'del' | 'enter' | 'palette';
  toolId?: string;
}

const KEYS: readonly (KeySpec | 'divider')[] = [
  { id: 'esc', label: 'Esc', title: 'Escape / Cancel current tool', kind: 'esc' },
  'divider',
  { id: 'l', label: 'L', title: 'Line (L)', keyChar: 'l', kind: 'tool', toolId: 'line' },
  { id: 'x', label: 'X', title: 'Toggle Construction (X)', keyChar: 'x', kind: 'tool', toolId: 'sketch.construction' },
  { id: 'q', label: 'Q', title: 'Extrude (Q)', keyChar: 'q', kind: 'tool', toolId: 'extrude' },
  'divider',
  { id: 'del', label: 'Del', title: 'Delete selected item', kind: 'del' },
  { id: 'enter', label: '↵', title: 'Confirm / Apply (Enter)', kind: 'enter' },
  { id: 's', label: 'S', title: 'Command Search (S)', kind: 'palette' },
];

export function TouchKeysBar({
  onTogglePalette,
}: {
  onTogglePalette: () => void;
}) {
  const touchKeys = useSettingsStore((s) => s.touchKeys);
  const device = useDeviceKind();
  const settingsOpen = useSettingsStore((s) => s.open);
  const assetsOpen = useAssetStore((s) => s.open);
  const fusionLibraryOpen = useFusionLibraryStore((s) => s.open);
  const printActive = usePrintStore((s) => s.active);

  const sketchMode = useSketchStore((s) => s.mode);
  const sketchTool = useSketchStore((s) => s.tool);
  const constraintTool = useSketchStore((s) => s.constraintTool);
  const activeToolId = useToolCoordinator((s) => s.activeToolId);

  const visible =
    (touchKeys === 'on' || (touchKeys === 'auto' && device !== 'desktop')) &&
    !settingsOpen &&
    !assetsOpen &&
    !fusionLibraryOpen &&
    !printActive;

  if (!visible) return null;

  const blurNonFormInput = () => {
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')
    ) {
      active.blur();
    }
  };

  const triggerKey = (spec: KeySpec) => {
    if (spec.kind === 'esc') {
      blurNonFormInput();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      return;
    }
    if (spec.kind === 'palette') {
      blurNonFormInput();
      onTogglePalette();
      return;
    }
    if (spec.kind === 'del') {
      blurNonFormInput();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
      return;
    }
    if (spec.kind === 'enter') {
      const activeEl = document.activeElement as HTMLElement | null;
      const form = activeEl?.closest?.('form') as HTMLFormElement | null;
      if (form) {
        form.requestSubmit();
        return;
      }
      blurNonFormInput();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      return;
    }
    if (spec.kind === 'tool' && spec.keyChar) {
      blurNonFormInput();
      const sketchNow = useSketchStore.getState();
      if (
        spec.keyChar === 'm' &&
        sketchNow.sketchId &&
        (sketchNow.mode === 'sketch' || sketchNow.mode === 'draw')
      ) {
        if (!startRegisteredTool('sketchMove')) sketchNow.startSketchMove();
        return;
      }
      sketchToolForKey(spec.keyChar)?.start();
    }
  };

  const isKeyActive = (spec: KeySpec): boolean => {
    if (spec.kind !== 'tool' || !spec.toolId) return false;
    if (spec.toolId === 'move' && sketchMode === 'draw' && sketchTool === 'sketchMove') return true;
    if (spec.toolId === 'dimension.distance' && constraintTool === 'distance') return true;
    if (sketchMode === 'draw' && sketchTool === spec.toolId) return true;
    return activeToolId === spec.toolId;
  };

  return (
    <div
      role="toolbar"
      aria-label="Shortcut keys"
      aria-orientation="vertical"
      className="gcad-touch-keys"
      onPointerDown={(e) => e.stopPropagation()}
      style={railStyle}
    >
      <style>{`.gcad-touch-keys::-webkit-scrollbar { display: none; }`}</style>
      {KEYS.map((item, idx) => {
        if (item === 'divider') {
          return <div key={`div_${idx}`} aria-hidden style={dividerStyle} />;
        }
        const active = isKeyActive(item);
        const isEsc = item.kind === 'esc';
        const isPalette = item.kind === 'palette';
        return (
          <button
            key={item.id}
            type="button"
            aria-label={item.title}
            aria-pressed={item.kind === 'tool' ? active : undefined}
            title={item.title}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => triggerKey(item)}
            style={keyBtnStyle(active, isEsc, isPalette)}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

const railStyle: CSSProperties = {
  position: 'fixed',
  right: 10,
  top: '50%',
  transform: 'translateY(-50%)',
  zIndex: 74,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 5,
  width: 44,
  padding: '6px 4px',
  maxHeight: 'calc(100vh - 140px)',
  overflowY: 'auto',
  scrollbarWidth: 'none',
  borderRadius: 11,
  background: cssVar('chrome'),
  border: `1px solid ${cssVar('border-strong')}`,
  boxShadow: cssVar('shadow'),
  userSelect: 'none',
  touchAction: 'pan-y',
};

const dividerStyle: CSSProperties = {
  width: 24,
  height: 1,
  margin: '1px 0',
  background: cssVar('divider'),
  flex: 'none',
};

function keyBtnStyle(active: boolean, isEsc: boolean, isPalette: boolean): CSSProperties {
  return {
    width: 36,
    height: 32,
    padding: 0,
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 7,
    border: `1px solid ${
      active
        ? cssVar('accent-border-strong')
        : isPalette
          ? cssVar('accent-border')
          : isEsc
            ? cssVar('danger-border')
            : cssVar('border')
    }`,
    background: active
      ? cssVar('accent-soft')
      : isPalette
        ? `color-mix(in srgb, ${cssVar('accent')} 10%, transparent)`
        : cssVar('section-bg'),
    color: active
      ? cssVar('accent')
      : isEsc
        ? cssVar('danger')
        : isPalette
          ? cssVar('accent')
          : cssVar('text'),
    fontSize: 12,
    fontWeight: 700,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    lineHeight: 1,
    cursor: 'pointer',
  };
}
