import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  effectiveSystemBindings,
  effectiveToolBindings,
  effectiveToolShortcut,
  formatBindingLabel,
  getCustomNavBindings,
  matchCustomNavBinding,
  normalizeShortcut,
  resolveBindingTarget,
  serializeKeybindingList,
  shortcutFromKeyboardEvent,
  shortcutFromPointerEvent,
} from './keybindings';
import { useToolbarStore } from './toolbarStore';
import { CadCameraController } from '../viewport/camera';
import { DEFAULT_NAVIGATION_SETTINGS } from '../viewport/navigationConfig';

function fakeElement() {
  return {
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    addEventListener: () => {},
    removeEventListener: () => {},
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
    contains: () => true,
  } as unknown as HTMLElement;
}

describe('multi-binding keybindings & pointer/S Pen tokens', () => {
  beforeEach(() => {
    useToolbarStore.getState().resetAllKeybindings();
  });

  it('normalizes keyboard chords, named keys, mouse buttons, and S Pen side button', () => {
    expect(normalizeShortcut('cmd+shift+z')).toBe('Ctrl+Shift+Z');
    expect(normalizeShortcut('space')).toBe('Space');
    expect(normalizeShortcut('pen:barrel')).toBe('Pen:Side');
    expect(normalizeShortcut('spen')).toBe('Pen:Side');
    expect(normalizeShortcut('shift+mouse:back')).toBe('Shift+Mouse:Back');
    expect(normalizeShortcut('mouse3')).toBe('Mouse:Back');
    expect(normalizeShortcut('mouse4')).toBe('Mouse:Forward');
    expect(normalizeShortcut('alt+mouse:left')).toBe('Alt+Mouse:Left');
    // Bare Mouse:Left is rejected so clicking UI cannot be hijacked
    expect(normalizeShortcut('mouse:left')).toBe('');

    expect(formatBindingLabel('Pen:Side')).toBe('S Pen Side');
    expect(formatBindingLabel('Shift+Mouse:Back')).toBe('Shift+Mouse Back');
    expect(formatBindingLabel('Ctrl+Shift+Z')).toBe('Ctrl+Shift+Z');
  });

  it('captures S Pen side button (hover, eraser bit, secondary) and extra mouse buttons while ignoring normal pen tip', () => {
    // Android Chrome hover S Pen side button (primary bit with pressure 0)
    expect(
      shortcutFromPointerEvent({ pointerType: 'pen', button: -1, buttons: 1, pressure: 0 }),
    ).toBe('Pen:Side');
    // Eraser / stylus-primary bit
    expect(
      shortcutFromPointerEvent({ pointerType: 'pen', button: 5, buttons: 32, pressure: 0 }),
    ).toBe('Pen:Side');
    // Normal pen tip drawing must NOT capture as Pen:Side
    expect(
      shortcutFromPointerEvent({ pointerType: 'pen', button: 0, buttons: 1, pressure: 0.45 }),
    ).toBeNull();
    // Extra mouse buttons
    expect(shortcutFromPointerEvent({ pointerType: 'mouse', button: 3, buttons: 8 })).toBe('Mouse:Back');
    expect(shortcutFromPointerEvent({ pointerType: 'mouse', button: 4, buttons: 16 })).toBe('Mouse:Forward');
    expect(
      shortcutFromPointerEvent({ pointerType: 'mouse', button: 3, buttons: 8, shiftKey: true }),
    ).toBe('Shift+Mouse:Back');
    // Plain left mouse click is ignored
    expect(shortcutFromPointerEvent({ pointerType: 'mouse', button: 0, buttons: 1 })).toBeNull();
    // Named keys
    expect(
      shortcutFromKeyboardEvent({ key: ' ', code: 'Space', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }),
    ).toBe('Space');
    expect(
      shortcutFromKeyboardEvent({ key: 'Delete', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }),
    ).toBe('Delete');
  });

  it('supports multiple bindings per action, round-trips JSON export/import, and prioritizes user overrides over defaults', () => {
    const tools = [
      { id: 'line', label: 'Line', section: 'Draw', shortcut: 'L', icon: null, start: () => {} },
      { id: 'extrude', label: 'Extrude', section: 'Solid', shortcut: 'E', icon: null, start: () => {} },
    ];

    // Add Pen:Side alongside L on Line without losing L
    useToolbarStore.getState().addKeybinding('line', 'Pen:Side', ['L']);
    const kb = useToolbarStore.getState().keybindings;
    expect(effectiveToolBindings(tools[0], kb)).toEqual(['L', 'Pen:Side']);
    // Primary tooltip shortcut prefers keyboard binding 'L'
    expect(effectiveToolShortcut(tools[0], kb)).toBe('L');

    // Explicit override of Pen:Side on Line wins over ui.commandPalette's default Pen:Side
    const resolvedPen = resolveBindingTarget('Pen:Side', tools, kb);
    expect(resolvedPen?.kind).toBe('tool');
    if (resolvedPen?.kind === 'tool') expect(resolvedPen.tool.id).toBe('line');

    // Removing Pen:Side leaves L intact as compact string
    useToolbarStore.getState().removeKeybinding('line', 'Pen:Side', ['L', 'Pen:Side']);
    expect(useToolbarStore.getState().keybindings.line).toBe('L');

    // Bind Pen:Side to nav.orbit + Mouse:Back to edit.undo and round-trip profile JSON
    useToolbarStore.getState().addKeybinding('nav.orbit', 'Pen:Side', []);
    useToolbarStore.getState().addKeybinding('edit.undo', 'Mouse:Back', ['Ctrl+Z']);
    expect(matchCustomNavBinding('Pen:Side', useToolbarStore.getState().keybindings)).toBe('orbit');
    expect(effectiveSystemBindings('edit.undo', useToolbarStore.getState().keybindings)).toEqual([
      'Ctrl+Z',
      'Mouse:Back',
    ]);
    expect(serializeKeybindingList(['L', 'Pen:Side', 'L'])).toEqual(['L', 'Pen:Side']);

    const exported = useToolbarStore.getState().exportWorkspaceProfile();
    useToolbarStore.getState().resetAllKeybindings();
    expect(useToolbarStore.getState().keybindings).toEqual({});
    const imported = useToolbarStore.getState().importWorkspaceProfile(exported);
    expect(imported).toEqual({ ok: true });
    expect(effectiveSystemBindings('nav.orbit', useToolbarStore.getState().keybindings)).toEqual(['Pen:Side']);
    expect(effectiveSystemBindings('edit.undo', useToolbarStore.getState().keybindings)).toEqual([
      'Ctrl+Z',
      'Mouse:Back',
    ]);
  });

  it('orbits and pans in CadCameraController via S Pen side button (hover), Mouse:Back, and held key without disturbing defaults', () => {
    const makeCtrl = (kb: Record<string, string | string[]>) => {
      const camera = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 10000);
      camera.position.set(0, -200, 0);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      const el = fakeElement();
      const ctrl = new CadCameraController(camera, el, {
        navigation: DEFAULT_NAVIGATION_SETTINGS,
        customNavBindings: getCustomNavBindings(kb),
      });
      return { camera, el, ctrl };
    };

    // 1. S Pen side button bound to Orbit (hover press + move)
    {
      const { camera, el, ctrl } = makeCtrl({ 'nav.orbit': 'Pen:Side' });
      const posBefore = camera.position.clone();
      const move = (ctrl as unknown as { onPointerMove: (e: PointerEvent) => void }).onPointerMove;
      // First sample sets baseline (hovering with buttons: 1, pressure: 0)
      move({
        pointerType: 'pen',
        pointerId: 10,
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 200,
        clientY: 200,
        target: el,
      } as unknown as PointerEvent);
      expect(ctrl.isNavigating()).toBe(true);
      move({
        pointerType: 'pen',
        pointerId: 10,
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 280,
        clientY: 230,
        target: el,
      } as unknown as PointerEvent);
      expect(camera.position.distanceTo(posBefore)).toBeGreaterThan(5);
      // Releasing side button stops navigating
      move({
        pointerType: 'pen',
        pointerId: 10,
        button: -1,
        buttons: 0,
        pressure: 0,
        clientX: 280,
        clientY: 230,
        target: el,
      } as unknown as PointerEvent);
      expect(ctrl.isNavigating()).toBe(false);
    }

    // 2. Normal pen tip drawing must NOT orbit even when Pen:Side is bound to Orbit
    {
      const { camera, el, ctrl } = makeCtrl({ 'nav.orbit': 'Pen:Side' });
      const posBefore = camera.position.clone();
      const down = (ctrl as unknown as { onPointerDown: (e: PointerEvent) => void }).onPointerDown;
      const move = (ctrl as unknown as { onPointerMove: (e: PointerEvent) => void }).onPointerMove;
      down({
        pointerType: 'pen',
        pointerId: 11,
        button: 0,
        buttons: 1,
        pressure: 0.4,
        clientX: 200,
        clientY: 200,
        target: el,
      } as unknown as PointerEvent);
      move({
        pointerType: 'pen',
        pointerId: 11,
        button: -1,
        buttons: 1,
        pressure: 0,
        clientX: 280,
        clientY: 240,
        target: el,
      } as unknown as PointerEvent);
      expect(camera.position.distanceTo(posBefore)).toBeLessThan(1e-6);
    }

    // 3. Mouse:Back bound to Pan pans cleanly while keeping default right-drag Orbit working
    {
      const { el, ctrl } = makeCtrl({ 'nav.pan': 'Mouse:Back' });
      const targetBefore = ctrl.target.clone();
      const down = (ctrl as unknown as { onPointerDown: (e: PointerEvent) => void }).onPointerDown;
      const move = (ctrl as unknown as { onPointerMove: (e: PointerEvent) => void }).onPointerMove;
      const up = (ctrl as unknown as { endPointer: (e: PointerEvent) => void }).endPointer;
      let prevented = false;
      down({
        pointerType: 'mouse',
        pointerId: 2,
        button: 3,
        buttons: 8,
        clientX: 300,
        clientY: 300,
        target: el,
        preventDefault: () => {
          prevented = true;
        },
      } as unknown as PointerEvent);
      expect(prevented).toBe(true);
      move({
        pointerType: 'mouse',
        pointerId: 2,
        button: -1,
        buttons: 8,
        clientX: 360,
        clientY: 320,
        target: el,
      } as unknown as PointerEvent);
      expect(ctrl.target.distanceTo(targetBefore)).toBeGreaterThan(1);
      up({ pointerType: 'mouse', pointerId: 2, button: 3, buttons: 0, target: el } as unknown as PointerEvent);

      // Default right-drag Orbit still works untouched
      down({
        pointerType: 'mouse',
        pointerId: 3,
        button: 2,
        buttons: 2,
        clientX: 300,
        clientY: 300,
        target: el,
      } as unknown as PointerEvent);
      expect(ctrl.isOrbiting()).toBe(true);
    }
  });
});
