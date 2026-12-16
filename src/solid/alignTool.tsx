import { geometryOfBody, registerSketchTool } from '../sketch/registry';
import './align';
import { alignGesture } from './alignGesture';
import { useAlignStore } from './alignSession';

function AlignIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <line x1="2" y1="2.5" x2="2" y2="13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <rect x="4.5" y="3.5" width="9" height="3.5" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <rect x="4.5" y="9" width="6" height="3.5" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

registerSketchTool({
  id: 'align',
  label: 'Align',
  section: 'Solid',
  family: 'solid',
  icon: <AlignIcon />,
  start: () => useAlignStore.getState().open(),
  featureType: 'solid.align',
  edit: (feature) => useAlignStore.getState().edit(feature),
  highlight: (feature, solids) => {
    const rawBodies = Array.isArray(feature.params.bodies)
      ? (feature.params.bodies as unknown[]).filter((b): b is string => typeof b === 'string' && b.length > 0)
      : [];
    const targetIds =
      rawBodies.length > 0
        ? rawBodies
        : typeof feature.params.body === 'string' && feature.params.body
          ? [feature.params.body]
          : [];
    const faces: string[] = [];
    const edges: string[] = [];
    for (const id of targetIds) {
      const hit = geometryOfBody(id, solids);
      faces.push(...hit.faces);
      edges.push(...hit.edges);
    }
    return { faces, edges };
  },
  gesture: alignGesture,
  enterOrder: 188,
  dismissOrder: 128,
  enter: () => {
    const store = useAlignStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useAlignStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
