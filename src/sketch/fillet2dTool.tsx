import {
  cornerToolPointerDown,
  cornerToolPointerMove,
  cornerToolPointerUp,
} from './cornerToolShared';
import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function SketchFilletIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 13.5V9A6 6 0 0 1 9 3h4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M3 7V3h4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.8 1.6" opacity="0.55" strokeLinecap="round" />
    </svg>
  );
}

registerSketchTool({
  id: 'sketchFillet',
  label: 'Fillet',
  section: 'Draw',
  family: 'sketch',
  icon: <SketchFilletIcon />,
  start: () => useSketchStore.getState().startSketchFillet(),
  enterOrder: 40,
  enter: () => {
    const sketch = useSketchStore.getState();
    if (!(sketch.mode === 'draw' && sketch.tool === 'sketchFillet')) return false;
    sketch.confirmSketchFillet();
    return true;
  },
  gesture: {
    claimPointerDown: (event, host) => cornerToolPointerDown('sketchFillet', event, host),
    claimPointerMove: (event, host) => cornerToolPointerMove('sketchFillet', event, host),
    pointerUp: () => cornerToolPointerUp(),
  },
});
