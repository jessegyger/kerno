import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function PolygonIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <polygon
        points="8,2.1 13.1,5.05 13.1,10.95 8,13.9 2.9,10.95 2.9,5.05"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="1.25" fill="currentColor" />
    </svg>
  );
}

registerSketchTool({
  id: 'polygon',
  label: 'Polygon',
  section: 'Draw',
  family: 'sketch',
  icon: <PolygonIcon />,
  start: () => useSketchStore.getState().startPolygon(),
});
