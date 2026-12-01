import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function RectangleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.2" y="4.2" width="11.6" height="7.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="2.2" cy="4.2" r="1.35" fill="currentColor" />
      <circle cx="13.8" cy="11.8" r="1.35" fill="currentColor" />
    </svg>
  );
}

registerSketchTool({
  id: 'rectangle',
  label: 'Rectangle',
  shortcut: 'R',
  section: 'Draw',
  family: 'sketch',
  icon: <RectangleIcon />,
  start: () => useSketchStore.getState().startRectangle(),
});
