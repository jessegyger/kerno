import { describe, expect, it } from 'vitest';
import { clampPrintWindow, defaultPrintWindow, printDialogLayoutMode } from './printWindow';

describe('printDialogLayoutMode', () => {
  it('uses viewport-first phone layout under 700px', () => {
    expect(printDialogLayoutMode(360, 800)).toBe('phone');
    expect(printDialogLayoutMode(412, 915)).toBe('phone');
    expect(printDialogLayoutMode(699, 1000)).toBe('phone');
  });

  it('uses static bottom-dock tablet-portrait layout when tall between 700px and 1079px', () => {
    expect(printDialogLayoutMode(700, 1100)).toBe('tablet-portrait');
    expect(printDialogLayoutMode(800, 1280)).toBe('tablet-portrait');
    expect(printDialogLayoutMode(1024, 1366)).toBe('tablet-portrait');
  });

  it('uses side-drawer tablet-landscape layout when wide between 700px and 1079px', () => {
    expect(printDialogLayoutMode(700)).toBe('tablet-landscape');
    expect(printDialogLayoutMode(820, 620)).toBe('tablet-landscape');
    expect(printDialogLayoutMode(1024, 768)).toBe('tablet-landscape');
    expect(printDialogLayoutMode(1079, 800)).toBe('tablet-landscape');
  });

  it('keeps the full 3-column desktop layout at 1080px and wider', () => {
    expect(printDialogLayoutMode(1080, 1400)).toBe('desktop');
    expect(printDialogLayoutMode(1440, 900)).toBe('desktop');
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
