import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { filletGesture } from './filletGesture';
import { useFilletStore } from './filletSession';

/** Fusion-style isometric 3D block with a curved sky-blue cylindrical fillet corner. */
function FilletIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Left/front block face with curved top-right corner */}
      <path
        d="M2.2 4.6 5.2 2.9 6.8 3.6 Q10.6 5.4 10.6 9.8 L10.6 13.4 L2.2 13.4 Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {/* Top narrow ledge */}
      <path
        d="M2.2 4.6 5.2 2.9 8.6 2.9 5.6 4.6 Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      {/* Shaded sky-blue curved fillet blend surface */}
      <path
        d="M5.6 4.6 L8.6 2.9 Q13.4 4.2 13.8 9.2 L10.6 11.0 Q10.6 6.2 5.6 4.6 Z"
        fill="#60a5fa"
        fillOpacity="0.88"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {/* Lower-right vertical side wall below the fillet */}
      <path
        d="M10.6 11.0 13.8 9.2 V11.7 L10.6 13.4 Z"
        fill="currentColor"
        fillOpacity="0.2"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'fillet',
  label: 'Fillet',
  shortcut: 'F',
  section: 'Solid',
  family: 'solid',
  icon: <FilletIcon />,
  start: () => useFilletStore.getState().open(),
  featureType: 'solid.fillet',
  edit: (feature) => useFilletStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: filletGesture,
  enterOrder: 120,
  dismissOrder: 60,
  enter: () => {
    const store = useFilletStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useFilletStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
