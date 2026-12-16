/**
 * 3Dconnexion SpaceMouse WebHID support (Chrome / Edge / Opera).
 *
 * Supports:
 * - Modern 3Dconnexion devices (vendorId 0x256f: SpaceMouse Compact, Wireless,
 *   Pro, Enterprise, Universal Receiver, Bluetooth)
 * - Legacy Logitech-era 3Dconnexion devices (vendorId 0x046d, Multi-axis Controller
 *   usagePage 1 / usage 8: SpaceNavigator, SpaceExplorer, SpacePilot)
 * - Both split 6-byte reports (Report 1 = translation, Report 2 = rotation) and
 *   combined 12-byte reports (Report 1 = tx, ty, tz, rx, ry, rz on Wireless/Receiver)
 * - Button Report 3 (Button 1 -> Fit View, Button 2 -> Reset/Home View)
 * - Auto-reconnect on page load once permission has been granted once.
 */
import { create } from 'zustand';
import type { CadCameraController } from './camera';
import type { NavigationSettings } from './navigationConfig';

export const VENDOR_3DCONNEXION = 0x256f;
export const VENDOR_LOGITECH = 0x046d;

export const SPACEMOUSE_HID_FILTERS = [
  { vendorId: VENDOR_3DCONNEXION },
  { vendorId: VENDOR_LOGITECH, usagePage: 1, usage: 8 },
] as const;

export interface SpaceMouseAxes {
  /** Left (-) / Right (+) */
  tx: number;
  /** Pull toward user (+) / Push away (-) — zoom in standard 3Dconnexion layout */
  ty: number;
  /** Up (-) / Down (+) */
  tz: number;
  /** Tilt forward/back (pitch) */
  rx: number;
  /** Tilt left/right (roll) */
  ry: number;
  /** Twist left/right (yaw) */
  rz: number;
}

export interface SpaceMouseReportPatch {
  translation?: [number, number, number];
  rotation?: [number, number, number];
  buttons?: number;
}

const RAW_MAX = 350;
const RAW_DEADZONE = 8;

/** Minimal WebHID interfaces so TypeScript compiles cleanly without @types/w3c-web-hid. */
interface HidInputReportEventLike extends Event {
  reportId: number;
  data: DataView;
}

interface HidDeviceLike {
  vendorId: number;
  productId: number;
  productName: string;
  opened: boolean;
  collections?: ReadonlyArray<{ usagePage?: number; usage?: number }>;
  open(): Promise<void>;
  close(): Promise<void>;
  addEventListener(type: 'inputreport', listener: (ev: HidInputReportEventLike) => void): void;
  removeEventListener(type: 'inputreport', listener: (ev: HidInputReportEventLike) => void): void;
}

interface HidConnectionEventLike extends Event {
  device: HidDeviceLike;
}

interface NavigatorHidLike {
  getDevices(): Promise<HidDeviceLike[]>;
  requestDevice(options: {
    filters: ReadonlyArray<{ vendorId: number; usagePage?: number; usage?: number }>;
  }): Promise<HidDeviceLike[]>;
  addEventListener(type: 'connect' | 'disconnect', listener: (ev: HidConnectionEventLike) => void): void;
  removeEventListener(type: 'connect' | 'disconnect', listener: (ev: HidConnectionEventLike) => void): void;
}

function getNavigatorHid(): NavigatorHidLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & { hid?: NavigatorHidLike };
  return nav.hid ?? null;
}

export function isWebHidSupported(): boolean {
  return getNavigatorHid() !== null;
}

export function isSpaceMouseDevice(device: Pick<HidDeviceLike, 'vendorId' | 'collections'>): boolean {
  if (device.vendorId === VENDOR_3DCONNEXION) return true;
  if (device.vendorId === VENDOR_LOGITECH) {
    if (!device.collections || device.collections.length === 0) return true;
    return device.collections.some((c) => c.usagePage === 1 && c.usage === 8);
  }
  return false;
}

/**
 * Normalize a raw 3Dconnexion int16 axis value (~[-350..+350]) into [-1..+1]
 * with a small center deadzone and gentle exponential curve for fine control.
 */
export function normalizeSpaceMouseAxis(raw: number, deadzone = RAW_DEADZONE, max = RAW_MAX): number {
  const abs = Math.abs(raw);
  if (abs <= deadzone) return 0;
  const linear = Math.min(1, (abs - deadzone) / Math.max(1, max - deadzone));
  const curved = Math.pow(linear, 1.35);
  return raw < 0 ? -curved : curved;
}

