import { describe, expect, it } from 'vitest';
import {
  PRINT_WINDOW_KEY,
  clampPrintWindow,
  defaultPrintWindow,
  parsePrintWindow,
  readPrintWindow,
  writePrintWindow,
  type PrintWindowBox,
} from './printWindow';

function box(): PrintWindowBox {
  return { x: 40, y: 30, width: 1200, height: 800, maximized: false };
}

describe('print window geometry', () => {
  it('opens large and centred on the viewport', () => {
    const value = defaultPrintWindow(1920, 1080);
    expect(value.width).toBe(1800);
    expect(value.height).toBe(1016);
    expect(value.x).toBe(60);
    expect(value.y).toBe(32);
  });

  it('keeps a restored window on screen', () => {
    const clamped = clampPrintWindow({ ...box(), x: -200, y: 5000 }, 1280, 720);
    expect(clamped.x).toBe(0);
    expect(clamped.y).toBe(8);
    expect(clamped.width).toBeLessThanOrEqual(1264);
    expect(clamped.height).toBeLessThanOrEqual(704);
  });

  it('round-trips the saved box', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    writePrintWindow({ ...box(), maximized: true }, storage);
    expect(store.has(PRINT_WINDOW_KEY)).toBe(true);
    expect(readPrintWindow(storage)).toEqual({ ...box(), maximized: true });
    expect(parsePrintWindow('{')).toBeNull();
    expect(parsePrintWindow(JSON.stringify({ ...box(), width: 10 }))).toBeNull();
  });
});
