import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { revolveGesture } from './revolveGesture';
import { useRevolveStore } from './revolveSession';

function RevolveIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 2.2v11.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeDasharray="2 1.6"
      />
      <path
        d="M11.8 4.4c1.6.7 2.5 1.8 2.5 3.1 0 2.1-2.8 3.8-6.3 3.8s-6.3-1.7-6.3-3.8c0-1.3 1-2.4 2.5-3.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="M10.4 3.4 12.1 4.4 10.6 5.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'revolve',
  label: 'Revolve',
  shortcut: 'V',
  section: 'Solid',
  family: 'solid',
  icon: <RevolveIcon />,
  start: () => useRevolveStore.getState().open(),
  featureType: 'solid.revolve',
  edit: (feature) => useRevolveStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: revolveGesture,
  enterOrder: 100,
  tabOrder: 20,
  dismissOrder: 40,
  enter: () => {
    const store = useRevolveStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  tab: () => {
    const store = useRevolveStore.getState();
    if (!store.active) return false;
    store.setPick(store.pick === 'profiles' ? 'axis' : 'profiles');
    return true;
  },
  dismiss: () => {
    const store = useRevolveStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
