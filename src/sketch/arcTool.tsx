import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function ArcIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M 2.5 12 A 6 6 0 0 1 13.5 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
      <circle cx="2.5" cy="12" r="1.45" fill="currentColor" />
      <circle cx="8" cy="6.2" r="1.45" fill="currentColor" />
      <circle cx="13.5" cy="12" r="1.45" fill="currentColor" />
    </svg>
  );
}

registerSketchTool({
  id: 'arc',
  label: 'Arc',
  section: 'Draw',
  family: 'sketch',
  icon: <ArcIcon />,
  start: () => useSketchStore.getState().startArc(),
});
