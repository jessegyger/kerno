import { describe, expect, it, vi } from 'vitest';
import {
  applySpaceMouseFrame,
  createZeroAxes,
  hasActiveSpaceMouseMotion,
  isSpaceMouseDevice,
  normalizeSpaceMouseAxis,
  parseSpaceMouseReport,
  VENDOR_3DCONNEXION,
  VENDOR_LOGITECH,
} from './spaceMouse';

function makeInt16View(values: number[]): DataView {
  const buf = new ArrayBuffer(values.length * 2);
  const view = new DataView(buf);
  values.forEach((v, i) => view.setInt16(i * 2, v, true));
  return view;
}

describe('SpaceMouse WebHID support', () => {
  it('identifies modern 3Dconnexion and legacy Logitech multi-axis devices', () => {
    expect(isSpaceMouseDevice({ vendorId: VENDOR_3DCONNEXION })).toBe(true);
    expect(
      isSpaceMouseDevice({
        vendorId: VENDOR_LOGITECH,
        collections: [{ usagePage: 1, usage: 8 }],
      }),
    ).toBe(true);
    expect(
      isSpaceMouseDevice({
        vendorId: VENDOR_LOGITECH,
        collections: [{ usagePage: 1, usage: 2 }], // regular mouse
      }),
    ).toBe(false);
    expect(isSpaceMouseDevice({ vendorId: 0x1234 })).toBe(false);
  });

  it('parses split 6-byte reports (Report 1 translation, Report 2 rotation) and button Report 3', () => {
    const t = parseSpaceMouseReport(1, makeInt16View([120, -250, 45]));
    expect(t).toEqual({ translation: [120, -250, 45] });

    const r = parseSpaceMouseReport(2, makeInt16View([-80, 35, 300]));
    expect(r).toEqual({ rotation: [-80, 35, 300] });

    const bBuf = new ArrayBuffer(2);
    new DataView(bBuf).setUint16(0, 0x0003, true);
    expect(parseSpaceMouseReport(3, new DataView(bBuf))).toEqual({ buttons: 3 });
  });

  it('parses combined 12-byte Report 1 from Wireless / Universal Receiver devices', () => {
    const combined = parseSpaceMouseReport(1, makeInt16View([10, -20, 30, 40, -50, 60]));
    expect(combined).toEqual({
      translation: [10, -20, 30],
      rotation: [40, -50, 60],
    });
  });

  it('applies deadzone and response curve cleanly', () => {
    expect(normalizeSpaceMouseAxis(0)).toBe(0);
    expect(normalizeSpaceMouseAxis(8)).toBe(0);
    expect(normalizeSpaceMouseAxis(-7)).toBe(0);
    expect(normalizeSpaceMouseAxis(350)).toBeCloseTo(1, 6);
    expect(normalizeSpaceMouseAxis(-350)).toBeCloseTo(-1, 6);
    expect(normalizeSpaceMouseAxis(180)).toBeGreaterThan(0);
    expect(normalizeSpaceMouseAxis(180)).toBeLessThan(0.5); // gentle curve near center
  });

  it('drives pan, zoom, orbit, and skips roll in Constrained Orbit mode', () => {
    const controller = {
      orbit: vi.fn(),
      pan: vi.fn(),
      zoomByScaleAt: vi.fn(),
      roll: vi.fn(),
    };
    const zero = createZeroAxes();
    expect(hasActiveSpaceMouseMotion(zero)).toBe(false);
    expect(
      applySpaceMouseFrame(
        controller,
        zero,
        1 / 60,
        { width: 1200, height: 800 },
        { orbitMode: 'free', reverseZoom: false, spaceMouseSpeed: 1, spaceMouseInvert: false },
      ),
    ).toBe(false);

    const active = { tx: 200, ty: -150, tz: 100, rx: 120, ry: 180, rz: -220 };
    expect(hasActiveSpaceMouseMotion(active)).toBe(true);

    // Free Orbit: roll is applied
    expect(
      applySpaceMouseFrame(
        controller,
        active,
        1 / 60,
        { width: 1200, height: 800 },
        { orbitMode: 'free', reverseZoom: false, spaceMouseSpeed: 1, spaceMouseInvert: false },
      ),
    ).toBe(true);
    expect(controller.pan).toHaveBeenCalledTimes(1);
    expect(controller.zoomByScaleAt).toHaveBeenCalledTimes(1);
    expect(controller.orbit).toHaveBeenCalledTimes(1);
    expect(controller.roll).toHaveBeenCalledTimes(1);

    // Constrained Orbit: roll is skipped to keep Z-up level
    controller.roll.mockClear();
    applySpaceMouseFrame(
      controller,
      active,
      1 / 60,
      { width: 1200, height: 800 },
      { orbitMode: 'constrained', reverseZoom: false, spaceMouseSpeed: 1, spaceMouseInvert: false },
    );
    expect(controller.roll).not.toHaveBeenCalled();
  });
});
