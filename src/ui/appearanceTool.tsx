import { Palette } from 'lucide-react';
import { registerSketchTool } from '../sketch/registry';
import { useAppearanceStore } from './appearanceSession';

registerSketchTool({
  id: 'appearance',
  label: 'Appearance',
  shortcut: 'A',
  section: 'Solid',
  family: 'solid',
  icon: <Palette size={17} />,
  start: () => useAppearanceStore.getState().open(),
  dismissOrder: 95,
  dismiss: () => {
    const store = useAppearanceStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
