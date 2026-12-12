import { geometryOwnedBy, registerSketchTool } from './registry';
import { textGesture } from './textGesture';
import { useTextSession } from './textSession';

function TextIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3 3.5h10M8 3.5v9.5M5.5 13h5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'text',
  label: 'Text',
  section: 'Draw',
  family: 'sketch',
  featureType: 'solid.text',
  icon: <TextIcon />,
  start: () => useTextSession.getState().open(),
  edit: (feature) => useTextSession.getState().editSolidFeature(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: textGesture,
  enterOrder: 20,
  enter: () => {
    const store = useTextSession.getState();
    if (!store.active) return false;
    if (store.mode === 'solid') {
      if (store.solidTarget && (store.solidText || store.liveText)) {
        store.commitSolidText();
        return true;
      }
      return false;
    }
    store.close();
    return true;
  },
  dismissOrder: 20,
  dismiss: () => {
    const store = useTextSession.getState();
    if (!store.active) return false;
    store.cancel();
    return true;
  },
});