/**
 * Parse a raw 3Dconnexion HID input report.
 * Handles both split 6-byte reports (Report 1 = translation, Report 2 = rotation)
 * and combined 12-byte reports (Report 1 = translation + rotation on wireless/receiver).
 */
export function parseSpaceMouseReport(reportId: number, data: DataView): SpaceMouseReportPatch | null {
  if (reportId === 1) {
    if (data.byteLength >= 12) {
      return {
        translation: [
          data.getInt16(0, true),
          data.getInt16(2, true),
          data.getInt16(4, true),
        ],
        rotation: [
          data.getInt16(6, true),
          data.getInt16(8, true),
          data.getInt16(10, true),
        ],
      };
    }
    if (data.byteLength >= 6) {
      return {
        translation: [
          data.getInt16(0, true),
          data.getInt16(2, true),
          data.getInt16(4, true),
        ],
      };
    }
    return null;
  }
  if (reportId === 2 && data.byteLength >= 6) {
    return {
      rotation: [
        data.getInt16(0, true),
        data.getInt16(2, true),
        data.getInt16(4, true),
      ],
    };
  }
  if (reportId === 3 && data.byteLength >= 1) {
    const mask = data.byteLength >= 2 ? data.getUint16(0, true) : data.getUint8(0);
    return { buttons: mask };
  }
  return null;
}

export function createZeroAxes(): SpaceMouseAxes {
  return { tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 };
}

export function hasActiveSpaceMouseMotion(axes: SpaceMouseAxes): boolean {
  return (
    Math.abs(axes.tx) > RAW_DEADZONE ||
    Math.abs(axes.ty) > RAW_DEADZONE ||
    Math.abs(axes.tz) > RAW_DEADZONE ||
    Math.abs(axes.rx) > RAW_DEADZONE ||
    Math.abs(axes.ry) > RAW_DEADZONE ||
    Math.abs(axes.rz) > RAW_DEADZONE
  );
}

/**
 * Apply one animation frame of SpaceMouse 6-DOF input to `CadCameraController`.
 * Returns true if the camera moved.
 */
export function applySpaceMouseFrame(
  controller: Pick<CadCameraController, 'orbit' | 'pan' | 'zoomByScaleAt' | 'roll'>,
  axes: SpaceMouseAxes,
  dtSec: number,
  viewport: { width: number; height: number },
  nav: Pick<NavigationSettings, 'orbitMode' | 'reverseZoom' | 'spaceMouseSpeed' | 'spaceMouseInvert'>,
): boolean {
  const tx = normalizeSpaceMouseAxis(axes.tx);
  const ty = normalizeSpaceMouseAxis(axes.ty);
  const tz = normalizeSpaceMouseAxis(axes.tz);
  const rx = normalizeSpaceMouseAxis(axes.rx);
  const ry = normalizeSpaceMouseAxis(axes.ry);
  const rz = normalizeSpaceMouseAxis(axes.rz);
  if (tx === 0 && ty === 0 && tz === 0 && rx === 0 && ry === 0 && rz === 0) return false;

  const dt = Math.min(Math.max(dtSec, 1 / 240), 0.05);
  const frameScale = dt * 60;
  const speed = nav.spaceMouseSpeed ?? 1.0;
  const dir = nav.spaceMouseInvert ? -1 : 1;

  // Pan: X = left/right, Z = up/down on the 3Dconnexion puck
  const panPx = 14 * speed * frameScale;
  if (tx !== 0 || tz !== 0) {
    controller.pan(tx * panPx * dir, tz * panPx * dir);
  }

  // Zoom: Y = push away (zoom in) / pull toward (zoom out)
  if (ty !== 0) {
    const zoomSign = (nav.reverseZoom ? -1 : 1) * dir;
    const zoomFactor = Math.exp(ty * 0.045 * speed * frameScale * zoomSign);
    controller.zoomByScaleAt(zoomFactor, viewport.width * 0.5, viewport.height * 0.5);
  }

  // Orbit: RZ = twist (yaw), RX = tilt forward/back (pitch)
  const orbitPx = 18 * speed * frameScale;
  if (rz !== 0 || rx !== 0) {
    controller.orbit(-rz * orbitPx * dir, -rx * orbitPx * dir);
  }

  // Roll: RY = tilt left/right (only in Free Orbit so Constrained Orbit keeps Z-up level)
  if (ry !== 0 && (nav.orbitMode ?? 'free') === 'free') {
    controller.roll(ry * 0.035 * speed * frameScale * dir);
  }

  return true;
}

