import { registerSketchTool } from '../sketch/registry';
import { stressGesture } from './stressGesture';
import { useStressAnalysisStore } from './stressSession';

function StressTestIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Anchor wall */}
      <path
        d="M2.5 3v10"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      {/* Flexing cantilever snap-fit arm */}
      <path
        d="M2.5 8.5c3.5 0 6.8-.4 10.5-2.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
      {/* Hook tip */}
      <path
        d="M11.6 4.7l1.8 1.1-1.1 1.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Root stress hotspot glow */}
      <circle cx="4.3" cy="8.4" r="1.45" fill="currentColor" fillOpacity="0.45" />
      {/* Deflection force arrow */}
      <path
        d="M11.5 11.8V8.4m-1.4 1.3l1.4-1.4 1.4 1.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity="0.7"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'stressAnalysis',
  label: 'Stress Test',
  section: 'Construction',
  family: 'solid',
  icon: <StressTestIcon />,
  start: () => useStressAnalysisStore.getState().open(),
  gesture: stressGesture,
  enterOrder: 212,
  dismissOrder: 146,
  enter: () => {
    const store = useStressAnalysisStore.getState();
    if (!store.active) return false;
    if (store.fixedFaces.length > 0 && store.loadFaces.length > 0 && !store.solving) {
      store.runSolve();
      return true;
    }
    return false;
  },
  dismiss: () => {
    const store = useStressAnalysisStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
