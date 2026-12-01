import { sketchPointerDown, sketchPointerMove } from './drawGesture';
import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function TrimIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="4" cy="12" r="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="12" cy="12" r="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.4 10.6 12.5 2.8M10.6 10.6 3.5 2.8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

registerSketchTool({
  id: 'trim',
  label: 'Trim',
  shortcut: 'T',
  section: 'Draw',
  family: 'sketch',
  icon: <TrimIcon />,
  start: () => useSketchStore.getState().startTrim(),
  gesture: {
    claimPointerDown: sketchPointerDown,
    claimPointerMove: sketchPointerMove,
  },
});
