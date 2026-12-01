import { registerSketchTool } from '../sketch/registry';
import { useComparatorStore } from './comparatorSession';

function ComparatorIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x="2"
        y="3"
        width="12"
        height="10"
        rx="1.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M8 3.4v9.2M3.8 8.2l1.8-2 1.4 1.6M9.6 9.5h2.6M9.6 6.8h2.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'comparator',
  label: 'Comparator',
  section: 'Construction',
  family: 'solid',
  icon: <ComparatorIcon />,
  start: () => useComparatorStore.getState().openWindow(),
});
