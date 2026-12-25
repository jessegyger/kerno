/**
 * Tracks right-mouse-button presses across pointerdown → pointermove → pointerup → contextmenu
 * so right-drag camera navigation (orbit / pan / zoom) never pops open the context menu on release,
 * while stationary right-clicks and Mac two-finger clicks keep working normally.
 *
 * Key edge cases handled:
 * 1. `CadCameraController` sets `isNavigating() === true` on native `pointerdown` BEFORE React's
 *    `onPointerDown` runs, so right-press tracking must be armed before any `isNavigating()` early return.
 * 2. Orbiting in a loop and releasing within 5 px of the press point must stay marked as dragged
 *    (`moved` is monotonic for the lifetime of a press).
 * 3. On Windows Chrome/Brave, a `pointermove` with `(buttons & 2) === 0` can fire between `pointerup`
 *    and `contextmenu`; that must NOT erase a recorded drag before `contextmenu` is suppressed.
 */

export const RIGHT_DRAG_THRESHOLD_PX = 5;
export const RIGHT_DRAG_SUPPRESS_MS = 350;

export interface RightPressState {
  x: number;
  y: number;
  moved: boolean;
  released: boolean;
}

export class RightClickDragGuard {
  private press: RightPressState | null = null;
  private suppressContextUntil = 0;

  onDown(x: number, y: number): void {
    this.press = { x, y, moved: false, released: false };
    this.suppressContextUntil = 0;
  }

  /**
   * Call on pointermove (both viewport and window listeners).
   * Returns `true` when this move crosses the drag threshold (so callers can hide any open menu).
   */
  onMove(x: number, y: number, buttons: number, now: number = performance.now()): boolean {
    const p = this.press;
    if (!p) return false;

    const movedNow = Math.hypot(x - p.x, y - p.y) > RIGHT_DRAG_THRESHOLD_PX;
    if ((buttons & 2) !== 0) {
      if (movedNow) {
        const newlyMoved = !p.moved;
        p.moved = true;
        return newlyMoved;
      }
      return false;
    }

    // Right button is already released (e.g. Windows pointermove firing between pointerup & contextmenu).
    // Never erase a recorded drag; arm suppression so the impending contextmenu is blocked.
    if (p.moved || movedNow) {
      p.moved = true;
      p.released = true;
      this.suppressContextUntil = Math.max(this.suppressContextUntil, now + RIGHT_DRAG_SUPPRESS_MS);
    } else if (!p.released) {
      p.released = true;
    }
    return false;
  }

  onUp(x: number, y: number, now: number = performance.now()): boolean {
    const p = this.press;
    if (!p) return false;
    const wasDragged = p.moved || Math.hypot(x - p.x, y - p.y) > RIGHT_DRAG_THRESHOLD_PX;
    p.moved = wasDragged;
    p.released = true;
    if (wasDragged) {
      this.suppressContextUntil = Math.max(this.suppressContextUntil, now + RIGHT_DRAG_SUPPRESS_MS);
    }
    return wasDragged;
  }

  hasActivePress(): boolean {
    return this.press !== null && !this.press.released;
  }

  /**
   * Peek whether a `contextmenu` event at `(x, y)` came from a right-button drag.
   * Does not clear suppression so both capture and bubble `contextmenu` listeners see the same result.
   */
  isDragContextMenu(x: number, y: number, now: number = performance.now()): boolean {
    if (now <= this.suppressContextUntil) return true;
    const p = this.press;
    if (!p) return false;
    return p.moved || Math.hypot(x - p.x, y - p.y) > RIGHT_DRAG_THRESHOLD_PX;
  }

  /**
   * Consume the press record once the bubble `contextmenu` handler has decided whether to open or suppress.
   * Keeps `suppressContextUntil` intact if a drag occurred so any trailing synthetic event is also suppressed.
   */
  consumeContextMenu(x: number, y: number, buttons: number, now: number = performance.now()): boolean {
    const dragged = this.isDragContextMenu(x, y, now);
    if (dragged) {
      this.suppressContextUntil = Math.max(this.suppressContextUntil, now + RIGHT_DRAG_SUPPRESS_MS);
      this.press = null;
      return true;
    }
    if ((buttons & 2) === 0) {
      this.press = null;
    }
    return false;
  }

  reset(): void {
    this.press = null;
    this.suppressContextUntil = 0;
  }
}
