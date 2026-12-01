import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { torusGesture } from './torusGesture';
import { useTorusStore } from './torusSession';

function TorusIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <ellipse
        cx="8"
        cy="8.2"
        rx="6"
        ry="3.6"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <ellipse
        cx="8"
        cy="8.2"
        rx="2.3"
        ry="1.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'torus',
  label: 'Torus',
  section: 'Primitives',
  family: 'primitives',
  icon: <TorusIcon />,
  start: () => useTorusStore.getState().open(),
  featureType: 'solid.torus',
  edit: (feature) => useTorusStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: torusGesture,
  enterOrder: 147,
  dismissOrder: 87,
  enter: () => {
    const store = useTorusStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useTorusStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
