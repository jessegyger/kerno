import { registerSketchTool } from '../sketch/registry';
import { bodyOwnsSolid } from '../ui/bodyHighlight';
import './combine';
import { combineGesture } from './combineGesture';
import { useCombineStore } from './combineSession';

function CombineIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x="2"
        y="4.5"
        width="7"
        height="7"
        rx="1.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <rect
        x="7"
        y="4.5"
        width="7"
        height="7"
        rx="1.2"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <line x1="7" y1="5.5" x2="7" y2="10.5" stroke="currentColor" strokeWidth="1.1" strokeDasharray="1.5 1.5" />
    </svg>
  );
}

registerSketchTool({
  id: 'combine',
  label: 'Combine',
  section: 'Solid',
  family: 'solid',
  icon: <CombineIcon />,
  start: () => useCombineStore.getState().open(),
  featureType: 'solid.combine',
  edit: (feature) => useCombineStore.getState().edit(feature),
  highlight: (feature, solids) => {
    const rawTargetSource = feature.params.targetBodies ?? feature.params.targetBodyIds;
    const rawTargets = Array.isArray(rawTargetSource)
      ? (rawTargetSource as unknown[]).filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        )
      : [];
    const faces: string[] = [];
    const edges: string[] = [];
    for (const solid of solids) {
      if (!solid.bodyId) continue;
      if (!rawTargets.some((id) => bodyOwnsSolid(id, solid.bodyId!))) continue;
      for (const face of solid.faces) faces.push(face.faceName);
      for (const edge of solid.edges) edges.push(edge.edgeName);
    }
    return { faces, edges };
  },
  gesture: combineGesture,
});
