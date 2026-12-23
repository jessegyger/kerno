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

/** Clear vertical face slab with widely separated opposing push (←) and pull (→) arrows. */
function PushPullIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Center sky-blue face slab being pushed or pulled */}
      <path
        d="M6.4 3.4 9.6 2.0 V12.6 L6.4 14.0 Z"
        fill="#60a5fa"
        fillOpacity="0.88"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {/* Left push arrow (←) */}
      <path
        d="M4.8 8.0 H1.4 M3.0 6.2 1.2 8.0 3.0 9.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Right pull arrow (→) */}
      <path
        d="M11.2 8.0 H14.6 M13.0 6.2 14.8 8.0 13.0 9.8"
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
  section: 'Solid',
  family: 'solid',
  icon: <ExtrudeIcon />,
  start: () => useExtrudeStore.getState().open('extrude'),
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

registerSketchTool({
  id: 'pushPull',
  label: 'Push / Pull',
  shortcut: 'Q',
  section: 'Solid',
  family: 'solid',
  icon: <PushPullIcon />,
  start: () => useExtrudeStore.getState().open('push-pull'),
});
