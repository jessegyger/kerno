import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { pipeGesture } from './pipeGesture';
import { usePipeStore } from './pipeSession';
import './pipe';

function PipeIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3 13V7a4 4 0 0 1 4-4h6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="13" cy="3" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="3" cy="13" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

registerSketchTool({
  id: 'pipe',
  label: 'Pipe',
  section: 'Primitives',
  family: 'primitives',
  icon: <PipeIcon />,
  start: () => usePipeStore.getState().open(),
  featureType: 'solid.pipe',
  edit: (feature) => usePipeStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: pipeGesture,
  enterOrder: 149,
  dismissOrder: 89,
  enter: () => {
    const store = usePipeStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = usePipeStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
