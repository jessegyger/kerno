import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CadCameraController, HOME_VIEW_DIRECTION, HOME_VIEW_UP, MODIFIER_CLICK_SLOP_PX, primaryPointerAction } from './camera';
import { DEFAULT_NAVIGATION_SETTINGS } from './navigationConfig';

function fakeElement(): HTMLElement {
  return {
    clientHeight: 800,
    clientWidth: 800,
    addEventListener() {},
    removeEventListener() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture() {
      return false;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 800, height: 800, right: 800, bottom: 800, x: 0, y: 0, toJSON() { return {}; } };
    },
  } as unknown as HTMLElement;
}

function settle(controller: CadCameraController) {
  for (let i = 0; i < 40; i++) controller.updateAnimation();
}

function look(camera: THREE.PerspectiveCamera) {
  const forward = new THREE.Vector3();
  camera.getWorldDirection(forward);
  return forward;
}

describe('plane picker view', () => {
  it('lands on the same home view from two different orbits', () => {
    const poses = [
      new THREE.Vector3(-180, 40, -30),
      new THREE.Vector3(20, 220, 15),
    ];
    const forwards: THREE.Vector3[] = [];
    const ups: THREE.Vector3[] = [];
    for (const position of poses) {
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
      camera.up.set(0, 1, 0);
      camera.position.copy(position);
      camera.lookAt(40, -10, 5);
      const controller = new CadCameraController(camera, fakeElement());
      controller.target.set(40, -10, 5);
      controller.alignCamera(HOME_VIEW_DIRECTION, HOME_VIEW_UP);
      settle(controller);
      forwards.push(look(camera));
      ups.push(camera.up.clone());
    }
    expect(forwards[0].distanceTo(forwards[1])).toBeLessThan(1e-4);
    expect(ups[0].distanceTo(ups[1])).toBeLessThan(1e-4);
    expect(ups[0].z).toBeGreaterThan(0.5);
    const home = HOME_VIEW_DIRECTION.clone().normalize();
    expect(forwards[0].dot(home)).toBeLessThan(-0.99);
  });

  it('centerOrbit moves target to the body center while preserving camera orientation', () => {
    const camera = new THREE.OrthographicCamera(-100, 100, 100, -100, -5000, 5000);
    camera.up.copy(HOME_VIEW_UP);
    camera.position.copy(HOME_VIEW_DIRECTION).multiplyScalar(234);
    camera.lookAt(0, 0, 0);
    const initialQuat = camera.quaternion.clone();

    const controller = new CadCameraController(camera, fakeElement());
    const bodyCenter = new THREE.Vector3(60, -25, 14);
    controller.centerOrbit(bodyCenter);
    settle(controller);

    expect(controller.target.distanceTo(bodyCenter)).toBeLessThan(1e-4);
    expect(camera.quaternion.angleTo(initialQuat)).toBeLessThan(1e-5);
    expect(camera.position.distanceTo(bodyCenter)).toBeCloseTo(234, 2);
  });

  it('alignCamera after centerOrbit uses the pending target center', () => {
    const camera = new THREE.OrthographicCamera(-100, 100, 100, -100, -5000, 5000);
    camera.up.copy(HOME_VIEW_UP);
    camera.position.copy(HOME_VIEW_DIRECTION).multiplyScalar(234);
    camera.lookAt(0, 0, 0);

    const controller = new CadCameraController(camera, fakeElement());
    const bodyCenter = new THREE.Vector3(80, 40, 10);
    controller.centerOrbit(bodyCenter);
    controller.updateAnimation();
    controller.alignCamera(new THREE.Vector3(0, 0, 1));
    settle(controller);

    expect(controller.target.distanceTo(bodyCenter)).toBeLessThan(1e-4);
  });

  it('snaps 45-degree ViewCube edges and corners to the closest orientation without twisting', () => {
    // 1. From near-upright Front-Top view, clicking the Front-Top 45° edge must stay upright (Z-up), NOT roll 90° sideways to ±X
    const cam1 = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    cam1.up.set(0, 0, 1);
    cam1.position.set(5, -140, 110);
    cam1.lookAt(0, 0, 0);
    const ctrl1 = new CadCameraController(cam1, fakeElement());
    ctrl1.alignCamera(new THREE.Vector3(0, -1, 1).normalize());
    settle(ctrl1);
    expect(cam1.up.z).toBeGreaterThan(0.65);
    expect(Math.abs(cam1.up.x)).toBeLessThan(0.05);

    // 2. From a sideways-rolled orientation (X-up), clicking the same Front-Top 45° edge stays closest (X-up)
    const cam2 = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    cam2.up.set(1, 0, 0);
    cam2.position.set(0, -130, 120);
    cam2.lookAt(0, 0, 0);
    const ctrl2 = new CadCameraController(cam2, fakeElement());
    ctrl2.alignCamera(new THREE.Vector3(0, -1, 1).normalize());
    settle(ctrl2);
    expect(cam2.up.x).toBeGreaterThan(0.95);

    // 3. From underneath (-Z up), clicking a bottom corner stays -Z up instead of flipping 180° to +Z up
    const cam3 = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    cam3.up.set(0, 0, -1);
    cam3.position.set(110, -100, -90);
    cam3.lookAt(0, 0, 0);
    const ctrl3 = new CadCameraController(cam3, fakeElement());
    ctrl3.alignCamera(new THREE.Vector3(1, -1, -1).normalize());
    settle(ctrl3);
    expect(cam3.up.z).toBeLessThan(-0.7);
  });

  it('keeps a shift-click as a click until the pointer travels', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(80, -80, 80);
    camera.lookAt(0, 0, 0);
    const controller = new CadCameraController(camera, fakeElement());
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onPointerMove: (event: PointerEvent) => void;
      endPointer: (event: PointerEvent) => void;
    };
    const pointer = (x: number, y: number, shiftKey: boolean) =>
      ({
        pointerId: 1,
        pointerType: 'mouse',
        button: 1,
        clientX: x,
        clientY: y,
        shiftKey,
        ctrlKey: false,
        metaKey: false,
      }) as PointerEvent;
    handlers.onPointerDown(pointer(40, 40, true));
    expect(controller.isOrbiting()).toBe(false);
    handlers.onPointerMove(pointer(40 + MODIFIER_CLICK_SLOP_PX - 1, 40, true));
    expect(controller.isOrbiting()).toBe(false);
    handlers.onPointerMove(pointer(40 + MODIFIER_CLICK_SLOP_PX + 4, 40, true));
    expect(controller.isOrbiting()).toBe(true);
    const before = camera.position.clone();
    handlers.onPointerMove(pointer(40 + MODIFIER_CLICK_SLOP_PX + 20, 48, true));
    expect(camera.position.distanceTo(before)).toBeGreaterThan(0);
    handlers.endPointer(pointer(80, 40, true));
    expect(controller.isOrbiting()).toBe(false);
  });

  it('treats a pen like a mouse: primary contact does not pan, shift+middle and right button orbit', () => {
    expect(primaryPointerAction({ pointerType: 'pen', button: 0, shiftKey: false })).toBe('none');
    expect(primaryPointerAction({ pointerType: 'mouse', button: 0, shiftKey: false })).toBe('none');
    expect(primaryPointerAction({ pointerType: 'pen', button: 0, shiftKey: true })).toBe('none');
    expect(primaryPointerAction({ pointerType: 'mouse', button: 0, shiftKey: true })).toBe('none');
    expect(primaryPointerAction({ pointerType: 'pen', button: 2, shiftKey: false })).toBe('orbit');
    expect(primaryPointerAction({ pointerType: 'pen', button: 1, shiftKey: true })).toBe('shift-orbit');
    expect(primaryPointerAction({ pointerType: 'touch', button: 0, shiftKey: false })).toBe('none');

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(80, -80, 80);
    camera.lookAt(0, 0, 0);
    const controller = new CadCameraController(camera, fakeElement());
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onPointerMove: (event: PointerEvent) => void;
    };
    const pen = (x: number, y: number, button = 0, shiftKey = false) =>
      ({
        pointerId: 3,
        pointerType: 'pen',
        button,
        buttons: button === 0 ? 1 : button === 2 ? 2 : 4,
        clientX: x,
        clientY: y,
        shiftKey,
      }) as PointerEvent;
    const before = camera.position.clone();
    handlers.onPointerDown(pen(40, 40));
    handlers.onPointerMove(pen(160, 90));
    expect(controller.isOrbiting()).toBe(false);
    expect(camera.position.distanceTo(before)).toBeLessThan(1e-6);
    // Hover (no button down) does not turn the view.
    handlers.onPointerMove(pen(200, 40, 0));
    expect(controller.isOrbiting()).toBe(false);
  });

  it('leaves 1-finger idle, pans on 2-finger drag, and orbits on 3-finger drag', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(80, -80, 80);
    camera.lookAt(0, 0, 0);
    const controller = new CadCameraController(camera, fakeElement());
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onPointerMove: (event: PointerEvent) => void;
      endPointer: (event: PointerEvent) => void;
    };
    const touch = (id: number, x: number, y: number) =>
      ({ pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y, shiftKey: false }) as PointerEvent;

    const before = camera.position.clone();
    handlers.onPointerDown(touch(1, 40, 40));
    handlers.onPointerMove(touch(1, 200, 80));
    expect(controller.isOrbiting()).toBe(false);
    expect(controller.touchCount()).toBe(1);
    expect(camera.position.distanceTo(before)).toBeLessThan(1e-6);
    handlers.endPointer(touch(1, 200, 80));

    // Two fingers pan (translate target + camera) without orbiting
    handlers.onPointerDown(touch(1, 40, 80));
    handlers.onPointerDown(touch(2, 140, 80));
    const panStartCam = camera.position.clone();
    const panStartTarget = controller.target.clone();
    const panStartDir = camera.position.clone().sub(controller.target).normalize();
    for (let step = 1; step <= 8; step += 1) {
      handlers.onPointerMove(touch(1, 40 + step * 10, 80 + step * 4));
      handlers.onPointerMove(touch(2, 140 + step * 10, 80 + step * 4));
    }
    expect(controller.isOrbiting()).toBe(false);
    expect(controller.target.distanceTo(panStartTarget)).toBeGreaterThan(5);
    expect(camera.position.distanceTo(panStartCam)).toBeGreaterThan(5);
    const panEndDir = camera.position.clone().sub(controller.target).normalize();
    expect(panEndDir.distanceTo(panStartDir)).toBeLessThan(1e-5);
    handlers.endPointer(touch(1, 120, 112));
    handlers.endPointer(touch(2, 220, 112));

    // Three fingers orbit around the target
    handlers.onPointerDown(touch(1, 40, 80));
    handlers.onPointerDown(touch(2, 140, 80));
    handlers.onPointerDown(touch(3, 90, 140));
    const orbitStart = camera.position.clone();
    for (let step = 1; step <= 12; step += 1) {
      handlers.onPointerMove(touch(1, 40 + step * 10, 80));
      handlers.onPointerMove(touch(2, 140 + step * 10, 80));
      handlers.onPointerMove(touch(3, 90 + step * 10, 140));
    }
    expect(controller.isOrbiting()).toBe(true);
    expect(camera.position.distanceTo(orbitStart)).toBeGreaterThan(15);
  });

  it('ignores a palm touch while a pen is down', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(80, -80, 80);
    camera.lookAt(0, 0, 0);
    const controller = new CadCameraController(camera, fakeElement());
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onPointerMove: (event: PointerEvent) => void;
    };
    const pen = (x: number, y: number) =>
      ({ pointerId: 3, pointerType: 'pen', button: 0, clientX: x, clientY: y, shiftKey: false }) as PointerEvent;
    const touch = (id: number, x: number, y: number) =>
      ({ pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y, shiftKey: false }) as PointerEvent;

    handlers.onPointerDown(touch(1, 40, 80));
    handlers.onPointerDown(touch(2, 140, 80));
    handlers.onPointerDown(touch(3, 90, 140));
    expect(controller.isOrbiting()).toBe(true);
    handlers.onPointerDown(pen(50, 50));
    expect(controller.touchCount()).toBe(0);
    expect(controller.isOrbiting()).toBe(false);

    const before = camera.position.clone();
    handlers.onPointerDown(touch(4, 20, 20));
    handlers.onPointerDown(touch(5, 180, 20));
    handlers.onPointerMove(touch(4, 20, 160));
    handlers.onPointerMove(touch(5, 180, 160));
    expect(controller.touchCount()).toBe(0);
    expect(controller.isOrbiting()).toBe(false);
    expect(camera.position.distanceTo(before)).toBeLessThan(1e-6);
  });

  it('zooms a pinch instead of treating it as a tiny pan', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(0, -200, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const controller = new CadCameraController(camera, fakeElement());
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onPointerMove: (event: PointerEvent) => void;
    };
    const touch = (id: number, x: number, y: number) =>
      ({ pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y, shiftKey: false }) as PointerEvent;
    const before = camera.position.distanceTo(controller.target);
    handlers.onPointerDown(touch(1, 160, 200));
    handlers.onPointerDown(touch(2, 240, 200));
    handlers.onPointerMove(touch(1, 60, 200));
    handlers.onPointerMove(touch(2, 340, 200));
    expect(camera.position.distanceTo(controller.target)).toBeLessThan(before * 0.75);
  });

  it('keeps zooming a fast pinch when a touch is cancelled between samples', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(0, -200, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const controller = new CadCameraController(camera, fakeElement());
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onPointerMove: (event: PointerEvent) => void;
      endPointer: (event: PointerEvent) => void;
    };
    const touch = (id: number, x: number, y: number, type = 'pointermove') =>
      ({ pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y, shiftKey: false, type }) as PointerEvent;

    handlers.onPointerDown(touch(1, 300, 400, 'pointerdown'));
    handlers.onPointerDown(touch(2, 460, 400, 'pointerdown'));
    const span = [260, 220, 180, 140, 100];
    for (const x of span) {
      // The tablet cancels the contact, then delivers the moved point.
      handlers.endPointer(touch(2, 0, 0, 'pointercancel'));
      handlers.onPointerMove(touch(1, x, 400));
      handlers.onPointerMove(touch(2, 760 - x, 400));
    }
    expect(controller.touchCount()).toBe(2);
    expect(controller.isOrbiting()).toBe(false);
    expect(camera.position.distanceTo(controller.target)).toBeLessThan(200 * 0.55);

    // A new id for the same finger still continues the pinch instead of orbiting.
    const mid = camera.position.distanceTo(controller.target);
    handlers.endPointer(touch(2, 0, 0, 'pointercancel'));
    handlers.onPointerDown(touch(3, 720, 420, 'pointerdown'));
    handlers.onPointerMove(touch(1, 40, 440));
    handlers.onPointerMove(touch(3, 760, 460));
    expect(controller.touchCount()).toBe(2);
    expect(controller.isOrbiting()).toBe(false);
    expect(camera.position.distanceTo(controller.target)).toBeLessThan(mid * 0.85);
    // The centroid moved down with the fingers, so the pinch still pans.
    expect(controller.target.length()).toBeGreaterThan(0.5);

    handlers.endPointer(touch(1, 40, 440, 'pointerup'));
    handlers.endPointer(touch(3, 760, 460, 'pointerup'));
    expect(controller.touchCount()).toBe(0);
  });

  it('does not drop a pinch when a pan handler also sees the touches', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(0, -200, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const controller = new CadCameraController(camera, fakeElement());
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onPointerMove: (event: PointerEvent) => void;
    };
    const touch = (id: number, x: number, y: number, pointerType = 'touch') =>
      ({ pointerId: id, pointerType, button: 0, buttons: pointerType === 'mouse' ? 0 : 1, clientX: x, clientY: y, shiftKey: false }) as PointerEvent;

    handlers.onPointerDown(touch(1, 300, 400));
    handlers.onPointerDown(touch(2, 460, 400));
    handlers.onPointerMove(touch(1, 280, 400));
    handlers.onPointerMove(touch(2, 490, 410));
    const afterSlow = camera.position.distanceTo(controller.target);
    expect(afterSlow).toBeLessThan(200);
    const panned = controller.target.clone();

    // The one-finger pan path, or a compatibility mouse event, sees the same contact.
    handlers.onPointerMove(touch(1, 200, 430, 'mouse'));
    controller.pan(30, -12);
    expect(controller.touchCount()).toBe(2);
    expect(controller.isOrbiting()).toBe(false);

    handlers.onPointerMove(touch(1, 80, 450));
    handlers.onPointerMove(touch(2, 700, 470));
    expect(camera.position.distanceTo(controller.target)).toBeLessThan(afterSlow * 0.7);
    expect(controller.target.distanceTo(panned)).toBeGreaterThan(0.2);
  });

  it('zooms a slow pinch that stays under 1.2% per sample, and a fast pinch', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(0, -200, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const controller = new CadCameraController(camera, fakeElement());
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onPointerMove: (event: PointerEvent) => void;
    };
    const touch = (id: number, x: number, y: number) =>
      ({ pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y, shiftKey: false }) as PointerEvent;

    let ax = 200;
    let ay = 300;
    let bx = 600;
    let by = 300;
    handlers.onPointerDown(touch(1, ax, ay));
    handlers.onPointerDown(touch(2, bx, by));
    for (let step = 1; step <= 50; step += 1) {
      const samples = [
        { id: 1, x: 200 - step, y: 300 + step * 0.5 },
        { id: 2, x: 600 + step, y: 300 + step * 0.5 },
      ];
      for (const sample of samples) {
        const nextA = sample.id === 1 ? sample : { x: ax, y: ay };
        const nextB = sample.id === 2 ? sample : { x: bx, y: by };
        const prev = Math.hypot(bx - ax, by - ay);
        const next = Math.hypot(nextB.x - nextA.x, nextB.y - nextA.y);
        expect(Math.abs(1 - prev / next)).toBeLessThan(0.012);
        handlers.onPointerMove(touch(sample.id, sample.x, sample.y));
        ax = nextA.x;
        ay = nextA.y;
        bx = nextB.x;
        by = nextB.y;
      }
    }
    const afterSlow = camera.position.distanceTo(controller.target);
    // 400px to 500px is a 0.8 scale. Each sample was under 1.2%, and the view still closed in.
    expect(afterSlow).toBeCloseTo(160, 0);
    expect(controller.isOrbiting()).toBe(false);
    expect(controller.target.length()).toBeGreaterThan(0.5);

    const beforeFast = Math.hypot(bx - ax, by - ay);
    const fastA = { x: ax - 80, y: ay };
    const fastB = { x: bx + 80, y: by + 30 };
    expect(Math.abs(1 - beforeFast / Math.hypot(fastB.x - fastA.x, fastB.y - ay))).toBeGreaterThan(0.012);
    handlers.onPointerMove(touch(1, fastA.x, fastA.y));
    handlers.onPointerMove(touch(2, fastB.x, fastB.y));
    expect(camera.position.distanceTo(controller.target)).toBeLessThan(afterSlow * 0.85);
    expect(controller.target.length()).toBeGreaterThan(0.5);
  });

  it('still pans and zooms together on a slow pinch', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(0, -200, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const controller = new CadCameraController(camera, fakeElement());
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onPointerMove: (event: PointerEvent) => void;
    };
    const touch = (id: number, x: number, y: number) =>
      ({ pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y, shiftKey: false }) as PointerEvent;

    handlers.onPointerDown(touch(1, 300, 400));
    handlers.onPointerDown(touch(2, 460, 400));
    for (let step = 1; step <= 12; step += 1) {
      handlers.onPointerMove(touch(1, 300 - step * 6, 400 + step * 4));
      handlers.onPointerMove(touch(2, 460 + step * 6, 400 + step * 4));
    }
    expect(controller.isOrbiting()).toBe(false);
    expect(camera.position.distanceTo(controller.target)).toBeLessThan(200 * 0.7);
    expect(controller.target.length()).toBeGreaterThan(0.5);
  });

  it('zooms on wheel from child overlay elements, skips inputs/menus, and defers shift-orbit capture', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.position.set(0, -200, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    let captures = 0;
    const el = {
      ...fakeElement(),
      setPointerCapture: () => {
        captures += 1;
      },
      hasPointerCapture: () => false,
      releasePointerCapture: () => {},
    } as unknown as HTMLElement;
    const controller = new CadCameraController(camera, el);
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onWheel: (event: WheelEvent) => void;
    };

    // Child button (simulating a dimension badge inside viewport container) zooms cleanly
    const before = camera.position.distanceTo(controller.target);
    let prevented = false;
    handlers.onWheel({
      deltaX: 0,
      deltaY: -120,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      clientX: 400,
      clientY: 300,
      target: { closest: () => null } as unknown as EventTarget,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as WheelEvent);
    expect(prevented).toBe(true);
    expect(camera.position.distanceTo(controller.target)).toBeGreaterThan(before);

    // Wheel inside an open menu or dimension input must not zoom the viewport
    const afterZoom = camera.position.distanceTo(controller.target);
    let inputPrevented = false;
    handlers.onWheel({
      deltaX: 0,
      deltaY: -120,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      clientX: 400,
      clientY: 300,
      target: { closest: () => ({}) } as unknown as EventTarget,
      preventDefault: () => {
        inputPrevented = true;
      },
    } as unknown as WheelEvent);
    expect(inputPrevented).toBe(false);
    expect(camera.position.distanceTo(controller.target)).toBeCloseTo(afterZoom, 6);

    // Shift+left-click does not capture pointer on initial press (preserves Shift+click on buttons)
    handlers.onPointerDown({
      pointerId: 10,
      pointerType: 'mouse',
      button: 0,
      shiftKey: true,
      clientX: 100,
      clientY: 100,
      target: { closest: () => null } as unknown as EventTarget,
    } as unknown as PointerEvent);
    expect(captures).toBe(0);

    // Middle-button pan and right-button orbit capture immediately
    handlers.onPointerDown({
      pointerId: 11,
      pointerType: 'mouse',
      button: 1,
      shiftKey: false,
      clientX: 100,
      clientY: 100,
      target: { closest: () => null } as unknown as EventTarget,
    } as unknown as PointerEvent);
    expect(captures).toBe(1);
  });

  it('orbits on Mac Shift+two-finger wheel and ignores accidental wheel ticks during middle/right orbit or pan', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(100, -100, 100);
    camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, 0);
    const el = {
      clientHeight: 800,
      clientWidth: 800,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 800 }),
      addEventListener: () => {},
      removeEventListener: () => {},
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
      releasePointerCapture: () => {},
    } as unknown as HTMLElement;
    const controller = new CadCameraController(camera, el);
    const handlers = controller as unknown as {
      onPointerDown: (event: PointerEvent) => void;
      onWheel: (event: WheelEvent) => void;
    };
    const wheel = (patch: Partial<WheelEvent>) => {
      handlers.onWheel({
        deltaX: 0,
        deltaY: 0,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: false,
        buttons: 0,
        clientX: 400,
        clientY: 400,
        target: { closest: () => null } as unknown as EventTarget,
        preventDefault: () => {},
        ...patch,
      } as unknown as WheelEvent);
    };
    const viewDir = () => camera.position.clone().sub(controller.target).normalize();

    // Mac two-finger drag is a wheel event. Shift turns that drag into an orbit
    // and leaves the target and the eye distance alone (including 1D horizontal/vertical
    // trackpad frames where one axis is 0).
    const dirBefore = viewDir();
    const distBefore = camera.position.distanceTo(controller.target);
    const targetBefore = controller.target.clone();
    wheel({ deltaX: 6, deltaY: 10, shiftKey: true });
    expect(viewDir().distanceTo(dirBefore)).toBeGreaterThan(0.01);
    expect(camera.position.distanceTo(controller.target)).toBeCloseTo(distBefore, 4);
    expect(controller.target.distanceTo(targetBefore)).toBeCloseTo(0, 4);

    const dirBefore1dTrackpad = viewDir();
    wheel({ deltaX: 14, deltaY: 0, shiftKey: true });
    wheel({ deltaX: 0, deltaY: -12, shiftKey: true });
    expect(viewDir().distanceTo(dirBefore1dTrackpad)).toBeGreaterThan(0.01);
    expect(camera.position.distanceTo(controller.target)).toBeCloseTo(distBefore, 4);

    // 1D mouse-wheel ticks with Shift (both vertical and OS-remapped horizontal) must zoom, never orbit.
    const dirAfterTrackpad = viewDir();
    const distBeforeShiftWheel = camera.position.distanceTo(controller.target);
    wheel({ deltaX: 0, deltaY: 120, shiftKey: true });
    expect(viewDir().distanceTo(dirAfterTrackpad)).toBeCloseTo(0, 6);
    expect(camera.position.distanceTo(controller.target)).not.toBeCloseTo(distBeforeShiftWheel, 2);

    const distBeforeHorizShiftWheel = camera.position.distanceTo(controller.target);
    wheel({ deltaX: 120, deltaY: 0, shiftKey: true });
    expect(viewDir().distanceTo(dirAfterTrackpad)).toBeCloseTo(0, 6);
    expect(camera.position.distanceTo(controller.target)).not.toBeCloseTo(distBeforeHorizShiftWheel, 2);

    // Plain two-finger pan, pinch, and an unshifted mouse wheel do not orbit.
    const dirBeforePlain = viewDir();
    const targetBeforePan = controller.target.clone();
    wheel({ deltaX: 8, deltaY: 4, shiftKey: false });
    expect(viewDir().distanceTo(dirBeforePlain)).toBeCloseTo(0, 6);
    expect(controller.target.distanceTo(targetBeforePan)).toBeGreaterThan(0.1);

    const distBeforePinch = camera.position.distanceTo(controller.target);
    wheel({ deltaY: -20, ctrlKey: true });
    expect(viewDir().distanceTo(dirBeforePlain)).toBeCloseTo(0, 6);
    expect(camera.position.distanceTo(controller.target)).not.toBeCloseTo(distBeforePinch, 2);

    const dirBeforeMouseWheel = viewDir();
    const distBeforeMouseWheel = camera.position.distanceTo(controller.target);
    wheel({ deltaY: 120, shiftKey: false });
    expect(viewDir().distanceTo(dirBeforeMouseWheel)).toBeCloseTo(0, 6);
    expect(camera.position.distanceTo(controller.target)).not.toBeCloseTo(distBeforeMouseWheel, 2);

    // Middle-button drag + Shift holds wheel input flat (ignores accidental wheel tick)
    const posBeforeOrbit = camera.position.clone();
    handlers.onPointerDown({
      pointerId: 20,
      pointerType: 'mouse',
      button: 1,
      shiftKey: true,
      clientX: 400,
      clientY: 400,
      target: { closest: () => null } as unknown as EventTarget,
    } as unknown as PointerEvent);
    handlers.onWheel({
      deltaX: 0,
      deltaY: 120,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
      metaKey: false,
      buttons: 4,
      clientX: 400,
      clientY: 400,
      target: { closest: () => null } as unknown as EventTarget,
      preventDefault: () => {},
    } as unknown as WheelEvent);
    expect(camera.position.distanceTo(posBeforeOrbit)).toBeCloseTo(0, 6);
  });

  it('constrained orbit keeps world Z-up level, clamps poles, and exits Top view smoothly', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
    camera.up.set(0, 0, 1);
    camera.position.set(100, -100, 80);
    camera.lookAt(0, 0, 0);
    const controller = new CadCameraController(camera, fakeElement(), {
      navigation: { ...DEFAULT_NAVIGATION_SETTINGS, orbitMode: 'constrained' },
    });

    // Diagonal drags keep camera.up locked to +Z (no horizon roll)
    controller.orbit(120, 45);
    controller.orbit(-80, -60);
    controller.orbit(55, 30);
    expect(camera.up.x).toBeCloseTo(0, 6);
    expect(camera.up.y).toBeCloseTo(0, 6);
    expect(camera.up.z).toBeCloseTo(1, 6);

    // Extreme vertical drag clamps near +Z pole without flipping upside down
    controller.orbit(0, 2000);
    expect(camera.position.z).toBeGreaterThan(0);
    expect(camera.up.z).toBeCloseTo(1, 6);

    // Starting straight down from +Z Top view with up = +Y exits toward -Y instead of snapping to +X
    camera.position.set(0, 0, 200);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    controller.orbit(0, -40);
    expect(camera.position.y).toBeLessThan(-1);
    expect(Math.abs(camera.position.x)).toBeLessThan(1e-3);
    expect(camera.up.z).toBeCloseTo(1, 6);
  });
});
