import { geometryOfBody, geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import './patternRect';
import { patternRectGesture } from './patternRectGesture';
import { usePatternRectStore } from './patternRectSession';

function IsoCube({
  cx,
  cy,
  source = false,
}: {
  cx: number;
  cy: number;
  source?: boolean;
}) {
  const dx = 2.5;
  const dy = 1.35;
  const h = 2.6;
  // Top diamond + left/right side faces
  const top = `M ${cx} ${cy - dy} L ${cx + dx} ${cy} L ${cx} ${cy + dy} L ${cx - dx} ${cy} Z`;
  const body = `M ${cx - dx} ${cy} L ${cx} ${cy - dy} L ${cx + dx} ${cy} L ${cx + dx} ${cy + h} L ${cx} ${cy + dy + h} L ${cx - dx} ${cy + h} Z`;
  const inner = `M ${cx - dx} ${cy} L ${cx} ${cy + dy} L ${cx + dx} ${cy} M ${cx} ${cy + dy} L ${cx} ${cy + dy + h}`;
  return (
    <g>
      <path
        d={body}
        fill="currentColor"
        fillOpacity={source ? '0.26' : '0.1'}
        stroke="currentColor"
        strokeWidth="1.05"
        strokeLinejoin="round"
      />
      {source && <path d={top} fill="currentColor" fillOpacity="0.22" />}
      <path
        d={inner}
        fill="none"
        stroke="currentColor"
        strokeWidth="0.95"
        strokeLinejoin="round"
      />
    </g>
  );
}

function PatternRect3dIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* 2x2 isometric grid of 3D solid blocks */}
      <IsoCube cx={4.6} cy={3.4} source />
      <IsoCube cx={11.4} cy={3.4} />
      <IsoCube cx={4.6} cy={10.2} />
      <IsoCube cx={11.4} cy={10.2} />
    </svg>
  );
}

registerSketchTool({
  id: 'patternRect3d',
  label: 'Rectangular Pattern',
  section: 'Solid',
  family: 'solid',
  icon: <PatternRect3dIcon />,
  start: () => usePatternRectStore.getState().open(),
  featureType: 'solid.patternRect',
  edit: (feature) => usePatternRectStore.getState().edit(feature),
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
  gesture: patternRectGesture,
  enterOrder: 182,
  tabOrder: 42,
  dismissOrder: 122,
  enter: () => {
    const store = usePatternRectStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  tab: () => {
    const store = usePatternRectStore.getState();
    if (!store.active) return false;
    const next =
      store.pick === 'objects' ? 'axis1' : store.pick === 'axis1' ? 'axis2' : 'objects';
    store.setPick(next);
    return true;
  },
  dismiss: () => {
    const store = usePatternRectStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