interface SpaceMouseState {
  supported: boolean;
  connected: boolean;
  deviceName: string | null;
  error: string | null;
  connect: () => Promise<boolean>;
  disconnect: () => Promise<void>;
  autoReconnect: () => Promise<void>;
}

const liveAxes: SpaceMouseAxes = createZeroAxes();
let activeDevice: HidDeviceLike | null = null;
let prevButtons = 0;
let listenersAttached = false;
let motionCallback: (() => void) | null = null;

function onInputReport(event: HidInputReportEventLike): void {
  const patch = parseSpaceMouseReport(event.reportId, event.data);
  if (!patch) return;
  if (patch.translation) {
    liveAxes.tx = patch.translation[0];
    liveAxes.ty = patch.translation[1];
    liveAxes.tz = patch.translation[2];
  }
  if (patch.rotation) {
    liveAxes.rx = patch.rotation[0];
    liveAxes.ry = patch.rotation[1];
    liveAxes.rz = patch.rotation[2];
  }
  if (patch.buttons !== undefined) {
    const pressed = patch.buttons & ~prevButtons;
    prevButtons = patch.buttons;
    if ((pressed & 1) !== 0 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gcad:fit-view'));
    } else if ((pressed & 2) !== 0 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gcad:reset-view'));
    }
  }
  if (hasActiveSpaceMouseMotion(liveAxes)) {
    motionCallback?.();
  }
}

async function attachDevice(device: HidDeviceLike): Promise<void> {
  if (activeDevice === device && device.opened) {
    useSpaceMouseStore.setState({
      connected: true,
      deviceName: device.productName || '3Dconnexion SpaceMouse',
      error: null,
    });
    return;
  }
  await detachActiveDevice();
  if (!device.opened) {
    await device.open();
  }
  activeDevice = device;
  prevButtons = 0;
  Object.assign(liveAxes, createZeroAxes());
  device.addEventListener('inputreport', onInputReport);
  useSpaceMouseStore.setState({
    connected: true,
    deviceName: device.productName || '3Dconnexion SpaceMouse',
    error: null,
  });
}

async function detachActiveDevice(): Promise<void> {
  const dev = activeDevice;
  activeDevice = null;
  prevButtons = 0;
  Object.assign(liveAxes, createZeroAxes());
  if (dev) {
    try {
      dev.removeEventListener('inputreport', onInputReport);
    } catch {
      // ignore
    }
    try {
      if (dev.opened) await dev.close();
    } catch {
      // ignore
    }
  }
  useSpaceMouseStore.setState({ connected: false, deviceName: null });
}

function ensureHidHotplugListeners(): void {
  if (listenersAttached) return;
  const hid = getNavigatorHid();
  if (!hid) return;
  listenersAttached = true;
  hid.addEventListener('connect', (ev) => {
    if (!activeDevice && isSpaceMouseDevice(ev.device)) {
      void attachDevice(ev.device).catch(() => {});
    }
  });
  hid.addEventListener('disconnect', (ev) => {
    if (activeDevice === ev.device) {
      void detachActiveDevice();
    }
  });
}

export function getLiveSpaceMouseAxes(): Readonly<SpaceMouseAxes> {
  return liveAxes;
}

export function setSpaceMouseMotionCallback(cb: (() => void) | null): void {
  motionCallback = cb;
}

export const useSpaceMouseStore = create<SpaceMouseState>(() => ({
  supported: isWebHidSupported(),
  connected: false,
  deviceName: null,
  error: null,

  connect: async () => {
    const hid = getNavigatorHid();
    if (!hid) {
      useSpaceMouseStore.setState({
        supported: false,
        error: 'WebHID is not supported in this browser. Use Chrome, Edge, or Opera.',
      });
      return false;
    }
    ensureHidHotplugListeners();
    try {
      const devices = await hid.requestDevice({ filters: SPACEMOUSE_HID_FILTERS });
      const chosen = devices.find(isSpaceMouseDevice) ?? devices[0];
      if (!chosen) return false;
      await attachDevice(chosen);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to open SpaceMouse device.';
      useSpaceMouseStore.setState({ error: msg });
      return false;
    }
  },

  disconnect: async () => {
    await detachActiveDevice();
    useSpaceMouseStore.setState({ error: null });
  },

  autoReconnect: async () => {
    const hid = getNavigatorHid();
    if (!hid) return;
    ensureHidHotplugListeners();
    if (activeDevice?.opened) return;
    try {
      const devices = await hid.getDevices();
      const match = devices.find(isSpaceMouseDevice);
      if (match) {
        await attachDevice(match);
      }
    } catch {
      // Silent on startup — user can connect manually from Settings -> Navigation.
    }
  },
}));
