import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function ArcIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M 2.5 12.5 A 7 7 0 0 1 12.5 2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="2.5" cy="12.5" r="1.3" fill="currentColor" />
      <circle cx="12.5" cy="2.5" r="1.3" fill="currentColor" />
      <circle cx="9" cy="5" r="1.1" fill="currentColor" />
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
