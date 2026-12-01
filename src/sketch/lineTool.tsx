import { sketchPointerDown, sketchPointerMove, sketchPointerUp } from './drawGesture';
import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function LineIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 12.5 12.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="3.2" cy="12.8" r="1.5" fill="currentColor" />
      <circle cx="12.8" cy="3.2" r="1.5" fill="currentColor" />
    </svg>
  );
}

registerSketchTool({
  id: 'line',
  label: 'Line',
  shortcut: 'L',
  section: 'Draw',
  family: 'sketch',
  icon: <LineIcon />,
  start: () => useSketchStore.getState().startLine(),
  // Plane picking and drawing. Draw claims run before a solid tool's arrow.
  gesture: {
    claimPointerDown: sketchPointerDown,
    claimPointerMove: sketchPointerMove,
    pointerUp: sketchPointerUp,
  },
});
