import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import './splitBody';
import { splitBodyGesture } from './splitBodyGesture';
import { useSplitBodyStore } from './splitBodySession';

function SplitBodyIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Upper split half */}
      <path
        d="M3.2 5.2 8 2.6 12.8 5.2 8 7.8Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path
        d="M3.2 5.2v2.1L8 9.9l4.8-2.6V5.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      {/* Splitting plane line */}
      <path
        d="M1.8 9.2 8 12.5 14.2 9.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeDasharray="1.8 1.4"
        strokeLinecap="round"
      />
      {/* Lower split half */}
      <path
        d="M3.2 10.6v1.6L8 14.8l4.8-2.6v-1.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path d="M8 7.8v2.1M8 12.3v2.5" fill="none" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
}

registerSketchTool({
  id: 'splitBody',
  label: 'Split Body',
  section: 'Solid',
  family: 'solid',
  icon: <SplitBodyIcon />,
  start: () => useSplitBodyStore.getState().open(),
  featureType: 'solid.splitBody',
  edit: (feature) => useSplitBodyStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: splitBodyGesture,
  enterOrder: 170,
  tabOrder: 30,
  dismissOrder: 110,
  enter: () => {
    const store = useSplitBodyStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  tab: () => {
    const store = useSplitBodyStore.getState();
    if (!store.active) return false;
    store.setPick(store.pick === 'bodies' ? 'tool' : 'bodies');
    return true;
  },
  dismiss: () => {
    const store = useSplitBodyStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
