import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function EllipseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <ellipse cx="8" cy="8" rx="6.2" ry="3.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="1.8" cy="8" r="1.2" fill="currentColor" />
      <circle cx="14.2" cy="8" r="1.2" fill="currentColor" />
      <circle cx="8" cy="4.4" r="1.1" fill="currentColor" />
    </svg>
  );
}

registerSketchTool({
  id: 'ellipse',
  label: 'Ellipse',
  shortcut: 'P',
  section: 'Draw',
  family: 'sketch',
  icon: <EllipseIcon />,
  start: () => useSketchStore.getState().startEllipse(),
});
