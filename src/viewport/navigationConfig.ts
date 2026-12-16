/**
 * Configurable 3D viewport navigation presets and mouse bindings.
 *
 * Plain Left-drag, Shift+Left-drag, and Ctrl+Left-drag are intentionally excluded
 * from camera bindings so navigation never conflicts with tool picking, marquee,
 * or Swipe-to-Select.
 */

export type NavigationPresetId =
  | 'kerno'
  | 'fusion'
  | 'onshape'
  | 'solidworks'
  | 'blender'
  | 'custom';

export type MouseNavBinding =
  | 'none'
  | 'right'
  | 'shift+right'
  | 'ctrl+right'
  | 'alt+right'
  | 'middle'
  | 'shift+middle'
  | 'ctrl+middle'
  | 'alt+middle'
  | 'alt+left';

export type OrbitMode = 'free' | 'constrained';

export interface NavigationSettings {
  preset: NavigationPresetId;
  orbitMode: OrbitMode;
  orbit: MouseNavBinding;
  orbitAlt: MouseNavBinding;
  pan: MouseNavBinding;
  panAlt: MouseNavBinding;
  dragZoom: MouseNavBinding;
  reverseZoom: boolean;
  zoomSpeed: number;
  orbitSpeed: number;
  panSpeed: number;
  spaceMouseSpeed?: number;
  spaceMouseInvert?: boolean;
}

export interface NavigationPresetSpec {
  id: Exclude<NavigationPresetId, 'custom'>;
  label: string;
  tagline: string;
  orbit: MouseNavBinding;
  orbitAlt: MouseNavBinding;
  pan: MouseNavBinding;
  panAlt: MouseNavBinding;
  dragZoom: MouseNavBinding;
  reverseZoom?: boolean;
}

export const MOUSE_NAV_BINDING_OPTIONS: ReadonlyArray<{
  value: MouseNavBinding;
  label: string;
}> = [
  { value: 'none', label: 'Disabled' },
  { value: 'right', label: 'Right-drag' },
  { value: 'shift+right', label: 'Shift + Right-drag' },
  { value: 'ctrl+right', label: 'Ctrl + Right-drag' },
  { value: 'alt+right', label: 'Alt + Right-drag' },
  { value: 'middle', label: 'Middle-drag' },
  { value: 'shift+middle', label: 'Shift + Middle-drag' },
  { value: 'ctrl+middle', label: 'Ctrl + Middle-drag' },
  { value: 'alt+middle', label: 'Alt + Middle-drag' },
  { value: 'alt+left', label: 'Alt + Left-drag' },
];

export const NAVIGATION_PRESETS: ReadonlyArray<NavigationPresetSpec> = [
  {
    id: 'kerno',
    label: 'Kerno (Default)',
    tagline: 'Right-drag or Shift + Middle to orbit · Middle to pan',
    orbit: 'right',
    orbitAlt: 'shift+middle',
    pan: 'middle',
    panAlt: 'none',
    dragZoom: 'none',
  },
  {
    id: 'fusion',
    label: 'Fusion 360',
    tagline: 'Shift + Middle to orbit · Middle to pan',
    orbit: 'shift+middle',
    orbitAlt: 'none',
    pan: 'middle',
    panAlt: 'none',
    dragZoom: 'none',
  },
  {
    id: 'onshape',
    label: 'Onshape',
    tagline: 'Right-drag to orbit · Middle or Ctrl + Right to pan',
    orbit: 'right',
    orbitAlt: 'none',
    pan: 'middle',
    panAlt: 'ctrl+right',
    dragZoom: 'none',
  },
  {
    id: 'solidworks',
    label: 'SolidWorks',
    tagline: 'Middle-drag to orbit · Ctrl + Middle to pan · Shift + Middle to zoom',
    orbit: 'middle',
    orbitAlt: 'none',
    pan: 'ctrl+middle',
    panAlt: 'none',
    dragZoom: 'shift+middle',
  },
  {
    id: 'blender',
    label: 'Blender',
    tagline: 'Middle-drag to orbit · Shift + Middle to pan · Ctrl + Middle to zoom',
    orbit: 'middle',
    orbitAlt: 'none',
    pan: 'shift+middle',
    panAlt: 'none',
    dragZoom: 'ctrl+middle',
  },
];

