import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { scaleGesture } from './scaleGesture';
import { useScaleStore } from './scaleSession';
import './scale';

function ScaleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x="2.5"
        y="7.5"
        width="6"
        height="6"
        rx="1"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <rect
        x="2.5"
        y="2.5"
        width="11"
        height="11"
        rx="1.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeDasharray="2 1.5"
      />
      <path
        d="M8.8 7.2 12.6 3.4M10.2 3.4h2.4v2.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'scale',
  label: 'Scale',
  section: 'Solid',
  family: 'solid',
  icon: <ScaleIcon />,
  start: () => useScaleStore.getState().open(),
  gesture: scaleGesture,
  featureType: 'solid.scale',
  edit: (feature) => useScaleStore.getState().edit(feature),
  highlight: (feature, solids) => {
    const ids = Array.isArray(feature.params.bodies) ? (feature.params.bodies as string[]) : [];
    if (ids.length > 0) {
      const faces: string[] = [];
      const edges: string[] = [];
      for (const s of solids) {
        if (!s.bodyId || !ids.includes(s.bodyId)) continue;
        for (const f of s.faces) if (f.faceName) faces.push(f.faceName);
        for (const e of s.edges) if (e.edgeName) edges.push(e.edgeName);
      }
      return { faces, edges };
    }
    return geometryOwnedBy(feature.id, solids);
  },
  enterOrder: 145,
  dismissOrder: 82,
  enter: () => {
    const store = useScaleStore.getState();
    if (!store.active) return false;
    void store.commit();
    return true;
  },
  dismiss: () => {
    const store = useScaleStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
