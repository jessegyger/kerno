import { sketchPointerDown, sketchPointerMove, sketchPointerUp } from './drawGesture';
import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function PointIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 2.2 V5.1 M8 10.9 V13.8 M2.2 8 H5.1 M10.9 8 H13.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <circle cx="8" cy="8" r="2.1" fill="currentColor" />
    </svg>
  );
}

registerSketchTool({
  id: 'point',
  label: 'Point',
  section: 'Draw',
  family: 'sketch',
  icon: <PointIcon />,
  start: () => useSketchStore.getState().startPoint(),
  gesture: {
    claimPointerDown: sketchPointerDown,
    claimPointerMove: sketchPointerMove,
    pointerUp: sketchPointerUp,
  },
});