export const DEFAULT_NAVIGATION_SETTINGS: NavigationSettings = {
  preset: 'kerno',
  orbitMode: 'free',
  orbit: 'right',
  orbitAlt: 'shift+middle',
  pan: 'middle',
  panAlt: 'none',
  dragZoom: 'none',
  reverseZoom: false,
  zoomSpeed: 1.0,
  orbitSpeed: 1.0,
  panSpeed: 1.0,
  spaceMouseSpeed: 1.0,
  spaceMouseInvert: false,
};

export function navigationPresetById(id: NavigationPresetId): NavigationPresetSpec | null {
  if (id === 'custom') return null;
  return NAVIGATION_PRESETS.find((p) => p.id === id) ?? null;
}

export function applyPresetToNavigation(
  current: NavigationSettings,
  presetId: NavigationPresetId,
): NavigationSettings {
  const spec = navigationPresetById(presetId);
  if (!spec) {
    return { ...current, preset: 'custom' };
  }
  return {
    ...current,
    preset: spec.id,
    orbit: spec.orbit,
    orbitAlt: spec.orbitAlt,
    pan: spec.pan,
    panAlt: spec.panAlt,
    dragZoom: spec.dragZoom,
  };
}

export function bindingLabel(binding: MouseNavBinding): string {
  return MOUSE_NAV_BINDING_OPTIONS.find((o) => o.value === binding)?.label ?? binding;
}

export type ResolvedPointerNavAction = 'orbit' | 'shift-orbit' | 'pan' | 'zoom' | 'none';

/** Convert a pointer down event's button + modifiers into a MouseNavBinding key (or null if reserved for tools). */
export function pointerEventToMouseBinding(e: {
  pointerType: string;
  button: number;
  shiftKey: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}): MouseNavBinding | null {
  if (e.pointerType === 'touch') return null;
  const shift = Boolean(e.shiftKey);
  const ctrl = Boolean(e.ctrlKey || e.metaKey);
  const alt = Boolean(e.altKey);

  // Only allow single-modifier combos (or bare middle/right) so bindings stay predictable.
  const modCount = (shift ? 1 : 0) + (ctrl ? 1 : 0) + (alt ? 1 : 0);
  if (modCount > 1) return null;

  if (e.button === 2) {
    if (shift) return 'shift+right';
    if (ctrl) return 'ctrl+right';
    if (alt) return 'alt+right';
    return 'right';
  }
  if (e.button === 1) {
    if (shift) return 'shift+middle';
    if (ctrl) return 'ctrl+middle';
    if (alt) return 'alt+middle';
    return 'middle';
  }
  if (e.button === 0) {
    // Plain Left, Shift+Left, and Ctrl+Left are reserved for selection/tools; only Alt+Left is assignable.
    if (alt) return 'alt+left';
    return null;
  }
  return null;
}

export function resolvePointerNavAction(
  e: {
    pointerType: string;
    button: number;
    shiftKey: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
  },
  config: NavigationSettings = DEFAULT_NAVIGATION_SETTINGS,
): ResolvedPointerNavAction {
  const binding = pointerEventToMouseBinding(e);
  if (!binding || binding === 'none') return 'none';

  if (binding === config.orbit || binding === config.orbitAlt) {
    // Preserve deferred shift-orbit capture when Shift + Middle is pressed.
    if (e.shiftKey && e.button === 1) return 'shift-orbit';
    return 'orbit';
  }
  if (binding === config.pan || binding === config.panAlt) {
    return 'pan';
  }
  if (binding === config.dragZoom) {
    return 'zoom';
  }
  return 'none';
}

export interface NavigationConflict {
  binding: MouseNavBinding;
  actions: string[];
}

/** Detect duplicate non-'none' bindings assigned to multiple navigation actions. */
export function findNavigationConflicts(config: NavigationSettings): NavigationConflict[] {
  const map = new Map<MouseNavBinding, string[]>();
  const add = (binding: MouseNavBinding, actionLabel: string) => {
    if (binding === 'none') return;
    const list = map.get(binding) ?? [];
    if (!list.includes(actionLabel)) list.push(actionLabel);
    map.set(binding, list);
  };
  add(config.orbit, 'Orbit');
  add(config.orbitAlt, 'Orbit');
  add(config.pan, 'Pan');
  add(config.panAlt, 'Pan');
  add(config.dragZoom, 'Drag Zoom');

  const conflicts: NavigationConflict[] = [];
  for (const [binding, actions] of map.entries()) {
    if (actions.length > 1) {
      conflicts.push({ binding, actions });
    }
  }
  return conflicts;
}
