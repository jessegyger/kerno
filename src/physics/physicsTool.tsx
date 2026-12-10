import { registerSketchTool } from '../sketch/registry';
import { physicsGesture } from './physicsGesture';
import { usePhysicsStore } from './physicsSession';

function PhysicsIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Falling/swinging body */}
      <circle
        cx="8"
        cy="6.5"
        r="3.1"
        fill="currentColor"
        fillOpacity="0.2"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      {/* Motion arc */}
      <path
        d="M3.1 4.2A5.8 5.8 0 0 1 12.9 4.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeOpacity="0.6"
      />
      {/* Gravity arrow + floor */}
      <path
        d="M8 9.8v2.7m-1.5-1.2L8 12.8l1.5-1.5M2.5 14h11"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'physics',
  label: 'Simulate',
  section: 'Construction',
  family: 'solid',
  icon: <PhysicsIcon />,
  start: () => usePhysicsStore.getState().open(),
  gesture: physicsGesture,
  enterOrder: 210,
  dismissOrder: 145,
  enter: () => {
    const store = usePhysicsStore.getState();
    if (!store.active) return false;
    if (store.mode === 'weld') {
      if (store.weldDraftIds.length >= 2) store.commitWeld();
      return true;
    }
    store.toggleRunning();
    return true;
  },
  dismiss: () => {
    const store = usePhysicsStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
