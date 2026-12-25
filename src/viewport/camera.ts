/**
 * CAD FreeOrbit Camera Controller (Z-up)
 * Quaternion-based orbiting, worldUnitsPerPixel panning, raycast plane zoom-to-cursor,
 * and slerp alignment animation.
 */
import * as THREE from 'three';
import {
  DEFAULT_NAVIGATION_SETTINGS,
  resolvePointerNavAction,
  type NavigationSettings,
} from './navigationConfig';
import { useTouchShiftStore } from '../ui/touchShiftStore';
import {
  isPenSideBinding,
  normalizeShortcut,
  shortcutFromKeyboardEvent,
  shortcutFromPointerEvent,
} from '../ui/keybindings';

/** Home is the front-right-top isometric, Z up. The plane picker always uses this. */
export const HOME_VIEW_DIRECTION = new THREE.Vector3(1, -1, 1).normalize();
export const HOME_VIEW_UP = new THREE.Vector3(0, 0, 1);
export const HOME_VIEW_DISTANCE = 234;
/**
 * A Shift or Ctrl press that stays inside this distance is a click.
 * Shift-orbit waits until the pointer has actually travelled.
 */
export const MODIFIER_CLICK_SLOP_PX = 12;

/**
 * What a primary pointer does in the camera.
 * Pen and mouse share this. A finger does not: one finger pans in the viewport,
 * and two fingers orbit or pinch here. A pen must not pan the way a finger does.
 */
export function primaryPointerAction(
  e: {
    pointerType: string;
    button: number;
    shiftKey: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
  },
  navigation: NavigationSettings = DEFAULT_NAVIGATION_SETTINGS,
): 'orbit' | 'pan' | 'shift-orbit' | 'zoom' | 'none' {
  return resolvePointerNavAction(e, navigation);
}

export interface CustomNavBindings {
  orbit: string[];
  pan: string[];
  zoom: string[];
}

export interface CameraInputOptions {
  /**
   * Two-finger drag orbits. The print preview passes false so two fingers keep panning.
   * Pinch still zooms either way.
   */
  twoFingerOrbit?: boolean;
  /**
   * When returning true, Shift + left-button drag does NOT orbit the camera so active tools
   * (like Fillet/Chamfer swipe-to-select) can use Shift + left-drag for through-all selection.
   * Shift + middle-button drag and right-button drag still orbit normally.
   */
  suppressShiftLeftOrbit?: () => boolean;
  /** User-configured navigation presets, mouse bindings, reverse zoom, and speeds. */
  navigation?: NavigationSettings;
  /** Additional hold-to-orbit / pan / zoom bindings from Keybindings settings (keys, mouse buttons, S Pen side button). */
  customNavBindings?: CustomNavBindings;
}

const SNAP_UP_AXES = [
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(-1, 0, 0),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, -1, 0),
  new THREE.Vector3(0, 0, 1),
  new THREE.Vector3(0, 0, -1),
];

function quaternionAngle(a: THREE.Quaternion, b: THREE.Quaternion): number {
  const dot = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
  return 2 * Math.acos(Math.min(1, dot));
}

/** Screen-up for this view that turns the camera the least. */
function nearestSnapUp(
  viewDir: THREE.Vector3,
  target: THREE.Vector3,
  radius: number,
  current: THREE.Quaternion,
): THREE.Vector3 {
  const eye = target.clone().addScaledVector(viewDir, radius);
  const preferredUp = Math.abs(viewDir.z) > 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  let best = preferredUp;
  let bestAng = Infinity;
  const look = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  for (const axis of SNAP_UP_AXES) {
    // Only skip axes collinear with viewDir; 45° edges (|dot|=0.707) and corners (|dot|=0.577)
    // must keep all non-collinear cardinal axes so clicking an edge/corner never twists 90°/180°.
    if (Math.abs(axis.dot(viewDir)) > 0.95) continue;
    look.lookAt(eye, target, axis);
    q.setFromRotationMatrix(look);
    const ang = quaternionAngle(current, q) - (axis.dot(preferredUp) > 0.9 ? 1e-3 : 0);
    if (ang < bestAng) {
      bestAng = ang;
      best = axis;
    }
  }
  return best.clone();
}

export class CadCameraController {
  public camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  public domElement: HTMLElement;
  public target = new THREE.Vector3(0, 0, 0);

  private inputEnabled = true;
  private pointers = new Map<number, { x: number; y: number; type: string }>();
  private orbiting = false;
  private panning = false;
  private dragZooming = false;
  private dragZoomX = 0;
  private dragZoomY = 0;
  private pinching = false;
  /**
   * Touch ids a fast pinch cancelled. They stay in the gesture until a move
   * resumes them or a new contact replaces them. A lift is still pointerup.
   */
  private cancelledTouches = new Set<number>();
  /** Shift is held, but the pointer has not moved far enough to turn the view. */
  private shiftClick: { id: number; x: number; y: number } | null = null;
  /** Active camera drag started by holding the S Pen side button (hover or tip-down). */
  private penBarrelNav: 'orbit' | 'pan' | 'zoom' | null = null;
  /** True while a normal pen tip stroke (without barrel button) is on the glass. */
  private penTipWithoutBarrel = false;
  /** Active hold-to-navigate camera mode triggered by a custom keyboard keybinding. */
  private keyNavMode: 'orbit' | 'pan' | 'zoom' | null = null;
  private keyNavCode: string | null = null;
  private lastX = 0;
  private lastY = 0;
  private lastPinchDist = 1;
  private lastMidX = 0;
  private lastMidY = 0;
  private cursorX = 0;
  private cursorY = 0;
  private cursorKnown = false;
  private options: CameraInputOptions;

  public setOptions(patch: Partial<CameraInputOptions>): void {
    this.options = { ...this.options, ...patch };
  }

