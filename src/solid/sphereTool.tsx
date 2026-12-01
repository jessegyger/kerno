import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { sphereGesture } from './sphereGesture';
import { useSphereStore } from './sphereSession';

function SphereIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r="5.6"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <ellipse
        cx="8"
        cy="8"
        rx="5.6"
        ry="2.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.05"
        strokeOpacity="0.85"
      />
      <ellipse
        cx="8"
        cy="8"
        rx="2.3"
        ry="5.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="0.95"
        strokeOpacity="0.55"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'sphere',
  label: 'Sphere',
  section: 'Primitives',
  family: 'primitives',
  icon: <SphereIcon />,
  start: () => useSphereStore.getState().open(),
  featureType: 'solid.sphere',
  edit: (feature) => useSphereStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: sphereGesture,
  enterOrder: 145,
  dismissOrder: 85,
  enter: () => {
    const store = useSphereStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useSphereStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
