import type { SketchToolDef } from '../sketch/registry';

/**
 * A single action can have zero (""), one ("L"), or multiple (["L", "Pen:Side"])
 * bindings. Storing a plain string for 0–1 bindings preserves full backward
 * compatibility with existing saved profiles and JSON exports.
 */
export type KeybindingEntry = string | string[];
export type KeybindingMap = Record<string, KeybindingEntry>;

export type SystemActionId =
  | 'nav.orbit'
  | 'nav.pan'
  | 'nav.zoom'
  | 'nav.fitView'
  | 'nav.homeView'
  | 'edit.undo'
  | 'edit.redo'
  | 'edit.repeat'
  | 'edit.delete'
  | 'edit.save'
  | 'ui.commandPalette';

export interface SystemKeybindingAction {
  id: SystemActionId;
  label: string;
  section: 'Navigation' | 'Edit';
  defaults: readonly string[];
  hint?: string;
  /** Hold-and-drag camera action (active while the bound key or pointer button is held). */
  holdMode?: boolean;
}

export const SYSTEM_KEYBINDING_ACTIONS: readonly SystemKeybindingAction[] = [
  {
    id: 'nav.orbit',
    label: 'Orbit (Hold)',
    section: 'Navigation',
    defaults: [],
    hint: 'Hold key, mouse button, or S Pen side button and move/drag to orbit — keeps your other Navigation settings untouched',
    holdMode: true,
  },
  {
    id: 'nav.pan',
    label: 'Pan (Hold)',
    section: 'Navigation',
    defaults: [],
    hint: 'Hold key, mouse button, or S Pen side button and move/drag to pan — keeps your other Navigation settings untouched',
    holdMode: true,
  },
  {
    id: 'nav.zoom',
    label: 'Zoom (Hold)',
    section: 'Navigation',
    defaults: [],
    hint: 'Hold key, mouse button, or S Pen side button and drag up/down to zoom',
    holdMode: true,
  },
  {
    id: 'nav.fitView',
    label: 'Fit / Frame All',
    section: 'Navigation',
    defaults: ['F6'],
  },
  {
    id: 'nav.homeView',
    label: 'Home View',
    section: 'Navigation',
    defaults: [],
  },
  {
    id: 'edit.undo',
    label: 'Undo',
    section: 'Edit',
    defaults: ['Ctrl+Z'],
  },
  {
    id: 'edit.redo',
    label: 'Redo',
    section: 'Edit',
    defaults: ['Ctrl+Y', 'Ctrl+Shift+Z'],
  },
  {
    id: 'edit.repeat',
    label: 'Repeat Last Command',
    section: 'Edit',
    defaults: ['Space'],
  },
  {
    id: 'edit.delete',
    label: 'Delete Selection',
    section: 'Edit',
    defaults: ['Delete', 'Backspace'],
  },
  {
    id: 'edit.save',
    label: 'Save Design',
    section: 'Edit',
    defaults: ['Ctrl+S'],
  },
  {
    id: 'ui.commandPalette',
    label: 'Command Palette (S Menu)',
    section: 'Edit',
    defaults: ['S', 'Pen:Side'],
    hint: 'Opens the quick search command palette',
  },
];

const SYSTEM_ACTION_BY_ID = new Map<string, SystemKeybindingAction>(
  SYSTEM_KEYBINDING_ACTIONS.map((a) => [a.id, a]),
);

const IGNORED_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Dead',
  'Unidentified',
  'Process',
]);

const NAMED_KEY_ALIASES: Record<string, string> = {
  ' ': 'Space',
  space: 'Space',
  spacebar: 'Space',
  del: 'Delete',
  delete: 'Delete',
  backspace: 'Backspace',
  bksp: 'Backspace',
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pgup: 'PageUp',
  pagedown: 'PageDown',
  pgdn: 'PageDown',
  insert: 'Insert',
  ins: 'Insert',
  arrowup: 'ArrowUp',
  up: 'ArrowUp',
  arrowdown: 'ArrowDown',
  down: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  left: 'ArrowLeft',
  arrowright: 'ArrowRight',
  right: 'ArrowRight',
};

const POINTER_TOKEN_ALIASES: Record<string, string> = {
  'pen:side': 'Pen:Side',
  'pen:barrel': 'Pen:Side',
  'pen:eraser': 'Pen:Side',
  penside: 'Pen:Side',
  spen: 'Pen:Side',
  's-pen': 'Pen:Side',
  'mouse:left': 'Mouse:Left',
  'mouse:middle': 'Mouse:Middle',
  'mouse:right': 'Mouse:Right',
  'mouse:back': 'Mouse:Back',
  'mouse:forward': 'Mouse:Forward',
  'mouse:btn6': 'Mouse:Btn6',
  mouse1: 'Mouse:Middle',
  mouse2: 'Mouse:Right',
  mouse3: 'Mouse:Back',
  mouse4: 'Mouse:Forward',
  mouse5: 'Mouse:Btn6',
};

