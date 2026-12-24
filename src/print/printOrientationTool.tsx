import { ArrowDownToLine } from 'lucide-react';
import { registerSketchTool } from '../sketch/registry';
import { printOrientationGesture } from './printOrientationGesture';
import { usePrintOrientationStore } from './printOrientationSession';

registerSketchTool({
  id: 'printOrientation',
  label: 'Print Orientation',
  section: 'Construction',
  family: 'solid',
  icon: <ArrowDownToLine size={16} />,
  start: () => usePrintOrientationStore.getState().open(),
  gesture: printOrientationGesture,
  enterOrder: 195,
  dismissOrder: 135,
  enter: () => {
    const store = usePrintOrientationStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
  dismiss: () => {
    const store = usePrintOrientationStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
