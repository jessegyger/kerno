import { describe, expect, it } from 'vitest';
import { clampPrintWindow, defaultPrintWindow, printDialogLayoutMode } from './printWindow';

describe('printDialogLayoutMode', () => {
  it('uses viewport-first phone layout under 700px', () => {
    expect(printDialogLayoutMode(360)).toBe('phone');
    expect(printDialogLayoutMode(412)).toBe('phone');
    expect(printDialogLayoutMode(699)).toBe('phone');
  });

  it('uses single-drawer tablet layout between 700px and 1079px', () => {
    expect(printDialogLayoutMode(700)).toBe('tablet');
    expect(printDialogLayoutMode(820)).toBe('tablet');
    expect(printDialogLayoutMode(1024)).toBe('tablet');
    expect(printDialogLayoutMode(1079)).toBe('tablet');
  });

  it('keeps the full 3-column desktop layout at 1080px and wider', () => {
    expect(printDialogLayoutMode(1080)).toBe('desktop');
    expect(printDialogLayoutMode(1440)).toBe('desktop');
  });

  it('clamps floating window boxes inside the viewport', () => {
    const def = defaultPrintWindow(1280, 800);
    expect(def.width).toBeGreaterThanOrEqual(640);
    expect(def.height).toBeGreaterThanOrEqual(420);
    const clamped = clampPrintWindow({ x: 900, y: 700, width: 1200, height: 800, maximized: false }, 800, 600);
    expect(clamped.width).toBeLessThanOrEqual(784);
    expect(clamped.height).toBeLessThanOrEqual(584);
    expect(clamped.x).toBeGreaterThanOrEqual(0);
    expect(clamped.y).toBeGreaterThanOrEqual(0);
  });
});
