import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { cylinderGesture } from './cylinderGesture';
import { useCylinderStore } from './cylinderSession';

function CylinderIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <ellipse
        cx="8"
        cy="4.2"
        rx="4.8"
        ry="2.1"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M3.2 4.2 V11.8 A4.8 2.1 0 0 0 12.8 11.8 V4.2"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'cylinder',
  label: 'Cylinder',
  section: 'Primitives',
  family: 'primitives',
  icon: <CylinderIcon />,
  start: () => useCylinderStore.getState().open(),
  featureType: 'solid.cylinder',
  edit: (feature) => useCylinderStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: cylinderGesture,
  enterOrder: 146,
  dismissOrder: 86,
  enter: () => {
    const store = useCylinderStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useCylinderStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
