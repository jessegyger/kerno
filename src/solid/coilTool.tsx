import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { coilGesture } from './coilGesture';
import { useCoilStore } from './coilSession';

function CoilIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.2 4.2 C3.2 2.9 12.8 2.9 12.8 4.2 C12.8 5.6 3.2 5.9 3.2 7.3 C3.2 8.7 12.8 9.0 12.8 10.4 C12.8 11.8 3.2 12.1 3.2 13.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'coil',
  label: 'Coil',
  section: 'Primitives',
  family: 'primitives',
  icon: <CoilIcon />,
  start: () => useCoilStore.getState().open(),
  featureType: 'solid.coil',
  edit: (feature) => useCoilStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: coilGesture,
  enterOrder: 148,
  dismissOrder: 88,
  enter: () => {
    const store = useCoilStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useCoilStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