const DISPLAY_TOKEN_LABELS: Record<string, string> = {
  'Pen:Side': 'S Pen Side',
  'Mouse:Left': 'Mouse Left',
  'Mouse:Middle': 'Mouse Middle',
  'Mouse:Right': 'Mouse Right',
  'Mouse:Back': 'Mouse Back',
  'Mouse:Forward': 'Mouse Forward',
  'Mouse:Btn6': 'Mouse Btn 6',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Backspace: '⌫',
  Delete: 'Del',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
};

/**
 * Normalizes a shortcut token (keyboard key/chord, mouse button, or S Pen side button)
 * into canonical modifier order: `Ctrl+Alt+Shift+TOKEN`.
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
    else if (POINTER_TOKEN_ALIASES[lower]) key = POINTER_TOKEN_ALIASES[lower];
    else if (NAMED_KEY_ALIASES[lower]) key = NAMED_KEY_ALIASES[lower];
    else if (/^f\d{1,2}$/i.test(part)) key = part.toUpperCase();
    else key = part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1);
  }
  if (!key) return '';
  // Never allow bare Mouse:Left (would hijack clicking UI and viewport selection).
  if (key === 'Mouse:Left' && !alt) return '';

  const out: string[] = [];
  if (ctrl) out.push('Ctrl');
  if (alt) out.push('Alt');
  if (shift) out.push('Shift');
  out.push(key);
  return out.join('+');
}

export function splitBinding(binding: string): {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  token: string;
} | null {
  const norm = normalizeShortcut(binding);
  if (!norm) return null;
  const parts = norm.split('+');
  const token = parts[parts.length - 1] ?? '';
  if (!token) return null;
  return {
    ctrl: parts.includes('Ctrl'),
    alt: parts.includes('Alt'),
    shift: parts.includes('Shift'),
    token,
  };
}

export function isPointerBinding(binding: string): boolean {
  const parsed = splitBinding(binding);
  if (!parsed) return false;
  return parsed.token.startsWith('Mouse:') || parsed.token.startsWith('Pen:');
}

export function isPenSideBinding(binding: string): boolean {
  const parsed = splitBinding(binding);
  return parsed?.token === 'Pen:Side';
}

export function isKeyboardBinding(binding: string): boolean {
  const parsed = splitBinding(binding);
  if (!parsed) return false;
  return !parsed.token.startsWith('Mouse:') && !parsed.token.startsWith('Pen:');
}

/** Human-readable label for a canonical binding token (e.g. `Pen:Side` -> `S Pen Side`). */
export function formatBindingLabel(binding: string): string {
  const norm = normalizeShortcut(binding);
  if (!norm) return '';
  const parts = norm.split('+');
  const last = parts[parts.length - 1];
  const mapped = DISPLAY_TOKEN_LABELS[last] ?? last;
  return [...parts.slice(0, -1), mapped].join('+');
}

