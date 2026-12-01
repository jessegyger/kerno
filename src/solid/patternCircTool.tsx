import { geometryOfBody, geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import './patternCirc';
import { patternCircGesture } from './patternCircGesture';
import { usePatternCircStore } from './patternCircSession';

function MiniCube({
  cx,
  cy,
  source = false,
}: {
  cx: number;
  cy: number;
  source?: boolean;
}) {
  const dx = 2.15;
  const dy = 1.15;
  const h = 2.25;
  const top = `M ${cx} ${cy - dy} L ${cx + dx} ${cy} L ${cx} ${cy + dy} L ${cx - dx} ${cy} Z`;
  const body = `M ${cx - dx} ${cy} L ${cx} ${cy - dy} L ${cx + dx} ${cy} L ${cx + dx} ${cy + h} L ${cx} ${cy + dy + h} L ${cx - dx} ${cy + h} Z`;
  const inner = `M ${cx - dx} ${cy} L ${cx} ${cy + dy} L ${cx + dx} ${cy} M ${cx} ${cy + dy} L ${cx} ${cy + dy + h}`;
  return (
    <g>
      <path
        d={body}
        fill="currentColor"
        fillOpacity={source ? '0.28' : '0.1'}
        stroke="currentColor"
        strokeWidth="1.0"
        strokeLinejoin="round"
      />
      {source && <path d={top} fill="currentColor" fillOpacity="0.22" />}
      <path
        d={inner}
        fill="none"
        stroke="currentColor"
        strokeWidth="0.9"
        strokeLinejoin="round"
      />
    </g>
  );
}

function PatternCirc3dIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Dashed circular pattern orbit */}
      <circle
        cx="8"
        cy="8.3"
        r="4.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.0"
        strokeDasharray="1.8 1.6"
        opacity="0.6"
      />
      {/* Center rotation axis */}
      <line
        x1="8"
        y1="6.4"
        x2="8"
        y2="10.2"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
      <circle cx="8" cy="8.3" r="0.95" fill="currentColor" />
      {/* Three 3D solid blocks arranged radially */}
      <MiniCube cx={8} cy={2.4} source />
      <MiniCube cx={12.4} cy={10.1} />
      <MiniCube cx={3.6} cy={10.1} />
    </svg>
  );
}

registerSketchTool({
  id: 'patternCirc3d',
  label: 'Circular Pattern',
  section: 'Solid',
  family: 'solid',
  icon: <PatternCirc3dIcon />,
  start: () => usePatternCircStore.getState().open(),
  featureType: 'solid.patternCirc',
  edit: (feature) => usePatternCircStore.getState().edit(feature),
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
  gesture: patternCircGesture,
  enterOrder: 183,
  tabOrder: 43,
  dismissOrder: 123,
  enter: () => {
    const store = usePatternCircStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  tab: () => {
    const store = usePatternCircStore.getState();
    if (!store.active) return false;
    store.setPick(store.pick === 'objects' ? 'axis' : 'objects');
    return true;
  },
  dismiss: () => {
    const store = usePatternCircStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
