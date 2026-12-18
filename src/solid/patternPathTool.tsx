import { geometryOfBody, geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import './patternPath';
import { patternPathGesture } from './patternPathGesture';
import { usePatternPathStore } from './patternPathSession';

function MiniCube({
  cx,
  cy,
  source = false,
}: {
  cx: number;
  cy: number;
  source?: boolean;
}) {
  const dx = 1.9;
  const dy = 1.0;
  const h = 2.0;
  const top = `M ${cx} ${cy - dy} L ${cx + dx} ${cy} L ${cx} ${cy + dy} L ${cx - dx} ${cy} Z`;
  const body = `M ${cx - dx} ${cy} L ${cx} ${cy - dy} L ${cx + dx} ${cy} L ${cx + dx} ${cy + h} L ${cx} ${cy + dy + h} L ${cx - dx} ${cy + h} Z`;
  const inner = `M ${cx - dx} ${cy} L ${cx} ${cy + dy} L ${cx + dx} ${cy} M ${cx} ${cy + dy} L ${cx} ${cy + dy + h}`;
  return (
    <g>
      <path
        d={body}
        fill="currentColor"
        fillOpacity={source ? '0.3' : '0.1'}
        stroke="currentColor"
        strokeWidth="0.95"
        strokeLinejoin="round"
      />
      {source && <path d={top} fill="currentColor" fillOpacity="0.22" />}
      <path
        d={inner}
        fill="none"
        stroke="currentColor"
        strokeWidth="0.85"
        strokeLinejoin="round"
      />
    </g>
  );
}

function PatternPath3dIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Curved path */}
      <path
        d="M2.2 13.0 C4.0 8.5 7.2 7.5 13.6 3.0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeDasharray="1.8 1.4"
        opacity="0.7"
      />
      {/* Three 3D blocks distributed along the S-curve path */}
      <MiniCube cx={3.3} cy={10.8} source />
      <MiniCube cx={8.0} cy={6.8} />
      <MiniCube cx={12.5} cy={3.1} />
    </svg>
  );
}

registerSketchTool({
  id: 'patternPath3d',
  label: 'Pattern Along Path',
  section: 'Solid',
  family: 'solid',
  icon: <PatternPath3dIcon />,
  start: () => usePatternPathStore.getState().open(),
  featureType: 'solid.patternPath',
  edit: (feature) => usePatternPathStore.getState().edit(feature),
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
  gesture: patternPathGesture,
  enterOrder: 184,
  tabOrder: 44,
  dismissOrder: 124,
  enter: () => {
    const store = usePatternPathStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  tab: () => {
    const store = usePatternPathStore.getState();
    if (!store.active) return false;
    store.setPick(store.pick === 'objects' ? 'path' : 'objects');
    return true;
  },
  dismiss: () => {
    const store = usePatternPathStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
