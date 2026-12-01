import { registerSketchTool } from '../sketch/registry';
import { measureGesture } from './measureGesture';
import { useMeasureStore } from './measureSession';

function MeasureIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Diagonal ruler body */}
      <path
        d="M3.2 10.6 10.6 3.2l2.2 2.2-7.4 7.4Z"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      {/* Tick marks */}
      <path
        d="M5.4 8.4 6.5 9.5M7.2 6.6 8.3 7.7M9 4.8 10.1 5.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'measure',
  label: 'Measure',
  section: 'Construction',
  family: 'solid',
  shortcut: 'I',
  icon: <MeasureIcon />,
  start: () => useMeasureStore.getState().open(),
  gesture: measureGesture,
  dismissOrder: 160,
  dismiss: () => {
    const store = useMeasureStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
