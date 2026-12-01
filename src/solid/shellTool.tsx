import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';
import { shellGesture } from './shellGesture';
import { useShellStore } from './shellSession';

function ShellIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3 6.2 8 3.6 13 6.2 13 12.2 8 14.6 3 12.2 Z"
        fill="currentColor"
        fillOpacity="0.12"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M5.2 7.2 8 5.8 10.8 7.2 10.8 11.2 8 12.6 5.2 11.2 Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'shell',
  label: 'Shell',
  section: 'Solid',
  family: 'solid',
  icon: <ShellIcon />,
  start: () => useShellStore.getState().open(),
  featureType: 'solid.shell',
  edit: (feature) => useShellStore.getState().edit(feature),
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
  gesture: shellGesture,
  enterOrder: 140,
  dismissOrder: 80,
  enter: () => {
    const store = useShellStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useShellStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
