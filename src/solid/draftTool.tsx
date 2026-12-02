import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { draftGesture } from './draftGesture';
import { useDraftStore } from './draftSession';

function DraftIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M4.2 3.2 L11.8 3.2 L13.6 13 L2.4 13 Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path
        d="M8 1.5 L8 14.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.05"
        strokeDasharray="2 1.5"
        opacity="0.7"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'draft',
  label: 'Draft',
  section: 'Solid',
  family: 'solid',
  icon: <DraftIcon />,
  start: () => useDraftStore.getState().open(),
  featureType: 'solid.draft',
  edit: (feature) => useDraftStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: draftGesture,
  enterOrder: 145,
  dismissOrder: 85,
  enter: () => {
    const store = useDraftStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useDraftStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
