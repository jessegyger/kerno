/**
 * Floating left-edge Shift button and precision aim crosshair for mobile/tablet use.
 *
 * Hold Shift with one thumb to:
 * - Aim with one finger: shows a precision crosshair above your fingertip with live hover/snap
 *   previews without clicking, then selects / places the point when you lift your finger.
 * - Orbit with two fingers: turns a two-finger drag into smooth camera orbit.
 *
 * Device-local setting (`touchShift`): 'auto' shows on phone/tablet only (never on PC),
 * 'on' forces it visible, 'off' hides it permanently on this device.
 */
import { useEffect, useRef } from 'react';
import { ArrowBigUp } from 'lucide-react';
import { usePrintStore } from '../print/printStore';
import { useAssetStore } from '../session/assetStore';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { useDeviceKind } from './deviceLayout';
import { useSettingsStore } from './settingsStore';
import { useToolbarStore } from './toolbarStore';
import { useTouchShiftStore } from './touchShiftStore';
import { cssVar } from './theme';
import { Z_MENU, Z_SURFACE_BASE } from './windowFocus';

export function TouchShiftButton() {
  const touchShift = useSettingsStore((s) => s.touchShift);
  const settingsOpen = useSettingsStore((s) => s.open);
  const assetsOpen = useAssetStore((s) => s.open);
  const fusionLibraryOpen = useFusionLibraryStore((s) => s.open);
  const printActive = usePrintStore((s) => s.active);
  const buttonSize = useToolbarStore((s) => s.buttonSize);
  const device = useDeviceKind();

  const held = useTouchShiftStore((s) => s.held);
  const crosshair = useTouchShiftStore((s) => s.crosshair);
  const setHeld = useTouchShiftStore((s) => s.setHeld);

  const activePointerIdRef = useRef<number | null>(null);

  const visible =
    (touchShift === 'on' || (touchShift === 'auto' && device !== 'desktop')) &&
    !settingsOpen &&
    !assetsOpen &&
    !fusionLibraryOpen &&
    !printActive;

  // Release Shift automatically if the button hides or the tab loses focus.
  useEffect(() => {
    if (!visible && held) {
      activePointerIdRef.current = null;
      setHeld(false);
    }
  }, [visible, held, setHeld]);

  useEffect(() => {
    const release = () => {
      if (activePointerIdRef.current !== null || useTouchShiftStore.getState().held) {
        activePointerIdRef.current = null;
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

  if (!visible) return null;

  const btnW = Math.max(40, Math.min(54, Math.round(buttonSize * 1.15)));
  const btnH = Math.max(48, Math.min(64, Math.round(buttonSize * 1.38)));

  return (
    <>
      <button
        type="button"
        aria-label="Hold Shift for precision aim and two-finger orbit"
        aria-pressed={held}
        title="Hold Shift: 1 finger aims crosshair (lift to click), 2 fingers orbit"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
          activePointerIdRef.current = e.pointerId;
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore synthetic event capture errors
          }
          setHeld(true);
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          if (activePointerIdRef.current === e.pointerId || activePointerIdRef.current === null) {
            activePointerIdRef.current = null;
            try {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              // ignore
            }
            setHeld(false);
          }
        }}
        onPointerCancel={(e) => {
          e.stopPropagation();
          if (activePointerIdRef.current === e.pointerId || activePointerIdRef.current === null) {
            activePointerIdRef.current = null;
            setHeld(false);
          }
        }}
        onLostPointerCapture={() => {
          if (activePointerIdRef.current !== null) {
            activePointerIdRef.current = null;
            setHeld(false);
          }
        }}
        style={{
          position: 'fixed',
          left: 10,
          top: '55%',
          transform: 'translateY(-50%)',
          zIndex: Z_SURFACE_BASE - 6,
          width: btnW,
          height: btnH,
          borderRadius: 12,
          border: held
            ? `1.5px solid ${cssVar('accent')}`
            : `1px solid ${cssVar('border-strong')}`,
          background: held
            ? `color-mix(in srgb, ${cssVar('accent')} 26%, ${cssVar('surface')})`
            : `color-mix(in srgb, ${cssVar('surface')} 86%, transparent)`,
          color: held ? cssVar('accent') : cssVar('text'),
          boxShadow: held
            ? `0 0 0 3px color-mix(in srgb, ${cssVar('accent')} 28%, transparent), ${cssVar('shadow-md')}`
            : cssVar('shadow-md'),
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 2,
          padding: 0,
          cursor: 'pointer',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
          transition: 'background 0.1s ease, border-color 0.1s ease, box-shadow 0.1s ease',
        }}
      >
        <ArrowBigUp size={20} strokeWidth={2} fill={held ? 'currentColor' : 'none'} />
        <span
          style={{
            fontSize: 8.5,
            fontWeight: 700,
            letterSpacing: '0.06em',
            lineHeight: 1,
            opacity: held ? 1 : 0.8,
          }}
        >
          SHIFT
        </span>
      </button>

      {crosshair ? (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            inset: 0,
            pointerEvents: 'none',
            zIndex: Z_MENU + 20,
          }}
        >
          {/* Subtle tether line from fingertip up to the crosshair center */}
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
              {/* Outer shadow halo for contrast on both light and dark faces */}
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
              {/* Crisp hairline ticks */}
              <line x1="-20" y1="0" x2="-6" y2="0" stroke="rgba(0,0,0,0.65)" strokeWidth="2.4" />
              <line x1="6" y1="0" x2="20" y2="0" stroke="rgba(0,0,0,0.65)" strokeWidth="2.4" />
              <line x1="0" y1="-20" x2="0" y2="-6" stroke="rgba(0,0,0,0.65)" strokeWidth="2.4" />
              <line x1="0" y1="6" x2="0" y2="20" stroke="rgba(0,0,0,0.65)" strokeWidth="2.4" />
              <line x1="-20" y1="0" x2="-6" y2="0" stroke="#38bdf8" strokeWidth="1.25" />
              <line x1="6" y1="0" x2="20" y2="0" stroke="#38bdf8" strokeWidth="1.25" />
              <line x1="0" y1="-20" x2="0" y2="-6" stroke="#38bdf8" strokeWidth="1.25" />
              <line x1="0" y1="6" x2="0" y2="20" stroke="#38bdf8" strokeWidth="1.25" />
              {/* Pinpoint center dot */}
              <circle r="2.1" fill="#ffffff" stroke="rgba(0,0,0,0.75)" strokeWidth="0.9" />
            </g>
          </svg>
        </div>
      ) : null}
    </>
  );
}
