import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { sweepGesture } from './sweepGesture';
import { useSweepStore } from './sweepSession';
import './sweep';

function SweepIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3 13 C3 8 6 4 13 3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
      <rect
        x="1.8"
        y="10.8"
        width="3.6"
        height="3.2"
        rx="0.6"
        fill="currentColor"
        fillOpacity="0.25"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <rect
        x="10.8"
        y="1.6"
        width="3.4"
        height="3.0"
        rx="0.6"
        fill="currentColor"
        fillOpacity="0.25"
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'sweep',
  label: 'Sweep',
  section: 'Create',
  family: 'solid',
  icon: <SweepIcon />,
  start: () => useSweepStore.getState().open(),
  featureType: 'solid.sweep',
  edit: (feature) => useSweepStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: sweepGesture,
  enterOrder: 147,
  dismissOrder: 87,
  enter: () => {
    const store = useSweepStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useSweepStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
