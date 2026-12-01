import { describe, expect, it } from 'vitest';
import {
  FINGER_LONG_PRESS_MS,
  FINGER_PAN_SLOP_PX,
  fingerMarquee,
  fingerNavigates,
  stepFinger,
  type FingerGesture,
} from './fingerGesture';

function down(x = 40, y = 80): FingerGesture {
  return { id: 1, x, y, lastX: x, lastY: y, t: 1000, mode: 'pending' };
}

describe('finger gestures', () => {
  it('leaves one-finger drags on the direct point, drag, and marquee path', () => {
    expect(
      fingerNavigates({ pointerType: 'touch', sketchMode: 'idle', constraintTool: false, toolRunning: false }),
    ).toBe(false);
    expect(
      fingerNavigates({ pointerType: 'pen', sketchMode: 'idle', constraintTool: false, toolRunning: false }),
    ).toBe(false);
    expect(
      fingerNavigates({ pointerType: 'mouse', sketchMode: 'idle', constraintTool: false, toolRunning: false }),
    ).toBe(false);
    expect(
      fingerNavigates({ pointerType: 'touch', sketchMode: 'draw', constraintTool: false, toolRunning: false }),
    ).toBe(false);
    expect(
      fingerNavigates({ pointerType: 'touch', sketchMode: 'idle', constraintTool: false, toolRunning: true }),
    ).toBe(false);
  });

  it('tracks a long finger drag as a pan, not a tiny nudge', () => {
    const start = down(20, 30);
    const step = stepFinger(start, 20 + 180, 30 + 40, start.t + 50, false);
    expect(step.gesture.mode).toBe('pan');
    expect(step.panDx).toBe(180);
    expect(step.panDy).toBe(40);
    const next = stepFinger(step.gesture, 20 + 180 + 25, 30 + 40 - 10, start.t + 80, false);
    expect(next.panDx).toBe(25);
    expect(next.panDy).toBe(-10);
  });

  it('keeps a short move as a tap until the slop', () => {
    const step = stepFinger(down(), 40 + FINGER_PAN_SLOP_PX, 80, 1000, false);
    expect(step.gesture.mode).toBe('pending');
    expect(step.panDx).toBe(0);
  });

  it('marquees after a long-press and the box follows the finger', () => {
    const start = down(15, 25);
    const armed = stepFinger(start, 15, 25, start.t + FINGER_LONG_PRESS_MS, false);
    expect(armed.gesture.mode).toBe('marquee');
    expect(armed.marquee).toBe(true);
    const dragged = stepFinger(armed.gesture, 15 + 220, 25 + 140, start.t + FINGER_LONG_PRESS_MS + 40, false);
    expect(dragged.gesture.mode).toBe('marquee');
    expect(dragged.panDx).toBe(0);
    const box = fingerMarquee(dragged.gesture, { left: 0, top: 0 });
    expect(box.x1 - box.x0).toBe(220);
    expect(box.y1 - box.y0).toBe(140);
  });

  it('does not arm a marquee while the face stack is open', () => {
    const step = stepFinger(down(), 40, 80, 1000 + FINGER_LONG_PRESS_MS, true);
    expect(step.gesture.mode).toBe('pending');
  });
});
