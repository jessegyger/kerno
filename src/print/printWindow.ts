/**
 * Floating 3D Print window geometry. The dialog is a real window: it can be
 * moved by its title bar, resized from the bottom-right corner, maximised, and
 * it remembers its size and place between sessions.
 */
export interface PrintWindowBox {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export const PRINT_WINDOW_KEY = 'gcad.print.window';

export type PrintDialogLayoutMode = 'phone' | 'tablet-portrait' | 'tablet-landscape' | 'desktop';

/**
 * Picks the 3D Print dialog layout based on available width and aspect ratio:
 * - `phone` (< 700px): viewport-first vertical layout with collapsible bottom tabbed sheet
 * - `tablet-portrait` (700..1079px & height > width): full-width 3D viewport over a static
 *   two-column bottom dock showing Bodies and Tools/Plate simultaneously
 * - `tablet-landscape` (700..1079px & height <= width): large 3D viewport + collapsible right drawer
 * - `desktop` (>= 1080px): full 3-column layout (Bodies | 3D Preview | Controls)
 */
export function printDialogLayoutMode(width: number, height?: number): PrintDialogLayoutMode {
  if (width < 700) return 'phone';
  if (width < 1080) {
    return height !== undefined && height > width ? 'tablet-portrait' : 'tablet-landscape';
  }
  return 'desktop';
}

/** Large by default, leaving a margin around the app so parts stay visible. */
export function defaultPrintWindow(viewportWidth: number, viewportHeight: number): PrintWindowBox {
  const width = Math.min(1800, Math.max(640, viewportWidth - 64));
  const height = Math.min(1080, Math.max(420, viewportHeight - 64));
  return {
    x: Math.max(0, Math.round((viewportWidth - width) / 2)),
    y: Math.max(0, Math.round((viewportHeight - height) / 2)),
    width,
    height,
    maximized: false,
  };
}

/** Keep the window on screen after a restore or a viewport change. */
export function clampPrintWindow(
  box: PrintWindowBox,
  viewportWidth: number,
  viewportHeight: number,
): PrintWindowBox {
  const width = Math.max(320, Math.min(box.width, Math.max(320, viewportWidth - 16)));
  const height = Math.max(240, Math.min(box.height, Math.max(240, viewportHeight - 16)));
  const x = Math.min(Math.max(box.x, 0), Math.max(0, viewportWidth - width - 8));
  const y = Math.min(Math.max(box.y, 0), Math.max(0, viewportHeight - height - 8));
  return { ...box, x, y, width, height };
}

export function parsePrintWindow(text: string | null): PrintWindowBox | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const numbers = [value.x, value.y, value.width, value.height];
  if (!numbers.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) return null;
  if ((value.width as number) < 320 || (value.height as number) < 240) return null;
  return {
    x: value.x as number,
    y: value.y as number,
    width: value.width as number,
    height: value.height as number,
    maximized: value.maximized === true,
  };
}

type WindowStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): WindowStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readPrintWindow(storage: WindowStorage | null = defaultStorage()): PrintWindowBox | null {
  if (!storage) return null;
  try {
    return parsePrintWindow(storage.getItem(PRINT_WINDOW_KEY));
  } catch {
    return null;
  }
}

export function writePrintWindow(
  box: PrintWindowBox,
  storage: WindowStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(PRINT_WINDOW_KEY, JSON.stringify(box));
  } catch {
    // A full or private storage leaves the window working, just not remembered.
  }
}
