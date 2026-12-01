import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { holeGesture } from './holeGesture';
import { useHoleStore } from './holeSession';

function HoleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.2" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="8" cy="8" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

registerSketchTool({
  id: 'hole',
  label: 'Hole',
  shortcut: 'H',
  section: 'Solid',
  family: 'solid',
  icon: <HoleIcon />,
  start: () => useHoleStore.getState().open(),
  featureType: 'solid.hole',
  edit: (feature) => useHoleStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: holeGesture,
  enterOrder: 150,
  dismissOrder: 90,
  enter: () => {
    const store = useHoleStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useHoleStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
