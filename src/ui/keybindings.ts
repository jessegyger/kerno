import type { SketchToolDef } from '../sketch/registry';

const IGNORED_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'Tab',
  'Escape',
  'Enter',
  'Backspace',
  'Delete',
  ' ',
  'Dead',
  'Unidentified',
]);

/**
 * Normalizes a shortcut string into canonical modifier order:
 * `Ctrl+Alt+Shift+KEY` (or just `KEY` for plain letter/digit/F-keys).
 */
export function normalizeShortcut(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const parts = trimmed
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';

  let ctrl = false;
  let alt = false;
  let shift = false;
  let key = '';

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control' || lower === 'cmd' || lower === 'meta') ctrl = true;
    else if (lower === 'alt' || lower === 'option') alt = true;
    else if (lower === 'shift') shift = true;
    else key = part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1);
  }
  if (!key) return '';

  const out: string[] = [];
  if (ctrl) out.push('Ctrl');
  if (alt) out.push('Alt');
  if (shift) out.push('Shift');
  out.push(key);
  return out.join('+');
}

/**
 * Converts a browser KeyboardEvent into a normalized shortcut string,
 * or returns `null` if the event is a bare modifier or non-bindable key.
 */
export function shortcutFromKeyboardEvent(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): string | null {
  if (!e.key || IGNORED_KEYS.has(e.key)) return null;
  let key = e.key;
  if (key.length === 1) {
    key = key.toUpperCase();
  } else if (/^F\d{1,2}$/i.test(key)) {
    key = key.toUpperCase();
  } else {
    return null;
  }

  const out: string[] = [];
  if (e.ctrlKey || e.metaKey) out.push('Ctrl');
  if (e.altKey) out.push('Alt');
  if (e.shiftKey) out.push('Shift');
  out.push(key);
  return out.join('+');
}

/**
 * Returns the effective shortcut for a tool given user overrides.
 * An explicit empty string (`""`) override unbinds the default shortcut.
 */
export function effectiveToolShortcut(
  tool: Pick<SketchToolDef, 'id' | 'shortcut'>,
  overrides: Record<string, string>,
): string {
  if (Object.prototype.hasOwnProperty.call(overrides, tool.id)) {
    return normalizeShortcut(overrides[tool.id] ?? '');
  }
  return normalizeShortcut(tool.shortcut ?? '');
}

/**
 * Finds the registered tool matching a KeyboardEvent, respecting custom keybindings.
 */
export function findToolForShortcutEvent(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  tools: SketchToolDef[],
  overrides: Record<string, string>,
): SketchToolDef | undefined {
  const pressed = shortcutFromKeyboardEvent(e);
  if (!pressed) return undefined;

  // 1. Check explicit custom overrides first so user bindings always win
  for (const tool of tools) {
    if (Object.prototype.hasOwnProperty.call(overrides, tool.id)) {
      if (normalizeShortcut(overrides[tool.id] ?? '') === pressed) return tool;
    }
  }

  // 2. Check default shortcuts for tools that have not been overridden
  for (const tool of tools) {
    if (Object.prototype.hasOwnProperty.call(overrides, tool.id)) continue;
    if (tool.shortcut && normalizeShortcut(tool.shortcut) === pressed) return tool;
    if (tool.extraShortcuts?.some((s) => normalizeShortcut(s) === pressed)) return tool;
  }
  return undefined;
}

/**
 * Fusion 360 shortcut preset mapped to gcad's registered tool IDs.
 */
export const FUSION_360_KEYBINDINGS: Record<string, string> = {
  line: 'L',
  rectangle: 'R',
  circle: 'C',
  arc: 'A',
  trim: 'T',
  offset: 'O',
  'dimension.distance': 'D',
  'sketch.construction': 'X',
  extrude: 'E',
  fillet: 'F',
  hole: 'H',
  move: 'M',
  measure: 'I',
};
