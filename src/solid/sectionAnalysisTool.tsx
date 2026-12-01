import { registerSketchTool } from '../sketch/registry';
import { sectionAnalysisGesture } from './sectionAnalysisGesture';
import { useSectionAnalysisStore } from './sectionAnalysisSession';

function SectionAnalysisIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Rear half of sectioned cube */}
      <path
        d="M3 5.3 8 2.6l5 2.7v5.4L8 13.4l-5-2.7Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeOpacity="0.45"
        strokeLinejoin="round"
      />
      {/* Highlighted section cut plane */}
      <path
        d="M5.2 3.9 10.8 6.9v5.6L5.2 9.5Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      {/* Section hatch lines */}
      <path
        d="M6.6 6.2 9.4 7.7M6.6 8.3 9.4 9.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'sectionAnalysis',
  label: 'Section Analysis',
  section: 'Construction',
  family: 'solid',
  icon: <SectionAnalysisIcon />,
  start: () => useSectionAnalysisStore.getState().open(),
  gesture: sectionAnalysisGesture,
  enterOrder: 200,
  dismissOrder: 140,
  enter: () => {
    const store = useSectionAnalysisStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useSectionAnalysisStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
