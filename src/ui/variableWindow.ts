/**
 * The variables window is a real window: moved by its title, resized from the
 * corner, and remembered. Reset puts it back and forgets the saved place.
 */
export interface VariableWindowBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const VARIABLE_WINDOW_KEY = 'gcad.variables.window';

const MIN_WIDTH = 280;
const MIN_HEIGHT = 220;

export function defaultVariableWindow(viewportWidth: number, viewportHeight: number): VariableWindowBox {
  const width = Math.min(380, Math.max(MIN_WIDTH, viewportWidth - 32));
  const height = Math.min(460, Math.max(MIN_HEIGHT, viewportHeight - 120));
  return {
    x: Math.max(8, viewportWidth - width - 16),
    y: 56,
    width,
    height: Math.min(height, Math.max(MIN_HEIGHT, viewportHeight - 72)),
  };
}

export function clampVariableWindow(
  box: VariableWindowBox,
  viewportWidth: number,
  viewportHeight: number,
): VariableWindowBox {
  const width = Math.max(MIN_WIDTH, Math.min(box.width, Math.max(MIN_WIDTH, viewportWidth - 16)));
  const height = Math.max(MIN_HEIGHT, Math.min(box.height, Math.max(MIN_HEIGHT, viewportHeight - 16)));
  const x = Math.min(Math.max(box.x, 0), Math.max(0, viewportWidth - width - 8));
  const y = Math.min(Math.max(box.y, 0), Math.max(0, viewportHeight - height - 8));
  return { x, y, width, height };
}

export function parseVariableWindow(text: string | null): VariableWindowBox | null {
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
  if ((value.width as number) < MIN_WIDTH || (value.height as number) < MIN_HEIGHT) return null;
  return {
    x: value.x as number,
    y: value.y as number,
    width: value.width as number,
    height: value.height as number,
  };
}

type WindowStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): WindowStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readVariableWindow(storage: WindowStorage | null = defaultStorage()): VariableWindowBox | null {
  if (!storage) return null;
  try {
    return parseVariableWindow(storage.getItem(VARIABLE_WINDOW_KEY));
  } catch {
    return null;
  }
}

export function writeVariableWindow(
  box: VariableWindowBox,
  storage: WindowStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(VARIABLE_WINDOW_KEY, JSON.stringify(box));
  } catch {
    // A full or private storage leaves the window working, just not remembered.
  }
}

export function resetVariableWindow(
  viewportWidth: number,
  viewportHeight: number,
  storage: WindowStorage | null = defaultStorage(),
): VariableWindowBox {
  if (storage) {
    try {
      storage.removeItem(VARIABLE_WINDOW_KEY);
    } catch {
      // Forgetting the place is best-effort.
    }
  }
  return defaultVariableWindow(viewportWidth, viewportHeight);
}
