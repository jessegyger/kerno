import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { chamferGesture } from './chamferGesture';
import { useChamferStore } from './chamferSession';

/** Fusion-style isometric 3D block with a flat sky-blue 45-degree chamfer bevel cut. */
function Chamfer3dIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Left/front base block face */}
      <path
        d="M2.2 8.2 7.2 10.8 V13.6 L2.2 11.0 Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {/* Right side wall (trapezoid under bevel + top ledge) */}
      <path
        d="M7.2 10.8 11.6 5.6 L13.8 4.4 V10.4 L7.2 13.6 Z"
        fill="currentColor"
        fillOpacity="0.24"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {/* Top horizontal shoulder */}
      <path
        d="M6.8 3.1 9.6 2.2 13.8 4.4 11.6 5.6 Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      {/* Shaded sky-blue angled chamfer bevel face */}
      <path
        d="M6.8 3.1 11.6 5.6 7.2 10.8 2.2 8.2 Z"
        fill="#60a5fa"
        fillOpacity="0.9"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'chamfer3d',
  label: 'Chamfer',
  section: 'Solid',
  family: 'solid',
  icon: <Chamfer3dIcon />,
  start: () => useChamferStore.getState().open(),
  featureType: 'solid.chamfer',
  edit: (feature) => useChamferStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: chamferGesture,
  enterOrder: 130,
  dismissOrder: 70,
  enter: () => {
    const store = useChamferStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useChamferStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
