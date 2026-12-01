/**
 * Finger gestures on an idle view.
 * A drag pans. A long-press, then a drag, marquees and the box follows the finger.
 * A tap (no real travel) selects. Pen and mouse never take this path.
 */

export const FINGER_PAN_SLOP_PX = 12;
/** Just after the face-stack hold, so a face still opens the stack. */
export const FINGER_LONG_PRESS_MS = 480;

export type FingerMode = 'pending' | 'pan' | 'marquee';

export interface FingerGesture {
  id: number;
  x: number;
  y: number;
  lastX: number;
  lastY: number;
  t: number;
  mode: FingerMode;
}

export function fingerNavigates(_input: {
  pointerType: string;
  sketchMode: string;
  constraintTool: boolean;
  toolRunning: boolean;
}): boolean {
  // Two-finger pan/pinch and three-finger orbit live in CadCameraController;
  // one finger stays on the direct point / object-drag / marquee path.
  return false;
}

export function stepFinger(
  g: FingerGesture,
  x: number,
  y: number,
  now: number,
  stackOpen: boolean,
): { gesture: FingerGesture; panDx: number; panDy: number; marquee: boolean } {
  const travel = Math.hypot(x - g.x, y - g.y);
  let mode = g.mode;
  if (mode === 'pending') {
    if (travel > FINGER_PAN_SLOP_PX) mode = 'pan';
    else if (!stackOpen && now - g.t >= FINGER_LONG_PRESS_MS) mode = 'marquee';
  }
  // The first pan frame includes the whole travel, so the view meets the finger.
  const panDx = mode === 'pan' ? x - (g.mode === 'pending' ? g.x : g.lastX) : 0;
  const panDy = mode === 'pan' ? y - (g.mode === 'pending' ? g.y : g.lastY) : 0;
  return {
    gesture: { ...g, lastX: x, lastY: y, mode },
    panDx,
    panDy,
    marquee: mode === 'marquee',
  };
}

/** Marquee in canvas pixels. The far corner is the finger, not a slop nudge. */
export function fingerMarquee(
  g: FingerGesture,
  rect: { left: number; top: number },
): { x0: number; y0: number; x1: number; y1: number } {
  return {
    x0: g.x - rect.left,
    y0: g.y - rect.top,
    x1: g.lastX - rect.left,
    y1: g.lastY - rect.top,
  };
}