  // Zoom math temporaries
  private zoomRaycaster = new THREE.Raycaster();
  private zoomNdc = new THREE.Vector2();
  private zoomTargetPlane = new THREE.Plane();
  private zoomBeforeHit = new THREE.Vector3();
  private zoomAfterHit = new THREE.Vector3();
  private zoomDollyOffset = new THREE.Vector3();

  // Animation state for smooth alignment
  public anim = {
    active: false,
    q1: new THREE.Quaternion(),
    q2: new THREE.Quaternion(),
    target1: new THREE.Vector3(),
    target: new THREE.Vector3(),
    radius1: 234,
    radius: 234,
    zoom1: 1,
    zoom2: 1,
    animateZoom: false,
    t: 0,
    snapTargetOnInterrupt: false,
  };

  constructor(
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
    domElement: HTMLElement,
    options?: CameraInputOptions,
  ) {
    this.camera = camera;
    this.domElement = domElement;
    this.options = options ?? {};

    // Strict Z-up convention
    this.camera.up.set(0, 0, 1);

    this.bindEvents();
  }

  /** True while a drag is turning the view. Read only: it does not change how picking runs. */
  public isOrbiting(): boolean {
    return this.orbiting;
  }

  /** True while orbiting, panning, drag-zooming, or holding a custom navigation key / S Pen button. */
  public isNavigating(): boolean {
    return (
      this.orbiting ||
      this.panning ||
      this.dragZooming ||
      this.penBarrelNav !== null ||
      this.keyNavMode !== null
    );
  }

  /** Fingers currently down on this view. A second finger orbits or pinches. */
  public touchCount(): number {
    return this.touchPointers().length;
  }

  private rotSpeed(): number {
    return (2 * Math.PI) / Math.max(this.domElement.clientHeight, 1);
  }

  private matchCustomBindingToken(token: string | null): 'orbit' | 'pan' | 'zoom' | null {
    if (!token) return null;
    const custom = this.options.customNavBindings;
    if (!custom) return null;
    const norm = normalizeShortcut(token);
    if (!norm) return null;
    if (custom.orbit.includes(norm)) return 'orbit';
    if (custom.pan.includes(norm)) return 'pan';
    if (custom.zoom.includes(norm)) return 'zoom';
    return null;
  }

  private penSideNavAction(): 'orbit' | 'pan' | 'zoom' | null {
    const custom = this.options.customNavBindings;
    if (!custom) return null;
    if (custom.orbit.some(isPenSideBinding)) return 'orbit';
    if (custom.pan.some(isPenSideBinding)) return 'pan';
    if (custom.zoom.some(isPenSideBinding)) return 'zoom';
    return null;
  }

