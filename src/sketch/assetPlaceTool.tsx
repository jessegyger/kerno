import { assetPlaceGesture } from './assetPlaceGesture';
import { useAssetPlaceStore } from './assetPlaceSession';
import { registerSketchTool } from './registry';

registerSketchTool({
  id: 'assetPlace',
  label: 'Place Asset',
  section: 'Draw',
  family: 'sketch',
  icon: null,
  start: () => {},
  gesture: assetPlaceGesture,
  hidden: true,
  enterOrder: 220,
  dismissOrder: 10,
  enter: () => {
    const store = useAssetPlaceStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useAssetPlaceStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
