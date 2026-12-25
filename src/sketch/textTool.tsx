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

function SolidTextIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Extruded back T shadow */}
      <path
        d="M4.2 2.5h9.3v2.3H10v7.7H7.7V4.8H4.2z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="0.9"
        strokeLinejoin="round"
      />
      {/* Front T face */}
      <path
        d="M2.2 4.3h9.2v2.3H8v7.6H5.6V6.6H2.2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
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
  icon: <TextIcon />,
  start: () => useTextSession.getState().open(),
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

registerSketchTool({
  id: 'solidText',
  label: 'Text',
  section: 'Solid',
  family: 'solid',
  featureType: 'solid.text',
  icon: <SolidTextIcon />,
  start: () => useTextSession.getState().openSolid(),
  edit: (feature) => useTextSession.getState().editSolidFeature(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
});
