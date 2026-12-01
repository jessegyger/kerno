import { describe, expect, it } from 'vitest';
import { detectDeviceKind } from './deviceLayout';

describe('detectDeviceKind', () => {
  it('classifies MacBook and Windows desktops as desktop', () => {
    expect(
      detectDeviceKind({
        innerWidth: 1440,
        innerHeight: 900,
        maxTouchPoints: 0,
        coarsePrimary: false,
        anyCoarse: false,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        platform: 'MacIntel',
      }),
    ).toBe('desktop');

    // Windows touchscreen laptop still has fine primary pointer
    expect(
      detectDeviceKind({
        innerWidth: 1366,
        innerHeight: 768,
        maxTouchPoints: 10,
        coarsePrimary: false,
        anyCoarse: true,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        platform: 'Win32',
      }),
    ).toBe('desktop');
  });

  it('classifies Samsung tablet (including with active S Pen) and iPad as tablet', () => {
    // S Pen hover can keep fine primary while anyCoarse + Android touchpoints remain true
    expect(
      detectDeviceKind({
        innerWidth: 1205,
        innerHeight: 753,
        maxTouchPoints: 10,
        coarsePrimary: false,
        anyCoarse: true,
        userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-X910)',
        platform: 'Linux armv8l',
      }),
    ).toBe('tablet');

    // iPadOS spoofing Macintosh UA
    expect(
      detectDeviceKind({
        innerWidth: 1024,
        innerHeight: 768,
        maxTouchPoints: 5,
        coarsePrimary: true,
        anyCoarse: true,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        platform: 'MacIntel',
      }),
    ).toBe('tablet');
  });

  it('classifies phones in both portrait and landscape as phone', () => {
    expect(
      detectDeviceKind({
        innerWidth: 412,
        innerHeight: 915,
        maxTouchPoints: 5,
        coarsePrimary: true,
        anyCoarse: true,
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7)',
        platform: 'Linux armv8l',
      }),
    ).toBe('phone');

    expect(
      detectDeviceKind({
        innerWidth: 850,
        innerHeight: 390,
        maxTouchPoints: 5,
        coarsePrimary: true,
        anyCoarse: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
        platform: 'iPhone',
      }),
    ).toBe('phone');
  });
});
