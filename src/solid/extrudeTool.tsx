import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { extrudeGesture } from './extrudeGesture';
import { useExtrudeStore } from './session';

/** Fusion-style isometric extruded block with base slab and upward arrow. */
function ExtrudeIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Base slab outline */}
      <path
        d="M2.0 11.3 6.2 13.5 10.4 11.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      {/* Sky-blue extruded prism */}
      <path
        d="M2.0 4.6 6.2 2.4 10.4 4.6 V9.8 L6.2 12.0 L2.0 9.8 Z"
        fill="#60a5fa"
        fillOpacity="0.82"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M2.0 4.6 6.2 6.8 10.4 4.6 M6.2 6.8 V12.0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      {/* Upward extrusion arrow */}
      <path
        d="M13.2 12.4 V3.4 M11.4 5.2 13.2 3.2 15.0 5.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'extrude',
  label: 'Extrude',
  shortcut: 'E',
  extraShortcuts: ['Q'],
  section: 'Solid',
  family: 'solid',
  icon: <ExtrudeIcon />,
  start: () => useExtrudeStore.getState().open(),
  featureType: 'solid.extrude',
  edit: (feature) => useExtrudeStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: extrudeGesture,
  enterOrder: 90,
  dismissOrder: 30,
  enter: () => {
    const store = useExtrudeStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useExtrudeStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
