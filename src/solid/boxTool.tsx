import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { boxGesture } from './boxGesture';
import { useBoxStore } from './boxSession';

function BoxIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 2.2 L13.4 5.1 L8 8.0 L2.6 5.1 Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M2.6 5.1 V11.0 L8 13.8 V8.0"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M13.4 5.1 V11.0 L8 13.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'box',
  label: 'Box',
  section: 'Primitives',
  family: 'primitives',
  icon: <BoxIcon />,
  start: () => useBoxStore.getState().open(),
  featureType: 'solid.box',
  edit: (feature) => useBoxStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: boxGesture,
  enterOrder: 144,
  dismissOrder: 84,
  enter: () => {
    const store = useBoxStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useBoxStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
