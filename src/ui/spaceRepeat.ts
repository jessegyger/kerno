/**
 * Space repeats the last command, the way Fusion does.
 * A text field, dimension box, or button keeps the key.
 */

export interface SpaceKeyState {
  key: string;
  code: string;
  repeat: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing: boolean;
}

export interface SpaceTarget {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

/** pass: the focused control or overlay handles Space. prevent: swallow it. repeat: run the last command. */
export type SpaceAction = 'pass' | 'prevent' | 'repeat';

const OWNING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'SUMMARY']);
const OWNING_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'button']);

export function isBareSpace(event: SpaceKeyState): boolean {
  if (event.isComposing) return false;
  if (event.key !== ' ' && event.code !== 'Space') return false;
  return !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

/** True when Space belongs to a text field, dimension box, or control that activates on Space. */
export function targetOwnsSpace(target: EventTarget | SpaceTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as SpaceTarget;
  if (el.isContentEditable) return true;
  if (el.tagName && OWNING_TAGS.has(el.tagName)) return true;
  const role = el.getAttribute?.('role');
  if (role && OWNING_ROLES.has(role)) return true;
  if (typeof el.closest === 'function') {
    return Boolean(
      el.closest(
        'input, textarea, select, button, a, summary, [contenteditable="true"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="button"]',
      ),
    );
  }
  return false;
}

export function spaceAction(
  event: SpaceKeyState,
  opts: {
    targetOwnsKey: boolean;
    dimensionEditing: boolean;
    paletteOpen: boolean;
    overlayOpen: boolean;
  },
): SpaceAction {
  if (!isBareSpace(event)) return 'pass';
  // A focused field must receive the character. Overlays such as the SVG editor use Space to pan.
  if (opts.targetOwnsKey || opts.overlayOpen) return 'pass';
  // The dimension editor is open and this key did not land in its input.
  if (opts.dimensionEditing || opts.paletteOpen || event.repeat) return 'prevent';
  return 'repeat';
}
