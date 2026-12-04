import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { threadGesture } from './threadGesture';
import { useThreadStore } from './threadSession';

/** Bolt with V-groove threads — unmistakable screw silhouette. */
function ThreadIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Hex head */}
      <path
        d="M5.2 1.4 L8 0.5 L10.8 1.4 L10.8 3.2 L8 4.1 L5.2 3.2 Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      {/* Shaft outline */}
      <path
        d="M5.6 3.2 V14.4 M10.4 3.2 V14.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      {/* V-thread notches down the shaft */}
      <path
        d="M5.6 5.0 L8 6.1 L10.4 5.0 M5.6 7.0 L8 8.1 L10.4 7.0 M5.6 9.0 L8 10.1 L10.4 9.0 M5.6 11.0 L8 12.1 L10.4 11.0 M5.6 13.0 L8 14.0 L10.4 13.0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'thread',
  label: 'Thread',
  section: 'Solid',
  family: 'solid',
  icon: <ThreadIcon />,
  start: () => useThreadStore.getState().open(),
  featureType: 'solid.thread',
  edit: (feature) => useThreadStore.getState().edit(feature),
  highlight: (feature, solids) => {
    const owned = geometryOwnedBy(feature.id, solids);
    const face = feature.refs.face;
    if (face && !Array.isArray(face) && face.kind === 'topo' && face.name) {
      return { faces: [...new Set([...owned.faces, face.name])], edges: owned.edges };
    }
    return owned;
  },
  gesture: threadGesture,
  enterOrder: 152,
  dismissOrder: 92,
  enter: () => {
    const store = useThreadStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useThreadStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
