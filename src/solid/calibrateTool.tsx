import { registerSketchTool } from '../sketch/registry';
import { calibrateGesture } from './calibrateGesture';
import { useCalibrateStore } from './calibrateSession';

function CalibrateIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Horizontal caliper line between two anchor ticks */}
      <path
        d="M2.5 5v6M13.5 5v6M2.5 8h11"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
      <circle cx="2.5" cy="8" r="1.5" fill="currentColor" />
      <circle cx="13.5" cy="8" r="1.5" fill="currentColor" />
    </svg>
  );
}

registerSketchTool({
  id: 'calibrate',
  label: 'Calibrate',
  section: 'Solid',
  family: 'solid',
  icon: <CalibrateIcon />,
  start: () => useCalibrateStore.getState().open(),
  gesture: calibrateGesture,
  dismissOrder: 155,
  dismiss: () => {
    const store = useCalibrateStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