/** Parses a stored `KeybindingEntry` (`string | string[]`) into a deduplicated list of canonical bindings. */
export function parseKeybindingEntry(entry: KeybindingEntry | undefined): string[] {
  if (entry === undefined) return [];
  const rawList = Array.isArray(entry) ? entry : [entry];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const norm = normalizeShortcut(item);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

/**
 * Serializes a list of bindings back into compact storage form:
 * 0 items -> `""`, 1 item -> `"L"`, 2+ items -> `["L", "Pen:Side"]`.
 */
export function serializeKeybindingList(bindings: readonly string[]): KeybindingEntry {
  const clean = parseKeybindingEntry([...bindings]);
  if (clean.length === 0) return '';
  if (clean.length === 1) return clean[0];
  return clean;
}

/**
 * Converts a browser KeyboardEvent into a normalized shortcut string,
 * or returns `null` if the event is a bare modifier or non-bindable key.
 */
export function shortcutFromKeyboardEvent(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> & { code?: string },
  opts?: { allowNavigationKeys?: boolean },
): string | null {
  if (!e.key || IGNORED_KEYS.has(e.key)) return null;
  let key = '';
  const lower = e.key.toLowerCase();

  if (e.key === ' ' || e.code === 'Space') {
    key = 'Space';
  } else if (e.key.length === 1) {
    key = e.key.toUpperCase();
  } else if (/^F\d{1,2}$/i.test(e.key)) {
    key = e.key.toUpperCase();
  } else if (
    lower === 'delete' ||
    lower === 'backspace' ||
    lower === 'home' ||
    lower === 'end' ||
    lower === 'pageup' ||
    lower === 'pagedown' ||
    lower === 'insert' ||
    lower === 'arrowup' ||
    lower === 'arrowdown' ||
    lower === 'arrowleft' ||
    lower === 'arrowright'
  ) {
    key = NAMED_KEY_ALIASES[lower] ?? '';
  } else if (opts?.allowNavigationKeys && (lower === 'tab' || lower === 'enter' || lower === 'escape')) {
    key = NAMED_KEY_ALIASES[lower] ?? '';
  } else {
    return null;
  }

  if (!key) return null;

  const out: string[] = [];
  if (e.ctrlKey || e.metaKey) out.push('Ctrl');
  if (e.altKey) out.push('Alt');
  if (e.shiftKey) out.push('Shift');
  out.push(key);
  return out.join('+');
}

export interface PointerShortcutInput {
  pointerType?: string;
  button?: number;
  buttons?: number;
  pressure?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

/**
 * Converts a PointerEvent/MouseEvent into a normalized pointer/button binding token,
 * or `null` for normal left-click / touch / pen tip contact.
 */
export function shortcutFromPointerEvent(e: PointerShortcutInput): string | null {
  const pointerType = e.pointerType ?? 'mouse';
  if (pointerType === 'touch') return null;

  let token = '';
  if (pointerType === 'pen') {
    const buttons = e.buttons ?? 0;
    const isEraser = e.button === 5 || (buttons & 32) !== 0;
    const isSecondary = e.button === 2 || (buttons & 2) !== 0;
    const isHoverBarrel = (buttons & 1) !== 0 && e.pressure === 0;
    if (isEraser || isSecondary || isHoverBarrel) {
      token = 'Pen:Side';
    } else {
      return null;
    }
  } else {
    // Mouse (or trackball / multi-button CAD mouse)
    if (e.button === 1) token = 'Mouse:Middle';
    else if (e.button === 2) token = 'Mouse:Right';
    else if (e.button === 3) token = 'Mouse:Back';
    else if (e.button === 4) token = 'Mouse:Forward';
    else if (typeof e.button === 'number' && e.button >= 5) token = 'Mouse:Btn6';
    else if (e.button === 0 && e.altKey) token = 'Mouse:Left';
    else return null;
  }

  const out: string[] = [];
  if (e.ctrlKey || e.metaKey) out.push('Ctrl');
  if (e.altKey) out.push('Alt');
  if (e.shiftKey) out.push('Shift');
  out.push(token);
  return out.join('+');
}

/**
 * Returns ALL effective bindings for a registered tool given user overrides.
 * An explicit empty override (`""` or `[]`) unbinds all default shortcuts.
 */
export function effectiveToolBindings(
  tool: Pick<SketchToolDef, 'id' | 'shortcut' | 'extraShortcuts'>,
  overrides: KeybindingMap,
): string[] {
  if (Object.prototype.hasOwnProperty.call(overrides, tool.id)) {
    return parseKeybindingEntry(overrides[tool.id]);
  }
  const defaults: string[] = [];
  if (tool.shortcut) defaults.push(tool.shortcut);
  if (tool.extraShortcuts) defaults.push(...tool.extraShortcuts);
  return parseKeybindingEntry(defaults);
}

/**
 * Returns the primary effective shortcut for a tool (prefers the first keyboard binding
 * for menus/tooltips, falling back to the first pointer binding if none).
 */
export function effectiveToolShortcut(
  tool: Pick<SketchToolDef, 'id' | 'shortcut' | 'extraShortcuts'>,
  overrides: KeybindingMap,
): string {
  const all = effectiveToolBindings(tool, overrides);
  if (all.length === 0) return '';
  return all.find(isKeyboardBinding) ?? all[0];
}

/**
 * Returns ALL effective bindings for a built-in system action (`nav.*`, `edit.*`, `ui.*`).
 */
export function effectiveSystemBindings(
  actionId: SystemActionId,
  overrides: KeybindingMap,
): string[] {
  if (Object.prototype.hasOwnProperty.call(overrides, actionId)) {
    return parseKeybindingEntry(overrides[actionId]);
  }
  const spec = SYSTEM_ACTION_BY_ID.get(actionId);
  return spec ? parseKeybindingEntry([...spec.defaults]) : [];
}

/**
 * Returns all custom bindings for hold-to-navigate camera actions (`nav.orbit`, `nav.pan`, `nav.zoom`).
 */
export function getCustomNavBindings(overrides: KeybindingMap): {
  orbit: string[];
  pan: string[];
  zoom: string[];
} {
  return {
    orbit: effectiveSystemBindings('nav.orbit', overrides),
    pan: effectiveSystemBindings('nav.pan', overrides),
    zoom: effectiveSystemBindings('nav.zoom', overrides),
  };
}

/**
 * Returns which hold-to-navigate camera action (`orbit` | `pan` | `zoom`) is bound to a
 * given normalized binding token (e.g. `Pen:Side`, `Mouse:Back`, `Q`), or `null`.
 */
export function matchCustomNavBinding(
  pressed: string,
  overrides: KeybindingMap,
): 'orbit' | 'pan' | 'zoom' | null {
  const norm = normalizeShortcut(pressed);
  if (!norm) return null;
  const nav = getCustomNavBindings(overrides);
  if (nav.orbit.includes(norm)) return 'orbit';
  if (nav.pan.includes(norm)) return 'pan';
  if (nav.zoom.includes(norm)) return 'zoom';
  return null;
}

export type ResolvedBindingTarget =
  | { kind: 'system'; actionId: SystemActionId }
  | { kind: 'tool'; tool: SketchToolDef };

/**
 * Resolves ANY canonical binding token (keyboard key/chord, mouse button, or S Pen side button)
 * against both system actions and registered tools.
 * Explicit user overrides ALWAYS take precedence over built-in defaults (so binding `Pen:Side`
 * to Orbit, Pan, Line, or Undo automatically overrides Command Palette's default `Pen:Side`).
 */
export function resolveBindingTarget(
  pressed: string,
  tools: SketchToolDef[],
  overrides: KeybindingMap,
): ResolvedBindingTarget | null {
  const norm = normalizeShortcut(pressed);
  if (!norm) return null;

  // 1. Explicit user overrides on system actions first (e.g. nav.orbit, edit.undo)
  for (const action of SYSTEM_KEYBINDING_ACTIONS) {
    if (!Object.prototype.hasOwnProperty.call(overrides, action.id)) continue;
    if (parseKeybindingEntry(overrides[action.id]).includes(norm)) {
      return { kind: 'system', actionId: action.id };
    }
  }

  // 2. Explicit user overrides on tools
  for (const tool of tools) {
    if (!Object.prototype.hasOwnProperty.call(overrides, tool.id)) continue;
    if (parseKeybindingEntry(overrides[tool.id]).includes(norm)) {
      return { kind: 'tool', tool };
    }
  }

  // 3. Default bindings on non-overridden system actions
  for (const action of SYSTEM_KEYBINDING_ACTIONS) {
    if (Object.prototype.hasOwnProperty.call(overrides, action.id)) continue;
    if (parseKeybindingEntry([...action.defaults]).includes(norm)) {
      return { kind: 'system', actionId: action.id };
    }
  }

  // 4. Default bindings on non-overridden tools
  for (const tool of tools) {
    if (Object.prototype.hasOwnProperty.call(overrides, tool.id)) continue;
    if (effectiveToolBindings(tool, overrides).includes(norm)) {
      return { kind: 'tool', tool };
    }
  }

  return null;
}

/**
 * Finds the registered tool matching a KeyboardEvent, respecting custom multi-bindings.
 */
export function findToolForShortcutEvent(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> & { code?: string },
  tools: SketchToolDef[],
  overrides: KeybindingMap,
): SketchToolDef | undefined {
  const pressed = shortcutFromKeyboardEvent(e);
  if (!pressed) return undefined;

  // 1. Check explicit custom overrides first so user bindings always win
  for (const tool of tools) {
    if (Object.prototype.hasOwnProperty.call(overrides, tool.id)) {
      if (parseKeybindingEntry(overrides[tool.id]).includes(pressed)) return tool;
    }
  }

  // 2. Check default shortcuts for tools that have not been overridden
  for (const tool of tools) {
    if (Object.prototype.hasOwnProperty.call(overrides, tool.id)) continue;
    if (effectiveToolBindings(tool, overrides).includes(pressed)) return tool;
  }
  return undefined;
}

/**
 * Checks whether a KeyboardEvent matches a specific system action's effective bindings
 * (respecting custom overrides and explicit unbinding).
 */
export function eventMatchesSystemAction(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> & { code?: string },
  actionId: SystemActionId,
  overrides: KeybindingMap,
): boolean {
  const pressed = shortcutFromKeyboardEvent(e);
  if (!pressed) return false;
  return effectiveSystemBindings(actionId, overrides).includes(pressed);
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
