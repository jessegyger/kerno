import { sketchPointerDown, sketchPointerMove } from './drawGesture';
import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function ExtendIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M12.5 2.5v11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M2.5 8h7.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M7.5 5.5 10.5 8 7.5 10.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

registerSketchTool({
  id: 'extend',
  label: 'Extend',
  section: 'Draw',
  family: 'sketch',
  icon: <ExtendIcon />,
  start: () => useSketchStore.getState().startExtend(),
  gesture: {
    claimPointerDown: sketchPointerDown,
    claimPointerMove: sketchPointerMove,
  },
});
