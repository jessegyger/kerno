/**
 * Precision crosshair overlay for mobile/tablet Shift-aim mode.
 *
 * Renders a crisp, minimal `+` crosshair (no surrounding circle) offset up-and-left
 * from the fingertip while Shift is held and one finger is aiming.
 */
import { useEffect } from 'react';
import { useTouchShiftStore } from './touchShiftStore';
import { Z_MENU } from './windowFocus';

export function TouchShiftButton() {
  const crosshair = useTouchShiftStore((s) => s.crosshair);

  useEffect(() => {
    const release = () => {
      if (useTouchShiftStore.getState().held) {
        useTouchShiftStore.getState().setHeld(false);
      }
    };
    window.addEventListener('blur', release);
    const onVisibility = () => {
      if (document.hidden) release();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  if (!crosshair) return null;

  return (
    <div
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        pointerEvents: 'none',
        zIndex: Z_MENU + 20,
      }}
    >
      <svg
        width="100%"
        height="100%"
        style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
      >
        <g transform={`translate(${crosshair.x}, ${crosshair.y})`}>
          {/* Dark contrast backing so the hairlines stay crisp on both light and dark faces */}
          <line x1="-14" y1="0" x2="-3" y2="0" stroke="rgba(0,0,0,0.75)" strokeWidth="2.4" strokeLinecap="round" />
          <line x1="3" y1="0" x2="14" y2="0" stroke="rgba(0,0,0,0.75)" strokeWidth="2.4" strokeLinecap="round" />
          <line x1="0" y1="-14" x2="0" y2="-3" stroke="rgba(0,0,0,0.75)" strokeWidth="2.4" strokeLinecap="round" />
          <line x1="0" y1="3" x2="0" y2="14" stroke="rgba(0,0,0,0.75)" strokeWidth="2.4" strokeLinecap="round" />
          {/* Crisp bright hairlines */}
          <line x1="-14" y1="0" x2="-3" y2="0" stroke="#38bdf8" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="3" y1="0" x2="14" y2="0" stroke="#38bdf8" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="0" y1="-14" x2="0" y2="-3" stroke="#38bdf8" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="0" y1="3" x2="0" y2="14" stroke="#38bdf8" strokeWidth="1.2" strokeLinecap="round" />
          {/* Tiny pinpoint center dot */}
          <circle r="1.4" fill="#ffffff" stroke="rgba(0,0,0,0.75)" strokeWidth="0.7" />
        </g>
      </svg>
    </div>
  );
}