  private bindEvents(): void {
    const el = this.domElement;
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('auxclick', this.onAuxClick);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    // Moves and lifts listen on the window. A parent that captures the pointer
    // (the viewport does, for marquee) still bubbles here, so a drag is the
    // whole finger travel and not the few pixels before capture.
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', this.onPointerMove);
      window.addEventListener('pointerup', this.endPointer);
      window.addEventListener('pointercancel', this.endPointer);
      window.addEventListener('blur', this.onWindowBlur);
      window.addEventListener('keydown', this.onKeyDown);
      window.addEventListener('keyup', this.onKeyUp);
    }
  }

  public dispose(): void {
    const el = this.domElement;
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('auxclick', this.onAuxClick);
    el.removeEventListener('wheel', this.onWheel);
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', this.onPointerMove);
      window.removeEventListener('pointerup', this.endPointer);
      window.removeEventListener('pointercancel', this.endPointer);
      window.removeEventListener('blur', this.onWindowBlur);
      window.removeEventListener('keydown', this.onKeyDown);
      window.removeEventListener('keyup', this.onKeyUp);
    }
  }

  private onAuxClick = (e: MouseEvent): void => {
    if (!this.inputEnabled) return;
    const token = shortcutFromPointerEvent({
      pointerType: 'mouse',
      button: e.button,
      buttons: e.buttons,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
    });
    if (this.matchCustomBindingToken(token)) {
      e.preventDefault();
    }
  };

  private onWindowBlur = (): void => {
    this.resetInteractions();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      this.resetInteractions();
      return;
    }
    if (!this.inputEnabled || e.repeat) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }
    const token = shortcutFromKeyboardEvent(e);
    const navAction = this.matchCustomBindingToken(token);
    if (navAction) {
      e.preventDefault();
      this.keyNavMode = navAction;
      this.keyNavCode = e.code || e.key.toLowerCase();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (this.keyNavMode === null) return;
    const code = e.code || e.key.toLowerCase();
    if (
      code === this.keyNavCode ||
      e.key === 'Control' ||
      e.key === 'Alt' ||
      e.key === 'Shift' ||
      e.key === 'Meta'
    ) {
      this.keyNavMode = null;
      this.keyNavCode = null;
      if (this.penBarrelNav === null) {
        this.orbiting = false;
        this.panning = false;
        this.dragZooming = false;
      }
    }
  };

  public setInputEnabled(enabled: boolean): void {
    this.inputEnabled = enabled;
    if (!enabled) this.resetInteractions();
  }

  public resetInteractions(): void {
    this.pointers.clear();
    this.cancelledTouches.clear();
    this.orbiting = false;
    this.panning = false;
    this.dragZooming = false;
    this.pinching = false;
    this.shiftClick = null;
    this.penBarrelNav = null;
    this.penTipWithoutBarrel = false;
    this.keyNavMode = null;
    this.keyNavCode = null;
  }

  private touchPointers() {
    return [...this.pointers.values()].filter((p) => p.type === 'touch');
  }

  /** True when the camera controller currently owns an active pointer/touch navigation gesture. */
  public isPointerNavigating(): boolean {
    return (
      this.orbiting ||
      this.panning ||
      this.dragZooming ||
      this.pinching ||
      this.touchPointers().length >= 2
    );
  }

  /** A pen is down, so a palm (touch) must not orbit, pan, or pinch. */
  private penIsDown() {
    for (const pointer of this.pointers.values()) {
      if (pointer.type === 'pen') return true;
    }
    return false;
  }

  private dropTouchPointers() {
    for (const [id, pointer] of this.pointers) {
      if (pointer.type === 'touch') this.pointers.delete(id);
    }
    this.cancelledTouches.clear();
    this.pinching = false;
  }

  private centroidOf(pts: { x: number; y: number }[]) {
    let sumX = 0;
    let sumY = 0;
    for (const p of pts) {
      sumX += p.x;
      sumY += p.y;
    }
    const n = Math.max(pts.length, 1);
    return { midX: sumX / n, midY: sumY / n };
  }

  private pinchOf(pts: { x: number; y: number }[]) {
    const [a, b] = pts;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    return { dist: Math.hypot(dx, dy), midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2 };
  }

  /**
   * Zoom from the span and pan from the centroid.
   * A slow sample is a fraction of a percent. It still zooms, and the same
   * sample pans. Dropping anything under 1.2% threw that change away, because
   * the span baseline moved on the skipped sample too.
   */
  private pinchZoomPan(stats: { dist: number; midX: number; midY: number }) {
    const scale = this.lastPinchDist / Math.max(stats.dist, 1);
    if (Number.isFinite(scale)) this.zoomByScaleAt(scale, stats.midX, stats.midY);
    this.pan(stats.midX - this.lastMidX, stats.midY - this.lastMidY);
  }

  /** Hover and captured drags both count. A parent capture retargets the event. */
  private eventOverView(e: PointerEvent): boolean {
    const el = this.domElement;
    if (typeof e.composedPath === 'function' && e.composedPath().includes(el)) return true;
    const target = e.target as Node | null;
    if (!target || typeof el.contains !== 'function') return false;
    if (target === el || el.contains(target)) return true;
    return target instanceof Element && typeof target.contains === 'function' && target.contains(el);
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.inputEnabled) return;
    const targetEl = e.target as Element | null;
    if (targetEl?.closest?.('#viewcube-nav-overlay, [role="menu"], input, textarea, select')) {
      return;
    }
    // A palm resting beside the pen is a touch contact. It is not a finger gesture.
    if (e.pointerType === 'touch' && this.penIsDown()) return;
    if (e.pointerType === 'pen') this.dropTouchPointers();
    // A fast pinch cancels a contact and the tablet may report a new id for the
    // same finger. Drop only the cancelled ids so the new one continues the pinch.
    if (
      e.pointerType === 'touch' &&
      this.cancelledTouches.size > 0 &&
      !this.cancelledTouches.has(e.pointerId) &&
      !this.pointers.has(e.pointerId)
    ) {
      for (const id of this.cancelledTouches) this.pointers.delete(id);
      this.cancelledTouches.clear();
    }
    this.cancelledTouches.delete(e.pointerId);
    const continuePinch = this.pinching && !this.orbiting;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    this.lastX = e.clientX;
    this.lastY = e.clientY;

    const touches = this.touchPointers();
    if (touches.length >= 3) {
      const stats = this.centroidOf(touches);
      this.orbiting = true;
      this.panning = false;
      this.pinching = false;
      this.shiftClick = null;
      this.lastMidX = stats.midX;
      this.lastMidY = stats.midY;
      this.flushPendingTarget();
      this.anim.active = false;
      return;
    }

    if (touches.length === 2) {
      const shiftOrbit = useTouchShiftStore.getState().held || e.shiftKey;
      if (shiftOrbit) {
        useTouchShiftStore.getState().markUsedWhileHeld();
        const stats = this.centroidOf(touches);
        this.orbiting = true;
        this.panning = false;
        this.pinching = false;
        this.shiftClick = null;
        this.lastMidX = stats.midX;
        this.lastMidY = stats.midY;
        this.flushPendingTarget();
        this.anim.active = false;
        return;
      }
      const stats = this.pinchOf(touches);
      this.flushPendingTarget();
      this.anim.active = false;
      // The second finger usually starts the sample. A finger that was cancelled
      // and came back already had a span: apply that change instead of skipping it.
      if (continuePinch) this.pinchZoomPan(stats);
      this.pinching = true;
      this.orbiting = false;
      this.panning = true;
      this.shiftClick = null;
      this.lastPinchDist = Math.max(stats.dist, 1);
      this.lastMidX = stats.midX;
      this.lastMidY = stats.midY;
      return;
    }

    const nav = this.options.navigation ?? DEFAULT_NAVIGATION_SETTINGS;
    // Check custom hold-to-orbit/pan/zoom keybindings first (keyboard hold + drag, extra mouse buttons, S Pen side button).
    let customAction: 'orbit' | 'pan' | 'zoom' | null = null;
    if (this.keyNavMode !== null && e.button === 0 && e.pointerType !== 'touch') {
      customAction = this.keyNavMode;
    } else if (e.pointerType === 'pen' && this.penBarrelNav !== null) {
      // Tip touched down while S Pen side button was already active in hover: continue the nav drag seamlessly.
      customAction = this.penBarrelNav;
    } else {
      const ptrToken = shortcutFromPointerEvent({
        pointerType: e.pointerType,
        button: e.button,
        buttons: e.buttons,
        pressure: e.pressure,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
      });
      customAction = this.matchCustomBindingToken(ptrToken);
      if (customAction && e.pointerType === 'pen') {
        this.penBarrelNav = customAction;
      }
    }

    if (e.pointerType === 'pen' && !customAction && e.button === 0 && (e.pressure ?? 0) > 0) {
      this.penTipWithoutBarrel = true;
    }

    const rawAction = customAction ?? primaryPointerAction(e, nav);
    const action =
      rawAction === 'shift-orbit' && e.button === 0 && this.options.suppressShiftLeftOrbit?.()
        ? 'none'
        : rawAction;
    this.orbiting = action === 'orbit';
    this.panning = action === 'pan';
    this.dragZooming = action === 'zoom';
    this.dragZoomX = e.clientX;
    this.dragZoomY = e.clientY;
    this.pinching = false;
    // A shift-click adds a face. Orbit starts only once the pointer travels.
    this.shiftClick = action === 'shift-orbit' ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;

    if (action === 'orbit' || action === 'pan' || action === 'zoom') {
      if (customAction && e.button >= 3) {
        e.preventDefault();
      }
      this.flushPendingTarget();
      this.anim.active = false;
      try {
        this.domElement.setPointerCapture(e.pointerId);
      } catch {
        /* jsdom and some synthetic events have no capture */
      }
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.inputEnabled) return;
    if (e.pointerType === 'touch' && this.penIsDown()) return;
    const tracked = this.pointers.has(e.pointerId);
    const over = this.eventOverView(e);
    if (!tracked && !over) return;

    if (over || tracked) {
      this.cursorX = e.clientX;
      this.cursorY = e.clientY;
      this.cursorKnown = true;
    }

    // S Pen side button hold-to-orbit / pan / zoom (works both while hovering and while dragging on glass).
    if (e.pointerType === 'pen') {
      const penSideAction = this.penSideNavAction();
      if (penSideAction) {
        const buttons = e.buttons ?? 0;
        const pressure = e.pressure ?? 0;
        const isEraser = (buttons & 32) !== 0;
        const isSecondary = (buttons & 2) !== 0;
        const isHoverPrimary = (buttons & 1) !== 0 && pressure === 0 && !this.penTipWithoutBarrel;
        const barrelHeld =
          isEraser ||
          isSecondary ||
          isHoverPrimary ||
          (this.penBarrelNav !== null && (buttons & 1) !== 0);

        if (barrelHeld) {
          if (this.penBarrelNav === null) {
            this.penBarrelNav = penSideAction;
            this.orbiting = penSideAction === 'orbit';
            this.panning = penSideAction === 'pan';
            this.dragZooming = penSideAction === 'zoom';
            this.dragZoomX = e.clientX;
            this.dragZoomY = e.clientY;
            this.lastX = e.clientX;
            this.lastY = e.clientY;
            this.flushPendingTarget();
            this.anim.active = false;
            return;
          }
          const dx = e.clientX - this.lastX;
          const dy = e.clientY - this.lastY;
          if (this.penBarrelNav === 'orbit') {
            this.orbit(dx, dy);
          } else if (this.penBarrelNav === 'pan') {
            this.pan(dx, dy);
          } else if (this.penBarrelNav === 'zoom') {
            const nav = this.options.navigation ?? DEFAULT_NAVIGATION_SETTINGS;
            const zoomSign = nav.reverseZoom ? -1 : 1;
            const speed = nav.zoomSpeed || 1;
            this.zoomByScaleAt(Math.exp(dy * 0.006 * zoomSign * speed), this.dragZoomX, this.dragZoomY);
          }
          this.lastX = e.clientX;
          this.lastY = e.clientY;
          return;
        } else if (this.penBarrelNav !== null) {
          this.penBarrelNav = null;
          this.orbiting = false;
          this.panning = false;
          this.dragZooming = false;
          if (!tracked) return;
        }
      }
    }

    if (tracked) {
      const prev = this.pointers.get(e.pointerId)!;
      this.cancelledTouches.delete(e.pointerId);
      this.pointers.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        // A pan listener can see this contact as a mouse event. It is still a finger.
        type: prev.type === 'touch' ? 'touch' : e.pointerType,
      });
    }

    const touches = this.touchPointers();
    // Three (or more) fingers — or Shift + two fingers — orbit around the target.
    if (touches.length >= 3 || (touches.length === 2 && (useTouchShiftStore.getState().held || e.shiftKey))) {
      const stats = this.centroidOf(touches);
      if (!this.orbiting || this.pinching) {
        this.orbiting = true;
        this.panning = false;
        this.pinching = false;
        this.shiftClick = null;
        this.lastMidX = stats.midX;
        this.lastMidY = stats.midY;
        this.flushPendingTarget();
        this.anim.active = false;
        return;
      }
      const dx = stats.midX - this.lastMidX;
      const dy = stats.midY - this.lastMidY;
      this.orbit(dx, dy);
      this.lastMidX = stats.midX;
      this.lastMidY = stats.midY;
      return;
    }

    // Two fingers: pan with centroid and pinch to zoom.
    if (touches.length === 2) {
      const stats = this.pinchOf(touches);
      if (!this.pinching || this.orbiting) {
        this.pinching = true;
        this.orbiting = false;
        this.panning = true;
        this.shiftClick = null;
        this.lastPinchDist = Math.max(stats.dist, 1);
        this.lastMidX = stats.midX;
        this.lastMidY = stats.midY;
        this.flushPendingTarget();
        this.anim.active = false;
        return;
      }
      this.pinchZoomPan(stats);
      this.lastPinchDist = Math.max(stats.dist, 1);
      this.lastMidX = stats.midX;
      this.lastMidY = stats.midY;
      return;
    }

    // The centroid pan shares these touches. One missing sample must not end the pinch
    // or hand the finger to the one-pointer pan path.
    if (this.pinching && e.pointerType === 'touch') return;

    if (!tracked) return;

    // If the mouse button was released outside the window (e.g. off-screen or OS menu)
    // and the browser dropped `pointerup`, release the stuck orbit/pan immediately.
    if (
      e.pointerType === 'mouse' &&
      typeof e.buttons === 'number' &&
      e.buttons === 0 &&
      (this.orbiting || this.panning || this.dragZooming || this.shiftClick !== null)
    ) {
      this.resetInteractions();
      return;
    }

    if (
      this.shiftClick &&
      e.pointerId === this.shiftClick.id &&
      !this.orbiting &&
      !this.panning &&
      Math.hypot(e.clientX - this.shiftClick.x, e.clientY - this.shiftClick.y) > MODIFIER_CLICK_SLOP_PX
    ) {
      this.orbiting = true;
      this.shiftClick = null;
      this.flushPendingTarget();
      this.anim.active = false;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    }

    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;

    if (this.orbiting) {
      this.orbit(dx, dy);
    } else if (this.panning) {
      this.pan(dx, dy);
    } else if (this.dragZooming) {
      const nav = this.options.navigation ?? DEFAULT_NAVIGATION_SETTINGS;
      const zoomSign = nav.reverseZoom ? -1 : 1;
      const speed = nav.zoomSpeed || 1;
      this.zoomByScaleAt(Math.exp(dy * 0.006 * zoomSign * speed), this.dragZoomX, this.dragZoomY);
    }

    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private endPointer = (e: PointerEvent): void => {
    const held = this.pointers.get(e.pointerId);
    if (e.pointerType === 'pen') {
      this.penTipWithoutBarrel = false;
      if (this.penBarrelNav !== null && ((e.buttons ?? 0) & (1 | 2 | 32)) === 0) {
        this.penBarrelNav = null;
      }
    }
    // A fast pinch makes the browser cancel a finger that is still on the glass.
    // Dropping it freezes zoom. pointerup is the lift.
    if (
      e.type === 'pointercancel' &&
      held?.type === 'touch' &&
      this.pinching &&
      this.touchPointers().length >= 2
    ) {
      this.cancelledTouches.add(e.pointerId);
      return;
    }
    this.cancelledTouches.delete(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (this.shiftClick?.id === e.pointerId) this.shiftClick = null;
    const touches = this.touchPointers();
    const mouseStillDown = [...this.pointers.values()].some((p) => p.type !== 'touch');
    if (touches.length === 2) {
      const stats = this.pinchOf(touches);
      this.orbiting = false;
      this.pinching = true;
      this.panning = true;
      this.lastPinchDist = Math.max(stats.dist, 1);
      this.lastMidX = stats.midX;
      this.lastMidY = stats.midY;
    } else if (touches.length < 2) {
      this.pinching = false;
      if (!mouseStillDown && this.penBarrelNav === null) {
        this.orbiting = false;
        this.panning = false;
        this.dragZooming = false;
      }
    }
    if (this.pointers.size === 0 && this.penBarrelNav === null) {
      this.orbiting = false;
      this.panning = false;
      this.dragZooming = false;
      this.pinching = false;
    }
    try {
      if (this.domElement.hasPointerCapture(e.pointerId)) {
        this.domElement.releasePointerCapture(e.pointerId);
      }
    } catch {}
  };

  private onWheel = (e: WheelEvent): void => {
    if (!this.inputEnabled) return;
    const targetEl = e.target as Element | null;
    if (targetEl?.closest?.('[role="menu"], input, textarea, select')) return;
    e.preventDefault();
    // Do not zoom or pan from accidental scroll-wheel ticks while middle/right button orbiting or panning.
    if (this.orbiting || this.panning || this.dragZooming || ((e.buttons ?? 0) & 6) !== 0) return;
    this.flushPendingTarget();
    const x = this.cursorKnown ? this.cursorX : e.clientX;
    const y = this.cursorKnown ? this.cursorY : e.clientY;
    const nav = this.options.navigation ?? DEFAULT_NAVIGATION_SETTINGS;
    const zoomSign = nav.reverseZoom ? -1 : 1;
    const zoomSpeed = nav.zoomSpeed || 1;

    if (e.ctrlKey) {
      this.zoomByScaleAt(Math.exp(e.deltaY * 0.015 * zoomSign * zoomSpeed), x, y);
      return;
    }
    // Mac trackpad two-finger drag arrives as pixel wheel events (including 1D frames when
    // swiping straight horizontally/vertically or when macOS remaps Shift+scroll to deltaX).
    // Only discrete mouse-wheel detents (line/page mode, or 1D multiples of 40/50/120 >= 50px)
    // zoom when Shift is held; all smooth trackpad wheel events orbit cleanly without zooming.
    if (e.shiftKey) {
      const ax = Math.abs(e.deltaX);
      const ay = Math.abs(e.deltaY);
      const maxDelta = Math.max(ax, ay);
      const isDiscreteMouseDetent =
        (e.deltaMode ?? 0) !== 0 ||
        ((e.deltaX === 0 || e.deltaY === 0) &&
          maxDelta >= 50 &&
          (maxDelta % 50 === 0 || maxDelta % 40 === 0 || maxDelta % 120 === 0));
      if (!isDiscreteMouseDetent) {
        this.orbit(-e.deltaX * 0.8, -e.deltaY * 0.8);
        return;
      }
      const rawDelta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
      const steps = Math.max(-4, Math.min(4, rawDelta / 100));
      this.zoomByScaleAt(Math.pow(0.90, steps * zoomSign * zoomSpeed), x, y);
      return;
    }
    if (e.altKey || e.metaKey) {
      const steps = Math.max(-4, Math.min(4, e.deltaY / 100));
      this.zoomByScaleAt(Math.pow(0.90, steps * zoomSign * zoomSpeed), x, y);
      return;
    }
    // Trackpad two-finger pan vs wheel zoom
    if (Math.abs(e.deltaX) > 0 || Math.abs(e.deltaY) < 30) {
      this.pan(-e.deltaX, -e.deltaY);
      return;
    }
    const steps = Math.max(-4, Math.min(4, e.deltaY / 100));
    this.zoomByScaleAt(Math.pow(0.90, steps * zoomSign * zoomSpeed), x, y);
  };

  public orbit(dx: number, dy: number): void {
    const orbitMult = this.options.navigation?.orbitSpeed ?? 1;
    const speed = this.rotSpeed() * orbitMult;
    const orbitMode = this.options.navigation?.orbitMode ?? 'free';

    if (orbitMode === 'constrained') {
      const offset = new THREE.Vector3().subVectors(this.camera.position, this.target);
      const radius = offset.length();
      if (radius < 1e-9) return;
      const xyLen = Math.hypot(offset.x, offset.y);
      let theta: number;
      if (xyLen > 1e-5 * radius) {
        theta = Math.atan2(offset.y, offset.x);
      } else {
        // Looking straight down/up along ±Z (e.g. from ViewCube Top/Bottom): derive azimuth from camera.up so we don't jump.
        const sign = offset.z >= 0 ? -1 : 1;
        const refX = sign * this.camera.up.x;
        const refY = sign * this.camera.up.y;
        theta = Math.hypot(refX, refY) > 1e-6 ? Math.atan2(refY, refX) : 0;
      }
      const phi = Math.asin(Math.max(-1, Math.min(1, offset.z / radius)));
      const maxPitch = Math.PI / 2 - 1e-3;
      const nextTheta = theta - dx * speed;
      const nextPhi = Math.max(-maxPitch, Math.min(maxPitch, phi + dy * speed));
      const cosPhi = Math.cos(nextPhi);
      offset.set(
        radius * cosPhi * Math.cos(nextTheta),
        radius * cosPhi * Math.sin(nextTheta),
        radius * Math.sin(nextPhi),
      );
      this.camera.position.copy(this.target).add(offset);
      this.camera.up.set(0, 0, 1);
      this.camera.lookAt(this.target);
      return;
    }

    const up = this.camera.up.clone().normalize();
    const view = new THREE.Vector3().subVectors(this.target, this.camera.position).normalize();
    const right = new THREE.Vector3().crossVectors(view, up).normalize();
    if (right.lengthSq() < 1e-10) right.set(1, 0, 0);

    const yawQ = new THREE.Quaternion().setFromAxisAngle(up, -dx * speed);
    const pitchAxis = right.clone().applyQuaternion(yawQ);
    const pitchQ = new THREE.Quaternion().setFromAxisAngle(pitchAxis, -dy * speed);
    const q = pitchQ.multiply(yawQ);

    const offset = new THREE.Vector3().subVectors(this.camera.position, this.target);
    offset.applyQuaternion(q);
    this.camera.position.copy(this.target).add(offset);
    this.camera.up.applyQuaternion(q).normalize();
    this.camera.lookAt(this.target);
  }

  public roll(angleRad: number): void {
    if (!Number.isFinite(angleRad) || Math.abs(angleRad) < 1e-9) return;
    const view = new THREE.Vector3().subVectors(this.target, this.camera.position);
    if (view.lengthSq() < 1e-10) return;
    view.normalize();
    const q = new THREE.Quaternion().setFromAxisAngle(view, angleRad);
    this.camera.up.applyQuaternion(q).normalize();
    this.camera.lookAt(this.target);
  }

  public pan(dx: number, dy: number): void {
    const isOrtho = (this.camera as THREE.OrthographicCamera).isOrthographicCamera === true;
    let wpp: number;
    if (isOrtho) {
      const ortho = this.camera as THREE.OrthographicCamera;
      wpp = (ortho.top - ortho.bottom) / (ortho.zoom * Math.max(this.domElement.clientHeight, 1));
    } else {
      const persp = this.camera as THREE.PerspectiveCamera;
      const dist = this.camera.position.distanceTo(this.target);
      const fovRad = ((persp.fov ?? 45) * Math.PI) / 180;
      wpp = (2 * Math.tan(fovRad / 2) * dist) / Math.max(this.domElement.clientHeight, 1);
    }

    const up = this.camera.up.clone().normalize();
    const fwd = new THREE.Vector3().subVectors(this.target, this.camera.position).normalize();
    const right = new THREE.Vector3().crossVectors(fwd, up).normalize();

    const panMult = this.options.navigation?.panSpeed ?? 1;
    const delta = right
      .clone()
      .multiplyScalar(-dx * wpp * panMult)
      .add(up.clone().multiplyScalar(dy * wpp * panMult));
    this.camera.position.add(delta);
    this.target.add(delta);
  }

  public zoomByScaleAt(scale: number, clientX: number, clientY: number): void {
    if (!Number.isFinite(scale) || Math.abs(1 - scale) < 1e-8) return;
    const rect = this.domElement.getBoundingClientRect();
    this.zoomNdc.x = ((clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
    this.zoomNdc.y = -((clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1;

    this.camera.updateMatrixWorld(true);
    const isOrtho = (this.camera as THREE.OrthographicCamera).isOrthographicCamera === true;
    const viewNormal = new THREE.Vector3().subVectors(this.camera.position, this.target);
    if (viewNormal.lengthSq() < 1e-12) return;
    viewNormal.normalize();
    this.zoomTargetPlane.setFromNormalAndCoplanarPoint(viewNormal, this.target);

    this.zoomRaycaster.setFromCamera(this.zoomNdc, this.camera);
    if (isOrtho && this.camera.near < 0) {
      this.zoomRaycaster.ray.origin.set(this.zoomNdc.x, this.zoomNdc.y, -1).unproject(this.camera);
    }
    const hadHit = this.zoomRaycaster.ray.intersectPlane(this.zoomTargetPlane, this.zoomBeforeHit) !== null;

    if (isOrtho) {
      const ortho = this.camera as THREE.OrthographicCamera;
      const nextZoom = Math.max(0.00005, Math.min(50000, ortho.zoom / scale));
      ortho.zoom = nextZoom;
      ortho.updateProjectionMatrix();
    } else {
      const persp = this.camera as THREE.PerspectiveCamera;
      this.zoomDollyOffset.subVectors(this.camera.position, this.target);
      let dist = this.zoomDollyOffset.length() * scale;
      dist = Math.max(0.005, Math.min(50000, dist));
      this.zoomDollyOffset.setLength(dist);
      this.camera.position.copy(this.target).add(this.zoomDollyOffset);
      this.camera.lookAt(this.target);
      // Keep the perspective near/far ratio tight across macro-to-wide zoom levels so
      // thin walls and chamfered rims never z-fight when zoomed out.
      const nextNear = Math.max(0.01, Math.min(dist * 0.005, 50));
      const nextFar = Math.max(dist * 20, 10000);
      if (
        Math.abs(persp.near - nextNear) > persp.near * 0.1 ||
        Math.abs(persp.far - nextFar) > persp.far * 0.1
      ) {
        persp.near = nextNear;
        persp.far = nextFar;
        persp.updateProjectionMatrix();
      }
    }
    this.camera.updateMatrixWorld(true);

    if (hadHit) {
      this.zoomRaycaster.setFromCamera(this.zoomNdc, this.camera);
      if (isOrtho && this.camera.near < 0) {
        this.zoomRaycaster.ray.origin.set(this.zoomNdc.x, this.zoomNdc.y, -1).unproject(this.camera);
      }
      if (this.zoomRaycaster.ray.intersectPlane(this.zoomTargetPlane, this.zoomAfterHit)) {
        const sx = this.zoomBeforeHit.x - this.zoomAfterHit.x;
        const sy = this.zoomBeforeHit.y - this.zoomAfterHit.y;
        const sz = this.zoomBeforeHit.z - this.zoomAfterHit.z;
        this.camera.position.x += sx;
        this.camera.position.y += sy;
        this.camera.position.z += sz;
        this.target.x += sx;
        this.target.y += sy;
        this.target.z += sz;
      }
    }
    this.camera.lookAt(this.target);
  }

  public canonicalFaceUp(viewDir: THREE.Vector3): THREE.Vector3 {
    if (Math.abs(viewDir.z) > 0.9) return new THREE.Vector3(0, 1, 0);
    return new THREE.Vector3(0, 0, 1);
  }

  private flushPendingTarget(): void {
    if (!this.anim.active || !this.anim.snapTargetOnInterrupt) return;
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.camera.quaternion);
    this.target.copy(this.anim.target);
    this.camera.position.copy(this.target).addScaledVector(fwd, this.anim.radius);
    this.camera.lookAt(this.target);
    this.anim.active = false;
    this.anim.snapTargetOnInterrupt = false;
  }

  public centerOrbit(center: THREE.Vector3): void {
    const radius = Math.max(this.camera.position.distanceTo(this.target), 40);
    this.anim.q1.copy(this.camera.quaternion);
    this.anim.q2.copy(this.camera.quaternion);
    this.anim.target1.copy(this.target);
    this.anim.target.copy(center);
    this.anim.radius1 = radius;
    this.anim.radius = radius;
    this.anim.animateZoom = false;
    this.anim.t = 0;
    this.anim.snapTargetOnInterrupt = true;
    this.anim.active = true;
  }

  public alignCamera(dir: THREE.Vector3, customUp: THREE.Vector3 | null = null): void {
    const n = dir.clone().normalize();
    const target =
      this.anim.active && this.anim.snapTargetOnInterrupt
        ? this.anim.target.clone()
        : this.target.clone();
    this.target.copy(target);
    const radius = Math.max(this.camera.position.distanceTo(target), 40);
    const endPos = target.clone().addScaledVector(n, radius);

    let q2: THREE.Quaternion;
    if (customUp) {
      const up = customUp.clone().normalize();
      up.addScaledVector(n, -up.dot(n)).normalize();
      if (up.lengthSq() < 1e-6) up.set(0, 0, 1);
      const lookMat = new THREE.Matrix4().lookAt(endPos, target, up);
      q2 = new THREE.Quaternion().setFromRotationMatrix(lookMat);
    } else {
      const up = nearestSnapUp(n, target, radius, this.camera.quaternion);
      const lookMat = new THREE.Matrix4().lookAt(endPos, target, up);
      q2 = new THREE.Quaternion().setFromRotationMatrix(lookMat);
    }

    if (this.camera.quaternion.dot(q2) < 0) q2.set(-q2.x, -q2.y, -q2.z, -q2.w);

    this.anim.q1.copy(this.camera.quaternion);
    this.anim.q2.copy(q2);
    this.anim.target1.copy(target);
    this.anim.target.copy(target);
    this.anim.radius1 = radius;
    this.anim.radius = radius;
    this.anim.animateZoom = false;
    this.anim.t = 0;
    this.anim.snapTargetOnInterrupt = false;
    this.anim.active = true;
  }

  /** Smoothly animate rotation, orbit target, distance, and (for ortho) zoom to a goal pose. */
  public animateToPose(
    endTarget: THREE.Vector3,
    dir: THREE.Vector3,
    customUp: THREE.Vector3,
    endRadius: number,
    endOrthoZoom?: number,
  ): void {
    const n = dir.clone().normalize();
    const startRadius = Math.max(this.camera.position.distanceTo(this.target), 1e-3);
    const goalRadius = Math.max(endRadius, 1e-3);
    const endPos = endTarget.clone().addScaledVector(n, goalRadius);
    const up = customUp.clone().normalize();
    up.addScaledVector(n, -up.dot(n)).normalize();
    if (up.lengthSq() < 1e-6) up.set(0, 0, 1);
    const lookMat = new THREE.Matrix4().lookAt(endPos, endTarget, up);
    const q2 = new THREE.Quaternion().setFromRotationMatrix(lookMat);
    if (this.camera.quaternion.dot(q2) < 0) q2.set(-q2.x, -q2.y, -q2.z, -q2.w);

    this.anim.q1.copy(this.camera.quaternion);
    this.anim.q2.copy(q2);
    this.anim.target1.copy(this.target);
    this.anim.target.copy(endTarget);
    this.anim.radius1 = startRadius;
    this.anim.radius = goalRadius;
    if (typeof endOrthoZoom === 'number' && Number.isFinite(endOrthoZoom)) {
      this.anim.zoom1 = this.camera.zoom;
      this.anim.zoom2 = endOrthoZoom;
      this.anim.animateZoom = true;
    } else {
      this.anim.animateZoom = false;
    }
    this.anim.t = 0;
    this.anim.snapTargetOnInterrupt = false;
    this.anim.active = true;
  }

  public updateAnimation(): void {
    if (!this.anim.active) return;
    this.anim.t += this.anim.snapTargetOnInterrupt ? 0.09 : 0.045;
    const ease = 1 - Math.pow(1 - Math.min(this.anim.t, 1), 3);
    const curQ = this.anim.q1.clone().slerp(this.anim.q2, ease);

    // Drive pose from the slerped quaternion only. Calling lookAt here re-derives
    // rotation from camera.up and can flip left/right turns upside-down mid-slerp.
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(curQ);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(curQ);
    const radius = this.anim.radius1 + (this.anim.radius - this.anim.radius1) * ease;

    this.target.lerpVectors(this.anim.target1, this.anim.target, ease);
    this.camera.position.copy(this.target).addScaledVector(fwd, radius);
    this.camera.up.copy(up);
    this.camera.quaternion.copy(curQ);
    if (this.anim.animateZoom && (this.camera as THREE.OrthographicCamera).isOrthographicCamera) {
      this.camera.zoom = this.anim.zoom1 + (this.anim.zoom2 - this.anim.zoom1) * ease;
      this.camera.updateProjectionMatrix();
    }

    if (this.anim.t >= 1) {
      this.anim.active = false;
      this.anim.animateZoom = false;
      this.anim.snapTargetOnInterrupt = false;
    }
  }

  /**
   * Put the orbit target on the bounds center and zoom so the whole box is in view.
   * The solid stays where it is. Camera up stays put, so orbit still yaws around world Z.
   */
  public frameToBounds(
    bounds: { min: [number, number, number]; max: [number, number, number] },
    padding = 1.12,
  ): boolean {
    const { min, max } = bounds;
    if (![...min, ...max].every((value) => Number.isFinite(value))) return false;
    if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2]) return false;

    this.flushPendingTarget();
    this.anim.active = false;
    this.anim.snapTargetOnInterrupt = false;

    const center = new THREE.Vector3(
      (min[0] + max[0]) * 0.5,
      (min[1] + max[1]) * 0.5,
      (min[2] + max[2]) * 0.5,
    );
    const upHint = this.camera.up.clone();
    if (upHint.lengthSq() < 1e-12) upHint.copy(HOME_VIEW_UP);
    upHint.normalize();

    const back = new THREE.Vector3().subVectors(this.camera.position, this.target);
    if (back.lengthSq() < 1e-12) back.copy(HOME_VIEW_DIRECTION);
    back.normalize();
    const right = new THREE.Vector3().crossVectors(upHint, back);
    if (right.lengthSq() < 1e-10) {
      if (Math.abs(upHint.z) === 1) back.x += 0.0001;
      else back.z += 0.0001;
      back.normalize();
      right.crossVectors(upHint, back);
    }
    right.normalize();
    const screenUp = new THREE.Vector3().crossVectors(back, right).normalize();

    let maxR = 1e-3;
    let maxU = 1e-3;
    let maxDepth = 1e-3;
    const offset = new THREE.Vector3();
    const xs = [min[0], max[0]];
    const ys = [min[1], max[1]];
    const zs = [min[2], max[2]];
    for (const x of xs) {
      for (const y of ys) {
        for (const z of zs) {
          offset.set(x, y, z).sub(center);
          maxR = Math.max(maxR, Math.abs(offset.dot(right)));
          maxU = Math.max(maxU, Math.abs(offset.dot(screenUp)));
          maxDepth = Math.max(maxDepth, Math.abs(offset.dot(back)));
        }
      }
    }

    const pad = Number.isFinite(padding) && padding > 0 ? padding : 1.12;
    this.target.copy(center);
    const camera = this.camera;
    const isOrtho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
    if (isOrtho) {
      const ortho = camera as THREE.OrthographicCamera;
      const halfH = Math.max((ortho.top - ortho.bottom) * 0.5, 1e-6);
      const halfW = Math.max((ortho.right - ortho.left) * 0.5, 1e-6);
      ortho.zoom = Math.max(0.00005, Math.min(50000, Math.min(halfH / (maxU * pad), halfW / (maxR * pad))));
      const distance = Math.max(HOME_VIEW_DISTANCE, maxDepth * 2.5);
      const reach = Math.max(10000, distance + maxDepth * 4);
      if (ortho.near > -reach) ortho.near = -reach;
      if (ortho.far < reach) ortho.far = reach;
      camera.position.copy(center).addScaledVector(back, distance);
      camera.lookAt(center);
      camera.updateProjectionMatrix();
    } else {
      const persp = camera as THREE.PerspectiveCamera;
      const aspect = persp.aspect > 1e-6 ? persp.aspect : 1;
      const tanV = Math.tan(((persp.fov || 45) * Math.PI) / 360);
      const tanH = tanV * aspect;
      const distance = Math.max(1, Math.max(maxU / Math.max(tanV, 1e-6), maxR / Math.max(tanH, 1e-6)) * pad + maxDepth);
      persp.near = Math.max(0.01, Math.min(distance * 0.01, 10));
      persp.far = Math.max(distance + maxDepth * 8, 10000);
      camera.position.copy(center).addScaledVector(back, distance);
      camera.lookAt(center);
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld(true);
    notifyCameraFrame();
    return true;
  }

  public snapToView(view: 'top' | 'front' | 'right' | 'iso'): void {
    switch (view) {
      case 'top':
        this.alignCamera(new THREE.Vector3(0, 0, 1));
        break;
      case 'front':
        this.alignCamera(new THREE.Vector3(0, -1, 0));
        break;
      case 'right':
        this.alignCamera(new THREE.Vector3(1, 0, 0));
        break;
      case 'iso':
        this.alignCamera(HOME_VIEW_DIRECTION, HOME_VIEW_UP);
        break;
    }
  }
}

const cameraFrameListeners = new Set<() => void>();

export function subscribeCameraFrame(cb: () => void): () => void {
  cameraFrameListeners.add(cb);
  return () => {
    cameraFrameListeners.delete(cb);
  };
}

export function notifyCameraFrame(): void {
  for (const cb of cameraFrameListeners) cb();
}

