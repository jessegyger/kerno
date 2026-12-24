/**
 * Precision crosshair overlay and Shift-lock lifecycle manager for mobile/tablet.
 *
 * - Renders a crisp, minimal `+` crosshair (no surrounding circle) offset up-and-left
 *   from the fingertip while Shift is held and one finger is aiming.
 * - Auto-releases momentary Shift on window blur/hide.
 * - Auto-unlocks pen-locked Shift when Escape is pressed, a document command executes,
 *   or an active tool session completes.
 */
import { useEffect } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { useToolCoordinator } from '../session/toolCoordinator';
import { useSketchStore } from '../sketch/store';
import { useTouchShiftStore } from './touchShiftStore';
import { Z_MENU } from './windowFocus';

export function TouchShiftButton() {
  const crosshair = useTouchShiftStore((s) => s.crosshair);

  useEffect(() => {
    const releaseHeld = () => {
      if (useTouchShiftStore.getState().held) {
        useTouchShiftStore.getState().setHeld(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const s = useTouchShiftStore.getState();
        if (s.locked) s.unlock();
        if (s.held) s.setHeld(false);
      }
    };
    const onVisibility = () => {
      if (document.hidden) releaseHeld();
    };
    window.addEventListener('blur', releaseHeld);
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('visibilitychange', onVisibility);

    // Auto-unlock Shift-lock when an active tool finishes or closes.
    const unsubTool = useToolCoordinator.subscribe((state, prev) => {
      if (prev.activeToolId && !state.activeToolId) {
        useTouchShiftStore.getState().unlock();
      }
    });

    // Auto-unlock Shift-lock when a document command completes (e.g. constraint, delete, fillet commit),
    // except while actively drawing in a sketch tool so chained line/shape segments stay locked.
    const unsubDoc = useDocumentStore.subscribe((state, prev) => {
      if (state.undoStack.length !== prev.undoStack.length) {
        if (useSketchStore.getState().mode === 'draw') return;
        useTouchShiftStore.getState().unlock();
      }
    });

    return () => {
      window.removeEventListener('blur', releaseHeld);
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubTool();
      unsubDoc();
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
          {/* Crisp bright hairlines (turns emerald when magnetically locked to a snap point) */}
          <line x1="-14" y1="0" x2="-3" y2="0" stroke={crosshair.snapped ? '#22c55e' : '#38bdf8'} strokeWidth="1.2" strokeLinecap="round" />
          <line x1="3" y1="0" x2="14" y2="0" stroke={crosshair.snapped ? '#22c55e' : '#38bdf8'} strokeWidth="1.2" strokeLinecap="round" />
          <line x1="0" y1="-14" x2="0" y2="-3" stroke={crosshair.snapped ? '#22c55e' : '#38bdf8'} strokeWidth="1.2" strokeLinecap="round" />
          <line x1="0" y1="3" x2="0" y2="14" stroke={crosshair.snapped ? '#22c55e' : '#38bdf8'} strokeWidth="1.2" strokeLinecap="round" />
          {/* Tiny pinpoint center dot */}
          <circle r="1.4" fill="#ffffff" stroke="rgba(0,0,0,0.75)" strokeWidth="0.7" />
        </g>
      </svg>
    </div>
  );
}
