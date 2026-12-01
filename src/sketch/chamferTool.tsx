import {
  cornerToolPointerDown,
  cornerToolPointerMove,
  cornerToolPointerUp,
} from './cornerToolShared';
import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function SketchChamferIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 13.5V7.5L7.5 3H13.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 6.5V3h3.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.8 1.6" opacity="0.55" strokeLinecap="round" />
    </svg>
  );
}

registerSketchTool({
  id: 'chamfer',
  label: 'Chamfer',
  section: 'Draw',
  family: 'sketch',
  icon: <SketchChamferIcon />,
  start: () => useSketchStore.getState().startChamfer(),
  enterOrder: 50,
  enter: () => {
    const sketch = useSketchStore.getState();
    if (!(sketch.mode === 'draw' && sketch.tool === 'chamfer')) return false;
    sketch.confirmChamfer();
    return true;
  },
  gesture: {
    claimPointerDown: (event, host) => cornerToolPointerDown('chamfer', event, host),
    claimPointerMove: (event, host) => cornerToolPointerMove('chamfer', event, host),
    pointerUp: () => cornerToolPointerUp(),
  },
});
