import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { threadGesture } from './threadGesture';
import { useThreadStore } from './threadSession';

function ThreadIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M4 2.5 H12 M4 5 H12 M4 7.5 H12 M4 10 H12 M4 12.5 H12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
      <path
        d="M3.2 2.2 V13.5 M12.8 2.2 V13.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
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
