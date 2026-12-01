import { geometryOfBody, geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import './mirror';
import { mirrorGesture } from './mirrorGesture';
import { useMirrorStore } from './mirrorSession';

function Mirror3dIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Vertical mirror plane axis */}
      <line
        x1="8"
        y1="1.8"
        x2="8"
        y2="14.2"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeDasharray="1.8 1.6"
      />
      {/* Source solid block on left */}
      <path
        d="M 2 5.4 L 5.6 3.7 L 6.4 5.2 L 6.4 10.6 L 2.8 12.3 L 2 10.8 Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M 2 5.4 L 2.8 6.9 L 6.4 5.2 M 2.8 6.9 L 2.8 12.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      {/* Mirrored solid block on right */}
      <path
        d="M 14 5.4 L 10.4 3.7 L 9.6 5.2 L 9.6 10.6 L 13.2 12.3 L 14 10.8 Z"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M 14 5.4 L 13.2 6.9 L 9.6 5.2 M 13.2 6.9 L 13.2 12.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'mirror3d',
  label: 'Mirror',
  section: 'Solid',
  family: 'solid',
  icon: <Mirror3dIcon />,
  start: () => useMirrorStore.getState().open(),
  featureType: 'solid.mirror',
  edit: (feature) => useMirrorStore.getState().edit(feature),
  highlight: (feature, solids) => {
    const owned = geometryOwnedBy(feature.id, solids);
    const faces = [...owned.faces];
    const edges = [...owned.edges];
    const faceSet = new Set(faces);
    const edgeSet = new Set(edges);

    for (const outId of feature.outputs?.bodies ?? []) {
      const hit = geometryOfBody(outId, solids);
      for (const f of hit.faces) {
        if (!faceSet.has(f)) {
          faceSet.add(f);
          faces.push(f);
        }
      }
      for (const e of hit.edges) {
        if (!edgeSet.has(e)) {
          edgeSet.add(e);
          edges.push(e);
        }
      }
    }
    return { faces, edges };
  },
  gesture: mirrorGesture,
  enterOrder: 180,
  tabOrder: 40,
  dismissOrder: 120,
  enter: () => {
    const store = useMirrorStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  tab: () => {
    const store = useMirrorStore.getState();
    if (!store.active) return false;
    store.setPick(store.pick === 'objects' ? 'plane' : 'objects');
    return true;
  },
  dismiss: () => {
    const store = useMirrorStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
