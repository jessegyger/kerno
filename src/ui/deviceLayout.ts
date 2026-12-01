/**
 * Accurate Desktop vs Tablet vs Phone detection.
 * Covers Android tablets (including Samsung Galaxy Tab with S Pen active),
 * iPads (including iPadOS "Request Desktop Website" UA spoofing), and phones
 * in both portrait and landscape, while leaving PCs, MacBooks, and Windows
 * touchscreen laptops on 'desktop'.
 */
import { useEffect, useState } from 'react';

export type DeviceKind = 'desktop' | 'tablet' | 'phone';

export interface DeviceEnv {
  innerWidth: number;
  innerHeight: number;
  maxTouchPoints: number;
  coarsePrimary: boolean;
  anyCoarse: boolean;
  userAgent: string;
  platform: string;
}

export function detectDeviceKind(env?: Partial<DeviceEnv>): DeviceKind {
  const innerWidth =
    env?.innerWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const innerHeight =
    env?.innerHeight ?? (typeof window !== 'undefined' ? window.innerHeight : 800);
  const maxTouchPoints =
    env?.maxTouchPoints ?? (typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0);
  const userAgent =
    env?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent ?? '' : '');
  const platform =
    env?.platform ?? (typeof navigator !== 'undefined' ? navigator.platform ?? '' : '');

  const matchQ = (q: string): boolean => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia(q).matches;
  };
  const coarsePrimary = env?.coarsePrimary ?? matchQ('(pointer: coarse)');
  const anyCoarse = env?.anyCoarse ?? matchQ('(any-pointer: coarse)');

  const isMobileOrTabletUa =
    /Android|iPad|iPhone|iPod|Mobile|Tablet/i.test(userAgent) ||
    (/Macintosh/i.test(platform) && maxTouchPoints > 1);

  const isTouchFirstDevice =
    maxTouchPoints > 0 && (coarsePrimary || (anyCoarse && isMobileOrTabletUa));

  if (!isTouchFirstDevice) return 'desktop';
  const minSide = Math.min(innerWidth, innerHeight);
  return minSide < 600 ? 'phone' : 'tablet';
}

export function useDeviceKind(): DeviceKind {
  const [kind, setKind] = useState<DeviceKind>(() => detectDeviceKind());

  useEffect(() => {
    const update = () => {
      const next = detectDeviceKind();
      setKind((cur) => (cur === next ? cur : next));
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    const mqCoarse = window.matchMedia?.('(pointer: coarse)');
    const mqAnyCoarse = window.matchMedia?.('(any-pointer: coarse)');
    mqCoarse?.addEventListener?.('change', update);
    mqAnyCoarse?.addEventListener?.('change', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      mqCoarse?.removeEventListener?.('change', update);
      mqAnyCoarse?.removeEventListener?.('change', update);
    };
  }, []);

  return kind;
}
