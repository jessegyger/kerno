import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function CircleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" />
    </svg>
  );
}

registerSketchTool({
  id: 'circle',
  label: 'Circle',
  shortcut: 'C',
  section: 'Draw',
  family: 'sketch',
  icon: <CircleIcon />,
  start: () => useSketchStore.getState().startCircle(),
});
