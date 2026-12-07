import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyPresetToNavigation,
  DEFAULT_NAVIGATION_SETTINGS,
  findNavigationConflicts,
  resolvePointerNavAction,
} from './navigationConfig';
import { CadCameraController } from './camera';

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
  } as unknown as HTMLElement;
}

describe('navigationConfig', () => {
  it('maps presets cleanly and never binds plain/Shift/Ctrl left-drag', () => {
    const fusion = applyPresetToNavigation(DEFAULT_NAVIGATION_SETTINGS, 'fusion');
    expect(resolvePointerNavAction({ pointerType: 'mouse', button: 1, shiftKey: true }, fusion)).toBe('shift-orbit');
    expect(resolvePointerNavAction({ pointerType: 'mouse', button: 1, shiftKey: false }, fusion)).toBe('pan');
    expect(resolvePointerNavAction({ pointerType: 'mouse', button: 2, shiftKey: false }, fusion)).toBe('none');

    const blender = applyPresetToNavigation(DEFAULT_NAVIGATION_SETTINGS, 'blender');
    expect(resolvePointerNavAction({ pointerType: 'mouse', button: 1, shiftKey: false }, blender)).toBe('orbit');
    expect(resolvePointerNavAction({ pointerType: 'mouse', button: 1, shiftKey: true }, blender)).toBe('pan');
    expect(
      resolvePointerNavAction({ pointerType: 'mouse', button: 1, shiftKey: false, ctrlKey: true }, blender),
    ).toBe('zoom');

    const onshape = applyPresetToNavigation(DEFAULT_NAVIGATION_SETTINGS, 'onshape');
    expect(resolvePointerNavAction({ pointerType: 'mouse', button: 2, shiftKey: false }, onshape)).toBe('orbit');
    expect(
      resolvePointerNavAction({ pointerType: 'mouse', button: 2, shiftKey: false, ctrlKey: true }, onshape),
    ).toBe('pan');

    // Shift+Left is always reserved for selection/tools
    expect(resolvePointerNavAction({ pointerType: 'mouse', button: 0, shiftKey: true }, fusion)).toBe('none');
    expect(resolvePointerNavAction({ pointerType: 'mouse', button: 0, shiftKey: false }, blender)).toBe('none');
  });

  it('detects duplicate bindings across actions', () => {
    const conflicts = findNavigationConflicts({
      ...DEFAULT_NAVIGATION_SETTINGS,
      orbit: 'middle',
      pan: 'middle',
    });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.binding).toBe('middle');
    expect(conflicts[0]!.actions).toEqual(['Orbit', 'Pan']);
  });

  it('reverses scroll-wheel zoom direction when reverseZoom is enabled', () => {
    const runWheel = (reverseZoom: boolean) => {
      const camera = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 10000);
      camera.position.set(0, -200, 0);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      const ctrl = new CadCameraController(camera, fakeElement(), {
        navigation: { ...DEFAULT_NAVIGATION_SETTINGS, reverseZoom },
      });
      const before = camera.position.distanceTo(ctrl.target);
      (ctrl as unknown as { onWheel: (e: WheelEvent) => void }).onWheel({
        deltaX: 0,
        deltaY: -120,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: false,
        clientX: 400,
        clientY: 300,
        target: { closest: () => null } as unknown as EventTarget,
        preventDefault: () => {},
      } as unknown as WheelEvent);
      return camera.position.distanceTo(ctrl.target) - before;
    };

    const normalDelta = runWheel(false);
    const reversedDelta = runWheel(true);
    expect(normalDelta * reversedDelta).toBeLessThan(0);
  });
});
