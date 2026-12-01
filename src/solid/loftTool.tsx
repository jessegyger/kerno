import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { loftGesture } from './loftGesture';
import { useLoftStore } from './loftSession';

function LoftIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.2" y="10.6" width="11.6" height="3.2" rx="0.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <ellipse cx="8" cy="3.4" rx="2.6" ry="1.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M2.2 10.6 C3.2 7.4 5 5.2 5.4 3.4 M13.8 10.6 C12.8 7.4 11 5.2 10.6 3.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'loft',
  label: 'Loft',
  section: 'Solid',
  family: 'solid',
  icon: <LoftIcon />,
  start: () => useLoftStore.getState().open(),
  featureType: 'solid.loft',
  edit: (feature) => useLoftStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: loftGesture,
  enterOrder: 110,
  dismissOrder: 50,
  enter: () => {
    const store = useLoftStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useLoftStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
