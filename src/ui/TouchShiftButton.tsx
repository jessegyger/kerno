/**
 * Precision crosshair overlay for mobile/tablet Shift-aim mode.
 *
 * The Shift button itself lives in the unified toolbar system (`TouchKeysBar` / `SketchToolbar`)
 * so users can drag it onto any toolbar or pop it out into its own toolbar. This component only
 * renders the floating crosshair SVG while Shift is held and one finger is aiming, and releases
 * Shift safely if the window loses focus.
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
        <line
          x1={crosshair.fingerX}
          y1={crosshair.fingerY - 12}
          x2={crosshair.x}
          y2={crosshair.y + 15}
          stroke="rgba(56, 189, 248, 0.45)"
          strokeWidth="1.25"
          strokeDasharray="3 3"
        />
        <g transform={`translate(${crosshair.x}, ${crosshair.y})`}>
          <circle
            r="14"
            fill="rgba(15, 23, 42, 0.18)"
            stroke="rgba(0, 0, 0, 0.55)"
            strokeWidth="2.5"
          />
          <circle
            r="14"
            fill="none"
            stroke="#38bdf8"
            strokeWidth="1.4"
          />
          <line x1="-20" y1="0" x2="-6" y2="0" stroke="rgba(0,0,0,0.65)" strokeWidth="2.4" />
          <line x1="6" y1="0" x2="20" y2="0" stroke="rgba(0,0,0,0.65)" strokeWidth="2.4" />
          <line x1="0" y1="-20" x2="0" y2="-6" stroke="rgba(0,0,0,0.65)" strokeWidth="2.4" />
          <line x1="0" y1="6" x2="0" y2="20" stroke="rgba(0,0,0,0.65)" strokeWidth="2.4" />
          <line x1="-20" y1="0" x2="-6" y2="0" stroke="#38bdf8" strokeWidth="1.25" />
          <line x1="6" y1="0" x2="20" y2="0" stroke="#38bdf8" strokeWidth="1.25" />
          <line x1="0" y1="-20" x2="0" y2="-6" stroke="#38bdf8" strokeWidth="1.25" />
          <line x1="0" y1="6" x2="0" y2="20" stroke="#38bdf8" strokeWidth="1.25" />
          <circle r="2.1" fill="#ffffff" stroke="rgba(0,0,0,0.75)" strokeWidth="0.9" />
        </g>
      </svg>
    </div>
  );
}
